-- 031: Access control and billing sync.
-- NOT applied to production by the change that added it. Apply it BEFORE
-- deploying the matching application code: see docs/access-billing-rollout.md.
-- Rollback: supabase/rollback/031_access_and_billing_down.sql

begin;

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
drop policy if exists profiles_select_admin on public.profiles;
drop policy if exists profiles_update_admin on public.profiles;
drop policy if exists profiles_insert_trigger on public.profiles;
create policy profiles_select_admin on public.profiles for select to authenticated
  using (public.current_user_is_admin());
create policy profiles_update_admin on public.profiles for update to authenticated
  using (public.current_user_is_admin()) with check (public.current_user_is_admin());

alter table public.profiles drop constraint if exists profiles_subscription_status_check;
alter table public.profiles add constraint profiles_subscription_status_check
  check (subscription_status in ('none','active','trialing','past_due','unpaid','canceled',
                                 'incomplete','incomplete_expired','paused'));

-- One transaction for both records. Only the billing backend may invoke this.
create or replace function public.sync_subscription(payload jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  sub public.subscriptions;
begin
  sub := jsonb_populate_record(null::public.subscriptions, payload);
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

  -- The security roles (admin, blocked_user) are never changed by billing.
  update public.profiles set stripe_customer_id = sub.stripe_customer_id,
    stripe_subscription_id = sub.stripe_subscription_id,
    subscription_status = sub.status, subscription_period_end = sub.current_period_end,
    role = case when role in ('admin','blocked_user') then role
                when sub.status in ('active','trialing') then 'paid_user' else 'trial_user' end
  where id = sub.user_id
    and (stripe_customer_id is null or stripe_customer_id = sub.stripe_customer_id)
    and (stripe_subscription_id is null or stripe_subscription_id = sub.stripe_subscription_id
         or sub.status in ('active','trialing'));
  if not found and not exists (select 1 from public.profiles
    where id = sub.user_id and stripe_customer_id = sub.stripe_customer_id) then
    raise exception 'Missing billing profile';
  end if;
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
