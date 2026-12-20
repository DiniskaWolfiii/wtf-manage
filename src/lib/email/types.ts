export type EmailEventKey =
  | 'budget.created'
  | 'budget.approved'
  | 'budget.rejected'
  | 'budget.pending';

export type EmailEventCategory = 'Budgets';

export interface EmailPlaceholderDefinition {
  key: string;
  description: string;
}

export interface EmailDetailRow {
  label: string;
  value: string;
  bold?: boolean;
  color?: string;
}

export interface EmailTemplateDefaults {
  enabled: boolean;
  subject: string;
  headline: string;
  body: string;
}

export interface EmailEventDefinition {
  key: EmailEventKey;
  category: EmailEventCategory;
  label: string;
  description: string;
  recipientSummary: string;
  accentColor: string;
  placeholders: readonly EmailPlaceholderDefinition[];
  defaults: EmailTemplateDefaults;
  sampleVariables: Record<string, string>;
  sampleDetails: readonly EmailDetailRow[];
}

export interface EmailGlobalSettings {
  enabled: boolean;
  senderName: string;
  replyTo: string;
}

export interface EmailTemplateRecord {
  eventKey: EmailEventKey;
  enabled: boolean;
  subject: string;
  headline: string;
  body: string;
  updatedByUsername: string | null;
  updatedAt: string | null;
  isCustomized: boolean;
}

export interface EmailSesConfigStatus {
  envEnabled: boolean;
  configured: boolean;
  region: string | null;
  smtpHost: string | null;
  smtpPort: number | null;
  fromEmail: string | null;
  fromName: string | null;
  redirectActive: boolean;
}

export type EmailLogStatus = 'sent' | 'failed' | 'skipped';

export interface EmailLogEntry {
  id: number;
  eventKey: string;
  recipientEmail: string;
  recipientUserId: string | null;
  recipientUsername: string | null;
  subject: string;
  status: EmailLogStatus;
  skipReason: string | null;
  sesMessageId: string | null;
  errorMessage: string | null;
  targetType: string | null;
  targetId: string | null;
  isTest: boolean;
  createdAt: string;
}

export const DEFAULT_EMAIL_GLOBAL_SETTINGS: EmailGlobalSettings = {
  enabled: true,
  senderName: '',
  replyTo: '',
};
