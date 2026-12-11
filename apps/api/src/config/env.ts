import {
  EnvSchema,
  type Env,
  type SmtpCredentials,
  parseEnv,
} from "./env.shared";

try {
  const { loadEnvFiles } = await import("./env-loader");
  loadEnvFiles();
} catch {
  // no-op: runtime env may come from process.env
}

export function getEnv(key: keyof typeof EnvSchema.shape): string | undefined {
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

export function resetEnvForTests(): void {
  _env = undefined;
}

export type { SmtpCredentials };
