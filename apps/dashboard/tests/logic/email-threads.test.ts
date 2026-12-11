import { describe, expect, it } from "bun:test";

import type { EmailEvent } from "@/api";
import { groupEmailEvents } from "@/lib/email-threads";

function event(overrides: Partial<EmailEvent>): EmailEvent {
  return {
    id: "e",
    userId: null,
    apiKeyId: null,
    requestId: null,
    jobId: null,
    to: "ada@example.com",
    subject: "Hello",
    status: "queued",
    provider: null,
    messageId: null,
    error: null,
    metadata: {},
    createdAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

describe("groupEmailEvents", () => {
  it("makes one email of three events with one job id, latest status first", () => {
    const threads = groupEmailEvents([
      event({ id: "e-1", jobId: "job-1", status: "queued", createdAt: "2026-12-01T10:00:00.000Z" }),
      event({ id: "e-3", jobId: "job-1", status: "sent", provider: "smtp", createdAt: "2026-12-01T10:00:09.000Z" }),
      event({ id: "e-2", jobId: "job-1", status: "processing", createdAt: "2026-12-01T10:00:03.000Z" }),
    ]);
    expect(threads).toHaveLength(1);
    expect(threads[0]!.latest.id).toBe("e-3");
    expect(threads[0]!.latest.status).toBe("sent");
    expect(threads[0]!.events.map((item) => item.status)).toEqual(["sent", "processing", "queued"]);
  });

  it("keeps different jobs apart and puts the newest email first", () => {
    const threads = groupEmailEvents([
      event({ id: "a", jobId: "job-a", createdAt: "2026-12-01T09:00:00.000Z" }),
      event({ id: "b", jobId: "job-b", createdAt: "2026-12-01T11:00:00.000Z" }),
    ]);
    expect(threads.map((thread) => thread.latest.id)).toEqual(["b", "a"]);
  });

  it("joins a queued event without a job id to the job from the same request", () => {
    const threads = groupEmailEvents([
      event({ id: "sent", jobId: "7", requestId: "req-1", status: "sent", createdAt: "2026-12-01T10:00:05.000Z" }),
      event({ id: "queued", requestId: "req-1", status: "queued", createdAt: "2026-12-01T10:00:00.000Z" }),
    ]);
    expect(threads).toHaveLength(1);
    expect(threads[0]!.events.map((item) => item.id)).toEqual(["sent", "queued"]);
  });

  it("does not join emails to other recipients from the same request", () => {
    const threads = groupEmailEvents([
      event({ id: "one", jobId: "1", requestId: "req-1", to: "a@example.com" }),
      event({ id: "two", requestId: "req-1", to: "b@example.com" }),
    ]);
    expect(threads).toHaveLength(2);
  });

  it("falls back to the request id, then the event id", () => {
    const threads = groupEmailEvents([
      event({ id: "r-1", requestId: "req-9", createdAt: "2026-12-01T10:00:01.000Z" }),
      event({ id: "r-2", requestId: "req-9", status: "failed", createdAt: "2026-12-01T10:00:02.000Z" }),
      event({ id: "lone-1" }),
      event({ id: "lone-2" }),
    ]);
    expect(threads).toHaveLength(3);
    const request = threads.find((thread) => thread.events.length === 2)!;
    expect(request.latest.id).toBe("r-2");
  });

  it("keeps the API order for events with the same time", () => {
    const threads = groupEmailEvents([
      event({ id: "newer", jobId: "j", status: "sent" }),
      event({ id: "older", jobId: "j", status: "processing" }),
    ]);
    expect(threads[0]!.latest.id).toBe("newer");
  });
});
