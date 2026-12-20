import type {
  EmailEventCategory,
  EmailEventDefinition,
  EmailEventKey,
  EmailPlaceholderDefinition,
} from '@/lib/email/types';

const COMMON_BUDGET_PLACEHOLDERS: readonly EmailPlaceholderDefinition[] = [
  { key: 'conventionName', description: 'Configured convention name (e.g. WinterFur 2026)' },
  { key: 'recipientName', description: 'Display name or username of the recipient' },
  { key: 'budgetName', description: 'Title of the budget request' },
  { key: 'amount', description: 'Formatted EUR amount (e.g. 1.850,00 €)' },
  { key: 'department', description: 'Assigned department name' },
  { key: 'budgetYear', description: 'Target budget year' },
  { key: 'priority', description: 'Priority label (Low, Medium, High, Critical)' },
  { key: 'status', description: 'Current budget status (Pending, Approved, Rejected)' },
  { key: 'createdBy', description: 'Username of the requester' },
];

const STATUS_CHANGE_PLACEHOLDERS: readonly EmailPlaceholderDefinition[] = [
  ...COMMON_BUDGET_PLACEHOLDERS,
  { key: 'previousStatus', description: 'Previous budget status before the change' },
  { key: 'decidedBy', description: 'Username of the accounting member who made the decision' },
  { key: 'accountingNote', description: 'Optional accounting note (empty if none)' },
];

export const EMAIL_EVENT_CATEGORIES: readonly EmailEventCategory[] = ['Budgets'] as const;

export const EMAIL_EVENT_DEFINITIONS: readonly EmailEventDefinition[] = [
  {
    key: 'budget.created',
    category: 'Budgets',
    label: 'Budget Created',
    description: 'Sent when a new budget request is submitted.',
    recipientSummary: 'All members of Keycloak groups with budget.manage',
    accentColor: '#15aabf',
    placeholders: COMMON_BUDGET_PLACEHOLDERS,
    defaults: {
      enabled: true,
      subject: '[{{conventionName}}] New Budget Request: {{budgetName}}',
      headline: 'New budget request submitted',
      body: 'Hello {{recipientName}},\n\na new budget request has been submitted for **{{department}}** and is awaiting review by Accounting.',
    },
    sampleVariables: {
      conventionName: 'WinterFur 2026',
      recipientName: 'Alex',
      budgetName: 'Stage Lighting Upgrade',
      amount: '1.850,00 €',
      department: 'Event Tech',
      budgetYear: '2026',
      priority: 'High',
      status: 'Pending',
      createdBy: 'wolfiii',
    },
    sampleDetails: [
      { label: 'Budget', value: 'Stage Lighting Upgrade' },
      { label: 'Amount', value: '1.850,00 €', bold: true },
      { label: 'Department', value: 'Event Tech' },
      { label: 'Budget Year', value: '2026' },
      { label: 'Priority', value: 'High', bold: true },
      { label: 'Status', value: 'Pending', bold: true, color: '#e67700' },
      { label: 'Requested by', value: 'wolfiii' },
      {
        label: 'Description',
        value: 'Additional LED wash bars and DMX splitter for the main stage evening program.',
      },
    ],
  },
  {
    key: 'budget.approved',
    category: 'Budgets',
    label: 'Budget Approved',
    description: 'Sent to the requester when a budget status changes to Approved.',
    recipientSummary: 'Budget requester (createdByUserId)',
    accentColor: '#12b886',
    placeholders: STATUS_CHANGE_PLACEHOLDERS,
    defaults: {
      enabled: true,
      subject: '[{{conventionName}}] Budget Approved: {{budgetName}}',
      headline: 'Your budget request was approved',
      body: 'Hello {{recipientName}},\n\nyour budget request for **{{department}}** has been reviewed and **approved** by Accounting.',
    },
    sampleVariables: {
      conventionName: 'WinterFur 2026',
      recipientName: 'wolfiii',
      budgetName: 'Stage Lighting Upgrade',
      amount: '1.850,00 €',
      department: 'Event Tech',
      budgetYear: '2026',
      priority: 'High',
      status: 'Approved',
      previousStatus: 'Pending',
      createdBy: 'wolfiii',
      decidedBy: 'finance_fox',
      accountingNote: 'Approved in full. Please upload receipts to Nextcloud after purchase.',
    },
    sampleDetails: [
      { label: 'Budget', value: 'Stage Lighting Upgrade' },
      { label: 'Amount', value: '1.850,00 €', bold: true },
      { label: 'Department', value: 'Event Tech' },
      { label: 'Budget Year', value: '2026' },
      { label: 'Priority', value: 'High', bold: true },
      { label: 'Status', value: 'Approved', bold: true, color: '#099268' },
      { label: 'Requested by', value: 'wolfiii' },
      { label: 'Decided by', value: 'finance_fox' },
      {
        label: 'Accounting Note',
        value: 'Approved in full. Please upload receipts to Nextcloud after purchase.',
      },
    ],
  },
  {
    key: 'budget.rejected',
    category: 'Budgets',
    label: 'Budget Rejected',
    description: 'Sent to the requester when a budget status changes to Rejected.',
    recipientSummary: 'Budget requester (createdByUserId)',
    accentColor: '#fa5252',
    placeholders: STATUS_CHANGE_PLACEHOLDERS,
    defaults: {
      enabled: true,
      subject: '[{{conventionName}}] Budget Rejected: {{budgetName}}',
      headline: 'Your budget request was rejected',
      body: 'Hello {{recipientName}},\n\nyour budget request for **{{department}}** could unfortunately not be approved at this time.',
    },
    sampleVariables: {
      conventionName: 'WinterFur 2026',
      recipientName: 'wolfiii',
      budgetName: 'Stage Lighting Upgrade',
      amount: '1.850,00 €',
      department: 'Event Tech',
      budgetYear: '2026',
      priority: 'High',
      status: 'Rejected',
      previousStatus: 'Pending',
      createdBy: 'wolfiii',
      decidedBy: 'finance_fox',
      accountingNote: 'Exceeds remaining reserve. Please split essential equipment and resubmit.',
    },
    sampleDetails: [
      { label: 'Budget', value: 'Stage Lighting Upgrade' },
      { label: 'Amount', value: '1.850,00 €', bold: true },
      { label: 'Department', value: 'Event Tech' },
      { label: 'Budget Year', value: '2026' },
      { label: 'Priority', value: 'High', bold: true },
      { label: 'Status', value: 'Rejected', bold: true, color: '#e03131' },
      { label: 'Requested by', value: 'wolfiii' },
      { label: 'Decided by', value: 'finance_fox' },
      {
        label: 'Accounting Note',
        value: 'Exceeds remaining reserve. Please split essential equipment and resubmit.',
      },
    ],
  },
  {
    key: 'budget.pending',
    category: 'Budgets',
    label: 'Budget Reset to Pending',
    description: 'Sent to the requester when a decided budget is reset back to Pending.',
    recipientSummary: 'Budget requester (createdByUserId)',
    accentColor: '#f59f00',
    placeholders: STATUS_CHANGE_PLACEHOLDERS,
    defaults: {
      enabled: true,
      subject: '[{{conventionName}}] Budget Reset to Pending: {{budgetName}}',
      headline: 'Your budget status was set back to Pending',
      body: 'Hello {{recipientName}},\n\nthe status of your budget request for **{{department}}** was changed back to **Pending** for re-evaluation by Accounting.',
    },
    sampleVariables: {
      conventionName: 'WinterFur 2026',
      recipientName: 'wolfiii',
      budgetName: 'Stage Lighting Upgrade',
      amount: '1.850,00 €',
      department: 'Event Tech',
      budgetYear: '2026',
      priority: 'High',
      status: 'Pending',
      previousStatus: 'Approved',
      createdBy: 'wolfiii',
      decidedBy: 'finance_fox',
      accountingNote: 'Reopened to verify updated vendor quote before final sign-off.',
    },
    sampleDetails: [
      { label: 'Budget', value: 'Stage Lighting Upgrade' },
      { label: 'Amount', value: '1.850,00 €', bold: true },
      { label: 'Department', value: 'Event Tech' },
      { label: 'Budget Year', value: '2026' },
      { label: 'Priority', value: 'High', bold: true },
      { label: 'Status', value: 'Pending', bold: true, color: '#e67700' },
      { label: 'Requested by', value: 'wolfiii' },
      { label: 'Updated by', value: 'finance_fox' },
      {
        label: 'Accounting Note',
        value: 'Reopened to verify updated vendor quote before final sign-off.',
      },
    ],
  },
];

const EVENT_MAP = new Map<EmailEventKey, EmailEventDefinition>(
  EMAIL_EVENT_DEFINITIONS.map((def) => [def.key, def])
);

export const ALL_EMAIL_EVENT_KEYS: readonly EmailEventKey[] = EMAIL_EVENT_DEFINITIONS.map(
  (def) => def.key
);

export function isValidEmailEventKey(value: string): value is EmailEventKey {
  return EVENT_MAP.has(value as EmailEventKey);
}

export function getEmailEventDefinition(key: EmailEventKey): EmailEventDefinition {
  const def = EVENT_MAP.get(key);
  if (!def) {
    throw new Error(`Unknown email event key: ${key}`);
  }
  return def;
}
