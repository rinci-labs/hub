import { useQuery } from "@tanstack/react-query";
import { defaultApiBase } from "./config";

/**
 * The install's public sign-in options, from `GET /api/auth/config` (no
 * session needed). Mirrors `AuthPublicConfig` in
 * apps/api/src/modules/settings/controller.ts.
 */
export type AuthConfig = {
  appName: string;
  methods: { emailPassword: boolean; google: boolean; github: boolean };
  /** Anyone may create an account. Invited addresses may sign up either way. */
  signUp: boolean;
  /** Fresh install: no account exists yet, the first one sets it up. */
  needsSetup: boolean;
  /** The first account becomes platform admin. */
  firstUserBecomesAdmin: boolean;
  requireEmailVerification: boolean;
  /** Only these domains may create accounts; empty means any. */
  allowedEmailDomains: string[];
  twoFactor: boolean;
  /** Offer "Use an API key or service key" on the sign-in page. */
  keySignIn: boolean;
  /** Cloudflare Turnstile site key; null when the check is off. */
  turnstileSiteKey: string | null;
};

/**
 * Used when the config cannot be read (older API, network error): the
 * sign-in page keeps working as it did before the endpoint existed.
 */
export const fallbackAuthConfig: AuthConfig = {
  appName: "",
  methods: { emailPassword: true, google: true, github: true },
  signUp: true,
  needsSetup: false,
  firstUserBecomesAdmin: false,
  requireEmailVerification: true,
  allowedEmailDomains: [],
  twoFactor: false,
  keySignIn: false,
  turnstileSiteKey: null,
};

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** Read an untrusted JSON body; anything missing or malformed keeps the fallback. */
export function parseAuthConfig(raw: unknown): AuthConfig {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const methods =
    input.methods && typeof input.methods === "object" ? (input.methods as Record<string, unknown>) : {};
  const base = fallbackAuthConfig;
  return {
    appName: typeof input.appName === "string" ? input.appName : base.appName,
    methods: {
      emailPassword: asBoolean(methods.emailPassword, base.methods.emailPassword),
      google: asBoolean(methods.google, base.methods.google),
      github: asBoolean(methods.github, base.methods.github),
    },
    signUp: asBoolean(input.signUp, base.signUp),
    needsSetup: asBoolean(input.needsSetup, base.needsSetup),
    firstUserBecomesAdmin: asBoolean(input.firstUserBecomesAdmin, base.firstUserBecomesAdmin),
    requireEmailVerification: asBoolean(input.requireEmailVerification, base.requireEmailVerification),
    allowedEmailDomains: Array.isArray(input.allowedEmailDomains)
      ? input.allowedEmailDomains.filter((domain): domain is string => typeof domain === "string" && domain !== "")
      : base.allowedEmailDomains,
    twoFactor: asBoolean(input.twoFactor, base.twoFactor),
    keySignIn: asBoolean(input.keySignIn, base.keySignIn),
    turnstileSiteKey:
      typeof input.turnstileSiteKey === "string" && input.turnstileSiteKey.trim()
        ? input.turnstileSiteKey.trim()
        : null,
  };
}

/** Fetch the public sign-in config. Never throws: failures return `fallbackAuthConfig`. */
export async function fetchAuthConfig(timeoutMs = 5000): Promise<AuthConfig> {
  try {
    const response = await fetch(`${defaultApiBase.replace(/\/$/, "")}/api/auth/config`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return fallbackAuthConfig;
    return parseAuthConfig(await response.json());
  } catch {
    return fallbackAuthConfig;
  }
}

export const authConfigQueryKey = ["auth-config"] as const;

/**
 * The sign-in config for the current page. Public and the same for everyone,
 * so the key does not include a session. `config` is undefined only while
 * the first request is in flight (or while `enabled` is false).
 */
export function useAuthConfig({ enabled = true }: { enabled?: boolean } = {}): {
  config: AuthConfig | undefined;
  isLoading: boolean;
} {
  const query = useQuery({
    queryKey: authConfigQueryKey,
    queryFn: () => fetchAuthConfig(),
    staleTime: 60_000,
    enabled,
  });
  return { config: query.data, isLoading: query.isPending };
}
