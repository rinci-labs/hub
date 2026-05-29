import { z } from "zod";

export const EmailProviderNameSchema = z.enum(["smtp", "zoho", "resend"]);
export type EmailProviderName = z.infer<typeof EmailProviderNameSchema>;

export const SmtpCredentialsSchema = z.object({
  id: z.string().describe("Account id, also SMTP username prefix (e.g. 'noreply', 'ryu')"),
  pass: z.string().min(1),
  defaultFrom: z.string().optional(),
});

export type SmtpCredentials = z.infer<typeof SmtpCredentialsSchema>;

export const EnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  SERVICE_KEY: z.string().min(16, "SERVICE_KEY must be at least 16 characters"),
  REDIS_URL: z.string().min(1).default("redis://localhost:6379"),
  DATABASE_URL: z.string().url().optional(),
  DATABASE_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(5),
  AUTH_SSO_EMAIL_HEADERS: z
    .string()
    .default("cf-access-authenticated-user-email,x-auth-user-email,x-forwarded-user"),
  AUTH_SSO_NAME_HEADERS: z.string().default("cf-access-authenticated-user-name,x-auth-user-name"),
  AUTH_AUTO_PROVISION_SSO_USERS: z.coerce.boolean().default(true),
  AUTH_SYSTEM_EMAIL: z.string().email().default("service@rinci.local"),
  SMTP_HOST: z.string().min(1),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535),
  SMTP_DEFAULT_PASS: z.string().min(1),
  SMTP_DEFAULT_FROM: z.string().optional(),
  SMTP_RYU_PASS: z.string().min(1),
  SMTP_RYU_FROM: z.string().optional(),
  ZOHO_SMTP_HOST: z.string().min(1).default("smtp.zoho.com"),
  ZOHO_SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(465),
  ZOHO_SMTP_USER: z.string().min(1).optional(),
  ZOHO_SMTP_PASS: z.string().min(1).optional(),
  ZOHO_SMTP_FROM: z.string().optional(),
  EMAIL_PROVIDER_ORDER: z.string().min(1).default("smtp,resend"),
  RESEND_API_KEY: z.string().min(1).optional(),
  RESEND_DEFAULT_FROM: z.string().min(1).default("noreply@send.rin.ci"),
  RESEND_ENDPOINT: z.string().url().default("https://api.resend.com/emails"),
});

type RawEnv = z.infer<typeof EnvSchema>;

export type Env = Omit<RawEnv, "EMAIL_PROVIDER_ORDER"> & {
  EMAIL_PROVIDER_ORDER: EmailProviderName[];
  SMTP_ACCOUNTS: SmtpCredentials[];
};

function isEmailAddressWithDisplayName(value: string): boolean {
  const match = value.trim().match(/^[^<>]+<([^<>]+)>$/);
  return Boolean(match && z.email().safeParse(match[1]?.trim()).success);
}

function formatFrom(nameOrAddress: string | undefined, id: string, host: string) {
  const email = `${id}@${host}`;
  const value = nameOrAddress?.trim();
  if (!value) return email;
  if (z.email().safeParse(value).success || isEmailAddressWithDisplayName(value)) {
    return value;
  }
  return `"${value}" <${email}>`;
}

export function buildSmtpAccounts(raw: RawEnv): SmtpCredentials[] {
  return [
    {
      id: "noreply",
      pass: raw.SMTP_DEFAULT_PASS,
      defaultFrom: formatFrom(raw.SMTP_DEFAULT_FROM, "noreply", raw.SMTP_HOST),
    },
    {
      id: "ryu",
      pass: raw.SMTP_RYU_PASS,
      defaultFrom: formatFrom(raw.SMTP_RYU_FROM, "ryu", raw.SMTP_HOST),
    },
  ];
}

export function parseEmailProviderOrder(value: string): EmailProviderName[] {
  const providers = value
    .split(",")
    .map((provider) => provider.trim().toLowerCase())
    .filter(Boolean);
  const parsed = z.array(EmailProviderNameSchema).nonempty().parse(providers);

  return [...new Set(parsed)];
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
    SMTP_ACCOUNTS: buildSmtpAccounts(parsed),
  };
}
