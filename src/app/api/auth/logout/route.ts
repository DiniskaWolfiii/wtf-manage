import { NextRequest, NextResponse } from 'next/server';
import { signOut } from '@/auth';
import { assertSameOrigin, getExpectedAppOrigin } from '@/lib/csrf';
import { getCurrentSessionRawId, getServerIdToken } from '@/lib/server-auth';
import { deleteServerSessionByRawId } from '@/lib/sessions';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, private',
};

/**
 * End the server-side MySQL session + Auth.js cookie and return the Keycloak
 * OIDC RP-Initiated Logout URL so the user's SSO session is also terminated.
 */
export async function POST(req: NextRequest) {
  const csrfRejection = assertSameOrigin(req);
  if (csrfRejection) {
    return csrfRejection;
  }

  const expectedOrigin = getExpectedAppOrigin(req.nextUrl.origin);
  const [rawSessionId, idToken] = await Promise.all([
    getCurrentSessionRawId(),
    getServerIdToken(),
  ]);

  if (rawSessionId) {
    await deleteServerSessionByRawId(rawSessionId).catch((err) => {
      console.warn('[Auth] Failed to delete MySQL session on logout:', (err as Error).message);
    });
  }

  await signOut({ redirect: false });

  const postLogoutUrl = new URL('/login?loggedOut=1', expectedOrigin).toString();
  const issuer = process.env.KEYCLOAK_ISSUER?.replace(/\/+$/, '');

  if (!issuer) {
    return NextResponse.json({ logoutUrl: postLogoutUrl }, { headers: NO_STORE_HEADERS });
  }

  const logoutUrl = new URL(`${issuer}/protocol/openid-connect/logout`);
  logoutUrl.searchParams.set('post_logout_redirect_uri', postLogoutUrl);

  if (idToken) {
    logoutUrl.searchParams.set('id_token_hint', idToken);
  }
  if (process.env.KEYCLOAK_CLIENT_ID) {
    logoutUrl.searchParams.set('client_id', process.env.KEYCLOAK_CLIENT_ID);
  }

  return NextResponse.json({ logoutUrl: logoutUrl.toString() }, { headers: NO_STORE_HEADERS });
}
