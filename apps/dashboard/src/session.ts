import { api, toSession, type AuthSession } from "./api";
import { ApiUnreachableError } from "./api-error";
import { authClient } from "./auth-client";
import { storedToken, tokenKey } from "./session-probe";

/** Tenant (slug) the dashboard last acted on. */
export const tenantKey = "rinci-hub-tenant";

export function rememberTenant(session: AuthSession): void {
  if (session.tenant) sessionStorage.setItem(tenantKey, session.tenant.slug);
  else sessionStorage.removeItem(tenantKey);
}

/**
 * Load the dashboard session from `/auth/me`. `token` is a bearer token; null
 * means the Better Auth session cookie. When the saved tenant is gone or no
 * longer accessible, fall back to the caller's default tenant.
 */
export async function loadSession(
  token: string | null,
  tenant: string | null = sessionStorage.getItem(tenantKey),
): Promise<AuthSession> {
  const load = (target: string | null) =>
    api
      .withToken(token, target)
      .me()
      .then((result) => toSession(token ?? "", result));
  try {
    return await load(tenant);
  } catch (error) {
    if (!tenant || error instanceof ApiUnreachableError) throw error;
    sessionStorage.removeItem(tenantKey);
    return load(null);
  }
}

/**
 * Session for a stored token, else for the Better Auth cookie, else null.
 * Call it once `hasSession()` says there is something to restore. Throws
 * ApiUnreachableError when the API does not answer: an outage must not sign
 * anyone out.
 */
export async function restoreSession(): Promise<AuthSession | null> {
  const token = storedToken();
  if (token) {
    try {
      return await loadSession(token);
    } catch (error) {
      if (error instanceof ApiUnreachableError) throw error;
      sessionStorage.removeItem(tokenKey);
      sessionStorage.removeItem(tenantKey);
    }
  }
  try {
    return await loadSession(null);
  } catch (error) {
    if (error instanceof ApiUnreachableError) throw error;
    return null;
  }
}

/** Sign out of both the stored token and the Better Auth session. */
export async function signOut(): Promise<void> {
  sessionStorage.removeItem(tokenKey);
  sessionStorage.removeItem(tenantKey);
  await authClient.signOut().catch(() => undefined);
}
