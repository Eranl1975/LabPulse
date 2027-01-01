-- Production as found on 2027-01-01: no 012/013, the recursion fix from
-- fix_rls_recursion_and_initplan, and the open insert policy.
create schema if not exists private;
create function private.is_admin() returns boolean language sql stable security definer set search_path = '' as
  $$ select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin') $$;
grant usage on schema private to authenticated;
drop policy if exists profiles_select_own on public.profiles;
drop policy if exists profiles_select_admin on public.profiles;
drop policy if exists profiles_update_admin on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select private.is_admin()));
create policy profiles_update_admin on public.profiles for update to authenticated
  using ((select private.is_admin()));
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'admin@example.org'),
  ('00000000-0000-0000-0000-000000000001', 'one@example.org');
update public.profiles set role = 'admin' where email = 'admin@example.org';
alter table auth.users disable trigger all;
insert into auth.users (id, email) values ('00000000-0000-0000-0000-000000000003', 'old@example.org');
alter table auth.users enable trigger all;
