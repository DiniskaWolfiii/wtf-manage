'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Group,
  Loader,
  Modal,
  Paper,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Tabs,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core';
import {
  IconAlertCircle,
  IconArchive,
  IconCalendarStats,
  IconCheck,
  IconEdit,
  IconEye,
  IconMailOpened,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import {
  BUDGET_PRIORITIES,
  BUDGET_PRIORITY_META,
  BUDGET_STATUSES,
  BUDGET_STATUS_META,
  formatEurFromCents,
  type BudgetDepartmentOption,
  type BudgetItem,
  type BudgetScope,
  type BudgetSummary,
  type BudgetsListResponse,
} from '@/lib/budget-types';
import { notifyError, notifySuccess } from '@/lib/notify';
import { PageHeader } from '@/components/ui/PageHeader';
import { BudgetDetailModal } from '@/components/budgets/BudgetDetailModal';
import { BudgetFormModal } from '@/components/budgets/BudgetFormModal';

interface BudgetsWorkspaceProps {
  canManage: boolean;
  canRequest: boolean;
}

const EMPTY_SUMMARY: BudgetSummary = {
  totalCount: 0,
  totalRequestedCents: 0,
  totalApprovedCents: 0,
  totalPendingCents: 0,
  pendingCount: 0,
  unreadCount: 0,
};

export function BudgetsWorkspace({ canManage, canRequest }: BudgetsWorkspaceProps) {
  const [scope, setScope] = useState<BudgetScope>('active');
  const [yearFilter, setYearFilter] = useState<string | null>(null);
  const [departmentFilter, setDepartmentFilter] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [onlyNew, setOnlyNew] = useState(false);

  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [budgets, setBudgets] = useState<BudgetItem[]>([]);
  const [summary, setSummary] = useState<BudgetSummary>(EMPTY_SUMMARY);
  const [departments, setDepartments] = useState<BudgetDepartmentOption[]>([]);
  const [availableYears, setAvailableYears] = useState<number[]>([]);
  const [currentYear, setCurrentYear] = useState<number>(() => new Date().getFullYear());

  const [formOpened, setFormOpened] = useState(false);
  const [formMode, setFormMode] = useState<'create' | 'edit'>('create');
  const [formSessionKey, setFormSessionKey] = useState(0);
  const [editingBudget, setEditingBudget] = useState<BudgetItem | null>(null);

  const [detailBudget, setDetailBudget] = useState<BudgetItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BudgetItem | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const buildQueryString = useCallback(() => {
    const params = new URLSearchParams();
    params.set('scope', scope);
    if (yearFilter) params.set('year', yearFilter);
    if (departmentFilter) params.set('departmentId', departmentFilter);
    if (statusFilter && statusFilter !== 'all') params.set('status', statusFilter);
    if (priorityFilter && priorityFilter !== 'all') params.set('priority', priorityFilter);
    if (debouncedSearch) params.set('q', debouncedSearch);
    if (canManage && onlyNew) params.set('onlyNew', 'true');
    return params.toString();
  }, [
    scope,
    yearFilter,
    departmentFilter,
    statusFilter,
    priorityFilter,
    debouncedSearch,
    canManage,
    onlyNew,
  ]);

  const applyBudgetResponse = useCallback(
    (data: Partial<BudgetsListResponse>) => {
      const loadedBudgets = Array.isArray(data.budgets) ? data.budgets : [];
      setBudgets(loadedBudgets);
      setSummary(data.summary ?? EMPTY_SUMMARY);
      setDepartments(Array.isArray(data.departments) ? data.departments : []);
      setAvailableYears(Array.isArray(data.availableYears) ? data.availableYears : []);
      if (typeof data.currentYear === 'number') {
        setCurrentYear(data.currentYear);
      }
      setDetailBudget((prev) =>
        prev ? loadedBudgets.find((b) => b.id === prev.id) ?? null : null
      );
    },
    []
  );

  const loadBudgets = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const res = await fetch(`/api/budgets?${buildQueryString()}`, {
        cache: 'no-store',
      });
      const data = (await res.json().catch(() => ({}))) as Partial<BudgetsListResponse> & {
        error?: string;
      };
      if (!res.ok) {
        setErrorMessage(data.error || 'Failed to load budgets.');
        return;
      }
      applyBudgetResponse(data);
    } catch {
      setErrorMessage('Network error while loading budgets.');
    } finally {
      setLoading(false);
    }
  }, [buildQueryString, applyBudgetResponse]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/budgets?${buildQueryString()}`, { cache: 'no-store' })
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as Partial<BudgetsListResponse> & {
          error?: string;
        };
        if (cancelled) return;
        setErrorMessage(null);
        if (!res.ok) {
          setErrorMessage(data.error || 'Failed to load budgets.');
          return;
        }
        applyBudgetResponse(data);
      })
      .catch(() => {
        if (!cancelled) {
          setErrorMessage('Network error while loading budgets.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [buildQueryString, applyBudgetResponse]);

  const handleScopeChange = (val: string | null) => {
    if (val !== 'active' && val !== 'archive') return;
    setScope(val);
    setYearFilter(null);
  };

  const yearOptions = useMemo(() => {
    const unique = Array.from(new Set(availableYears));
    return unique.map((y) => ({ value: String(y), label: String(y) }));
  }, [availableYears]);

  const departmentOptions = useMemo(
    () => departments.map((d) => ({ value: String(d.id), label: d.name })),
    [departments]
  );

  const statusOptions = useMemo(
    () => [
      { value: 'all', label: 'All statuses' },
      ...BUDGET_STATUSES.map((s) => ({
        value: s,
        label: BUDGET_STATUS_META[s].label,
      })),
    ],
    []
  );

  const priorityOptions = useMemo(
    () => [
      { value: 'all', label: 'All priorities' },
      ...BUDGET_PRIORITIES.map((p) => ({
        value: p,
        label: BUDGET_PRIORITY_META[p].label,
      })),
    ],
    []
  );

  const hasActiveFilters =
    Boolean(yearFilter) ||
    Boolean(departmentFilter) ||
    statusFilter !== 'all' ||
    priorityFilter !== 'all' ||
    Boolean(searchInput.trim()) ||
    onlyNew;

  const resetFilters = () => {
    setYearFilter(null);
    setDepartmentFilter(null);
    setStatusFilter('all');
    setPriorityFilter('all');
    setSearchInput('');
    setDebouncedSearch('');
    setOnlyNew(false);
  };

  const handleQuickPatch = async (
    budget: BudgetItem,
    payload: Record<string, unknown>,
    successMsg: string
  ) => {
    setBusyId(budget.id);
    try {
      const res = await fetch(`/api/budgets/${budget.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notifyError(data.error || 'Failed to update budget.');
        return;
      }
      notifySuccess(successMsg);
      await loadBudgets();
    } catch {
      notifyError('Network error while updating budget.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/budgets/${deleteTarget.id}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notifyError(data.error || 'Failed to delete budget.');
        return;
      }
      notifySuccess(`Budget "${deleteTarget.name}" deleted.`);
      setDeleteTarget(null);
      await loadBudgets();
    } catch {
      notifyError('Network error while deleting budget.');
    } finally {
      setDeleting(false);
    }
  };

  const canCreateBudget = (canManage || canRequest) && departments.length > 0;

  return (
    <>
      <Stack gap="lg">
        <PageHeader
          title="Budgets"
          badge={
            canManage && (summary.unreadCount ?? 0) > 0
              ? `${summary.unreadCount} New`
              : undefined
          }
          badgeColor="cyan"
          tooltip={
            canManage
              ? 'Manage and review budget requests across all departments. New submissions are highlighted until marked as read or acted on.'
              : 'Request budgets for your assigned department(s) and track their approval status.'
          }
          actions={
            <>
              <Button
                variant="default"
                size="xs"
                leftSection={<IconRefresh size={14} />}
                onClick={() => void loadBudgets()}
                loading={loading}
              >
                Refresh
              </Button>
              {(canManage || canRequest) && (
                <Button
                  size="xs"
                  leftSection={<IconPlus size={14} />}
                  disabled={!canCreateBudget}
                  onClick={() => {
                    setFormMode('create');
                    setEditingBudget(null);
                    setFormSessionKey((k) => k + 1);
                    setFormOpened(true);
                  }}
                >
                  Request Budget
                </Button>
              )}
            </>
          }
        />

        {!loading && !canManage && departments.length === 0 && (
          <Alert color="yellow" icon={<IconAlertCircle size={16} />}>
            You are not currently assigned to any department in Crew Management. Ask Furry
            Resources to assign your department before requesting or viewing budgets.
          </Alert>
        )}

        {errorMessage && (
          <Alert color="red" icon={<IconAlertCircle size={16} />}>
            {errorMessage}
          </Alert>
        )}

        <Tabs value={scope} onChange={handleScopeChange}>
          <Tabs.List style={{ flexWrap: 'nowrap', overflowX: 'auto' }}>
            <Tabs.Tab value="active" leftSection={<IconCalendarStats size={15} />}>
              Active
            </Tabs.Tab>
            <Tabs.Tab value="archive" leftSection={<IconArchive size={15} />}>
              Archive
            </Tabs.Tab>
          </Tabs.List>
        </Tabs>

        <SimpleGrid cols={{ base: 1, sm: 2, md: canManage ? 4 : 3 }} spacing="md">
          <Paper p="md" withBorder>
            <Text size="xs" fw={600} tt="uppercase" c="dimmed">
              Total Requested
            </Text>
            <Text size="xl" fw={700} mt={4}>
              {formatEurFromCents(summary.totalRequestedCents)}
            </Text>
            <Text size="xs" c="dimmed" mt={2}>
              {summary.totalCount} {summary.totalCount === 1 ? 'budget' : 'budgets'}
            </Text>
          </Paper>

          <Paper p="md" withBorder>
            <Text size="xs" fw={600} tt="uppercase" c="dimmed">
              Approved
            </Text>
            <Text size="xl" fw={700} c="teal" mt={4}>
              {formatEurFromCents(summary.totalApprovedCents)}
            </Text>
            <Text size="xs" c="dimmed" mt={2}>
              Confirmed allocation
            </Text>
          </Paper>

          <Paper p="md" withBorder>
            <Text size="xs" fw={600} tt="uppercase" c="dimmed">
              Pending
            </Text>
            <Text size="xl" fw={700} c="yellow" mt={4}>
              {formatEurFromCents(summary.totalPendingCents)}
            </Text>
            <Text size="xs" c="dimmed" mt={2}>
              {summary.pendingCount} awaiting review
            </Text>
          </Paper>

          {canManage && (
            <Paper
              p="md"
              withBorder
              onClick={() => setOnlyNew((prev) => !prev)}
              style={{
                cursor: 'pointer',
                borderColor: onlyNew ? 'var(--mantine-color-cyan-6)' : undefined,
              }}
            >
              <Group justify="space-between" align="center" wrap="nowrap">
                <Text size="xs" fw={600} tt="uppercase" c="dimmed">
                  New / Unread
                </Text>
                {onlyNew && (
                  <Badge size="xs" color="cyan">
                    Filtered
                  </Badge>
                )}
              </Group>
              <Text size="xl" fw={700} c="cyan" mt={4}>
                {summary.unreadCount ?? 0}
              </Text>
              <Text size="xs" c="dimmed" mt={2}>
                Click to {onlyNew ? 'show all' : 'filter unread'}
              </Text>
            </Paper>
          )}
        </SimpleGrid>

        <Paper p="md" withBorder>
          <Stack gap="sm">
            <Group gap="sm" align="center" wrap="wrap">
              <TextInput
                size="xs"
                placeholder="Search budgets…"
                leftSection={<IconSearch size={14} />}
                value={searchInput}
                onChange={(e) => setSearchInput(e.currentTarget.value)}
                style={{ flex: '1 1 200px', minWidth: 180 }}
              />

              <Select
                size="xs"
                placeholder={
                  scope === 'active' ? 'All active years' : 'All archived years'
                }
                data={yearOptions}
                value={yearFilter}
                onChange={setYearFilter}
                clearable
                w={150}
              />

              {(canManage || departments.length > 1) && (
                <Select
                  size="xs"
                  placeholder="All departments"
                  data={departmentOptions}
                  value={departmentFilter}
                  onChange={setDepartmentFilter}
                  clearable
                  searchable
                  w={190}
                />
              )}

              <Select
                size="xs"
                data={statusOptions}
                value={statusFilter}
                onChange={(val) => setStatusFilter(val || 'all')}
                w={140}
              />

              <Select
                size="xs"
                data={priorityOptions}
                value={priorityFilter}
                onChange={(val) => setPriorityFilter(val || 'all')}
                w={145}
              />

              {canManage && (
                <Switch
                  size="xs"
                  label="New only"
                  checked={onlyNew}
                  onChange={(e) => setOnlyNew(e.currentTarget.checked)}
                />
              )}

              {hasActiveFilters && (
                <Button variant="subtle" color="gray" size="xs" onClick={resetFilters}>
                  Reset
                </Button>
              )}
            </Group>
          </Stack>
        </Paper>

        {loading ? (
          <Paper p="xl" withBorder>
            <Group justify="center" gap="sm">
              <Loader size="sm" color="cyan" />
              <Text size="sm" c="dimmed">
                Loading budgets…
              </Text>
            </Group>
          </Paper>
        ) : budgets.length === 0 ? (
          <Paper p="xl" withBorder>
            <Stack align="center" gap="xs">
              <Text size="sm" fw={600}>
                {scope === 'archive'
                  ? 'No archived budgets found'
                  : 'No active budgets found'}
              </Text>
              <Text size="xs" c="dimmed" ta="center">
                {hasActiveFilters
                  ? 'Try adjusting or clearing your filters.'
                  : scope === 'archive'
                  ? `Budgets from years before ${currentYear} will appear here.`
                  : canCreateBudget
                  ? 'Submit your first budget request using the "Request Budget" button above.'
                  : 'No budget requests are currently available for your department.'}
              </Text>
            </Stack>
          </Paper>
        ) : (
          <Paper withBorder p={0} style={{ overflow: 'hidden' }}>
            <Table.ScrollContainer minWidth={820}>
              <Table>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Budget</Table.Th>
                    <Table.Th>Department</Table.Th>
                    <Table.Th>Year</Table.Th>
                    <Table.Th>Priority</Table.Th>
                    <Table.Th ta="right">Amount</Table.Th>
                    <Table.Th>Status</Table.Th>
                    <Table.Th ta="right">Actions</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {budgets.map((budget) => {
                    const isHighlightedNew = Boolean(canManage && budget.isNew);
                    const statusMeta = BUDGET_STATUS_META[budget.status];
                    const priorityMeta = BUDGET_PRIORITY_META[budget.priority];
                    const isRowBusy = busyId === budget.id;

                    return (
                      <Table.Tr
                        key={budget.id}
                        style={
                          isHighlightedNew
                            ? {
                                backgroundColor: 'var(--mantine-color-dark-6)',
                                boxShadow: 'inset 3px 0 0 var(--mantine-color-cyan-6)',
                              }
                            : undefined
                        }
                      >
                        <Table.Td maw={300}>
                          <Group gap="xs" wrap="nowrap">
                            <Text
                              size="sm"
                              fw={600}
                              truncate
                              style={{ cursor: 'pointer' }}
                              onClick={() => setDetailBudget(budget)}
                            >
                              {budget.name}
                            </Text>
                            {isHighlightedNew && (
                              <Badge
                                size="xs"
                                color="cyan"
                                variant="filled"
                                style={{ flexShrink: 0 }}
                              >
                                New
                              </Badge>
                            )}
                          </Group>
                        </Table.Td>

                        <Table.Td>
                          <Group gap={6} wrap="nowrap">
                            <Text size="sm" fw={500}>
                              {budget.departmentName}
                            </Text>
                            {budget.departmentDeleted && (
                              <Badge size="xs" color="gray" style={{ flexShrink: 0 }}>
                                Deleted
                              </Badge>
                            )}
                          </Group>
                        </Table.Td>

                        <Table.Td>
                          <Badge size="xs" color="gray">
                            {budget.budgetYear}
                          </Badge>
                        </Table.Td>

                        <Table.Td>
                          <Badge size="xs" color={priorityMeta.color}>
                            {priorityMeta.label}
                          </Badge>
                        </Table.Td>

                        <Table.Td ta="right">
                          <Text size="sm" fw={600} style={{ whiteSpace: 'nowrap' }}>
                            {formatEurFromCents(budget.amountCents)}
                          </Text>
                        </Table.Td>

                        <Table.Td>
                          <Badge size="xs" color={statusMeta.color}>
                            {statusMeta.label}
                          </Badge>
                        </Table.Td>

                        <Table.Td ta="right">
                          <Group gap={4} justify="flex-end" wrap="nowrap">
                            <Tooltip label="View details" withArrow>
                              <ActionIcon
                                variant="subtle"
                                color="gray"
                                size="sm"
                                aria-label={`View details for ${budget.name}`}
                                onClick={() => setDetailBudget(budget)}
                              >
                                <IconEye size={15} />
                              </ActionIcon>
                            </Tooltip>

                            {canManage && isHighlightedNew && (
                              <Tooltip label="Mark as read" withArrow>
                                <ActionIcon
                                  variant="light"
                                  color="cyan"
                                  size="sm"
                                  loading={isRowBusy}
                                  aria-label={`Mark ${budget.name} as read`}
                                  onClick={() =>
                                    void handleQuickPatch(
                                      budget,
                                      { isNew: false },
                                      `Marked "${budget.name}" as read.`
                                    )
                                  }
                                >
                                  <IconMailOpened size={15} />
                                </ActionIcon>
                              </Tooltip>
                            )}

                            {canManage && budget.status === 'pending' && (
                              <>
                                <Tooltip label="Approve budget" withArrow>
                                  <ActionIcon
                                    variant="subtle"
                                    color="teal"
                                    size="sm"
                                    loading={isRowBusy}
                                    aria-label={`Approve ${budget.name}`}
                                    onClick={() =>
                                      void handleQuickPatch(
                                        budget,
                                        { status: 'approved' },
                                        `Budget "${budget.name}" approved.`
                                      )
                                    }
                                  >
                                    <IconCheck size={15} />
                                  </ActionIcon>
                                </Tooltip>
                                <Tooltip label="Reject budget" withArrow>
                                  <ActionIcon
                                    variant="subtle"
                                    color="red"
                                    size="sm"
                                    loading={isRowBusy}
                                    aria-label={`Reject ${budget.name}`}
                                    onClick={() =>
                                      void handleQuickPatch(
                                        budget,
                                        { status: 'rejected' },
                                        `Budget "${budget.name}" rejected.`
                                      )
                                    }
                                  >
                                    <IconX size={15} />
                                  </ActionIcon>
                                </Tooltip>
                              </>
                            )}

                            {canManage && (
                              <>
                                <Tooltip label="Edit / Review" withArrow>
                                  <ActionIcon
                                    variant="subtle"
                                    color="gray"
                                    size="sm"
                                    aria-label={`Edit ${budget.name}`}
                                    onClick={() => {
                                      setFormMode('edit');
                                      setEditingBudget(budget);
                                      setFormSessionKey((k) => k + 1);
                                      setFormOpened(true);
                                    }}
                                  >
                                    <IconEdit size={15} />
                                  </ActionIcon>
                                </Tooltip>
                                <Tooltip label="Delete budget" withArrow>
                                  <ActionIcon
                                    variant="subtle"
                                    color="red"
                                    size="sm"
                                    aria-label={`Delete ${budget.name}`}
                                    onClick={() => setDeleteTarget(budget)}
                                  >
                                    <IconTrash size={15} />
                                  </ActionIcon>
                                </Tooltip>
                              </>
                            )}
                          </Group>
                        </Table.Td>
                      </Table.Tr>
                    );
                  })}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          </Paper>
        )}
      </Stack>

      <BudgetFormModal
        key={`${formMode}-${editingBudget?.id ?? 'new'}-${formSessionKey}`}
        opened={formOpened}
        onClose={() => setFormOpened(false)}
        mode={formMode}
        budget={editingBudget}
        departments={departments}
        currentYear={currentYear}
        canManage={canManage}
        onSaved={() => void loadBudgets()}
      />

      <BudgetDetailModal
        opened={Boolean(detailBudget)}
        onClose={() => setDetailBudget(null)}
        budget={detailBudget}
        canManage={canManage}
        busy={detailBudget ? busyId === detailBudget.id : false}
        onToggleRead={(b, nextIsNew) =>
          void handleQuickPatch(
            b,
            { isNew: nextIsNew },
            nextIsNew ? `Marked "${b.name}" as new.` : `Marked "${b.name}" as read.`
          )
        }
        onEdit={(b) => {
          setFormMode('edit');
          setEditingBudget(b);
          setFormSessionKey((k) => k + 1);
          setFormOpened(true);
        }}
      />

      <Modal
        opened={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete Budget"
        size="sm"
      >
        <Stack gap="md">
          <Text size="sm">
            Are you sure you want to permanently delete{' '}
            <strong>{deleteTarget?.name}</strong> (
            {deleteTarget ? formatEurFromCents(deleteTarget.amountCents) : ''})?
          </Text>
          <Group justify="flex-end" gap="xs">
            <Button
              variant="default"
              size="xs"
              onClick={() => setDeleteTarget(null)}
              disabled={deleting}
            >
              Cancel
            </Button>
            <Button
              color="red"
              size="xs"
              loading={deleting}
              onClick={() => void handleDeleteConfirm()}
            >
              Delete
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
