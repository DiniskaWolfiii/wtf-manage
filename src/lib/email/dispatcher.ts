import {
  BUDGET_PRIORITY_META,
  BUDGET_STATUS_META,
  formatEurFromCents,
  type BudgetItem,
  type BudgetStatus,
} from '@/lib/budget-types';
import { getEmailEventDefinition } from '@/lib/email/events';
import { renderEmail, type RenderedEmail } from '@/lib/email/renderer';
import { getSesConfigStatus, sendSesEmail } from '@/lib/email/ses';
import {
  getEmailGlobalSettings,
  getEmailTemplate,
  recordEmailLog,
} from '@/lib/email/store';
import type { EmailDetailRow, EmailEventKey } from '@/lib/email/types';
import {
  fetchKeycloakUserEmailRecipient,
  fetchUserKeycloakGroups,
  getGroupMembersWithEmail,
  listKeycloakGroups,
  type KeycloakEmailRecipient,
} from '@/lib/keycloak';
import { getCrewRolesForUser } from '@/lib/crew';
import { normalizeGroupIdentifier, type PortalPermission } from '@/lib/permission-types';
import { getPermissionMappings, resolveUserPermissions } from '@/lib/permissions';
import { getPortalSettings } from '@/lib/settings';
import { isValidEmailAddress } from '@/lib/validation';

const SEND_CONCURRENCY = 5;

const STATUS_EMAIL_COLOR: Record<BudgetStatus, string> = {
  pending: '#e67700',
  approved: '#099268',
  rejected: '#e03131',
};

function getSafeSesErrorMessage(err: unknown): string {
  const errObj =
    err && typeof err === 'object' ? (err as { code?: unknown; responseCode?: unknown }) : null;
  const code = typeof errObj?.code === 'string' ? errObj.code : '';
  const responseCode = typeof errObj?.responseCode === 'number' ? errObj.responseCode : 0;

  switch (code) {
    case 'EAUTH':
      return 'AWS SES SMTP authentication failed (check SES_SMTP_USER and SES_SMTP_PASS).';
    case 'ETIMEDOUT':
    case 'ECONNECTION':
    case 'ESOCKET':
    case 'EDNS':
      return 'Could not connect to AWS SES SMTP server (check region/host, port, and firewall).';
    case 'EENVELOPE':
      return 'AWS SES rejected the sender or recipient address (verify SES identities / sandbox status).';
    case 'EMESSAGE':
      return 'AWS SES rejected the message payload.';
    default:
      break;
  }

  if (responseCode === 554 || responseCode === 550) {
    return 'AWS SES rejected the message (check verified sender/recipient identities or sandbox limits).';
  }
  if (responseCode === 454 || responseCode === 421) {
    return 'AWS SES temporarily throttled or deferred the connection.';
  }
  if (responseCode >= 500 && responseCode < 600) {
    return 'AWS SES SMTP permanently rejected the email (see server logs for details).';
  }
  if (responseCode >= 400 && responseCode < 500) {
    return 'AWS SES SMTP returned a temporary error (see server logs for details).';
  }

  return 'Failed to deliver email via AWS SES SMTP (see server logs for details).';
}

async function isEventDispatchEnabled(eventKey: EmailEventKey): Promise<boolean> {
  const sesStatus = getSesConfigStatus();
  if (!sesStatus.envEnabled) {
    return false;
  }
  const [globalSettings, template] = await Promise.all([
    getEmailGlobalSettings(),
    getEmailTemplate(eventKey),
  ]);
  return globalSettings.enabled && template.enabled;
}

/**
 * Resolves all members of Keycloak groups explicitly mapped to a portal permission.
 * Intentionally excludes the implicit `ADMIN_GROUP` super-admin fallback so super-admins
 * do not receive operational team notifications unless explicitly added to the mapped group.
 */
export async function resolvePermissionRecipients(
  permission: PortalPermission
): Promise<KeycloakEmailRecipient[]> {
  const mappings = await getPermissionMappings();
  const configuredGroups = mappings[permission] ?? [];
  if (configuredGroups.length === 0) {
    return [];
  }

  const allGroups = await listKeycloakGroups();
  if (!allGroups || allGroups.length === 0) {
    return [];
  }

  const matchedGroupIds = new Set<string>();
  for (const identifier of configuredGroups) {
    const normalized = normalizeGroupIdentifier(identifier);
    if (!normalized) continue;

    const exactPath = allGroups.find(
      (g) => normalizeGroupIdentifier(g.path) === normalized
    );
    if (exactPath) {
      matchedGroupIds.add(exactPath.id);
      continue;
    }

    const nameMatches = allGroups.filter((g) => g.name === normalized);
    if (nameMatches.length === 1) {
      matchedGroupIds.add(nameMatches[0].id);
    }
  }

  if (matchedGroupIds.size === 0) {
    return [];
  }

  const memberLists = await Promise.all(
    Array.from(matchedGroupIds).map((groupId) => getGroupMembersWithEmail(groupId))
  );

  const byUserId = new Map<string, KeycloakEmailRecipient>();
  const seenEmails = new Set<string>();

  for (const list of memberLists) {
    if (!list) continue;
    for (const member of list) {
      if (byUserId.has(member.id)) continue;
      const lowerEmail = member.email.trim().toLowerCase();
      if (lowerEmail && seenEmails.has(lowerEmail)) continue;
      byUserId.set(member.id, member);
      if (lowerEmail) {
        seenEmails.add(lowerEmail);
      }
    }
  }

  return Array.from(byUserId.values());
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (cursor < items.length) {
        const index = cursor++;
        await worker(items[index]);
      }
    }
  );
  await Promise.allSettled(runners);
}

interface DispatchEventPayload {
  eventKey: EmailEventKey;
  recipients: KeycloakEmailRecipient[];
  buildVariables: (recipient: KeycloakEmailRecipient, conventionName: string) => Record<string, string>;
  details: readonly EmailDetailRow[];
  targetType?: string;
  targetId?: string;
}

async function dispatchEmailEvent(payload: DispatchEventPayload): Promise<void> {
  try {
    const sesStatus = getSesConfigStatus();
    if (!sesStatus.envEnabled) {
      return;
    }

    const [globalSettings, template, portalSettings] = await Promise.all([
      getEmailGlobalSettings(),
      getEmailTemplate(payload.eventKey),
      getPortalSettings(),
    ]);

    if (!globalSettings.enabled || !template.enabled) {
      return;
    }

    if (payload.recipients.length === 0) {
      return;
    }

    const eventDef = getEmailEventDefinition(payload.eventKey);
    const conventionName = portalSettings.conventionName;

    if (!sesStatus.configured) {
      console.warn(
        `[Email] SES_ENABLED=true but SES credentials/config are incomplete; cannot send ${payload.eventKey}.`
      );
      await recordEmailLog({
        eventKey: payload.eventKey,
        status: 'failed',
        errorMessage: 'AWS SES is enabled but not fully configured in environment variables.',
        targetType: payload.targetType,
        targetId: payload.targetId,
      });
      return;
    }

    await runWithConcurrency(payload.recipients, SEND_CONCURRENCY, async (recipient) => {
      const variables = payload.buildVariables(recipient, conventionName);
      const rendered = renderEmail({
        conventionName,
        accentColor: eventDef.accentColor,
        subjectTemplate: template.subject,
        headlineTemplate: template.headline,
        bodyTemplate: template.body,
        variables,
        details: payload.details,
      });

      if (!recipient.enabled) {
        await recordEmailLog({
          eventKey: payload.eventKey,
          recipientEmail: recipient.email,
          recipientUserId: recipient.id,
          recipientUsername: recipient.username,
          subject: rendered.subject,
          status: 'skipped',
          skipReason: 'disabled_account',
          targetType: payload.targetType,
          targetId: payload.targetId,
        });
        return;
      }

      if (!recipient.email) {
        await recordEmailLog({
          eventKey: payload.eventKey,
          recipientUserId: recipient.id,
          recipientUsername: recipient.username,
          subject: rendered.subject,
          status: 'skipped',
          skipReason: 'missing_email',
          targetType: payload.targetType,
          targetId: payload.targetId,
        });
        return;
      }

      if (!isValidEmailAddress(recipient.email)) {
        await recordEmailLog({
          eventKey: payload.eventKey,
          recipientEmail: recipient.email,
          recipientUserId: recipient.id,
          recipientUsername: recipient.username,
          subject: rendered.subject,
          status: 'skipped',
          skipReason: 'invalid_email',
          targetType: payload.targetType,
          targetId: payload.targetId,
        });
        return;
      }

      if (!recipient.emailVerified) {
        await recordEmailLog({
          eventKey: payload.eventKey,
          recipientEmail: recipient.email,
          recipientUserId: recipient.id,
          recipientUsername: recipient.username,
          subject: rendered.subject,
          status: 'skipped',
          skipReason: 'unverified_email',
          targetType: payload.targetType,
          targetId: payload.targetId,
        });
        return;
      }

      try {
        const result = await sendSesEmail({
          to: recipient.email,
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
          senderNameOverride: globalSettings.senderName || undefined,
          replyToOverride: globalSettings.replyTo || undefined,
        });

        await recordEmailLog({
          eventKey: payload.eventKey,
          recipientEmail: recipient.email,
          recipientUserId: recipient.id,
          recipientUsername: recipient.username,
          subject: rendered.subject,
          status: 'sent',
          sesMessageId: result.messageId,
          targetType: payload.targetType,
          targetId: payload.targetId,
        });
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : 'Unknown SES send error';
        const safeMsg = getSafeSesErrorMessage(err);
        console.error(
          `[Email] Failed to send ${payload.eventKey} to user ${recipient.id}:`,
          rawMsg
        );
        await recordEmailLog({
          eventKey: payload.eventKey,
          recipientEmail: recipient.email,
          recipientUserId: recipient.id,
          recipientUsername: recipient.username,
          subject: rendered.subject,
          status: 'failed',
          errorMessage: safeMsg,
          targetType: payload.targetType,
          targetId: payload.targetId,
        });
      }
    });
  } catch (err) {
    console.error(
      `[Email] Unhandled dispatch failure for ${payload.eventKey}:`,
      (err as Error).message
    );
  }
}

function buildBudgetBaseVariables(
  budget: BudgetItem,
  conventionName: string,
  recipientName: string
): Record<string, string> {
  return {
    conventionName,
    recipientName,
    budgetName: budget.name,
    amount: formatEurFromCents(budget.amountCents),
    department: budget.departmentName,
    budgetYear: String(budget.budgetYear),
    priority: BUDGET_PRIORITY_META[budget.priority]?.label ?? budget.priority,
    status: BUDGET_STATUS_META[budget.status]?.label ?? budget.status,
    createdBy: budget.createdByUsername,
  };
}

/**
 * Dispatches `budget.created` notifications to all members of Keycloak groups
 * mapped to `budget.manage`.
 */
export async function sendBudgetCreatedEmails(budget: BudgetItem): Promise<void> {
  try {
    if (!(await isEventDispatchEnabled('budget.created'))) {
      return;
    }
    const recipients = await resolvePermissionRecipients('budget.manage');
    if (recipients.length === 0) {
      return;
    }

    const details: EmailDetailRow[] = [
      { label: 'Budget', value: budget.name },
      { label: 'Amount', value: formatEurFromCents(budget.amountCents), bold: true },
      { label: 'Department', value: budget.departmentName },
      { label: 'Budget Year', value: String(budget.budgetYear) },
      {
        label: 'Priority',
        value: BUDGET_PRIORITY_META[budget.priority]?.label ?? budget.priority,
        bold: true,
      },
      {
        label: 'Status',
        value: BUDGET_STATUS_META[budget.status]?.label ?? budget.status,
        bold: true,
        color: STATUS_EMAIL_COLOR[budget.status],
      },
      { label: 'Requested by', value: budget.createdByUsername },
      ...(budget.description ? [{ label: 'Description', value: budget.description }] : []),
    ];

    await dispatchEmailEvent({
      eventKey: 'budget.created',
      recipients,
      buildVariables: (recipient, conventionName) =>
        buildBudgetBaseVariables(budget, conventionName, recipient.displayName),
      details,
      targetType: 'budget',
      targetId: String(budget.id),
    });
  } catch (err) {
    console.error('[Email] sendBudgetCreatedEmails failed:', (err as Error).message);
  }
}

/**
 * Dispatches `budget.approved`, `budget.rejected`, or `budget.pending` to the budget creator.
 */
export async function sendBudgetStatusChangedEmail(params: {
  budget: BudgetItem;
  previousStatus: BudgetStatus;
  actorUsername: string;
}): Promise<void> {
  try {
    const { budget, previousStatus, actorUsername } = params;
    const creatorUserId = budget.createdByUserId;
    if (!creatorUserId) {
      return;
    }

    const eventKey: EmailEventKey =
      budget.status === 'approved'
        ? 'budget.approved'
        : budget.status === 'rejected'
        ? 'budget.rejected'
        : 'budget.pending';

    if (!(await isEventDispatchEnabled(eventKey))) {
      return;
    }

    // Re-verify that the requester still holds active portal permission for this budget
    // (offboarded crew accounts remain enabled in Keycloak as regular attendee accounts).
    const creatorGroups = await fetchUserKeycloakGroups(creatorUserId);
    const creatorPerms = creatorGroups ? await resolveUserPermissions(creatorGroups) : [];
    const hasBudgetManage = creatorPerms.includes('budget.manage');
    let hasDepartmentAccess = hasBudgetManage;
    if (
      !hasDepartmentAccess &&
      creatorPerms.includes('budget.request') &&
      budget.departmentId !== null
    ) {
      const roles = await getCrewRolesForUser(creatorUserId, { includeHidden: true });
      hasDepartmentAccess = roles.some((r) => r.departmentId === budget.departmentId);
    }
    if (!hasDepartmentAccess) {
      await recordEmailLog({
        eventKey,
        recipientUserId: creatorUserId,
        recipientUsername: budget.createdByUsername,
        status: 'skipped',
        skipReason: 'access_revoked',
        targetType: 'budget',
        targetId: String(budget.id),
      });
      return;
    }

    const recipient = await fetchKeycloakUserEmailRecipient(creatorUserId);
    if (!recipient) {
      await recordEmailLog({
        eventKey,
        recipientUserId: creatorUserId,
        recipientUsername: budget.createdByUsername,
        status: 'skipped',
        skipReason: 'user_not_found',
        targetType: 'budget',
        targetId: String(budget.id),
      });
      return;
    }

    const previousLabel = BUDGET_STATUS_META[previousStatus]?.label ?? previousStatus;
    const decidedBy = budget.decidedByUsername || actorUsername;
    const actorRowLabel = budget.status === 'pending' ? 'Updated by' : 'Decided by';

    const details: EmailDetailRow[] = [
      { label: 'Budget', value: budget.name },
      { label: 'Amount', value: formatEurFromCents(budget.amountCents), bold: true },
      { label: 'Department', value: budget.departmentName },
      { label: 'Budget Year', value: String(budget.budgetYear) },
      {
        label: 'Priority',
        value: BUDGET_PRIORITY_META[budget.priority]?.label ?? budget.priority,
        bold: true,
      },
      {
        label: 'Status',
        value: BUDGET_STATUS_META[budget.status]?.label ?? budget.status,
        bold: true,
        color: STATUS_EMAIL_COLOR[budget.status],
      },
      { label: 'Requested by', value: budget.createdByUsername },
      { label: actorRowLabel, value: decidedBy },
      ...(budget.accountingNote
        ? [{ label: 'Accounting Note', value: budget.accountingNote }]
        : []),
    ];

    await dispatchEmailEvent({
      eventKey,
      recipients: [recipient],
      buildVariables: (rec, conventionName) => ({
        ...buildBudgetBaseVariables(budget, conventionName, rec.displayName),
        previousStatus: previousLabel,
        decidedBy,
        accountingNote: budget.accountingNote ?? '',
      }),
      details,
      targetType: 'budget',
      targetId: String(budget.id),
    });
  } catch (err) {
    console.error('[Email] sendBudgetStatusChangedEmail failed:', (err as Error).message);
  }
}

export interface EmailTemplateDraft {
  subject: string;
  headline: string;
  body: string;
}

/**
 * Renders a live preview using sample data for the Admin UI.
 */
export async function renderAdminEmailPreview(params: {
  eventKey: EmailEventKey;
  draftOverride?: EmailTemplateDraft;
}): Promise<RenderedEmail> {
  const [portalSettings, savedTemplate] = await Promise.all([
    getPortalSettings(),
    params.draftOverride ? Promise.resolve(null) : getEmailTemplate(params.eventKey),
  ]);

  const eventDef = getEmailEventDefinition(params.eventKey);
  const subjectTemplate = params.draftOverride?.subject ?? savedTemplate?.subject ?? eventDef.defaults.subject;
  const headlineTemplate = params.draftOverride?.headline ?? savedTemplate?.headline ?? eventDef.defaults.headline;
  const bodyTemplate = params.draftOverride?.body ?? savedTemplate?.body ?? eventDef.defaults.body;

  const variables: Record<string, string> = {
    ...eventDef.sampleVariables,
    conventionName: portalSettings.conventionName,
  };

  return renderEmail({
    conventionName: portalSettings.conventionName,
    accentColor: eventDef.accentColor,
    subjectTemplate,
    headlineTemplate,
    bodyTemplate,
    variables,
    details: eventDef.sampleDetails,
  });
}

/**
 * Sends a test email strictly to the currently authenticated admin's verified Keycloak email.
 */
export async function sendAdminTestEmail(params: {
  eventKey: EmailEventKey;
  userId: string;
  draftOverride?: EmailTemplateDraft;
}): Promise<
  | { ok: true; recipientEmail: string; messageId: string | null }
  | { ok: false; status: number; error: string }
> {
  const sesStatus = getSesConfigStatus();
  if (!sesStatus.envEnabled) {
    return {
      ok: false,
      status: 400,
      error: 'Outgoing emails are disabled in the server environment (SES_ENABLED is not true).',
    };
  }
  if (!sesStatus.configured) {
    return {
      ok: false,
      status: 503,
      error: 'AWS SES SMTP is not fully configured (missing SES_REGION/SES_SMTP_HOST, SES_SMTP_USER, SES_SMTP_PASS, or SES_FROM_EMAIL).',
    };
  }

  const recipient = await fetchKeycloakUserEmailRecipient(params.userId);
  if (!recipient || !recipient.enabled) {
    return {
      ok: false,
      status: 400,
      error: 'Could not resolve an active Keycloak account for your session.',
    };
  }
  if (!recipient.email || !isValidEmailAddress(recipient.email)) {
    return {
      ok: false,
      status: 400,
      error: 'Your Keycloak account does not have a valid email address configured.',
    };
  }
  if (!recipient.emailVerified) {
    return {
      ok: false,
      status: 400,
      error: 'Your email address must be verified before receiving test emails.',
    };
  }

  const [globalSettings, rendered] = await Promise.all([
    getEmailGlobalSettings(),
    renderAdminEmailPreview({
      eventKey: params.eventKey,
      draftOverride: params.draftOverride,
    }),
  ]);

  const testSubject = `[TEST] ${rendered.subject}`;

  try {
    const result = await sendSesEmail({
      to: recipient.email,
      subject: testSubject,
      html: rendered.html,
      text: rendered.text,
      senderNameOverride: globalSettings.senderName || undefined,
      replyToOverride: globalSettings.replyTo || undefined,
    });

    await recordEmailLog({
      eventKey: params.eventKey,
      recipientEmail: recipient.email,
      recipientUserId: recipient.id,
      recipientUsername: recipient.username,
      subject: testSubject,
      status: 'sent',
      sesMessageId: result.messageId,
      targetType: 'email',
      targetId: params.eventKey,
      isTest: true,
    });

    return {
      ok: true,
      recipientEmail: recipient.email,
      messageId: result.messageId,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Unknown SES send error';
    const safeMsg = getSafeSesErrorMessage(err);
    console.error(`[Email] Failed to send test email for ${params.eventKey}:`, rawMsg);
    await recordEmailLog({
      eventKey: params.eventKey,
      recipientEmail: recipient.email,
      recipientUserId: recipient.id,
      recipientUsername: recipient.username,
      subject: testSubject,
      status: 'failed',
      errorMessage: safeMsg,
      targetType: 'email',
      targetId: params.eventKey,
      isTest: true,
    });

    return {
      ok: false,
      status: 502,
      error: safeMsg,
    };
  }
}
