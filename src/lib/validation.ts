import type { UserProfileData } from '@/lib/keycloak';
import type { PortalSettings, QuickLink } from '@/lib/portal-config';
import {
  LANGUAGE_SET,
  MAX_PROFILE_LANGUAGES,
  SPECIES_SET,
} from '@/lib/profile-options';

export const ALLOWED_AVATAR_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

export const MAX_AVATAR_BYTES = 512 * 1024;
export const MAX_AVATAR_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_AVATAR_DATA_URL_LENGTH = 720_000;
const MAX_URL_LENGTH = 2048;

const SAFE_DATA_IMAGE_REGEX = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

/**
 * Validate external HTTP/HTTPS URLs (blocks javascript:, data:, vbscript:, etc.).
 */
export function getSafeExternalUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function isLoopbackHttpUrl(parsed: URL): boolean {
  return (
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  );
}

/**
 * Validate avatar URLs:
 * - Allows strict raster base64 data URLs (bounded length).
 * - Requires HTTPS for external URLs (blocks http:, javascript:, vbscript:, data:text/html).
 * - When `S3_PUBLIC_URL` (or `NEXT_PUBLIC_S3_PUBLIC_URL`) is configured, restricts external
 *   avatar URLs strictly to that bucket origin/prefix to prevent third-party tracking pixels.
 *   Loopback `http://localhost` / `http://127.0.0.1` is accepted only when explicitly
 *   configured as `S3_PUBLIC_URL` / `NEXT_PUBLIC_S3_PUBLIC_URL`.
 */
export function getSafeAvatarUrl(rawUrl?: string): string | null {
  if (!rawUrl) {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith('data:')) {
    if (trimmed.length > MAX_AVATAR_DATA_URL_LENGTH) {
      return null;
    }
    return SAFE_DATA_IMAGE_REGEX.test(trimmed) ? trimmed : null;
  }
  if (trimmed.length > MAX_URL_LENGTH) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      return null;
    }

    const configuredBase =
      (typeof process !== 'undefined'
        ? process.env?.S3_PUBLIC_URL?.trim() || process.env?.NEXT_PUBLIC_S3_PUBLIC_URL?.trim()
        : undefined) || null;

    if (configuredBase) {
      const baseParsed = new URL(configuredBase);
      const baseAllowed = baseParsed.protocol === 'https:' || isLoopbackHttpUrl(baseParsed);
      if (!baseAllowed || parsed.protocol !== baseParsed.protocol) {
        return null;
      }
      const normalizedBasePrefix = `${baseParsed.origin}${baseParsed.pathname.replace(/\/+$/, '')}/`;
      const normalizedTarget = `${parsed.origin}${parsed.pathname}`;
      if (!normalizedTarget.startsWith(normalizedBasePrefix)) {
        return null;
      }
      return parsed.toString();
    }

    if (parsed.protocol !== 'https:') {
      return null;
    }

    return parsed.toString();
  } catch {
    return null;
  }
}

const STRICT_EMAIL_REGEX =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

export function isValidEmailAddress(raw: string): boolean {
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed.length <= 190 && STRICT_EMAIL_REGEX.test(trimmed);
}

const BASIC_EMAIL_REGEX = STRICT_EMAIL_REGEX;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function isValidCalendarDate(dateStr: string): boolean {
  if (!ISO_DATE_REGEX.test(dateStr)) return false;
  const [yearStr, monthStr, dayStr] = dateStr.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

const EDITABLE_PROFILE_STRING_FIELDS: Array<{
  key: keyof Omit<
    UserProfileData,
    'id' | 'username' | 'avatarUrl' | 'emailVerified' | 'languages'
  >;
  maxLength: number;
}> = [
  { key: 'firstName', maxLength: 100 },
  { key: 'lastName', maxLength: 100 },
  { key: 'email', maxLength: 254 },
  { key: 'nickname', maxLength: 100 },
  { key: 'telegram', maxLength: 100 },
  { key: 'species', maxLength: 100 },
  { key: 'pronouns', maxLength: 60 },
  { key: 'phone', maxLength: 40 },
  { key: 'street', maxLength: 160 },
  { key: 'zip', maxLength: 24 },
  { key: 'city', maxLength: 100 },
  { key: 'country', maxLength: 100 },
  { key: 'dob', maxLength: 20 },
];

/**
 * Validate and pick only explicitly allowed editable fields from a PUT /api/profile body.
 * Returns null if the payload is malformed or contains invalid field types/values.
 */
export function sanitizeProfileUpdate(body: unknown): Partial<UserProfileData> | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }

  const input = body as Record<string, unknown>;
  const sanitized: Partial<UserProfileData> = {};

  for (const { key, maxLength } of EDITABLE_PROFILE_STRING_FIELDS) {
    const value = input[key];
    if (value === undefined) {
      continue;
    }
    if (typeof value !== 'string' || value.length > maxLength * 2) {
      return null;
    }
    const trimmed = value.trim();
    if (trimmed.length > maxLength) {
      return null;
    }
    if (key === 'species' && trimmed && !SPECIES_SET.has(trimmed)) {
      return null;
    }
    if (key === 'email' && trimmed && !BASIC_EMAIL_REGEX.test(trimmed)) {
      return null;
    }
    if (key === 'dob' && trimmed && !isValidCalendarDate(trimmed)) {
      return null;
    }
    sanitized[key] = trimmed;
  }

  if (input.languages !== undefined) {
    if (
      !Array.isArray(input.languages) ||
      input.languages.length > MAX_PROFILE_LANGUAGES * 2
    ) {
      return null;
    }
    const seen = new Set<string>();
    const cleanLanguages: string[] = [];
    for (const item of input.languages) {
      if (typeof item !== 'string' || item.length > 64) {
        return null;
      }
      const trimmed = item.trim();
      if (!trimmed || !LANGUAGE_SET.has(trimmed)) {
        return null;
      }
      if (seen.has(trimmed)) {
        continue;
      }
      seen.add(trimmed);
      cleanLanguages.push(trimmed);
      if (cleanLanguages.length > MAX_PROFILE_LANGUAGES) {
        return null;
      }
    }
    sanitized.languages = cleanLanguages;
  }

  // avatarUrl is managed exclusively via /api/profile/avatar and intentionally ignored here.
  return sanitized;
}

const MAX_CONVENTION_NAME_LENGTH = 120;
const MAX_QUICK_LINKS = 30;
const MAX_QUICK_LINK_ICON_LENGTH = 16;
const MAX_QUICK_LINK_TITLE_LENGTH = 80;

/**
 * Validate and sanitize a partial PortalSettings update payload from PUT /api/settings.
 * Returns null if any provided field has an invalid type, length, or unsafe URL.
 */
export function sanitizePortalSettingsUpdate(body: unknown): Partial<PortalSettings> | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }

  const input = body as Record<string, unknown>;
  const sanitized: Partial<PortalSettings> = {};

  if (input.conventionName !== undefined) {
    if (typeof input.conventionName !== 'string') {
      return null;
    }
    const trimmedName = input.conventionName.trim();
    if (!trimmedName || trimmedName.length > MAX_CONVENTION_NAME_LENGTH) {
      return null;
    }
    sanitized.conventionName = trimmedName;
  }

  if (input.quickLinks !== undefined) {
    if (!Array.isArray(input.quickLinks) || input.quickLinks.length > MAX_QUICK_LINKS) {
      return null;
    }

    const cleanLinks: QuickLink[] = [];
    for (const item of input.quickLinks) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return null;
      }
      const raw = item as Record<string, unknown>;
      if (typeof raw.id !== 'number' || !Number.isFinite(raw.id) || raw.id <= 0) {
        return null;
      }
      if (typeof raw.title !== 'string' || typeof raw.url !== 'string') {
        return null;
      }
      const title = raw.title.trim();
      const safeUrl = getSafeExternalUrl(raw.url);
      if (!title || title.length > MAX_QUICK_LINK_TITLE_LENGTH || !safeUrl) {
        return null;
      }

      const rawIcon = typeof raw.icon === 'string' ? raw.icon.trim() : '🔗';
      if (rawIcon.length > MAX_QUICK_LINK_ICON_LENGTH) {
        return null;
      }

      cleanLinks.push({
        id: Math.floor(raw.id),
        icon: rawIcon || '🔗',
        title,
        url: safeUrl,
      });
    }

    sanitized.quickLinks = cleanLinks;
  }

  if (sanitized.conventionName === undefined && sanitized.quickLinks === undefined) {
    return null;
  }

  return sanitized;
}

const MAX_DEPARTMENT_NAME_LENGTH = 80;
const MAX_POSITION_LENGTH = 120;
const MAX_ASSIGNMENTS_PER_USER = 30;

/**
 * Validate and trim a department name (1-80 characters).
 */
export function sanitizeDepartmentName(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_DEPARTMENT_NAME_LENGTH) {
    return null;
  }
  return trimmed;
}

/**
 * Validate and trim an optional free-text crew position title (0-120 characters).
 * Returns null only if the input type is invalid or exceeds 120 characters.
 */
export function sanitizePositionTitle(raw: unknown): string | null {
  if (raw === undefined || raw === null) {
    return '';
  }
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length > MAX_POSITION_LENGTH) {
    return null;
  }
  return trimmed;
}

/**
 * Validate a crew assignment payload (`{ assignments: [{ departmentId, position }] }`).
 * Deduplicates by departmentId (rejects duplicate department IDs).
 */
export function sanitizeCrewAssignmentsPayload(
  body: unknown
): Array<{ departmentId: number; position: string }> | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }
  const input = body as Record<string, unknown>;
  if (!Array.isArray(input.assignments) || input.assignments.length > MAX_ASSIGNMENTS_PER_USER) {
    return null;
  }

  const seenDepartments = new Set<number>();
  const clean: Array<{ departmentId: number; position: string }> = [];

  for (const item of input.assignments) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return null;
    }
    const raw = item as Record<string, unknown>;
    if (
      typeof raw.departmentId !== 'number' ||
      !Number.isInteger(raw.departmentId) ||
      raw.departmentId <= 0
    ) {
      return null;
    }
    if (seenDepartments.has(raw.departmentId)) {
      return null;
    }
    const position = sanitizePositionTitle(raw.position);
    if (position === null) {
      return null;
    }
    seenDepartments.add(raw.departmentId);
    clean.push({ departmentId: raw.departmentId, position });
  }

  return clean;
}

const MAX_SKILL_NAME_LENGTH = 80;
const MAX_SKILL_CATEGORY_LENGTH = 60;
const MAX_SKILL_LEVEL_LENGTH = 40;
const MAX_SKILL_LEVELS_COUNT = 20;
const MAX_SKILLS_PER_USER = 40;

/**
 * Validate and trim a skill name (1-80 characters).
 */
export function sanitizeSkillName(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_SKILL_NAME_LENGTH) {
    return null;
  }
  return trimmed;
}

/**
 * Validate and trim a skill category (1-60 characters, defaults to 'General' when empty).
 */
export function sanitizeSkillCategory(raw: unknown): string | null {
  if (raw === undefined || raw === null) {
    return 'General';
  }
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return 'General';
  }
  if (trimmed.length > MAX_SKILL_CATEGORY_LENGTH) {
    return null;
  }
  return trimmed;
}

/**
 * Validate an array of skill levels (1-20 unique non-empty strings, max 40 chars each).
 */
export function sanitizeSkillLevels(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_SKILL_LEVELS_COUNT * 2) {
    return null;
  }
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      return null;
    }
    const trimmed = item.trim();
    if (!trimmed) {
      continue;
    }
    if (trimmed.length > MAX_SKILL_LEVEL_LENGTH) {
      return null;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    clean.push(trimmed);
    if (clean.length > MAX_SKILL_LEVELS_COUNT) {
      return null;
    }
  }
  if (clean.length === 0) {
    return null;
  }
  return clean;
}

/**
 * Validate a crew skills assignment payload (`{ skills: [{ skillId, level }] }`).
 * Rejects duplicate skillIds.
 */
export function sanitizeCrewSkillsPayload(
  body: unknown
): Array<{ skillId: number; level: string }> | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }
  const input = body as Record<string, unknown>;
  if (!Array.isArray(input.skills) || input.skills.length > MAX_SKILLS_PER_USER) {
    return null;
  }

  const seenSkills = new Set<number>();
  const clean: Array<{ skillId: number; level: string }> = [];

  for (const item of input.skills) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return null;
    }
    const raw = item as Record<string, unknown>;
    if (
      typeof raw.skillId !== 'number' ||
      !Number.isInteger(raw.skillId) ||
      raw.skillId <= 0
    ) {
      return null;
    }
    if (seenSkills.has(raw.skillId)) {
      return null;
    }
    if (typeof raw.level !== 'string') {
      return null;
    }
    const level = raw.level.trim();
    if (!level || level.length > MAX_SKILL_LEVEL_LENGTH) {
      return null;
    }
    seenSkills.add(raw.skillId);
    clean.push({ skillId: raw.skillId, level });
  }

  return clean;
}

const VALID_CREW_STATUSES = new Set(['active', 'on_leave', 'offboarded']);
const MAX_REASON_LENGTH = 255;
const MAX_INTERNAL_NOTES_LENGTH = 4000;

function parseOptionalDateString(val: unknown): string | null | undefined {
  if (val === undefined) return undefined;
  if (val === null || val === '') return null;
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString();
}

/**
 * Validate a crew master-data update payload for FR.
 */
export function sanitizeCrewMasterDataPayload(body: unknown): {
  status?: 'active' | 'on_leave' | 'offboarded';
  joinedAt?: string | null;
  offboardedAt?: string | null;
  offboardReason?: string | null;
  internalNotes?: string;
  effectiveAt?: string | null;
  eventNote?: string | null;
} | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }
  const input = body as Record<string, unknown>;
  const out: {
    status?: 'active' | 'on_leave' | 'offboarded';
    joinedAt?: string | null;
    offboardedAt?: string | null;
    offboardReason?: string | null;
    internalNotes?: string;
    effectiveAt?: string | null;
    eventNote?: string | null;
  } = {};

  if (input.status !== undefined) {
    if (typeof input.status !== 'string' || !VALID_CREW_STATUSES.has(input.status)) {
      return null;
    }
    out.status = input.status as 'active' | 'on_leave' | 'offboarded';
  }

  if (input.joinedAt !== undefined) {
    const d = parseOptionalDateString(input.joinedAt);
    if (d === undefined) return null;
    out.joinedAt = d;
  }

  if (input.offboardedAt !== undefined) {
    const d = parseOptionalDateString(input.offboardedAt);
    if (d === undefined) return null;
    out.offboardedAt = d;
  }

  if (input.effectiveAt !== undefined) {
    const d = parseOptionalDateString(input.effectiveAt);
    if (d === undefined) return null;
    out.effectiveAt = d;
  }

  if (input.offboardReason !== undefined) {
    if (input.offboardReason === null) {
      out.offboardReason = null;
    } else if (typeof input.offboardReason === 'string') {
      const t = input.offboardReason.trim();
      if (t.length > MAX_REASON_LENGTH) return null;
      out.offboardReason = t || null;
    } else {
      return null;
    }
  }

  if (input.eventNote !== undefined) {
    if (input.eventNote === null) {
      out.eventNote = null;
    } else if (typeof input.eventNote === 'string') {
      const t = input.eventNote.trim();
      if (t.length > MAX_REASON_LENGTH) return null;
      out.eventNote = t || null;
    } else {
      return null;
    }
  }

  if (input.internalNotes !== undefined) {
    if (typeof input.internalNotes !== 'string') return null;
    if (input.internalNotes.length > MAX_INTERNAL_NOTES_LENGTH) return null;
    out.internalNotes = input.internalNotes.trim();
  }

  if (Object.keys(out).length === 0) {
    return null;
  }

  return out;
}

/**
 * Validate optional `{ reason }` body on DELETE /api/fr/crew/[userId].
 */
export function sanitizeOffboardPayload(body: unknown): { reason: string | null } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { reason: null };
  }
  const raw = (body as Record<string, unknown>).reason;
  if (typeof raw !== 'string') {
    return { reason: null };
  }
  const trimmed = raw.trim().slice(0, MAX_REASON_LENGTH);
  return { reason: trimmed || null };
}

const MAX_BUDGET_NAME_LENGTH = 160;
const MAX_BUDGET_TEXT_LENGTH = 2000;
const MAX_BUDGET_AMOUNT_CENTS = 10_000_000_000; // 100,000,000.00 EUR
const VALID_BUDGET_PRIORITIES = new Set(['low', 'medium', 'high', 'critical']);
const VALID_BUDGET_STATUSES = new Set(['pending', 'approved', 'rejected']);

export function sanitizeBudgetName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_BUDGET_NAME_LENGTH) return null;
  return trimmed;
}

/**
 * Parse a positive EUR amount (either `amount` in EUR or integer `amountCents`) into integer cents.
 */
export function sanitizeBudgetAmountCents(rawAmount: unknown, rawAmountCents?: unknown): number | null {
  if (rawAmountCents !== undefined) {
    if (
      typeof rawAmountCents !== 'number' ||
      !Number.isInteger(rawAmountCents) ||
      rawAmountCents <= 0 ||
      rawAmountCents > MAX_BUDGET_AMOUNT_CENTS
    ) {
      return null;
    }
    return rawAmountCents;
  }

  let numeric: number;
  if (typeof rawAmount === 'number') {
    numeric = rawAmount;
  } else if (typeof rawAmount === 'string') {
    const normalized = rawAmount.trim().replace(',', '.');
    if (!normalized) return null;
    numeric = Number(normalized);
  } else {
    return null;
  }

  if (!Number.isFinite(numeric) || numeric <= 0) {
    return null;
  }
  const cents = Math.round(numeric * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > MAX_BUDGET_AMOUNT_CENTS) {
    return null;
  }
  return cents;
}

export function sanitizeBudgetPriority(
  raw: unknown
): 'low' | 'medium' | 'high' | 'critical' | null {
  if (typeof raw !== 'string' || !VALID_BUDGET_PRIORITIES.has(raw)) {
    return null;
  }
  return raw as 'low' | 'medium' | 'high' | 'critical';
}

export function sanitizeBudgetStatus(
  raw: unknown
): 'pending' | 'approved' | 'rejected' | null {
  if (typeof raw !== 'string' || !VALID_BUDGET_STATUSES.has(raw)) {
    return null;
  }
  return raw as 'pending' | 'approved' | 'rejected';
}

export function sanitizeBudgetYear(
  raw: unknown,
  options: { minYear: number; maxYear: number }
): number | null {
  const num =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && /^\d{4}$/.test(raw.trim())
      ? Number(raw.trim())
      : NaN;
  if (!Number.isInteger(num) || num < options.minYear || num > options.maxYear) {
    return null;
  }
  return num;
}

export function sanitizeOptionalBudgetText(raw: unknown): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (trimmed.length > MAX_BUDGET_TEXT_LENGTH) return undefined;
  return trimmed || null;
}

const MAX_EMAIL_SENDER_NAME_LENGTH = 120;
const MAX_EMAIL_SUBJECT_LENGTH = 255;
const MAX_EMAIL_HEADLINE_LENGTH = 255;
const MAX_EMAIL_BODY_LENGTH = 4000;
const EMAIL_HEADER_CONTROL_REGEX = /[\r\n\x00-\x1F\x7F]/;

export function sanitizeEmailGlobalSettingsPayload(raw: unknown): {
  enabled: boolean;
  senderName: string;
  replyTo: string;
} | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const input = raw as Record<string, unknown>;
  if (typeof input.enabled !== 'boolean') {
    return null;
  }

  const rawSenderName = input.senderName ?? '';
  if (typeof rawSenderName !== 'string') {
    return null;
  }
  const senderName = rawSenderName.trim();
  if (
    senderName.length > MAX_EMAIL_SENDER_NAME_LENGTH ||
    EMAIL_HEADER_CONTROL_REGEX.test(senderName)
  ) {
    return null;
  }

  const rawReplyTo = input.replyTo ?? '';
  if (typeof rawReplyTo !== 'string') {
    return null;
  }
  const replyTo = rawReplyTo.trim();
  if (replyTo.length > 0) {
    if (
      replyTo.length > 190 ||
      EMAIL_HEADER_CONTROL_REGEX.test(replyTo) ||
      !BASIC_EMAIL_REGEX.test(replyTo)
    ) {
      return null;
    }
  }

  return {
    enabled: input.enabled,
    senderName,
    replyTo,
  };
}

export function sanitizeEmailTemplatePayload(
  raw: unknown,
  options?: { requireEnabled?: boolean }
): {
  enabled?: boolean;
  subject: string;
  headline: string;
  body: string;
} | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const input = raw as Record<string, unknown>;

  let enabled: boolean | undefined;
  if (options?.requireEnabled) {
    if (typeof input.enabled !== 'boolean') {
      return null;
    }
    enabled = input.enabled;
  } else if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') {
      return null;
    }
    enabled = input.enabled;
  }

  if (typeof input.subject !== 'string') return null;
  const subject = input.subject.trim();
  if (
    !subject ||
    subject.length > MAX_EMAIL_SUBJECT_LENGTH ||
    EMAIL_HEADER_CONTROL_REGEX.test(subject)
  ) {
    return null;
  }

  if (typeof input.headline !== 'string') return null;
  const headline = input.headline.trim();
  if (
    headline.length > MAX_EMAIL_HEADLINE_LENGTH ||
    EMAIL_HEADER_CONTROL_REGEX.test(headline)
  ) {
    return null;
  }

  if (typeof input.body !== 'string') return null;
  const body = input.body.replace(/\r\n/g, '\n').trim();
  if (!body || body.length > MAX_EMAIL_BODY_LENGTH) {
    return null;
  }

  return {
    ...(enabled !== undefined ? { enabled } : {}),
    subject,
    headline,
    body,
  };
}
