import { z } from "zod";
import { env } from "../../config/env";
import { ErrorResponses } from "../../libs/errors";
import { logger } from "../../libs/logger";
import { getSecretBox, type SecretBox } from "../../libs/secrets";
import { PlatformSettingsRepository } from "../settings/repository";

/** The `platform_settings` row holding the Cloudflare setup state. */
export const CLOUDFLARE_SETTINGS_KEY = "cloudflare";

/** Associated data binding the encrypted API token to this row. */
export const CLOUDFLARE_TOKEN_AAD = "cloudflare-token";

/** Associated data binding the Turnstile secret to this row and its site key. */
export function turnstileSecretAad(siteKey: string): string {
  return `cloudflare-turnstile-secret:${siteKey}`;
}

const IdName = z.object({ id: z.string(), name: z.string() });

/**
 * Stored state. Ids and names are in clear; `apiToken` and
 * `turnstile.secret` are SecretBox ciphertexts.
 */
export const CloudflareStateSchema = z.object({
  apiToken: z.string().optional(),
  account: IdName.optional(),
  zone: IdName.optional(),
  hostname: z.string().optional(),
  tunnel: z.object({ id: z.string(), name: z.string(), status: z.string() }).optional(),
  dns: z
    .object({ id: z.string(), type: z.string(), name: z.string(), content: z.string(), proxied: z.boolean() })
    .optional(),
  turnstile: z.object({ siteKey: z.string(), secret: z.string(), name: z.string(), hostname: z.string() }).optional(),
});

export type CloudflareState = z.infer<typeof CloudflareStateSchema>;

function parseState(value: unknown): CloudflareState {
  const parsed = CloudflareStateSchema.safeParse(value ?? {});
  if (parsed.success) return parsed.data;
  // Keep every field that still parses, so one bad field does not lose the rest.
  const kept: Record<string, unknown> = {};
  if (value && typeof value === "object") {
    for (const [key, field] of Object.entries(CloudflareStateSchema.shape)) {
      const item = (value as Record<string, unknown>)[key];
      if (item !== undefined && field.safeParse(item).success) kept[key] = item;
    }
  }
  return kept as CloudflareState;
}

function requireBox(): SecretBox {
  const box = getSecretBox(env.TENANT_SECRET_KEY);
  if (!box) throw ErrorResponses.serviceUnavailable("Secret storage (TENANT_SECRET_KEY is not configured)");
  return box;
}

export const CloudflareRepository = {
  async read(): Promise<CloudflareState> {
    const row = await PlatformSettingsRepository.get(CLOUDFLARE_SETTINGS_KEY);
    return parseState(row?.value);
  },

  async write(state: CloudflareState, updatedBy: string | null): Promise<void> {
    await PlatformSettingsRepository.set(CLOUDFLARE_SETTINGS_KEY, state as Record<string, unknown>, updatedBy);
  },

  encryptToken(token: string): string {
    return requireBox().encrypt(token, CLOUDFLARE_TOKEN_AAD);
  },

  decryptToken(ciphertext: string): string {
    return requireBox().decrypt(ciphertext, CLOUDFLARE_TOKEN_AAD);
  },

  encryptTurnstileSecret(siteKey: string, secret: string): string {
    return requireBox().encrypt(secret, turnstileSecretAad(siteKey));
  },

  decryptTurnstileSecret(siteKey: string, ciphertext: string): string {
    return requireBox().decrypt(ciphertext, turnstileSecretAad(siteKey));
  },

  /**
   * The stored Turnstile keys, decrypted, or null when there are none or they
   * cannot be read (missing TENANT_SECRET_KEY, wrong key, tampered row).
   */
  async readTurnstileKeys(): Promise<{ siteKey: string; secretKey: string } | null> {
    const { turnstile } = await CloudflareRepository.read();
    if (!turnstile) return null;
    try {
      return {
        siteKey: turnstile.siteKey,
        secretKey: CloudflareRepository.decryptTurnstileSecret(turnstile.siteKey, turnstile.secret),
      };
    } catch (error) {
      logger.warn(
        { errName: error instanceof Error ? error.name : "Error" },
        "Stored Turnstile secret could not be decrypted; ignoring the stored keys",
      );
      return null;
    }
  },
};
