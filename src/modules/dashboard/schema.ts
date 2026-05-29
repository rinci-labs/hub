import { z } from "zod";

const UsageEvent = z.object({
  id: z.string(),
  userId: z.string().nullable(),
  apiKeyId: z.string().nullable(),
  authMethod: z.enum(["service_key", "api_key", "sso_header"]).nullable(),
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
  userId: z.string().nullable(),
  apiKeyId: z.string().nullable(),
  requestId: z.string().nullable(),
  jobId: z.string().nullable(),
  to: z.string(),
  subject: z.string(),
  status: z.enum(["queued", "processing", "sent", "failed"]),
  provider: z.enum(["smtp", "zoho", "resend"]).nullable(),
  messageId: z.string().nullable(),
  error: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string().datetime(),
});

export const DashboardModel = {
  query: z.object({
    scope: z.enum(["mine", "all"]).default("mine"),
    limit: z.coerce.number().min(1).max(200).default(50),
  }),
  summaryResponse: z.object({
    totals: z.object({
      requests: z.number(),
      requests24h: z.number(),
      errors24h: z.number(),
    }),
    recentUsage: z.array(UsageEvent),
  }),
  usageResponse: z.object({ usage: z.array(UsageEvent) }),
  logsResponse: z.object({ logs: z.array(AppLog) }),
  emailEventsResponse: z.object({ emailEvents: z.array(EmailEvent) }),
};

export type DashboardModel = {
  query: z.infer<typeof DashboardModel.query>;
  summaryResponse: z.infer<typeof DashboardModel.summaryResponse>;
  usageResponse: z.infer<typeof DashboardModel.usageResponse>;
  logsResponse: z.infer<typeof DashboardModel.logsResponse>;
  emailEventsResponse: z.infer<typeof DashboardModel.emailEventsResponse>;
};
