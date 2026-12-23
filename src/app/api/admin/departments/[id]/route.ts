import { NextResponse } from 'next/server';
import { recordAuditLog } from '@/lib/audit';
import {
  getDepartmentById,
  getDepartmentMemberIds,
  getDepartmentMemberIdsExclusiveToGroup,
  updateDepartmentKeycloakMapping,
} from '@/lib/crew';
import {
  addUserToGroup,
  listKeycloakGroups,
  removeUserFromGroup,
} from '@/lib/keycloak';
import { isPrivilegedPortalGroup } from '@/lib/permissions';
import { requireSessionPermission } from '@/lib/server-auth';
import {
  revokeUserAccessImmediately,
  syncUserActiveSessionsFromKeycloak,
} from '@/lib/sessions';

function parseDepartmentId(rawId: string): number | null {
  const num = Number(rawId);
  return Number.isInteger(num) && num > 0 ? num : null;
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const authResult = await requireSessionPermission('admin.portal.manage');
  if (authResult instanceof NextResponse) {
    return authResult;
  }

  const { id: rawId } = await context.params;
  const id = parseDepartmentId(rawId);
  if (!id) {
    return NextResponse.json({ error: 'Invalid department ID' }, { status: 400 });
  }

  try {
    const dept = await getDepartmentById(id);
    if (!dept) {
      return NextResponse.json({ error: 'Department not found' }, { status: 404 });
    }

    const rawBody = (await request.json().catch(() => null)) as {
      keycloakGroupId?: unknown;
      syncMembers?: unknown;
      isConfidential?: unknown;
    } | null;

    if (!rawBody || typeof rawBody !== 'object') {
      return NextResponse.json({ error: 'Invalid request payload' }, { status: 400 });
    }

    if (
      rawBody.isConfidential !== undefined &&
      typeof rawBody.isConfidential !== 'boolean'
    ) {
      return NextResponse.json({ error: 'Invalid isConfidential value' }, { status: 400 });
    }

    const nextIsConfidential =
      typeof rawBody.isConfidential === 'boolean'
        ? rawBody.isConfidential
        : dept.isConfidential;
    const syncMembers = rawBody.syncMembers === true;

    let nextGroupId: string | null = dept.keycloakGroupId;
    let nextGroupName: string | null = dept.keycloakGroupName;

    if (rawBody.keycloakGroupId !== undefined) {
      if (rawBody.keycloakGroupId === null || rawBody.keycloakGroupId === '') {
        nextGroupId = null;
        nextGroupName = null;
      } else {
        if (typeof rawBody.keycloakGroupId !== 'string' || !rawBody.keycloakGroupId.trim()) {
          return NextResponse.json({ error: 'Invalid keycloakGroupId' }, { status: 400 });
        }

        const groups = await listKeycloakGroups();
        if (!groups) {
          return NextResponse.json(
            { error: 'Failed to verify Keycloak groups' },
            { status: 502 }
          );
        }

        const matchedGroup = groups.find((g) => g.id === rawBody.keycloakGroupId?.toString().trim());
        if (!matchedGroup) {
          return NextResponse.json(
            { error: 'Selected Keycloak group does not exist' },
            { status: 400 }
          );
        }

        // Prevent privilege escalation: super-admin / portal-admin groups must never be mapped to FR departments
        if (await isPrivilegedPortalGroup([matchedGroup.path, matchedGroup.name])) {
          return NextResponse.json(
            { error: 'Privileged admin Keycloak groups cannot be mapped to departments' },
            { status: 400 }
          );
        }

        nextGroupId = matchedGroup.id;
        nextGroupName = matchedGroup.name;
      }
    }

    const previousGroupId = dept.keycloakGroupId;
    const groupChangedOrUnlinked = Boolean(previousGroupId && previousGroupId !== nextGroupId);
    const confidentialGroupRevocationNeeded =
      groupChangedOrUnlinked && (dept.isConfidential || nextIsConfidential);

    let removedOldGroupMemberIds: string[] = [];
    if (confidentialGroupRevocationNeeded && previousGroupId) {
      const kcGroupsForPrev = await listKeycloakGroups();
      if (!kcGroupsForPrev) {
        return NextResponse.json(
          { error: 'Failed to verify previous Keycloak group before revocation' },
          { status: 502 }
        );
      }
      const prevKcGroup = kcGroupsForPrev.find((g) => g.id === previousGroupId);
      const prevCandidates = [
        prevKcGroup?.path ?? '',
        prevKcGroup?.name ?? '',
        dept.keycloakGroupName ?? '',
      ].filter(Boolean);

      if (!(await isPrivilegedPortalGroup(prevCandidates))) {
        removedOldGroupMemberIds = await getDepartmentMemberIdsExclusiveToGroup(
          id,
          previousGroupId
        );
        for (const userId of removedOldGroupMemberIds) {
          const removed = await removeUserFromGroup(userId, previousGroupId);
          if (!removed) {
            return NextResponse.json(
              { error: 'Failed to remove members from previous confidential Keycloak group' },
              { status: 502 }
            );
          }
        }
      }
    }

    const updated = await updateDepartmentKeycloakMapping(
      id,
      nextGroupId,
      nextGroupName,
      nextIsConfidential
    );

    let syncedCount = 0;
    const syncedUserIds: string[] = [];
    if (nextGroupId && syncMembers) {
      const memberIds = await getDepartmentMemberIds(id);
      for (const userId of memberIds) {
        const ok = await addUserToGroup(userId, nextGroupId);
        if (ok) {
          syncedCount += 1;
          syncedUserIds.push(userId);
        }
      }
    }

    let revokedUsersCount = 0;
    let failedKeycloakLogouts = 0;
    const revokedUserSet = new Set<string>();

    if (confidentialGroupRevocationNeeded && removedOldGroupMemberIds.length > 0) {
      for (const userId of removedOldGroupMemberIds) {
        const { keycloakSessionsRevoked } = await revokeUserAccessImmediately(userId);
        revokedUsersCount += 1;
        revokedUserSet.add(userId);
        if (!keycloakSessionsRevoked) {
          failedKeycloakLogouts += 1;
        }
      }
    }

    // Silently refresh active portal sessions for non-revoked members whose Keycloak group changed
    if (syncedUserIds.length > 0) {
      await Promise.allSettled(
        syncedUserIds
          .filter((uid) => !revokedUserSet.has(uid))
          .map((uid) => syncUserActiveSessionsFromKeycloak(uid))
      );
    }

    const warning =
      failedKeycloakLogouts > 0
        ? `Previous confidential group and local portal sessions were revoked for ${revokedUsersCount} member(s), but Keycloak SSO logout failed for ${failedKeycloakLogouts} user(s). Verify Keycloak service account permissions (manage-users).`
        : null;

    const summaryParts: string[] = [];
    if (previousGroupId !== nextGroupId) {
      summaryParts.push(
        nextGroupName
          ? `mapped to "${nextGroupName}"`
          : 'unlinked Keycloak group'
      );
    }
    if (dept.isConfidential !== nextIsConfidential) {
      summaryParts.push(
        nextIsConfidential ? 'marked as Confidential' : 'unmarked Confidential'
      );
    }
    const actionDescription =
      summaryParts.length > 0
        ? summaryParts.join(', ')
        : nextGroupName
        ? `synced mapping "${nextGroupName}"`
        : 'updated department mapping settings';

    await recordAuditLog({
      category: 'admin',
      action: 'department.keycloak_mapped',
      actorUserId: authResult.userId,
      actorUsername: authResult.username,
      targetType: 'department',
      targetId: String(dept.id),
      targetLabel: dept.name,
      summary: `Department "${dept.name}": ${actionDescription}`,
      metadata: {
        previousKeycloakGroupId: previousGroupId,
        keycloakGroupId: nextGroupId,
        keycloakGroupName: nextGroupName,
        previousIsConfidential: dept.isConfidential,
        isConfidential: nextIsConfidential,
        syncMembers,
        syncedCount,
        removedOldGroupCount: removedOldGroupMemberIds.length,
        revokedUsersCount,
        failedKeycloakLogouts,
      },
    });

    return NextResponse.json({
      department: updated,
      syncedCount,
      revokedUsersCount,
      failedKeycloakLogouts,
      ...(warning ? { warning } : {}),
    });
  } catch (err) {
    console.error('[API] PUT /api/admin/departments/[id] failed:', (err as Error).message);
    return NextResponse.json(
      { error: 'Failed to update department mapping' },
      { status: 500 }
    );
  }
}
