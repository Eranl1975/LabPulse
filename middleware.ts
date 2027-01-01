import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { checkRateLimit } from '@/lib/rate-limit';
import { hasAppAccess, isLocked } from '@/lib/auth-shared';
import type { UserRole } from '@/lib/database.types';

const AUTH_ROUTES = new Set(['/login', '/register', '/forgot-password']);
const PUBLIC_ROUTES = new Set(['/', '/login', '/register', '/forgot-password', '/reset-password']);

interface AccessProfile { role: UserRole; trial_ends_at: string | null; locked_until: string | null }

// Not cached, so a block, lock or role change applies on the next request.
async function getProfile(
  supabase: ReturnType<typeof createServerClient>,
  userId: string,
): Promise<AccessProfile | null> {
  const { data } = await supabase
    .from('profiles')
    .select('role, trial_ends_at, locked_until')
    .eq('id', userId)
    .single();
  return data;
}

/** Access could not be decided: refuse, without a redirect that could loop. */
function accessUnavailable(api = false) {
  if (api) {
    return NextResponse.json({ error: 'Access check unavailable' },
      { status: 503, headers: { 'Retry-After': '30', 'Cache-Control': 'no-store' } });
  }
  return new NextResponse('LabPulse could not verify your account right now. Please try again in a moment.', {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '30', 'Cache-Control': 'no-store' },
  });
}

/**
 * End the session, then show the reason on /login. Without ending it, /login
 * would send the signed-in user straight back here in a redirect loop.
 */
async function endSession(
  request: NextRequest,
  supabase: ReturnType<typeof createServerClient>,
  reason: 'blocked' | 'locked',
) {
  try { await supabase.auth.signOut({ scope: 'local' }); } catch { /* the cookies are removed below */ }
  const redirect = NextResponse.redirect(new URL(`/login?error=${reason}`, request.url));
  for (const { name } of request.cookies.getAll()) {
    if (name.startsWith('sb-')) redirect.cookies.set(name, '', { path: '/', maxAge: 0 });
  }
  return redirect;
}

// ── Auth audit helper (best-effort) ──
async function logAuthEvent(
  supabase: ReturnType<typeof createServerClient>,
  userId: string,
  action: string,
  reason: string,
) {
  try {
    await supabase.from('audit_logs').insert({
      entity_type: 'profile',
      entity_id: userId,
      action,
      actor: 'system',
      old_values: { reason },
    });
  } catch { /* best-effort */ }
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Skip static assets and Next.js internals
  if (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/api/webhooks') ||
    pathname.includes('.')
  ) {
    return NextResponse.next();
  }

  // Rate limit auth-related API endpoints
  if (pathname.startsWith('/api/auth') || pathname.startsWith('/api/stripe/checkout')) {
    const ip =
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
      request.headers.get('x-real-ip') ??
      '127.0.0.1';
    if (!checkRateLimit(`${ip}:${pathname}`, 10, 60_000)) {
      return NextResponse.json(
        { error: 'Too many requests. Please wait a minute.' },
        { status: 429, headers: { 'Retry-After': '60' } }
      );
    }
  }

  const api = pathname.startsWith('/api/');
  // Auth callbacks, the health check and Vercel Cron (which checks CRON_SECRET
  // itself and sends no user session) handle their own access. Every other API
  // route is checked here as well as in the route itself.
  if (pathname.startsWith('/api/auth/') || pathname === '/api/health' || pathname.startsWith('/api/cron/')) {
    return NextResponse.next();
  }
  const forbidden = () => NextResponse.json({ error: 'Access denied' }, { status: 403 });

  // Build response that will carry refreshed session cookies
  let response = NextResponse.next({ request: { headers: request.headers } });

  // Guard: only create Supabase client if env vars are available
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    return PUBLIC_ROUTES.has(pathname) ? response : accessUnavailable(api);
  }

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  try {
    // Refresh session (important — keeps JWT fresh)
    const { data: { user } } = await supabase.auth.getUser();

    // ── Public routes ─────────────────────────────────────────────────────────
    if (PUBLIC_ROUTES.has(pathname)) {
      // Authenticated users landing on auth pages → send to app
      if (user && AUTH_ROUTES.has(pathname)) {
        return NextResponse.redirect(new URL('/ask', request.url));
      }
      return response;
    }

    // ── Protected routes ─────────────────────────────────────────────────────
    if (!user) {
      if (api) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      const url = request.nextUrl.clone();
      url.pathname = '/login';
      if (pathname !== '/ask') url.searchParams.set('redirect', pathname);
      return NextResponse.redirect(url);
    }

    const profile = await getProfile(supabase, user.id);

    if (!profile) return accessUnavailable(api);

    if (profile.role === 'blocked_user') {
      await logAuthEvent(supabase, user.id, 'auth_blocked', 'blocked_user');
      if (api) return forbidden();
      return endSession(request, supabase, 'blocked');
    }
    if (isLocked(profile)) {
      await logAuthEvent(supabase, user.id, 'auth_locked', 'account_locked');
      if (api) return forbidden();
      return endSession(request, supabase, 'locked');
    }
    const adminOnly = pathname.startsWith('/admin') || pathname.startsWith('/api/admin/') ||
      pathname === '/api/refresh' || (pathname === '/api/knowledge' && request.method !== 'GET');
    if (adminOnly && profile.role !== 'admin') {
      return api ? forbidden() : NextResponse.redirect(new URL('/ask', request.url));
    }
    const billing = pathname.startsWith('/upgrade') || pathname === '/api/stripe/checkout';
    if (!billing && !hasAppAccess(profile)) {
      await logAuthEvent(supabase, user.id, 'auth_trial_expired', 'trial_expired');
      return api ? forbidden() : NextResponse.redirect(new URL('/upgrade?reason=trial_expired', request.url));
    }

    return response;
  } catch {
    // Supabase unreachable: public pages still open, protected ones do not.
    return PUBLIC_ROUTES.has(pathname) ? response : accessUnavailable(api);
  }
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|manifest.json).*)'],
};
