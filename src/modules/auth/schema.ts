import { z } from "zod";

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
  scopes: z.array(z.string()),
});

export const AuthModel = {
  registerBody: z.object({
    email: z.string().email(),
    name: z.string().min(1).max(120).optional(),
    scopes: z.array(z.string()).optional(),
  }),
  loginBody: z.object({
    token: z.string().min(16),
  }),
  meResponse: z.object({
    user: UserSchema,
    auth: AuthStateSchema,
  }),
  registerResponse: z.object({
    user: UserSchema,
    auth: AuthStateSchema,
    apiKey: z.object({
      id: z.string(),
      name: z.string(),
      keyPrefix: z.string(),
      token: z.string(),
      scopes: z.array(z.string()),
      expiresAt: z.string().datetime().nullable(),
      createdAt: z.string().datetime(),
    }),
  }),
  createApiKeyBody: z.object({
    name: z.string().min(1).max(120),
    scopes: z.array(z.string()).optional(),
    expiresAt: z.string().datetime().nullable().optional(),
  }),
  createApiKeyResponse: z.object({
    id: z.string(),
    name: z.string(),
    keyPrefix: z.string(),
    token: z.string(),
    scopes: z.array(z.string()),
    expiresAt: z.string().datetime().nullable(),
    createdAt: z.string().datetime(),
  }),
};

export type AuthModel = {
  registerBody: z.infer<typeof AuthModel.registerBody>;
  loginBody: z.infer<typeof AuthModel.loginBody>;
  meResponse: z.infer<typeof AuthModel.meResponse>;
  registerResponse: z.infer<typeof AuthModel.registerResponse>;
  createApiKeyBody: z.infer<typeof AuthModel.createApiKeyBody>;
};
