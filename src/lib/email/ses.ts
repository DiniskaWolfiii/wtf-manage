import crypto from 'node:crypto';
import nodemailer, { type Transporter } from 'nodemailer';
import { sanitizeEmailHeaderValue } from '@/lib/email/renderer';
import type { EmailSesConfigStatus } from '@/lib/email/types';
import { isValidEmailAddress } from '@/lib/validation';

const AWS_REGION_REGEX = /^[a-z]{2}(?:-[a-z]+)+-\d+$/;
const SAFE_HOSTNAME_REGEX = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
const DEFAULT_SMTP_PORT = 587;
const SMTP_CONNECTION_TIMEOUT_MS = 10_000;
const SMTP_GREETING_TIMEOUT_MS = 10_000;
const SMTP_SOCKET_TIMEOUT_MS = 15_000;

interface SesSmtpRuntimeConfig {
  envEnabled: boolean;
  region: string | null;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
  fromEmail: string;
  fromName: string;
  defaultReplyTo: string | null;
  configurationSet: string | null;
  redirectTo: string | null;
}

const globalForSesSmtp = globalThis as unknown as {
  smtpTransporter?: Transporter;
  smtpTransporterFingerprint?: string;
};

function parseValidEmailOrNull(raw?: string): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  return isValidEmailAddress(trimmed) ? trimmed : null;
}

function resolveSmtpHostAndRegion(): { region: string | null; smtpHost: string | null } {
  const rawRegion = process.env.SES_REGION?.trim().toLowerCase() || '';
  const region = rawRegion && AWS_REGION_REGEX.test(rawRegion) ? rawRegion : null;

  const rawHost = process.env.SES_SMTP_HOST?.trim().toLowerCase() || '';
  if (rawHost) {
    const validHost =
      rawHost.length <= 253 && SAFE_HOSTNAME_REGEX.test(rawHost) ? rawHost : null;
    return { region, smtpHost: validHost };
  }

  if (region) {
    return { region, smtpHost: `email-smtp.${region}.amazonaws.com` };
  }

  return { region: null, smtpHost: null };
}

function resolveSmtpPort(): number | null {
  const raw = process.env.SES_SMTP_PORT?.trim();
  if (!raw) return DEFAULT_SMTP_PORT;
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : null;
}

function getSesRuntimeConfig(): SesSmtpRuntimeConfig | null {
  const envEnabled = process.env.SES_ENABLED?.trim().toLowerCase() === 'true';
  const { region, smtpHost } = resolveSmtpHostAndRegion();
  const smtpPort = resolveSmtpPort();
  const smtpUser = process.env.SES_SMTP_USER?.trim() || '';
  const smtpPass = process.env.SES_SMTP_PASS?.trim() || '';
  const fromEmail = parseValidEmailOrNull(process.env.SES_FROM_EMAIL);

  if (!smtpHost || !smtpPort || !smtpUser || !smtpPass || !fromEmail) {
    return null;
  }

  const fromName = sanitizeEmailHeaderValue(
    process.env.SES_FROM_NAME?.trim() || 'WinterFur Manage',
    120
  );
  const defaultReplyTo = parseValidEmailOrNull(process.env.SES_REPLY_TO);
  const rawConfigSet = process.env.SES_CONFIGURATION_SET?.trim() || '';
  const configurationSet = rawConfigSet
    ? sanitizeEmailHeaderValue(rawConfigSet, 128) || null
    : null;

  const rawRedirectTo = process.env.SES_REDIRECT_TO?.trim() || '';
  const redirectTo = rawRedirectTo ? parseValidEmailOrNull(rawRedirectTo) : null;
  if (rawRedirectTo && !redirectTo) {
    console.error(
      '[Email] SES_REDIRECT_TO is set but not a valid email address; blocking SMTP delivery (fail-closed).'
    );
    return null;
  }

  return {
    envEnabled,
    region,
    smtpHost,
    smtpPort,
    smtpUser,
    smtpPass,
    fromEmail,
    fromName,
    defaultReplyTo,
    configurationSet,
    redirectTo,
  };
}

/**
 * Returns public-safe AWS SES SMTP configuration status for the Admin UI.
 * Never exposes SMTP credentials or sensitive target overrides.
 */
export function getSesConfigStatus(): EmailSesConfigStatus {
  const envEnabled = process.env.SES_ENABLED?.trim().toLowerCase() === 'true';
  const { region, smtpHost } = resolveSmtpHostAndRegion();
  const smtpPort = resolveSmtpPort();
  const fromEmail = parseValidEmailOrNull(process.env.SES_FROM_EMAIL);
  const fromName = process.env.SES_FROM_NAME?.trim() || null;
  const redirectActive = Boolean(parseValidEmailOrNull(process.env.SES_REDIRECT_TO));
  const configured = getSesRuntimeConfig() !== null;

  return {
    envEnabled,
    configured,
    region,
    smtpHost,
    smtpPort,
    fromEmail,
    fromName,
    redirectActive,
  };
}

function getSmtpTransporter(config: SesSmtpRuntimeConfig): Transporter {
  const fingerprint = crypto
    .createHash('sha256')
    .update(`${config.smtpHost}\0${config.smtpPort}\0${config.smtpUser}\0${config.smtpPass}`)
    .digest('hex');

  if (
    !globalForSesSmtp.smtpTransporter ||
    globalForSesSmtp.smtpTransporterFingerprint !== fingerprint
  ) {
    globalForSesSmtp.smtpTransporter?.close();
    globalForSesSmtp.smtpTransporter = nodemailer.createTransport({
      host: config.smtpHost,
      port: config.smtpPort,
      secure: config.smtpPort === 465,
      requireTLS: config.smtpPort !== 465,
      auth: {
        user: config.smtpUser,
        pass: config.smtpPass,
      },
      tls: {
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
      },
      connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
      greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
      socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    globalForSesSmtp.smtpTransporterFingerprint = fingerprint;
  }

  return globalForSesSmtp.smtpTransporter;
}

export interface SendSesEmailInput {
  to: string;
  subject: string;
  html: string;
  text: string;
  senderNameOverride?: string;
  replyToOverride?: string;
}

export interface SendSesEmailResult {
  messageId: string | null;
  actualRecipient: string;
  redirected: boolean;
}

/**
 * Dispatches a single email through AWS SES SMTP (TLS / STARTTLS).
 */
export async function sendSesEmail(input: SendSesEmailInput): Promise<SendSesEmailResult> {
  const config = getSesRuntimeConfig();
  if (!config) {
    throw new Error(
      'AWS SES SMTP is not fully configured (missing region/host, SMTP credentials, or from address)'
    );
  }
  if (!config.envEnabled) {
    throw new Error('AWS SES sending is disabled via SES_ENABLED');
  }

  const targetEmail = parseValidEmailOrNull(input.to);
  if (!targetEmail) {
    throw new Error('Invalid recipient email address');
  }

  const redirected = Boolean(config.redirectTo && config.redirectTo !== targetEmail);
  const actualRecipient = config.redirectTo || targetEmail;

  const senderName = sanitizeEmailHeaderValue(
    input.senderNameOverride?.trim() ? input.senderNameOverride.trim() : config.fromName,
    120
  );

  const replyTo =
    parseValidEmailOrNull(input.replyToOverride) || config.defaultReplyTo || null;

  const cleanSubject = sanitizeEmailHeaderValue(
    redirected ? `[REDIRECT -> ${targetEmail}] ${input.subject}` : input.subject,
    255
  );

  const transporter = getSmtpTransporter(config);
  const info = await transporter.sendMail({
    from: senderName
      ? { name: senderName, address: config.fromEmail }
      : config.fromEmail,
    to: actualRecipient,
    envelope: {
      from: config.fromEmail,
      to: actualRecipient,
    },
    ...(replyTo ? { replyTo } : {}),
    subject: cleanSubject,
    html: input.html,
    text: input.text,
    ...(config.configurationSet
      ? { headers: { 'X-SES-CONFIGURATION-SET': config.configurationSet } }
      : {}),
  });

  if (Array.isArray(info.rejected) && info.rejected.length > 0) {
    const err = new Error('AWS SES SMTP rejected recipient') as Error & { code?: string };
    err.code = 'EENVELOPE';
    throw err;
  }

  // AWS SES returns its real Message-ID in the SMTP 250 response ("250 Ok 0107019...").
  const rawResponse = typeof info.response === 'string' ? info.response.trim() : '';
  const sesOkMatch = rawResponse.match(/^250\s+Ok\s+([A-Za-z0-9-]+)\b/i);
  const resolvedMessageId =
    sesOkMatch?.[1] ||
    (typeof info.messageId === 'string' && info.messageId ? info.messageId : null);

  return {
    messageId: resolvedMessageId,
    actualRecipient,
    redirected,
  };
}
