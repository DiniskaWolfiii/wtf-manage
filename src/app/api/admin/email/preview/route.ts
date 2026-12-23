import { NextResponse } from 'next/server';
import { renderAdminEmailPreview } from '@/lib/email/dispatcher';
import { isValidEmailEventKey } from '@/lib/email/events';
import { requireSessionPermission } from '@/lib/server-auth';
import { sanitizeEmailTemplatePayload } from '@/lib/validation';

/**
 * Read-only server-side email renderer for live preview in the Admin Panel.
 * Does not persist state or dispatch emails.
 */
export async function POST(request: Request) {
  const authResult = await requireSessionPermission('admin.portal.manage');
  if (authResult instanceof NextResponse) {
    return authResult;
  }

  try {
    const rawBody = await request.json().catch(() => null);
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      return NextResponse.json({ error: 'Invalid preview request' }, { status: 400 });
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
          { error: 'Invalid template draft fields for preview' },
          { status: 400 }
        );
      }
      draftOverride = {
        subject: sanitized.subject,
        headline: sanitized.headline,
        body: sanitized.body,
      };
    }

    const rendered = await renderAdminEmailPreview({ eventKey, draftOverride });
    return NextResponse.json(rendered);
  } catch (err) {
    console.error('[API] POST /api/admin/email/preview failed:', (err as Error).message);
    return NextResponse.json({ error: 'Failed to render email preview' }, { status: 500 });
  }
}
