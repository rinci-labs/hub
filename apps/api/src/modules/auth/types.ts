export type AuthMethod = "service_key" | "api_key" | "sso_header";
export type UserRole = "admin" | "manager" | "user" | "service";
export type AuthProvider = "internal" | "sso" | "oauth";
export const AUTH_SCOPES = ["*", "user", "emails:send", "tasks:enqueue"] as const;
export type AuthScope = (typeof AUTH_SCOPES)[number];

export interface AuthUser {
  id: string;
  email: string;
  name?: string | null;
  role: UserRole;
}

export interface AuthContext {
  user: AuthUser;
  method: AuthMethod;
  provider: AuthProvider;
  providerId?: string;
  apiKeyId?: string;
  scopes: AuthScope[];
}
