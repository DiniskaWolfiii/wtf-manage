import { NextRequest, NextResponse } from 'next/server';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { recordAuditLog } from '@/lib/audit';
import { deleteAllUserSessions, deleteSessionsByKeycloakSid } from '@/lib/sessions';

const BACKCHANNEL_LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';
const MAX_BODY_BYTES = 16 * 1024;
const MAX_LOGOUT_TOKEN_AGE_SECONDS = 5 * 60;
const CLOCK_TOLERANCE_SECONDS = 30;
const MAX_REPLAY_CACHE_ENTRIES = 2000;
const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, private',
};

const globalForJwks = globalThis as unknown as {
  kcJwksIssuer?: string;
  kcJwks?: ReturnType<typeof createRemoteJWKSet>;
  seenLogoutJtis?: Map<string, number>;
};

function getKeycloakJwks(issuer: string): ReturnType<typeof createRemoteJWKSet> {
  if (globalForJwks.kcJwks && globalForJwks.kcJwksIssuer === issuer) {
    return globalForJwks.kcJwks;
  }
  const jwksUrl = new URL(`${issuer.replace(/\/+$/, '')}/protocol/openid-connect/certs`);
  const jwks = createRemoteJWKSet(jwksUrl, {
    timeoutDuration: 8_000,
    cooldownDuration: 30_000,
  });
  globalForJwks.kcJwksIssuer = issuer;
  globalForJwks.kcJwks = jwks;
  return jwks;
}

function rememberLogoutJti(jti: string, expiresAtMs: number): boolean {
  const now = Date.now();
  const cache = (globalForJwks.seenLogoutJtis ??= new Map<string, number>());
  for (const [key, exp] of cache.entries()) {
    if (exp <= now) {
      cache.delete(key);
    }
  }
  if (cache.has(jti)) {
    return false;
  }
  while (cache.size >= MAX_REPLAY_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (!oldestKey) break;
    cache.delete(oldestKey);
  }
  cache.set(jti, expiresAtMs);
  return true;
}

function isValidLogoutEventsClaim(events: unknown): boolean {
  if (!events || typeof events !== 'object' || Array.isArray(events)) {
    return false;
  }
  const eventValue = (events as Record<string, unknown>)[BACKCHANNEL_LOGOUT_EVENT];
  return Boolean(eventValue && typeof eventValue === 'object' && !Array.isArray(eventValue));
}

async function readBoundedTextBody(
  req: NextRequest,
  maxBytes: number
): Promise<{ text: string } | { error: string; status: 400 | 413 }> {
  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return { error: 'Request body too large', status: 413 };
    }
  }

  const reader = req.body?.getReader();
  if (!reader) {
    return { error: 'Invalid request body', status: 400 };
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { error: 'Request body too large', status: 413 };
      }
      chunks.push(value);
    }
  } catch {
    return { error: 'Failed to read request body', status: 400 };
  }

  if (totalBytes === 0) {
    return { error: 'Invalid request body', status: 400 };
  }

  return { text: Buffer.concat(chunks, totalBytes).toString('utf8') };
}

/**
 * OIDC Back-Channel Logout 1.0 endpoint.
 * Called server-to-server by Keycloak when a user's SSO session is terminated
 * (e.g. from Keycloak Admin Console, another client, or `logoutKeycloakUser`).
 */
export async function POST(req: NextRequest) {
  const issuer = process.env.KEYCLOAK_ISSUER?.trim().replace(/\/+$/, '');
  const clientId = process.env.KEYCLOAK_CLIENT_ID?.trim();

  if (!issuer || !clientId) {
    console.error('[BackchannelLogout] KEYCLOAK_ISSUER or KEYCLOAK_CLIENT_ID is not configured');
    return NextResponse.json(
      { error: 'OIDC provider not configured' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }

  const contentType = req.headers.get('content-type') || '';
  if (!contentType.toLowerCase().includes('application/x-www-form-urlencoded')) {
    return NextResponse.json(
      { error: 'Unsupported content type' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const bodyResult = await readBoundedTextBody(req, MAX_BODY_BYTES);
  if ('error' in bodyResult) {
    return NextResponse.json(
      { error: bodyResult.error },
      { status: bodyResult.status, headers: NO_STORE_HEADERS }
    );
  }

  const params = new URLSearchParams(bodyResult.text);
  const logoutToken = params.get('logout_token')?.trim();
  if (!logoutToken) {
    return NextResponse.json(
      { error: 'Missing logout_token' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  let payload: JWTPayload & {
    sid?: unknown;
    events?: unknown;
    nonce?: unknown;
  };
  try {
    const jwks = getKeycloakJwks(issuer);
    const verified = await jwtVerify(logoutToken, jwks, {
      issuer,
      audience: clientId,
      maxTokenAge: MAX_LOGOUT_TOKEN_AGE_SECONDS,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
    });
    const typ = verified.protectedHeader.typ;
    if (typ && typ !== 'logout+jwt' && typ !== 'JWT') {
      return NextResponse.json(
        { error: 'Invalid logout_token: unsupported typ' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }
    payload = verified.payload as typeof payload;
  } catch (err) {
    console.warn(
      '[BackchannelLogout] logout_token verification failed:',
      (err as Error).message
    );
    return NextResponse.json(
      { error: 'Invalid logout_token' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  // OIDC Back-Channel Logout 1.0 Section 2.6: MUST reject if `nonce` is present
  if (payload.nonce !== undefined) {
    return NextResponse.json(
      { error: 'Invalid logout_token: nonce claim is forbidden' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  // OIDC Back-Channel Logout 1.0 Section 2.4: `iat` and `jti` are REQUIRED
  if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat)) {
    return NextResponse.json(
      { error: 'Invalid logout_token: missing iat' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const jti = typeof payload.jti === 'string' && payload.jti.trim() ? payload.jti.trim() : null;
  if (!jti || jti.length > 256) {
    return NextResponse.json(
      { error: 'Invalid logout_token: missing jti' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  if (!isValidLogoutEventsClaim(payload.events)) {
    return NextResponse.json(
      { error: 'Invalid logout_token: missing backchannel-logout event' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const sid = typeof payload.sid === 'string' && payload.sid.trim() ? payload.sid.trim() : null;
  const sub = typeof payload.sub === 'string' && payload.sub.trim() ? payload.sub.trim() : null;

  if (!sid && !sub) {
    return NextResponse.json(
      { error: 'Invalid logout_token: missing sid and sub' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const replayUntilMs =
    typeof payload.exp === 'number'
      ? Math.max(
          (payload.exp + CLOCK_TOLERANCE_SECONDS) * 1000,
          Date.now() + (MAX_LOGOUT_TOKEN_AGE_SECONDS + CLOCK_TOLERANCE_SECONDS) * 1000
        )
      : Date.now() + (MAX_LOGOUT_TOKEN_AGE_SECONDS + CLOCK_TOLERANCE_SECONDS * 2) * 1000;
  if (!rememberLogoutJti(jti, replayUntilMs)) {
    return NextResponse.json(
      { error: 'Invalid logout_token: replayed jti' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  try {
    let revokedCount = 0;
    if (sid) {
      revokedCount = await deleteSessionsByKeycloakSid(sid, sub);
    } else if (sub) {
      revokedCount = await deleteAllUserSessions(sub);
    }

    await recordAuditLog({
      category: 'admin',
      action: 'auth.backchannel_logout',
      actorUserId: null,
      actorUsername: 'keycloak-sso',
      targetType: 'session',
      targetId: sub ?? sid,
      targetLabel: sub ?? 'sso-session',
      summary: `OIDC Back-Channel Logout processed (${revokedCount} portal session(s) revoked)`,
      metadata: {
        hasSid: Boolean(sid),
        hasSub: Boolean(sub),
        revokedCount,
      },
    });

    return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE_HEADERS });
  } catch (err) {
    console.error('[BackchannelLogout] Failed to revoke sessions:', (err as Error).message);
    return NextResponse.json(
      { error: 'Failed to revoke session' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
