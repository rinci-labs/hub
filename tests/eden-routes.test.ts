import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { edenTreaty } from "@elysia/eden";

import { app, type App } from "../src/app";
import { EmailProviderConfigStore } from "../src/config/email-providers";
import { AuthRepository } from "../src/modules/auth/repository";
import { EmailService } from "../src/modules/email/service";
import { TaskService } from "../src/modules/tasks/service";
import { logger } from "../src/libs/logger";
import type { AuthMethod } from "../src/modules/auth/types";
import type { UserRole } from "../src/modules/auth/types";

const BASE_URL = "http://localhost:18080";
const API_TOKEN = "hub_test_token_abcdefghijklmnopqrstuvwxyz123456";
const INVALID_API_TOKEN = "hub_test_token_invalid_abcdefghijklmnopqrstuvwxyz";
const SERVICE_TOKEN = "change-this-to-a-long-random-secret";

const now = new Date("2026-05-26T00:00:00.000Z");

type UpsertUserInput = Parameters<typeof AuthRepository.upsertUser>[0];
type CreateApiKeyInput = Parameters<typeof AuthRepository.createApiKey>[0];
type DbUser = NonNullable<
  Awaited<ReturnType<typeof AuthRepository.upsertUser>>
>;
type ApiKeyWithUser = NonNullable<
  Awaited<ReturnType<typeof AuthRepository.findApiKeyByHash>>
>;
type ApiKeyRecord = NonNullable<
  Awaited<ReturnType<typeof AuthRepository.createApiKey>>
>;
type DashboardSummary = NonNullable<
  Awaited<ReturnType<typeof AuthRepository.getDashboard>>
>;
type ListUsageItem = Awaited<
  ReturnType<typeof AuthRepository.listUsage>
>[number];
type ListLogItem = Awaited<ReturnType<typeof AuthRepository.listLogs>>[number];
type EmailEventRecord = {
  id: string;
  userId: string | null;
  apiKeyId: string | null;
  requestId: string | null;
  jobId: string | null;
  to: string;
  subject: string;
  status: "queued" | "processing" | "sent" | "failed";
  provider: "smtp" | "zoho" | "resend" | null;
  messageId: string | null;
  error: string | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
};

const client = edenTreaty<App>(BASE_URL);

const authHeaders = (token: string = SERVICE_TOKEN) => ({
  authorization: `Bearer ${token}`,
});

async function sha256(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

const baseUser = {
  id: "user-1",
  email: "team@rin.ci",
  name: "Rinci",
  status: "active" as const,
  createdAt: now,
  updatedAt: now,
  lastSeenAt: now,
};

const user: DbUser = { ...baseUser, role: "user" };
const serviceUser: DbUser = {
  ...baseUser,
  id: "svc-1",
  email: "service@rinci.local",
  role: "service",
};

const apiKeyRecord = (input?: Partial<ApiKeyRecord>): ApiKeyRecord => ({
  id: "key-1",
  userId: input?.userId ?? user.id,
  name: input?.name ?? "Default key",
  keyPrefix: input?.keyPrefix ?? "hub_test_pre",
  keyHash: input?.keyHash ?? "hash",
  scopes: input?.scopes ?? ["user", "emails:send"],
  createdAt: input?.createdAt ?? now,
  lastUsedAt: input?.lastUsedAt ?? now,
  expiresAt: input?.expiresAt ?? null,
  revokedAt: input?.revokedAt ?? null,
});

let validApiKeyHash = "";
let allowUserUpsert = true;
let allowApiKeyCreation = true;
let currentApiKeyScopes = ["user", "emails:send"];
let createdApiKeyInput: CreateApiKeyInput | undefined;
let recordedEmailEvents: EmailEventRecord[] = [];
const redisStore = new Map<string, string>();

const originalWarn = logger.warn.bind(logger);
const originalError = logger.error.bind(logger);
const originalInfo = logger.info.bind(logger);
const originalEmailSend = EmailService.send.bind(EmailService);
const originalTaskEnqueue = TaskService.enqueueWebhookTask.bind(TaskService);
const originalTelegramTaskEnqueue = TaskService.enqueueTelegramTask.bind(TaskService);
const originalSendTaskEnqueue = TaskService.enqueueTask.bind(TaskService);
let server: ReturnType<typeof app.listen>;

AuthRepository.safe = async <T>(p: Promise<T>, fallback: T): Promise<T> => {
  try {
    return await p;
  } catch {
    return fallback;
  }
};

AuthRepository.upsertUser = async (
  input: UpsertUserInput,
): Promise<DbUser | null> => {
  if (!allowUserUpsert) return null;

  const role: UserRole = input.role ?? "user";
  const base = role === "service" ? serviceUser : user;

  return {
    ...base,
    email: (input.email ?? base.email).toLowerCase(),
    name: input.name ?? base.name,
    role,
  };
};

AuthRepository.findApiKeyByHash = async (
  keyHash: string,
): Promise<ApiKeyWithUser | null> => {
  if (keyHash !== validApiKeyHash) return null;

  return {
    ...apiKeyRecord({ keyHash }),
    scopes: currentApiKeyScopes,
    user,
  };
};

AuthRepository.createApiKey = async (
  input: CreateApiKeyInput,
): Promise<ApiKeyRecord | null> => {
  createdApiKeyInput = input;
  if (!allowApiKeyCreation) return null;

  return apiKeyRecord({
    id: "key-2",
    userId: input.userId,
    name: input.name,
    keyHash: input.keyHash,
    keyPrefix: input.keyPrefix,
    scopes: input.scopes,
    expiresAt: input.expiresAt ?? null,
    lastUsedAt: null,
  });
};

AuthRepository.recordAuthEvent = async (): Promise<void> => {};
AuthRepository.recordUsage = async (): Promise<void> => {};
AuthRepository.recordLog = async (): Promise<void> => {};
(AuthRepository as typeof AuthRepository & {
  recordEmailEvent: (
    input: Omit<EmailEventRecord, "id" | "createdAt"> & {
      auth?: { user: { id: string }; apiKeyId?: string };
    },
  ) => Promise<void>;
}).recordEmailEvent = async (input): Promise<void> => {
  const { auth, ...event } = input;
  recordedEmailEvents.push({
    ...event,
    userId: event.userId ?? auth?.user.id ?? null,
    apiKeyId: event.apiKeyId ?? auth?.apiKeyId ?? null,
    id: `email-event-${recordedEmailEvents.length + 1}`,
    createdAt: now,
  });
};

AuthRepository.listUsage = async (): Promise<ListUsageItem[]> => [
  {
    id: "usage-1",
    userId: user.id,
    apiKeyId: "key-1",
    authMethod: "api_key" as AuthMethod,
    requestId: "req-1",
    method: "GET",
    path: "/api/auth/me",
    statusCode: 200,
    durationMs: 12,
    ip: "127.0.0.1",
    userAgent: "bun-test",
    errorCode: null,
    createdAt: now,
  },
];

AuthRepository.listLogs = async (): Promise<ListLogItem[]> => [
  {
    id: "log-1",
    level: "info",
    message: "ok",
    requestId: "req-1",
    userId: user.id,
    path: "/api/auth/me",
    metadata: {},
    createdAt: now,
  },
];

(AuthRepository as typeof AuthRepository & {
  listEmailEvents: (userId: string | undefined, limit: number) => Promise<EmailEventRecord[]>;
}).listEmailEvents = async (): Promise<EmailEventRecord[]> => [
  {
    id: "email-event-1",
    userId: user.id,
    apiKeyId: "key-1",
    requestId: "req-1",
    jobId: "job-1",
    to: "team@example.com",
    subject: "Welcome",
    status: "sent",
    provider: "smtp",
    messageId: "smtp-message-1",
    error: null,
    metadata: {},
    createdAt: now,
  },
];

AuthRepository.getDashboard = async (
  userId?: string,
): Promise<DashboardSummary | null> => {
  if (userId === "force-null") return null;

  return {
    totals: { requests: 1, requests24h: 1, errors24h: 0 },
    recentUsage: [
      {
        id: "usage-1",
        userId: user.id,
        apiKeyId: "key-1",
        authMethod: "api_key",
        requestId: "req-1",
        method: "GET",
        path: "/api/auth/me",
        statusCode: 200,
        durationMs: 12,
        userAgent: "bun-test",
        ip: "127.0.0.1",
        errorCode: null,
        createdAt: now,
      },
    ],
  };
};

beforeAll(async () => {
  process.env.SERVICE_KEY = SERVICE_TOKEN;
  validApiKeyHash = await sha256(API_TOKEN);
  EmailProviderConfigStore.useRedisClientForTests({
    get: async (key: string) => redisStore.get(key) ?? null,
    set: async (key: string, value: string) => {
      redisStore.set(key, value);
      return "OK";
    },
  });
  logger.info = (() => {}) as typeof logger.info;
  logger.warn = (() => {}) as typeof logger.warn;
  logger.error = (() => {}) as typeof logger.error;
  server = app.listen(18080);
});

beforeEach(() => {
  allowUserUpsert = true;
  allowApiKeyCreation = true;
  currentApiKeyScopes = ["user", "emails:send"];
  createdApiKeyInput = undefined;
  recordedEmailEvents = [];
  redisStore.clear();
  EmailService.send = originalEmailSend;
  TaskService.enqueueWebhookTask = originalTaskEnqueue;
  TaskService.enqueueTelegramTask = originalTelegramTaskEnqueue;
  TaskService.enqueueTask = originalSendTaskEnqueue;
});

afterAll(() => {
  server?.stop(true);
  EmailProviderConfigStore.useRedisClientForTests(null);
  EmailService.send = originalEmailSend;
  TaskService.enqueueWebhookTask = originalTaskEnqueue;
  TaskService.enqueueTelegramTask = originalTelegramTaskEnqueue;
  TaskService.enqueueTask = originalSendTaskEnqueue;
  logger.info = originalInfo;
  logger.warn = originalWarn;
  logger.error = originalError;
});

describe("auth routes", () => {
  it("logs in with a real matching API key hash", async () => {
    const res = await client.api.auth.login.post({ token: API_TOKEN });

    expect(res.status).toBe(200);
    expect(res.data?.user.email).toBe(user.email);
    expect(res.data?.auth.method).toBe("api_key");
    expect(res.data?.auth.scopes).toContain("emails:send");
  });

  it("rejects an API key token whose hash is not found", async () => {
    const res = await client.api.auth.login.post({ token: INVALID_API_TOKEN });

    expect(res.status).toBe(401);
    expect(res.error?.value).toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("returns the service identity for the service bearer token", async () => {
    const res = await client.api.auth.me.get({
      $headers: authHeaders(),
    });

    expect(res.status).toBe(200);
    expect(res.data?.user.role).toBe("service");
    expect(res.data?.auth.method).toBe("service_key");
    expect(res.data?.auth.scopes).toEqual(["*"]);
  });

  it("registers a user and returns a generated API key", async () => {
    const res = await client.api.auth.register.post({
      email: "new@rin.ci",
      name: "New User",
      $headers: authHeaders(),
    });

    expect(res.status).toBe(200);
    expect(res.data?.user.email).toBe("new@rin.ci");
    expect(res.data?.apiKey.token).toStartWith("hub_");
    expect(createdApiKeyInput).toMatchObject({
      userId: user.id,
      name: "Default login key",
      scopes: ["user", "emails:send"],
    });
  });

  it("registers a user with requested API key scopes", async () => {
    const scopes = ["user", "tasks:enqueue"];

    const res = await client.api.auth.register.post({
      email: "new@rin.ci",
      name: "New User",
      scopes,
      $headers: authHeaders(),
    });

    expect(res.status).toBe(200);
    expect(res.data?.auth.scopes).toEqual(scopes);
    expect(res.data?.apiKey.scopes).toEqual(scopes);
    expect(createdApiKeyInput).toMatchObject({
      userId: user.id,
      name: "Default login key",
      scopes,
    });
  });

  it("returns 503 when user registration storage is unavailable", async () => {
    allowUserUpsert = false;

    const res = await client.api.auth.register.post({
      email: "new@rin.ci",
      name: "New User",
      $headers: authHeaders(),
    });

    expect(res.status).toBe(503);
    expect(res.error?.value).toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
  });

  it("returns 503 when API key creation storage is unavailable", async () => {
    allowApiKeyCreation = false;

    const res = await client.api.auth.register.post({
      email: "new@rin.ci",
      name: "New User",
      $headers: authHeaders(),
    });

    expect(res.status).toBe(503);
    expect(res.error?.value).toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
    expect(createdApiKeyInput).toMatchObject({
      userId: user.id,
      name: "Default login key",
    });
  });
});

describe("protected routes", () => {
  it("require bearer auth", async () => {
    const endpoints = [
      () => client.api.auth.me.get(),
      () => client.api.dashboard.get({ query: { scope: "mine", limit: 10 } }),
      () =>
        client.api.dashboard.usage.get({ query: { scope: "mine", limit: 10 } }),
      () =>
        client.api.dashboard.logs.get({ query: { scope: "mine", limit: 10 } }),
      () =>
        client.api.emails.send.post({
          to: "test@example.com",
          subject: "Hello",
          body: "World",
        }),
      () =>
        client.api.tasks.post({
          kind: "webhook",
          name: "repos.clean",
          webhook: { url: "https://example.com/hooks/hub" },
        }),
      () =>
        client.api.tasks.post({
          kind: "telegram",
          name: "notifications.telegram.reminder",
          payload: {
            url: "https://api.telegram.org/bottest-token/sendMessage",
            body: {
              chat_id: "-5218051725",
              text: "Event reminder",
            },
          },
        }),
      () => client.api.emails.providers.get(),
      () =>
        client.api.emails.providers.put({
          order: ["smtp", "resend"],
        }),
      () =>
        client.api.auth.register.post({
          email: "new@rin.ci",
          name: "New User",
        }),
    ];

    for (const call of endpoints) {
      const res = await call();
      expect(res.status).toBe(401);
      expect(res.error?.value).toMatchObject({ code: "UNAUTHORIZED" });
    }
  });

  it("serves dashboard data through the typed Eden client", async () => {
    const res = await client.api.dashboard.get({
      $query: { scope: "mine", limit: 10 },
      $headers: authHeaders(API_TOKEN),
    });

    expect(res.status).toBe(200);
    expect(res.data?.totals.requests).toBe(1);
    expect(res.data?.recentUsage[0]?.createdAt).toBe(now.toISOString());
  });

  it("returns usage and logs lists through the typed Eden client", async () => {
    const usage = await client.api.dashboard.usage.get({
      $query: { scope: "mine", limit: 10 },
      $headers: authHeaders(API_TOKEN),
    });
    const logs = await client.api.dashboard.logs.get({
      $query: { scope: "mine", limit: 10 },
      $headers: authHeaders(API_TOKEN),
    });

    expect(usage.status).toBe(200);
    expect(usage.data?.usage[0]?.path).toBe("/api/auth/me");
    expect(logs.status).toBe(200);
    expect(logs.data?.logs[0]?.message).toBe("ok");
  });

  it("returns email send events through the dashboard", async () => {
    const res = await client.api.dashboard["email-events"].get({
      $query: { scope: "mine", limit: 10 },
      $headers: authHeaders(API_TOKEN),
    });

    expect(res.status).toBe(200);
    expect(res.data?.emailEvents[0]).toMatchObject({
      to: "team@example.com",
      subject: "Welcome",
      status: "sent",
      provider: "smtp",
      messageId: "smtp-message-1",
    });
    expect(res.data?.emailEvents[0]?.createdAt).toBe(now.toISOString());
  });

  it("requires the user scope for account dashboard APIs", async () => {
    currentApiKeyScopes = ["emails:send"];

    const res = await client.api.dashboard.get({
      $query: { scope: "mine", limit: 10 },
      $headers: authHeaders(API_TOKEN),
    });

    expect(res.status).toBe(403);
    expect(res.error?.value).toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("email routes", () => {
  it("returns non-secret provider setup state", async () => {
    const res = await client.api.emails.providers.get({
      $headers: authHeaders(),
    });

    expect(res.status).toBe(200);
    expect(res.data?.primary).toBe("smtp");
    expect(res.data?.providers.map((provider) => provider.name)).toEqual([
      "smtp",
      "resend",
      "zoho",
    ]);
    expect(JSON.stringify(res.data)).not.toContain("change-me");
    expect(JSON.stringify(res.data)).not.toContain("re_");
  });

  it("updates provider ordering and enabled state in Redis", async () => {
    const res = await client.api.emails.providers.put({
      order: ["resend", "smtp"],
      enabled: { smtp: false, resend: true, zoho: true },
      $headers: authHeaders(),
    });

    expect(res.status).toBe(200);
    expect(res.data?.order).toEqual(["resend"]);
    expect(res.data?.providers.map((provider) => provider.name)).toEqual([
      "resend",
      "smtp",
      "zoho",
    ]);
    expect(res.data?.providers.find((provider) => provider.name === "smtp")?.role).toBe(
      "disabled",
    );

    const followUp = await client.api.emails.providers.get({
      $headers: authHeaders(),
    });

    expect(followUp.data?.order).toEqual(["resend"]);
  });

  it("requires manager access to update provider routing", async () => {
    const res = await client.api.emails.providers.put({
      order: ["resend", "smtp"],
      $headers: authHeaders(API_TOKEN),
    });

    expect(res.status).toBe(403);
    expect(res.error?.value).toMatchObject({ code: "FORBIDDEN" });
  });

  it("accepts HTML email content in the body field", async () => {
    let sentBody: Parameters<typeof EmailService.send>[0] | undefined;

    EmailService.send = (async (body) => {
      sentBody = body;
      return { queued: true };
    }) as typeof EmailService.send;

    const res = await client.api.emails.send.post({
      to: "team@example.com",
      subject: "HTML",
      body: "<h1>Welcome</h1>",
      $headers: authHeaders(),
    });

    expect(res.status).toBe(200);
    expect(res.data).toEqual({ queued: true });
    expect(sentBody).toMatchObject({
      body: "<h1>Welcome</h1>",
    });
  });

  it("records queued email events with the authenticated user context", async () => {
    EmailService.send = (async () => {
      return { queued: true };
    }) as typeof EmailService.send;

    const res = await client.api.emails.send.post({
      to: "team@example.com",
      subject: "Track me",
      body: "Welcome",
      $headers: authHeaders(API_TOKEN),
    });

    expect(res.status).toBe(200);
    expect(recordedEmailEvents[0]).toMatchObject({
      userId: user.id,
      apiKeyId: "key-1",
      to: "team@example.com",
      subject: "Track me",
      status: "queued",
      provider: null,
      messageId: null,
      error: null,
      metadata: {
        body: "Welcome",
        account: "default",
        hasAdhocSmtp: false,
      },
    });
  });

  it("accepts display-name sender strings", async () => {
    let sentBody: Parameters<typeof EmailService.send>[0] | undefined;

    EmailService.send = (async (body) => {
      sentBody = body;
      return { queued: true };
    }) as typeof EmailService.send;

    const from = "Rinci <hello@mailer.kta.blue>";
    const res = await client.api.emails.send.post({
      from,
      to: "team@example.com",
      subject: "Custom sender",
      body: "Welcome",
      $headers: authHeaders(),
    });

    expect(res.status).toBe(200);
    expect(sentBody?.from).toBe(from);
  });

  it("requires the emails:send scope to send with an account API key", async () => {
    currentApiKeyScopes = ["user"];

    const res = await client.api.emails.send.post({
      to: "team@example.com",
      subject: "Scoped",
      body: "Welcome",
      $headers: authHeaders(API_TOKEN),
    });

    expect(res.status).toBe(403);
    expect(res.error?.value).toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("task routes", () => {
  it("queues scheduled notification webhook tasks through the root tasks API", async () => {
    currentApiKeyScopes = ["user", "tasks:enqueue"];
    let queued:
      | {
          body: Parameters<typeof TaskService.enqueueTask>[0];
          opts: Parameters<typeof TaskService.enqueueTask>[1];
        }
      | undefined;

    TaskService.enqueueTask = (async (body, opts) => {
      queued = { body, opts };
      return { queued: true };
    }) as typeof TaskService.enqueueTask;

    const res = await client.api.tasks.post({
      kind: "webhook",
      name: "notifications.send",
      webhook: { url: "https://example.com/hooks/hub" },
      payload: { channel: "email", template: "digest" },
      schedule: {
        cron: "*/15 * * * *",
        timezone: "Asia/Jakarta",
        startAt: "2026-06-01T00:00:00.000Z",
        endAt: "2026-06-30T00:00:00.000Z",
        limit: 20,
        runImmediately: true,
        key: "daily-digest",
      },
      $headers: authHeaders(API_TOKEN),
    });

    expect(res.status).toBe(200);
    expect(res.data).toEqual({ queued: true });
    expect(queued).toMatchObject({
      body: {
        kind: "webhook",
        name: "notifications.send",
        webhook: { url: "https://example.com/hooks/hub" },
        payload: { channel: "email", template: "digest" },
        schedule: {
          cron: "*/15 * * * *",
          timezone: "Asia/Jakarta",
          startAt: "2026-06-01T00:00:00.000Z",
          endAt: "2026-06-30T00:00:00.000Z",
          limit: 20,
          runImmediately: true,
          key: "daily-digest",
        },
      },
      opts: {
        auth: {
          user: { id: user.id },
          apiKeyId: "key-1",
        },
      },
    });
  });

  it("requires the tasks:enqueue scope for account API keys", async () => {
    currentApiKeyScopes = ["user"];

    const res = await client.api.tasks.post({
      kind: "webhook",
      name: "code.optimize",
      webhook: { url: "https://example.com/hooks/hub" },
      $headers: authHeaders(API_TOKEN),
    });

    expect(res.status).toBe(403);
    expect(res.error?.value).toMatchObject({ code: "FORBIDDEN" });
  });

  it("queues direct Telegram reminder tasks through the root tasks API", async () => {
    currentApiKeyScopes = ["user", "tasks:enqueue"];
    let queued:
      | {
          body: Parameters<typeof TaskService.enqueueTask>[0];
          opts: Parameters<typeof TaskService.enqueueTask>[1];
        }
      | undefined;

    TaskService.enqueueTask = (async (body, opts) => {
      queued = { body, opts };
      return { queued: true };
    }) as typeof TaskService.enqueueTask;

    const res = await client.api.tasks.post({
      kind: "telegram",
      name: "notifications.telegram.reminder",
      payload: {
        url: "https://api.telegram.org/bottest-token/sendMessage",
        body: {
          chat_id: "-5218051725",
          text: "Event reminder",
          disable_notification: true,
        },
      },
      schedule: {
        everyMinutes: 1,
        eventEndsAt: "2026-06-01T12:00:00.000Z",
        endBeforeSeconds: 3600,
        timezone: "Asia/Jakarta",
        key: "event-1-telegram-reminders",
      },
      $headers: authHeaders(API_TOKEN),
    });

    expect(res.status).toBe(200);
    expect(res.data).toEqual({ queued: true });
    expect(queued).toMatchObject({
      body: {
        kind: "telegram",
        name: "notifications.telegram.reminder",
        payload: {
          url: "https://api.telegram.org/bottest-token/sendMessage",
          body: {
            chat_id: "-5218051725",
            text: "Event reminder",
            disable_notification: true,
          },
        },
      },
      opts: {
        auth: {
          user: { id: user.id },
          apiKeyId: "key-1",
        },
      },
    });
  });

  it("does not expose task-type-specific or send routes", async () => {
    const headers = authHeaders(API_TOKEN);

    const [webhook, telegram, send] = await Promise.all([
      fetch(`${BASE_URL}/api/tasks/webhook`, {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          kind: "webhook",
          name: "repos.clean",
          webhook: { url: "https://example.com/hooks/hub" },
        }),
      }),
      fetch(`${BASE_URL}/api/tasks/telegram`, {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          kind: "telegram",
          name: "notifications.telegram.reminder",
          payload: {
            url: "https://api.telegram.org/bottest-token/sendMessage",
            body: { chat_id: "-5218051725", text: "Event reminder" },
          },
        }),
      }),
      fetch(`${BASE_URL}/api/tasks/send`, {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          kind: "telegram",
          name: "notifications.telegram.reminder",
          payload: {
            url: "https://api.telegram.org/bottest-token/sendMessage",
            body: { chat_id: "-5218051725", text: "Event reminder" },
          },
        }),
      }),
    ]);

    expect(webhook.status).toBe(404);
    expect(telegram.status).toBe(404);
    expect(send.status).toBe(404);
  });
});

describe("fallback routing", () => {
  it("returns the standard not-found schema for unknown routes", async () => {
    const res = await fetch(`${BASE_URL}/api/not-found`);

    expect(res.status).toBe(404);

    const body = await res.json();
    expect(body).toMatchObject({
      code: "NOT_FOUND",
      error: "NOT_FOUND",
    });
  });
});
