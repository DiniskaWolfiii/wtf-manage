import { after, NextResponse } from 'next/server';
import { recordAuditLog } from '@/lib/audit';
import { sendBudgetCreatedEmails } from '@/lib/email/dispatcher';
import {
  formatEurFromCents,
  type BudgetDepartmentOption,
  type BudgetScope,
} from '@/lib/budget-types';
import { createBudget, listBudgets } from '@/lib/budgets';
import {
  getCrewRolesForUser,
  getDepartmentById,
  listDepartments,
} from '@/lib/crew';
import { requireSessionPermission } from '@/lib/server-auth';
import {
  sanitizeBudgetAmountCents,
  sanitizeBudgetName,
  sanitizeBudgetPriority,
  sanitizeBudgetStatus,
  sanitizeBudgetYear,
  sanitizeOptionalBudgetText,
} from '@/lib/validation';

const BUDGET_ACCESS_PERMS = ['budget.request', 'budget.manage'] as const;

function parsePositiveIntParam(raw: string | null): number | null {
  if (!raw) return null;
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export async function GET(request: Request) {
  const authResult = await requireSessionPermission([...BUDGET_ACCESS_PERMS]);
  if (authResult instanceof NextResponse) {
    return authResult;
  }

  const canManage = authResult.permissions.includes('budget.manage');
  const currentYear = new Date().getFullYear();

  try {
    const { searchParams } = new URL(request.url);
    const rawScope = searchParams.get('scope');
    const scope: BudgetScope = rawScope === 'archive' ? 'archive' : 'active';

    const rawYear = searchParams.get('year');
    const year = rawYear
      ? sanitizeBudgetYear(rawYear, { minYear: 2000, maxYear: currentYear + 20 })
      : null;
    if (rawYear && year === null) {
      return NextResponse.json({ error: 'Invalid year filter' }, { status: 400 });
    }

    const rawDeptId = searchParams.get('departmentId');
    const departmentId = parsePositiveIntParam(rawDeptId);
    if (rawDeptId && departmentId === null) {
      return NextResponse.json({ error: 'Invalid departmentId filter' }, { status: 400 });
    }

    const rawStatus = searchParams.get('status');
    const status = rawStatus && rawStatus !== 'all' ? sanitizeBudgetStatus(rawStatus) : null;
    if (rawStatus && rawStatus !== 'all' && !status) {
      return NextResponse.json({ error: 'Invalid status filter' }, { status: 400 });
    }

    const rawPriority = searchParams.get('priority');
    const priority =
      rawPriority && rawPriority !== 'all' ? sanitizeBudgetPriority(rawPriority) : null;
    if (rawPriority && rawPriority !== 'all' && !priority) {
      return NextResponse.json({ error: 'Invalid priority filter' }, { status: 400 });
    }

    const q = searchParams.get('q')?.trim().slice(0, 120) || null;
    const onlyNew =
      canManage &&
      (searchParams.get('onlyNew') === 'true' || searchParams.get('onlyNew') === '1');

    let departments: BudgetDepartmentOption[] = [];
    let allowedDepartmentIds: number[] | null = null;

    if (canManage) {
      const allDepts = await listDepartments();
      departments = allDepts.map((d) => ({ id: d.id, name: d.name }));
    } else {
      const roles = await getCrewRolesForUser(authResult.userId, { includeHidden: true });
      const uniqueMap = new Map<number, string>();
      for (const r of roles) {
        uniqueMap.set(r.departmentId, r.departmentName);
      }
      departments = Array.from(uniqueMap.entries())
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name));
      allowedDepartmentIds = departments.map((d) => d.id);

      // Strict server-side IDOR guard on departmentId filter
      if (departmentId !== null && !allowedDepartmentIds.includes(departmentId)) {
        return NextResponse.json(
          { error: 'Forbidden: department is not assigned to your account' },
          { status: 403 }
        );
      }
    }

    const result = await listBudgets({
      scope,
      currentYear,
      allowedDepartmentIds,
      year,
      departmentId,
      status,
      priority,
      q,
      onlyNew,
      includeAccountingFields: canManage,
    });

    return NextResponse.json({
      budgets: result.budgets,
      summary: result.summary,
      departments,
      availableYears: result.availableYears,
      currentYear,
    });
  } catch (err) {
    console.error('[API] GET /api/budgets failed:', (err as Error).message);
    return NextResponse.json({ error: 'Failed to load budgets' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const authResult = await requireSessionPermission([...BUDGET_ACCESS_PERMS]);
  if (authResult instanceof NextResponse) {
    return authResult;
  }

  const canManage = authResult.permissions.includes('budget.manage');
  const currentYear = new Date().getFullYear();

  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    }

    const input = body as Record<string, unknown>;

    const name = sanitizeBudgetName(input.name);
    if (!name) {
      return NextResponse.json(
        { error: 'Budget name must be 1–160 characters' },
        { status: 400 }
      );
    }

    const amountCents = sanitizeBudgetAmountCents(input.amount, input.amountCents);
    if (amountCents === null) {
      return NextResponse.json(
        { error: 'Amount must be a positive EUR value (up to 100,000,000.00 €)' },
        { status: 400 }
      );
    }

    const departmentId =
      typeof input.departmentId === 'number' &&
      Number.isInteger(input.departmentId) &&
      input.departmentId > 0
        ? input.departmentId
        : null;
    if (!departmentId) {
      return NextResponse.json(
        { error: 'A valid department must be selected' },
        { status: 400 }
      );
    }

    const priority = sanitizeBudgetPriority(input.priority);
    if (!priority) {
      return NextResponse.json(
        { error: 'Priority must be one of: low, medium, high, critical' },
        { status: 400 }
      );
    }

    const minYear = canManage ? 2020 : currentYear;
    const maxYear = currentYear + 10;
    const budgetYear = sanitizeBudgetYear(input.budgetYear, { minYear, maxYear });
    if (budgetYear === null) {
      return NextResponse.json(
        {
          error: canManage
            ? `Year must be between ${minYear} and ${maxYear}`
            : `Budget year must be ${currentYear} or later (up to ${maxYear})`,
        },
        { status: 400 }
      );
    }

    const description = sanitizeOptionalBudgetText(input.description);
    if (input.description !== undefined && description === undefined) {
      return NextResponse.json(
        { error: 'Description must be a string up to 2000 characters' },
        { status: 400 }
      );
    }

    // Strict IDOR protection: requesters may only submit for their directly assigned departments.
    // Checked before getDepartmentById to avoid leaking existence of unassigned/hidden departments.
    if (!canManage) {
      const roles = await getCrewRolesForUser(authResult.userId, { includeHidden: true });
      const isAssigned = roles.some((r) => r.departmentId === departmentId);
      if (!isAssigned) {
        return NextResponse.json(
          { error: 'Forbidden: you can only request budgets for your assigned departments' },
          { status: 403 }
        );
      }
    }

    const department = await getDepartmentById(departmentId);
    if (!department) {
      return NextResponse.json({ error: 'Department not found' }, { status: 404 });
    }

    const created = await createBudget(
      {
        name,
        amountCents,
        departmentId: department.id,
        departmentNameSnapshot: department.name,
        priority,
        budgetYear,
        description: description ?? null,
        isNew: !canManage,
        createdByUserId: authResult.userId,
        createdByUsername: authResult.username,
      },
      canManage
    );

    await recordAuditLog({
      category: 'admin',
      action: 'budget.created',
      actorUserId: authResult.userId,
      actorUsername: authResult.username,
      targetType: 'budget',
      targetId: String(created.id),
      targetLabel: created.name,
      summary: `Requested budget "${created.name}" (${formatEurFromCents(created.amountCents)}) for ${department.name} (${budgetYear})`,
      metadata: {
        departmentId: department.id,
        departmentName: department.name,
        amountCents: created.amountCents,
        priority: created.priority,
        budgetYear: created.budgetYear,
        status: created.status,
      },
    });

    const budgetForEmail = { ...created, createdByUserId: authResult.userId };
    after(async () => {
      await sendBudgetCreatedEmails(budgetForEmail);
    });

    return NextResponse.json({ budget: created }, { status: 201 });
  } catch (err) {
    console.error('[API] POST /api/budgets failed:', (err as Error).message);
    return NextResponse.json({ error: 'Failed to create budget' }, { status: 500 });
  }
}
