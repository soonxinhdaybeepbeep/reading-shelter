-- Lets an iPhone Shortcut save a highlight as a quote without signing in.
-- The app creates a long random token for you; the Shortcut sends it with the text.
-- Run once in Supabase: SQL Editor > New query > paste > Run.

create table if not exists public.inbox_tokens (
  token text primary key check (length(token) >= 32),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.inbox_tokens enable row level security;
drop policy if exists "own tokens" on public.inbox_tokens;
create policy "own tokens" on public.inbox_tokens for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

create or replace function public.save_quote(p_token text, p_text text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid;
begin
  select user_id into uid from public.inbox_tokens where token = p_token;
  if uid is null then
    raise exception 'Unknown Shelter link. Make a new one in Settings.';
  end if;
  if p_text is null or length(trim(p_text)) = 0 then
    raise exception 'Nothing to save.';
  end if;
  if length(p_text) > 20000 then
    raise exception 'That text is too long.';
  end if;
  insert into public.items (id, user_id, kind, data, updated_at)
  values ('in-' || gen_random_uuid()::text, uid, 'quote',
          jsonb_build_object('text', p_text, 'raw', true, 'added', now()), now());
  return 'Saved to Shelter';
end;
$$;

revoke all on function public.save_quote(text, text) from public;
grant execute on function public.save_quote(text, text) to anon, authenticated;
