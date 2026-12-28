import { z } from "zod";

/** Platform providers configured from env and ordered by platform routing. */
export const EmailProviderNameSchema = z.enum(["smtp", "zoho", "resend"]);
export type EmailProviderName = z.infer<typeof EmailProviderNameSchema>;

/**
 * Every provider type a send can go through. Tenant providers may also use
 * the HTTPS API types ("ses", "acs"); platform routing does not offer them.
 */
export const EmailProviderTypeSchema = z.enum([...EmailProviderNameSchema.options, "ses", "acs"]);
export type EmailProviderType = z.infer<typeof EmailProviderTypeSchema>;

export const AiProviderNameSchema = z.enum(["anthropic", "openai", "gemini"]);
export type AiProviderName = z.infer<typeof AiProviderNameSchema>;

export const SmtpCredentialsSchema = z.object({
  id: z.string().describe("Stable account id used by API requests (e.g. 'hello', 'ryu')"),
  user: z.string().optional().describe("SMTP login username, usually a full email address"),
  pass: z.string().min(1),
  defaultFrom: z.string().optional(),
});

export type SmtpCredentials = z.infer<typeof SmtpCredentialsSchema>;

/**
 * Parses "true"/"false"/"1"/"0"/"yes"/"no". z.coerce.boolean() would turn the
 * string "false" into true, silently ignoring an explicit opt-out.
 */
const EnvBoolean = z
  .union([z.boolean(), z.string()])
  .transform((value, ctx) => {
    if (typeof value === "boolean") return value;
    const normalized = value.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(normalized)) return true;
    if (["false", "0", "no", "off", ""].includes(normalized)) return false;
    ctx.addIssue({ code: "custom", message: `Expected a boolean, received "${value}"` });
    return z.NEVER;
  });

export const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error", "fatal", "silent"]).optional(),
  /** Persist warn/error logs to the app_logs table (shown in the dashboard). */
  LOG_TO_DATABASE: EnvBoolean.default(true),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  SERVICE_KEY: z.string().min(16, "SERVICE_KEY must be at least 16 characters"),
  REDIS_URL: z.string().min(1).default("redis://localhost:6379"),
  DATABASE_URL: z.string().url().optional(),
  DATABASE_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(5),
  /** Product name in emails the hub sends and in the API reference. */
  APP_NAME: z.string().trim().min(1).max(60).default("Rinci Hub"),
  // ------------------------------------------------------- Better Auth
  /** Public URL of this API; OAuth callbacks are {BETTER_AUTH_URL}/api/identity/callback/{provider}. */
  BETTER_AUTH_URL: z.string().url().default("http://localhost:3000"),
  /** Signs sessions and tokens. Required in production; keep it stable. */
  BETTER_AUTH_SECRET: z.string().min(32, "BETTER_AUTH_SECRET must be at least 32 characters").optional(),
  /** Where the dashboard runs (links in verification and invitation emails). */
  DASHBOARD_URL: z.string().url().default("http://localhost:5173"),
  /** Origins allowed to call the auth routes with cookies (comma separated). */
  AUTH_TRUSTED_ORIGINS: z
    .string()
    .default("http://localhost:5173,http://127.0.0.1:5173")
    .transform((value) => value.split(",").map((origin) => origin.trim()).filter(Boolean)),
  /** Share the session cookie across subdomains, e.g. "rin.ci" for in.rin.ci + hub.rin.ci. */
  AUTH_COOKIE_DOMAIN: z.string().min(1).optional(),
  /**
   * Sign-in defaults. Platform admins can change each of these in the
   * dashboard (Settings > Sign-in); these values apply until they do.
   */
  /** Close self sign-up for new accounts (email and social). Invitations still work. */
  AUTH_DISABLE_SIGNUP: EnvBoolean.default(false),
  /** Allow signing in with email and password. */
  AUTH_EMAIL_PASSWORD: EnvBoolean.default(true),
  /** New email + password accounts must confirm their address before signing in. */
  AUTH_REQUIRE_EMAIL_VERIFICATION: EnvBoolean.default(true),
  /** Only addresses at these domains may create accounts, e.g. "acme.com,acme.dev". Empty: any. */
  AUTH_ALLOWED_EMAIL_DOMAINS: z
    .string()
    .default("")
    .transform((value) => value.split(",").map((domain) => domain.trim().toLowerCase()).filter(Boolean)),
  /** Refuse passwords found in known breaches (HaveIBeenPwned range API; only a hash prefix is sent). */
  AUTH_BLOCK_LEAKED_PASSWORDS: EnvBoolean.default(false),
  /** Let users turn on two-factor sign-in with an authenticator app. */
  AUTH_ALLOW_TWO_FACTOR: EnvBoolean.default(true),
  AUTH_KEY_SIGN_IN: EnvBoolean.default(false),
  /** On an install with no accounts yet, the first account becomes platform admin. */
  AUTH_FIRST_USER_ADMIN: EnvBoolean.default(true),
  /** Cloudflare Turnstile keys; with both set, sign-in and sign-up can require a Turnstile check. */
  TURNSTILE_SITE_KEY: z.string().min(1).optional(),
  TURNSTILE_SECRET_KEY: z.string().min(1).optional(),
  /**
   * Where the Cloudflare setup wizard writes the tunnel token for a
   * cloudflared container to read (file mode 0600, directory created with mode 0700 if missing).
   */
  CLOUDFLARE_TUNNEL_TOKEN_FILE: z.string().trim().min(1).default("/var/lib/hub/cloudflared/token"),
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
  GITHUB_CLIENT_ID: z.string().min(1).optional(),
  GITHUB_CLIENT_SECRET: z.string().min(1).optional(),
  AUTH_SYSTEM_EMAIL: z.string().email().default("service@rinci.local"),
  SMTP_HOST: z.string().min(1).default("mail.rin.ci"),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_DEFAULT_USER: z.string().min(1).default("hello@mail.rin.ci"),
  SMTP_DEFAULT_PASS: z.string().min(1).optional(),
  SMTP_DEFAULT_FROM: z.string().optional(),
  SMTP_RYU_PASS: z.string().min(1).optional(),
  SMTP_RYU_FROM: z.string().optional(),
  ZOHO_SMTP_HOST: z.string().min(1).default("smtp.zoho.com"),
  ZOHO_SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(465),
  ZOHO_SMTP_USER: z.string().min(1).optional(),
  ZOHO_SMTP_PASS: z.string().min(1).optional(),
  ZOHO_SMTP_FROM: z.string().optional(),
  EMAIL_PROVIDER_ORDER: z.string().min(1).default("smtp,zoho,resend"),
  EMAIL_RATE_LIMIT_PER_SECOND: z.coerce.number().int().min(1).max(1000).default(5),
  RESEND_API_KEY: z.string().min(1).optional(),
  RESEND_DEFAULT_FROM: z.string().min(1).default("noreply@send.rin.ci"),
  RESEND_ENDPOINT: z.string().url().default("https://api.resend.com/emails"),
  /** Encrypts tenant provider credentials at rest. Required to add tenant providers. */
  TENANT_SECRET_KEY: z.string().min(32, "TENANT_SECRET_KEY must be at least 32 characters").optional(),
  /** Default per-tenant request budget (requests/minute) when the tenant sets none. */
  TENANT_DEFAULT_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).default(600),
  /** Default per-tenant email budget (emails/minute) when the tenant sets none. */
  TENANT_DEFAULT_EMAILS_PER_MINUTE: z.coerce.number().int().min(1).default(120),
  /** Max tenants a non-admin user may own. */
  TENANT_MAX_OWNED_PER_USER: z.coerce.number().int().min(0).default(5),

  // ------------------------------------------------------------------ AI hub
  /** Platform AI providers: used by the default tenant and tenants allowed platform AI. */
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  ANTHROPIC_BASE_URL: z.string().url().default("https://api.anthropic.com"),
  OPENAI_API_KEY: z.string().min(1).optional(),
  /** Any OpenAI-compatible endpoint: OpenAI, OpenRouter, Groq, vLLM, Ollama (…/v1). */
  OPENAI_BASE_URL: z.string().url().default("https://api.openai.com/v1"),
  GEMINI_API_KEY: z.string().min(1).optional(),
  GEMINI_BASE_URL: z.string().url().default("https://generativelanguage.googleapis.com/v1beta"),
  /** Order platform AI providers are tried in when a model names no provider. */
  AI_PROVIDER_ORDER: z.string().min(1).default("anthropic,openai,gemini"),
  /** Model used when a request names none, e.g. "anthropic/claude-sonnet-5-5". */
  AI_DEFAULT_MODEL: z.string().min(1).optional(),
  AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(600_000).default(120_000),
  /** Default per-tenant AI request budget (requests/minute) when the tenant sets none. */
  TENANT_DEFAULT_AI_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).default(60),
  /** Default per-tenant service gateway budget (calls/minute) when the tenant sets none. */
  TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).default(120),
  /** Time limit for one call to an outside service through the gateway. */
  SERVICE_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(600_000).default(120_000),
  /** Largest request body the service gateway accepts (it is held to retry on another account). */
  SERVICE_MAX_BODY_BYTES: z.coerce.number().int().min(1024).max(100 * 1024 * 1024).default(10 * 1024 * 1024),
  /** Default per-tenant token budget (input + output per rolling 24h); 0 disables it. */
  TENANT_DEFAULT_AI_TOKENS_PER_DAY: z.coerce.number().int().min(0).default(1_000_000),
  /** Workflow runs processed in parallel per worker process. */
  WORKFLOW_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(5),
  /** Hard limit on one workflow run's wall time. */
  WORKFLOW_MAX_RUN_MS: z.coerce.number().int().min(1000).default(15 * 60_000),
});

type RawEnv = z.infer<typeof EnvSchema>;

export type Env = Omit<RawEnv, "EMAIL_PROVIDER_ORDER" | "AI_PROVIDER_ORDER"> & {
  EMAIL_PROVIDER_ORDER: EmailProviderName[];
  AI_PROVIDER_ORDER: AiProviderName[];
  SMTP_ACCOUNTS: SmtpCredentials[];
};

function isEmailAddressWithDisplayName(value: string): boolean {
  const match = value.trim().match(/^[^<>]+<([^<>]+)>$/);
  return Boolean(match && z.email().safeParse(match[1]?.trim()).success);
}

function formatFrom(nameOrAddress: string | undefined, id: string, host: string) {
  const email = id.includes("@") ? id : `${id}@${host}`;
  const value = nameOrAddress?.trim();
  if (!value) return email;
  if (z.email().safeParse(value).success || isEmailAddressWithDisplayName(value)) {
    return value;
  }
  return `"${value}" <${email}>`;
}

export function buildSmtpAccounts(raw: RawEnv): SmtpCredentials[] {
  const accounts: SmtpCredentials[] = [];

  if (raw.SMTP_DEFAULT_PASS) {
    accounts.push({
      id: "hello",
      user: raw.SMTP_DEFAULT_USER,
      pass: raw.SMTP_DEFAULT_PASS,
      defaultFrom: formatFrom(
        raw.SMTP_DEFAULT_FROM ?? raw.SMTP_DEFAULT_USER,
        raw.SMTP_DEFAULT_USER,
        raw.SMTP_HOST,
      ),
    });
  }

  if (raw.SMTP_RYU_PASS) {
    accounts.push({
      id: "ryu",
      pass: raw.SMTP_RYU_PASS,
      defaultFrom: formatFrom(raw.SMTP_RYU_FROM, "ryu", raw.SMTP_HOST),
    });
  }

  return accounts;
}

export function parseEmailProviderOrder(value: string): EmailProviderName[] {
  const providers = value
    .split(",")
    .map((provider) => provider.trim().toLowerCase())
    .filter(Boolean);
  const parsed = z.array(EmailProviderNameSchema).nonempty().parse(providers);

  return [...new Set(parsed)];
}

export function parseAiProviderOrder(value: string): AiProviderName[] {
  const providers = value
    .split(",")
    .map((provider) => provider.trim().toLowerCase())
    .filter(Boolean);
  return [...new Set(z.array(AiProviderNameSchema).nonempty().parse(providers))];
}

export function parseEnv(source: Record<string, string | undefined>): Env {
  const keys = Object.keys(EnvSchema.shape) as Array<keyof z.input<typeof EnvSchema>>;
  const currentEnv = keys.reduce(
    (acc, key) => {
      acc[key] = source[key as string];
      return acc;
    },
    {} as Record<keyof z.input<typeof EnvSchema>, string | undefined>,
  );
  const parsed = EnvSchema.parse(currentEnv);
  return {
    ...parsed,
    EMAIL_PROVIDER_ORDER: parseEmailProviderOrder(parsed.EMAIL_PROVIDER_ORDER),
    AI_PROVIDER_ORDER: parseAiProviderOrder(parsed.AI_PROVIDER_ORDER),
    SMTP_ACCOUNTS: buildSmtpAccounts(parsed),
  };
}
