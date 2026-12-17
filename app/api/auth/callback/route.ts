import { createServerClient } from '@supabase/ssr';
import { NextRequest, NextResponse } from 'next/server';

export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get('code');
  const next = searchParams.get('next') ?? '/ask';

  if (code) {
    const redirectTo = request.nextUrl.clone();
    redirectTo.pathname = next;
    redirectTo.searchParams.delete('code');
    redirectTo.searchParams.delete('next');

    // Mutable response — setAll will attach cookies directly to it
    let response = NextResponse.redirect(redirectTo);

    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll(cookiesToSet) {
            // Update request cookies so subsequent reads within this handler see them
            cookiesToSet.forEach(({ name, value }) =>
              request.cookies.set(name, value)
            );
            // Recreate the redirect response with cookies attached
            response = NextResponse.redirect(redirectTo);
            cookiesToSet.forEach(({ name, value, options }) =>
              response.cookies.set(name, value, options)
            );
          },
        },
      }
    );

    const { error } = await supabase.auth.exchangeCodeForSession(code);

    // Profile provisioning is handled by the auth.users database trigger.
    if (!error) return response;
  }

  return NextResponse.redirect(`${origin}/login?error=callback`);
}
