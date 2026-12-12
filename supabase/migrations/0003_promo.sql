-- Hivemind 4 — Promo team (Kimi + Grok). Service-role only; nothing here is callable by the public.
create table if not exists public.hm4_promo_runs (
  slot       text primary key,               -- e.g. 2026-12-12#1  (3 slots per day, ET) or dry:2026-12-12T08
  created_at timestamptz not null default now()
);
create table if not exists public.hm4_promo_posts (
  id         bigserial primary key,
  slot       text not null,
  platform   text not null,                  -- x | telegram | discord | drafts
  author     text not null,                  -- kimi | grok
  body       text not null,
  ok         boolean not null,
  detail     text,
  created_at timestamptz not null default now()
);
create index if not exists hm4_promo_posts_created_idx on public.hm4_promo_posts (created_at desc);
alter table public.hm4_promo_runs  enable row level security;
alter table public.hm4_promo_posts enable row level security;
revoke all on public.hm4_promo_runs, public.hm4_promo_posts from anon, authenticated;

-- Claim a run slot exactly once (the lock that keeps the bot from ever double-posting)
create or replace function public.hm4_promo_claim(p_slot text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  insert into hm4_promo_runs (slot) values (p_slot);
  return true;
exception when unique_violation then
  return false;
end $$;

create or replace function public.hm4_promo_recent(p_limit int default 12)
returns json language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(body), '[]'::json) from (
    select body from hm4_promo_posts where ok and platform <> 'drafts' order by created_at desc limit least(p_limit, 30)) x;
$$;

create or replace function public.hm4_promo_log(p_slot text, p_platform text, p_author text, p_body text, p_ok boolean, p_detail text)
returns void language sql security definer set search_path = public as $$
  insert into hm4_promo_posts (slot, platform, author, body, ok, detail)
  values (p_slot, p_platform, p_author, left(p_body, 4000), p_ok, left(p_detail, 500));
$$;

revoke execute on function public.hm4_promo_claim(text), public.hm4_promo_recent(int),
  public.hm4_promo_log(text, text, text, text, boolean, text) from public, anon, authenticated;
grant execute on function public.hm4_promo_claim(text), public.hm4_promo_recent(int),
  public.hm4_promo_log(text, text, text, text, boolean, text) to service_role;
