import { afterEach, describe, expect, it } from "bun:test";
import { createHash, createHmac } from "node:crypto";

import { amzDate, SesTransport, signV4 } from "../src/config/ses";
import { AcsTransport, parseAcsEndpoint, signAcsRequest } from "../src/config/acs";
import { bareAddress, EmailTransportError } from "../src/config/email-transport";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function stubFetch(response: () => Response): { requests: Request[] } {
  const state = { requests: [] as Request[] };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    state.requests.push(new Request(input, init));
    return response();
  }) as typeof fetch;
  return state;
}

async function sendError(send: () => Promise<unknown>): Promise<EmailTransportError> {
  try {
    await send();
  } catch (error) {
    if (error instanceof EmailTransportError) return error;
    throw error;
  }
  throw new Error("expected the send to fail");
}

const FIXED = new Date("2026-12-11T08:09:10.123Z");
const SES_SECRET = "ses-secret-key-value";
const ACS_KEY = Buffer.from("acs-access-key-bytes").toString("base64");

describe("AWS Signature Version 4", () => {
  // AWS SigV4 test suite, case "get-vanilla" (awslabs/aws-c-auth,
  // tests/aws-signing-test-suite/v4/get-vanilla/header-signed-request.txt).
  it("matches the published get-vanilla vector", () => {
    const headers = signV4(
      { method: "GET", host: "example.amazonaws.com", path: "/", body: "" },
      {
        accessKeyId: "AKIDEXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
        region: "us-east-1",
        service: "service",
      },
      new Date("2015-08-30T12:36:00Z"),
    );
    expect(headers["x-amz-date"]).toBe("20150830T123600Z");
    expect(headers.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, " +
        "SignedHeaders=host;x-amz-date, " +
        "Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
    );
  });

  it("formats the amz date without separators or milliseconds", () => {
    expect(amzDate(FIXED)).toBe("20261211T080910Z");
  });
});

describe("SesTransport", () => {
  const transport = () =>
    new SesTransport(
      { region: "eu-west-1", accessKeyId: "AKIATEST", secretAccessKey: SES_SECRET, configurationSet: "hub" },
      () => FIXED,
    );

  it("posts a signed SendEmail request to the regional endpoint", async () => {
    const state = stubFetch(() => Response.json({ MessageId: "ses-msg-1" }));
    const result = await transport().send({
      from: '"Acme" <noreply@acme.dev>',
      to: "user@example.com",
      subject: "Hello",
      text: "World",
      html: "<p>World</p>",
    });

    expect(result.messageId).toBe("ses-msg-1");
    const request = state.requests[0]!;
    expect(request.method).toBe("POST");
    expect(request.url).toBe("https://email.eu-west-1.amazonaws.com/v2/email/outbound-emails");
    expect(request.headers.get("content-type")).toBe("application/json");
    expect(request.headers.get("x-amz-date")).toBe("20261211T080910Z");

    const body = await request.text();
    expect(JSON.parse(body)).toEqual({
      FromEmailAddress: '"Acme" <noreply@acme.dev>',
      Destination: { ToAddresses: ["user@example.com"] },
      Content: {
        Simple: {
          Subject: { Data: "Hello", Charset: "UTF-8" },
          Body: {
            Text: { Data: "World", Charset: "UTF-8" },
            Html: { Data: "<p>World</p>", Charset: "UTF-8" },
          },
        },
      },
      ConfigurationSetName: "hub",
    });

    // The signature must match one computed for the body that was sent.
    const expected = signV4(
      {
        method: "POST",
        host: "email.eu-west-1.amazonaws.com",
        path: "/v2/email/outbound-emails",
        headers: { "content-type": "application/json" },
        body,
      },
      { accessKeyId: "AKIATEST", secretAccessKey: SES_SECRET, region: "eu-west-1", service: "ses" },
      FIXED,
    );
    const authorization = request.headers.get("authorization")!;
    expect(authorization).toBe(expected.authorization!);
    expect(authorization).toStartWith(
      "AWS4-HMAC-SHA256 Credential=AKIATEST/20261211/eu-west-1/ses/aws4_request, " +
        "SignedHeaders=content-type;host;x-amz-date, Signature=",
    );
    expect(authorization).not.toContain(SES_SECRET);
  });

  it("leaves out the HTML part and the configuration set when not given", async () => {
    const state = stubFetch(() => Response.json({ MessageId: "m" }));
    await new SesTransport({ region: "us-east-1", accessKeyId: "AKIA", secretAccessKey: "s" }).send({
      from: "a@acme.dev",
      to: "b@example.com",
      subject: "S",
      text: "T",
    });
    const body = JSON.parse(await state.requests[0]!.text());
    expect(body.Content.Simple.Body).toEqual({ Text: { Data: "T", Charset: "UTF-8" } });
    expect("ConfigurationSetName" in body).toBe(false);
  });

  it("rejects a malformed region before any request", () => {
    expect(() => new SesTransport({ region: "evil.com/", accessKeyId: "A", secretAccessKey: "s" })).toThrow(
      /region/,
    );
  });

  it("treats other 4xx answers as permanent, with the SES message", async () => {
    stubFetch(
      () =>
        new Response(JSON.stringify({ message: "Email address is not verified." }), {
          status: 400,
          headers: { "x-amzn-ErrorType": "MessageRejected:http://internal.amazon.com/" },
        }),
    );
    const error = await sendError(() =>
      transport().send({ from: "a@acme.dev", to: "b@example.com", subject: "S", text: "T" }),
    );
    expect(error.retryable).toBe(false);
    expect(error.status).toBe(400);
    expect(error.message).toBe("SES send failed (400): MessageRejected: Email address is not verified.");
    expect(error.message).not.toContain(SES_SECRET);
  });

  it("treats 429 and 5xx answers as retryable", async () => {
    for (const status of [429, 500, 503]) {
      stubFetch(() => new Response(JSON.stringify({ message: "slow down" }), { status }));
      const error = await sendError(() =>
        transport().send({ from: "a@acme.dev", to: "b@example.com", subject: "S", text: "T" }),
      );
      expect(error.retryable).toBe(true);
      expect(error.status).toBe(status);
    }
  });

  it("treats a network failure as retryable", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("connect ECONNREFUSED");
    }) as unknown as typeof fetch;
    const error = await sendError(() =>
      transport().send({ from: "a@acme.dev", to: "b@example.com", subject: "S", text: "T" }),
    );
    expect(error.retryable).toBe(true);
    expect(error.message).toContain("ECONNREFUSED");
  });
});

describe("ACS endpoint", () => {
  it("accepts communication.azure.com resource endpoints", () => {
    expect(parseAcsEndpoint("https://acme.communication.azure.com")).toBe("https://acme.communication.azure.com");
    expect(parseAcsEndpoint("https://acme.communication.azure.com/")).toBe("https://acme.communication.azure.com");
    expect(parseAcsEndpoint("https://Acme.Europe.communication.azure.com/")).toBe(
      "https://acme.europe.communication.azure.com",
    );
  });

  it("rejects any other host, scheme, port, path or credentials", () => {
    for (const value of [
      "http://acme.communication.azure.com",
      "https://communication.azure.com",
      "https://acme.communication.azure.com.evil.com",
      "https://evil.com/acme.communication.azure.com",
      "https://acme.communication.azure.com:8443",
      "https://acme.communication.azure.com/emails",
      "https://user:pw@acme.communication.azure.com",
      "https://acme.communication.azure.com/?x=1",
      "https://-bad.communication.azure.com",
      "not a url",
    ]) {
      expect(parseAcsEndpoint(value)).toBeNull();
    }
  });
});

describe("ACS request signing", () => {
  it("signs method, path and query, date, host and content hash with the decoded key", () => {
    const body = '{"a":1}';
    const headers = signAcsRequest({
      method: "POST",
      host: "acme.communication.azure.com",
      pathAndQuery: "/emails:send?api-version=2023-03-31",
      body,
      accessKey: ACS_KEY,
      date: FIXED,
    });
    const hash = createHash("sha256").update(body).digest("base64");
    const date = "Fri, 11 Dec 2026 08:09:10 GMT";
    const signature = createHmac("sha256", Buffer.from(ACS_KEY, "base64"))
      .update(`POST\n/emails:send?api-version=2023-03-31\n${date};acme.communication.azure.com;${hash}`)
      .digest("base64");
    expect(headers).toEqual({
      "x-ms-date": date,
      "x-ms-content-sha256": hash,
      authorization: `HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${signature}`,
    });
  });
});

describe("AcsTransport", () => {
  const transport = () =>
    new AcsTransport({ endpoint: "https://acme.communication.azure.com/", accessKey: ACS_KEY }, () => FIXED);

  it("posts a signed send request and returns the operation id", async () => {
    const state = stubFetch(() => Response.json({ id: "op-123", status: "Running" }, { status: 202 }));
    const result = await transport().send({
      from: '"Acme Support" <support@acme.dev>',
      to: "user@example.com",
      subject: "Hello",
      text: "World",
      html: "<p>World</p>",
    });

    expect(result.messageId).toBe("op-123");
    const request = state.requests[0]!;
    expect(request.method).toBe("POST");
    expect(request.url).toBe("https://acme.communication.azure.com/emails:send?api-version=2023-03-31");
    const body = await request.text();
    expect(JSON.parse(body)).toEqual({
      senderAddress: "support@acme.dev",
      content: { subject: "Hello", plainText: "World", html: "<p>World</p>" },
      recipients: { to: [{ address: "user@example.com" }] },
    });
    const expected = signAcsRequest({
      method: "POST",
      host: "acme.communication.azure.com",
      pathAndQuery: "/emails:send?api-version=2023-03-31",
      body,
      accessKey: ACS_KEY,
      date: FIXED,
    });
    expect(request.headers.get("x-ms-date")).toBe(expected["x-ms-date"]!);
    expect(request.headers.get("x-ms-content-sha256")).toBe(expected["x-ms-content-sha256"]!);
    expect(request.headers.get("authorization")).toBe(expected.authorization!);
    expect(request.headers.get("content-type")).toBe("application/json");
    expect(request.headers.get("authorization")).not.toContain(ACS_KEY);
  });

  it("refuses an endpoint outside communication.azure.com", () => {
    expect(() => new AcsTransport({ endpoint: "https://evil.example.com", accessKey: ACS_KEY })).toThrow(
      /communication\.azure\.com/,
    );
  });

  it("maps errors to retryable and permanent failures", async () => {
    stubFetch(() =>
      Response.json({ error: { code: "DomainNotLinked", message: "The sender domain is not linked." } }, { status: 400 }),
    );
    const permanent = await sendError(() =>
      transport().send({ from: "a@acme.dev", to: "b@example.com", subject: "S", text: "T" }),
    );
    expect(permanent.retryable).toBe(false);
    expect(permanent.message).toBe("ACS send failed (400): DomainNotLinked: The sender domain is not linked.");

    stubFetch(() => new Response("", { status: 429, headers: { "x-ms-error-code": "TooManyRequests" } }));
    const limited = await sendError(() =>
      transport().send({ from: "a@acme.dev", to: "b@example.com", subject: "S", text: "T" }),
    );
    expect(limited.retryable).toBe(true);
    expect(limited.message).toContain("TooManyRequests");

    stubFetch(() => new Response("", { status: 502 }));
    expect(
      (await sendError(() => transport().send({ from: "a@acme.dev", to: "b@example.com", subject: "S" }))).retryable,
    ).toBe(true);
  });

  it("fails without retry when the accepted answer has no id", async () => {
    stubFetch(() => Response.json({ status: "Running" }, { status: 202 }));
    const error = await sendError(() =>
      transport().send({ from: "a@acme.dev", to: "b@example.com", subject: "S", text: "T" }),
    );
    expect(error.retryable).toBe(false);
  });
});

describe("bareAddress", () => {
  it("strips a display name", () => {
    expect(bareAddress('"Acme" <noreply@acme.dev>')).toBe("noreply@acme.dev");
    expect(bareAddress("Acme Support <noreply@acme.dev>")).toBe("noreply@acme.dev");
    expect(bareAddress(" noreply@acme.dev ")).toBe("noreply@acme.dev");
  });
});
