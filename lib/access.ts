import { NextResponse } from 'next/server';
import type { User } from '@supabase/supabase-js';
import { getUser, getProfile } from './auth';
import { hasAppAccess, isLocked } from './auth-shared';
import type { Profile } from './database.types';

export type AccessResult =
  | { denied: NextResponse; user: null; profile: null }
  | { denied: null; user: User; profile: Profile };

const deny = (body: Record<string, unknown>, status: number): AccessResult => ({
  denied: NextResponse.json(body, { status }), user: null, profile: null,
});

/**
 * The one access gate for application API routes. Fails closed: a profile that
 * is missing or could not be loaded is a 503, never an implicit "allowed".
 */
export async function requireAccess(): Promise<AccessResult> {
  const user = await getUser();
  if (!user) return deny({ error: 'Unauthorized. Please log in to use LabPulse.' }, 401);

  const profile = await getProfile();
  if (!profile) {
    return deny({ error: 'Your account could not be verified right now. Please try again shortly.' }, 503);
  }
  if (profile.role === 'blocked_user') return deny({ error: 'Your account has been suspended.' }, 403);
  if (isLocked(profile)) return deny({ error: 'Your account is temporarily locked.' }, 403);
  if (!hasAppAccess(profile)) {
    return profile.role === 'trial_user'
      ? deny({ error: 'Your trial has expired. Please upgrade to continue.', upgrade_url: '/upgrade' }, 403)
      : deny({ error: 'Access denied.' }, 403);
  }
  return { denied: null, user, profile };
}
