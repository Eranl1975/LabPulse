create schema dbtest;
create function dbtest.check(ok boolean, what text) returns void language plpgsql as
  $$ begin if ok is not true then raise exception 'FAILED: %', what; end if; end $$;
grant usage on schema dbtest to public;
select dbtest.check(to_regclass('public.subscriptions') is not null, 'subscriptions created');
select dbtest.check(to_regclass('public.admin_audit_logs') is not null, 'admin_audit_logs created');
select dbtest.check(not exists (select 1 from pg_policies where tablename = 'profiles'
  and policyname in ('profiles_select', 'profiles_insert_trigger')), 'old profile policies removed');
select dbtest.check((select count(*) from auth.users u left join public.profiles p on p.id = u.id where p.id is null) = 0, 'every account has a profile');
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-000000000001';
select dbtest.check((select count(*) from public.profiles) = 1, 'a user reads only their own profile');
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select dbtest.check((select count(*) from public.profiles) = 3, 'an admin reads every profile');
reset role;
update public.profiles set locked_until = now() + interval '1 hour' where email = 'admin@example.org';
set role authenticated;
select dbtest.check((select count(*) from public.profiles) = 1, 'a locked admin reads only their own profile');
reset role;
