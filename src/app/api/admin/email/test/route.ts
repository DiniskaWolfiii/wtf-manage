import { NextResponse } from 'next/server';
import { recordAuditLog } from '@/lib/audit';
import { sendAdminTestEmail } from '@/lib/email/dispatcher';
import { getEmailEventDefinition, isValidEmailEventKey } from '@/lib/email/events';
import { tryAcquireTestEmailSlot } from '@/lib/email/test-cooldown';
import { requireSessionPermission } from '@/lib/server-auth';
import { sanitizeEmailTemplatePayload } from '@/lib/validation';

export async function POST(request: Request) {
  const authResult = await requireSessionPermission('admin.portal.manage');
  if (authResult instanceof NextResponse) {
    return authResult;
  }

  try {
    const rawBody = await request.json().catch(() => null);
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      return NextResponse.json({ error: 'Invalid test email request' }, { status: 400 });
    }

    const input = rawBody as Record<string, unknown>;
    const eventKey = typeof input.eventKey === 'string' ? input.eventKey : '';
    if (!isValidEmailEventKey(eventKey)) {
      return NextResponse.json({ error: 'Unknown email event key' }, { status: 400 });
    }

    let draftOverride: { subject: string; headline: string; body: string } | undefined;
    if (input.subject !== undefined || input.headline !== undefined || input.body !== undefined) {
      const sanitized = sanitizeEmailTemplatePayload(input, { requireEnabled: false });
      if (!sanitized) {
        return NextResponse.json(
          { error: 'Invalid template draft fields' },
          { status: 400 }
        );
      }
      draftOverride = {
        subject: sanitized.subject,
        headline: sanitized.headline,
        body: sanitized.body,
      };
    }

    const retryAfterSec = tryAcquireTestEmailSlot(authResult.userId);
    if (retryAfterSec > 0) {
      return NextResponse.json(
        {
          error: `Please wait ${retryAfterSec}s before sending another test email.`,
          retryAfterSec,
        },
        {
          status: 429,
          headers: { 'Retry-After': String(retryAfterSec) },
        }
      );
    }

    const result = await sendAdminTestEmail({
      eventKey,
      userId: authResult.userId,
      draftOverride,
    });

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    const eventDef = getEmailEventDefinition(eventKey);
    await recordAuditLog({
      category: 'admin',
      action: 'email.test_sent',
      actorUserId: authResult.userId,
      actorUsername: authResult.username,
      targetType: 'email',
      targetId: eventKey,
      targetLabel: eventDef.label,
      summary: `Sent test email for "${eventDef.label}" to own verified address`,
      metadata: {
        eventKey,
        messageId: result.messageId,
      },
    });

    return NextResponse.json({
      ok: true,
      recipientEmail: result.recipientEmail,
      messageId: result.messageId,
    });
  } catch (err) {
    console.error('[API] POST /api/admin/email/test failed:', (err as Error).message);
    return NextResponse.json({ error: 'Failed to send test email' }, { status: 500 });
  }
}
