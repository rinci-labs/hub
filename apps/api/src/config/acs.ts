import { createHash, createHmac } from "node:crypto";
import { bareAddress, EmailTransportError, isRetryableStatus, networkError, readJson } from "./email-transport";

export const ACS_API_VERSION = "2023-03-31";
const ACS_HOST_SUFFIX = ".communication.azure.com";

export interface AcsConfig {
  /** Resource endpoint, e.g. https://name.communication.azure.com */
  endpoint: string;
  /** Resource access key (base64). */
  accessKey: string;
}

export interface AcsSendOptions {
  from: string;
  to: string;
  subject: string;
  text?: string;
  html?: string;
}

/**
 * Parses an ACS resource endpoint. Only https URLs on a
 * `*.communication.azure.com` host, with no port, path, query or
 * credentials, are accepted. Returns the normalized origin or null.
 */
export function parseAcsEndpoint(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password || url.port || url.search || url.hash) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  const host = url.hostname.toLowerCase();
  if (!host.endsWith(ACS_HOST_SUFFIX)) return null;
  const labels = host.slice(0, -ACS_HOST_SUFFIX.length).split(".");
  if (!labels.every((label) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  return `https://${host}`;
}

/** HMAC-SHA256 request signature as described in the ACS docs ("Sign an HTTP request"). */
export function signAcsRequest(input: {
  method: string;
  host: string;
  pathAndQuery: string;
  body: string;
  accessKey: string;
  date: Date;
}): Record<string, string> {
  const msDate = input.date.toUTCString();
  const contentHash = createHash("sha256").update(input.body, "utf8").digest("base64");
  const stringToSign = `${input.method}\n${input.pathAndQuery}\n${msDate};${input.host};${contentHash}`;
  const signature = createHmac("sha256", Buffer.from(input.accessKey, "base64"))
    .update(stringToSign, "utf8")
    .digest("base64");
  return {
    "x-ms-date": msDate,
    "x-ms-content-sha256": contentHash,
    authorization: `HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${signature}`,
  };
}

/** Sends one email with the Azure Communication Services Email REST API. */
export class AcsTransport {
  private readonly origin: string;

  constructor(
    private readonly config: AcsConfig,
    private readonly now: () => Date = () => new Date(),
  ) {
    const origin = parseAcsEndpoint(config.endpoint);
    if (!origin) {
      throw new EmailTransportError("ACS endpoint must be https://<name>.communication.azure.com", false);
    }
    this.origin = origin;
  }

  async send(options: AcsSendOptions): Promise<{ messageId: string }> {
    const pathAndQuery = `/emails:send?api-version=${ACS_API_VERSION}`;
    const url = new URL(pathAndQuery, this.origin);
    const body = JSON.stringify({
      // ACS takes a bare address; the display name comes from the sender
      // configured on the verified domain.
      senderAddress: bareAddress(options.from),
      content: {
        subject: options.subject,
        ...(options.text !== undefined ? { plainText: options.text } : {}),
        ...(options.html ? { html: options.html } : {}),
      },
      recipients: { to: [{ address: options.to }] },
    });

    const headers = {
      "content-type": "application/json",
      ...signAcsRequest({
        method: "POST",
        host: url.host,
        pathAndQuery,
        body,
        accessKey: this.config.accessKey,
        date: this.now(),
      }),
    };

    let response: Response;
    try {
      response = await fetch(url, { method: "POST", headers, body });
    } catch (error) {
      throw networkError("ACS", error);
    }

    const json = await readJson(response);
    if (!response.ok) {
      const error = json?.error as { code?: unknown; message?: unknown } | undefined;
      const code = typeof error?.code === "string" ? error.code : response.headers.get("x-ms-error-code");
      const message = typeof error?.message === "string" ? error.message : response.statusText;
      throw new EmailTransportError(
        `ACS send failed (${response.status}): ${[code, message].filter(Boolean).join(": ")}`,
        isRetryableStatus(response.status),
        response.status,
      );
    }

    if (typeof json?.id !== "string") {
      throw new EmailTransportError("ACS send failed: missing operation id", false, response.status);
    }
    return { messageId: json.id };
  }
}
