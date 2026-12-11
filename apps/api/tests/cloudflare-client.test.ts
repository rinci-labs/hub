/**
 * The Cloudflare API client against a stubbed fetch: each call's method,
 * URL, headers and body, pagination, and how Cloudflare's
 * `{ success: false, errors: [...] }` answers map to 400 and 502.
 */
import { describe, expect, it } from "bun:test";
import { AppError } from "../src/libs/errors";
import {
  CLOUDFLARE_API_BASE,
  CLOUDFLARE_TRACE_URL,
  CloudflareClient,
  detectPublicIp,
  type FetchLike,
} from "../src/modules/cloudflare/client";

const TOKEN = "cf-test-token-0123456789abcdefghij";

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };

function stub(answer: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const call: Call = {
      url: input,
      method: init?.method ?? "GET",
      headers,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return answer(call);
  };
  return { calls, fetchImpl };
}

const ok = (result: unknown, resultInfo?: unknown) =>
  Response.json({ success: true, errors: [], messages: [], result, ...(resultInfo ? { result_info: resultInfo } : {}) });

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error("expected a failure");
}

describe("CloudflareClient requests", () => {
  it("verifies the token with a Bearer header and never puts it in the URL", async () => {
    const { calls, fetchImpl } = stub(() => ok({ id: "tok", status: "active" }));
    const result = await new CloudflareClient(TOKEN, { fetch: fetchImpl }).verifyToken();
    expect(result).toEqual({ id: "tok", status: "active" });
    expect(calls[0]!.url).toBe(`${CLOUDFLARE_API_BASE}/user/tokens/verify`);
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]!.headers.accept).toBe("application/json");
    expect(calls[0]!.headers["content-type"]).toBeUndefined();
    expect(calls[0]!.url).not.toContain(TOKEN);
  });

  it("lists accounts and zones (filtered by account), following pages", async () => {
    const { calls, fetchImpl } = stub((call) => {
      const url = new URL(call.url);
      if (url.pathname.endsWith("/accounts")) return ok([{ id: "acc1", name: "Acme" }], { total_pages: 1 });
      const page = Number(url.searchParams.get("page"));
      const items = Array.from({ length: page === 1 ? 50 : 3 }, (_, index) => ({ id: `z${page}-${index}`, name: `z${index}.test` }));
      return ok(items, { page, per_page: 50, total_pages: 2 });
    });
    const cf = new CloudflareClient(TOKEN, { fetch: fetchImpl });
    expect(await cf.listAccounts()).toEqual([{ id: "acc1", name: "Acme" }]);
    expect(await cf.listZones("acc1")).toHaveLength(53);
    const zoneCalls = calls.filter((call) => new URL(call.url).pathname.endsWith("/zones"));
    expect(zoneCalls).toHaveLength(2);
    expect(new URL(zoneCalls[0]!.url).searchParams.get("account.id")).toBe("acc1");
    expect(new URL(zoneCalls[1]!.url).searchParams.get("page")).toBe("2");
    expect(new URL(calls[0]!.url).searchParams.get("per_page")).toBe("50");
  });

  it("finds tunnels by exact name, excluding deleted ones", async () => {
    const { calls, fetchImpl } = stub(() =>
      ok([
        { id: "t1", name: "rinci-hub-a", status: "healthy" },
        { id: "t2", name: "rinci-hub-a-old", status: "down" },
        { id: "t3", name: "rinci-hub-a", deleted_at: "2026-01-01T00:00:00Z" },
      ]),
    );
    const tunnels = await new CloudflareClient(TOKEN, { fetch: fetchImpl }).findTunnelsByName("acc1", "rinci-hub-a");
    expect(tunnels.map((tunnel) => tunnel.id)).toEqual(["t1"]);
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/client/v4/accounts/acc1/cfd_tunnel");
    expect(url.searchParams.get("name")).toBe("rinci-hub-a");
    expect(url.searchParams.get("is_deleted")).toBe("false");
  });

  it("creates a remotely managed tunnel, sets its ingress and reads its token", async () => {
    const { calls, fetchImpl } = stub((call) => {
      if (call.url.endsWith("/token")) return ok("tunnel-token-value");
      if (call.method === "PUT") return ok({ tunnel_id: "t1" });
      return ok({ id: "t1", name: "rinci-hub-a", status: "inactive" });
    });
    const cf = new CloudflareClient(TOKEN, { fetch: fetchImpl });
    expect(await cf.createTunnel("acc1", "rinci-hub-a")).toMatchObject({ id: "t1" });
    await cf.putTunnelIngress("acc1", "t1", "hub.example.com", "http://web:8080");
    expect(await cf.getTunnelToken("acc1", "t1")).toBe("tunnel-token-value");

    expect(calls[0]).toMatchObject({
      method: "POST",
      url: `${CLOUDFLARE_API_BASE}/accounts/acc1/cfd_tunnel`,
      body: { name: "rinci-hub-a", config_src: "cloudflare" },
    });
    expect(calls[0]!.headers["content-type"]).toBe("application/json");
    expect(calls[1]).toMatchObject({
      method: "PUT",
      url: `${CLOUDFLARE_API_BASE}/accounts/acc1/cfd_tunnel/t1/configurations`,
      body: {
        config: { ingress: [{ hostname: "hub.example.com", service: "http://web:8080" }, { service: "http_status:404" }] },
      },
    });
    expect(calls[2]).toMatchObject({ method: "GET", url: `${CLOUDFLARE_API_BASE}/accounts/acc1/cfd_tunnel/t1/token` });
  });

  it("refuses a tunnel token answer that is not a string", async () => {
    const { fetchImpl } = stub(() => ok({ token: "x" }));
    const error = await failure(new CloudflareClient(TOKEN, { fetch: fetchImpl }).getTunnelToken("acc1", "t1"));
    expect(error.statusCode).toBe(502);
  });

  it("lists, creates and updates DNS records", async () => {
    const { calls, fetchImpl } = stub((call) => {
      if (call.method === "GET") {
        return ok([
          { id: "r1", type: "A", name: "hub.example.com", content: "203.0.113.5", proxied: true },
          { id: "r2", type: "A", name: "other.example.com", content: "203.0.113.6" },
        ]);
      }
      return ok({ id: "r9", ...(call.body as object) });
    });
    const cf = new CloudflareClient(TOKEN, { fetch: fetchImpl });
    expect((await cf.listDnsRecords("z1", "hub.example.com")).map((record) => record.id)).toEqual(["r1"]);
    const record = { type: "A", name: "hub.example.com", content: "203.0.113.7", proxied: true };
    await cf.createDnsRecord("z1", record);
    await cf.updateDnsRecord("z1", "r1", record);

    const list = new URL(calls[0]!.url);
    expect(list.pathname).toBe("/client/v4/zones/z1/dns_records");
    expect(list.searchParams.get("name")).toBe("hub.example.com");
    expect(calls[1]).toMatchObject({ method: "POST", url: `${CLOUDFLARE_API_BASE}/zones/z1/dns_records`, body: { ...record, ttl: 1 } });
    expect(calls[2]).toMatchObject({ method: "PATCH", url: `${CLOUDFLARE_API_BASE}/zones/z1/dns_records/r1`, body: { ...record, ttl: 1 } });
  });

  it("lists, reads and creates Turnstile widgets", async () => {
    const { calls, fetchImpl } = stub((call) => {
      if (call.method === "POST") return ok({ sitekey: "0xSITE", secret: "0xSECRET", name: "w", domains: ["hub.example.com"] });
      if (call.url.includes("/widgets/")) return ok({ sitekey: "0xSITE", secret: "0xSECRET", name: "w", domains: [] });
      return ok([{ sitekey: "0xSITE", name: "w", domains: ["hub.example.com"] }]);
    });
    const cf = new CloudflareClient(TOKEN, { fetch: fetchImpl });
    expect(await cf.listTurnstileWidgets("acc1")).toHaveLength(1);
    expect((await cf.getTurnstileWidget("acc1", "0xSITE")).secret).toBe("0xSECRET");
    const created = await cf.createTurnstileWidget("acc1", { name: "w", domains: ["hub.example.com"], mode: "managed" });
    expect(created).toMatchObject({ sitekey: "0xSITE", secret: "0xSECRET" });

    expect(new URL(calls[0]!.url).pathname).toBe("/client/v4/accounts/acc1/challenges/widgets");
    expect(calls[1]!.url).toBe(`${CLOUDFLARE_API_BASE}/accounts/acc1/challenges/widgets/0xSITE`);
    expect(calls[2]).toMatchObject({
      method: "POST",
      url: `${CLOUDFLARE_API_BASE}/accounts/acc1/challenges/widgets`,
      body: { name: "w", domains: ["hub.example.com"], mode: "managed" },
    });
  });
});

describe("CloudflareClient error mapping", () => {
  const errorBody = { success: false, errors: [{ code: 9109, message: "Invalid access token" }], messages: [], result: null };

  it("maps a refused request (4xx) to 400 with Cloudflare's message", async () => {
    const { fetchImpl } = stub(() => Response.json(errorBody, { status: 403 }));
    const error = await failure(new CloudflareClient(TOKEN, { fetch: fetchImpl }).verifyToken());
    expect(error.statusCode).toBe(400);
    expect(error.message).toContain("Invalid access token (code 9109)");
    expect(error.message).not.toContain(TOKEN);
  });

  it("maps success:false in a 200 answer to 400", async () => {
    const { fetchImpl } = stub(() => Response.json({ ...errorBody, errors: [{ code: 81057, message: "Record already exists." }] }));
    const error = await failure(new CloudflareClient(TOKEN, { fetch: fetchImpl }).listAccounts());
    expect(error.statusCode).toBe(400);
    expect(error.message).toContain("Record already exists.");
  });

  it("maps Cloudflare failures (5xx) and rate limits (429) to 502 with the message", async () => {
    for (const status of [500, 503, 429]) {
      const { fetchImpl } = stub(() =>
        Response.json({ ...errorBody, errors: [{ code: 10000, message: "Internal error" }] }, { status }),
      );
      const error = await failure(new CloudflareClient(TOKEN, { fetch: fetchImpl }).listAccounts());
      expect(error.statusCode).toBe(502);
      expect(error.message).toContain("Internal error");
    }
  });

  it("maps network errors, timeouts and unreadable answers to 502", async () => {
    const network = stub(() => Promise.reject(new TypeError("fetch failed")));
    expect((await failure(new CloudflareClient(TOKEN, { fetch: network.fetchImpl }).listAccounts())).statusCode).toBe(502);

    const timeout = stub(() => Promise.reject(Object.assign(new Error("timeout"), { name: "TimeoutError" })));
    const timedOut = await failure(new CloudflareClient(TOKEN, { fetch: timeout.fetchImpl }).listAccounts());
    expect(timedOut.statusCode).toBe(502);
    expect(timedOut.message).toContain("timed out");

    const html = stub(() => new Response("<html>bad gateway</html>", { status: 502 }));
    const bad = await failure(new CloudflareClient(TOKEN, { fetch: html.fetchImpl }).listAccounts());
    expect(bad.statusCode).toBe(502);
    expect(bad.message).toContain("HTTP 502");

    const garbage = stub(() => new Response("not json", { status: 200 }));
    expect((await failure(new CloudflareClient(TOKEN, { fetch: garbage.fetchImpl }).verifyToken())).statusCode).toBe(502);
  });
});

describe("detectPublicIp", () => {
  it("reads the ip= line of the trace", async () => {
    const { calls, fetchImpl } = stub(() => new Response("fl=1\nh=1.1.1.1\nip=203.0.113.9\nts=1\n"));
    expect(await detectPublicIp(fetchImpl)).toBe("203.0.113.9");
    expect(calls[0]!.url).toBe(CLOUDFLARE_TRACE_URL);
    const v6 = stub(() => new Response("ip=2001:db8::5\n"));
    expect(await detectPublicIp(v6.fetchImpl)).toBe("2001:db8::5");
  });

  it("answers 502 without a usable ip line or when the trace fails", async () => {
    expect((await failure(detectPublicIp(stub(() => new Response("h=x\n")).fetchImpl))).statusCode).toBe(502);
    expect((await failure(detectPublicIp(stub(() => new Response("ip=nope\n")).fetchImpl))).statusCode).toBe(502);
    expect((await failure(detectPublicIp(stub(() => Promise.reject(new Error("down"))).fetchImpl))).statusCode).toBe(502);
  });
});
