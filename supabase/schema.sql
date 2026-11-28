-- Run once in Supabase: SQL Editor > New query > paste > Run.
create table if not exists public.items (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  kind text not null,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  deleted boolean not null default false
);
create index if not exists items_user_updated on public.items (user_id, updated_at);
alter table public.items enable row level security;
drop policy if exists "own rows" on public.items;
create policy "own rows" on public.items for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
