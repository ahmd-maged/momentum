create table public.momentum_state (
  user_id uuid primary key references auth.users(id) on delete cascade default auth.uid(),
  data jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.momentum_state enable row level security;
create policy "momentum: own row read" on public.momentum_state for select to authenticated using ((select auth.uid()) = user_id);
create policy "momentum: own row insert" on public.momentum_state for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "momentum: own row update" on public.momentum_state for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "momentum: own row delete" on public.momentum_state for delete to authenticated using ((select auth.uid()) = user_id);
revoke all on public.momentum_state from anon;
grant select, insert, update, delete on public.momentum_state to authenticated;

-- Lets a signed-in user delete their own auth account (cascades to their data).
create or replace function public.momentum_delete_me()
returns void language sql security definer set search_path = '' as $$
  delete from auth.users where id = auth.uid();
$$;
revoke all on function public.momentum_delete_me() from public, anon;
grant execute on function public.momentum_delete_me() to authenticated;

-- ===========================================================================
-- Notifications + calendar feed
-- ===========================================================================
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- Server-only data: not exposed through the REST API.
create schema if not exists momentum_private;
revoke all on schema momentum_private from public, anon, authenticated;
create table momentum_private.config (key text primary key, value text not null);   -- cron_secret, vapid_public, vapid_private
create table momentum_private.calendar_tokens (
  user_id uuid primary key references auth.users(id) on delete cascade,
  token text not null unique
);
create table momentum_private.push_sent (
  user_id uuid not null references auth.users(id) on delete cascade,
  key text not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, key)
);
insert into momentum_private.config (key, value) values ('cron_secret', encode(extensions.gen_random_bytes(32), 'hex'));

create table public.momentum_notify_prefs (
  user_id uuid primary key references auth.users(id) on delete cascade default auth.uid(),
  tz text not null default 'UTC',
  lang text not null default 'en' check (lang in ('en','ar')),
  task_lead_min int not null default 15 check (task_lead_min between -1 and 1440),  -- -1 = off
  morning_time text default '08:00' check (morning_time is null or morning_time ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  evening_time text default '20:00' check (evening_time is null or evening_time ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  updated_at timestamptz not null default now()
);
alter table public.momentum_notify_prefs enable row level security;
create policy "momentum prefs: own read" on public.momentum_notify_prefs for select to authenticated using ((select auth.uid()) = user_id);
create policy "momentum prefs: own insert" on public.momentum_notify_prefs for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "momentum prefs: own update" on public.momentum_notify_prefs for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
revoke all on public.momentum_notify_prefs from anon;
grant select, insert, update on public.momentum_notify_prefs to authenticated;

create table public.momentum_push_subscriptions (
  endpoint text primary key,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now()
);
create index on public.momentum_push_subscriptions (user_id);
alter table public.momentum_push_subscriptions enable row level security;
create policy "momentum push: own read" on public.momentum_push_subscriptions for select to authenticated using ((select auth.uid()) = user_id);
create policy "momentum push: own insert" on public.momentum_push_subscriptions for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "momentum push: own update" on public.momentum_push_subscriptions for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "momentum push: own delete" on public.momentum_push_subscriptions for delete to authenticated using ((select auth.uid()) = user_id);
revoke all on public.momentum_push_subscriptions from anon;
grant select, insert, update, delete on public.momentum_push_subscriptions to authenticated;

create or replace function public.momentum_calendar_token(reset boolean default false)
returns text language plpgsql security definer set search_path = '' as $$
declare t text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if reset then delete from momentum_private.calendar_tokens where user_id = auth.uid(); end if;
  select token into t from momentum_private.calendar_tokens where user_id = auth.uid();
  if t is null then
    t := encode(extensions.gen_random_bytes(24), 'hex');
    insert into momentum_private.calendar_tokens (user_id, token) values (auth.uid(), t);
  end if;
  return t;
end $$;
revoke all on function public.momentum_calendar_token(boolean) from public, anon;
grant execute on function public.momentum_calendar_token(boolean) to authenticated;

create or replace function public.momentum_vapid_public_key()
returns text language sql stable security definer set search_path = '' as $$
  select value from momentum_private.config where key = 'vapid_public';
$$;
grant execute on function public.momentum_vapid_public_key() to anon, authenticated;

-- Run the reminder job every minute.
select cron.schedule('momentum-push-every-minute', '* * * * *', $$
  select net.http_post(
    url := 'https://pnbkyijdhsyigunlhmwd.supabase.co/functions/v1/momentum-push',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', (select value from momentum_private.config where key = 'cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
$$);

-- ===========================================================================
-- Sign-up rate limiting (used by the momentum-signup Edge Function)
-- ===========================================================================
create table momentum_private.signup_attempts (
  id bigint generated always as identity primary key,
  ip text not null,
  at timestamptz not null default now()
);
create index on momentum_private.signup_attempts (ip, at);
create index on momentum_private.signup_attempts (at);
