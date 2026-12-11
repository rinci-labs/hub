import { treaty, type Treaty } from "@elysia/eden";
import type { App } from "@rinci/hub-api";

export type RinciApi = ReturnType<typeof createRinciApiClient>;
export type ApiData<T extends (...args: any[]) => any> = Treaty.Data<T>;
export type ApiError<T extends (...args: any[]) => any> = Treaty.Error<T>;

export function createRinciApiClient(baseUrl: string) {
  return treaty<App>(baseUrl.replace(/\/$/, ""));
}

export function bearerHeaders(token?: string, tenant?: string) {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  // Tenant id or slug. API keys are bound to their tenant and may omit it.
  if (tenant) headers["x-tenant-id"] = tenant;
  return Object.keys(headers).length ? headers : undefined;
}

export function unwrapEden<T>(
  result: { data: T | null; error: unknown; status: number },
): T {
  if (!result.error && result.data !== null) return result.data;

  const error = result.error as {
    value?: { error?: { message?: string }; message?: string; requestId?: string };
    message?: string;
  } | null;
  const message =
    error?.value?.error?.message
    ?? error?.value?.message
    ?? error?.message
    ?? `Request failed with status ${result.status}`;

  const requestId = error?.value?.requestId;
  throw new Error(requestId ? `${message} (request ${requestId})` : message);
}
