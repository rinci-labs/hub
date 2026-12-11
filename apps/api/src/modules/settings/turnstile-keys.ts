import { env } from "../../config/env";

/**
 * Turnstile keys in effect. Keys from the environment (TURNSTILE_SITE_KEY and
 * TURNSTILE_SECRET_KEY, both set) win; otherwise the keys of the widget the
 * Cloudflare setup wizard created, which the settings store loads from
 * `platform_settings` and refreshes with the sign-in settings. Keeping them in
 * memory lets a widget created by the wizard work without a restart.
 */
export type TurnstileKeys = { siteKey: string; secretKey: string; source: "env" | "cloudflare" };

let stored: { siteKey: string; secretKey: string } | null = null;
/** Bumped whenever the stored keys change; part of the Better Auth cache key instead of the secret. */
let version = 0;

export function setStoredTurnstileKeys(next: { siteKey: string; secretKey: string } | null): void {
  if (stored?.siteKey === next?.siteKey && stored?.secretKey === next?.secretKey) return;
  stored = next ? { siteKey: next.siteKey, secretKey: next.secretKey } : null;
  version += 1;
}

export function resolveTurnstileKeys(): TurnstileKeys | null {
  if (env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY) {
    return { siteKey: env.TURNSTILE_SITE_KEY, secretKey: env.TURNSTILE_SECRET_KEY, source: "env" };
  }
  if (stored) return { ...stored, source: "cloudflare" };
  return null;
}

/**
 * Identifies the keys in effect without the secret: the source, the public
 * site key and a counter that changes whenever stored keys change.
 */
export function turnstileKeysFingerprint(): string {
  const keys = resolveTurnstileKeys();
  return keys ? `${keys.source}:${keys.siteKey}:${keys.source === "cloudflare" ? version : 0}` : "none";
}

export function resetTurnstileKeysForTests(): void {
  stored = null;
  version += 1;
}
