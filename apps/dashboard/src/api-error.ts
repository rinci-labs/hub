import { defaultApiBase } from "./config";

/** Host of the hub API, for messages. */
export const apiHost = new URL(defaultApiBase).host;

/**
 * The API gave no answer of its own: no connection, a timeout, or an error
 * page from whatever stands in front of it. Kept apart from errors the API
 * reports, because it says nothing about the session or the request.
 */
export class ApiUnreachableError extends Error {
  override name = "ApiUnreachableError";

  constructor(cause?: unknown) {
    super(`The API at ${apiHost} is not answering. Try again in a moment.`, { cause });
  }
}
