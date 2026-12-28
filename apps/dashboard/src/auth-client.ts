import { createAuthClient } from "better-auth/react";
import { organizationClient, twoFactorClient } from "better-auth/client/plugins";
import { ApiUnreachableError } from "./api-error";
import { defaultApiBase } from "./config";

/**
 * Better Auth reports what the server answers as `{ error }` but rejects when
 * there is no answer, which left forms silent. Report both the same way.
 */
async function identityFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  try {
    const response = await fetch(input, init);
    // A 5xx without JSON is the error page of a proxy or tunnel, not the API.
    if (response.status < 500 || response.headers.get("content-type")?.includes("json")) return response;
  } catch (error) {
    if (init?.signal?.aborted) throw error;
  }
  return Response.json({ message: new ApiUnreachableError().message }, { status: 503 });
}

/**
 * Better Auth client for the hub's identity routes (`/api/identity`).
 *
 * Only identity calls are reachable on the server: sign-up/in/out, social
 * sign-in, sessions, email verification, password reset, and getting,
 * accepting or declining an invitation, and two-factor sign-in. Tenants,
 * members and API keys go
 * through the hub API (`ApiClient`), never through this client.
 */
export const authClient = createAuthClient({
  baseURL: defaultApiBase.replace(/\/$/, ""),
  basePath: "/api/identity",
  fetchOptions: { credentials: "include", customFetchImpl: identityFetch },
  plugins: [
    organizationClient(),
    // Sign-in answers `twoFactorRedirect` when the account has 2FA on; the
    // sign-in page then asks for the code instead of navigating away.
    twoFactorClient({ onTwoFactorRedirect: () => undefined }),
  ],
});

/** Absolute dashboard URL for a hash route, used as a Better Auth callback. */
export function dashboardUrl(hash: string): string {
  return `${window.location.origin}${window.location.pathname}${hash}`;
}

/** Message of a Better Auth `{ error }` result. */
export function authErrorMessage(
  error: { message?: string; statusText?: string; code?: string } | null | undefined,
  fallback: string,
): string {
  return error?.message || error?.statusText || fallback;
}

/**
 * Better Auth appends `?token=` / `?error=` to the callback URL's query, which
 * with hash routes lands before the hash (`/?token=x#/reset-password`).
 * Read it from both places.
 */
export function readCallbackParam(name: string): string | null {
  const search = new URLSearchParams(window.location.search);
  const hashQuery = new URLSearchParams(window.location.hash.split("?")[1] ?? "");
  return search.get(name) ?? hashQuery.get(name);
}

/** Drop Better Auth callback params (`token`, `error`, `error_description`) from the address bar. */
export function clearCallbackParams(): void {
  const search = new URLSearchParams(window.location.search);
  if (!search.has("token") && !search.has("error")) return;
  search.delete("token");
  search.delete("error");
  search.delete("error_description");
  const rest = search.toString();
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`,
  );
}
