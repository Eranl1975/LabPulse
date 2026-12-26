create schema dbtest;
create function dbtest.check(ok boolean, what text) returns void language plpgsql as
  $$ begin if ok is not true then raise exception 'FAILED: %', what; end if; end $$;
grant usage on schema dbtest to public;

-- ── Isolation ────────────────────────────────────────────────────────────
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-000000000001';
select dbtest.check((select array_agg(email) from public.profiles) = '{one@example.org}', 'a user reads only their own profile');
with u as (update public.profiles set role = 'admin' returning 1)
  select dbtest.check((select count(*) from u) = 0, 'a user cannot change any profile');
do $$ begin
  insert into public.profiles (id, role) values ('00000000-0000-0000-0000-000000000001', 'admin');
  raise exception 'FAILED: a user inserted a profile';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform public.sync_subscription('{}');
  raise exception 'FAILED: a user called sync_subscription';
exception when insufficient_privilege then null; end $$;
insert into public.query_history (user_id, technique, symptom_description) values (auth.uid(), 'HPLC', 'leak');
set request.jwt.claim.sub = '00000000-0000-0000-0000-000000000002';
select dbtest.check((select count(*) from public.query_history) = 0, 'history of another user is hidden');

set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select dbtest.check((select count(*) from public.profiles) = 5, 'an admin reads every profile');
with u as (update public.profiles set locked_until = null where email = 'two@example.org' returning 1)
  select dbtest.check((select count(*) from u) = 1, 'an admin updates a profile');

-- Every admin policy, then the same reads by the admin whose account is locked
reset role;
insert into public.subscriptions (user_id, stripe_subscription_id, stripe_customer_id, status)
  values ('00000000-0000-0000-0000-000000000002', 'sub_seen', 'cus_seen', 'canceled');
insert into public.admin_audit_logs (admin_id, action) values ('00000000-0000-0000-0000-00000000000a', 'test');
insert into public.usage_metrics (user_id, action) values ('00000000-0000-0000-0000-000000000002', 'query');
insert into public.source_refresh_runs values (1);
insert into public.agent_runs values (1);
create function dbtest.admin_view() returns text language sql as $$
  select concat_ws(',', (select count(*) from public.subscriptions), (select count(*) from public.admin_audit_logs),
    (select count(*) from public.query_history), (select count(*) from public.usage_metrics),
    (select count(*) from public.source_refresh_runs), (select count(*) from public.agent_runs)) $$;
set role authenticated;
select dbtest.check(dbtest.admin_view() = '1,1,1,1,1,1', 'an admin reads every admin table: ' || dbtest.admin_view());
reset role;
update public.profiles set locked_until = now() + interval '1 hour' where email = 'admin@example.org';
set role authenticated;
select dbtest.check(dbtest.admin_view() = '0,0,0,0,0,0', 'a locked admin reads nothing: ' || dbtest.admin_view());
reset role;
update public.profiles set locked_until = null where email = 'admin@example.org';
delete from public.subscriptions;

set role anon;
set request.jwt.claim.sub = '';
select dbtest.check((select count(*) from public.profiles) = 0, 'anonymous visitors read nothing');

-- ── Backfill ─────────────────────────────────────────────────────────────
reset role;
select dbtest.check((select trial_ends_at < now() and role = 'trial_user' from public.profiles where email = 'old@example.org'),
  'an account without a profile gets one, without a fresh trial');

-- ── Billing ──────────────────────────────────────────────────────────────
grant create on schema dbtest to service_role;
set role service_role;
create function dbtest.sync(u text, c text, s text, st text) returns void language sql as $$
  select public.sync_subscription(jsonb_build_object('user_id', '00000000-0000-0000-0000-00000000000' || u,
    'stripe_customer_id', c, 'stripe_subscription_id', s, 'status', st, 'cancel_at_period_end', false)) $$;
create function dbtest.prof(u text) returns text language sql as $$
  select role || '/' || subscription_status || '/' || coalesce(stripe_subscription_id, '-') from public.profiles
  where id = ('00000000-0000-0000-0000-00000000000' || u)::uuid $$;

select dbtest.sync('1', 'cus_1', 'sub_1', 'active');
select dbtest.check(dbtest.prof('1') = 'paid_user/active/sub_1', 'an active subscription gives paid access');
select dbtest.sync('b', 'cus_b', 'sub_b', 'active');
select dbtest.check(dbtest.prof('b') = 'blocked_user/active/sub_b', 'billing does not unblock');
select dbtest.sync('a', 'cus_a', 'sub_a', 'canceled');
select dbtest.check(dbtest.prof('a') = 'admin/canceled/sub_a', 'billing does not demote an admin');
select dbtest.sync('1', 'cus_1', 'sub_1', s) from unnest(array['incomplete', 'paused', 'past_due', 'unpaid']) s;
select dbtest.check(dbtest.prof('1') = 'trial_user/unpaid/sub_1', 'every Stripe state is storable');
select dbtest.sync('1', 'cus_1', 'sub_2', 'active');
select dbtest.sync('1', 'cus_1', 'sub_1', 'canceled');
select dbtest.check(dbtest.prof('1') = 'paid_user/active/sub_2', 'a late event for an old subscription changes nothing');

do $$ begin
  perform dbtest.sync('2', 'cus_1', 'sub_2', 'active');
  raise exception 'FAILED: subscription moved to another user';
exception when raise_exception then
  if sqlerrm like 'FAILED%' then raise; end if;
end $$;
select dbtest.check((select count(*) from public.subscriptions where user_id = '00000000-0000-0000-0000-000000000002') = 0,
  'a refused sync leaves no half-written subscription');

-- Two events read from Stripe in one order and saved in the other
create function dbtest.sync_at(st text, at timestamptz) returns void language sql as $$
  select public.sync_subscription(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000002', 'synced_at', at,
    'stripe_customer_id', 'cus_t', 'stripe_subscription_id', 'sub_t', 'status', st, 'cancel_at_period_end', false)) $$;
select dbtest.sync_at('past_due', '2026-01-01 10:00:02Z');
select dbtest.sync_at('active', '2026-01-01 10:00:01Z');
select dbtest.check(dbtest.prof('2') = 'trial_user/past_due/sub_t', 'an older state does not replace a newer one');
select dbtest.sync_at('active', '2026-01-01 10:00:03Z');
select dbtest.check(dbtest.prof('2') = 'paid_user/active/sub_t', 'a newer state is saved');
select dbtest.sync_at('incomplete_expired', '2026-01-01 10:00:04Z');
select dbtest.sync_at('active', '2026-01-01 10:00:05Z');
select dbtest.check(dbtest.prof('2') = 'trial_user/incomplete_expired/sub_t', 'an ended subscription stays ended');

-- A second Stripe customer of the same user, and two paid subscriptions at once
select dbtest.sync('1', 'cus_other', 'sub_9', 'active');
select dbtest.check(dbtest.prof('1') = 'paid_user/active/sub_2', 'a second active subscription is accepted');
select dbtest.sync('1', 'cus_1', 'sub_2', 'canceled');
select dbtest.check(dbtest.prof('1') = 'paid_user/active/sub_9', 'the other active subscription keeps the access');
select dbtest.check((select stripe_customer_id from public.profiles where email = 'one@example.org') = 'cus_other',
  'the profile points at the customer who pays');
do $$ begin
  perform dbtest.sync('2', 'cus_1', 'sub_x', 'active');
  raise exception 'FAILED: a customer of one user was used by another';
exception when raise_exception then
  if sqlerrm like 'FAILED%' then raise; end if;
end $$;
select dbtest.sync('1', 'cus_other', 'sub_9', 'canceled');
select dbtest.check(dbtest.prof('1') = 'trial_user/canceled/sub_9', 'access ends with the last active subscription');
select dbtest.sync('2', 'cus_p', 'sub_p', 'paused');
