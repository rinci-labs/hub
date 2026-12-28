import { ApiUnreachableError } from "./api-error";
import { defaultApiBase } from "./config";

/** API key or service key used to sign in (session storage only). */
export const tokenKey = "rinci-hub-token";

export function storedToken(): string | null {
  return sessionStorage.getItem(tokenKey);
}

/**
 * Whether there is a session to restore: a stored key, or a Better Auth
 * cookie (which scripts cannot see, so the API is asked). It is a plain fetch
 * so that signed-out visitors download neither the API client nor the Better
 * Auth client. Throws ApiUnreachableError when the API does not answer.
 */
export async function hasSession(timeoutMs = 8000): Promise<boolean> {
  if (storedToken()) return true;
  let response: Response;
  try {
    response = await fetch(`${defaultApiBase.replace(/\/$/, "")}/api/identity/get-session`, {
      credentials: "include",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new ApiUnreachableError(error);
  }
  if (response.status >= 500) throw new ApiUnreachableError();
  if (!response.ok) return false;
  return Boolean(await response.json().catch(() => null));
}
