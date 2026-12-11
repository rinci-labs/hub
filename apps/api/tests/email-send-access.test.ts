import "./support/eden-env";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";

import { app } from "../src/app";
import { useRedisClientForTests } from "../src/libs/redis";
import { AuthRepository } from "../src/modules/auth/repository";
import { AuthManager } from "../src/modules/auth/service";
import type { AuthContext, AuthScope, TenantRole } from "../src/modules/auth/types";
import { EmailService } from "../src/modules/email/service";

const originals = {
  authenticate: AuthManager.authenticate,
  send: EmailService.send,
  recordUsage: AuthRepository.recordUsage,
};
let caller: AuthContext;
let sent = 0;

function as(method: AuthContext["method"], role: TenantRole, scopes: AuthScope[]): AuthContext {
  return {
    user: { id: `user-${role}-${method}`, email: `${role}@acme.test`, role: "user" },
    method,
    provider: "better-auth",
    scopes,
    tenant: { id: "11111111-1111-4111-8111-111111111111", slug: "acme", name: "Acme", role, settings: {} },
  };
}

beforeAll(() => {
  // Rate limits use their in-memory fallback, not a Redis server.
  useRedisClientForTests(null);
  AuthManager.authenticate = (async () => caller) as typeof AuthManager.authenticate;
  AuthRepository.recordUsage = (async () => undefined) as typeof AuthRepository.recordUsage;
  EmailService.send = (async () => {
    sent += 1;
    return { id: "email_1", queued: true } as never;
  }) as typeof EmailService.send;
});

afterAll(() => {
  useRedisClientForTests(undefined);
  AuthManager.authenticate = originals.authenticate;
  EmailService.send = originals.send;
  AuthRepository.recordUsage = originals.recordUsage;
});

function send() {
  return app.handle(
    new Request("http://localhost/api/emails", {
      method: "POST",
      headers: { authorization: "Bearer test", "content-type": "application/json" },
      body: JSON.stringify({ from: "hello@acme.test", to: "inbox@example.test", subject: "Hi", text: "Hello" }),
    }),
  );
}

describe("who may send email", () => {
  it("lets a signed-in tenant admin send (the dashboard's test send)", async () => {
    caller = as("session", "admin", ["user"]);
    const before = sent;
    expect((await send()).status).toBe(200);
    expect(sent).toBe(before + 1);
  });

  it("refuses a signed-in member without the scope", async () => {
    caller = as("session", "member", ["user"]);
    expect((await send()).status).toBe(403);
  });

  it("still requires emails:send on API keys, whatever the role", async () => {
    caller = as("api_key", "owner", ["user"]);
    expect((await send()).status).toBe(403);
    caller = as("api_key", "member", ["user", "emails:send"]);
    expect((await send()).status).toBe(200);
  });
});
