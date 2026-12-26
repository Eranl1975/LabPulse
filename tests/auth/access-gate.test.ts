/** Every application API route fails closed, and pages never loop. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  user: null as null | { id: string; email: string },
  profile: null as null | Record<string, unknown>,
  signOut: vi.fn(),
  lookups: 0,
}));

vi.mock('@/lib/auth', () => ({
  getUser: async () => state.user,
  getProfile: async () => state.profile,
}));
vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: state.user } }), signOut: state.signOut },
    from: () => ({
      insert: async () => ({}),
      select: () => ({ eq: () => ({ single: async () => { state.lookups++; return { data: state.profile }; } }) }),
    }),
  }),
}));

import { middleware } from '@/middleware';
import { requireAdmin } from '@/lib/require-admin';

const past = '2020-01-01T00:00:00Z';
const future = '2999-01-01T00:00:00Z';
const profile = (role: string, extra = {}) => ({ role, trial_ends_at: null, locked_until: null, ...extra });
let n = 0;

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.org');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'test');
  state.user = { id: `u${n++}`, email: 'a@example.org' }; // new id: the middleware caches profiles
  state.profile = null;
  state.signOut.mockReset().mockResolvedValue({ error: null });
});
afterEach(() => vi.unstubAllEnvs());

const routes: Array<[string, 'GET' | 'POST', () => Promise<Record<string, unknown>>]> = [
  ['query', 'POST', () => import('@/app/api/query/route')],
  ['troubleshooting/visual', 'POST', () => import('@/app/api/troubleshooting/visual/route')],
  ['troubleshooting/visual/upload-url', 'POST', () => import('@/app/api/troubleshooting/visual/upload-url/route')],
  ['troubleshooting/email', 'POST', () => import('@/app/api/troubleshooting/email/route')],
  ['troubleshooting/pdf', 'POST', () => import('@/app/api/troubleshooting/pdf/route')],
  ['cleaning-procedure', 'POST', () => import('@/app/api/cleaning-procedure/route')],
  ['cleaning-procedure/email', 'POST', () => import('@/app/api/cleaning-procedure/email/route')],
  ['columns/search', 'GET', () => import('@/app/api/columns/search/route')],
  ['knowledge', 'GET', () => import('@/app/api/knowledge/route')],
];

describe.each(routes)('/api/%s', (path, method, load) => {
  const call = async () => {
    const handler = (await load())[method] as (r: NextRequest) => Promise<Response>;
    return (await handler(new NextRequest(`https://example.org/api/${path}`, {
      method, headers: { origin: 'https://example.org', host: 'example.org' }, ...(method === 'POST' ? { body: '{' } : {}),
    }))).status;
  };
  it('refuses unknown, unverifiable, blocked, locked and expired accounts', async () => {
    expect(await call()).toBe(503); // profile missing or failed to load
    for (const p of [
      profile('blocked_user'), profile('paid_user', { locked_until: future }), profile('admin', { locked_until: future }),
      profile('trial_user', { trial_ends_at: past }), profile('trial_user'), profile('something_else'),
    ]) {
      state.profile = p;
      expect(await call()).toBe(403);
    }
    state.user = null;
    expect(await call()).toBe(401);
  });
  if (method === 'POST') {
    it('lets a valid account through to input validation', async () => {
      state.profile = profile('trial_user', { trial_ends_at: future });
      expect([400, 413]).toContain(await call());
    });
  }
});

describe('middleware', () => {
  const visit = (path: string, cookie = 'sb-x-auth-token=abc; labpulse-theme=dark') =>
    middleware(new NextRequest(`https://example.org${path}`, { headers: { cookie } }));

  it('refuses protected pages without a redirect when the profile is unavailable', async () => {
    for (const path of ['/ask', '/reports', '/admin/users']) {
      const res = await visit(path);
      expect(res.status).toBe(503);
      expect(res.headers.get('location')).toBeNull();
    }
    expect((await visit('/')).status).toBe(200);
  });

  it.each([
    ['blocked', profile('blocked_user')],
    ['locked', profile('admin', { locked_until: future })],
  ])('ends a %s session, so /login can show the reason', async (reason, p) => {
    state.profile = p;
    state.signOut.mockRejectedValue(new Error('network')); // cookies must go even then
    const res = await visit('/ask');
    expect(state.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(res.headers.get('location')).toBe(`https://example.org/login?error=${reason}`);
    expect(res.cookies.get('sb-x-auth-token')).toMatchObject({ value: '', maxAge: 0 });
    expect(res.cookies.get('labpulse-theme')).toBeUndefined();

    state.user = null; // what the next request looks like without the cookies
    expect((await visit(`/login?error=${reason}`, '')).status).toBe(200);
  });

  it('sends expired trials to /upgrade and only there', async () => {
    state.profile = profile('trial_user', { trial_ends_at: past });
    expect((await visit('/ask')).headers.get('location')).toContain('/upgrade?reason=trial_expired');
    expect((await visit('/upgrade')).status).toBe(200);
  });

  it('keeps /admin for admins', async () => {
    state.profile = profile('paid_user');
    expect((await visit('/admin/users')).headers.get('location')).toBe('https://example.org/ask');
    state.user = { id: `u${n++}`, email: 'b@example.org' };
    state.profile = profile('admin');
    expect((await visit('/admin/users')).status).toBe(200);
  });
});

it('requireAdmin refuses missing, non-admin and locked profiles', async () => {
  expect((await requireAdmin())!.status).toBe(401);
  state.profile = profile('paid_user');
  expect((await requireAdmin())!.status).toBe(403);
  state.profile = profile('admin', { locked_until: future });
  expect((await requireAdmin())!.status).toBe(403);
  state.profile = profile('admin');
  expect(await requireAdmin()).toBeNull();
});
