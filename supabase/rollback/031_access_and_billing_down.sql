-- Undo 031 as far as is safe. Redeploy the previous application version first:
-- the new webhook needs sync_subscription().
--
-- Deliberately NOT restored: the recursive profiles policies (they made every
-- profile read fail) and profiles_insert_trigger (anyone could insert a profile
-- with any role). Backfilled customer ids and profiles are kept; both are correct data.
begin;

drop function if exists public.sync_subscription(jsonb);

-- The older constraint does not know these states; the old code could not store them.
update public.profiles set subscription_status = 'none'
  where subscription_status in ('incomplete', 'incomplete_expired', 'paused');
alter table public.profiles drop constraint if exists profiles_subscription_status_check;
alter table public.profiles add constraint profiles_subscription_status_check
  check (subscription_status in ('none', 'trialing', 'active', 'past_due', 'canceled', 'unpaid'));

commit;
