import crypto from 'node:crypto';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { ensureDatabaseExists, getPool } from '@/lib/db';
import {
  fetchUserKeycloakGroups,
  logoutKeycloakSession,
  logoutKeycloakUser,
} from '@/lib/keycloak';
import { normalizeGroupIdentifier } from '@/lib/permission-types';
import { getSafeAvatarUrl } from '@/lib/validation';

const DEFAULT_IDLE_DAYS = 14;
const DEFAULT_MAX_AGE_DAYS = 30;
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;
const PRUNE_INTERVAL_MS = 15 * 60 * 1000;
const TOKEN_CIPHER_VERSION = 'v2';

export interface ServerSessionRecord {
  idHash: string;
  publicId: string;
  userId: string;
  username: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  keycloakSid: string | null;
  groups: string[];
  accessToken: string | null;
  refreshToken: string | null;
  idToken: string | null;
  accessExpiresAt: number;
  deviceLabel: string;
  countryCode: string | null;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  maxExpiresAt: number;
}

export interface ActiveSessionSummary {
  publicId: string;
  deviceLabel: string;
  countryCode: string | null;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

interface PortalSessionRow extends RowDataPacket {
  id_hash: string;
  public_id: string;
  user_id: string;
  username: string;
  name: string;
  email: string;
  avatar_url: string | null;
  keycloak_sid: string | null;
  groups_json: unknown;
  access_token_enc: string | null;
  refresh_token_enc: string | null;
  id_token_enc: string | null;
  access_expires_at: Date | string;
  device_label: string;
  country_code: string | null;
  created_at: Date | string;
  last_seen_at: Date | string;
  expires_at: Date | string;
  max_expires_at: Date | string;
}

const globalForSessions = globalThis as unknown as {
  sessionsTableReady?: Promise<void>;
  lastSessionPruneAt?: number;
  derivedTokenKeyCache?: { secretHash: string; key: Buffer };
};

function parsePositiveDays(raw: string | undefined, fallback: number, min = 1, max = 90): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.min(max, parsed);
}

export function getSessionIdleMs(): number {
  const days = parsePositiveDays(process.env.SESSION_IDLE_DAYS, DEFAULT_IDLE_DAYS);
  return days * 24 * 60 * 60 * 1000;
}

export function getSessionMaxAgeMs(): number {
  const idleDays = parsePositiveDays(process.env.SESSION_IDLE_DAYS, DEFAULT_IDLE_DAYS);
  const maxDays = Math.max(
    idleDays,
    parsePositiveDays(process.env.SESSION_MAX_AGE_DAYS, DEFAULT_MAX_AGE_DAYS)
  );
  return maxDays * 24 * 60 * 60 * 1000;
}

export function getSessionMaxAgeSeconds(): number {
  return Math.floor(getSessionMaxAgeMs() / 1000);
}

function getTokenEncryptionKey(): Buffer {
  const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error('[Sessions] AUTH_SECRET (or NEXTAUTH_SECRET) must be configured');
  }

  const secretHash = crypto.createHash('sha256').update(secret).digest('hex');
  if (globalForSessions.derivedTokenKeyCache?.secretHash === secretHash) {
    return globalForSessions.derivedTokenKeyCache.key;
  }

  const derived = crypto.hkdfSync(
    'sha256',
    Buffer.from(secret, 'utf8'),
    Buffer.from('wtf-manage-session-tokens-v1', 'utf8'),
    Buffer.from('aes-256-gcm', 'utf8'),
    32
  );
  const key = Buffer.from(derived);
  globalForSessions.derivedTokenKeyCache = { secretHash, key };
  return key;
}

function encryptToken(plaintext: string | null | undefined, aad: string): string | null {
  if (!plaintext) return null;
  const key = getTokenEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${TOKEN_CIPHER_VERSION}:${iv.toString('base64url')}:${authTag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

function decryptToken(encoded: string | null | undefined, aad: string): string | null {
  if (!encoded) return null;
  const parts = encoded.split(':');
  if (parts.length !== 4 || parts[0] !== TOKEN_CIPHER_VERSION) {
    return null;
  }
  try {
    const key = getTokenEncryptionKey();
    const iv = Buffer.from(parts[1], 'base64url');
    const authTag = Buffer.from(parts[2], 'base64url');
    const ciphertext = Buffer.from(parts[3], 'base64url');
    if (iv.length !== 12 || authTag.length !== 16) {
      return null;
    }
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function hashSessionId(rawSessionId: string): string {
  return crypto.createHash('sha256').update(rawSessionId).digest('hex');
}

export function parseDeviceLabel(userAgent?: string | null): string {
  if (!userAgent || typeof userAgent !== 'string') {
    return 'Unknown Browser';
  }
  const ua = userAgent.slice(0, 512);

  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Firefox\/|FxiOS\//i.test(ua)) browser = 'Firefox';
  else if (/Chrome\/|CriOS\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua) && !/Chrome\/|CriOS\//i.test(ua)) browser = 'Safari';
  else if (/Chromium\//i.test(ua)) browser = 'Chromium';

  let os = '';
  if (/iPad|iPadOS/i.test(ua)) os = 'iPadOS';
  else if (/iPhone|iPod/i.test(ua)) os = 'iOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows NT/i.test(ua)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/CrOS/i.test(ua)) os = 'ChromeOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  const label = os ? `${browser} on ${os}` : browser === 'Browser' ? 'Unknown Browser' : browser;
  return label.slice(0, 120);
}

export function parseCountryCode(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(trimmed)) return null;
  if (trimmed === 'XX' || trimmed === 'T1') return null;
  return trimmed;
}

function toTimestampMs(val: Date | string): number {
  if (val instanceof Date) return val.getTime();
  // MySQL DATETIME strings without timezone are stored in UTC via toMysqlUtcDatetime
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(val)
    ? `${val.replace(' ', 'T')}Z`
    : val;
  const ms = new Date(normalized).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function toMysqlUtcDatetime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(
    d.getUTCHours()
  )}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function parseGroupsJson(raw: unknown): string[] {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  return Array.from(
    new Set(
      list
        .filter((g): g is string => typeof g === 'string')
        .map(normalizeGroupIdentifier)
        .filter((g) => g.length > 0)
    )
  );
}

function mapSessionRow(row: PortalSessionRow): ServerSessionRecord {
  return {
    idHash: row.id_hash,
    publicId: row.public_id,
    userId: row.user_id,
    username: row.username,
    name: row.name ?? '',
    email: row.email ?? '',
    avatarUrl: getSafeAvatarUrl(row.avatar_url ?? undefined) ?? null,
    keycloakSid: row.keycloak_sid ?? null,
    groups: parseGroupsJson(row.groups_json),
    accessToken: decryptToken(row.access_token_enc, `${row.id_hash}:access`),
    refreshToken: decryptToken(row.refresh_token_enc, `${row.id_hash}:refresh`),
    idToken: decryptToken(row.id_token_enc, `${row.id_hash}:id`),
    accessExpiresAt: toTimestampMs(row.access_expires_at),
    deviceLabel: row.device_label || 'Unknown Browser',
    countryCode: parseCountryCode(row.country_code),
    createdAt: toTimestampMs(row.created_at),
    lastSeenAt: toTimestampMs(row.last_seen_at),
    expiresAt: toTimestampMs(row.expires_at),
    maxExpiresAt: toTimestampMs(row.max_expires_at),
  };
}

/**
 * Ensures the `portal_sessions` table exists in the `wtf_manage` database.
 */
export async function ensureSessionsTable(): Promise<void> {
  if (!globalForSessions.sessionsTableReady) {
    globalForSessions.sessionsTableReady = (async () => {
      try {
        await ensureDatabaseExists();
      } catch (err) {
        console.warn('[DB] ensureDatabaseExists skipped or failed:', (err as Error).message);
      }

      const pool = getPool();
      await pool.query(`
        CREATE TABLE IF NOT EXISTS portal_sessions (
          id_hash CHAR(64) PRIMARY KEY,
          public_id CHAR(36) NOT NULL UNIQUE,
          user_id VARCHAR(64) NOT NULL,
          username VARCHAR(120) NOT NULL,
          name VARCHAR(255) NOT NULL DEFAULT '',
          email VARCHAR(190) NOT NULL DEFAULT '',
          avatar_url VARCHAR(512) NULL,
          keycloak_sid VARCHAR(128) NULL,
          groups_json JSON NOT NULL,
          access_token_enc TEXT NULL,
          refresh_token_enc TEXT NULL,
          id_token_enc TEXT NULL,
          access_expires_at DATETIME NOT NULL,
          device_label VARCHAR(120) NOT NULL DEFAULT 'Unknown Browser',
          country_code VARCHAR(8) NULL,
          created_at DATETIME NOT NULL,
          last_seen_at DATETIME NOT NULL,
          expires_at DATETIME NOT NULL,
          max_expires_at DATETIME NOT NULL,
          INDEX idx_portal_sessions_user (user_id),
          INDEX idx_portal_sessions_kc_sid (keycloak_sid),
          INDEX idx_portal_sessions_expires (expires_at),
          INDEX idx_portal_sessions_max_expires (max_expires_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
    })().catch((err) => {
      globalForSessions.sessionsTableReady = undefined;
      throw err;
    });
  }
  return globalForSessions.sessionsTableReady;
}

async function pruneExpiredSessionsIfDue(): Promise<void> {
  const now = Date.now();
  if (
    globalForSessions.lastSessionPruneAt &&
    now - globalForSessions.lastSessionPruneAt < PRUNE_INTERVAL_MS
  ) {
    return;
  }
  globalForSessions.lastSessionPruneAt = now;
  try {
    await ensureSessionsTable();
    const pool = getPool();
    const nowUtc = toMysqlUtcDatetime(now);
    await pool.execute(
      'DELETE FROM portal_sessions WHERE expires_at < ? OR max_expires_at < ?',
      [nowUtc, nowUtc]
    );
  } catch (err) {
    console.warn('[Sessions] Failed to prune expired sessions:', (err as Error).message);
  }
}

export interface CreateServerSessionInput {
  userId: string;
  username: string;
  name?: string | null;
  email?: string | null;
  avatarUrl?: string | null;
  keycloakSid?: string | null;
  groups: string[];
  accessToken?: string | null;
  refreshToken?: string | null;
  idToken?: string | null;
  accessExpiresAt: number;
  userAgent?: string | null;
  countryCode?: string | null;
}

/**
 * Create a new server-side session in MySQL and return the raw opaque session ID
 * (for storage in the Auth.js cookie) alongside the public session UUID.
 */
export async function createServerSession(
  input: CreateServerSessionInput
): Promise<{ rawSessionId: string; publicId: string }> {
  await ensureSessionsTable();
  void pruneExpiredSessionsIfDue();

  const rawSessionId = crypto.randomBytes(32).toString('base64url');
  const idHash = hashSessionId(rawSessionId);
  const publicId = crypto.randomUUID();
  const now = Date.now();
  const maxExpiresAt = now + getSessionMaxAgeMs();
  const expiresAt = Math.min(maxExpiresAt, now + getSessionIdleMs());

  const normalizedGroups = Array.from(
    new Set(input.groups.map(normalizeGroupIdentifier).filter((g) => g.length > 0))
  );
  const safeAvatar = getSafeAvatarUrl(input.avatarUrl ?? undefined) ?? null;
  const deviceLabel = parseDeviceLabel(input.userAgent);
  const countryCode = parseCountryCode(input.countryCode);
  const keycloakSid = input.keycloakSid ? input.keycloakSid.trim().slice(0, 128) : null;

  const pool = getPool();
  await pool.execute<ResultSetHeader>(
    `INSERT INTO portal_sessions (
       id_hash, public_id, user_id, username, name, email, avatar_url,
       keycloak_sid, groups_json,
       access_token_enc, refresh_token_enc, id_token_enc, access_expires_at,
       device_label, country_code,
       created_at, last_seen_at, expires_at, max_expires_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      idHash,
      publicId,
      input.userId.slice(0, 64),
      (input.username || input.userId).slice(0, 120),
      (input.name || '').slice(0, 255),
      (input.email || '').slice(0, 190),
      safeAvatar ? safeAvatar.slice(0, 512) : null,
      keycloakSid,
      JSON.stringify(normalizedGroups),
      encryptToken(input.accessToken, `${idHash}:access`),
      encryptToken(input.refreshToken, `${idHash}:refresh`),
      encryptToken(input.idToken, `${idHash}:id`),
      toMysqlUtcDatetime(input.accessExpiresAt),
      deviceLabel,
      countryCode,
      toMysqlUtcDatetime(now),
      toMysqlUtcDatetime(now),
      toMysqlUtcDatetime(expiresAt),
      toMysqlUtcDatetime(maxExpiresAt),
    ]
  );

  return { rawSessionId, publicId };
}

/**
 * Look up an active server-side session by its raw cookie session ID.
 * Returns `null` if not found or expired (and deletes expired rows lazily).
 */
export async function getServerSessionByRawId(
  rawSessionId: string
): Promise<ServerSessionRecord | null> {
  if (!rawSessionId || rawSessionId.length > 128) {
    return null;
  }

  await ensureSessionsTable();
  const pool = getPool();
  const idHash = hashSessionId(rawSessionId);

  const [rows] = await pool.execute<PortalSessionRow[]>(
    'SELECT * FROM portal_sessions WHERE id_hash = ? LIMIT 1',
    [idHash]
  );
  if (rows.length === 0) {
    return null;
  }

  const record = mapSessionRow(rows[0]);
  const now = Date.now();
  if (record.expiresAt <= now || record.maxExpiresAt <= now) {
    await pool
      .execute('DELETE FROM portal_sessions WHERE id_hash = ?', [idHash])
      .catch(() => undefined);
    return null;
  }

  return record;
}

/**
 * Throttled sliding-window heartbeat: updates `last_seen_at` and extends `expires_at`
 * (capped at `max_expires_at`) at most once every 5 minutes.
 */
export async function touchServerSessionIfDue(session: ServerSessionRecord): Promise<void> {
  const now = Date.now();
  if (now - session.lastSeenAt < TOUCH_INTERVAL_MS) {
    return;
  }
  const nextExpiresAt = Math.min(session.maxExpiresAt, now + getSessionIdleMs());
  try {
    const pool = getPool();
    await pool.execute(
      'UPDATE portal_sessions SET last_seen_at = ?, expires_at = ? WHERE id_hash = ?',
      [toMysqlUtcDatetime(now), toMysqlUtcDatetime(nextExpiresAt), session.idHash]
    );
  } catch (err) {
    console.warn('[Sessions] Failed to touch session:', (err as Error).message);
  }
}

/**
 * Persist refreshed Keycloak OIDC tokens & groups directly to MySQL so rotated refresh tokens
 * are always saved centrally across Server Components, Route Handlers, and proxy requests.
 */
export async function updateServerSessionTokens(
  idHash: string,
  updates: {
    accessToken: string;
    refreshToken?: string | null;
    idToken?: string | null;
    keycloakSid?: string | null;
    accessExpiresAt: number;
    groups: string[];
    maxExpiresAt: number;
  }
): Promise<boolean> {
  await ensureSessionsTable();
  const pool = getPool();
  const now = Date.now();
  const nextExpiresAt = Math.min(updates.maxExpiresAt, now + getSessionIdleMs());
  const normalizedGroups = Array.from(
    new Set(updates.groups.map(normalizeGroupIdentifier).filter((g) => g.length > 0))
  );

  const fields: string[] = [
    'access_token_enc = ?',
    'access_expires_at = ?',
    'groups_json = ?',
    'last_seen_at = ?',
    'expires_at = ?',
  ];
  const values: Array<string | null> = [
    encryptToken(updates.accessToken, `${idHash}:access`),
    toMysqlUtcDatetime(updates.accessExpiresAt),
    JSON.stringify(normalizedGroups),
    toMysqlUtcDatetime(now),
    toMysqlUtcDatetime(nextExpiresAt),
  ];

  if (updates.refreshToken) {
    fields.push('refresh_token_enc = ?');
    values.push(encryptToken(updates.refreshToken, `${idHash}:refresh`));
  }
  if (updates.idToken) {
    fields.push('id_token_enc = ?');
    values.push(encryptToken(updates.idToken, `${idHash}:id`));
  }
  if (updates.keycloakSid) {
    fields.push('keycloak_sid = ?');
    values.push(updates.keycloakSid.trim().slice(0, 128));
  }

  values.push(idHash);
  const [result] = await pool.execute<ResultSetHeader>(
    `UPDATE portal_sessions SET ${fields.join(', ')} WHERE id_hash = ?`,
    values
  );
  return result.affectedRows > 0;
}

export async function deleteServerSessionByRawId(rawSessionId: string): Promise<boolean> {
  if (!rawSessionId) return false;
  await ensureSessionsTable();
  const pool = getPool();
  const [result] = await pool.execute<ResultSetHeader>(
    'DELETE FROM portal_sessions WHERE id_hash = ?',
    [hashSessionId(rawSessionId)]
  );
  return result.affectedRows > 0;
}

export async function deleteServerSessionByPublicId(
  userId: string,
  publicId: string
): Promise<{ deleted: boolean; keycloakSessionRevoked: boolean | null }> {
  if (!userId || !publicId) {
    return { deleted: false, keycloakSessionRevoked: null };
  }
  await ensureSessionsTable();
  const pool = getPool();

  const [rows] = await pool.execute<Array<RowDataPacket & { keycloak_sid: string | null }>>(
    'SELECT keycloak_sid FROM portal_sessions WHERE public_id = ? AND user_id = ? LIMIT 1',
    [publicId, userId]
  );
  if (rows.length === 0) {
    return { deleted: false, keycloakSessionRevoked: null };
  }
  const keycloakSid = rows[0].keycloak_sid;

  const [result] = await pool.execute<ResultSetHeader>(
    'DELETE FROM portal_sessions WHERE public_id = ? AND user_id = ?',
    [publicId, userId]
  );

  let keycloakSessionRevoked: boolean | null = null;
  if (result.affectedRows > 0 && keycloakSid) {
    const [remaining] = await pool.execute<Array<RowDataPacket & { cnt: number }>>(
      'SELECT COUNT(*) AS cnt FROM portal_sessions WHERE user_id = ? AND keycloak_sid = ?',
      [userId, keycloakSid]
    );
    if (Number(remaining[0]?.cnt ?? 0) === 0) {
      keycloakSessionRevoked = await logoutKeycloakSession(keycloakSid);
    }
  }

  return { deleted: result.affectedRows > 0, keycloakSessionRevoked };
}

export async function deleteSessionsByKeycloakSid(
  keycloakSid: string,
  userId?: string | null
): Promise<number> {
  if (!keycloakSid) return 0;
  await ensureSessionsTable();
  const pool = getPool();
  const trimmedSid = keycloakSid.trim().slice(0, 128);
  if (userId) {
    const [result] = await pool.execute<ResultSetHeader>(
      'DELETE FROM portal_sessions WHERE keycloak_sid = ? AND user_id = ?',
      [trimmedSid, userId]
    );
    return result.affectedRows;
  }
  const [result] = await pool.execute<ResultSetHeader>(
    'DELETE FROM portal_sessions WHERE keycloak_sid = ?',
    [trimmedSid]
  );
  return result.affectedRows;
}

export async function deleteAllUserSessions(userId: string): Promise<number> {
  if (!userId) return 0;
  await ensureSessionsTable();
  const pool = getPool();
  const [result] = await pool.execute<ResultSetHeader>(
    'DELETE FROM portal_sessions WHERE user_id = ?',
    [userId]
  );
  return result.affectedRows;
}

export async function syncUserSessionGroups(userId: string, groups: string[]): Promise<number> {
  if (!userId) return 0;
  await ensureSessionsTable();
  const pool = getPool();
  const normalizedGroups = Array.from(
    new Set(groups.map(normalizeGroupIdentifier).filter((g) => g.length > 0))
  );
  const [result] = await pool.execute<ResultSetHeader>(
    'UPDATE portal_sessions SET groups_json = ? WHERE user_id = ?',
    [JSON.stringify(normalizedGroups), userId]
  );
  return result.affectedRows;
}

/**
 * List all currently active sessions for a user (for `/profile` Security view).
 * Exposes only non-sensitive metadata (no raw IDs, hashes, IPs, or tokens).
 */
export async function listActiveUserSessions(
  userId: string,
  currentRawSessionId?: string | null
): Promise<ActiveSessionSummary[]> {
  await ensureSessionsTable();
  const pool = getPool();
  const nowUtc = toMysqlUtcDatetime(Date.now());
  const currentHash = currentRawSessionId ? hashSessionId(currentRawSessionId) : null;

  const [rows] = await pool.execute<PortalSessionRow[]>(
    `SELECT id_hash, public_id, device_label, country_code, created_at, last_seen_at, expires_at
     FROM portal_sessions
     WHERE user_id = ? AND expires_at > ? AND max_expires_at > ?
     ORDER BY last_seen_at DESC, created_at DESC`,
    [userId, nowUtc, nowUtc]
  );

  return rows.map((row) => ({
    publicId: row.public_id,
    deviceLabel: row.device_label || 'Unknown Browser',
    countryCode: parseCountryCode(row.country_code),
    createdAt: new Date(toTimestampMs(row.created_at)).toISOString(),
    lastSeenAt: new Date(toTimestampMs(row.last_seen_at)).toISOString(),
    expiresAt: new Date(toTimestampMs(row.expires_at)).toISOString(),
    isCurrent: Boolean(currentHash && row.id_hash === currentHash),
  }));
}

/**
 * Immediately revoke all local `wtf-manage` sessions AND terminate all active Keycloak SSO sessions
 * for a user (used on Crew offboarding and Confidential department access removal).
 */
export async function revokeUserAccessImmediately(userId: string): Promise<{
  deletedLocalSessions: number;
  keycloakSessionsRevoked: boolean;
}> {
  const deletedLocalSessions = await deleteAllUserSessions(userId);
  const keycloakSessionsRevoked = await logoutKeycloakUser(userId);
  if (!keycloakSessionsRevoked) {
    console.warn(`[Sessions] Failed to revoke Keycloak SSO sessions for user ${userId}`);
  }
  return { deletedLocalSessions, keycloakSessionsRevoked };
}

/**
 * Silently refresh cached Keycloak groups on all active `wtf-manage` sessions for a user
 * without logging them out (used when non-confidential department assignments change).
 */
export async function syncUserActiveSessionsFromKeycloak(userId: string): Promise<number> {
  try {
    const groups = await fetchUserKeycloakGroups(userId);
    if (!groups) {
      return 0;
    }
    return await syncUserSessionGroups(userId, groups);
  } catch (err) {
    console.warn(
      `[Sessions] Silent group sync failed for user ${userId}:`,
      (err as Error).message
    );
    return 0;
  }
}
