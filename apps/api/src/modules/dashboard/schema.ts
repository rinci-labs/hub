import { z } from "zod";
import { EmailProviderTypeSchema } from "../../config/env.shared";

const UsageEvent = z.object({
  id: z.string(),
  tenantId: z.string().nullable(),
  userId: z.string().nullable(),
  apiKeyId: z.string().nullable(),
  authMethod: z.enum(["service_key", "api_key", "sso_header", "session"]).nullable(),
  requestId: z.string(),
  method: z.string(),
  path: z.string(),
  statusCode: z.number(),
  durationMs: z.number(),
  userAgent: z.string().nullable(),
  ip: z.string().nullable(),
  errorCode: z.string().nullable(),
  createdAt: z.string().datetime(),
});

const AppLog = z.object({
  id: z.string(),
  tenantId: z.string().nullable(),
  level: z.enum(["debug", "info", "warn", "error"]),
  message: z.string(),
  requestId: z.string().nullable(),
  userId: z.string().nullable(),
  path: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string().datetime(),
});

const EmailEvent = z.object({
  id: z.string(),
  tenantId: z.string().nullable(),
  userId: z.string().nullable(),
  apiKeyId: z.string().nullable(),
  requestId: z.string().nullable(),
  jobId: z.string().nullable(),
  to: z.string(),
  subject: z.string(),
  status: z.enum(["queued", "processing", "sent", "failed"]),
  provider: EmailProviderTypeSchema.nullable(),
  providerId: z.string().nullable(),
  messageId: z.string().nullable(),
  error: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string().datetime(),
});

const DashboardUser = z.object({
  id: z.string(),
  email: z.string().email(),
  name: z.string().nullable(),
  role: z.enum(["admin", "manager", "user", "service"]),
  tenantRole: z.enum(["owner", "admin", "member"]),
  status: z.enum(["active", "disabled"]),
  apiKeyCount: z.number(),
  requestCount: z.number(),
  emailCount: z.number(),
  lastSeenAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});

const DashboardApiKey = z.object({
  id: z.string(),
  userId: z.string(),
  userEmail: z.string().email(),
  userName: z.string().nullable(),
  userRole: z.enum(["admin", "manager", "user", "service"]),
  name: z.string(),
  keyPrefix: z.string(),
  scopes: z.array(z.string()),
  createdAt: z.string().datetime(),
  lastUsedAt: z.string().datetime().nullable(),
  expiresAt: z.string().datetime().nullable(),
  revokedAt: z.string().datetime().nullable(),
});

const CountBucket = z.object({
  name: z.string(),
  count: z.number(),
});

const TopRoute = z.object({
  path: z.string(),
  method: z.string(),
  requests: z.number(),
  errors: z.number(),
  averageDurationMs: z.number(),
});

export const DashboardModel = {
  emailEventParams: z.object({
    id: z.string().min(1),
  }),
  query: z.object({
    scope: z.enum(["mine", "all"]).default("mine"),
    limit: z.coerce.number().min(1).max(200).default(50),
  }),
  summaryResponse: z.object({
    totals: z.object({
      requests: z.number(),
      requests24h: z.number(),
      errors24h: z.number(),
      emails: z.number(),
      emails24h: z.number(),
      failedEmails24h: z.number(),
    }),
    recentUsage: z.array(UsageEvent),
  }),
  usageResponse: z.object({ usage: z.array(UsageEvent) }),
  analyticsResponse: z.object({
    range: z.object({
      since: z.string().datetime(),
      until: z.string().datetime(),
    }),
    totals: z.object({
      requests: z.number(),
      errors: z.number(),
      emails: z.number(),
      failedEmails: z.number(),
      activeUsers: z.number(),
      averageDurationMs: z.number(),
      failureRate: z.number(),
    }),
    requestsByStatus: z.array(CountBucket),
    emailsByStatus: z.array(CountBucket),
    emailsByProvider: z.array(CountBucket),
    topRoutes: z.array(TopRoute),
  }),
  logsResponse: z.object({ logs: z.array(AppLog) }),
  emailEventsResponse: z.object({ emailEvents: z.array(EmailEvent) }),
  apiKeysResponse: z.object({ apiKeys: z.array(DashboardApiKey) }),
  resendEmailEventResponse: z.object({
    queued: z.literal(true),
    sourceEventId: z.string(),
  }),
  usersResponse: z.object({ users: z.array(DashboardUser) }),
};

export type DashboardModel = {
  query: z.infer<typeof DashboardModel.query>;
  summaryResponse: z.infer<typeof DashboardModel.summaryResponse>;
  usageResponse: z.infer<typeof DashboardModel.usageResponse>;
  analyticsResponse: z.infer<typeof DashboardModel.analyticsResponse>;
  logsResponse: z.infer<typeof DashboardModel.logsResponse>;
  emailEventsResponse: z.infer<typeof DashboardModel.emailEventsResponse>;
  apiKeysResponse: z.infer<typeof DashboardModel.apiKeysResponse>;
  resendEmailEventResponse: z.infer<typeof DashboardModel.resendEmailEventResponse>;
  usersResponse: z.infer<typeof DashboardModel.usersResponse>;
};
