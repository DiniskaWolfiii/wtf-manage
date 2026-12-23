import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { ensureDatabaseExists, getPool } from '@/lib/db';
import {
  ALL_EMAIL_EVENT_KEYS,
  EMAIL_EVENT_DEFINITIONS,
  getEmailEventDefinition,
  isValidEmailEventKey,
} from '@/lib/email/events';
import {
  DEFAULT_EMAIL_GLOBAL_SETTINGS,
  type EmailEventKey,
  type EmailGlobalSettings,
  type EmailLogEntry,
  type EmailLogStatus,
  type EmailTemplateRecord,
} from '@/lib/email/types';
import { ensureSettingsTable } from '@/lib/settings';

const EMAIL_SETTINGS_KEY = 'emailSettings';
const SETTINGS_CACHE_TTL_MS = 30 * 1000;
const RETENTION_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const EMAIL_LOG_RETENTION_DAYS = 90;

interface SettingRow extends RowDataPacket {
  setting_value: unknown;
}

interface EmailTemplateRow extends RowDataPacket {
  event_key: string;
  enabled: number;
  subject: string;
  headline: string;
  body: string;
  updated_by_user_id: string | null;
  updated_by_username: string | null;
  updated_at: Date | string | null;
}

interface EmailLogRow extends RowDataPacket {
  id: number;
  event_key: string;
  recipient_email: string;
  recipient_user_id: string | null;
  recipient_username: string | null;
  subject: string;
  status: EmailLogStatus;
  skip_reason: string | null;
  ses_message_id: string | null;
  error_message: string | null;
  target_type: string | null;
  target_id: string | null;
  is_test: number;
  created_at: Date | string;
}

interface CountRow extends RowDataPacket {
  total: number | string;
}

const globalForEmailStore = globalThis as unknown as {
  emailTablesReady?: Promise<void>;
  emailSettingsCache?: {
    value: EmailGlobalSettings;
    expiresAt: number;
  };
  lastEmailLogPruneAt?: number;
};

function parseSettingJson(raw: unknown): unknown {
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  return raw;
}

function toIsoStringOrNull(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  const d = val instanceof Date ? val : new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Ensures `email_templates`, `email_logs`, and `portal_settings` exist.
 */
export async function ensureEmailTables(): Promise<void> {
  if (!globalForEmailStore.emailTablesReady) {
    globalForEmailStore.emailTablesReady = (async () => {
      try {
        await ensureDatabaseExists();
      } catch (err) {
        console.warn('[DB] ensureDatabaseExists skipped or failed:', (err as Error).message);
      }

      await ensureSettingsTable();
      const pool = getPool();

      await pool.query(`
        CREATE TABLE IF NOT EXISTS email_templates (
          event_key VARCHAR(64) PRIMARY KEY,
          enabled TINYINT(1) NOT NULL DEFAULT 1,
          subject VARCHAR(255) NOT NULL,
          headline VARCHAR(255) NOT NULL,
          body TEXT NOT NULL,
          updated_by_user_id VARCHAR(64) NULL,
          updated_by_username VARCHAR(120) NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS email_logs (
          id BIGINT AUTO_INCREMENT PRIMARY KEY,
          event_key VARCHAR(64) NOT NULL,
          recipient_email VARCHAR(190) NOT NULL DEFAULT '',
          recipient_user_id VARCHAR(64) NULL,
          recipient_username VARCHAR(120) NULL,
          subject VARCHAR(255) NOT NULL DEFAULT '',
          status ENUM('sent', 'failed', 'skipped') NOT NULL,
          skip_reason VARCHAR(64) NULL,
          ses_message_id VARCHAR(190) NULL,
          error_message VARCHAR(500) NULL,
          target_type VARCHAR(32) NULL,
          target_id VARCHAR(64) NULL,
          is_test TINYINT(1) NOT NULL DEFAULT 0,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          INDEX idx_email_logs_created (created_at),
          INDEX idx_email_logs_event_status (event_key, status, created_at),
          INDEX idx_email_logs_recipient (recipient_email)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
    })().catch((err) => {
      globalForEmailStore.emailTablesReady = undefined;
      throw err;
    });
  }
  return globalForEmailStore.emailTablesReady;
}

export function invalidateEmailSettingsCache(): void {
  globalForEmailStore.emailSettingsCache = undefined;
}

export async function getEmailGlobalSettings(): Promise<EmailGlobalSettings> {
  const now = Date.now();
  const cached = globalForEmailStore.emailSettingsCache;
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  try {
    await ensureEmailTables();
    const pool = getPool();

    await pool.execute(
      'INSERT IGNORE INTO portal_settings (setting_key, setting_value) VALUES (?, ?)',
      [EMAIL_SETTINGS_KEY, JSON.stringify(DEFAULT_EMAIL_GLOBAL_SETTINGS)]
    );

    const [rows] = await pool.query<SettingRow[]>(
      'SELECT setting_value FROM portal_settings WHERE setting_key = ? LIMIT 1',
      [EMAIL_SETTINGS_KEY]
    );

    const parsed = rows.length > 0 ? parseSettingJson(rows[0].setting_value) : null;
    let value: EmailGlobalSettings = { ...DEFAULT_EMAIL_GLOBAL_SETTINGS };

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      value = {
        enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_EMAIL_GLOBAL_SETTINGS.enabled,
        senderName:
          typeof obj.senderName === 'string'
            ? obj.senderName.trim().slice(0, 120)
            : DEFAULT_EMAIL_GLOBAL_SETTINGS.senderName,
        replyTo:
          typeof obj.replyTo === 'string'
            ? obj.replyTo.trim().slice(0, 190)
            : DEFAULT_EMAIL_GLOBAL_SETTINGS.replyTo,
      };
    }

    globalForEmailStore.emailSettingsCache = {
      value,
      expiresAt: now + SETTINGS_CACHE_TTL_MS,
    };
    return value;
  } catch (err) {
    console.error('[Email] Failed to load global email settings:', (err as Error).message);
    return { ...DEFAULT_EMAIL_GLOBAL_SETTINGS };
  }
}

export async function updateEmailGlobalSettings(
  next: EmailGlobalSettings
): Promise<EmailGlobalSettings> {
  await ensureEmailTables();
  const pool = getPool();

  const sanitized: EmailGlobalSettings = {
    enabled: Boolean(next.enabled),
    senderName: next.senderName.trim().slice(0, 120),
    replyTo: next.replyTo.trim().slice(0, 190),
  };

  await pool.execute(
    `INSERT INTO portal_settings (setting_key, setting_value)
     VALUES (?, ?)
     ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
    [EMAIL_SETTINGS_KEY, JSON.stringify(sanitized)]
  );

  invalidateEmailSettingsCache();
  return getEmailGlobalSettings();
}

function buildTemplateRecord(
  eventKey: EmailEventKey,
  row?: EmailTemplateRow
): EmailTemplateRecord {
  const def = getEmailEventDefinition(eventKey);
  if (!row) {
    return {
      eventKey,
      enabled: def.defaults.enabled,
      subject: def.defaults.subject,
      headline: def.defaults.headline,
      body: def.defaults.body,
      updatedByUsername: null,
      updatedAt: null,
      isCustomized: false,
    };
  }

  return {
    eventKey,
    enabled: Boolean(row.enabled),
    subject: row.subject,
    headline: row.headline,
    body: row.body,
    updatedByUsername: row.updated_by_username ?? null,
    updatedAt: toIsoStringOrNull(row.updated_at),
    isCustomized: true,
  };
}

export async function listEmailTemplates(): Promise<EmailTemplateRecord[]> {
  await ensureEmailTables();
  const pool = getPool();
  const [rows] = await pool.query<EmailTemplateRow[]>(
    `SELECT event_key, enabled, subject, headline, body,
            updated_by_user_id, updated_by_username, updated_at
     FROM email_templates`
  );

  const byKey = new Map<EmailEventKey, EmailTemplateRow>();
  for (const row of rows) {
    if (isValidEmailEventKey(row.event_key)) {
      byKey.set(row.event_key, row);
    }
  }

  return EMAIL_EVENT_DEFINITIONS.map((def) =>
    buildTemplateRecord(def.key, byKey.get(def.key))
  );
}

export async function getEmailTemplate(eventKey: EmailEventKey): Promise<EmailTemplateRecord> {
  await ensureEmailTables();
  const pool = getPool();
  const [rows] = await pool.execute<EmailTemplateRow[]>(
    `SELECT event_key, enabled, subject, headline, body,
            updated_by_user_id, updated_by_username, updated_at
     FROM email_templates
     WHERE event_key = ?
     LIMIT 1`,
    [eventKey]
  );

  return buildTemplateRecord(eventKey, rows[0]);
}

export async function upsertEmailTemplate(input: {
  eventKey: EmailEventKey;
  enabled: boolean;
  subject: string;
  headline: string;
  body: string;
  actorUserId: string;
  actorUsername: string;
}): Promise<EmailTemplateRecord> {
  await ensureEmailTables();
  const pool = getPool();

  await pool.execute<ResultSetHeader>(
    `INSERT INTO email_templates (
      event_key, enabled, subject, headline, body,
      updated_by_user_id, updated_by_username
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      enabled = VALUES(enabled),
      subject = VALUES(subject),
      headline = VALUES(headline),
      body = VALUES(body),
      updated_by_user_id = VALUES(updated_by_user_id),
      updated_by_username = VALUES(updated_by_username)`,
    [
      input.eventKey,
      input.enabled ? 1 : 0,
      input.subject.slice(0, 255),
      input.headline.slice(0, 255),
      input.body.slice(0, 4000),
      input.actorUserId.slice(0, 64),
      input.actorUsername.slice(0, 120),
    ]
  );

  return getEmailTemplate(input.eventKey);
}

export async function resetEmailTemplate(eventKey: EmailEventKey): Promise<EmailTemplateRecord> {
  await ensureEmailTables();
  const pool = getPool();

  await pool.execute<ResultSetHeader>(
    'DELETE FROM email_templates WHERE event_key = ?',
    [eventKey]
  );

  return buildTemplateRecord(eventKey);
}

export interface RecordEmailLogInput {
  eventKey: string;
  recipientEmail?: string | null;
  recipientUserId?: string | null;
  recipientUsername?: string | null;
  subject?: string | null;
  status: EmailLogStatus;
  skipReason?: string | null;
  sesMessageId?: string | null;
  errorMessage?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  isTest?: boolean;
}

/**
 * Records an outgoing email attempt in `email_logs`. Fail-safe: never throws.
 * Also runs throttled 90-day retention cleanup once per day.
 */
export async function recordEmailLog(input: RecordEmailLogInput): Promise<void> {
  try {
    await ensureEmailTables();
    const pool = getPool();

    await pool.execute<ResultSetHeader>(
      `INSERT INTO email_logs (
        event_key, recipient_email, recipient_user_id, recipient_username,
        subject, status, skip_reason, ses_message_id, error_message,
        target_type, target_id, is_test
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.eventKey.slice(0, 64),
        (input.recipientEmail ?? '').slice(0, 190),
        input.recipientUserId ? input.recipientUserId.slice(0, 64) : null,
        input.recipientUsername ? input.recipientUsername.slice(0, 120) : null,
        (input.subject ?? '').slice(0, 255),
        input.status,
        input.skipReason ? input.skipReason.slice(0, 64) : null,
        input.sesMessageId ? input.sesMessageId.slice(0, 190) : null,
        input.errorMessage ? input.errorMessage.slice(0, 500) : null,
        input.targetType ? input.targetType.slice(0, 32) : null,
        input.targetId ? input.targetId.slice(0, 64) : null,
        input.isTest ? 1 : 0,
      ]
    );

    const now = Date.now();
    if (
      !globalForEmailStore.lastEmailLogPruneAt ||
      now - globalForEmailStore.lastEmailLogPruneAt >= RETENTION_PRUNE_INTERVAL_MS
    ) {
      globalForEmailStore.lastEmailLogPruneAt = now;
      pool
        .execute(
          'DELETE FROM email_logs WHERE created_at < (NOW() - INTERVAL ? DAY)',
          [EMAIL_LOG_RETENTION_DAYS]
        )
        .catch((err) => {
          console.warn('[Email] Retention prune failed:', (err as Error).message);
        });
    }
  } catch (err) {
    console.error('[Email] Failed to write email_logs entry:', (err as Error).message);
  }
}

export interface QueryEmailLogsParams {
  eventKey?: string | null;
  status?: EmailLogStatus | null;
  q?: string | null;
  page?: number;
  pageSize?: number;
}

export async function queryEmailLogs(params: QueryEmailLogsParams): Promise<{
  logs: EmailLogEntry[];
  total: number;
  page: number;
  pageSize: number;
}> {
  await ensureEmailTables();
  const pool = getPool();

  const page = Math.max(1, Math.floor(params.page ?? 1));
  const pageSize = Math.min(100, Math.max(1, Math.floor(params.pageSize ?? 25)));
  const offset = (page - 1) * pageSize;

  const whereClauses: string[] = [];
  const values: Array<string | number> = [];

  if (params.eventKey && params.eventKey !== 'all' && ALL_EMAIL_EVENT_KEYS.includes(params.eventKey as EmailEventKey)) {
    whereClauses.push('event_key = ?');
    values.push(params.eventKey);
  }

  if (params.status) {
    whereClauses.push('status = ?');
    values.push(params.status);
  }

  if (params.q && params.q.trim()) {
    const escaped = params.q.trim().slice(0, 120).replace(/[\\%_]/g, '\\$&');
    const pattern = `%${escaped}%`;
    whereClauses.push(
      '(recipient_email LIKE ? OR recipient_username LIKE ? OR subject LIKE ? OR error_message LIKE ? OR skip_reason LIKE ?)'
    );
    values.push(pattern, pattern, pattern, pattern, pattern);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const [countRows] = await pool.execute<CountRow[]>(
    `SELECT COUNT(*) AS total FROM email_logs ${whereSql}`,
    values
  );
  const total = Number(countRows[0]?.total ?? 0);

  const [rows] = await pool.execute<EmailLogRow[]>(
    `SELECT id, event_key, recipient_email, recipient_user_id, recipient_username,
            subject, status, skip_reason, ses_message_id, error_message,
            target_type, target_id, is_test, created_at
     FROM email_logs
     ${whereSql}
     ORDER BY created_at DESC, id DESC
     LIMIT ? OFFSET ?`,
    [...values, pageSize, offset]
  );

  return {
    logs: rows.map((row) => ({
      id: Number(row.id),
      eventKey: row.event_key,
      recipientEmail: row.recipient_email,
      recipientUserId: row.recipient_user_id ?? null,
      recipientUsername: row.recipient_username ?? null,
      subject: row.subject,
      status: row.status,
      skipReason: row.skip_reason ?? null,
      sesMessageId: row.ses_message_id ?? null,
      errorMessage: row.error_message ?? null,
      targetType: row.target_type ?? null,
      targetId: row.target_id ?? null,
      isTest: Boolean(row.is_test),
      createdAt: toIsoStringOrNull(row.created_at) ?? new Date().toISOString(),
    })),
    total,
    page,
    pageSize,
  };
}
