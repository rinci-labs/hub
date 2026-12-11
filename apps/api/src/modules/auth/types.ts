import type { TenantSettings } from "../../db/schema";

export type AuthMethod = "service_key" | "api_key" | "session";
export type UserRole = "admin" | "manager" | "user" | "service";
export type AuthProvider = "internal" | "better-auth";
export type TenantRole = "owner" | "admin" | "member";
export const AUTH_SCOPES = [
  "*",
  "user",
  "emails:send",
  "tasks:enqueue",
  "ai:invoke",
  "workflows:run",
  "services:invoke",
] as const;
export type AuthScope = (typeof AUTH_SCOPES)[number];

export interface AuthUser {
  id: string;
  email: string;
  name?: string | null;
  role: UserRole;
}

export interface AuthTenant {
  id: string;
  slug: string;
  name: string;
  role: TenantRole;
  settings: TenantSettings;
}

export interface AuthContext {
  user: AuthUser;
  method: AuthMethod;
  provider: AuthProvider;
  providerId?: string;
  apiKeyId?: string;
  scopes: AuthScope[];
  /**
   * The tenant this request acts on. API keys are bound to one tenant; SSO and
   * service-key callers pick one with the `x-tenant-id` header (id or slug).
   * Null only for SSO users who belong to no tenant yet.
   */
  tenant: AuthTenant | null;
}

/** Platform operators: may act on any tenant and manage platform settings. */
export function isPlatformAdmin(user: Pick<AuthUser, "role">): boolean {
  return user.role === "admin" || user.role === "manager" || user.role === "service";
}
