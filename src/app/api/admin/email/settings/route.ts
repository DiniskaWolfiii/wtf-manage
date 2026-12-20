import { NextResponse } from 'next/server';
import { recordAuditLog } from '@/lib/audit';
import { getSesConfigStatus } from '@/lib/email/ses';
import { getEmailGlobalSettings, updateEmailGlobalSettings } from '@/lib/email/store';
import { requireSessionPermission } from '@/lib/server-auth';
import { sanitizeEmailGlobalSettingsPayload } from '@/lib/validation';

export async function GET() {
  const authResult = await requireSessionPermission('admin.portal.manage');
  if (authResult instanceof NextResponse) {
    return authResult;
  }

  try {
    const settings = await getEmailGlobalSettings();
    const sesStatus = getSesConfigStatus();
    return NextResponse.json({ settings, sesStatus });
  } catch (err) {
    console.error('[API] GET /api/admin/email/settings failed:', (err as Error).message);
    return NextResponse.json({ error: 'Failed to load email settings' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const authResult = await requireSessionPermission('admin.portal.manage');
  if (authResult instanceof NextResponse) {
    return authResult;
  }

  try {
    const rawBody = await request.json().catch(() => null);
    const sanitized = sanitizeEmailGlobalSettingsPayload(rawBody);
    if (!sanitized) {
      return NextResponse.json(
        { error: 'Invalid email settings payload (check sender name and reply-to address)' },
        { status: 400 }
      );
    }

    const updated = await updateEmailGlobalSettings(sanitized);

    await recordAuditLog({
      category: 'admin',
      action: 'email.settings_updated',
      actorUserId: authResult.userId,
      actorUsername: authResult.username,
      targetType: 'email',
      targetId: 'emailSettings',
      targetLabel: 'Email Settings',
      summary: `Updated outgoing email settings (${updated.enabled ? 'enabled' : 'disabled'})`,
      metadata: {
        enabled: updated.enabled,
        hasSenderNameOverride: Boolean(updated.senderName),
        hasReplyToOverride: Boolean(updated.replyTo),
      },
    });

    return NextResponse.json({
      settings: updated,
      sesStatus: getSesConfigStatus(),
    });
  } catch (err) {
    console.error('[API] PUT /api/admin/email/settings failed:', (err as Error).message);
    return NextResponse.json({ error: 'Failed to save email settings' }, { status: 500 });
  }
}
