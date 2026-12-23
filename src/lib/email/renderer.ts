import type { EmailDetailRow } from '@/lib/email/types';

const SAFE_HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

/**
 * Escapes HTML special characters to prevent HTML/XSS injection in rendered emails.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Strips CR/LF and ASCII control characters to prevent email header injection.
 */
export function sanitizeEmailHeaderValue(value: string, maxLength = 255): string {
  return value
    .replace(/[\r\n\t\x00-\x1F\x7F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

/**
 * Replaces whitelisted `{{placeholder}}` tokens with provided values.
 * Only keys present in `variables` are replaced; unknown placeholders remain untouched.
 */
export function interpolateTemplate(
  template: string,
  variables: Record<string, string>
): string {
  return template.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (match, key: string) => {
    if (Object.prototype.hasOwnProperty.call(variables, key)) {
      return variables[key] ?? '';
    }
    return match;
  });
}

function renderFormattedBodyHtml(interpolatedBody: string): string {
  const normalized = interpolatedBody.replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return '';
  }

  return normalized
    .split(/\n{2,}/)
    .map((paragraph) => {
      const escaped = escapeHtml(paragraph)
        .replace(
          /\*\*([^*\n]+)\*\*/g,
          '<strong style="color:#111827;font-weight:600;">$1</strong>'
        )
        .replace(/\n/g, '<br/>');
      return `<p style="margin:0 0 12px 0;font-size:14px;line-height:1.6;color:#374151;">${escaped}</p>`;
    })
    .join('');
}

function renderFormattedBodyPlaintext(interpolatedBody: string): string {
  return interpolatedBody
    .replace(/\r\n/g, '\n')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .trim();
}

function renderDetailTableHtml(rows: readonly EmailDetailRow[]): string {
  const visibleRows = rows.filter((r) => r.value.trim().length > 0);
  if (visibleRows.length === 0) {
    return '';
  }

  const rowsHtml = visibleRows
    .map((row, idx) => {
      const borderStyle = idx < visibleRows.length - 1 ? 'border-bottom:1px solid #eef0f3;' : '';
      const safeColor =
        row.color && SAFE_HEX_COLOR_REGEX.test(row.color) ? row.color : '#111827';
      const fontWeight = row.bold ? '700' : '400';
      const escapedValue = escapeHtml(row.value).replace(/\r?\n/g, '<br/>');

      return `
        <tr>
          <td style="padding:9px 14px;font-size:12px;color:#6b7280;background-color:#f9fafb;width:36%;font-weight:600;vertical-align:top;${borderStyle}">
            ${escapeHtml(row.label)}
          </td>
          <td style="padding:9px 14px;font-size:13px;color:${safeColor};background-color:#ffffff;font-weight:${fontWeight};vertical-align:top;line-height:1.5;word-break:break-word;${borderStyle}">
            ${escapedValue}
          </td>
        </tr>`;
    })
    .join('');

  return `
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="margin:18px 0 4px 0;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;border-collapse:separate;">
      ${rowsHtml}
    </table>`;
}

export interface RenderEmailInput {
  conventionName: string;
  accentColor: string;
  subjectTemplate: string;
  headlineTemplate: string;
  bodyTemplate: string;
  variables: Record<string, string>;
  details?: readonly EmailDetailRow[];
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

/**
 * Renders the WinterFur Classic email layout (dark header + accent bar, white card,
 * editable headline & body, structured key-value detail table) plus plaintext fallback.
 */
export function renderEmail(input: RenderEmailInput): RenderedEmail {
  const safeAccent = SAFE_HEX_COLOR_REGEX.test(input.accentColor)
    ? input.accentColor
    : '#15aabf';

  const conventionName = input.conventionName.trim() || 'WinterFur Manage';
  const subject = sanitizeEmailHeaderValue(
    interpolateTemplate(input.subjectTemplate, input.variables),
    255
  );
  const headline = interpolateTemplate(input.headlineTemplate, input.variables).trim();
  const interpolatedBody = interpolateTemplate(input.bodyTemplate, input.variables);

  const bodyHtml = renderFormattedBodyHtml(interpolatedBody);
  const detailsHtml = input.details ? renderDetailTableHtml(input.details) : '';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f6f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="background-color:#f4f6f8;padding:28px 16px;">
    <tr>
      <td align="center">
        <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="max-width:600px;background-color:#ffffff;border-radius:10px;border:1px solid #dde3ea;overflow:hidden;border-collapse:separate;">
          <tr>
            <td style="background-color:#141517;padding:22px 28px;border-bottom:3px solid ${safeAccent};">
              <table width="100%" cellpadding="0" cellspacing="0" role="presentation">
                <tr>
                  <td style="vertical-align:middle;font-size:16px;font-weight:700;color:#ffffff;letter-spacing:-0.01em;">
                    ${escapeHtml(conventionName)}
                  </td>
                  <td style="text-align:right;vertical-align:middle;font-size:11px;color:#909296;text-transform:uppercase;letter-spacing:0.06em;">
                    MANAGE PORTAL
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:26px 28px 24px 28px;background-color:#ffffff;">
              ${
                headline
                  ? `<h2 style="margin:0 0 12px 0;font-size:19px;line-height:1.3;font-weight:700;color:#0f172a;letter-spacing:-0.01em;">${escapeHtml(headline)}</h2>`
                  : ''
              }
              ${bodyHtml}
              ${detailsHtml}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const plainLines: string[] = [
    `${conventionName.toUpperCase()} — MANAGE PORTAL`,
    '========================================',
    '',
  ];
  if (headline) {
    plainLines.push(headline, '');
  }
  const plainBody = renderFormattedBodyPlaintext(interpolatedBody);
  if (plainBody) {
    plainLines.push(plainBody, '');
  }
  const visibleDetails = (input.details ?? []).filter((r) => r.value.trim().length > 0);
  if (visibleDetails.length > 0) {
    plainLines.push('--- Details ---');
    for (const row of visibleDetails) {
      plainLines.push(`${row.label}: ${row.value}`);
    }
  }

  return {
    subject: subject || `${conventionName} Notification`,
    html,
    text: plainLines.join('\n').trim(),
  };
}
