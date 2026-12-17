import { hasAppAccess } from '@/lib/auth-shared';
import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { checkRateLimit } from '@/lib/rate-limit';

// AUTH_ROUTES: pages to redirect *away from* when already logged in
// NOTE: /reset-password is intentionally excluded — users need it after clicking the reset link
const AUTH_ROUTES = new Set(['/login', '/register', '/forgot-password']);
const PUBLIC_ROUTES = new Set(['/', '/login', '/register', '/forgot-password', '/reset-password']);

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
  // itself and sends no user session) handle their own access.
  if (pathname.startsWith('/api/auth/') || pathname === '/api/health' || pathname.startsWith('/api/cron/')) {
    return NextResponse.next();
  }
  const unavailable = () => NextResponse.json({ error: 'Access check unavailable' }, { status: 503 });
  const forbidden = () => NextResponse.json({ error: 'Access denied' }, { status: 403 });

  // Build response that will carry refreshed session cookies
  let response = NextResponse.next({ request: { headers: request.headers } });

  // Guard: only create Supabase client if env vars are available
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    return PUBLIC_ROUTES.has(pathname) ? response : unavailable();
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

    // Fetch profile for role/lock checks. Not cached, so a block, lock or role
    // change applies on the next request.
    const { data: profile } = await supabase
      .from('profiles')
      .select('role, trial_ends_at, locked_until')
      .eq('id', user.id)
      .single();

    if (!profile) return unavailable();
    if (profile.role === 'blocked_user' ||
        (profile.locked_until && Date.parse(profile.locked_until) > Date.now())) {
      await logAuthEvent(supabase, user.id,
        profile.role === 'blocked_user' ? 'auth_blocked' : 'auth_locked',
        profile.role === 'blocked_user' ? 'blocked_user' : 'account_locked');
      if (api) return forbidden();
      const { error } = await supabase.auth.signOut({ scope: 'local' });
      if (error) return forbidden();
      const reason = profile.role === 'blocked_user' ? 'blocked' : 'locked';
      const redirect = NextResponse.redirect(new URL('/login?error=' + reason, request.url));
      response.cookies.getAll().forEach(cookie => redirect.cookies.set(cookie));
      return redirect;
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
    return PUBLIC_ROUTES.has(pathname) ? response : unavailable();
  }
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|manifest.json).*)'],
};
