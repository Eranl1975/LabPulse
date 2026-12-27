# Access and billing rollout

Apply database migrations before deploying the application. The webhook requires
the new sync_subscription function and the login callback relies on the
on_auth_user_created trigger.

1. Compare the target migration history with the schema. Version 011 now refers
   only to profiles: the cleaning procedures migration moved to 031 so that each
   version number is used once. If 011 previously installed only
   cleaning_procedures, reconcile the profiles migration and verify its trigger
   before applying 012 and 013. Do not replay migrations already applied under
   the same version.
2. Make sure public.subscriptions exists (012_subscriptions). Migration 032
   declares a variable of that row type and updates from that table, so it fails
   without it.
3. Apply 031 and 032 on staging, in that order. Version 031 recreates the named
   cleaning procedure policies, so it is safe where the table already exists.
   Version 032 provisions missing profiles using account creation dates and
   restores missing Stripe IDs from linked subscriptions. It also drops the
   profiles_insert_trigger policy; the auth trigger runs as security definer and
   does not need it. Review any remaining subscriptions without a matching
   profile and customer before enabling webhooks.
4. Verify NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY,
   SUPABASE_SERVICE_ROLE_KEY, STRIPE_SECRET_KEY, STRIPE_PRICE_ID,
   STRIPE_WEBHOOK_SECRET, CRON_SECRET and NEXT_PUBLIC_SITE_URL in the deployment
   environment. Keep service credentials server-side.
5. Test registration, a locked account, trial expiry, and an admin account.
   API routes now go through the middleware access checks. Knowledge writes and
   refresh require an authenticated admin session. /api/cron/* is exempt and
   relies on its own CRON_SECRET check.
6. In Stripe test mode, check checkout and cancellation, then replay a webhook.
   Confirm the subscription and profile agree and that blocked and admin roles
   are preserved. Check failed deliveries before switching to live traffic.
