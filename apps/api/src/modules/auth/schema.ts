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
  method: z.enum(["service_key", "api_key", "sso_header"]),
  provider: z.enum(["internal", "sso", "oauth"]),
  providerId: z.string().nullable().optional(),
  scopes: AuthScopesSchema,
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

export const AuthModel = {
  registerBody: z.object({
    email: z.string().email(),
    name: z.string().min(1).max(120).optional(),
    scopes: AuthScopesSchema.optional(),
  }),
  meResponse: z.object({
    user: UserSchema,
    auth: AuthStateSchema,
  }),
  registerResponse: z.object({
    user: UserSchema,
    auth: AuthStateSchema,
    apiKey: ApiKeySchema,
  }),
  createApiKeyBody: z.object({
    name: z.string().min(1).max(120),
    scopes: AuthScopesSchema.optional(),
    expiresAt: z.string().datetime().nullable().optional(),
  }),
  createApiKeyResponse: ApiKeySchema,
};

export type AuthModel = {
  registerBody: z.infer<typeof AuthModel.registerBody>;
  meResponse: z.infer<typeof AuthModel.meResponse>;
  registerResponse: z.infer<typeof AuthModel.registerResponse>;
  createApiKeyBody: z.infer<typeof AuthModel.createApiKeyBody>;
};
