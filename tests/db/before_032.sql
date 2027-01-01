insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'admin@example.org'),
  ('00000000-0000-0000-0000-000000000001', 'one@example.org'),
  ('00000000-0000-0000-0000-000000000002', 'two@example.org'),
  ('00000000-0000-0000-0000-00000000000b', 'blocked@example.org');
update public.profiles set role = 'admin', stripe_customer_id = 'cus_a' where email = 'admin@example.org';
update public.profiles set role = 'blocked_user', stripe_customer_id = 'cus_b' where email = 'blocked@example.org';
-- An account from before the trigger existed.
alter table auth.users disable trigger all;
insert into auth.users (id, email, created_at) values ('00000000-0000-0000-0000-000000000003', 'old@example.org', '2020-01-01');
alter table auth.users enable trigger all;

-- The finding itself: reading profiles as a signed-in user fails.
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-000000000001';
do $$ begin
  perform 1 from public.profiles;
  raise exception 'expected recursion';
exception when invalid_object_definition then null; end $$;
