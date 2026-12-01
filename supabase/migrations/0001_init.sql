-- Hivemind 4 — database schema (v2: device-token identity, hm4_ prefix so it can share a project)
-- Every client call goes through security-definer RPCs; tables are not readable by clients.

create extension if not exists pgcrypto with schema extensions;

-- ---------- Tables ----------
create table if not exists public.hm4_users (
  id             uuid primary key default gen_random_uuid(),
  token_hash     text not null unique,               -- sha256 of the device secret
  premium_until  timestamptz,
  stripe_customer text,
  stripe_subscription text,
  created_at     timestamptz not null default now()
);

create table if not exists public.hm4_groups (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 2 and 40),
  code        text not null unique,
  owner       uuid not null references public.hm4_users(id) on delete cascade,
  state       text not null check (state in ('FL','TX','NY','PA','IL','OH','GA','NC','MI','NJ','VA','IN','MD')),
  focus_time  time not null default '19:00',
  tz          text not null default 'America/New_York',
  window_secs int  not null default 60 check (window_secs between 30 and 300),
  created_at  timestamptz not null default now()
);

create table if not exists public.hm4_members (
  group_id     uuid not null references public.hm4_groups(id) on delete cascade,
  user_id      uuid not null references public.hm4_users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 24),
  joined_at    timestamptz not null default now(),
  primary key (group_id, user_id)
);

create table if not exists public.hm4_pulses (
  id           bigserial primary key,
  group_id     uuid not null references public.hm4_groups(id) on delete cascade,
  session_date date not null,
  user_id      uuid not null references public.hm4_users(id) on delete cascade,
  held_ms      int  not null check (held_ms between 0 and 300000),
  created_at   timestamptz not null default clock_timestamp()
);
create index if not exists hm4_pulses_session_idx on public.hm4_pulses (group_id, session_date);

create table if not exists public.hm4_draws (
  group_id        uuid not null references public.hm4_groups(id) on delete cascade,
  session_date    date not null,
  numbers         char(4) not null,
  pulse_count     int not null,
  focuser_count   int not null,
  seed_hex        text not null,
  official_result char(4),
  revealed_at     timestamptz not null default now(),
  primary key (group_id, session_date)
);

-- RLS on, no policies: clients can't touch tables directly at all.
alter table public.hm4_users   enable row level security;
alter table public.hm4_groups  enable row level security;
alter table public.hm4_members enable row level security;
alter table public.hm4_pulses  enable row level security;
alter table public.hm4_draws   enable row level security;
revoke all on public.hm4_users, public.hm4_groups, public.hm4_members, public.hm4_pulses, public.hm4_draws from anon, authenticated;

-- ---------- Internal helpers (not callable by clients) ----------
create or replace function public.hm4_uid(p_token text)
returns uuid language plpgsql security definer set search_path = public as $$
declare h text; u uuid;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then raise exception 'bad device token'; end if;
  h := encode(extensions.digest(p_token, 'sha256'), 'hex');
  select id into u from hm4_users where token_hash = h;
  if u is null then
    insert into hm4_users (token_hash) values (h)
    on conflict (token_hash) do update set token_hash = excluded.token_hash returning id into u;
  end if;
  return u;
end $$;

create or replace function public.hm4_is_member(gid uuid, u uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from hm4_members where group_id = gid and user_id = u);
$$;

create or replace function public.hm4_session(gid uuid)
returns table (session_date date, window_open boolean, window_closed boolean)
language sql stable security definer set search_path = public as $$
  select (now() at time zone g.tz)::date,
         (now() at time zone g.tz)::time >= g.focus_time
           and (now() at time zone g.tz)::time < g.focus_time + make_interval(secs => g.window_secs),
         (now() at time zone g.tz)::time >= g.focus_time + make_interval(secs => g.window_secs)
  from hm4_groups g where g.id = gid;
$$;

create or replace function public.hm4_premium(u uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select premium_until > now() from hm4_users where id = u), false);
$$;

-- ---------- Client RPCs ----------
create or replace function public.hm4_me(p_token text)
returns json language plpgsql security definer set search_path = public as $$
declare u uuid := hm4_uid(p_token);
begin
  return json_build_object('id', u, 'premium', hm4_premium(u),
    'premium_until', (select premium_until from hm4_users where id = u));
end $$;

create or replace function public.hm4_my_groups(p_token text)
returns json language plpgsql security definer set search_path = public as $$
declare u uuid := hm4_uid(p_token);
begin
  return coalesce((select json_agg(row_to_json(x) order by x.created_at) from (
    select g.*, m.display_name as me from hm4_members m join hm4_groups g on g.id = m.group_id where m.user_id = u) x), '[]'::json);
end $$;

create or replace function public.hm4_create_group(p_token text, p_name text, p_display_name text,
                                                   p_state text, p_focus_time time, p_tz text)
returns json language plpgsql security definer set search_path = public as $$
declare u uuid := hm4_uid(p_token); g hm4_groups; c text;
begin
  if p_tz not in (select name from pg_timezone_names) then raise exception 'bad timezone'; end if;
  if not hm4_premium(u) and (select count(*) from hm4_groups where owner = u) >= 1 then
    raise exception 'PREMIUM_REQUIRED: Free accounts can run 1 group. Upgrade to Premium for unlimited groups.';
  end if;
  loop
    c := upper(substr(encode(extensions.gen_random_bytes(6), 'hex'), 1, 6));
    exit when not exists (select 1 from hm4_groups where code = c);
  end loop;
  insert into hm4_groups (name, code, owner, state, focus_time, tz)
  values (trim(p_name), c, u, upper(p_state), p_focus_time, p_tz) returning * into g;
  insert into hm4_members (group_id, user_id, display_name) values (g.id, u, trim(p_display_name));
  return row_to_json(g)::jsonb || jsonb_build_object('me', trim(p_display_name));
end $$;

create or replace function public.hm4_join_group(p_token text, p_code text, p_display_name text)
returns json language plpgsql security definer set search_path = public as $$
declare u uuid := hm4_uid(p_token); g hm4_groups;
begin
  select * into g from hm4_groups where code = upper(trim(p_code));
  if not found then raise exception 'No group with that code'; end if;
  if (select count(*) from hm4_members where group_id = g.id) >= 500 then raise exception 'Group is full'; end if;
  insert into hm4_members (group_id, user_id, display_name) values (g.id, u, trim(p_display_name))
  on conflict (group_id, user_id) do update set display_name = excluded.display_name;
  return row_to_json(g)::jsonb || jsonb_build_object('me', trim(p_display_name));
end $$;

create or replace function public.hm4_submit_pulse(p_token text, gid uuid, p_held_ms int)
returns void language plpgsql security definer set search_path = public as $$
declare u uuid := hm4_uid(p_token); s record;
begin
  if not hm4_is_member(gid, u) then raise exception 'not a member'; end if;
  select * into s from hm4_session(gid);
  if not s.window_open then raise exception 'Focus window is not open'; end if;
  if (select count(*) from hm4_pulses where group_id = gid and session_date = s.session_date and user_id = u) >= 20 then
    raise exception 'Pulse limit reached';
  end if;
  insert into hm4_pulses (group_id, session_date, user_id, held_ms) values (gid, s.session_date, u, p_held_ms);
end $$;

create or replace function public.hm4_reveal(p_token text, gid uuid)
returns json language plpgsql security definer set search_path = public as $$
declare u uuid := hm4_uid(p_token); s record; d hm4_draws; agg text; seed bytea; n bigint;
begin
  if not hm4_is_member(gid, u) then raise exception 'not a member'; end if;
  select * into s from hm4_session(gid);
  select * into d from hm4_draws where group_id = gid and session_date = s.session_date;
  if found then return row_to_json(d); end if;
  if not s.window_closed then raise exception 'Focus window has not closed yet'; end if;
  select coalesce(string_agg(user_id::text || ':' || held_ms || ':' || extract(epoch from created_at)::text, '|' order by id), '')
    into agg from hm4_pulses where group_id = gid and session_date = s.session_date;
  seed := extensions.digest(convert_to(gid::text || s.session_date::text || agg, 'UTF8') || extensions.gen_random_bytes(16), 'sha256');
  n := ('x' || encode(substr(seed, 1, 7), 'hex'))::bit(56)::bigint % 10000;
  insert into hm4_draws (group_id, session_date, numbers, pulse_count, focuser_count, seed_hex)
  values (gid, s.session_date, lpad(n::text, 4, '0'),
          (select count(*) from hm4_pulses where group_id = gid and session_date = s.session_date),
          (select count(distinct user_id) from hm4_pulses where group_id = gid and session_date = s.session_date),
          encode(seed, 'hex'))
  on conflict (group_id, session_date) do nothing;
  select * into d from hm4_draws where group_id = gid and session_date = s.session_date;
  return row_to_json(d);
end $$;

create or replace function public.hm4_draws_for(p_token text, gid uuid)
returns json language plpgsql security definer set search_path = public as $$
declare u uuid := hm4_uid(p_token);
begin
  if not hm4_is_member(gid, u) then raise exception 'not a member'; end if;
  return coalesce((select json_agg(row_to_json(d) order by d.session_date desc) from
    (select * from hm4_draws where group_id = gid order by session_date desc limit 60) d), '[]'::json);
end $$;

create or replace function public.hm4_member_count(p_token text, gid uuid)
returns int language plpgsql security definer set search_path = public as $$
declare u uuid := hm4_uid(p_token);
begin
  if not hm4_is_member(gid, u) then raise exception 'not a member'; end if;
  return (select count(*) from hm4_members where group_id = gid);
end $$;

create or replace function public.hm4_set_official(p_token text, gid uuid, p_date date, p_result text)
returns void language plpgsql security definer set search_path = public as $$
declare u uuid := hm4_uid(p_token);
begin
  if not exists (select 1 from hm4_groups where id = gid and owner = u) then raise exception 'Only the group owner can enter results'; end if;
  if p_result !~ '^[0-9]{4}$' then raise exception 'Result must be 4 digits'; end if;
  update hm4_draws set official_result = p_result where group_id = gid and session_date = p_date;
end $$;

create or replace function public.hm4_update_schedule(p_token text, gid uuid, p_focus_time time, p_tz text)
returns void language plpgsql security definer set search_path = public as $$
declare u uuid := hm4_uid(p_token);
begin
  if not exists (select 1 from hm4_groups where id = gid and owner = u) then raise exception 'Only the group owner can change the schedule'; end if;
  if p_tz not in (select name from pg_timezone_names) then raise exception 'bad timezone'; end if;
  update hm4_groups set focus_time = p_focus_time, tz = p_tz where id = gid;
end $$;

-- ---------- Stripe (service role only; called by the stripe webhook edge function) ----------
create or replace function public.hm4_stripe_apply(p_event text, p_user uuid, p_customer text, p_subscription text, p_until timestamptz)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_event = 'activate' then
    update hm4_users set premium_until = greatest(coalesce(premium_until, now()), p_until),
      stripe_customer = coalesce(p_customer, stripe_customer), stripe_subscription = coalesce(p_subscription, stripe_subscription)
    where id = p_user;
  elsif p_event = 'renew' then
    update hm4_users set premium_until = greatest(coalesce(premium_until, now()), p_until) where stripe_subscription = p_subscription;
  elsif p_event = 'cancel' then
    update hm4_users set premium_until = least(coalesce(premium_until, now()), now()) where stripe_subscription = p_subscription;
  end if;
end $$;

-- ---------- Grants ----------
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'hm4\_%' loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;
grant execute on function
  public.hm4_me(text), public.hm4_my_groups(text),
  public.hm4_create_group(text, text, text, text, time, text), public.hm4_join_group(text, text, text),
  public.hm4_submit_pulse(text, uuid, int), public.hm4_reveal(text, uuid), public.hm4_draws_for(text, uuid),
  public.hm4_member_count(text, uuid), public.hm4_set_official(text, uuid, date, text),
  public.hm4_update_schedule(text, uuid, time, text)
to anon, authenticated;
grant execute on function public.hm4_stripe_apply(text, uuid, text, text, timestamptz) to service_role;
