import type { TenantProvider } from "../api";

/**
 * Presets for the "Service" choice in Add email provider. A preset only
 * prefills the form: every field stays editable, and nothing here is sent to
 * the API as such.
 *
 * Hosts, ports and username rules were checked on 2026-12-11 against each
 * provider's own documentation pages (see docs/email.md for the links), with
 * these exceptions, which were NOT verified: the Mailgun username format, the
 * Brevo host (seen only in a code example), and the Zoho regional hosts other
 * than smtp.zoho.com and smtppro.zoho.com. The `hint` lines that name menus
 * in a provider console were not verified either. Providers change these values;
 * check their docs when a preset stops working.
 */

export type ProviderType = TenantProvider["type"];
export type TlsMode = NonNullable<TenantProvider["config"]["tls"]>;

export const providerTypeLabel: Record<ProviderType, string> = {
  smtp: "SMTP",
  zoho: "Zoho SMTP",
  resend: "Resend",
  ses: "Amazon SES (API)",
  acs: "Azure Communication Services (API)",
};

export interface PresetRegion {
  value: string;
  label: string;
  /** SMTP host for this region. */
  host: string;
}

export interface EmailPreset {
  id: string;
  /** Shown in the Service select. */
  label: string;
  type: ProviderType;
  /** Suggested provider name. */
  name: string;
  /** One line: where to find the credentials. */
  hint: string;
  host?: string;
  port?: number;
  tls?: TlsMode;
  /** Prefilled SMTP username, when it is fixed (SendGrid). */
  user?: string;
  userLabel?: string;
  userHint?: string;
  userPlaceholder?: string;
  secretLabel?: string;
  secretHint?: string;
  /** A region select that sets the host. The first entry is the default. */
  regions?: PresetRegion[];
  regionLabel?: string;
}

// AWS regions with an SES SMTP endpoint. Regions without one (for example
// af-south-1, eu-south-1, eu-central-2, me-south-1) are left out.
const sesSmtpRegions: PresetRegion[] = [
  "us-east-1",
  "us-east-2",
  "us-west-2",
  "ca-central-1",
  "eu-west-1",
  "eu-west-2",
  "eu-central-1",
  "eu-north-1",
  "ap-south-1",
  "ap-southeast-1",
  "ap-southeast-2",
  "ap-northeast-1",
  "sa-east-1",
].map((region) => ({ value: region, label: region, host: `email-smtp.${region}.amazonaws.com` }));

export const EMAIL_PRESETS: EmailPreset[] = [
  {
    id: "ses-api",
    label: "Amazon SES (API)",
    type: "ses",
    name: "amazon-ses",
    hint: "Create an access key for an IAM user allowed to call ses:SendEmail, in the region of your verified identity.",
  },
  {
    id: "acs",
    label: "Azure Communication Services (API)",
    type: "acs",
    name: "azure-acs",
    hint: "Open your Communication Services resource, then Keys. Paste the connection string.",
  },
  {
    id: "resend",
    label: "Resend",
    type: "resend",
    name: "resend",
    hint: "Create an API key under API Keys in Resend. Verify your sending domain there first.",
    secretLabel: "Resend API key",
  },
  {
    id: "ses-smtp",
    label: "Amazon SES (SMTP)",
    type: "smtp",
    name: "amazon-ses-smtp",
    hint: "Create SMTP credentials in the SES console under SMTP settings. They are not your AWS access key.",
    port: 587,
    tls: "starttls",
    regions: sesSmtpRegions,
    regionLabel: "AWS region",
    userHint: "The SMTP username from SES.",
    secretLabel: "SMTP password",
    secretHint: "The SMTP password from SES. It is different from the secret access key.",
  },
  {
    id: "sendgrid",
    label: "SendGrid",
    type: "smtp",
    name: "sendgrid",
    hint: "Create an API key with Mail Send permission in SendGrid under Settings, API Keys.",
    host: "smtp.sendgrid.net",
    port: 587,
    tls: "starttls",
    user: "apikey",
    userHint: "Always the word apikey.",
    secretLabel: "SendGrid API key",
  },
  {
    id: "mailgun",
    label: "Mailgun",
    type: "smtp",
    name: "mailgun",
    hint: "Find SMTP credentials in Mailgun under Sending, Domain settings, SMTP credentials.",
    port: 587,
    tls: "starttls",
    regions: [
      { value: "us", label: "US", host: "smtp.mailgun.org" },
      { value: "eu", label: "EU", host: "smtp.eu.mailgun.org" },
    ],
    regionLabel: "Mailgun region",
    userHint: "The SMTP login of your domain, often postmaster@your-domain.",
    userPlaceholder: "postmaster@mg.your-domain.com",
    secretLabel: "SMTP password",
  },
  {
    id: "postmark",
    label: "Postmark",
    type: "smtp",
    name: "postmark",
    hint: "Copy the Server API token from your Postmark server, under API Tokens.",
    host: "smtp.postmarkapp.com",
    port: 587,
    tls: "starttls",
    userLabel: "Server API token",
    userHint: "Postmark uses the Server API token as the username.",
    secretLabel: "Server API token",
    secretHint: "The same Server API token again.",
  },
  {
    id: "brevo",
    label: "Brevo",
    type: "smtp",
    name: "brevo",
    hint: "Open SMTP & API in Brevo, then the SMTP tab. Create an SMTP key there.",
    host: "smtp-relay.brevo.com",
    port: 587,
    tls: "starttls",
    userHint: "The SMTP login shown on the SMTP tab.",
    secretLabel: "SMTP key",
    secretHint: "An SMTP key, not an API key.",
  },
  {
    id: "google",
    label: "Google Workspace / Gmail",
    type: "smtp",
    name: "google",
    hint: "Turn on 2-Step Verification, then create an app password in your Google account.",
    host: "smtp.gmail.com",
    port: 587,
    tls: "starttls",
    userHint: "Your full Google address.",
    userPlaceholder: "you@your-domain.com",
    secretLabel: "App password",
  },
  {
    id: "microsoft365",
    label: "Microsoft 365",
    type: "smtp",
    name: "microsoft-365",
    hint: "An admin must turn on SMTP AUTH for the mailbox. It is off by default in newer tenants.",
    host: "smtp.office365.com",
    port: 587,
    tls: "starttls",
    userHint: "The full address of the mailbox.",
    userPlaceholder: "mailer@your-domain.com",
    secretLabel: "Mailbox password",
  },
  {
    id: "zoho",
    label: "Zoho Mail",
    type: "smtp",
    name: "zoho-mail",
    hint: "Use your Zoho address. With two-factor sign-in on, create an app-specific password.",
    port: 465,
    tls: "implicit",
    regions: [
      { value: "com", label: "Personal (smtp.zoho.com)", host: "smtp.zoho.com" },
      { value: "pro", label: "Organization (smtppro.zoho.com)", host: "smtppro.zoho.com" },
      { value: "eu", label: "EU data center (smtp.zoho.eu)", host: "smtp.zoho.eu" },
      { value: "in", label: "India data center (smtp.zoho.in)", host: "smtp.zoho.in" },
      { value: "au", label: "Australia data center (smtp.zoho.com.au)", host: "smtp.zoho.com.au" },
    ],
    regionLabel: "Zoho account",
    userHint: "Your full Zoho address.",
    secretLabel: "Password or app password",
  },
  {
    id: "custom-smtp",
    label: "Custom SMTP",
    type: "smtp",
    name: "",
    hint: "Any SMTP server. Ask your mail admin for the host, port and login.",
    port: 587,
  },
];

export const DEFAULT_PRESET_ID = "custom-smtp";

export function presetById(id: string): EmailPreset {
  return EMAIL_PRESETS.find((preset) => preset.id === id) ?? EMAIL_PRESETS[EMAIL_PRESETS.length - 1]!;
}

/** The region whose host matches, else the preset's first region. */
export function regionForHost(preset: EmailPreset, host: string | undefined): PresetRegion | undefined {
  if (!preset.regions) return undefined;
  return preset.regions.find((region) => region.host === host) ?? preset.regions[0];
}

/**
 * The preset a saved provider looks like, by type and host. Used to show a
 * name in Edit; null for a custom server.
 */
export function matchPreset(provider: Pick<TenantProvider, "type" | "config">): EmailPreset | null {
  if (provider.type === "ses") return presetById("ses-api");
  if (provider.type === "acs") return presetById("acs");
  if (provider.type === "resend") return presetById("resend");
  const host = provider.config.host?.toLowerCase();
  if (!host) return null;
  return (
    EMAIL_PRESETS.find(
      (preset) =>
        preset.type === "smtp" &&
        (preset.host === host || preset.regions?.some((region) => region.host === host)),
    ) ?? null
  );
}
