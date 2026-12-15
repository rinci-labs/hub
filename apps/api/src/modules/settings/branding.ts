import { z } from "zod";
import { ErrorResponses } from "../../libs/errors";
import { logger } from "../../libs/logger";
import { AuthRepository } from "../auth/repository";
import type { AuthContext } from "../auth/types";
import { PlatformSettingsRepository } from "./repository";
import { requireAdminSession } from "./service";

const BRANDING_KEY = "branding";

/** Largest uploaded image, as a data URL (about 256 KB of image). */
export const MAX_BRANDING_IMAGE_CHARS = 350_000;

// Same rules as the dashboard's branding.json parser (apps/dashboard/src/branding.ts).
const COLOR_PATTERN = /^(#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|(rgb|hsl|oklch|oklab)a?\([0-9a-z\s.,%/+-]+\))$/i;
const IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;
const SITE_URL = /^(\/(?!\/)|https?:\/\/[^/\s])[^\s\\]*$/i;

const Color = z.string().trim().regex(COLOR_PATTERN, "Use a hex, rgb(), hsl(), oklch() or oklab() colour");

/** An uploaded image (data URL), an https URL or a path on the dashboard's site; null removes it. */
const Image = z
  .string()
  .max(MAX_BRANDING_IMAGE_CHARS, "The image is larger than 256 KB")
  .refine((value) => IMAGE_DATA_URL.test(value) || (value.length <= 2048 && SITE_URL.test(value)), {
    message: "Use a PNG, JPEG, WebP, GIF or SVG image, or an https URL",
  })
  .nullable();

const Text = (max: number) => z.string().trim().min(1).max(max);

/**
 * Branding set in the dashboard. Every field is optional: what is left out
 * follows branding.json on the web server, then the built-in defaults. Same
 * shape as branding.json.
 */
export const BrandingOverridesSchema = z
  .object({
    name: Text(60).optional(),
    tagline: Text(80).optional(),
    logoUrl: Image.optional(),
    markUrl: Image.optional(),
    scheme: z.enum(["dark", "light"]).optional(),
    colors: z
      .object({
        ink: Color.optional(),
        ink2: Color.optional(),
        paper: Color.optional(),
        dim: Color.optional(),
        faint: Color.optional(),
        line: Color.optional(),
        signal: Color.optional(),
      })
      .strict()
      .optional(),
    corners: z.enum(["sharp", "soft", "round"]).optional(),
    asciiArt: z.boolean().optional(),
    landing: z
      .object({
        enabled: z.boolean().optional(),
        headline: Text(80).optional(),
        headlineAccent: z.string().trim().max(40).optional(),
        subtext: Text(240).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type BrandingOverrides = z.infer<typeof BrandingOverridesSchema>;

export const BrandingView = z.object({
  branding: BrandingOverridesSchema,
  updatedAt: z.string().datetime().nullable(),
});

/** Drop empty nested objects so the stored value stays small and readable. */
function compact(value: BrandingOverrides): BrandingOverrides {
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    if (field === undefined) continue;
    if (field && typeof field === "object" && Object.keys(field).length === 0) continue;
    out[key] = field;
  }
  return out as BrandingOverrides;
}

async function read(): Promise<z.infer<typeof BrandingView>> {
  const row = await PlatformSettingsRepository.get(BRANDING_KEY);
  // A stored value that no longer validates is ignored rather than served.
  const parsed = BrandingOverridesSchema.safeParse(row?.value ?? {});
  if (!parsed.success) logger.warn("Stored branding does not validate; serving none");
  return {
    branding: parsed.success ? parsed.data : {},
    updatedAt: row ? row.updatedAt.toISOString() : null,
  };
}

export const BrandingService = {
  /** For everyone: the dashboard reads it before the sign-in page renders. */
  async publicView() {
    try {
      return await read();
    } catch (error) {
      logger.warn({ err: error }, "Could not read branding; serving none");
      return { branding: {}, updatedAt: null };
    }
  },

  async get(auth: AuthContext) {
    requireAdminSession(auth, "Branding settings need a signed-in admin, not an API key");
    return read();
  },

  /** Replaces the stored branding. `{}` goes back to branding.json and the defaults. */
  async update(auth: AuthContext, input: BrandingOverrides) {
    requireAdminSession(auth, "Branding settings need a signed-in admin, not an API key");
    const value = compact(input);
    try {
      await PlatformSettingsRepository.set(BRANDING_KEY, value as Record<string, unknown>, auth.user.id || null);
    } catch (error) {
      if (error instanceof Error && error.message === "Database is not configured") {
        throw ErrorResponses.serviceUnavailable("Database");
      }
      throw error;
    }
    const fields = Object.keys(value);
    logger.info({ action: "branding_updated", fields, userId: auth.user.id }, "Branding changed");
    await AuthRepository.safe(
      AuthRepository.recordLog({
        level: "info",
        message: "platform.branding_updated",
        userId: auth.user.id,
        // Images are left out: they can be large and are not useful in a log.
        metadata: { fields, method: auth.method },
      }),
      undefined,
    );
    return read();
  },
};
