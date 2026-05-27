export type AuthMethod = "service_key" | "api_key" | "sso_header";
export type UserRole = "admin" | "manager" | "user" | "service";
export type AuthProvider = "internal" | "sso" | "oauth";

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
  scopes: string[];
}
