import { createClient } from '@supabase/supabase-js';

// Use only from server routes, after verifying the user or Stripe signature.
export function billingDb() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
