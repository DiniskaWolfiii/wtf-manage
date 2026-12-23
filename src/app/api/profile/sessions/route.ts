import { NextRequest, NextResponse } from 'next/server';
import { auth, signOut } from '@/auth';
import { recordAuditLog } from '@/lib/audit';
import { getCurrentSessionRawId } from '@/lib/server-auth';
import {
  deleteServerSessionByPublicId,
  listActiveUserSessions,
  revokeUserAccessImmediately,
} from '@/lib/sessions';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, private',
};

/**
 * List all currently active server-side portal sessions for the authenticated user.
 */
export async function GET() {
  const session = await auth();
  if (!session || !session.user || !session.user.id) {
    return NextResponse.json(
      { error: 'Unauthorized' },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const currentRawSessionId = await getCurrentSessionRawId();
    const sessions = await listActiveUserSessions(
      session.user.id,
      currentRawSessionId
    );
    return NextResponse.json({ sessions }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    console.error('[API] GET /api/profile/sessions failed:', (err as Error).message);
    return NextResponse.json(
      { error: 'Failed to load active sessions' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

/**
 * Revoke a single active portal session (`?sessionId=<uuid>`) or sign out all
 * devices including Keycloak SSO (`?all=true`) for the authenticated user.
 */
export async function DELETE(req: NextRequest) {
  const session = await auth();
  if (!session || !session.user || !session.user.id) {
    return NextResponse.json(
      { error: 'Unauthorized' },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  const userId = session.user.id;
  const actorUsername =
    (session.user as unknown as { username?: string }).username ||
    session.user.name ||
    userId;
  const currentPublicId =
    (session.user as unknown as { sessionPublicId?: string }).sessionPublicId ?? null;

  const { searchParams } = new URL(req.url);
  const revokeAll = searchParams.get('all') === 'true';
  const sessionId = searchParams.get('sessionId')?.trim() ?? '';

  try {
    if (revokeAll) {
      const { deletedLocalSessions, keycloakSessionsRevoked } =
        await revokeUserAccessImmediately(userId);
      await signOut({ redirect: false });

      await recordAuditLog({
        category: 'profile',
        action: 'profile.all_sessions_revoked',
        actorUserId: userId,
        actorUsername,
        targetType: 'session',
        targetId: userId,
        targetLabel: actorUsername,
        summary: `Signed out all devices for "${actorUsername}" (${deletedLocalSessions} portal session(s))`,
        metadata: {
          deletedLocalSessions,
          keycloakSessionsRevoked,
        },
      });

      return NextResponse.json(
        {
          ok: true,
          all: true,
          deletedLocalSessions,
          keycloakSessionsRevoked,
          ...(keycloakSessionsRevoked
            ? {}
            : {
                warning:
                  'All local portal sessions were ended, but Keycloak SSO session revocation could not be confirmed.',
              }),
        },
        { headers: NO_STORE_HEADERS }
      );
    }

    if (!sessionId || !UUID_REGEX.test(sessionId)) {
      return NextResponse.json(
        { error: 'Invalid sessionId' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const { deleted, keycloakSessionRevoked } = await deleteServerSessionByPublicId(
      userId,
      sessionId
    );
    if (!deleted) {
      return NextResponse.json(
        { error: 'Session not found' },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    const signedOutCurrent = Boolean(currentPublicId && currentPublicId === sessionId);
    if (signedOutCurrent) {
      await signOut({ redirect: false });
    }

    await recordAuditLog({
      category: 'profile',
      action: 'profile.session_revoked',
      actorUserId: userId,
      actorUsername,
      targetType: 'session',
      targetId: sessionId,
      targetLabel: actorUsername,
      summary: `Revoked portal session (${sessionId}) for "${actorUsername}"`,
      metadata: { sessionPublicId: sessionId, signedOutCurrent, keycloakSessionRevoked },
    });

    return NextResponse.json(
      {
        ok: true,
        signedOutCurrent,
        keycloakSessionRevoked,
        ...(keycloakSessionRevoked === false
          ? {
              warning:
                'Local portal session was ended, but the associated Keycloak SSO session could not be terminated.',
            }
          : {}),
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    console.error('[API] DELETE /api/profile/sessions failed:', (err as Error).message);
    return NextResponse.json(
      { error: 'Failed to revoke session' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
