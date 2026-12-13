-- Hivemind 4 — accounts: many devices per user + a "Hive Key" recovery code.
-- A Hive Key is 20 random base32 chars (100 bits). Only its SHA-256 is stored.

create table if not exists public.hm4_devices (
  token_hash text primary key,
  user_id    uuid not null references public.hm4_users(id) on delete cascade,
  created_at timestamptz not null default now(),
  last_seen  timestamptz not null default now()
);
create index if not exists hm4_devices_user_idx on public.hm4_devices (user_id);

create table if not exists public.hm4_key_attempts (
  id         bigserial primary key,
  token_hash text not null,
  at         timestamptz not null default now()
);
create index if not exists hm4_key_attempts_idx on public.hm4_key_attempts (token_hash, at);

alter table public.hm4_users alter column token_hash drop not null;
alter table public.hm4_users add column if not exists key_hash text unique;
alter table public.hm4_users add column if not exists key_created_at timestamptz;

-- Existing users keep working: their current device becomes their first device.
insert into public.hm4_devices (token_hash, user_id)
select token_hash, id from public.hm4_users where token_hash is not null
on conflict (token_hash) do nothing;

alter table public.hm4_devices      enable row level security;
alter table public.hm4_key_attempts enable row level security;
revoke all on public.hm4_devices, public.hm4_key_attempts from anon, authenticated;

-- Device token -> user (creates a new user on first visit)
create or replace function public.hm4_uid(p_token text)
returns uuid language plpgsql security definer set search_path = public as $$
declare h text; u uuid; seen timestamptz;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then raise exception 'bad device token'; end if;
  h := encode(extensions.digest(p_token, 'sha256'), 'hex');
  select user_id, last_seen into u, seen from hm4_devices where token_hash = h;
  if u is null then
    insert into hm4_users default values returning id into u;
    insert into hm4_devices (token_hash, user_id) values (h, u)
    on conflict (token_hash) do nothing;
    select user_id into u from hm4_devices where token_hash = h;   -- concurrent first-visit safety
  elsif seen < now() - interval '1 day' then
    update hm4_devices set last_seen = now() where token_hash = h;
  end if;
  return u;
end $$;

create or replace function public.hm4_key_norm(p_key text)
returns text language sql immutable as $$
  select translate(regexp_replace(regexp_replace(upper(coalesce(p_key, '')), '^\s*HIVE[-\s]*', ''), '[^0-9A-Z]', '', 'g'), 'OIL', '011');
$$;

create or replace function public.hm4_account(p_token text)
returns json language plpgsql security definer set search_path = public as $$
declare u uuid := hm4_uid(p_token);
begin
  return (select json_build_object(
    'id', x.id, 'premium', hm4_premium(x.id), 'premium_until', x.premium_until,
    'has_key', x.key_hash is not null, 'key_created_at', x.key_created_at,
    'devices', (select count(*) from hm4_devices d where d.user_id = x.id),
    'groups', (select count(*) from hm4_members m where m.user_id = x.id))
  from hm4_users x where x.id = u);
end $$;

-- Create (or replace) this account's Hive Key. The plain key is returned once and never stored.
create or replace function public.hm4_create_key(p_token text)
returns text language plpgsql security definer set search_path = public as $$
declare u uuid := hm4_uid(p_token); alphabet text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
        b bytea; k text := ''; i int;
begin
  loop
    b := extensions.gen_random_bytes(20); k := '';
    for i in 0..19 loop k := k || substr(alphabet, (get_byte(b, i) % 32) + 1, 1); end loop;
    exit when not exists (select 1 from hm4_users where key_hash = encode(extensions.digest(k, 'sha256'), 'hex'));
  end loop;
  update hm4_users set key_hash = encode(extensions.digest(k, 'sha256'), 'hex'), key_created_at = now() where id = u;
  return 'HIVE-' || substr(k, 1, 5) || '-' || substr(k, 6, 5) || '-' || substr(k, 11, 5) || '-' || substr(k, 16, 5);
end $$;

-- Use a Hive Key on this device: this device joins that account, and anything this device
-- had on its own (groups, pulses, Premium) is merged in.
create or replace function public.hm4_link_device(p_token text, p_key text)
returns json language plpgsql security definer set search_path = public as $$
declare me uuid := hm4_uid(p_token); h text := encode(extensions.digest(p_token, 'sha256'), 'hex');
        k text := hm4_key_norm(p_key); target uuid; old hm4_users;
begin
  if (select count(*) from hm4_key_attempts where token_hash = h and at > now() - interval '1 hour') >= 10 then
    raise exception 'Too many tries — wait an hour and try again';
  end if;
  if length(k) <> 20 then
    insert into hm4_key_attempts (token_hash) values (h);   -- recorded: we return (not raise) so it sticks
    return json_build_object('error', 'That doesn''t look like a Hive Key (HIVE-XXXXX-XXXXX-XXXXX-XXXXX)');
  end if;
  select id into target from hm4_users where key_hash = encode(extensions.digest(k, 'sha256'), 'hex');
  if target is null then
    insert into hm4_key_attempts (token_hash) values (h);
    return json_build_object('error', 'Hive Key not found — check it and try again');
  end if;
  if target = me then return hm4_account(p_token); end if;

  select * into old from hm4_users where id = me;
  -- merge this device's own data into the target account
  insert into hm4_members (group_id, user_id, display_name, joined_at)
    select group_id, target, display_name, joined_at from hm4_members where user_id = me
    on conflict (group_id, user_id) do nothing;
  delete from hm4_members where user_id = me;
  update hm4_groups set owner = target where owner = me;
  update hm4_pulses set user_id = target where user_id = me;
  update hm4_users set
    premium_until = greatest(premium_until, old.premium_until),
    stripe_customer = coalesce(stripe_customer, old.stripe_customer),
    stripe_subscription = coalesce(stripe_subscription, old.stripe_subscription)
  where id = target;
  update hm4_devices set user_id = target where user_id = me;
  delete from hm4_users where id = me and old.key_hash is null;   -- a keyless leftover account is gone
  return hm4_account(p_token);
end $$;

-- Grants: helpers private, client RPCs public
revoke execute on function public.hm4_key_norm(text) from public, anon, authenticated;
revoke execute on function public.hm4_uid(text) from public, anon, authenticated;
revoke execute on function public.hm4_account(text), public.hm4_create_key(text), public.hm4_link_device(text, text) from public;
grant execute on function public.hm4_account(text), public.hm4_create_key(text), public.hm4_link_device(text, text) to anon, authenticated;
