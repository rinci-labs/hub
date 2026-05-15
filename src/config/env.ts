import { z } from "zod";

const EnvSchema = z.object({
  PORT: z.string().default("3000"),
  SERVICE_KEY: z.string().default("development"),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  SMTP_HOST: z.string(),
  SMTP_PORT: z.coerce.number(),
  SMTP_USER: z.string(),
  SMTP_FROM: z.string().default(""),
  SMTP_PASS: z.string(),
});

export type Env = z.infer<typeof EnvSchema>;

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

// Eagerly start loading
void loadCfEnv();

export function getEnv(key: keyof Env): string | undefined {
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
        acc[k] = getEnv(k as keyof Env);
        return acc;
      }, {} as any);
      _env = EnvSchema.parse(currentEnv);
    }
    return (_env as any)[key];
  },
});
