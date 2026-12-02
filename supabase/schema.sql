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
