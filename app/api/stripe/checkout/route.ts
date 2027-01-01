import { NextRequest, NextResponse } from 'next/server';
import { stripe } from '@/lib/stripe';
import { getUser } from '@/lib/auth';
import { billingDb } from '@/lib/billing-db';

export async function POST(request: NextRequest) {
  const user = await getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const supabase = billingDb();
  const { data: profile, error } = await supabase.from('profiles').select('stripe_customer_id, email').eq('id', user.id).single();

  if (error || !profile) return NextResponse.json({ error: 'Profile unavailable' }, { status: 503 });

  const origin = process.env.NEXT_PUBLIC_SITE_URL
    ?? `${request.nextUrl.protocol}//${request.nextUrl.host}`;

  const savedId = profile.stripe_customer_id as string | null;
  let customerId = savedId ?? undefined;
  // A customer deleted in Stripe cannot buy again; replace it with a new one.
  if (customerId && (await stripe.customers.retrieve(customerId)).deleted) customerId = undefined;
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: profile?.email ?? user.email ?? undefined,
      metadata: { supabase_user_id: user.id },
    }, { idempotencyKey: savedId ? `customer-${user.id}-after-${savedId}` : `customer-${user.id}` });
    customerId = customer.id;
    const update = supabase.from('profiles').update({ stripe_customer_id: customerId }).eq('id', user.id);
    const { error: saveError } = await (savedId
      ? update.eq('stripe_customer_id', savedId)
      : update.is('stripe_customer_id', null)).select('id').single();
    if (saveError) return NextResponse.json({ error: 'Customer sync failed' }, { status: 503 });
  }

  const session = await stripe.checkout.sessions.create({
    customer: customerId,
    payment_method_types: ['card'],
    mode: 'subscription',
    line_items: [{ price: process.env.STRIPE_PRICE_ID!, quantity: 1 }],
    success_url: `${origin}/upgrade/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/upgrade`,
    subscription_data: { metadata: { supabase_user_id: user.id } },
    allow_promotion_codes: true,
  });

  return NextResponse.json({ url: session.url });
}
