import { NextResponse } from 'next/server';
import { recordAuditLog } from '@/lib/audit';
import { getEmailEventDefinition, isValidEmailEventKey } from '@/lib/email/events';
import { resetEmailTemplate, upsertEmailTemplate } from '@/lib/email/store';
import { requireSessionPermission } from '@/lib/server-auth';
import { sanitizeEmailTemplatePayload } from '@/lib/validation';

export async function PUT(
  request: Request,
  context: { params: Promise<{ eventKey: string }> }
) {
  const authResult = await requireSessionPermission('admin.portal.manage');
  if (authResult instanceof NextResponse) {
    return authResult;
  }

  const { eventKey } = await context.params;
  if (!isValidEmailEventKey(eventKey)) {
    return NextResponse.json({ error: 'Unknown email event key' }, { status: 404 });
  }

  try {
    const rawBody = await request.json().catch(() => null);
    const sanitized = sanitizeEmailTemplatePayload(rawBody, { requireEnabled: true });
    if (!sanitized || sanitized.enabled === undefined) {
      return NextResponse.json(
        { error: 'Invalid template payload (subject and message body are required)' },
        { status: 400 }
      );
    }

    const updated = await upsertEmailTemplate({
      eventKey,
      enabled: sanitized.enabled,
      subject: sanitized.subject,
      headline: sanitized.headline,
      body: sanitized.body,
      actorUserId: authResult.userId,
      actorUsername: authResult.username,
    });

    const eventDef = getEmailEventDefinition(eventKey);
    await recordAuditLog({
      category: 'admin',
      action: 'email.template_updated',
      actorUserId: authResult.userId,
      actorUsername: authResult.username,
      targetType: 'email',
      targetId: eventKey,
      targetLabel: eventDef.label,
      summary: `Updated email template "${eventDef.label}" (${updated.enabled ? 'enabled' : 'disabled'})`,
      metadata: {
        eventKey,
        enabled: updated.enabled,
        subject: updated.subject,
      },
    });

    return NextResponse.json({ template: updated });
  } catch (err) {
    console.error(`[API] PUT /api/admin/email/templates/${eventKey} failed:`, (err as Error).message);
    return NextResponse.json({ error: 'Failed to save email template' }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ eventKey: string }> }
) {
  const authResult = await requireSessionPermission('admin.portal.manage');
  if (authResult instanceof NextResponse) {
    return authResult;
  }

  const { eventKey } = await context.params;
  if (!isValidEmailEventKey(eventKey)) {
    return NextResponse.json({ error: 'Unknown email event key' }, { status: 404 });
  }

  try {
    const reset = await resetEmailTemplate(eventKey);
    const eventDef = getEmailEventDefinition(eventKey);

    await recordAuditLog({
      category: 'admin',
      action: 'email.template_reset',
      actorUserId: authResult.userId,
      actorUsername: authResult.username,
      targetType: 'email',
      targetId: eventKey,
      targetLabel: eventDef.label,
      summary: `Reset email template "${eventDef.label}" to defaults`,
      metadata: { eventKey },
    });

    return NextResponse.json({ template: reset });
  } catch (err) {
    console.error(`[API] DELETE /api/admin/email/templates/${eventKey} failed:`, (err as Error).message);
    return NextResponse.json({ error: 'Failed to reset email template' }, { status: 500 });
  }
}
