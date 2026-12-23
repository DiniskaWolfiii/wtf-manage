'use client';

import React, { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Group,
  Modal,
  NumberInput,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core';
import { IconAlertCircle } from '@tabler/icons-react';
import {
  BUDGET_PRIORITIES,
  BUDGET_PRIORITY_META,
  type BudgetDepartmentOption,
  type BudgetItem,
  type BudgetPriority,
  type BudgetStatus,
} from '@/lib/budget-types';
import { notifySuccess } from '@/lib/notify';

interface BudgetFormModalProps {
  opened: boolean;
  onClose: () => void;
  mode: 'create' | 'edit';
  budget: BudgetItem | null;
  departments: BudgetDepartmentOption[];
  currentYear: number;
  canManage: boolean;
  onSaved: () => void;
}

export function BudgetFormModal({
  opened,
  onClose,
  mode,
  budget,
  departments,
  currentYear,
  canManage,
  onSaved,
}: BudgetFormModalProps) {
  const [name, setName] = useState(() => (mode === 'edit' && budget ? budget.name : ''));
  const [amount, setAmount] = useState<number | string>(() =>
    mode === 'edit' && budget ? budget.amountCents / 100 : ''
  );
  const [departmentId, setDepartmentId] = useState<string | null>(() =>
    mode === 'edit' && budget
      ? budget.departmentId
        ? String(budget.departmentId)
        : null
      : departments.length === 1
      ? String(departments[0].id)
      : null
  );
  const [priority, setPriority] = useState<BudgetPriority>(() =>
    mode === 'edit' && budget ? budget.priority : 'medium'
  );
  const [budgetYear, setBudgetYear] = useState<string>(() =>
    mode === 'edit' && budget ? String(budget.budgetYear) : String(currentYear)
  );
  const [description, setDescription] = useState(() =>
    mode === 'edit' && budget ? budget.description ?? '' : ''
  );
  const [status, setStatus] = useState<BudgetStatus>(() =>
    mode === 'edit' && budget ? budget.status : 'pending'
  );
  const [accountingNote, setAccountingNote] = useState(() =>
    mode === 'edit' && budget ? budget.accountingNote ?? '' : ''
  );
  const [keepMarkedAsNew, setKeepMarkedAsNew] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const departmentOptions = useMemo(
    () =>
      departments.map((d) => ({
        value: String(d.id),
        label: d.name,
      })),
    [departments]
  );

  const priorityOptions = useMemo(
    () =>
      BUDGET_PRIORITIES.map((p) => ({
        value: p,
        label: BUDGET_PRIORITY_META[p].label,
      })),
    []
  );

  const yearOptions = useMemo(() => {
    const years: number[] = [];
    const startYear = canManage ? Math.min(2020, currentYear - 5) : currentYear;
    const endYear = currentYear + 5;
    for (let y = startYear; y <= endYear; y++) {
      years.push(y);
    }
    if (mode === 'edit' && budget && !years.includes(budget.budgetYear)) {
      years.push(budget.budgetYear);
      years.sort((a, b) => a - b);
    }
    return years.map((y) => ({
      value: String(y),
      label: y < currentYear ? `${y} (Archive)` : String(y),
    }));
  }, [canManage, currentYear, mode, budget]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMessage('Please enter a budget name.');
      return;
    }

    const numericAmount =
      typeof amount === 'number'
        ? amount
        : Number(String(amount).replace(',', '.'));
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setErrorMessage('Please enter a positive EUR amount.');
      return;
    }

    const parsedYear = Number(budgetYear);
    if (!Number.isInteger(parsedYear)) {
      setErrorMessage('Please select a valid year.');
      return;
    }

    if (mode === 'create' && !departmentId) {
      setErrorMessage('Please select a department.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'create') {
        const res = await fetch('/api/budgets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: trimmedName,
            amount: numericAmount,
            departmentId: Number(departmentId),
            priority,
            budgetYear: parsedYear,
            description: description.trim() || null,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setErrorMessage(data.error || 'Failed to submit budget request.');
          return;
        }
        notifySuccess(`Budget "${trimmedName}" submitted.`);
      } else if (budget) {
        const payload: Record<string, unknown> = {
          name: trimmedName,
          amount: numericAmount,
          priority,
          budgetYear: parsedYear,
          description: description.trim() || null,
          status,
          accountingNote: accountingNote.trim() || null,
          isNew: keepMarkedAsNew,
        };
        if (departmentId) {
          payload.departmentId = Number(departmentId);
        }

        const res = await fetch(`/api/budgets/${budget.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setErrorMessage(data.error || 'Failed to update budget.');
          return;
        }
        notifySuccess(`Budget "${trimmedName}" updated.`);
      }

      onClose();
      onSaved();
    } catch {
      setErrorMessage('Network error while saving budget.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={mode === 'create' ? 'Request Budget' : 'Edit & Review Budget'}
      size="lg"
    >
      <form onSubmit={handleSubmit}>
        <Stack gap="sm">
          {errorMessage && (
            <Alert color="red" icon={<IconAlertCircle size={16} />}>
              {errorMessage}
            </Alert>
          )}

          <TextInput
            label="Budget Name"
            placeholder="e.g. Stage Lighting Rental"
            required
            maxLength={160}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />

          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            <NumberInput
              label="Amount (EUR)"
              placeholder="0,00 €"
              required
              min={0.01}
              max={100000000}
              decimalScale={2}
              fixedDecimalScale={false}
              thousandSeparator="."
              decimalSeparator=","
              suffix=" €"
              value={amount}
              onChange={setAmount}
            />

            <Select
              label="Year"
              required
              data={yearOptions}
              value={budgetYear}
              onChange={(val) => {
                if (val) setBudgetYear(val);
              }}
              searchable
            />
          </SimpleGrid>

          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            <Select
              label="Department"
              placeholder={
                mode === 'edit' && budget?.departmentDeleted
                  ? `${budget.departmentName} (Deleted — reassign optional)`
                  : 'Select department'
              }
              required={mode === 'create'}
              data={departmentOptions}
              value={departmentId}
              onChange={setDepartmentId}
              searchable
              clearable={mode === 'edit' && Boolean(budget?.departmentDeleted)}
              disabled={mode === 'create' && departments.length === 1}
            />

            <Select
              label="Priority"
              required
              data={priorityOptions}
              value={priority}
              onChange={(val) => {
                if (val) setPriority(val as BudgetPriority);
              }}
            />
          </SimpleGrid>

          <Textarea
            label="Description / Justification"
            placeholder="Optional context, vendor details, or why this budget is needed…"
            autosize
            minRows={2}
            maxRows={5}
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.currentTarget.value)}
          />

          {mode === 'edit' && canManage && (
            <>
              <div>
                <Text size="xs" fw={600} tt="uppercase" c="dimmed" mb={6}>
                  Approval Status
                </Text>
                <SegmentedControl
                  fullWidth
                  value={status}
                  onChange={(val) => setStatus(val as BudgetStatus)}
                  data={[
                    { label: 'Pending', value: 'pending' },
                    { label: 'Approved', value: 'approved' },
                    { label: 'Rejected', value: 'rejected' },
                  ]}
                />
              </div>

              <Textarea
                label="Accounting Note"
                placeholder="Optional note or reason visible to the requesting department…"
                autosize
                minRows={2}
                maxRows={4}
                maxLength={2000}
                value={accountingNote}
                onChange={(e) => setAccountingNote(e.currentTarget.value)}
              />

              <Switch
                size="xs"
                label="Keep highlighted as New for Accounting"
                checked={keepMarkedAsNew}
                onChange={(e) => setKeepMarkedAsNew(e.currentTarget.checked)}
              />
            </>
          )}

          <Group justify="flex-end" gap="xs" mt="sm">
            <Button variant="default" size="xs" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button size="xs" type="submit" loading={submitting}>
              {mode === 'create' ? 'Submit Request' : 'Save Changes'}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
