-- Run once in the TruVue Supabase SQL editor.
-- The truvue schema must be included in Data API exposed schemas.
create table if not exists truvue.user_cases (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  reference text not null default '',
  case_date text not null default '',
  archive_key text not null,
  updated_at timestamptz not null default now()
);
create index if not exists user_cases_user_id_idx on truvue.user_cases(user_id);
alter table truvue.user_cases enable row level security;
grant usage on schema truvue to authenticated;
grant select, insert, update, delete on truvue.user_cases to authenticated;
revoke all on truvue.user_cases from anon;

drop policy if exists "Read own cases" on truvue.user_cases;
create policy "Read own cases" on truvue.user_cases for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists "Insert own cases" on truvue.user_cases;
create policy "Insert own cases" on truvue.user_cases for insert to authenticated
  with check ((select auth.uid()) = user_id);
drop policy if exists "Update own cases" on truvue.user_cases;
create policy "Update own cases" on truvue.user_cases for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "Delete own cases" on truvue.user_cases;
create policy "Delete own cases" on truvue.user_cases for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Upload own case archives" on storage.objects;
create policy "Upload own case archives" on storage.objects for insert to authenticated
  with check (bucket_id = 'truvue-cases' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "Read own case archives" on storage.objects;
create policy "Read own case archives" on storage.objects for select to authenticated
  using (bucket_id = 'truvue-cases' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "Delete own case archives" on storage.objects;
create policy "Delete own case archives" on storage.objects for delete to authenticated
  using (bucket_id = 'truvue-cases' and (storage.foldername(name))[1] = (select auth.uid())::text);
