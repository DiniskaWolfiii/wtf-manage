import { headers } from 'next/headers';
import { NextResponse } from 'next/server';
import { getToken } from 'next-auth/jwt';
import { auth } from '@/auth';
import { resolveUserPermissions } from '@/lib/permissions';
import type { PortalPermission } from '@/lib/permission-types';
import { getServerSessionByRawId, type ServerSessionRecord } from '@/lib/sessions';

const TOKEN_REFRESH_BUFFER_MS = 30 * 1000;

/**
 * Reads the opaque `sessionId` stored inside the encrypted Auth.js cookie for the current request.
 */
export async function getCurrentSessionRawId(): Promise<string | null> {
  const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
  if (!secret) {
    return null;
  }

  const reqHeaders = await headers();
  const cookieHeader = reqHeaders.get('cookie') || '';
  const secureCookie =
    (process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? '').startsWith('https://') ||
    /(?:^|;\s*)__Secure-authjs\.session-token(?:\.\d+)?=/.test(cookieHeader);

  const token = await getToken({
    req: { headers: reqHeaders },
    secret,
    secureCookie,
  });

  if (!token || typeof token.sessionId !== 'string' || !token.sessionId) {
    return null;
  }

  return token.sessionId;
}

async function getCurrentServerSession(): Promise<ServerSessionRecord | null> {
  const rawSessionId = await getCurrentSessionRawId();
  if (!rawSessionId) {
    return null;
  }
  return getServerSessionByRawId(rawSessionId);
}

/**
 * Retrieve the user's Keycloak access token on the server from MySQL `portal_sessions`.
 */
export async function getServerAccessToken(): Promise<string | undefined> {
  const serverSession = await getCurrentServerSession();
  if (!serverSession || !serverSession.accessToken) {
    return undefined;
  }

  if (Date.now() >= serverSession.accessExpiresAt - TOKEN_REFRESH_BUFFER_MS) {
    return undefined;
  }

  return serverSession.accessToken;
}

/**
 * Retrieve the user's Keycloak ID token on the server from MySQL `portal_sessions`
 * for federated OIDC RP-Initiated Logout (OIDC logout accepts expired id_token_hint).
 */
export async function getServerIdToken(): Promise<string | undefined> {
  const serverSession = await getCurrentServerSession();
  if (!serverSession || !serverSession.idToken) {
    return undefined;
  }
  return serverSession.idToken;
}

export interface AuthenticatedSessionUser {
  id: string;
  name: string;
  email: string;
  image: string;
  username: string;
  permissions: PortalPermission[];
}

/**
 * Loads the current Auth.js session (backed by MySQL `portal_sessions`) and resolves
 * the user's effective portal permissions on the server from their Keycloak groups.
 * Returns `null` if unauthenticated.
 */
export async function getSessionWithPermissions(): Promise<AuthenticatedSessionUser | null> {
  const session = await auth();
  if (!session || !session.user || !session.user.id) {
    return null;
  }

  const groups = (session.user as unknown as { groups?: string[] }).groups || [];
  const permissions = await resolveUserPermissions(groups);
  const username =
    (session.user as unknown as { username?: string }).username ||
    session.user.name ||
    session.user.id;

  return {
    id: session.user.id,
    name: session.user.name || '',
    email: session.user.email || '',
    image: session.user.image || '',
    username,
    permissions,
  };
}

/**
 * Verify that the current request has an authenticated session with at least one
 * of the required portal permissions. Returns `{ userId, username, groups, permissions }`
 * or a `401`/`403` NextResponse.
 */
export async function requireSessionPermission(
  requiredPermission: PortalPermission | PortalPermission[]
): Promise<
  | { userId: string; username: string; groups: string[]; permissions: PortalPermission[] }
  | NextResponse
> {
  const session = await auth();
  if (!session || !session.user || !session.user.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const groups = (session.user as unknown as { groups?: string[] }).groups || [];
  const permissions = await resolveUserPermissions(groups);
  const allowed = Array.isArray(requiredPermission) ? requiredPermission : [requiredPermission];

  if (!allowed.some((perm) => permissions.includes(perm))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const username =
    (session.user as unknown as { username?: string }).username ||
    session.user.name ||
    session.user.id;

  return { userId: session.user.id, username, groups, permissions };
}
