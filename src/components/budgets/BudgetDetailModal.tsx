'use client';

import React from 'react';
import {
  Badge,
  Button,
  Divider,
  Group,
  Modal,
  Paper,
  SimpleGrid,
  Stack,
  Text,
} from '@mantine/core';
import {
  IconEdit,
  IconMailOpened,
  IconSparkles,
} from '@tabler/icons-react';
import {
  BUDGET_PRIORITY_META,
  BUDGET_STATUS_META,
  formatEurFromCents,
  type BudgetItem,
} from '@/lib/budget-types';

interface BudgetDetailModalProps {
  opened: boolean;
  onClose: () => void;
  budget: BudgetItem | null;
  canManage: boolean;
  busy?: boolean;
  onToggleRead?: (budget: BudgetItem, nextIsNew: boolean) => void;
  onEdit?: (budget: BudgetItem) => void;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-GB', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function BudgetDetailModal({
  opened,
  onClose,
  budget,
  canManage,
  busy = false,
  onToggleRead,
  onEdit,
}: BudgetDetailModalProps) {
  if (!budget) {
    return null;
  }

  const statusMeta = BUDGET_STATUS_META[budget.status];
  const priorityMeta = BUDGET_PRIORITY_META[budget.priority];

  return (
    <Modal opened={opened} onClose={onClose} title="Budget Details" size="lg">
      <Stack gap="md">
        <Group justify="space-between" align="flex-start" wrap="wrap" gap="xs">
          <Group gap="xs" wrap="wrap">
            <Text size="md" fw={700}>
              {budget.name}
            </Text>
            {canManage && budget.isNew && (
              <Badge size="xs" color="cyan" variant="filled">
                New
              </Badge>
            )}
          </Group>
          <Badge size="sm" color={statusMeta.color}>
            {statusMeta.label}
          </Badge>
        </Group>

        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
          <Paper p="sm" withBorder bg="var(--mantine-color-dark-6)">
            <Text size="xs" fw={600} tt="uppercase" c="dimmed">
              Amount
            </Text>
            <Text size="md" fw={700} mt={2}>
              {formatEurFromCents(budget.amountCents)}
            </Text>
          </Paper>

          <Paper p="sm" withBorder bg="var(--mantine-color-dark-6)">
            <Text size="xs" fw={600} tt="uppercase" c="dimmed">
              Department &amp; Year
            </Text>
            <Group gap="xs" mt={2} wrap="wrap">
              <Text size="sm" fw={600}>
                {budget.departmentName}
              </Text>
              {budget.departmentDeleted && (
                <Badge size="xs" color="gray">
                  Deleted
                </Badge>
              )}
              <Badge size="xs" color="gray">
                {budget.budgetYear}
              </Badge>
            </Group>
          </Paper>

          <Paper p="sm" withBorder bg="var(--mantine-color-dark-6)">
            <Text size="xs" fw={600} tt="uppercase" c="dimmed">
              Priority
            </Text>
            <Badge size="sm" color={priorityMeta.color} mt={4}>
              {priorityMeta.label}
            </Badge>
          </Paper>

          <Paper p="sm" withBorder bg="var(--mantine-color-dark-6)">
            <Text size="xs" fw={600} tt="uppercase" c="dimmed">
              Requested By
            </Text>
            <Text size="sm" fw={600} mt={2}>
              {budget.createdByUsername}
            </Text>
            <Text size="xs" c="dimmed">
              {formatDateTime(budget.createdAt)}
            </Text>
          </Paper>
        </SimpleGrid>

        <div>
          <Text size="xs" fw={600} tt="uppercase" c="dimmed" mb={4}>
            Description / Justification
          </Text>
          <Paper p="sm" withBorder bg="var(--mantine-color-dark-6)">
            <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
              {budget.description || 'No description provided.'}
            </Text>
          </Paper>
        </div>

        {(budget.accountingNote || budget.decidedByUsername) && (
          <>
            <Divider />
            <div>
              <Text size="xs" fw={600} tt="uppercase" c="dimmed" mb={4}>
                Accounting Decision &amp; Note
              </Text>
              <Paper p="sm" withBorder bg="var(--mantine-color-dark-6)">
                <Stack gap="xs">
                  {budget.decidedByUsername && (
                    <Text size="xs" c="dimmed">
                      {statusMeta.label} by <strong>{budget.decidedByUsername}</strong> on{' '}
                      {formatDateTime(budget.decidedAt)}
                    </Text>
                  )}
                  <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
                    {budget.accountingNote || 'No accounting note added.'}
                  </Text>
                </Stack>
              </Paper>
            </div>
          </>
        )}

        {canManage && !budget.isNew && budget.readByUsername && (
          <Group gap={6}>
            <IconMailOpened size={14} color="var(--mantine-color-dimmed)" />
            <Text size="xs" c="dimmed">
              Marked as read by {budget.readByUsername} on {formatDateTime(budget.readAt)}
            </Text>
          </Group>
        )}

        <Group justify="flex-end" gap="xs" mt="xs">
          {canManage && onToggleRead && (
            <Button
              size="xs"
              variant="default"
              leftSection={
                budget.isNew ? <IconMailOpened size={14} /> : <IconSparkles size={14} />
              }
              loading={busy}
              onClick={() => onToggleRead(budget, !budget.isNew)}
            >
              {budget.isNew ? 'Mark as Read' : 'Mark as New'}
            </Button>
          )}
          {canManage && onEdit && (
            <Button
              size="xs"
              leftSection={<IconEdit size={14} />}
              onClick={() => {
                onClose();
                onEdit(budget);
              }}
            >
              Edit / Review
            </Button>
          )}
          <Button variant="default" size="xs" onClick={onClose}>
            Close
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
