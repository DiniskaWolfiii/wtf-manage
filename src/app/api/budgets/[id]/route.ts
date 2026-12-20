import { after, NextResponse } from 'next/server';
import { recordAuditLog } from '@/lib/audit';
import { sendBudgetStatusChangedEmail } from '@/lib/email/dispatcher';
import { formatEurFromCents } from '@/lib/budget-types';
import { deleteBudget, getBudgetById, updateBudget } from '@/lib/budgets';
import { getDepartmentById } from '@/lib/crew';
import { requireSessionPermission } from '@/lib/server-auth';
import {
  sanitizeBudgetAmountCents,
  sanitizeBudgetName,
  sanitizeBudgetPriority,
  sanitizeBudgetStatus,
  sanitizeBudgetYear,
  sanitizeOptionalBudgetText,
} from '@/lib/validation';

function parseBudgetId(rawId: string): number | null {
  if (!/^\d+$/.test(rawId)) return null;
  const parsed = Number(rawId);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const authResult = await requireSessionPermission('budget.manage');
  if (authResult instanceof NextResponse) {
    return authResult;
  }

  const { id } = await context.params;
  const budgetId = parseBudgetId(id);
  if (!budgetId) {
    return NextResponse.json({ error: 'Invalid budget ID' }, { status: 400 });
  }

  const currentYear = new Date().getFullYear();

  try {
    const existing = await getBudgetById(budgetId, true);
    if (!existing) {
      return NextResponse.json({ error: 'Budget not found' }, { status: 404 });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    }

    const input = body as Record<string, unknown>;
    const updates: Parameters<typeof updateBudget>[1] = {
      actorUserId: authResult.userId,
      actorUsername: authResult.username,
    };

    let hasAnyField = false;
    let hasContentOrStatusChange = false;

    if (input.name !== undefined) {
      const name = sanitizeBudgetName(input.name);
      if (!name) {
        return NextResponse.json(
          { error: 'Budget name must be 1–160 characters' },
          { status: 400 }
        );
      }
      updates.name = name;
      hasAnyField = true;
      hasContentOrStatusChange = true;
    }

    if (input.amount !== undefined || input.amountCents !== undefined) {
      const amountCents = sanitizeBudgetAmountCents(input.amount, input.amountCents);
      if (amountCents === null) {
        return NextResponse.json(
          { error: 'Amount must be a positive EUR value (up to 100,000,000.00 €)' },
          { status: 400 }
        );
      }
      updates.amountCents = amountCents;
      hasAnyField = true;
      hasContentOrStatusChange = true;
    }

    if (input.departmentId !== undefined) {
      if (
        typeof input.departmentId !== 'number' ||
        !Number.isInteger(input.departmentId) ||
        input.departmentId <= 0
      ) {
        return NextResponse.json({ error: 'Invalid department ID' }, { status: 400 });
      }
      const dept = await getDepartmentById(input.departmentId);
      if (!dept) {
        return NextResponse.json({ error: 'Department not found' }, { status: 404 });
      }
      updates.departmentId = dept.id;
      updates.departmentNameSnapshot = dept.name;
      hasAnyField = true;
      hasContentOrStatusChange = true;
    }

    if (input.priority !== undefined) {
      const priority = sanitizeBudgetPriority(input.priority);
      if (!priority) {
        return NextResponse.json(
          { error: 'Priority must be one of: low, medium, high, critical' },
          { status: 400 }
        );
      }
      updates.priority = priority;
      hasAnyField = true;
      hasContentOrStatusChange = true;
    }

    if (input.budgetYear !== undefined) {
      const budgetYear = sanitizeBudgetYear(input.budgetYear, {
        minYear: 2020,
        maxYear: currentYear + 10,
      });
      if (budgetYear === null) {
        return NextResponse.json(
          { error: `Year must be between 2020 and ${currentYear + 10}` },
          { status: 400 }
        );
      }
      updates.budgetYear = budgetYear;
      hasAnyField = true;
      hasContentOrStatusChange = true;
    }

    if (input.description !== undefined) {
      const description = sanitizeOptionalBudgetText(input.description);
      if (description === undefined) {
        return NextResponse.json(
          { error: 'Description must be a string up to 2000 characters' },
          { status: 400 }
        );
      }
      updates.description = description;
      hasAnyField = true;
      hasContentOrStatusChange = true;
    }

    if (input.accountingNote !== undefined) {
      const accountingNote = sanitizeOptionalBudgetText(input.accountingNote);
      if (accountingNote === undefined) {
        return NextResponse.json(
          { error: 'Accounting note must be a string up to 2000 characters' },
          { status: 400 }
        );
      }
      updates.accountingNote = accountingNote;
      hasAnyField = true;
      hasContentOrStatusChange = true;
    }

    if (input.status !== undefined) {
      const status = sanitizeBudgetStatus(input.status);
      if (!status) {
        return NextResponse.json(
          { error: 'Status must be one of: pending, approved, rejected' },
          { status: 400 }
        );
      }
      updates.status = status;
      hasAnyField = true;
      hasContentOrStatusChange = true;
    }

    if (input.isNew !== undefined) {
      if (typeof input.isNew !== 'boolean') {
        return NextResponse.json({ error: 'isNew must be a boolean' }, { status: 400 });
      }
      updates.isNew = input.isNew;
      hasAnyField = true;
    }

    if (!hasAnyField) {
      return NextResponse.json({ error: 'No valid fields provided' }, { status: 400 });
    }

    const updated = await updateBudget(budgetId, updates);
    if (!updated) {
      return NextResponse.json({ error: 'Budget not found' }, { status: 404 });
    }

    const statusChanged = updates.status !== undefined && updates.status !== existing.status;
    const isReadToggleOnly = !hasContentOrStatusChange && updates.isNew !== undefined;

    const action = isReadToggleOnly
      ? 'budget.read_updated'
      : statusChanged
      ? 'budget.status_changed'
      : 'budget.updated';

    const summary = isReadToggleOnly
      ? `Marked budget "${updated.name}" as ${updated.isNew ? 'new (unread)' : 'read'}`
      : statusChanged
      ? `Changed budget "${updated.name}" status from ${existing.status} to ${updated.status}`
      : `Updated budget "${updated.name}" (${formatEurFromCents(updated.amountCents)}, ${updated.departmentName} ${updated.budgetYear})`;

    await recordAuditLog({
      category: 'admin',
      action,
      actorUserId: authResult.userId,
      actorUsername: authResult.username,
      targetType: 'budget',
      targetId: String(budgetId),
      targetLabel: updated.name,
      summary,
      metadata: {
        previous: {
          name: existing.name,
          amountCents: existing.amountCents,
          departmentId: existing.departmentId,
          departmentName: existing.departmentName,
          priority: existing.priority,
          budgetYear: existing.budgetYear,
          status: existing.status,
          isNew: existing.isNew,
        },
        next: {
          name: updated.name,
          amountCents: updated.amountCents,
          departmentId: updated.departmentId,
          departmentName: updated.departmentName,
          priority: updated.priority,
          budgetYear: updated.budgetYear,
          status: updated.status,
          isNew: updated.isNew,
        },
      },
    });

    if (statusChanged) {
      after(async () => {
        await sendBudgetStatusChangedEmail({
          budget: updated,
          previousStatus: existing.status,
          actorUsername: authResult.username,
        });
      });
    }

    return NextResponse.json({ budget: updated });
  } catch (err) {
    console.error('[API] PATCH /api/budgets/[id] failed:', (err as Error).message);
    return NextResponse.json({ error: 'Failed to update budget' }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const authResult = await requireSessionPermission('budget.manage');
  if (authResult instanceof NextResponse) {
    return authResult;
  }

  const { id } = await context.params;
  const budgetId = parseBudgetId(id);
  if (!budgetId) {
    return NextResponse.json({ error: 'Invalid budget ID' }, { status: 400 });
  }

  try {
    const existing = await getBudgetById(budgetId, true);
    if (!existing) {
      return NextResponse.json({ error: 'Budget not found' }, { status: 404 });
    }

    const deleted = await deleteBudget(budgetId);
    if (!deleted) {
      return NextResponse.json({ error: 'Budget not found' }, { status: 404 });
    }

    await recordAuditLog({
      category: 'admin',
      action: 'budget.deleted',
      actorUserId: authResult.userId,
      actorUsername: authResult.username,
      targetType: 'budget',
      targetId: String(budgetId),
      targetLabel: existing.name,
      summary: `Deleted budget "${existing.name}" (${formatEurFromCents(existing.amountCents)}, ${existing.departmentName} ${existing.budgetYear})`,
      metadata: {
        departmentId: existing.departmentId,
        departmentName: existing.departmentName,
        amountCents: existing.amountCents,
        priority: existing.priority,
        budgetYear: existing.budgetYear,
        status: existing.status,
      },
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[API] DELETE /api/budgets/[id] failed:', (err as Error).message);
    return NextResponse.json({ error: 'Failed to delete budget' }, { status: 500 });
  }
}
