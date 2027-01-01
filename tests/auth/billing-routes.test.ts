/** Stripe webhook and checkout: a failed write is never acknowledged. */
import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as webhook } from '@/app/api/webhooks/stripe/route';
import { POST as checkout } from '@/app/api/stripe/checkout/route';

const m = vi.hoisted(() => ({
  event: {} as Record<string, unknown>,
  saved: vi.fn(), lookup: vi.fn(), rpc: vi.fn(), save: vi.fn(),
  retrieveSub: vi.fn(), retrieveCustomer: vi.fn(), createCustomer: vi.fn(), createSession: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ getUser: async () => ({ id: 'u', email: 'u@example.org' }) }));
vi.mock('@/lib/billing-db', () => ({
  billingDb: () => ({
    rpc: m.rpc,
    from: (table: string) => ({
      select: () => ({ eq: () => ({ maybeSingle: table === 'subscriptions' ? m.saved : m.lookup, single: m.lookup }) }),
      update: () => ({ eq: () => {
        const rest = () => ({ select: () => ({ single: m.save }) });
        return { is: rest, eq: rest };
      } }),
    }),
  }),
}));
vi.mock('@/lib/stripe', () => ({ stripe: {
  webhooks: { constructEvent: () => m.event },
  subscriptions: { retrieve: m.retrieveSub },
  customers: { retrieve: m.retrieveCustomer, create: m.createCustomer },
  checkout: { sessions: { create: m.createSession } },
} }));

const send = () => webhook(new NextRequest('https://example.org/api/webhooks/stripe', {
  method: 'POST', headers: { 'stripe-signature': 'x' }, body: '{}',
}));

beforeEach(() => {
  vi.resetAllMocks();
  m.event = { id: 'evt', type: 'customer.subscription.updated', data: { object: { id: 'sub' } } };
  m.saved.mockResolvedValue({ data: null, error: null });
  m.lookup.mockResolvedValue({ data: { id: 'u' }, error: null });
  m.rpc.mockResolvedValue({ error: null });
  m.retrieveSub.mockResolvedValue({ id: 'sub', customer: 'cus', status: 'incomplete_expired', cancel_at_period_end: false, items: { data: [] } });
});

it('answers 500 when the sync fails, so Stripe retries, and 200 on the replay', async () => {
  m.rpc.mockResolvedValueOnce({ error: { message: 'constraint' } });
  expect((await send()).status).toBe(500);
  expect((await send()).status).toBe(200);
});

it('answers 500 when the profile lookup fails', async () => {
  m.lookup.mockResolvedValue({ data: null, error: { message: 'down' } });
  expect((await send()).status).toBe(500);
  expect(m.rpc).not.toHaveBeenCalled();
});

it('syncs the current Stripe state and never sends a role', async () => {
  await send();
  const [name, { payload }] = m.rpc.mock.calls[0];
  expect(name).toBe('sync_subscription');
  expect(payload).toMatchObject({ user_id: 'u', stripe_customer_id: 'cus', status: 'incomplete_expired' });
  expect(payload).not.toHaveProperty('role');
});

it('falls back to the link stored in Stripe and ignores customers of other products', async () => {
  m.lookup.mockResolvedValue({ data: null, error: null });
  m.retrieveCustomer.mockResolvedValueOnce({ metadata: { supabase_user_id: 'linked' } }).mockResolvedValueOnce({ metadata: {} });
  expect((await send()).status).toBe(200);
  expect(m.rpc.mock.calls[0][1].payload.user_id).toBe('linked');
  expect((await send()).status).toBe(200);
  expect(m.rpc).toHaveBeenCalledTimes(1);
});

it('ends a saved subscription whose customer was deleted in Stripe', async () => {
  m.saved.mockResolvedValue({ data: { user_id: 'owner' }, error: null });
  m.lookup.mockResolvedValue({ data: null, error: null });
  m.retrieveSub.mockResolvedValue({ id: 'sub', customer: 'gone', status: 'canceled', cancel_at_period_end: false, items: { data: [] } });
  expect((await send()).status).toBe(200);
  const { payload } = m.rpc.mock.calls[0][1];
  expect(payload).toMatchObject({ user_id: 'owner', status: 'canceled' });
  m.saved.mockResolvedValue({ data: null, error: { message: 'down' } });
  expect((await send()).status).toBe(500);
});

it('saves again when Stripe changed while the first state was being saved', async () => {
  const state = (status: string) => ({ id: 'sub', customer: 'cus', status, cancel_at_period_end: false, items: { data: [] } });
  m.retrieveSub.mockResolvedValueOnce(state('active')).mockResolvedValue(state('past_due'));
  expect((await send()).status).toBe(200);
  expect(m.rpc.mock.calls.map(c => c[1].payload.status)).toEqual(['active', 'past_due']);
  let n = 0;
  m.retrieveSub.mockImplementation(async () => state(n++ % 2 ? 'active' : 'past_due'));
  expect((await send()).status).toBe(500); // Stripe sends the event again
});

it('replaces a customer that was deleted in Stripe before opening a checkout', async () => {
  m.lookup.mockResolvedValue({ data: { stripe_customer_id: 'gone', email: 'u@example.org' }, error: null });
  m.retrieveCustomer.mockResolvedValueOnce({ deleted: true }).mockResolvedValueOnce({ id: 'gone' });
  m.createCustomer.mockResolvedValue({ id: 'new' });
  m.save.mockResolvedValue({ error: null });
  m.createSession.mockResolvedValue({ url: 'https://pay.example' });
  const open = () => checkout(new NextRequest('https://example.org/api/stripe/checkout', { method: 'POST' }));
  expect((await open()).status).toBe(200);
  expect(m.createSession.mock.calls[0][0].customer).toBe('new');
  await open(); // the customer still exists
  expect(m.createSession.mock.calls[1][0].customer).toBe('gone');
  expect(m.createCustomer).toHaveBeenCalledTimes(1);
});

it('does not open a checkout when the customer id could not be stored', async () => {
  m.lookup.mockResolvedValue({ data: { stripe_customer_id: null, email: 'u@example.org' }, error: null });
  m.createCustomer.mockResolvedValue({ id: 'cus' });
  m.save.mockResolvedValue({ error: { message: 'down' } });
  const res = await checkout(new NextRequest('https://example.org/api/stripe/checkout', { method: 'POST' }));
  expect(res.status).toBe(503);
  expect(m.createSession).not.toHaveBeenCalled();
});
