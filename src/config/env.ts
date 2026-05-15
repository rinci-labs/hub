import { z } from "zod";

const SmtpCredentialsSchema = z.object({
  id: z.string().describe("Account id — also the SMTP username prefix (e.g. 'noreply', 'ryu')"),
  pass: z.string(),
  defaultFrom: z.string().optional(),
});

export type SmtpCredentials = z.infer<typeof SmtpCredentialsSchema>;

const EnvSchema = z.object({
  PORT: z.string().default("3000"),
  SERVICE_KEY: z.string().default("development"),
  REDIS_URL: z.string().default("redis://localhost:6379"),

  // Shared SMTP Server Config
  SMTP_HOST: z.string(),
  SMTP_PORT: z.coerce.number(),

  // Default account
  SMTP_DEFAULT_PASS: z.string(),
  SMTP_DEFAULT_FROM: z.string().optional(),

  // Ryu account
  SMTP_RYU_PASS: z.string(),
  SMTP_RYU_FROM: z.string().optional(),
});

export type Env = z.infer<typeof EnvSchema> & {
  SMTP_ACCOUNTS: SmtpCredentials[];
};

function formatFrom(name: string | undefined, id: string, host: string) {
  const email = `${id}@${host}`;
  if (!name) return email;
  return `"${name}" <${email}>`;
}

function buildAccounts(raw: z.infer<typeof EnvSchema>): SmtpCredentials[] {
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

let _cfEnvCache: Record<string, string | undefined> | null = null;
let _cfEnvPromise: Promise<Record<string, string | undefined>> | null = null;

async function loadCfEnv(): Promise<Record<string, string | undefined>> {
  if (_cfEnvCache !== null) return _cfEnvCache;
  if (_cfEnvPromise) return _cfEnvPromise;

  _cfEnvPromise = (async () => {
    try {
      const mod = await import(/* @vite-ignore */ "cloudflare:workers");
      _cfEnvCache = (mod.env ?? {}) as Record<string, string | undefined>;
    } catch {
      _cfEnvCache = {};
    }
    return _cfEnvCache!;
  })();

  return _cfEnvPromise;
}

void loadCfEnv();

export function getEnv(key: keyof z.input<typeof EnvSchema>): string | undefined {
  if (_cfEnvCache !== null) {
    const cfVal = _cfEnvCache[key as string];
    if (typeof cfVal === "string" && cfVal.length > 0) return cfVal;
  }
  const nodeVal = (process.env as Record<string, string | undefined>)[key as string];
  return typeof nodeVal === "string" && nodeVal.length > 0 ? nodeVal : undefined;
}

let _env: Env | undefined;
export const env: Env = new Proxy({} as Env, {
  get(_, key: string) {
    if (!_env) {
      const currentEnv = Object.keys(EnvSchema.shape).reduce((acc, k) => {
        acc[k] = getEnv(k as keyof z.input<typeof EnvSchema>);
        return acc;
      }, {} as any);
      const parsed = EnvSchema.parse(currentEnv);
      _env = { ...parsed, SMTP_ACCOUNTS: buildAccounts(parsed) };
    }
    return (_env as any)[key];
  },
});
