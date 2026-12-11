import { z } from "zod";
import { AUTH_SCOPES } from "./types";

const AuthScopeSchema = z.enum(AUTH_SCOPES);
const AuthScopesSchema = z.array(AuthScopeSchema);

const UserSchema = z.object({
  id: z.string(),
  email: z.string().email(),
  name: z.string().nullable().optional(),
  role: z.enum(["admin", "manager", "user", "service"]),
});

const AuthStateSchema = z.object({
  method: z.enum(["service_key", "api_key", "session"]),
  provider: z.enum(["internal", "better-auth"]),
  providerId: z.string().nullable().optional(),
  scopes: AuthScopesSchema,
});

const TenantSummarySchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  role: z.enum(["owner", "admin", "member"]),
});

const ApiKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  keyPrefix: z.string(),
  token: z.string(),
  scopes: AuthScopesSchema,
  expiresAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});

const RevokedApiKeySchema = ApiKeySchema.omit({ token: true }).extend({
  revokedAt: z.string().datetime(),
});

const ApiKeyStatusSchema = z.enum(["active", "expired", "revoked"]);

/** A key as listed or edited: never carries the token or its hash. */
const ApiKeySummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  keyPrefix: z.string(),
  scopes: AuthScopesSchema,
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime().nullable(),
  lastUsedAt: z.string().datetime().nullable(),
  revokedAt: z.string().datetime().nullable(),
  status: ApiKeyStatusSchema,
  owner: z.object({
    id: z.string(),
    email: z.string(),
    name: z.string().nullable(),
  }),
});

export const AuthModel = {
  apiKeyParams: z.object({
    id: z.string().min(1),
  }),
  registerBody: z.object({
    email: z.string().email(),
    name: z.string().min(1).max(120).optional(),
    scopes: AuthScopesSchema.optional(),
  }),
  meResponse: z.object({
    user: UserSchema,
    auth: AuthStateSchema,
    tenant: TenantSummarySchema.nullable(),
    platformAdmin: z.boolean(),
  }),
  registerResponse: z.object({
    user: UserSchema,
    auth: AuthStateSchema,
    tenant: TenantSummarySchema.nullable(),
    platformAdmin: z.boolean(),
    apiKey: ApiKeySchema,
  }),
  createApiKeyBody: z.object({
    name: z.string().min(1).max(120),
    scopes: AuthScopesSchema.optional(),
    expiresAt: z.string().datetime().nullable().optional(),
  }),
  createApiKeyResponse: ApiKeySchema,
  revokeApiKeyResponse: RevokedApiKeySchema,
  renewApiKeyResponse: ApiKeySchema.extend({
    revokedKeyId: z.string(),
  }),
  listApiKeysQuery: z.object({
    all: z
      .union([z.boolean(), z.enum(["true", "false"])])
      .transform((value) => value === true || value === "true")
      .optional(),
  }),
  listApiKeysResponse: z.object({
    apiKeys: z.array(ApiKeySummarySchema),
    all: z.boolean(),
  }),
  updateApiKeyBody: z
    .object({
      name: z.string().trim().min(1).max(120).optional(),
      scopes: AuthScopesSchema.min(1).optional(),
      expiresAt: z.string().datetime().nullable().optional(),
    })
    .refine(
      (body) => body.name !== undefined || body.scopes !== undefined || body.expiresAt !== undefined,
      { message: "Nothing to update: send name, scopes or expiresAt" },
    ),
  apiKeySummary: ApiKeySummarySchema,
};

export type AuthModel = {
  apiKeyParams: z.infer<typeof AuthModel.apiKeyParams>;
  registerBody: z.infer<typeof AuthModel.registerBody>;
  meResponse: z.infer<typeof AuthModel.meResponse>;
  registerResponse: z.infer<typeof AuthModel.registerResponse>;
  createApiKeyBody: z.infer<typeof AuthModel.createApiKeyBody>;
  createApiKeyResponse: z.infer<typeof AuthModel.createApiKeyResponse>;
  revokeApiKeyResponse: z.infer<typeof AuthModel.revokeApiKeyResponse>;
  renewApiKeyResponse: z.infer<typeof AuthModel.renewApiKeyResponse>;
  listApiKeysQuery: z.infer<typeof AuthModel.listApiKeysQuery>;
  listApiKeysResponse: z.infer<typeof AuthModel.listApiKeysResponse>;
  updateApiKeyBody: z.infer<typeof AuthModel.updateApiKeyBody>;
  apiKeySummary: z.infer<typeof AuthModel.apiKeySummary>;
};
