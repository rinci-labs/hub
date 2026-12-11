import { describe, expect, it, mock } from "bun:test";

mock.module("../src/libs/queue", () => ({
  getEmailQueue: () => ({
    add: async () => {
      throw new Error("Redis queue unavailable");
    },
  }),
}));

const { AuthRepository } = await import("../src/modules/auth/repository");
const { EmailService } = await import("../src/modules/email/service");
const { logger } = await import("../src/libs/logger");

describe("EmailService queue failures", () => {
  it("persists failed email events and app logs when queueing fails", async () => {
    const emailEvents: unknown[] = [];
    const logs: unknown[] = [];
    const originalError = logger.error;
    const originalSafe = AuthRepository.safe;
    const originalEmailEvent = AuthRepository.recordEmailEvent;
    const originalLog = AuthRepository.recordLog;

    logger.error = (() => {}) as typeof logger.error;
    AuthRepository.safe = async <T>(operation: Promise<T>, fallback: T): Promise<T> => {
      try {
        return await operation;
      } catch {
        return fallback;
      }
    };
    AuthRepository.recordEmailEvent = async (input) => {
      emailEvents.push(input);
    };
    AuthRepository.recordLog = async (input) => {
      logs.push(input);
    };

    try {
      await expect(
        EmailService.send(
          {
            to: "team@example.com",
            subject: "Queue failure",
            body: "This should be saved as failed.",
          },
          {
            requestId: "req-queue-failed",
            jobId: "email_queue_failed",
            auth: {
              method: "api_key",
              provider: "internal",
              scopes: ["user", "emails:send"],
              user: {
                id: "user-1",
                email: "team@rin.ci",
                role: "user",
              },
              apiKeyId: "key-1",
              tenant: {
                id: "00000000-0000-4000-8000-000000000001",
                slug: "default",
                name: "Default",
                role: "member",
                settings: {},
              },
            },
          },
        ),
      ).rejects.toThrow("Redis queue unavailable");
    } finally {
      logger.error = originalError;
      AuthRepository.safe = originalSafe;
      AuthRepository.recordEmailEvent = originalEmailEvent;
      AuthRepository.recordLog = originalLog;
    }

    expect(emailEvents[0]).toMatchObject({
      requestId: "req-queue-failed",
      jobId: "email_queue_failed",
      to: "team@example.com",
      subject: "Queue failure",
      status: "failed",
      provider: null,
      error: "Redis queue unavailable",
      metadata: {
        queue: "email",
        phase: "queue",
      },
    });
    expect(emailEvents[0]).toMatchObject({ auth: { tenant: { id: "00000000-0000-4000-8000-000000000001" } } });
    expect(logs[0]).toMatchObject({
      tenantId: "00000000-0000-4000-8000-000000000001",
      level: "error",
      message: "Failed to queue email",
      requestId: "req-queue-failed",
      userId: "user-1",
      path: "/api/emails",
      metadata: {
        error: "Redis queue unavailable",
        jobId: "email_queue_failed",
      },
    });
  });
});
