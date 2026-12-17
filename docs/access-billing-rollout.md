# Access and billing rollout

Apply database migrations before deploying the application. The webhook requires
the new sync_subscription function and the login callback relies on the
on_auth_user_created trigger.

1. Compare the target migration history with the schema. Version 011 now refers
   to profiles. If 011 previously installed only cleaning_procedures, reconcile
   the profiles migration and verify its trigger before applying 012 and 013.
   Do not replay migrations already applied under the same version.
2. Apply 014 and 015 on staging. Version 014 recreates named cache policies.
   Version 015 provisions missing profiles using account creation dates and
   restores missing Stripe IDs from linked subscriptions. Review any remaining
   subscriptions without a matching profile and customer before enabling webhooks.
3. Verify NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY,
   SUPABASE_SERVICE_ROLE_KEY, STRIPE_SECRET_KEY, STRIPE_PRICE_ID,
   STRIPE_WEBHOOK_SECRET and NEXT_PUBLIC_SITE_URL in the deployment environment.
   Keep service credentials server-side.
4. Test registration, a locked account, trial expiry, and an admin account.
   Knowledge writes and refresh now require an authenticated admin session.
   Verify any scheduled refresh caller before rollout.
5. In Stripe test mode, check checkout and cancellation, then replay a webhook.
   Confirm the subscription and profile agree and that blocked and admin roles
   are preserved. Check failed deliveries before switching to live traffic.
