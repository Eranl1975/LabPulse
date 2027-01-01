-- 032: Access control and billing sync.
-- Apply it BEFORE deploying the matching application code: see
-- docs/access-billing-rollout.md. Rollback: supabase/rollback/032_access_and_billing_down.sql
--
-- Written for the live schema, which never received 012_subscriptions or
-- 013_admin_audit: both tables are created here when missing. Row access goes
-- through current_user_is_admin(), which also refuses a locked admin.

begin;

-- Tables from 012 and 013 that production never received.
create table if not exists public.subscriptions (
  id                     uuid        primary key default gen_random_uuid(),
  user_id                uuid        not null references auth.users(id) on delete cascade,
  stripe_subscription_id text        not null unique,
  stripe_customer_id     text        not null,
  stripe_price_id        text,
  status                 text        not null,
  current_period_start   timestamptz,
  current_period_end     timestamptz,
  cancel_at_period_end   boolean     not null default false,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
alter table public.subscriptions enable row level security;
create index if not exists subscriptions_user_id_idx on public.subscriptions (user_id);
create index if not exists subscriptions_customer_idx on public.subscriptions (stripe_customer_id);
drop trigger if exists subscriptions_updated_at on public.subscriptions;
create trigger subscriptions_updated_at before update on public.subscriptions
  for each row execute function public.set_updated_at();
drop policy if exists subscriptions_select_own on public.subscriptions;
create policy subscriptions_select_own on public.subscriptions for select to authenticated
  using ((select auth.uid()) = user_id);

create table if not exists public.admin_audit_logs (
  id             bigserial   primary key,
  admin_id       uuid        not null references auth.users(id),
  admin_email    text,
  action         text        not null,
  target_user_id uuid        references auth.users(id),
  target_email   text,
  details        jsonb,
  ip_address     text,
  created_at     timestamptz not null default now()
);
alter table public.admin_audit_logs enable row level security;

-- Evaluate the current user's role without recursively invoking profiles RLS.
create or replace function public.current_user_is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
      and (locked_until is null or locked_until <= now()));
$$;
revoke all on function public.current_user_is_admin() from public, anon;
grant execute on function public.current_user_is_admin() to authenticated, service_role;

-- profiles_insert_trigger let any caller insert a profile with any role. New
-- profiles come only from handle_new_user(), which does not depend on RLS.
drop policy if exists profiles_select on public.profiles;
drop policy if exists profiles_select_own on public.profiles;
drop policy if exists profiles_select_admin on public.profiles;
drop policy if exists profiles_update_admin on public.profiles;
drop policy if exists profiles_insert_trigger on public.profiles;
create policy profiles_select_own on public.profiles for select to authenticated
  using (id = (select auth.uid()));
create policy profiles_select_admin on public.profiles for select to authenticated
  using ((select public.current_user_is_admin()));
create policy profiles_update_admin on public.profiles for update to authenticated
  using ((select public.current_user_is_admin())) with check ((select public.current_user_is_admin()));

-- The other admin policies read the role directly, so a locked admin still passed.
drop policy if exists subscriptions_select_admin on public.subscriptions;
create policy subscriptions_select_admin on public.subscriptions for select to authenticated
  using ((select public.current_user_is_admin()));
drop policy if exists admin_audit_select_admin on public.admin_audit_logs;
create policy admin_audit_select_admin on public.admin_audit_logs for select to authenticated
  using ((select public.current_user_is_admin()));
drop policy if exists admin_audit_insert_admin on public.admin_audit_logs;
create policy admin_audit_insert_admin on public.admin_audit_logs for insert to authenticated
  with check ((select public.current_user_is_admin()));
drop policy if exists query_history_admin on public.query_history;
create policy query_history_admin on public.query_history for select to authenticated
  using ((select public.current_user_is_admin()));
drop policy if exists usage_metrics_admin on public.usage_metrics;
create policy usage_metrics_admin on public.usage_metrics for all to authenticated
  using ((select public.current_user_is_admin())) with check ((select public.current_user_is_admin()));
drop policy if exists "Admins can read refresh runs" on public.source_refresh_runs;
create policy "Admins can read refresh runs" on public.source_refresh_runs for select to authenticated
  using ((select public.current_user_is_admin()));
drop policy if exists "Admins can read agent runs" on public.agent_runs;
create policy "Admins can read agent runs" on public.agent_runs for select to authenticated
  using ((select public.current_user_is_admin()));

alter table public.profiles drop constraint if exists profiles_subscription_status_check;
alter table public.profiles add constraint profiles_subscription_status_check
  check (subscription_status in ('none','active','trialing','past_due','unpaid','canceled',
                                 'incomplete','incomplete_expired','paused'));

-- One transaction for both records. Only the billing backend may invoke this.
create or replace function public.sync_subscription(payload jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  sub public.subscriptions;
  best public.subscriptions;
  old public.subscriptions;
  linked text;
begin
  sub := jsonb_populate_record(null::public.subscriptions, payload);

  -- Lock the profile, so that two events for one user are handled in turn.
  select stripe_subscription_id into linked from public.profiles where id = sub.user_id for update;
  if not found then raise exception 'Missing billing profile'; end if;

  -- A user may have several Stripe customers (the webhook reads the owner from
  -- Stripe), but a customer never belongs to two users.
  if exists (select 1 from public.profiles
             where stripe_customer_id = sub.stripe_customer_id and id <> sub.user_id)
     or exists (select 1 from public.subscriptions
                where stripe_customer_id = sub.stripe_customer_id and user_id <> sub.user_id) then
    raise exception 'Customer belongs to another user';
  end if;

  select * into old from public.subscriptions where stripe_subscription_id = sub.stripe_subscription_id;
  if old.user_id = sub.user_id and old.stripe_customer_id = sub.stripe_customer_id
     and old.status in ('canceled','incomplete_expired') and sub.status <> old.status then
    return; -- Stripe never reopens these two, so the event was read before the end
  end if;

  insert into public.subscriptions
    (user_id, stripe_subscription_id, stripe_customer_id, stripe_price_id, status,
     current_period_start, current_period_end, cancel_at_period_end)
  values (sub.user_id, sub.stripe_subscription_id, sub.stripe_customer_id, sub.stripe_price_id,
          sub.status, sub.current_period_start, sub.current_period_end, sub.cancel_at_period_end)
  on conflict (stripe_subscription_id) do update set
    stripe_price_id = excluded.stripe_price_id, status = excluded.status,
    current_period_start = excluded.current_period_start, current_period_end = excluded.current_period_end,
    cancel_at_period_end = excluded.cancel_at_period_end, updated_at = now()
  where subscriptions.user_id = excluded.user_id and subscriptions.stripe_customer_id = excluded.stripe_customer_id;
  if not found then raise exception 'Subscription owner mismatch'; end if;

  -- Access follows all subscriptions of the user, not only the one in this event:
  -- a paying one first, then one that has not ended, then the one already linked, then the newest.
  select * into best from public.subscriptions s where s.user_id = sub.user_id
  order by s.status in ('active','trialing') desc,
           s.status not in ('canceled','incomplete_expired') desc,
           s.stripe_subscription_id is not distinct from linked desc,
           s.created_at desc, s.id
  limit 1;

  -- The security roles (admin, blocked_user) are never changed by billing.
  update public.profiles set stripe_customer_id = best.stripe_customer_id,
    stripe_subscription_id = best.stripe_subscription_id,
    subscription_status = best.status, subscription_period_end = best.current_period_end,
    role = case when role in ('admin','blocked_user') then role
                when best.status in ('active','trialing') then 'paid_user' else 'trial_user' end
  where id = sub.user_id;
end;
$$;
revoke all on function public.sync_subscription(jsonb) from public, anon, authenticated;
grant execute on function public.sync_subscription(jsonb) to service_role;

-- Earlier checkouts could save the subscription without saving the customer
-- on profiles. Match only the subscription already linked to that profile.
update public.profiles p set stripe_customer_id = s.stripe_customer_id
from public.subscriptions s
where p.id = s.user_id and p.stripe_subscription_id = s.stripe_subscription_id
  and p.stripe_customer_id is null
  and not exists (select 1 from public.profiles other where other.stripe_customer_id = s.stripe_customer_id);

-- The auth trigger creates all new profiles. Cover accounts created before it
-- was installed without restarting the trial at migration time.
insert into public.profiles (id, email, trial_ends_at)
select id, email, created_at + interval '14 days' from auth.users
on conflict (id) do nothing;

commit;
