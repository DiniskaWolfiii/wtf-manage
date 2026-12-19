import { NextResponse } from 'next/server';
import { listAllCrewAssignments, listDepartments } from '@/lib/crew';
import { getCrewProfileMap } from '@/lib/crew-profiles';
import { listKeycloakUsersMinimal } from '@/lib/keycloak';
import { requireSessionPermission } from '@/lib/server-auth';
import { getPortalSettings } from '@/lib/settings';
import { getSafeAvatarUrl } from '@/lib/validation';

export async function GET() {
  const authResult = await requireSessionPermission('crew.dashboard.view');
  if (authResult instanceof NextResponse) {
    return authResult;
  }

  try {
    const [departments, assignments, profileMap, settings] = await Promise.all([
      listDepartments(),
      listAllCrewAssignments(),
      getCrewProfileMap(),
      getPortalSettings(),
    ]);

    const userMap = new Map<string, { username: string; avatarUrl?: string }>();
    for (const [userId, profile] of profileMap.entries()) {
      userMap.set(userId, {
        username: profile.username,
        avatarUrl: profile.avatarUrl,
      });
    }

    const deptById = new Map(departments.map((d) => [d.id, d]));
    const visibleAssignments = assignments.filter((a) => {
      const dept = deptById.get(a.departmentId);
      return Boolean(dept && !dept.hideFromOrgChart);
    });

    // Only hit Keycloak if any visible assigned crew member does not yet have a cached master profile
    const hasMissingProfile = visibleAssignments.some((a) => !userMap.has(a.userId));
    if (hasMissingProfile) {
      const kcUsers = await listKeycloakUsersMinimal();
      if (kcUsers) {
        for (const u of kcUsers) {
          if (!userMap.has(u.id)) {
            userMap.set(u.id, {
              username: u.username,
              avatarUrl: getSafeAvatarUrl(u.avatarUrl) ?? undefined,
            });
          }
        }
      }
    }

    const membersByDept = new Map<
      number,
      Array<{
        userId: string;
        username: string;
        avatarUrl?: string;
        position: string;
        sortOrder: number;
      }>
    >();

    const uniqueCrewIds = new Set<string>();

    for (const a of visibleAssignments) {
      uniqueCrewIds.add(a.userId);
      const userInfo = userMap.get(a.userId);
      const list = membersByDept.get(a.departmentId) ?? [];
      list.push({
        userId: a.userId,
        username: userInfo?.username ?? 'Unknown User',
        avatarUrl: userInfo?.avatarUrl,
        position: a.position,
        sortOrder: a.sortOrder,
      });
      membersByDept.set(a.departmentId, list);
    }

    const visibleDepartments = departments.filter(
      (dept) => !dept.hideFromOrgChart && (membersByDept.get(dept.id)?.length ?? 0) > 0
    );
    const visibleDeptIds = new Set(visibleDepartments.map((d) => d.id));

    // Promote visible child departments past hidden (or empty) intermediate ancestors to the nearest visible parent
    const resolveVisibleParentId = (deptId: number): number | null => {
      const visited = new Set<number>([deptId]);
      let curr = deptById.get(deptId)?.parentDepartmentId ?? null;
      while (curr !== null) {
        if (visited.has(curr)) return null;
        visited.add(curr);
        if (visibleDeptIds.has(curr)) return curr;
        curr = deptById.get(curr)?.parentDepartmentId ?? null;
      }
      return null;
    };

    const orgDepartments = visibleDepartments.map((dept) => {
      const members = (membersByDept.get(dept.id) ?? []).sort((a, b) => {
        if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
        return a.username.localeCompare(b.username);
      });
      return {
        id: dept.id,
        name: dept.name,
        parentDepartmentId: resolveVisibleParentId(dept.id),
        members,
      };
    });

    return NextResponse.json({
      conventionName: settings.conventionName,
      totalCrewMembers: uniqueCrewIds.size,
      departments: orgDepartments,
    });
  } catch (err) {
    console.error('[API] GET /api/crew/org-chart failed:', (err as Error).message);
    return NextResponse.json(
      { error: 'Failed to load org chart' },
      { status: 500 }
    );
  }
}
