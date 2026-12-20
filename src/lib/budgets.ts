import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { ensureCrewTables } from '@/lib/crew';
import { ensureDatabaseExists, getPool } from '@/lib/db';
import type {
  BudgetItem,
  BudgetPriority,
  BudgetScope,
  BudgetStatus,
  BudgetSummary,
} from '@/lib/budget-types';

interface BudgetRow extends RowDataPacket {
  id: number;
  name: string;
  amount_cents: number | string;
  department_id: number | null;
  resolved_department_name: string;
  department_exists: number;
  priority: BudgetPriority;
  budget_year: number;
  description: string | null;
  status: BudgetStatus;
  accounting_note: string | null;
  is_new: number;
  read_by_user_id: string | null;
  read_by_username: string | null;
  read_at: Date | string | null;
  created_by_user_id: string;
  created_by_username: string;
  decided_by_user_id: string | null;
  decided_by_username: string | null;
  decided_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface YearRow extends RowDataPacket {
  budget_year: number;
}

interface UnreadCountRow extends RowDataPacket {
  unread_count: number | string;
}

interface SummaryRow extends RowDataPacket {
  total_count: number | string;
  total_requested_cents: number | string;
  total_approved_cents: number | string;
  total_pending_cents: number | string;
  pending_count: number | string;
}

const MAX_BUDGET_ROWS = 1000;

const globalForBudgets = globalThis as unknown as {
  budgetsTableReady?: Promise<void>;
};

/**
 * Ensures the `budgets` table exists in the `wtf_manage` database.
 */
export async function ensureBudgetsTable(): Promise<void> {
  if (!globalForBudgets.budgetsTableReady) {
    globalForBudgets.budgetsTableReady = (async () => {
      try {
        await ensureDatabaseExists();
      } catch (err) {
        console.warn('[DB] ensureDatabaseExists skipped or failed:', (err as Error).message);
      }

      await ensureCrewTables();
      const pool = getPool();
      await pool.query(`
        CREATE TABLE IF NOT EXISTS budgets (
          id INT AUTO_INCREMENT PRIMARY KEY,
          name VARCHAR(160) NOT NULL,
          amount_cents BIGINT UNSIGNED NOT NULL,
          department_id INT NULL,
          department_name_snapshot VARCHAR(80) NOT NULL,
          priority ENUM('low', 'medium', 'high', 'critical') NOT NULL DEFAULT 'medium',
          budget_year SMALLINT UNSIGNED NOT NULL,
          description TEXT NULL,
          status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
          accounting_note TEXT NULL,
          is_new TINYINT(1) NOT NULL DEFAULT 1,
          read_by_user_id VARCHAR(64) NULL,
          read_by_username VARCHAR(120) NULL,
          read_at TIMESTAMP NULL,
          created_by_user_id VARCHAR(64) NOT NULL,
          created_by_username VARCHAR(120) NOT NULL,
          decided_by_user_id VARCHAR(64) NULL,
          decided_by_username VARCHAR(120) NULL,
          decided_at TIMESTAMP NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          INDEX idx_budgets_year_status (budget_year, status),
          INDEX idx_budgets_dept_year (department_id, budget_year),
          INDEX idx_budgets_is_new_year (is_new, budget_year),
          CONSTRAINT fk_budgets_department
            FOREIGN KEY (department_id) REFERENCES departments(id)
            ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
    })().catch((err) => {
      globalForBudgets.budgetsTableReady = undefined;
      throw err;
    });
  }
  return globalForBudgets.budgetsTableReady;
}

function toIsoStringOrNull(val: Date | string | null): string | null {
  if (val === null || val === undefined) return null;
  const d = val instanceof Date ? val : new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function mapBudgetRow(row: BudgetRow, includeAccountingFields: boolean): BudgetItem {
  const base: BudgetItem = {
    id: Number(row.id),
    name: row.name,
    amountCents: Number(row.amount_cents),
    departmentId: row.department_id !== null ? Number(row.department_id) : null,
    departmentName: row.resolved_department_name,
    departmentDeleted: row.department_id === null || !row.department_exists,
    priority: row.priority,
    budgetYear: Number(row.budget_year),
    description: row.description ?? null,
    status: row.status,
    accountingNote: row.accounting_note ?? null,
    createdByUsername: row.created_by_username,
    decidedByUsername: row.decided_by_username ?? null,
    decidedAt: toIsoStringOrNull(row.decided_at),
    createdAt: toIsoStringOrNull(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIsoStringOrNull(row.updated_at) ?? new Date().toISOString(),
  };

  if (includeAccountingFields) {
    base.createdByUserId = row.created_by_user_id;
    base.decidedByUserId = row.decided_by_user_id ?? null;
    base.isNew = Boolean(row.is_new);
    base.readByUsername = row.read_by_username ?? null;
    base.readAt = toIsoStringOrNull(row.read_at);
  }

  return base;
}

const BUDGET_SELECT_SQL = `
  SELECT b.id, b.name, b.amount_cents, b.department_id,
         COALESCE(d.name, b.department_name_snapshot) AS resolved_department_name,
         CASE WHEN d.id IS NOT NULL THEN 1 ELSE 0 END AS department_exists,
         b.priority, b.budget_year, b.description, b.status, b.accounting_note,
         b.is_new, b.read_by_user_id, b.read_by_username, b.read_at,
         b.created_by_user_id, b.created_by_username,
         b.decided_by_user_id, b.decided_by_username, b.decided_at,
         b.created_at, b.updated_at
  FROM budgets b
  LEFT JOIN departments d ON d.id = b.department_id
`;

export interface ListBudgetsParams {
  scope: BudgetScope;
  currentYear: number;
  allowedDepartmentIds?: number[] | null; // null = unrestricted (Accounting)
  year?: number | null;
  departmentId?: number | null;
  status?: BudgetStatus | null;
  priority?: BudgetPriority | null;
  q?: string | null;
  onlyNew?: boolean;
  includeAccountingFields: boolean;
}

export async function listBudgets(params: ListBudgetsParams): Promise<{
  budgets: BudgetItem[];
  summary: BudgetSummary;
  availableYears: number[];
}> {
  await ensureBudgetsTable();

  // Fail closed when restricted user has no assigned departments
  if (params.allowedDepartmentIds && params.allowedDepartmentIds.length === 0) {
    return {
      budgets: [],
      summary: {
        totalCount: 0,
        totalRequestedCents: 0,
        totalApprovedCents: 0,
        totalPendingCents: 0,
        pendingCount: 0,
        ...(params.includeAccountingFields ? { unreadCount: 0 } : {}),
      },
      availableYears: [],
    };
  }

  const pool = getPool();
  const baseWhere: string[] = [];
  const baseValues: Array<string | number> = [];

  if (params.scope === 'archive') {
    baseWhere.push('b.budget_year < ?');
    baseValues.push(params.currentYear);
  } else {
    baseWhere.push('b.budget_year >= ?');
    baseValues.push(params.currentYear);
  }

  if (params.allowedDepartmentIds) {
    const placeholders = params.allowedDepartmentIds.map(() => '?').join(', ');
    baseWhere.push(`b.department_id IN (${placeholders})`);
    baseValues.push(...params.allowedDepartmentIds);
  }

  // Available years within the active/archive scope & department visibility
  const [yearRows] = await pool.execute<YearRow[]>(
    `SELECT DISTINCT b.budget_year
     FROM budgets b
     WHERE ${baseWhere.join(' AND ')}
     ORDER BY b.budget_year ${params.scope === 'archive' ? 'DESC' : 'ASC'}`,
    baseValues
  );
  const availableYears = yearRows.map((r) => Number(r.budget_year));

  // Unread count within current scope for Accounting (independent of onlyNew filter)
  let unreadCount: number | undefined;
  if (params.includeAccountingFields) {
    const unreadWhere = [...baseWhere, 'b.is_new = 1'];
    const unreadValues = [...baseValues];
    if (params.year) {
      unreadWhere.push('b.budget_year = ?');
      unreadValues.push(params.year);
    }
    if (params.departmentId) {
      unreadWhere.push('b.department_id = ?');
      unreadValues.push(params.departmentId);
    }
    const [unreadRows] = await pool.execute<UnreadCountRow[]>(
      `SELECT COUNT(*) AS unread_count FROM budgets b WHERE ${unreadWhere.join(' AND ')}`,
      unreadValues
    );
    unreadCount = Number(unreadRows[0]?.unread_count ?? 0);
  }

  // Apply additional query filters
  const whereClauses = [...baseWhere];
  const values = [...baseValues];

  if (params.year) {
    whereClauses.push('b.budget_year = ?');
    values.push(params.year);
  }

  if (params.departmentId) {
    whereClauses.push('b.department_id = ?');
    values.push(params.departmentId);
  }

  if (params.status) {
    whereClauses.push('b.status = ?');
    values.push(params.status);
  }

  if (params.priority) {
    whereClauses.push('b.priority = ?');
    values.push(params.priority);
  }

  if (params.includeAccountingFields && params.onlyNew) {
    whereClauses.push('b.is_new = 1');
  }

  if (params.q && params.q.trim()) {
    const escaped = params.q.trim().slice(0, 120).replace(/[\\%_]/g, '\\$&');
    const pattern = `%${escaped}%`;
    whereClauses.push(
      '(b.name LIKE ? OR b.description LIKE ? OR b.created_by_username LIKE ? OR COALESCE(d.name, b.department_name_snapshot) LIKE ?)'
    );
    values.push(pattern, pattern, pattern, pattern);
  }

  const orderBy = params.includeAccountingFields
    ? params.scope === 'archive'
      ? 'ORDER BY b.is_new DESC, b.budget_year DESC, b.created_at DESC, b.id DESC'
      : 'ORDER BY b.is_new DESC, b.budget_year ASC, FIELD(b.priority, "critical", "high", "medium", "low"), b.created_at DESC, b.id DESC'
    : params.scope === 'archive'
    ? 'ORDER BY b.budget_year DESC, b.created_at DESC, b.id DESC'
    : 'ORDER BY b.budget_year ASC, FIELD(b.priority, "critical", "high", "medium", "low"), b.created_at DESC, b.id DESC';

  const whereSql = whereClauses.join(' AND ');

  const [summaryRows] = await pool.execute<SummaryRow[]>(
    `SELECT COUNT(*) AS total_count,
            COALESCE(SUM(b.amount_cents), 0) AS total_requested_cents,
            COALESCE(SUM(CASE WHEN b.status = 'approved' THEN b.amount_cents ELSE 0 END), 0) AS total_approved_cents,
            COALESCE(SUM(CASE WHEN b.status = 'pending' THEN b.amount_cents ELSE 0 END), 0) AS total_pending_cents,
            COALESCE(SUM(CASE WHEN b.status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_count
     FROM budgets b
     LEFT JOIN departments d ON d.id = b.department_id
     WHERE ${whereSql}`,
    values
  );

  const [rows] = await pool.execute<BudgetRow[]>(
    `${BUDGET_SELECT_SQL}
     WHERE ${whereSql}
     ${orderBy}
     LIMIT ?`,
    [...values, MAX_BUDGET_ROWS]
  );

  const budgets = rows.map((row) => mapBudgetRow(row, params.includeAccountingFields));
  const agg = summaryRows[0];

  return {
    budgets,
    summary: {
      totalCount: Number(agg?.total_count ?? 0),
      totalRequestedCents: Number(agg?.total_requested_cents ?? 0),
      totalApprovedCents: Number(agg?.total_approved_cents ?? 0),
      totalPendingCents: Number(agg?.total_pending_cents ?? 0),
      pendingCount: Number(agg?.pending_count ?? 0),
      ...(params.includeAccountingFields ? { unreadCount: unreadCount ?? 0 } : {}),
    },
    availableYears,
  };
}

export async function getBudgetById(
  id: number,
  includeAccountingFields = true
): Promise<BudgetItem | null> {
  await ensureBudgetsTable();
  const pool = getPool();
  const [rows] = await pool.execute<BudgetRow[]>(
    `${BUDGET_SELECT_SQL} WHERE b.id = ? LIMIT 1`,
    [id]
  );
  return rows[0] ? mapBudgetRow(rows[0], includeAccountingFields) : null;
}

export interface CreateBudgetInput {
  name: string;
  amountCents: number;
  departmentId: number;
  departmentNameSnapshot: string;
  priority: BudgetPriority;
  budgetYear: number;
  description: string | null;
  isNew: boolean;
  createdByUserId: string;
  createdByUsername: string;
}

export async function createBudget(
  input: CreateBudgetInput,
  includeAccountingFields: boolean
): Promise<BudgetItem> {
  await ensureBudgetsTable();
  const pool = getPool();

  const [result] = await pool.execute<ResultSetHeader>(
    `INSERT INTO budgets (
      name, amount_cents, department_id, department_name_snapshot,
      priority, budget_year, description, status, is_new,
      created_by_user_id, created_by_username
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    [
      input.name,
      input.amountCents,
      input.departmentId,
      input.departmentNameSnapshot,
      input.priority,
      input.budgetYear,
      input.description,
      input.isNew ? 1 : 0,
      input.createdByUserId,
      input.createdByUsername.slice(0, 120),
    ]
  );

  const created = await getBudgetById(result.insertId, includeAccountingFields);
  if (!created) {
    throw new Error('Failed to retrieve newly created budget');
  }
  return created;
}

export interface UpdateBudgetInput {
  name?: string;
  amountCents?: number;
  departmentId?: number;
  departmentNameSnapshot?: string;
  priority?: BudgetPriority;
  budgetYear?: number;
  description?: string | null;
  status?: BudgetStatus;
  accountingNote?: string | null;
  isNew?: boolean;
  actorUserId: string;
  actorUsername: string;
}

export async function updateBudget(
  id: number,
  updates: UpdateBudgetInput
): Promise<BudgetItem | null> {
  await ensureBudgetsTable();
  const existing = await getBudgetById(id, true);
  if (!existing) {
    return null;
  }

  const fields: string[] = [];
  const values: Array<string | number | null> = [];

  if (updates.name !== undefined) {
    fields.push('name = ?');
    values.push(updates.name);
  }
  if (updates.amountCents !== undefined) {
    fields.push('amount_cents = ?');
    values.push(updates.amountCents);
  }
  if (updates.departmentId !== undefined) {
    fields.push('department_id = ?');
    values.push(updates.departmentId);
  }
  if (updates.departmentNameSnapshot !== undefined) {
    fields.push('department_name_snapshot = ?');
    values.push(updates.departmentNameSnapshot);
  }
  if (updates.priority !== undefined) {
    fields.push('priority = ?');
    values.push(updates.priority);
  }
  if (updates.budgetYear !== undefined) {
    fields.push('budget_year = ?');
    values.push(updates.budgetYear);
  }
  if (updates.description !== undefined) {
    fields.push('description = ?');
    values.push(updates.description);
  }
  if (updates.accountingNote !== undefined) {
    fields.push('accounting_note = ?');
    values.push(updates.accountingNote);
  }

  if (updates.status !== undefined) {
    fields.push('status = ?');
    values.push(updates.status);
    if (updates.status === 'pending') {
      fields.push('decided_by_user_id = NULL, decided_by_username = NULL, decided_at = NULL');
    } else if (updates.status !== existing.status || !existing.decidedAt) {
      fields.push('decided_by_user_id = ?, decided_by_username = ?, decided_at = CURRENT_TIMESTAMP');
      values.push(updates.actorUserId, updates.actorUsername.slice(0, 120));
    }
  }

  const hasContentOrStatusUpdate =
    updates.name !== undefined ||
    updates.amountCents !== undefined ||
    updates.departmentId !== undefined ||
    updates.priority !== undefined ||
    updates.budgetYear !== undefined ||
    updates.description !== undefined ||
    updates.accountingNote !== undefined ||
    updates.status !== undefined;

  // Determine target is_new value:
  // Explicit isNew wins; otherwise any edit/status decision automatically marks it read.
  let nextIsNew: boolean | undefined = updates.isNew;
  if (nextIsNew === undefined && hasContentOrStatusUpdate && existing.isNew) {
    nextIsNew = false;
  }

  if (nextIsNew !== undefined) {
    fields.push('is_new = ?');
    values.push(nextIsNew ? 1 : 0);
    if (nextIsNew) {
      fields.push('read_by_user_id = NULL, read_by_username = NULL, read_at = NULL');
    } else if (existing.isNew || !existing.readAt) {
      fields.push('read_by_user_id = ?, read_by_username = ?, read_at = CURRENT_TIMESTAMP');
      values.push(updates.actorUserId, updates.actorUsername.slice(0, 120));
    }
  }

  if (fields.length === 0) {
    return existing;
  }

  values.push(id);
  const pool = getPool();
  const [result] = await pool.execute<ResultSetHeader>(
    `UPDATE budgets SET ${fields.join(', ')} WHERE id = ?`,
    values
  );

  if (result.affectedRows === 0) {
    return null;
  }

  return getBudgetById(id, true);
}

export async function deleteBudget(id: number): Promise<boolean> {
  await ensureBudgetsTable();
  const pool = getPool();
  const [result] = await pool.execute<ResultSetHeader>(
    'DELETE FROM budgets WHERE id = ?',
    [id]
  );
  return result.affectedRows > 0;
}
