import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * AES-256-GCM encryption for tenant-owned credentials (SMTP passwords,
 * provider API keys) at rest in Postgres.
 *
 * Ciphertext format: `v1.<iv>.<authTag>.<ciphertext>` (base64url parts).
 * The 256-bit key is derived from TENANT_SECRET_KEY with SHA-256, so the
 * env value may be any high-entropy string of 32+ characters.
 */
const VERSION = "v1";

export class SecretBoxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretBoxError";
  }
}

export class SecretBox {
  private readonly key: Buffer;

  constructor(secret: string) {
    if (!secret || secret.length < 32) {
      throw new SecretBoxError("TENANT_SECRET_KEY must be at least 32 characters");
    }
    this.key = createHash("sha256").update(secret, "utf8").digest();
  }

  encrypt(plaintext: string, associatedData?: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    if (associatedData) cipher.setAAD(Buffer.from(associatedData, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [VERSION, iv, tag, ciphertext].map((part) =>
      typeof part === "string" ? part : part.toString("base64url"),
    ).join(".");
  }

  decrypt(payload: string, associatedData?: string): string {
    const [version, iv, tag, ciphertext] = payload.split(".");
    if (version !== VERSION || !iv || !tag || ciphertext === undefined) {
      throw new SecretBoxError("Unsupported secret format");
    }
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64url"));
      if (associatedData) decipher.setAAD(Buffer.from(associatedData, "utf8"));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([
        decipher.update(Buffer.from(ciphertext, "base64url")),
        decipher.final(),
      ]).toString("utf8");
    } catch {
      throw new SecretBoxError("Secret could not be decrypted (wrong key or tampered data)");
    }
  }
}

let cached: { secret: string; box: SecretBox } | undefined;

/** Returns a SecretBox for TENANT_SECRET_KEY, or null when it is not configured. */
export function getSecretBox(secret: string | undefined): SecretBox | null {
  if (!secret) return null;
  if (cached?.secret !== secret) cached = { secret, box: new SecretBox(secret) };
  return cached.box;
}
