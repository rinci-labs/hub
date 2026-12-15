import { Elysia } from "elysia";
import { z } from "zod";
import { ErrorModel } from "../../libs/errors";
import { authHub } from "../../middleware";
import { AuthSettingsPatchSchema, AuthSettingsSchema } from "./auth-settings";
import { BrandingOverridesSchema, BrandingService, BrandingView } from "./branding";
import { AuthSettingsService } from "./service";

const errors = {
  400: ErrorModel.badRequest,
  401: ErrorModel.unauthorized,
  403: ErrorModel.forbidden,
  500: ErrorModel.internal,
  503: ErrorModel.serviceUnavailable,
};

const AuthSettingsView = z.object({
  settings: AuthSettingsSchema,
  effective: AuthSettingsSchema,
  integrations: z.object({ google: z.boolean(), github: z.boolean(), turnstile: z.boolean() }),
  defaults: AuthSettingsSchema,
});

export const AuthPublicConfig = z.object({
  appName: z.string(),
  methods: z.object({ emailPassword: z.boolean(), google: z.boolean(), github: z.boolean() }),
  signUp: z.boolean(),
  needsSetup: z.boolean(),
  firstUserBecomesAdmin: z.boolean(),
  requireEmailVerification: z.boolean(),
  allowedEmailDomains: z.array(z.string()),
  twoFactor: z.boolean(),
  keySignIn: z.boolean(),
  turnstileSiteKey: z.string().nullable(),
});

const tags = ["Settings"];

/** Install-wide settings, for platform admins. */
export const settingsController = new Elysia({ prefix: "/settings" })
  .use(authHub)
  .get("/auth", ({ auth }) => AuthSettingsService.get(auth), {
    auth: true,
    response: { 200: AuthSettingsView, ...errors },
    detail: {
      tags,
      summary: "Sign-in settings",
      description:
        "`settings` is what is stored (env defaults until changed), `effective` what applies after missing " +
        "integrations (Google, GitHub, Turnstile keys) switch their options off.",
    },
  })
  .put("/auth", ({ auth, body }) => AuthSettingsService.update(auth, body), {
    auth: true,
    body: AuthSettingsPatchSchema,
    response: { 200: AuthSettingsView, ...errors },
    detail: {
      tags,
      summary: "Change sign-in settings",
      description:
        "Send only the fields to change. Applies at once in this process and within 15 s in every other " +
        "API process. Refused if no sign-in method would remain.",
    },
  })
  .get("/branding", ({ auth }) => BrandingService.get(auth), {
    auth: true,
    response: { 200: BrandingView, ...errors },
    detail: { tags, summary: "Branding set in the dashboard" },
  })
  .put("/branding", ({ auth, body }) => BrandingService.update(auth, body), {
    auth: true,
    body: BrandingOverridesSchema,
    response: { 200: BrandingView, ...errors },
    detail: {
      tags,
      summary: "Replace the branding set in the dashboard",
      description:
        "Replaces the whole stored value; `{}` goes back to branding.json and the defaults. Images are data " +
        "URLs (PNG, JPEG, WebP, GIF or SVG, up to 256 KB) or https URLs.",
    },
  });

/** Branding for every visitor: the dashboard reads it before its first render. */
export const brandingPublicController = new Elysia({ prefix: "/branding" }).get(
  "/",
  () => BrandingService.publicView(),
  {
    response: { 200: BrandingView, 500: ErrorModel.internal },
    detail: { tags: ["Settings"], summary: "Branding set in the dashboard (public)" },
  },
);

/** The public part, used by the sign-in page before anyone is signed in. */
export const authConfigController = new Elysia({ prefix: "/auth" }).get(
  "/config",
  () => AuthSettingsService.publicConfig(),
  {
    response: { 200: AuthPublicConfig, 500: ErrorModel.internal },
    detail: { tags: ["Auth"], summary: "Sign-in options for this install (public)" },
  },
);
