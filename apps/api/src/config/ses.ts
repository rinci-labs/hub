import { createHash, createHmac } from "node:crypto";
import { EmailTransportError, isRetryableStatus, networkError, readJson } from "./email-transport";

/** AWS region names such as "us-east-1" or "ap-southeast-2". */
export const AWS_REGION_PATTERN = /^[a-z]{2}(-[a-z]+)+-\d$/;

export interface SesConfig {
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  configurationSet?: string;
}

export interface SesSendOptions {
  from: string;
  to: string;
  subject: string;
  text?: string;
  html?: string;
}

export interface SigV4Request {
  method: string;
  host: string;
  /** Path as sent, already URI-encoded. */
  path: string;
  /** Query string without "?", already in canonical (sorted, encoded) form. */
  query?: string;
  /** Headers to sign besides host and x-amz-date. Names are lower-cased. */
  headers?: Record<string, string>;
  body: string;
}

export interface SigV4Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service: string;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hmac(key: string | Buffer, value: string): Buffer {
  return createHmac("sha256", key).update(value, "utf8").digest();
}

/** "20150830T123600Z" for a Date. */
export function amzDate(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/**
 * AWS Signature Version 4 for a single request. Returns the headers to send:
 * `x-amz-date` and `authorization`, plus the signed headers passed in.
 */
export function signV4(
  request: SigV4Request,
  credentials: SigV4Credentials,
  now: Date,
): Record<string, string> {
  const timestamp = amzDate(now);
  const day = timestamp.slice(0, 8);

  const headers: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(request.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value.trim()]),
    ),
    host: request.host,
    "x-amz-date": timestamp,
  };
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((name) => `${name}:${headers[name]}\n`).join("");
  const signedHeaders = names.join(";");

  const canonicalRequest = [
    request.method,
    request.path,
    request.query ?? "",
    canonicalHeaders,
    signedHeaders,
    sha256Hex(request.body),
  ].join("\n");

  const scope = `${day}/${credentials.region}/${credentials.service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", timestamp, scope, sha256Hex(canonicalRequest)].join("\n");

  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, day), credentials.region), credentials.service),
    "aws4_request",
  );
  const signature = createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");

  const { host: _host, ...sent } = headers;
  return {
    ...sent,
    authorization:
      `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

/** Sends one email with the Amazon SES API v2 `SendEmail` action over HTTPS. */
export class SesTransport {
  constructor(
    private readonly config: SesConfig,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (!AWS_REGION_PATTERN.test(config.region)) {
      throw new EmailTransportError(`SES region "${config.region}" is not valid`, false);
    }
  }

  /** The host comes from the region only, never from tenant input. */
  get host(): string {
    return `email.${this.config.region}.amazonaws.com`;
  }

  async send(options: SesSendOptions): Promise<{ messageId: string }> {
    const path = "/v2/email/outbound-emails";
    const body = JSON.stringify({
      FromEmailAddress: options.from,
      Destination: { ToAddresses: [options.to] },
      Content: {
        Simple: {
          Subject: { Data: options.subject, Charset: "UTF-8" },
          Body: {
            ...(options.text !== undefined ? { Text: { Data: options.text, Charset: "UTF-8" } } : {}),
            ...(options.html ? { Html: { Data: options.html, Charset: "UTF-8" } } : {}),
          },
        },
      },
      ...(this.config.configurationSet ? { ConfigurationSetName: this.config.configurationSet } : {}),
    });

    const headers = signV4(
      { method: "POST", host: this.host, path, headers: { "content-type": "application/json" }, body },
      {
        accessKeyId: this.config.accessKeyId,
        secretAccessKey: this.config.secretAccessKey,
        region: this.config.region,
        service: "ses",
      },
      this.now(),
    );

    let response: Response;
    try {
      response = await fetch(`https://${this.host}${path}`, { method: "POST", headers, body });
    } catch (error) {
      throw networkError("SES", error);
    }

    const json = await readJson(response);
    if (!response.ok) {
      // SES v2 errors carry a "message" field and the error type in a header
      // [unverified: checked against no live SES response].
      const message = json?.message ?? json?.Message;
      const type = response.headers.get("x-amzn-errortype")?.split(":")[0];
      const detail = [type, typeof message === "string" ? message : response.statusText]
        .filter(Boolean)
        .join(": ");
      throw new EmailTransportError(
        `SES send failed (${response.status}): ${detail}`,
        isRetryableStatus(response.status),
        response.status,
      );
    }

    if (typeof json?.MessageId !== "string") {
      throw new EmailTransportError("SES send failed: missing MessageId", false, response.status);
    }
    return { messageId: json.MessageId };
  }
}
