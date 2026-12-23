import crypto from 'node:crypto';
import { headers } from 'next/headers';
import NextAuth from 'next-auth';
import Keycloak from 'next-auth/providers/keycloak';
import { fetchUserKeycloakGroups } from '@/lib/keycloak';
import { normalizeGroupIdentifier } from '@/lib/permission-types';
import {
  createServerSession,
  deleteServerSessionByRawId,
  getServerSessionByRawId,
  getSessionMaxAgeSeconds,
  touchServerSessionIfDue,
  updateServerSessionTokens,
} from '@/lib/sessions';
import { getSafeAvatarUrl } from '@/lib/validation';

function decodeJwtPayload(jwt?: string): Record<string, unknown> | null {
  if (!jwt) return null;
  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractKeycloakGroups(claims: Record<string, unknown> | null | undefined): string[] {
  if (!claims || !Array.isArray(claims.groups)) return [];
  return claims.groups
    .filter((g): g is string => typeof g === 'string')
    .map(normalizeGroupIdentifier)
    .filter((g) => g.length > 0);
}

function extractKeycloakSid(
  ...claimSets: Array<Record<string, unknown> | null | undefined>
): string | null {
  for (const claims of claimSets) {
    if (claims && typeof claims.sid === 'string' && claims.sid.trim().length > 0) {
      return claims.sid.trim();
    }
  }
  return null;
}

const TOKEN_REFRESH_BUFFER_MS = 30 * 1000;

interface RefreshedTokens {
  accessToken: string;
  idToken?: string;
  refreshToken?: string;
  keycloakSid?: string | null;
  expiresAt: number;
  groups: string[];
}

const inFlightRefreshes = new Map<string, Promise<RefreshedTokens | null>>();
const RECENT_REFRESH_TTL_MS = 10 * 1000;
const MAX_REFRESH_CACHE_ENTRIES = 1000;
const recentRefreshes = new Map<string, { value: RefreshedTokens; expiresAt: number }>();

function hashRefreshTokenKey(refreshToken: string): string {
  return crypto.createHash('sha256').update(refreshToken).digest('hex');
}

function pruneRecentRefreshes(now: number): void {
  for (const [key, entry] of recentRefreshes.entries()) {
    if (entry.expiresAt <= now) {
      recentRefreshes.delete(key);
    }
  }
  while (recentRefreshes.size >= MAX_REFRESH_CACHE_ENTRIES) {
    const oldestKey = recentRefreshes.keys().next().value;
    if (!oldestKey) break;
    recentRefreshes.delete(oldestKey);
  }
}

async function refreshKeycloakToken(refreshToken: string): Promise<RefreshedTokens | null> {
  const issuer = process.env.KEYCLOAK_ISSUER;
  const clientId = process.env.KEYCLOAK_CLIENT_ID;
  const clientSecret = process.env.KEYCLOAK_CLIENT_SECRET;

  if (!issuer || !clientId || !clientSecret) {
    return null;
  }

  const tokenUrl = `${issuer.replace(/\/+$/, '')}/protocol/openid-connect/token`;
  const params = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });

  try {
    const res = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      return null;
    }

    const data = (await res.json()) as {
      access_token?: string;
      id_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };

    if (typeof data.access_token !== 'string' || !data.access_token) {
      return null;
    }

    const expiresInSec =
      typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in : 300;
    const accessClaims = decodeJwtPayload(data.access_token);
    const idClaims = decodeJwtPayload(data.id_token);

    const groups = Array.from(
      new Set([
        ...extractKeycloakGroups(accessClaims),
        ...extractKeycloakGroups(idClaims),
      ])
    );

    return {
      accessToken: data.access_token,
      idToken: typeof data.id_token === 'string' ? data.id_token : undefined,
      refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : undefined,
      keycloakSid: extractKeycloakSid(idClaims, accessClaims),
      expiresAt: Date.now() + expiresInSec * 1000,
      groups,
    };
  } catch {
    return null;
  }
}

function getOrRefreshKeycloakToken(refreshToken: string): Promise<RefreshedTokens | null> {
  const now = Date.now();
  pruneRecentRefreshes(now);

  const key = hashRefreshTokenKey(refreshToken);
  const recent = recentRefreshes.get(key);
  if (recent && recent.expiresAt > now) {
    return Promise.resolve(recent.value);
  }

  const existing = inFlightRefreshes.get(key);
  if (existing) {
    return existing;
  }

  const promise = refreshKeycloakToken(refreshToken)
    .then((result) => {
      if (result) {
        pruneRecentRefreshes(Date.now());
        recentRefreshes.set(key, {
          value: result,
          expiresAt: Date.now() + RECENT_REFRESH_TTL_MS,
        });
      }
      return result;
    })
    .finally(() => {
      inFlightRefreshes.delete(key);
    });
  inFlightRefreshes.set(key, promise);
  return promise;
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  trustHost: true,
  secret: process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET,
  providers: [
    Keycloak({
      name: 'WinterFur Identity',
      clientId: process.env.KEYCLOAK_CLIENT_ID,
      clientSecret: process.env.KEYCLOAK_CLIENT_SECRET,
      issuer: process.env.KEYCLOAK_ISSUER,
    }),
  ],
  pages: {
    signIn: '/login',
  },
  session: {
    strategy: 'jwt',
    maxAge: getSessionMaxAgeSeconds(), // Aligned with Keycloak Remember Me (default 30d)
  },
  callbacks: {
    async jwt({ token, account, profile }) {
      // Initial sign-in: persist full session state & encrypted OIDC tokens in MySQL
      // and store ONLY the opaque sessionId in the Auth.js cookie.
      if (account) {
        const userId = account.providerAccountId;
        if (!userId) {
          return null;
        }

        const profileObj = (profile as Record<string, unknown> | undefined) ?? null;
        const accessClaims = decodeJwtPayload(account.access_token);
        const idClaims = decodeJwtPayload(account.id_token);

        const username =
          (typeof profileObj?.preferred_username === 'string' &&
            profileObj.preferred_username.trim()) ||
          (typeof accessClaims?.preferred_username === 'string' &&
            accessClaims.preferred_username.trim()) ||
          userId;
        const name =
          (typeof profileObj?.name === 'string' && profileObj.name.trim()) ||
          (typeof token.name === 'string' && token.name.trim()) ||
          username;
        const email =
          (typeof profileObj?.email === 'string' && profileObj.email.trim()) ||
          (typeof token.email === 'string' && token.email.trim()) ||
          '';
        const avatarUrl =
          typeof profileObj?.picture === 'string'
            ? getSafeAvatarUrl(profileObj.picture)
            : null;
        const keycloakSid = extractKeycloakSid(idClaims, accessClaims);
        const accessExpiresAt =
          typeof account.expires_at === 'number'
            ? account.expires_at * 1000
            : Date.now() + 5 * 60 * 1000;

        const tokenGroups = Array.from(
          new Set([
            ...extractKeycloakGroups(profileObj),
            ...extractKeycloakGroups(accessClaims),
            ...extractKeycloakGroups(idClaims),
          ])
        );
        const apiGroups = await fetchUserKeycloakGroups(userId);
        const effectiveGroups = apiGroups ?? tokenGroups;

        let userAgent: string | null = null;
        let countryCode: string | null = null;
        try {
          const reqHeaders = await headers();
          userAgent = reqHeaders.get('user-agent');
          countryCode = reqHeaders.get('cf-ipcountry');
        } catch {
          // Request headers unavailable outside Route Handler / Server Component context
        }

        const { rawSessionId } = await createServerSession({
          userId,
          username,
          name,
          email,
          avatarUrl,
          keycloakSid,
          groups: effectiveGroups,
          accessToken: account.access_token ?? null,
          refreshToken: account.refresh_token ?? null,
          idToken: account.id_token ?? null,
          accessExpiresAt,
          userAgent,
          countryCode,
        });

        // Return strictly minimal opaque cookie payload (no tokens, groups, or PII)
        return { sessionId: rawSessionId };
      }

      // Subsequent requests: validate opaque sessionId against MySQL `portal_sessions`
      const rawSessionId = typeof token.sessionId === 'string' ? token.sessionId : '';
      if (!rawSessionId) {
        return null;
      }

      const serverSession = await getServerSessionByRawId(rawSessionId);
      if (!serverSession) {
        return null;
      }

      // Access token still valid -> keep using server-stored groups & throttled sliding touch
      if (Date.now() < serverSession.accessExpiresAt - TOKEN_REFRESH_BUFFER_MS) {
        await touchServerSessionIfDue(serverSession);
        return { sessionId: rawSessionId };
      }

      // Access token expired -> refresh against Keycloak and persist rotated tokens to MySQL
      if (!serverSession.refreshToken) {
        await deleteServerSessionByRawId(rawSessionId);
        return null;
      }

      const refreshed = await getOrRefreshKeycloakToken(serverSession.refreshToken);
      if (!refreshed) {
        await deleteServerSessionByRawId(rawSessionId);
        return null;
      }

      const apiGroups = await fetchUserKeycloakGroups(serverSession.userId);
      const nextGroups = apiGroups ?? refreshed.groups;

      const updated = await updateServerSessionTokens(serverSession.idHash, {
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken ?? null,
        idToken: refreshed.idToken ?? null,
        keycloakSid: refreshed.keycloakSid ?? null,
        accessExpiresAt: refreshed.expiresAt,
        groups: nextGroups,
        maxExpiresAt: serverSession.maxExpiresAt,
      });

      // If the session was deleted concurrently (e.g. offboarding/backchannel logout), fail closed
      if (!updated) {
        return null;
      }

      return { sessionId: rawSessionId };
    },
    async session({ session, token }) {
      const rawSessionId = typeof token?.sessionId === 'string' ? token.sessionId : '';
      if (!rawSessionId) {
        return null as unknown as typeof session;
      }

      const serverSession = await getServerSessionByRawId(rawSessionId);
      if (!serverSession) {
        return null as unknown as typeof session;
      }

      if (session.user) {
        session.user.id = serverSession.userId;
        session.user.name = serverSession.name;
        session.user.email = serverSession.email;
        if (serverSession.avatarUrl) {
          session.user.image = serverSession.avatarUrl;
        } else {
          delete session.user.image;
        }
        (session.user as unknown as { username?: string }).username = serverSession.username;
        (session.user as unknown as { groups?: string[] }).groups = serverSession.groups;
        (session.user as unknown as { sessionPublicId?: string }).sessionPublicId =
          serverSession.publicId;
      }

      return session;
    },
  },
});
