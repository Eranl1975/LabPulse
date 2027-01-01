import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware } from '@/middleware';

const mocks = vi.hoisted(() => ({
  single: vi.fn(), signOut: vi.fn(),
}));
const client = {
  auth: { getUser: async () => ({ data: { user: { id: 'u' } } }), signOut: mocks.signOut },
  from: () => ({ select: () => ({ eq: () => ({ single: mocks.single }) }) }),
};
vi.mock('@supabase/ssr', () => ({ createServerClient: () => client }));
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.org');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'test');
  mocks.signOut.mockResolvedValue({ error: null });
});
const request = (path: string) => new NextRequest('https://example.org' + path);

it('denies protected pages when the profile lookup fails', async () => {
  mocks.single.mockResolvedValue({ data: null, error: {} });
  expect((await middleware(request('/ask'))).status).toBe(503);
});
it('ends a blocked session before redirecting', async () => {
  mocks.single.mockResolvedValue({ data: { role: 'blocked_user' } });
  const response = await middleware(request('/ask'));
  expect(mocks.signOut).toHaveBeenCalledWith({ scope: 'local' });
  expect(response.headers.get('location')).toContain('/login?error=blocked');
});
it('allows expired trials to upgrade but denies query access', async () => {
  mocks.single.mockResolvedValue({ data: { role: 'trial_user', trial_ends_at: null } });
  expect((await middleware(request('/api/query'))).status).toBe(403);
  expect((await middleware(request('/upgrade'))).status).toBe(200);
});
it('restricts refresh to admins', async () => {
  mocks.single.mockResolvedValue({ data: { role: 'paid_user' } });
  expect((await middleware(request('/api/refresh'))).status).toBe(403);
  mocks.single.mockResolvedValue({ data: { role: 'admin' } });
  expect((await middleware(request('/api/refresh'))).status).toBe(200);
});
