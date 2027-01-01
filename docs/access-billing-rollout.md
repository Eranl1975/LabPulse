# Access and billing rollout (migration 032)

The application refuses access when a profile cannot be read, checks every API
route in the middleware as well as in the route, and the Stripe webhook writes
through `sync_subscription()`. **Apply the migration before deploying the
code.** In the other order, Stripe events fail and are retried until the
function exists.

## What production had before 032 (checked 2027-01-01)

- Applied migrations stop at `030` plus `fix_rls_recursion_and_initplan`, which
  already moved the profile role checks to `private.is_admin()`.
- `cleaning_procedures` exists (installed earlier as 011), so `031` only
  re-creates its policies.
- `subscriptions` (012) and `admin_audit_logs` (013) were never created. 032
  creates both when they are missing.
- `profiles_insert_trigger` still allowed any signed-in user to insert a
  profile. 032 drops it: new profiles come from `handle_new_user()`.
- One account had no profile. 032 gives it one with a 14-day trial counted from
  account creation, so an older account is sent to /upgrade. Set its role if
  needed.

## Steps

1. Take a database backup. Apply `031_cleaning_procedures.sql`, then
   `032_access_and_billing.sql` (one transaction). Both are safe to run twice.
2. Check: a signed-in user reads only their own profile; an admin can list
   users; `select count(*) from auth.users u left join public.profiles p on
   p.id = u.id where p.id is null` returns 0.
3. Environment: `SUPABASE_SERVICE_ROLE_KEY`, `STRIPE_SECRET_KEY`,
   `STRIPE_PRICE_ID`, `STRIPE_WEBHOOK_SECRET`, `NEXT_PUBLIC_SITE_URL`,
   `CRON_SECRET`. Keep service credentials server-side.
4. Deploy. `/api/cron/*` is exempt from the middleware and checks
   `CRON_SECRET` itself. Knowledge writes and refresh need an admin session.
5. In Stripe test mode run a checkout and a cancellation, then resend an event.
   Admin and blocked roles must not change.

`tests/db/run.sh` runs the migration twice and checks the result against a
throwaway local Postgres (needs Docker). It never touches Supabase.

Rollback: redeploy the previous version, then run
`supabase/rollback/032_access_and_billing_down.sql`.
