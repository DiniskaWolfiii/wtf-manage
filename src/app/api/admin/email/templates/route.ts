import { NextResponse } from 'next/server';
import { EMAIL_EVENT_CATEGORIES, EMAIL_EVENT_DEFINITIONS } from '@/lib/email/events';
import { listEmailTemplates } from '@/lib/email/store';
import { requireSessionPermission } from '@/lib/server-auth';
import { getPortalSettings } from '@/lib/settings';

export async function GET() {
  const authResult = await requireSessionPermission('admin.portal.manage');
  if (authResult instanceof NextResponse) {
    return authResult;
  }

  try {
    const [templates, portalSettings] = await Promise.all([
      listEmailTemplates(),
      getPortalSettings(),
    ]);

    const events = EMAIL_EVENT_DEFINITIONS.map((def) => ({
      key: def.key,
      category: def.category,
      label: def.label,
      description: def.description,
      recipientSummary: def.recipientSummary,
      accentColor: def.accentColor,
      placeholders: def.placeholders,
      defaults: def.defaults,
    }));

    return NextResponse.json({
      categories: EMAIL_EVENT_CATEGORIES,
      events,
      templates,
      conventionName: portalSettings.conventionName,
    });
  } catch (err) {
    console.error('[API] GET /api/admin/email/templates failed:', (err as Error).message);
    return NextResponse.json({ error: 'Failed to load email templates' }, { status: 500 });
  }
}
