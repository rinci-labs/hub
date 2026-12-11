import { SERVICE_TOKEN } from "./support/eden-env";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { defaultKeyHasher } from "@better-auth/api-key";
import { edenTreaty } from "@elysia/eden";

import { app, type App } from "../src/app";
import { EmailProviderConfigStore } from "../src/config/email-providers";
import { resetEnvForTests } from "../src/config/env";
import { AuthRepository } from "../src/modules/auth/repository";
import { TenantRepository } from "../src/modules/tenants/repository";
import { DEFAULT_TENANT_ID } from "../src/db/schema";
import { EmailService } from "../src/modules/email/service";
import { TaskService } from "../src/modules/tasks/service";
import { useAuthForTests } from "../src/libs/auth";
import { logger } from "../src/libs/logger";
import { useRedisClientForTests } from "../src/libs/redis";
import type { AuthMethod } from "../src/modules/auth/types";
import type { UserRole } from "../src/modules/auth/types";

const BASE_URL = "http://localhost:18080";
const API_TOKEN = "hub_test_token_abcdefghijklmnopqrstuvwxyz123456";
const INVALID_API_TOKEN = "hub_test_token_invalid_abcdefghijklmnopqrstuvwxyz";

const now = new Date("2026-05-26T00:00:00.000Z");

type UpsertUserInput = Parameters<typeof AuthRepository.upsertUser>[0];
type CreateApiKeyInput = Parameters<typeof AuthRepository.createApiKey>[0];
type DbUser = NonNullable<
  Awaited<ReturnType<typeof AuthRepository.upsertUser>>
>;
type ApiKeyWithOwner = NonNullable<
  Awaited<ReturnType<typeof AuthRepository.findApiKeyWithOwner>>
>;
type ApiKeyWithUser = Omit<ApiKeyWithOwner, "tenant" | "memberRole">;
type ApiKeyRecord = NonNullable<
  Awaited<ReturnType<typeof AuthRepository.createApiKey>>
>;
type DashboardSummary = NonNullable<
  Awaited<ReturnType<typeof AuthRepository.getDashboard>>
>;
type DashboardAnalytics = NonNullable<
  Awaited<ReturnType<typeof AuthRepository.getAnalytics>>
>;
type ListUsageItem = Awaited<
  ReturnType<typeof AuthRepository.listUsage>
>[number];
type ListLogItem = Awaited<ReturnType<typeof AuthRepository.listLogs>>[number];
type ListUserItem = Awaited<ReturnType<typeof AuthRepository.listTenantUsers>>[number];
type ListApiKeyItem = Awaited<ReturnType<typeof AuthRepository.listApiKeys>>[number];
type EmailEventRecord = {
  id: string;
  tenantId: string | null;
  providerId: string | null;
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

/** Cookie the Better Auth stub accepts as a signed-in dashboard session. */
const SESSION_COOKIE = "better-auth.session_token=test-session";
const sessionHeaders = (extra: Record<string, string> = {}) => ({
  cookie: SESSION_COOKIE,
  ...extra,
});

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

const defaultTenant = {
  id: DEFAULT_TENANT_ID,
  slug: "default",
  name: "Default",
  status: "active" as const,
  settings: {},
  createdAt: now,
  updatedAt: now,
};

const apiKeyRecord = (input?: Partial<ApiKeyRecord>): ApiKeyRecord => ({
  id: "key-1",
  tenantId: input?.tenantId ?? DEFAULT_TENANT_ID,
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
let currentMemberRole: "owner" | "admin" | "member" | null = "member";
let existingUserByEmail: DbUser | null = null;
let sessionUser: { id: string; email: string; emailVerified: boolean } | null = null;
let dbUsers = new Map<string, DbUser>();
let userMemberships: Array<{ tenant: typeof defaultTenant; role: "owner" | "admin" | "member" }> = [];
let membershipRoles = new Map<string, "owner" | "admin" | "member">();
let verifiedDomainClaim: { tenantId: string; domain: string } | null = null;
let addedMembers: Array<{ tenantId: string; userId: string; role: string }> = [];
let authCalls: Array<{ name: string; headers?: Headers; body?: unknown }> = [];
let identityHandlerPaths: string[] = [];
let allowUserUpsert = true;
let allowApiKeyCreation = true;
let currentApiKeyScopes = ["user", "emails:send"];
let createdApiKeyInput: CreateApiKeyInput | undefined;
let revokedApiKeyId: string | undefined;
let recordedEmailEvents: EmailEventRecord[] = [];
const redisStore = new Map<string, string>();

const originalWarn = logger.warn.bind(logger);
const originalError = logger.error.bind(logger);
const originalDatabaseUrl = process.env.DATABASE_URL;
const originalInfo = logger.info.bind(logger);
const originalEmailSend = EmailService.send.bind(EmailService);
const originalTaskEnqueue = TaskService.enqueueWebhookTask.bind(TaskService);
const originalTelegramTaskEnqueue = TaskService.enqueueTelegramTask.bind(TaskService);
const originalSendTaskEnqueue = TaskService.enqueueTask.bind(TaskService);
let server: ReturnType<typeof app.listen>;

function createRedisTestClient() {
  const expiries = new Map<string, number>();

  return {
    ping: async () => "PONG",
    get: async (key: string) => redisStore.get(key) ?? null,
    incr: async (key: string) => {
      const next = Number(redisStore.get(key) ?? "0") + 1;
      redisStore.set(key, String(next));
      return next;
    },
    pttl: async (key: string) => {
      const expiresAt = expiries.get(key);
      if (!expiresAt) return -1;
      return Math.max(0, expiresAt - Date.now());
    },
    pexpire: async (key: string, ttl: number) => {
      if (!redisStore.has(key)) return 0;
      expiries.set(key, Date.now() + ttl);
      return 1;
    },
    set: async (key: string, value: string) => {
      redisStore.set(key, value);
      return "OK";
    },
  };
}

// This file stubs repository methods for the whole file. Keep the real ones
// so afterAll can put them back: other test files share these objects.
function snapshotStatics(target: object): Array<[string, unknown]> {
  return Object.getOwnPropertyNames(target)
    .filter((name) => !["length", "name", "prototype"].includes(name))
    .map((name) => [name, (target as Record<string, unknown>)[name]]);
}
const realAuthRepository = snapshotStatics(AuthRepository);
const realTenantRepository = snapshotStatics(TenantRepository);

AuthRepository.safe = async <T>(p: Promise<T>, fallback: T): Promise<T> => {
  try {
    return await p;
  } catch {
    return fallback;
  }
};

TenantRepository.findByIdOrSlug = async (value) =>
  value === "default" || value === DEFAULT_TENANT_ID ? defaultTenant : null;
TenantRepository.findById = async (id) => (id === DEFAULT_TENANT_ID ? defaultTenant : null);
TenantRepository.findDefault = async () => defaultTenant;
TenantRepository.listForUser = async () => userMemberships as never;
TenantRepository.getMembership = async (tenantId, userId) =>
  membershipRoles.get(`${tenantId}:${userId}`) ?? null;
TenantRepository.addMemberIfAbsent = async (tenantId, userId, role) => {
  addedMembers.push({ tenantId, userId, role });
};
TenantRepository.listVerifiedDomainNames = async () => [];
// Invitations: any id is treated as belonging to the requested tenant.
TenantRepository.findInvitation = async (tenantId, id) => ({ id, tenantId }) as never;
TenantRepository.findVerifiedDomain = async (domain) =>
  verifiedDomainClaim && verifiedDomainClaim.domain === domain ? (verifiedDomainClaim as never) : null;
TenantRepository.findUserByEmail = async (email) =>
  (existingUserByEmail && existingUserByEmail.email === email.toLowerCase()
    ? existingUserByEmail
    : null) as never;

/**
 * Better Auth stand-in: verifies API keys the way the api-key plugin does
 * (defaultKeyHasher of the presented token against the stored hash), reads
 * the session from the stub cookie, and records invitation calls.
 */
const betterAuthStub = {
  api: {
    verifyApiKey: async ({ body }: { body: { key: string } }) => {
      authCalls.push({ name: "verifyApiKey" });
      const hash = await defaultKeyHasher(body.key);
      return hash === validApiKeyHash
        ? { valid: true, error: null, key: { id: "key-1" } }
        : { valid: false, error: { message: "Invalid API key", code: "INVALID_API_KEY" }, key: null };
    },
    getSession: async ({ headers }: { headers: Headers }) => {
      authCalls.push({ name: "getSession", headers });
      if (!sessionUser || !headers.get("cookie")?.includes(SESSION_COOKIE)) return null;
      return {
        user: { ...sessionUser, name: "Session User", createdAt: now, updatedAt: now },
        session: { id: "session-1", userId: sessionUser.id, token: "test-session", expiresAt: now },
      };
    },
    createInvitation: async ({ headers, body }: { headers: Headers; body: { email: string; role: string } }) => {
      authCalls.push({ name: "createInvitation", headers, body });
      return {
        id: "invite-1",
        email: body.email,
        role: body.role,
        status: "pending",
        expiresAt: now,
        createdAt: now,
      };
    },
    cancelInvitation: async ({ headers, body }: { headers: Headers; body: unknown }) => {
      authCalls.push({ name: "cancelInvitation", headers, body });
      return null;
    },
  },
  handler: async (request: Request) => {
    identityHandlerPaths.push(new URL(request.url).pathname);
    return Response.json({ handledBy: "better-auth" });
  },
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

AuthRepository.findApiKeyWithOwner = async (
  id: string,
): Promise<ApiKeyWithOwner | null> => {
  if (id !== "key-1") return null;

  return {
    ...apiKeyRecord({ keyHash: validApiKeyHash }),
    scopes: currentApiKeyScopes,
    user,
    tenant: defaultTenant,
    memberRole: currentMemberRole,
  } as ApiKeyWithOwner;
};

AuthRepository.findUserById = async (id: string): Promise<DbUser | null> =>
  dbUsers.get(id) ?? null;

AuthRepository.createApiKey = async (
  input: CreateApiKeyInput,
): Promise<ApiKeyRecord | null> => {
  createdApiKeyInput = input;
  if (!allowApiKeyCreation) return null;

  return apiKeyRecord({
    id: "key-2",
    tenantId: input.tenantId,
    userId: input.userId,
    name: input.name,
    keyHash: input.keyHash,
    keyPrefix: input.keyPrefix,
    scopes: input.scopes,
    expiresAt: input.expiresAt ?? null,
    lastUsedAt: null,
  });
};

(AuthRepository as typeof AuthRepository & {
  findApiKeyById: (id: string) => Promise<ApiKeyWithUser | null>;
  revokeApiKey: (id: string) => Promise<ApiKeyRecord | null>;
}).findApiKeyById = async (id): Promise<ApiKeyWithUser | null> => {
  if (id !== "key-1") return null;
  return {
    ...apiKeyRecord({
      id,
      revokedAt: revokedApiKeyId === id ? now : null,
    }),
    scopes: currentApiKeyScopes,
    user,
  };
};

(AuthRepository as typeof AuthRepository & {
  revokeApiKey: (id: string) => Promise<ApiKeyRecord | null>;
}).revokeApiKey = async (id): Promise<ApiKeyRecord | null> => {
  if (id !== "key-1") return null;
  revokedApiKeyId = id;
  return apiKeyRecord({ id, revokedAt: now });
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
    tenantId: event.tenantId ?? DEFAULT_TENANT_ID,
    providerId: event.providerId ?? null,
    userId: event.userId ?? auth?.user.id ?? null,
    apiKeyId: event.apiKeyId ?? auth?.apiKeyId ?? null,
    id: `email-event-${recordedEmailEvents.length + 1}`,
    createdAt: now,
  });
};

AuthRepository.listUsage = async (): Promise<ListUsageItem[]> => [
  {
    id: "usage-1",
    tenantId: DEFAULT_TENANT_ID,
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
    tenantId: DEFAULT_TENANT_ID,
    level: "info",
    message: "ok",
    requestId: "req-1",
    userId: user.id,
    path: "/api/auth/me",
    metadata: {},
    createdAt: now,
  },
];

AuthRepository.listTenantUsers = async (): Promise<ListUserItem[]> => [
  {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    tenantRole: "member",
    status: user.status,
    apiKeyCount: 1,
    requestCount: 4,
    emailCount: 2,
    lastSeenAt: now,
    createdAt: now,
  },
  {
    id: serviceUser.id,
    email: serviceUser.email,
    name: serviceUser.name,
    role: serviceUser.role,
    tenantRole: "owner",
    status: serviceUser.status,
    apiKeyCount: 0,
    requestCount: 3,
    emailCount: 0,
    lastSeenAt: now,
    createdAt: now,
  },
];

AuthRepository.listApiKeys = async (): Promise<ListApiKeyItem[]> => [
  {
    id: "key-1",
    userId: user.id,
    userEmail: user.email,
    userName: user.name,
    userRole: user.role,
    name: "Default key",
    keyPrefix: "hub_test_pre",
    scopes: ["user", "emails:send"],
    createdAt: now,
    lastUsedAt: now,
    expiresAt: null,
    revokedAt: null,
  },
];

(AuthRepository as typeof AuthRepository & {
  listEmailEvents: (scope: unknown, limit: number) => Promise<EmailEventRecord[]>;
}).listEmailEvents = async (): Promise<EmailEventRecord[]> => [
  {
    id: "email-event-1",
    tenantId: DEFAULT_TENANT_ID,
    providerId: null,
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

(AuthRepository as typeof AuthRepository & {
  findEmailEventById: (
    id: string,
    scope: { tenantId: string; userId?: string },
  ) => Promise<EmailEventRecord | null>;
}).findEmailEventById = async (
  id: string,
  scope: { tenantId: string; userId?: string },
): Promise<EmailEventRecord | null> => {
  const userId = scope.userId;
  if (id === "failed-email-event" && (!userId || userId === user.id)) {
    return {
      id,
      tenantId: DEFAULT_TENANT_ID,
      providerId: null,
      userId: user.id,
      apiKeyId: "key-1",
      requestId: "req-1",
      jobId: "job-1",
      to: "team@example.com",
      subject: "Retry me",
      status: "failed",
      provider: "smtp",
      messageId: null,
      error: "SMTP failed",
      metadata: {
        body: "Please retry",
        from: "Rinci <hello@mail.rin.ci>",
        account: "hello",
      },
      createdAt: now,
    };
  }

  if (id === "sent-email-event") {
    return {
      id,
      tenantId: DEFAULT_TENANT_ID,
      providerId: null,
      userId: user.id,
      apiKeyId: "key-1",
      requestId: "req-1",
      jobId: "job-1",
      to: "team@example.com",
      subject: "Already sent",
      status: "sent",
      provider: "smtp",
      messageId: "message-1",
      error: null,
      metadata: { body: "Already sent" },
      createdAt: now,
    };
  }

  return null;
};

AuthRepository.getDashboard = async (scope): Promise<DashboardSummary | null> => {
  if (scope.userId === "force-null") return null;

  return {
    totals: {
      requests: 1,
      requests24h: 1,
      errors24h: 0,
      emails: 1,
      emails24h: 1,
      failedEmails24h: 0,
    },
    recentUsage: [
      {
        id: "usage-1",
        tenantId: DEFAULT_TENANT_ID,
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

AuthRepository.getAnalytics = async (): Promise<DashboardAnalytics | null> => ({
  range: {
    since: new Date("2026-05-25T00:00:00.000Z"),
    until: now,
  },
  totals: {
    requests: 4,
    errors: 1,
    emails: 2,
    failedEmails: 1,
    activeUsers: 1,
    averageDurationMs: 24,
    failureRate: 0.25,
  },
  requestsByStatus: [
    { name: "200", count: 3 },
    { name: "500", count: 1 },
  ],
  emailsByStatus: [
    { name: "sent", count: 1 },
    { name: "failed", count: 1 },
  ],
  emailsByProvider: [
    { name: "smtp", count: 1 },
    { name: "pending", count: 1 },
  ],
  topRoutes: [
    {
      path: "/api/auth/me",
      method: "GET",
      requests: 4,
      errors: 1,
      averageDurationMs: 24,
    },
  ],
});

beforeAll(async () => {
  process.env.SERVICE_KEY = SERVICE_TOKEN;
  delete process.env.DATABASE_URL;
  resetEnvForTests();
  validApiKeyHash = await defaultKeyHasher(API_TOKEN);
  useAuthForTests(betterAuthStub as never);
  useRedisClientForTests(createRedisTestClient());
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
  revokedApiKeyId = undefined;
  recordedEmailEvents = [];
  currentMemberRole = "member";
  existingUserByEmail = null;
  sessionUser = null;
  dbUsers = new Map([[user.id, user]]);
  userMemberships = [{ tenant: defaultTenant, role: "member" }];
  membershipRoles = new Map([[`${DEFAULT_TENANT_ID}:${user.id}`, "member"]]);
  verifiedDomainClaim = null;
  addedMembers = [];
  authCalls = [];
  identityHandlerPaths = [];
  redisStore.clear();
  EmailService.send = originalEmailSend;
  TaskService.enqueueWebhookTask = originalTaskEnqueue;
  TaskService.enqueueTelegramTask = originalTelegramTaskEnqueue;
  TaskService.enqueueTask = originalSendTaskEnqueue;
});

afterAll(() => {
  server?.stop(true);
  for (const [name, value] of realAuthRepository) (AuthRepository as unknown as Record<string, unknown>)[name] = value;
  for (const [name, value] of realTenantRepository) (TenantRepository as unknown as Record<string, unknown>)[name] = value;
  useAuthForTests(undefined);
  EmailProviderConfigStore.useRedisClientForTests(null);
  useRedisClientForTests(undefined);
  EmailService.send = originalEmailSend;
  TaskService.enqueueWebhookTask = originalTaskEnqueue;
  TaskService.enqueueTelegramTask = originalTelegramTaskEnqueue;
  TaskService.enqueueTask = originalSendTaskEnqueue;
  logger.info = originalInfo;
  logger.warn = originalWarn;
  logger.error = originalError;
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  resetEnvForTests();
});

describe("health routes", () => {
  it("serves Kubernetes health probe path", async () => {
    const res = await fetch(`${BASE_URL}/health`);

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      name: "@rinci/hub",
      status: "unhealthy",
      checks: {
        database: { status: "unhealthy" },
        redis: { status: "healthy" },
      },
    });
  });
});

describe("cors", () => {
  it("allows dashboard requests from the custom domain", async () => {
    const res = await fetch(`${BASE_URL}/api/auth/me`, {
      method: "OPTIONS",
      headers: {
        origin: "https://in.rin.ci",
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization",
      },
    });

    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(
      "https://in.rin.ci",
    );
    expect(res.headers.get("access-control-allow-headers")).toContain(
      "authorization",
    );
  });
});

describe("auth routes", () => {
  it("logs in with a real matching API key hash", async () => {
    const res = await client.api.auth.login.post(undefined, {
      headers: authHeaders(API_TOKEN),
    });

    expect(res.status).toBe(200);
    expect(res.data?.user.email).toBe(user.email);
    expect(res.data?.auth.method).toBe("api_key");
    expect(res.data?.auth.scopes).toContain("emails:send");
  });

  it("rejects an API key token whose hash is not found", async () => {
    const res = await client.api.auth.login.post(undefined, {
      headers: authHeaders(INVALID_API_TOKEN),
    });

    expect(res.status).toBe(401);
    expect(res.error?.value).toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("logs in with the service bearer token for admin access", async () => {
    const res = await client.api.auth.login.post(undefined, {
      headers: authHeaders(),
    });

    expect(res.status).toBe(200);
    expect(res.data?.user.role).toBe("service");
    expect(res.data?.auth.method).toBe("service_key");
    expect(res.data?.auth.scopes).toEqual(["*"]);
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

  it("revokes an API key so it is no longer active", async () => {
    const res = await fetch(`${BASE_URL}/api/auth/api-keys/key-1`, {
      method: "DELETE",
      headers: authHeaders(),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id: "key-1",
      revokedAt: now.toISOString(),
    });
    expect(revokedApiKeyId).toBe("key-1");
  });

  it("renews an API key by revoking it and returning a new raw token once", async () => {
    const res = await fetch(`${BASE_URL}/api/auth/api-keys/key-1/renew`, {
      method: "POST",
      headers: authHeaders(),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      name: "Default key",
      keyPrefix: expect.any(String),
      scopes: currentApiKeyScopes,
      revokedKeyId: "key-1",
    });
    expect(body.token).toStartWith("hub_");
    expect(createdApiKeyInput).toMatchObject({
      userId: user.id,
      name: "Default key",
      scopes: currentApiKeyScopes,
    });
    expect(revokedApiKeyId).toBe("key-1");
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
        client.api.dashboard.analytics.get({
          query: { scope: "mine", limit: 10 },
        }),
      () =>
        client.api.dashboard.usage.get({ query: { scope: "mine", limit: 10 } }),
      () =>
        client.api.dashboard.logs.get({ query: { scope: "mine", limit: 10 } }),
      () => client.api.dashboard.users.get({ query: { limit: 10 } }),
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
    expect((res.data?.totals as Record<string, number> | undefined)?.emails).toBe(1);
    expect((res.data?.totals as Record<string, number> | undefined)?.failedEmails24h).toBe(0);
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

  it("returns all-scope dashboard data for the service key", async () => {
    const res = await client.api.dashboard.get({
      $query: { scope: "all", limit: 10 },
      $headers: authHeaders(),
    });

    expect(res.status).toBe(200);
    expect(res.data?.totals.requests).toBe(1);
  });

  it("returns dashboard analytics from real aggregate shape", async () => {
    const res = await client.api.dashboard.analytics.get({
      $query: { scope: "all", limit: 10 },
      $headers: authHeaders(),
    });

    expect(res.status).toBe(200);
    expect(res.data?.totals).toMatchObject({
      requests: 4,
      errors: 1,
      emails: 2,
      failedEmails: 1,
      activeUsers: 1,
      averageDurationMs: 24,
      failureRate: 0.25,
    });
    expect(res.data?.requestsByStatus[0]).toEqual({ name: "200", count: 3 });
    expect(res.data?.topRoutes[0]).toMatchObject({
      path: "/api/auth/me",
      method: "GET",
    });
  });

  it("returns dashboard users for manager access", async () => {
    const res = await client.api.dashboard.users.get({
      $query: { limit: 10 },
      $headers: authHeaders(),
    });

    expect(res.status).toBe(200);
    expect(res.data?.users).toHaveLength(2);
    expect(res.data?.users[0]).toMatchObject({
      email: user.email,
      apiKeyCount: 1,
      requestCount: 4,
      emailCount: 2,
      lastSeenAt: now.toISOString(),
    });
  });

  it("returns safe dashboard API key inventory for service access", async () => {
    const res = await client.api.dashboard["api-keys"].get({
      $query: { limit: 10 },
      $headers: authHeaders(),
    });

    expect(res.status).toBe(200);
    expect(res.data?.apiKeys[0]).toMatchObject({
      id: "key-1",
      userEmail: user.email,
      keyPrefix: "hub_test_pre",
      lastUsedAt: now.toISOString(),
    });
    expect(res.data?.apiKeys[0]).not.toHaveProperty("token");
    expect(res.data?.apiKeys[0]).not.toHaveProperty("keyHash");
  });

  it("blocks dashboard API key inventory for normal users", async () => {
    const res = await client.api.dashboard["api-keys"].get({
      $query: { limit: 10 },
      $headers: authHeaders(API_TOKEN),
    });

    expect(res.status).toBe(403);
    expect(res.error?.value).toMatchObject({ code: "FORBIDDEN" });
  });

  it("blocks all-scope dashboard data for normal users", async () => {
    const res = await client.api.dashboard.get({
      $query: { scope: "all", limit: 10 },
      $headers: authHeaders(API_TOKEN),
    });

    expect(res.status).toBe(403);
    expect(res.error?.value).toMatchObject({ code: "FORBIDDEN" });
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

  it("resends a failed email event with stored payload", async () => {
    let sentBody: Parameters<typeof EmailService.send>[0] | undefined;

    EmailService.send = (async (body) => {
      sentBody = body;
      return { queued: true };
    }) as typeof EmailService.send;

    const rawRes = await fetch(
      `${BASE_URL}/api/dashboard/email-events/failed-email-event/resend`,
      { method: "POST", headers: authHeaders(API_TOKEN) },
    );
    const body = await rawRes.json() as { queued: true; sourceEventId: string };

    expect(rawRes.status).toBe(200);
    expect(body).toEqual({
      queued: true,
      sourceEventId: "failed-email-event",
    });
    expect(sentBody).toMatchObject({
      to: "team@example.com",
      subject: "Retry me",
      body: "Please retry",
    });
    expect(recordedEmailEvents.at(-1)).toMatchObject({
      status: "queued",
      metadata: {
        resentFromEventId: "failed-email-event",
      },
    });
  });

  it("does not resend non-failed email events", async () => {
    const res = await fetch(
      `${BASE_URL}/api/dashboard/email-events/sent-email-event/resend`,
      { method: "POST", headers: authHeaders(API_TOKEN) },
    );
    const body = await res.json() as { code?: string };

    expect(res.status).toBe(400);
    expect(body).toMatchObject({ code: "VALIDATION_ERROR" });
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
    expect(res.data?.providers.map((provider) => provider.name)).toContain(
      "smtp",
    );
    const smtp = res.data?.providers.find((provider) => provider.name === "smtp");
    expect(smtp?.accounts?.every((account) => account !== "default")).toBe(true);
    if (smtp?.configured) expect(smtp.accounts).toContain("hello");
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

  it("re-enables a provider that is missing from the stored routing order", async () => {
    await client.api.emails.providers.put({
      order: ["resend", "zoho"],
      enabled: { smtp: false, resend: true, zoho: true },
      $headers: authHeaders(),
    });

    const res = await client.api.emails.providers.put({
      enabled: { smtp: true },
      $headers: authHeaders(),
    });

    expect(res.status).toBe(200);
    expect(res.data?.order).toEqual(["resend", "zoho", "smtp"]);
    expect(res.data?.providers.find((provider) => provider.name === "smtp")?.role).toBe(
      "fallback",
    );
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

  it("accepts a Resend-compatible send payload", async () => {
    let sentBody: Parameters<typeof EmailService.send>[0] | undefined;

    EmailService.send = (async (body) => {
      sentBody = body;
      return { queued: true };
    }) as typeof EmailService.send;

    const res = await client.api.emails.post({
      from: "Rinci <hello@mail.rin.ci>",
      to: ["team@example.com", "ops@example.com"],
      subject: "Compatible",
      html: "<p>Welcome</p>",
      tags: [{ name: "system", value: "dashboard" }],
      $headers: authHeaders(API_TOKEN),
    });

    expect(res.status).toBe(200);
    expect(res.data?.queued).toBe(true);
    expect(res.data?.id).toStartWith("email_");
    expect(sentBody).toMatchObject({
      from: "Rinci <hello@mail.rin.ci>",
      to: "team@example.com, ops@example.com",
      subject: "Compatible",
      body: "<p>Welcome</p>",
    });
    expect(recordedEmailEvents[0]?.metadata).toMatchObject({
      compatibleApi: "resend",
      hasHtml: true,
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
        account: null,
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

    const from = "Rinci <hello@mail.rin.ci>";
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

describe("tenant resolution", () => {
  it("reports the API key's tenant on /auth/me", async () => {
    const res = await fetch(`${BASE_URL}/api/auth/me`, { headers: authHeaders(API_TOKEN) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      tenant: { id: DEFAULT_TENANT_ID, slug: "default", role: "member" },
      platformAdmin: false,
    });
    expect(res.headers.get("x-request-id")).toBeTruthy();
  });

  it("rejects an API key pointed at a different tenant", async () => {
    const res = await fetch(`${BASE_URL}/api/auth/me`, {
      headers: { ...authHeaders(API_TOKEN), "x-tenant-id": "someone-else" },
    });
    expect(res.status).toBe(403);
  });

  it("returns 404 for an unknown tenant header on service calls", async () => {
    const res = await fetch(`${BASE_URL}/api/auth/me`, {
      headers: { ...authHeaders(), "x-tenant-id": "missing-tenant" },
    });
    expect(res.status).toBe(404);
  });

  it("echoes a safe caller request id", async () => {
    const res = await fetch(`${BASE_URL}/live`, { headers: { "x-request-id": "trace-abc-1" } });
    expect(res.headers.get("x-request-id")).toBe("trace-abc-1");
  });
});

describe("api key verification through Better Auth", () => {
  it("rejects a valid key whose owner is no longer a tenant member", async () => {
    currentMemberRole = null;

    const res = await fetch(`${BASE_URL}/api/auth/me`, { headers: authHeaders(API_TOKEN) });

    expect(res.status).toBe(401);
  });

  it("never falls back to a session when a bearer token is sent", async () => {
    sessionUser = { id: user.id, email: user.email, emailVerified: true };

    const res = await fetch(`${BASE_URL}/api/auth/me`, {
      headers: { ...authHeaders(INVALID_API_TOKEN), ...sessionHeaders() },
    });

    expect(res.status).toBe(401);
    expect(authCalls.some((call) => call.name === "getSession")).toBe(false);
  });

  it("stores new keys as Better Auth's defaultKeyHasher(token)", async () => {
    const res = await client.api.auth.register.post({
      email: "hashed@rin.ci",
      name: "Hashed",
      $headers: authHeaders(),
    });

    expect(res.status).toBe(200);
    const token = res.data?.apiKey.token ?? "";
    expect(token).toMatch(/^hub_[0-9a-f]{64}$/);
    expect(createdApiKeyInput?.keyHash).toBe(await defaultKeyHasher(token));
    expect(createdApiKeyInput?.keyHash).not.toContain(token);
    expect(createdApiKeyInput?.keyPrefix).toBe(token.slice(0, 12));
  });
});

describe("sso headers", () => {
  const ssoHeaders = {
    "cf-access-authenticated-user-email": "team@rin.ci",
    "x-auth-request-email": "team@rin.ci",
    "x-forwarded-email": "team@rin.ci",
    "x-forwarded-user": "team@rin.ci",
  };

  it("no longer authenticate anything on their own", async () => {
    sessionUser = null;

    const me = await fetch(`${BASE_URL}/api/auth/me`, { headers: ssoHeaders });
    expect(me.status).toBe(401);
    expect(await me.json()).toMatchObject({ code: "UNAUTHORIZED" });

    const dashboard = await fetch(`${BASE_URL}/api/dashboard?scope=mine&limit=10`, {
      headers: { ...ssoHeaders, "x-tenant-id": "default" },
    });
    expect(dashboard.status).toBe(401);
  });

  it("do not impersonate another user next to a real session", async () => {
    sessionUser = { id: user.id, email: user.email, emailVerified: true };

    const res = await fetch(`${BASE_URL}/api/auth/me`, {
      headers: sessionHeaders({ "cf-access-authenticated-user-email": "admin@rin.ci" }),
    });

    expect(res.status).toBe(200);
    expect((await res.json()).user.email).toBe(user.email);
  });
});

describe("better auth sessions", () => {
  const acmeTenant = { ...defaultTenant, id: "tenant-acme", slug: "acme", name: "Acme" };
  const newcomer: DbUser = { ...user, id: "user-new", email: "new.person@acme.test" };
  const originalFindByIdOrSlug = TenantRepository.findByIdOrSlug;
  const originalFindById = TenantRepository.findById;

  beforeEach(() => {
    TenantRepository.findByIdOrSlug = async (value) =>
      (value === "acme" || value === acmeTenant.id ? acmeTenant : originalFindByIdOrSlug(value)) as never;
    TenantRepository.findById = async (id) =>
      (id === acmeTenant.id ? acmeTenant : originalFindById(id)) as never;
  });

  afterAll(() => {
    TenantRepository.findByIdOrSlug = originalFindByIdOrSlug;
    TenantRepository.findById = originalFindById;
  });

  it("resolves the session user, their role from the hub and their first tenant", async () => {
    sessionUser = { id: user.id, email: user.email, emailVerified: true };

    const res = await fetch(`${BASE_URL}/api/auth/me`, { headers: sessionHeaders() });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      user: { id: user.id, email: user.email, role: "user" },
      auth: { method: "session", provider: "better-auth", providerId: "session-1", scopes: ["user"] },
      tenant: { id: DEFAULT_TENANT_ID, role: "member" },
      platformAdmin: false,
    });
    const sessionCall = authCalls.find((call) => call.name === "getSession");
    expect(sessionCall?.headers?.get("cookie")).toBe(SESSION_COOKIE);
  });

  it("selects the tenant named by x-tenant-id when the user is a member", async () => {
    sessionUser = { id: user.id, email: user.email, emailVerified: true };
    membershipRoles.set(`${acmeTenant.id}:${user.id}`, "admin");

    const res = await fetch(`${BASE_URL}/api/auth/me`, { headers: sessionHeaders({ "x-tenant-id": "acme" }) });

    expect(res.status).toBe(200);
    expect((await res.json()).tenant).toMatchObject({ id: acmeTenant.id, slug: "acme", role: "admin" });
  });

  it("rejects x-tenant-id for a tenant the session user does not belong to", async () => {
    sessionUser = { id: user.id, email: user.email, emailVerified: true };

    const res = await fetch(`${BASE_URL}/api/auth/me`, { headers: sessionHeaders({ "x-tenant-id": "acme" }) });

    expect(res.status).toBe(403);
  });

  it("rejects sessions of users the hub has disabled", async () => {
    sessionUser = { id: user.id, email: user.email, emailVerified: true };
    dbUsers.set(user.id, { ...user, status: "disabled" } as DbUser);

    const res = await fetch(`${BASE_URL}/api/auth/me`, { headers: sessionHeaders() });

    expect(res.status).toBe(401);
  });

  it("does not auto-join a tenant by email domain while the email is unverified", async () => {
    sessionUser = { id: newcomer.id, email: newcomer.email, emailVerified: false };
    dbUsers.set(newcomer.id, newcomer);
    userMemberships = [];
    verifiedDomainClaim = { tenantId: acmeTenant.id, domain: "acme.test" };

    const res = await fetch(`${BASE_URL}/api/auth/me`, { headers: sessionHeaders() });

    expect(res.status).toBe(200);
    expect((await res.json()).tenant).toBeNull();
    expect(addedMembers).toEqual([]);
  });

  it("auto-joins the tenant that verified the email domain once the email is verified", async () => {
    sessionUser = { id: newcomer.id, email: newcomer.email, emailVerified: true };
    dbUsers.set(newcomer.id, newcomer);
    userMemberships = [];
    verifiedDomainClaim = { tenantId: acmeTenant.id, domain: "acme.test" };

    const res = await fetch(`${BASE_URL}/api/auth/me`, { headers: sessionHeaders() });

    expect(res.status).toBe(200);
    expect((await res.json()).tenant).toMatchObject({ id: acmeTenant.id, role: "member" });
    expect(addedMembers).toEqual([{ tenantId: acmeTenant.id, userId: newcomer.id, role: "member" }]);
  });

  it("does not let a session log in for an API key", async () => {
    sessionUser = { id: user.id, email: user.email, emailVerified: true };

    const res = await fetch(`${BASE_URL}/api/auth/login`, { method: "POST", headers: sessionHeaders() });

    expect(res.status).toBe(401);
  });
});

describe("identity routes", () => {
  it("forwards allowed identity routes to Better Auth", async () => {
    const res = await fetch(`${BASE_URL}/api/identity/get-session`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ handledBy: "better-auth" });
    expect(identityHandlerPaths).toEqual(["/api/identity/get-session"]);
  });

  it("hides organization and api-key management routes", async () => {
    for (const path of ["organization/create", "organization/update-member-role", "api-key/create", "api-key/list"]) {
      const res = await fetch(`${BASE_URL}/api/identity/${path}`, { method: "POST", headers: sessionHeaders() });
      expect(res.status).toBe(404);
    }
    expect(identityHandlerPaths).toEqual([]);
  });
});

describe("register safeguards", () => {
  it("refuses to issue a key for an existing user when the caller is a tenant owner, not a platform admin", async () => {
    currentMemberRole = "owner";
    existingUserByEmail = { ...user, id: "user-existing", email: "existing@rin.ci" };

    const res = await client.api.auth.register.post({
      email: "existing@rin.ci",
      name: "Existing",
      $headers: authHeaders(API_TOKEN),
    });

    expect(res.status).toBe(409);
    expect(res.error?.value).toMatchObject({ code: "CONFLICT" });
    expect(createdApiKeyInput).toBeUndefined();
  });

  it("refuses to issue a key for an existing platform admin even to the service key", async () => {
    existingUserByEmail = { ...user, id: "user-admin", email: "admin@rin.ci", role: "admin" };

    const res = await client.api.auth.register.post({
      email: "admin@rin.ci",
      name: "Admin",
      $headers: authHeaders(),
    });

    expect(res.status).toBe(409);
    expect(createdApiKeyInput).toBeUndefined();
  });

  // A failed existing-user lookup must not read as "no such user": upsertUser
  // (ON CONFLICT DO UPDATE) would hand back the existing account with a new key.
  it("fails closed when the existing-user lookup errors", async () => {
    currentMemberRole = "owner";
    const originalFindUserByEmail = TenantRepository.findUserByEmail;
    TenantRepository.findUserByEmail = async () => {
      throw new Error("connection reset");
    };

    try {
      const res = await client.api.auth.register.post({
        email: user.email,
        name: "Takeover",
        $headers: authHeaders(API_TOKEN),
      });

      expect(res.status).not.toBe(200);
      expect(createdApiKeyInput).toBeUndefined();
    } finally {
      TenantRepository.findUserByEmail = originalFindUserByEmail;
    }
  });

  it("lets a tenant owner register a new user", async () => {
    currentMemberRole = "owner";

    const res = await client.api.auth.register.post({
      email: "fresh@rin.ci",
      name: "Fresh",
      $headers: authHeaders(API_TOKEN),
    });

    expect(res.status).toBe(200);
  });
});

describe("tenant invitations", () => {
  it("refuses to invite with an API key, even for a tenant owner", async () => {
    currentMemberRole = "owner";

    const res = await fetch(`${BASE_URL}/api/tenants/current/invitations`, {
      method: "POST",
      headers: { ...authHeaders(API_TOKEN), "content-type": "application/json" },
      body: JSON.stringify({ email: "invitee@rin.ci", role: "member" }),
    });

    expect(res.status).toBe(403);
    expect(authCalls.some((call) => call.name === "createInvitation")).toBe(false);
  });

  it("refuses to cancel an invitation with an API key", async () => {
    currentMemberRole = "owner";

    const res = await fetch(`${BASE_URL}/api/tenants/current/invitations/invite-1`, {
      method: "DELETE",
      headers: authHeaders(API_TOKEN),
    });

    expect(res.status).toBe(403);
    expect(authCalls.some((call) => call.name === "cancelInvitation")).toBe(false);
  });

  it("invites and cancels through Better Auth with the session's headers", async () => {
    sessionUser = { id: user.id, email: user.email, emailVerified: true };
    membershipRoles.set(`${DEFAULT_TENANT_ID}:${user.id}`, "admin");

    const invited = await fetch(`${BASE_URL}/api/tenants/current/invitations`, {
      method: "POST",
      headers: sessionHeaders({ "x-tenant-id": "default", "content-type": "application/json" }),
      body: JSON.stringify({ email: "invitee@rin.ci", role: "member" }),
    });

    expect(invited.status).toBe(200);
    expect(await invited.json()).toMatchObject({ id: "invite-1", email: "invitee@rin.ci", role: "member" });
    const create = authCalls.find((call) => call.name === "createInvitation");
    expect(create?.body).toEqual({ email: "invitee@rin.ci", role: "member", organizationId: DEFAULT_TENANT_ID });
    expect(create?.headers?.get("cookie")).toBe(SESSION_COOKIE);

    const cancelled = await fetch(`${BASE_URL}/api/tenants/current/invitations/invite-1`, {
      method: "DELETE",
      headers: sessionHeaders({ "x-tenant-id": "default" }),
    });

    expect(cancelled.status).toBe(200);
    const cancel = authCalls.find((call) => call.name === "cancelInvitation");
    expect(cancel?.body).toEqual({ invitationId: "invite-1" });
    expect(cancel?.headers?.get("cookie")).toBe(SESSION_COOKIE);
  });
});
