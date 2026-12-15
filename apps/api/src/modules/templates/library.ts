/**
 * Starter templates a tenant can copy and then edit. They are not stored:
 * GET /api/templates/library lists them and POST /api/templates/library/:key
 * copies one into the tenant.
 *
 * The HTML is table based with inline styles, 600px wide at most, with no
 * images, external CSS or scripts, so it renders in common mail clients. It
 * uses neutral colours and `{{ tenant.name }}`, not any one brand.
 */
import type { EmailTemplateVariable } from "../../db/schema";

export interface LibraryTemplate {
  key: string;
  name: string;
  description: string;
  subject: string;
  html: string;
  text: string;
  variables: EmailTemplateVariable[];
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MUTED = "#71717a";

function layout(preheader: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>{{ tenant.name }}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f5;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f4f4f5;">
<tr>
<td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background-color:#ffffff;border:1px solid #e4e4e7;border-radius:8px;">
<tr>
<td style="padding:28px 32px 0 32px;font-family:${FONT};font-size:15px;font-weight:600;color:#18181b;">{{ tenant.name }}</td>
</tr>
<tr>
<td style="padding:20px 32px 32px 32px;font-family:${FONT};font-size:16px;line-height:24px;color:#27272a;">
${body}
</td>
</tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">
<tr>
<td style="padding:16px 32px;font-family:${FONT};font-size:12px;line-height:18px;color:${MUTED};text-align:center;">Sent by {{ tenant.name }} to {{ email.to }}.</td>
</tr>
</table>
</td>
</tr>
</table>
</body>
</html>
`;
}

function heading(text: string): string {
  return `<h1 style="margin:0 0 16px 0;font-family:${FONT};font-size:22px;line-height:30px;font-weight:600;color:#18181b;">${text}</h1>`;
}

function paragraph(text: string): string {
  return `<p style="margin:0 0 16px 0;">${text}</p>`;
}

function small(text: string): string {
  return `<p style="margin:16px 0 0 0;font-size:13px;line-height:20px;color:${MUTED};">${text}</p>`;
}

function button(href: string, label: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px 0;">
<tr>
<td style="border-radius:6px;background-color:#18181b;">
<a href="${href}" style="display:inline-block;padding:12px 24px;font-family:${FONT};font-size:16px;font-weight:600;line-height:20px;color:#ffffff;text-decoration:none;border-radius:6px;">${label}</a>
</td>
</tr>
</table>`;
}

function linkFallback(href: string): string {
  return small(`If the button does not work, copy this address into your browser:<br><a href="${href}" style="color:#18181b;word-break:break-all;">${href}</a>`);
}

function code(value: string): string {
  return `<p style="margin:8px 0 24px 0;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:28px;line-height:36px;font-weight:600;letter-spacing:6px;color:#18181b;">${value}</p>`;
}

const v = (name: string, required: boolean, sample: string, description?: string): EmailTemplateVariable => ({
  name,
  required,
  sample,
  ...(description ? { description } : {}),
});

export const TEMPLATE_LIBRARY: LibraryTemplate[] = [
  {
    key: "welcome",
    name: "Welcome",
    description: "Greets a new user after sign-up, with a button to get started.",
    subject: "Welcome to {{ tenant.name }}",
    html: layout(
      "Your account is ready.",
      [
        heading("Welcome, {{ name }}"),
        paragraph("Your account at {{ tenant.name }} is ready. You can sign in and start right away."),
        button("{{ action_url }}", "Get started"),
        small("If you did not create this account, you can ignore this email."),
      ].join("\n"),
    ),
    text: `Welcome, {{ name }}

Your account at {{ tenant.name }} is ready. You can sign in and start right away.

Get started: {{ action_url }}

If you did not create this account, you can ignore this email.`,
    variables: [
      v("name", true, "Ada", "The user's name."),
      v("action_url", true, "https://example.com/start", "Where the button goes."),
    ],
  },
  {
    key: "verify-email",
    name: "Verify email address",
    description: "Asks the user to confirm their email address with a link.",
    subject: "Confirm your email address",
    html: layout(
      "Confirm your email address.",
      [
        heading("Confirm your email address"),
        paragraph("Hi {{ name }}, please confirm that {{ email.to }} is your email address."),
        button("{{ verify_url }}", "Confirm email"),
        paragraph("This link expires in {{ expires_in }}."),
        linkFallback("{{ verify_url }}"),
      ].join("\n"),
    ),
    text: `Hi {{ name }},

Please confirm that {{ email.to }} is your email address:
{{ verify_url }}

This link expires in {{ expires_in }}.`,
    variables: [
      v("name", false, "Ada"),
      v("verify_url", true, "https://example.com/verify?token=abc123", "The confirmation link."),
      v("expires_in", false, "24 hours"),
    ],
  },
  {
    key: "password-reset",
    name: "Password reset",
    description: "Sends a link to choose a new password.",
    subject: "Reset your password",
    html: layout(
      "A link to choose a new password.",
      [
        heading("Reset your password"),
        paragraph("Someone asked to reset the password for your {{ tenant.name }} account. Use the button to choose a new one."),
        button("{{ reset_url }}", "Choose a new password"),
        paragraph("This link expires in {{ expires_in }}. If you did not ask for this, ignore this email. Your password stays the same."),
        linkFallback("{{ reset_url }}"),
      ].join("\n"),
    ),
    text: `Reset your password

Someone asked to reset the password for your {{ tenant.name }} account. Open this link to choose a new one:
{{ reset_url }}

This link expires in {{ expires_in }}. If you did not ask for this, ignore this email. Your password stays the same.`,
    variables: [
      v("reset_url", true, "https://example.com/reset?token=abc123", "The reset link."),
      v("expires_in", false, "1 hour"),
    ],
  },
  {
    key: "sign-in-code",
    name: "Sign-in code",
    description: "A one-time code to sign in or confirm an action.",
    subject: "Your sign-in code: {{ code }}",
    html: layout(
      "Your one-time code.",
      [
        heading("Your sign-in code"),
        paragraph("Enter this code to sign in to {{ tenant.name }}:"),
        code("{{ code }}"),
        paragraph("The code expires in {{ expires_in }}. Do not share it with anyone."),
        small("If you did not try to sign in, you can ignore this email."),
      ].join("\n"),
    ),
    text: `Your sign-in code for {{ tenant.name }}: {{ code }}

The code expires in {{ expires_in }}. Do not share it with anyone.

If you did not try to sign in, you can ignore this email.`,
    variables: [
      v("code", true, "482913", "The one-time code."),
      v("expires_in", false, "10 minutes"),
    ],
  },
  {
    key: "magic-link",
    name: "Magic link",
    description: "A one-click sign-in link, no password needed.",
    subject: "Sign in to {{ tenant.name }}",
    html: layout(
      "Your sign-in link.",
      [
        heading("Sign in to {{ tenant.name }}"),
        paragraph("Use the button to sign in. The link works once and expires in {{ expires_in }}."),
        button("{{ sign_in_url }}", "Sign in"),
        linkFallback("{{ sign_in_url }}"),
        small("If you did not ask for this link, you can ignore this email."),
      ].join("\n"),
    ),
    text: `Sign in to {{ tenant.name }}

Open this link to sign in. It works once and expires in {{ expires_in }}:
{{ sign_in_url }}

If you did not ask for this link, you can ignore this email.`,
    variables: [
      v("sign_in_url", true, "https://example.com/magic?token=abc123", "The sign-in link."),
      v("expires_in", false, "15 minutes"),
    ],
  },
  {
    key: "invitation",
    name: "Invitation",
    description: "Invites someone to join a team or workspace.",
    subject: "{{ inviter_name }} invited you to {{ team_name }}",
    html: layout(
      "You have an invitation.",
      [
        heading("You are invited to {{ team_name }}"),
        paragraph("{{ inviter_name }} invited you to join {{ team_name }} on {{ tenant.name }}."),
        button("{{ accept_url }}", "Accept invitation"),
        paragraph("The invitation expires in {{ expires_in }}."),
        linkFallback("{{ accept_url }}"),
      ].join("\n"),
    ),
    text: `{{ inviter_name }} invited you to join {{ team_name }} on {{ tenant.name }}.

Accept the invitation: {{ accept_url }}

The invitation expires in {{ expires_in }}.`,
    variables: [
      v("inviter_name", true, "Grace"),
      v("team_name", true, "Acme Support"),
      v("accept_url", true, "https://example.com/invite/abc123", "The accept link."),
      v("expires_in", false, "7 days"),
    ],
  },
  {
    key: "receipt",
    name: "Receipt",
    description: "A payment receipt. Line items come as ready-made table rows in items_html.",
    subject: "Receipt {{ receipt_number }} from {{ tenant.name }}",
    html: layout(
      "Thank you for your payment.",
      [
        heading("Thank you for your payment"),
        paragraph("Hi {{ name }}, this is your receipt for {{ receipt_number }}, paid on {{ paid_on }}."),
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 16px 0;border-collapse:collapse;font-family:${FONT};font-size:15px;line-height:22px;color:#27272a;">
<tr>
<th align="left" style="padding:8px 0;border-bottom:1px solid #e4e4e7;font-weight:600;">Item</th>
<th align="right" style="padding:8px 0;border-bottom:1px solid #e4e4e7;font-weight:600;">Amount</th>
</tr>
{{{ items_html }}}
<tr>
<td style="padding:12px 0 0 0;font-weight:600;">Total</td>
<td align="right" style="padding:12px 0 0 0;font-weight:600;">{{ total }}</td>
</tr>
</table>`,
        small("Questions about this payment? Reply to this email."),
      ].join("\n"),
    ),
    text: `Hi {{ name }},

This is your receipt for {{ receipt_number }}, paid on {{ paid_on }}.

{{ items_text }}
Total: {{ total }}

Questions about this payment? Reply to this email.`,
    variables: [
      v("name", false, "Ada"),
      v("receipt_number", true, "R-2026-0042"),
      v("paid_on", true, "2026-12-15"),
      v(
        "items_html",
        true,
        '<tr><td style="padding:8px 0;border-bottom:1px solid #e4e4e7;">Pro plan, monthly</td><td align="right" style="padding:8px 0;border-bottom:1px solid #e4e4e7;">$20.00</td></tr>',
        "Table rows (<tr> with two <td>) for the line items. Inserted without escaping: build it on your server and escape the item names.",
      ),
      v("items_text", false, "Pro plan, monthly: $20.00", "The line items for the plain-text version, one per line."),
      v("total", true, "$20.00"),
    ],
  },
  {
    key: "notification",
    name: "Notification",
    description: "A short message about something that happened, and a button that links to it.",
    subject: "{{ title }}",
    html: layout(
      "{{ title }}",
      [
        heading("{{ title }}"),
        paragraph("{{ message }}"),
        button("{{ action_url }}", "{{ action_label }}"),
      ].join("\n"),
    ),
    text: `{{ title }}

{{ message }}

{{ action_label }}: {{ action_url }}`,
    variables: [
      v("title", true, "Your export is ready"),
      v("message", true, "The export you started is finished and ready to download."),
      v("action_label", true, "Open"),
      v("action_url", true, "https://example.com/exports/42"),
    ],
  },
  {
    key: "announcement",
    name: "Announcement",
    description: "News or an update for your users, with a headline, a body and a link.",
    subject: "{{ headline }}",
    html: layout(
      "{{ headline }}",
      [
        heading("{{ headline }}"),
        paragraph("{{ body }}"),
        button("{{ action_url }}", "{{ action_label }}"),
        small("You get this email because you have an account at {{ tenant.name }}."),
      ].join("\n"),
    ),
    text: `{{ headline }}

{{ body }}

{{ action_label }}: {{ action_url }}

You get this email because you have an account at {{ tenant.name }}.`,
    variables: [
      v("headline", true, "Something new in your dashboard"),
      v("body", true, "Reports now update every hour, and you can share them with a link."),
      v("action_label", true, "Read more"),
      v("action_url", true, "https://example.com/changelog"),
    ],
  },
];

export function libraryTemplate(key: string): LibraryTemplate | undefined {
  return TEMPLATE_LIBRARY.find((template) => template.key === key);
}
