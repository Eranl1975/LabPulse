import { NextRequest, NextResponse } from 'next/server';
import { stripe } from '@/lib/stripe';
import { billingDb } from '@/lib/billing-db';
import { createLogger } from '@/lib/logger';
import type Stripe from 'stripe';

const log = createLogger('api/webhooks/stripe');

const RELEVANT_EVENTS = new Set([
  'checkout.session.completed',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.payment_failed',
]);

export async function POST(request: NextRequest) {
  const body = await request.text();
  const sig  = request.headers.get('stripe-signature');
  if (!sig) return NextResponse.json({ error: 'No signature' }, { status: 400 });

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, sig, process.env.STRIPE_WEBHOOK_SECRET!);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unknown';
    return NextResponse.json({ error: `Webhook error: ${msg}` }, { status: 400 });
  }

  if (!RELEVANT_EVENTS.has(event.type)) return NextResponse.json({ received: true });

  try {
    let subscription: string | Stripe.Subscription | null;
    switch (event.type) {
      case 'checkout.session.completed':
        subscription = event.data.object.subscription;
        break;
      case 'invoice.payment_failed':
        subscription = event.data.object.parent?.subscription_details?.subscription ?? null;
        break;
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
        subscription = event.data.object;
        break;
      default:
        return NextResponse.json({ received: true });
    }
    if (subscription) {
      // Fetch the latest state on retries and out-of-order deliveries.
      const id = typeof subscription === 'string' ? subscription : subscription.id;
      let sub = await stripe.subscriptions.retrieve(id);
      const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
      const db = billingDb();
      // A saved subscription keeps its owner, also when its customer was deleted
      // in Stripe or is not the one the profile points at.
      const saved = await db.from('subscriptions').select('user_id')
        .eq('stripe_subscription_id', sub.id).maybeSingle();
      if (saved.error) throw saved.error;
      const { data, error } = await db.from('profiles').select('id')
        .eq('stripe_customer_id', customerId).maybeSingle();
      if (error) throw error;
      // Older checkouts never stored the customer on the profile; Stripe holds the link.
      const userId = saved.data?.user_id ?? data?.id ?? await userIdFromCustomer(customerId);
      if (!userId) {
        log.warn('unmatched-customer', 'subscription event for a customer without a LabPulse user', { event: event.id });
        return NextResponse.json({ received: true });
      }
      // Two events can be handled at once and saved in the wrong order. Whoever
      // saves last also reads after saving, so the saved state ends up current.
      for (let attempt = 0; ; attempt++) {
        const saving = subscriptionState(sub);
        await upsertSubscription(db, userId, sub);
        sub = await stripe.subscriptions.retrieve(id);
        if (JSON.stringify(subscriptionState(sub)) === JSON.stringify(saving)) break;
        if (attempt === 2) throw new Error('subscription keeps changing');
      }
    }
    return NextResponse.json({ received: true });
  } catch (err) {
    // A non-2xx answer makes Stripe deliver the event again.
    log.error('sync', (err as { message?: string } | null)?.message ?? 'unknown', { event: event.id });
    return NextResponse.json({ error: 'Subscription sync failed' }, { status: 500 });
  }
}

async function userIdFromCustomer(customerId: string): Promise<string | null> {
  const customer = await stripe.customers.retrieve(customerId);
  return customer.deleted ? null : customer.metadata?.supabase_user_id ?? null;
}

async function upsertSubscription(
  supabase: ReturnType<typeof billingDb>,
  userId: string,
  sub: Stripe.Subscription
) {
  const payload = { user_id: userId, ...subscriptionState(sub) };
  const { error } = await supabase.rpc('sync_subscription', { payload });
  if (error) throw error;
}

function subscriptionState(sub: Stripe.Subscription) {
  const firstItem = sub.items.data[0];
  const priceId   = firstItem?.price?.id ?? null;
  // In Stripe v22, current_period_start/end are on the subscription item, not the subscription
  const start     = firstItem?.current_period_start
    ? new Date(firstItem.current_period_start * 1000).toISOString()
    : null;
  const end       = firstItem?.current_period_end
    ? new Date(firstItem.current_period_end * 1000).toISOString()
    : null;

  return {
    stripe_subscription_id: sub.id,
    stripe_customer_id: typeof sub.customer === 'string' ? sub.customer : sub.customer.id,
    stripe_price_id: priceId,
    status: sub.status,
    current_period_start: start,
    current_period_end: end,
    cancel_at_period_end: sub.cancel_at_period_end,
  };
}
