import { NextResponse } from 'next/server';
import { isValidEmailEventKey } from '@/lib/email/events';
import { queryEmailLogs } from '@/lib/email/store';
import type { EmailLogStatus } from '@/lib/email/types';
import { requireSessionPermission } from '@/lib/server-auth';

const VALID_LOG_STATUSES = new Set<EmailLogStatus>(['sent', 'failed', 'skipped']);

function parsePositiveInt(raw: string | null, fallback: number): number {
  if (!raw || !/^\d+$/.test(raw)) return fallback;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export async function GET(request: Request) {
  const authResult = await requireSessionPermission('admin.portal.manage');
  if (authResult instanceof NextResponse) {
    return authResult;
  }

  try {
    const { searchParams } = new URL(request.url);
    const rawEventKey = searchParams.get('eventKey');
    const eventKey =
      rawEventKey && rawEventKey !== 'all' && isValidEmailEventKey(rawEventKey)
        ? rawEventKey
        : null;

    const rawStatus = searchParams.get('status');
    const status =
      rawStatus && rawStatus !== 'all' && VALID_LOG_STATUSES.has(rawStatus as EmailLogStatus)
        ? (rawStatus as EmailLogStatus)
        : null;

    const q = searchParams.get('q')?.trim().slice(0, 120) || null;
    const page = parsePositiveInt(searchParams.get('page'), 1);
    const pageSize = Math.min(100, parsePositiveInt(searchParams.get('pageSize'), 25));

    const result = await queryEmailLogs({
      eventKey,
      status,
      q,
      page,
      pageSize,
    });

    return NextResponse.json(result);
  } catch (err) {
    console.error('[API] GET /api/admin/email/logs failed:', (err as Error).message);
    return NextResponse.json({ error: 'Failed to load email delivery logs' }, { status: 500 });
  }
}
