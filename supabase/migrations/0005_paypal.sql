-- Hivemind 4 — PayPal subscriptions ($14.99/mo, 7-day free trial). All service-role only.
alter table public.hm4_users add column if not exists paypal_subscription text unique;
alter table public.hm4_users add column if not exists paypal_status text;

create table if not exists public.hm4_settings (
  key   text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
alter table public.hm4_settings enable row level security;
revoke all on public.hm4_settings from anon, authenticated;

create or replace function public.hm4_setting_get(p_key text)
returns text language sql stable security definer set search_path = public as $$
  select value from hm4_settings where key = p_key;
$$;
create or replace function public.hm4_setting_set(p_key text, p_value text)
returns void language sql security definer set search_path = public as $$
  insert into hm4_settings (key, value) values (p_key, p_value)
  on conflict (key) do update set value = excluded.value, updated_at = now();
$$;

-- Who is this device, and which PayPal subscription do they have?
create or replace function public.hm4_paypal_ctx(p_token text)
returns json language plpgsql security definer set search_path = public as $$
declare u uuid := hm4_uid(p_token);
begin
  return (select json_build_object('user_id', id, 'subscription', paypal_subscription, 'status', paypal_status,
                                   'premium_until', premium_until) from hm4_users where id = u);
end $$;

-- Apply what PayPal says about a subscription.
--   p_user given  -> bind the subscription to that user (first activation)
--   p_until given -> premium runs at least until then
--   status SUSPENDED (payment failed) -> premium ends now
create or replace function public.hm4_paypal_apply(p_user uuid, p_sub text, p_status text, p_until timestamptz)
returns json language plpgsql security definer set search_path = public as $$
declare uid uuid;
begin
  if p_user is not null then
    update hm4_users set paypal_subscription = null where paypal_subscription = p_sub and id <> p_user;
    update hm4_users set paypal_subscription = p_sub where id = p_user;
  end if;
  select id into uid from hm4_users where paypal_subscription = p_sub;
  if uid is null then return json_build_object('ok', false, 'reason', 'unknown subscription'); end if;
  update hm4_users set
    paypal_status = p_status,
    premium_until = case
      when p_status = 'SUSPENDED' then least(coalesce(premium_until, now()), now())
      when p_until is not null then greatest(coalesce(premium_until, now()), p_until)
      else premium_until end
  where id = uid;
  return json_build_object('ok', true, 'user_id', uid, 'premium', hm4_premium(uid));
end $$;

-- Hive Key linking now also carries a PayPal subscription across devices.
create or replace function public.hm4_link_device(p_token text, p_key text)
returns json language plpgsql security definer set search_path = public as $$
declare me uuid := hm4_uid(p_token); h text := encode(extensions.digest(p_token, 'sha256'), 'hex');
        k text := hm4_key_norm(p_key); target uuid; old hm4_users;
begin
  if (select count(*) from hm4_key_attempts where token_hash = h and at > now() - interval '1 hour') >= 10 then
    raise exception 'Too many tries — wait an hour and try again';
  end if;
  if length(k) <> 20 then
    insert into hm4_key_attempts (token_hash) values (h);
    return json_build_object('error', 'That doesn''t look like a Hive Key (HIVE-XXXXX-XXXXX-XXXXX-XXXXX)');
  end if;
  select id into target from hm4_users where key_hash = encode(extensions.digest(k, 'sha256'), 'hex');
  if target is null then
    insert into hm4_key_attempts (token_hash) values (h);
    return json_build_object('error', 'Hive Key not found — check it and try again');
  end if;
  if target = me then return hm4_account(p_token); end if;

  select * into old from hm4_users where id = me;
  insert into hm4_members (group_id, user_id, display_name, joined_at)
    select group_id, target, display_name, joined_at from hm4_members where user_id = me
    on conflict (group_id, user_id) do nothing;
  delete from hm4_members where user_id = me;
  update hm4_groups set owner = target where owner = me;
  update hm4_pulses set user_id = target where user_id = me;
  update hm4_users set paypal_subscription = null where id = me;           -- free the unique slot first
  update hm4_users set
    premium_until = greatest(premium_until, old.premium_until),
    stripe_customer = coalesce(stripe_customer, old.stripe_customer),
    stripe_subscription = coalesce(stripe_subscription, old.stripe_subscription),
    paypal_subscription = coalesce(paypal_subscription, old.paypal_subscription),
    paypal_status = case when paypal_subscription is null then old.paypal_status else paypal_status end
  where id = target;
  update hm4_devices set user_id = target where user_id = me;
  delete from hm4_users where id = me and old.key_hash is null;
  return hm4_account(p_token);
end $$;

-- hm4_account also reports how Premium is paid (so the app can show "manage in PayPal")
create or replace function public.hm4_account(p_token text)
returns json language plpgsql security definer set search_path = public as $$
declare u uuid := hm4_uid(p_token);
begin
  return (select json_build_object(
    'id', x.id, 'premium', hm4_premium(x.id), 'premium_until', x.premium_until,
    'has_key', x.key_hash is not null, 'key_created_at', x.key_created_at,
    'devices', (select count(*) from hm4_devices d where d.user_id = x.id),
    'groups', (select count(*) from hm4_members m where m.user_id = x.id),
    'paypal', x.paypal_subscription is not null, 'paypal_status', x.paypal_status)
  from hm4_users x where x.id = u);
end $$;

revoke execute on function public.hm4_setting_get(text), public.hm4_setting_set(text, text),
  public.hm4_paypal_ctx(text), public.hm4_paypal_apply(uuid, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.hm4_setting_get(text), public.hm4_setting_set(text, text),
  public.hm4_paypal_ctx(text), public.hm4_paypal_apply(uuid, text, text, timestamptz) to service_role;
revoke execute on function public.hm4_link_device(text, text), public.hm4_account(text) from public;
grant execute on function public.hm4_link_device(text, text), public.hm4_account(text) to anon, authenticated;
