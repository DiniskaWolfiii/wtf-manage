import { NextResponse } from 'next/server';
import { recordAuditLog } from '@/lib/audit';
import {
  deleteDepartment,
  getDepartmentById,
  getDepartmentMemberIds,
  getDepartmentMemberIdsExclusiveToGroup,
  updateDepartment,
  wouldCreateDepartmentCycle,
} from '@/lib/crew';
import { listKeycloakGroups, removeUserFromGroup } from '@/lib/keycloak';
import { isPrivilegedPortalGroup } from '@/lib/permissions';
import { requireSessionPermission } from '@/lib/server-auth';
import {
  revokeUserAccessImmediately,
  syncUserActiveSessionsFromKeycloak,
} from '@/lib/sessions';
import { sanitizeDepartmentName } from '@/lib/validation';

function parseDepartmentId(rawId: string): number | null {
  const num = Number(rawId);
  return Number.isInteger(num) && num > 0 ? num : null;
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const authResult = await requireSessionPermission('fr.departments.manage');
  if (authResult instanceof NextResponse) {
    return authResult;
  }

  const { id: rawId } = await context.params;
  const id = parseDepartmentId(rawId);
  if (!id) {
    return NextResponse.json({ error: 'Invalid department ID' }, { status: 400 });
  }

  try {
    const rawBody = (await request.json()) as {
      name?: unknown;
      parentDepartmentId?: unknown;
      hideFromOrgChart?: unknown;
    };

    const updates: {
      name?: string;
      parentDepartmentId?: number | null;
      hideFromOrgChart?: boolean;
    } = {};

    if (rawBody?.name !== undefined) {
      const name = sanitizeDepartmentName(rawBody.name);
      if (!name) {
        return NextResponse.json(
          { error: 'Department name must be 1-80 characters' },
          { status: 400 }
        );
      }
      updates.name = name;
    }

    if (rawBody?.parentDepartmentId !== undefined) {
      if (rawBody.parentDepartmentId === null) {
        updates.parentDepartmentId = null;
      } else {
        if (
          typeof rawBody.parentDepartmentId !== 'number' ||
          !Number.isInteger(rawBody.parentDepartmentId) ||
          rawBody.parentDepartmentId <= 0
        ) {
          return NextResponse.json(
            { error: 'Invalid parentDepartmentId' },
            { status: 400 }
          );
        }
        const parent = await getDepartmentById(rawBody.parentDepartmentId);
        if (!parent) {
          return NextResponse.json(
            { error: 'Parent department not found' },
            { status: 400 }
          );
        }
        const createsCycle = await wouldCreateDepartmentCycle(id, parent.id);
        if (createsCycle) {
          return NextResponse.json(
            { error: 'A department cannot be placed under itself or its own sub-departments' },
            { status: 400 }
          );
        }
        updates.parentDepartmentId = parent.id;
      }
    }

    if (rawBody?.hideFromOrgChart !== undefined) {
      if (typeof rawBody.hideFromOrgChart !== 'boolean') {
        return NextResponse.json(
          { error: 'Invalid hideFromOrgChart value' },
          { status: 400 }
        );
      }
      updates.hideFromOrgChart = rawBody.hideFromOrgChart;
    }

    if (
      updates.name === undefined &&
      updates.parentDepartmentId === undefined &&
      updates.hideFromOrgChart === undefined
    ) {
      return NextResponse.json({ error: 'No valid update fields provided' }, { status: 400 });
    }

    const updated = await updateDepartment(id, updates);
    if (!updated) {
      return NextResponse.json({ error: 'Department not found' }, { status: 404 });
    }

    await recordAuditLog({
      category: 'fr',
      action: 'department.updated',
      actorUserId: authResult.userId,
      actorUsername: authResult.username,
      targetType: 'department',
      targetId: String(updated.id),
      targetLabel: updated.name,
      summary: `Updated department "${updated.name}"`,
      metadata: updates,
    });

    const isPortalAdmin = authResult.permissions.includes('admin.portal.manage');
    return NextResponse.json({
      department: {
        ...updated,
        keycloakGroupId: isPortalAdmin ? updated.keycloakGroupId : null,
      },
    });
  } catch (err) {
    const mysqlErr = err as { code?: string; message?: string };
    if (mysqlErr.code === 'ER_DUP_ENTRY') {
      return NextResponse.json(
        { error: 'A department with this name already exists' },
        { status: 409 }
      );
    }
    console.error('[API] PATCH /api/fr/departments/[id] failed:', mysqlErr.message);
    return NextResponse.json({ error: 'Failed to update department' }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const authResult = await requireSessionPermission('fr.departments.manage');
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

    const allMemberIds = dept.isConfidential ? await getDepartmentMemberIds(id) : [];
    let exclusiveMemberIds: string[] = [];

    if (dept.keycloakGroupId) {
      const kcGroups = await listKeycloakGroups();
      if (!kcGroups) {
        return NextResponse.json(
          { error: 'Failed to verify mapped Keycloak group before deletion' },
          { status: 502 }
        );
      }
      const kcGroup = kcGroups.find((g) => g.id === dept.keycloakGroupId);
      const candidates = [
        kcGroup?.path ?? '',
        kcGroup?.name ?? '',
        dept.keycloakGroupName ?? '',
      ].filter(Boolean);
      if (!(await isPrivilegedPortalGroup(candidates))) {
        exclusiveMemberIds = await getDepartmentMemberIdsExclusiveToGroup(
          id,
          dept.keycloakGroupId
        );
        for (const userId of exclusiveMemberIds) {
          const removed = await removeUserFromGroup(userId, dept.keycloakGroupId);
          if (!removed) {
            return NextResponse.json(
              { error: 'Failed to remove members from mapped Keycloak group' },
              { status: 502 }
            );
          }
        }
      }
    }

    await deleteDepartment(id);

    let revokedUsersCount = 0;
    let failedKeycloakLogouts = 0;

    if (dept.isConfidential && allMemberIds.length > 0) {
      for (const userId of allMemberIds) {
        const { keycloakSessionsRevoked } = await revokeUserAccessImmediately(userId);
        revokedUsersCount += 1;
        if (!keycloakSessionsRevoked) {
          failedKeycloakLogouts += 1;
        }
      }
    } else if (exclusiveMemberIds.length > 0) {
      await Promise.allSettled(
        exclusiveMemberIds.map((uid) => syncUserActiveSessionsFromKeycloak(uid))
      );
    }

    const warning =
      failedKeycloakLogouts > 0
        ? `Deleted confidential department and terminated local portal sessions for ${revokedUsersCount} member(s), but Keycloak SSO logout failed for ${failedKeycloakLogouts} user(s).`
        : null;

    await recordAuditLog({
      category: 'fr',
      action: 'department.deleted',
      actorUserId: authResult.userId,
      actorUsername: authResult.username,
      targetType: 'department',
      targetId: String(dept.id),
      targetLabel: dept.name,
      summary: dept.isConfidential
        ? `Deleted confidential department "${dept.name}" (${revokedUsersCount} member session(s) revoked)`
        : `Deleted department "${dept.name}"`,
      metadata: {
        keycloakGroupName: dept.keycloakGroupName,
        isConfidential: dept.isConfidential,
        revokedUsersCount,
        failedKeycloakLogouts,
      },
    });

    return NextResponse.json({
      ok: true,
      revokedUsersCount,
      failedKeycloakLogouts,
      ...(warning ? { warning } : {}),
    });
  } catch (err) {
    console.error('[API] DELETE /api/fr/departments/[id] failed:', (err as Error).message);
    return NextResponse.json({ error: 'Failed to delete department' }, { status: 500 });
  }
}
