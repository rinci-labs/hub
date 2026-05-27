import {
  EnvSchema,
  type Env,
  type SmtpCredentials,
  parseEnv,
} from "./env.shared";

let _cfEnvCache: Record<string, string | undefined> | null = null;
let _cfEnvPromise: Promise<Record<string, string | undefined>> | null = null;

async function loadCfEnv(): Promise<Record<string, string | undefined>> {
  if (_cfEnvCache !== null) return _cfEnvCache;
  if (_cfEnvPromise) return _cfEnvPromise;

  _cfEnvPromise = (async () => {
    try {
      const mod = (await import(/* @vite-ignore */ "cloudflare:workers")) as unknown as {
        env?: Record<string, string | undefined>;
      };
      _cfEnvCache = mod.env ?? {};
    } catch {
      _cfEnvCache = {};
    }
    return _cfEnvCache!;
  })();

  return _cfEnvPromise;
}

void loadCfEnv();
if ("Bun" in globalThis) {
  void (async () => {
    try {
      const { loadEnvFiles } = await import("./env-loader");
      loadEnvFiles();
    } catch {
      // no-op: runtime env may come from process/env bindings
    }
  })();
}

export function getEnv(key: keyof typeof EnvSchema.shape): string | undefined {
  if (_cfEnvCache !== null) {
    const cfVal = _cfEnvCache[key as string];
    if (typeof cfVal === "string" && cfVal.length > 0) return cfVal;
  }
  const nodeVal = (process.env as Record<string, string | undefined>)[
    key as string
  ];
  return typeof nodeVal === "string" && nodeVal.length > 0
    ? nodeVal
    : undefined;
}

let _env: Env | undefined;
export const env: Env = new Proxy({} as Env, {
  get(_, key: string) {
    if (!_env) {
      _env = parseEnv(
        Object.keys(EnvSchema.shape).reduce(
          (acc, fieldKey) => {
            acc[fieldKey] = getEnv(fieldKey as keyof typeof EnvSchema.shape);
            return acc;
          },
          {} as Record<string, string | undefined>,
        ),
      );
    }
    return _env[key as keyof Env];
  },
});

export type { SmtpCredentials };
