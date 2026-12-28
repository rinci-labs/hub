/** The emails about accounts: password reset, email verification and invitations. */

export interface AuthEmail {
  subject: string;
  /** Shown beside the subject in an inbox. */
  preview: string;
  heading: string;
  paragraphs: string[];
  /** Facts to read at a glance. */
  details?: Array<{ label: string; value: string }>;
  action: { label: string; url: string };
  /** Under the card: what to do when the email was not expected. */
  note: string;
}

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ENTITIES[character]!);
}

const FONT = "font-family:Inter,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const TABLE = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';

// Mail apps that ignore this block keep the light look of the inline styles.
const STYLES = `
:root { color-scheme: light dark; supported-color-schemes: light dark; }
@media (prefers-color-scheme: dark) {
  .page { background: #0a0a0a !important; }
  .card { background: #121511 !important; border-color: #242824 !important; }
  .panel { background: #1a1e19 !important; }
  .ink { color: #f4f5f1 !important; }
  .soft { color: #a3a99f !important; }
  .button { background: #f4f5f1 !important; }
  .button a { color: #0a0a0a !important; }
}
@media (max-width: 480px) {
  .outer { padding: 24px 12px !important; }
  .card { padding: 24px 20px !important; }
}`;

/**
 * One layout for all of them, as HTML and as plain text. Every value is
 * escaped: names of people and tenants are typed by users. Built from tables,
 * because Outlook supports little else, and without images, because an install
 * may have a logo that mail apps cannot load.
 */
export function renderAuthEmail(appName: string, email: AuthEmail): { subject: string; body: string; html: string } {
  const { subject, preview, heading, paragraphs, details = [], action, note } = email;
  const url = escapeHtml(action.url);
  const rows = details
    .map(
      ({ label, value }) => `<tr>
<td class="soft" style="padding:6px 16px 6px 0;color:#5c625a;${FONT};font-size:14px;line-height:20px;vertical-align:top;white-space:nowrap">${escapeHtml(label)}</td>
<td class="ink" style="padding:6px 0;color:#0d0f0c;${FONT};font-size:14px;line-height:20px;font-weight:600;word-break:break-word">${escapeHtml(value)}</td>
</tr>`,
    )
    .join("\n");

  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><title>${escapeHtml(subject)}</title><style>${STYLES}</style></head>
<body class="page" style="margin:0;padding:0;background:#f4f5f2">
<div style="display:none;max-height:0;overflow:hidden">${escapeHtml(preview)}</div>
<table ${TABLE} width="100%" class="page" style="background:#f4f5f2"><tr><td align="center" class="outer" style="padding:40px 16px">
<table ${TABLE} width="100%" style="max-width:520px">
<tr><td class="ink" style="padding:0 4px 20px;color:#0d0f0c;${FONT};font-size:17px;line-height:24px;font-weight:700"><span style="color:#3f9d72">&#9632;</span>&nbsp; ${escapeHtml(appName)}</td></tr>
<tr><td class="card" style="padding:32px;background:#ffffff;border:1px solid #e2e5de;border-radius:16px">
<h1 class="ink" style="margin:0 0 16px;color:#0d0f0c;${FONT};font-size:22px;line-height:30px;font-weight:700;word-break:break-word">${escapeHtml(heading)}</h1>
${paragraphs.map((paragraph) => `<p class="ink" style="margin:0 0 12px;color:#0d0f0c;${FONT};font-size:16px;line-height:25px;word-break:break-word">${escapeHtml(paragraph)}</p>`).join("\n")}
${rows ? `<table ${TABLE} width="100%" class="panel" style="margin:20px 0 0;background:#f4f5f2;border-radius:10px"><tr><td style="padding:10px 16px"><table ${TABLE}>${rows}</table></td></tr></table>` : ""}
<table ${TABLE} style="margin:24px 0"><tr><td class="button" style="background:#0d0f0c;border-radius:10px"><a href="${url}" style="display:inline-block;padding:13px 24px;color:#ffffff;${FONT};font-size:16px;line-height:22px;font-weight:600;text-decoration:none">${escapeHtml(action.label)}</a></td></tr></table>
<p class="soft" style="margin:0;color:#5c625a;${FONT};font-size:13px;line-height:20px">Button not working? Copy this address into your browser:<br><span style="word-break:break-all">${url}</span></p>
</td></tr>
<tr><td class="soft" style="padding:20px 4px 0;color:#5c625a;${FONT};font-size:13px;line-height:20px">${escapeHtml(note)}</td></tr>
</table>
</td></tr></table>
</body>
</html>`;

  const body = [
    heading,
    ...paragraphs,
    ...(details.length ? [details.map(({ label, value }) => `${label}: ${value}`).join("\n")] : []),
    `${action.label}:\n${action.url}`,
    note,
  ].join("\n\n");

  return { subject, body, html };
}
