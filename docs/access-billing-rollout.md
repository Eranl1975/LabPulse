# Access and billing rollout (migration 031)

The application now refuses access when a profile cannot be read, and the Stripe
webhook writes through `sync_subscription()`. **Apply the migration before
deploying the code.** In the other order every user gets a 503 while profile
reads still fail, and Stripe events are retried until the function exists.

1. Take a database backup. On staging or a branch database, apply
   `supabase/migrations/031_access_and_billing.sql` (one transaction).
2. Check: a signed-in user can read their own profile and no other; an admin can
   list users; `select count(*) from auth.users u left join public.profiles p
   on p.id = u.id where p.id is null` returns 0.
3. Environment: `SUPABASE_SERVICE_ROLE_KEY`, `STRIPE_SECRET_KEY`,
   `STRIPE_PRICE_ID`, `STRIPE_WEBHOOK_SECRET`, `NEXT_PUBLIC_SITE_URL`.
4. Accounts that had no profile get one with a 14-day trial counted from account
   creation, so older ones will be sent to /upgrade. Set their role if needed.
5. Deploy. In Stripe test mode run a checkout and a cancellation, then resend an
   event. Admin and blocked roles must not change.

Rollback: redeploy the previous version, then run
`supabase/rollback/031_access_and_billing_down.sql`.
