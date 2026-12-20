export type BudgetPriority = 'low' | 'medium' | 'high' | 'critical';
export type BudgetStatus = 'pending' | 'approved' | 'rejected';
export type BudgetScope = 'active' | 'archive';

export const BUDGET_PRIORITIES: readonly BudgetPriority[] = [
  'low',
  'medium',
  'high',
  'critical',
] as const;

export const BUDGET_STATUSES: readonly BudgetStatus[] = [
  'pending',
  'approved',
  'rejected',
] as const;

export const BUDGET_PRIORITY_META: Record<
  BudgetPriority,
  { label: string; color: string; weight: number }
> = {
  low: { label: 'Low', color: 'gray', weight: 1 },
  medium: { label: 'Medium', color: 'cyan', weight: 2 },
  high: { label: 'High', color: 'yellow', weight: 3 },
  critical: { label: 'Critical', color: 'red', weight: 4 },
};

export const BUDGET_STATUS_META: Record<
  BudgetStatus,
  { label: string; color: string }
> = {
  pending: { label: 'Pending', color: 'yellow' },
  approved: { label: 'Approved', color: 'teal' },
  rejected: { label: 'Rejected', color: 'red' },
};

export interface BudgetDepartmentOption {
  id: number;
  name: string;
}

export interface BudgetItem {
  id: number;
  name: string;
  amountCents: number;
  departmentId: number | null;
  departmentName: string;
  departmentDeleted: boolean;
  priority: BudgetPriority;
  budgetYear: number;
  description: string | null;
  status: BudgetStatus;
  accountingNote: string | null;
  createdByUsername: string;
  decidedByUsername: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
  // Accounting-only fields (omitted for non-managers)
  createdByUserId?: string;
  decidedByUserId?: string | null;
  isNew?: boolean;
  readByUsername?: string | null;
  readAt?: string | null;
}

export interface BudgetSummary {
  totalCount: number;
  totalRequestedCents: number;
  totalApprovedCents: number;
  totalPendingCents: number;
  pendingCount: number;
  unreadCount?: number;
}

export interface BudgetsListResponse {
  budgets: BudgetItem[];
  summary: BudgetSummary;
  departments: BudgetDepartmentOption[];
  availableYears: number[];
  currentYear: number;
}

const eurFormatter = new Intl.NumberFormat('de-DE', {
  style: 'currency',
  currency: 'EUR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatEurFromCents(cents: number): string {
  const safeCents = Number.isFinite(cents) ? cents : 0;
  return eurFormatter.format(safeCents / 100);
}
