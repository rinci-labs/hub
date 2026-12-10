import { afterEach, describe, expect, it } from "bun:test";

import { DEFAULT_TENANT_ID } from "../src/db/schema";
import { migrateLegacyTaskSchedules, type LegacyJob } from "../src/infra/migrate-legacy-schedules";
import { requestIdFor } from "../src/libs/context";
import { assertProviderDestination, BlockedDestinationError, useOutboundResolverForTests } from "../src/libs/outbound";
import { buildScheduleJobId } from "../src/modules/tasks/service";

afterEach(() => useOutboundResolverForTests(null));

describe("tenant provider destinations", () => {
  it("blocks private SMTP hosts and Resend endpoints for tenants, not for the default tenant", async () => {
    useOutboundResolverForTests(async (host) => [{ address: host === "smtp.example.com" ? "93.184.216.34" : "10.0.0.5" }]);
    await expect(
      assertProviderDestination("tenant-1", DEFAULT_TENANT_ID, { host: "postgres.mail.svc.cluster.local" }),
    ).rejects.toBeInstanceOf(BlockedDestinationError);
    await expect(
      assertProviderDestination("tenant-1", DEFAULT_TENANT_ID, { endpoint: "http://169.254.169.254/latest" }),
    ).rejects.toBeInstanceOf(BlockedDestinationError);
    await expect(assertProviderDestination("tenant-1", DEFAULT_TENANT_ID, { host: "::1" })).rejects.toBeInstanceOf(
      BlockedDestinationError,
    );
    await expect(
      assertProviderDestination("tenant-1", DEFAULT_TENANT_ID, { host: "smtp.example.com" }),
    ).resolves.toBeUndefined();
    await expect(
      assertProviderDestination(DEFAULT_TENANT_ID, DEFAULT_TENANT_ID, { host: "stalwart.mail.svc.cluster.local" }),
    ).resolves.toBeUndefined();
  });
});

describe("request ids", () => {
  it("are stable per request outside a request context", () => {
    const request = new Request("https://hub.test/api/x");
    const first = requestIdFor(request);
    expect(requestIdFor(request)).toBe(first);
    expect(requestIdFor(new Request("https://hub.test/api/x"))).not.toBe(first);
    expect(requestIdFor(new Request("https://hub.test", { headers: { "x-request-id": "abc-123" } }))).toBe("abc-123");
    expect(requestIdFor(new Request("https://hub.test", { headers: { "x-request-id": "bad id\n" } }))).not.toContain("\n");
  });
});

describe("legacy repeatable task migration", () => {
  function fakeQueue(jobs: LegacyJob[], schedulers = new Set<string>()) {
    const calls: string[] = [];
    return {
      calls,
      schedulers,
      queue: {
        getDelayed: async () => jobs,
        getJobScheduler: async (id: string) => (schedulers.has(id) ? { id } : undefined),
        upsertJobScheduler: async (id: string, repeat: { pattern: string; tz?: string }) => {
          schedulers.add(id);
          calls.push(`upsert:${id}:${repeat.pattern}:${repeat.tz ?? ""}`);
        },
        removeJobScheduler: async (id: string) => {
          schedulers.delete(id);
          calls.push(`removeScheduler:${id}`);
          return true;
        },
        remove: async (jobId: string) => {
          calls.push(`remove:${jobId}`);
          return 1;
        },
        removeLegacyRepeatKey: async (key: string) => {
          calls.push(`zrem:${key}`);
        },
      },
    };
  }

  const webhookData = (key?: string) => ({
    kind: "webhook" as const,
    name: "daily-report",
    webhook: { url: "https://example.com/hook" },
    payload: { a: 1 },
    schedule: { cron: "0 9 * * *", timezone: "Asia/Jakarta", ...(key ? { key } : {}) },
  });

  it("converts keyed and hashed legacy entries into tenant-scoped schedulers and removes the old ones", async () => {
    const keyed: LegacyJob = {
      id: "repeat:abc:1",
      name: "webhook",
      repeatJobKey: "daily",
      data: webhookData("daily") as LegacyJob["data"],
      opts: { repeat: { pattern: "0 9 * * *", tz: "Asia/Jakarta" } },
    };
    const hashed: LegacyJob = {
      id: "repeat:def:1",
      name: "webhook",
      repeatJobKey: "webhook:cron:x:::0 9 * * *",
      data: webhookData() as LegacyJob["data"],
      opts: { repeat: { pattern: "0 9 * * *" } },
    };
    const already: LegacyJob = { ...keyed, id: "repeat:new:1", repeatJobKey: `cron_${DEFAULT_TENANT_ID}_daily` };
    // BullMQ 6 may already have turned the custom key into a bare scheduler.
    const { queue, calls, schedulers } = fakeQueue([keyed, hashed, already], new Set(["daily"]));

    expect(await migrateLegacyTaskSchedules(queue)).toBe(2);

    const hashedId = (await buildScheduleJobId({
      tenantId: DEFAULT_TENANT_ID,
      kind: "webhook",
      name: "daily-report",
      schedule: webhookData().schedule,
      payload: { a: 1 },
      target: "https://example.com/hook",
    }))!.replaceAll(":", "_");
    expect(calls).toContain(`upsert:cron_${DEFAULT_TENANT_ID}_daily:0 9 * * *:Asia/Jakarta`);
    expect(calls).toContain(`upsert:${hashedId}:0 9 * * *:Asia/Jakarta`);
    expect(calls).toContain("remove:repeat:abc:1");
    expect(calls).toContain("removeScheduler:daily");
    expect(calls).toContain("zrem:daily");
    expect(calls).toContain("zrem:webhook:cron:x:::0 9 * * *");
    expect(schedulers.has("daily")).toBe(false);

    // A second run finds nothing left to do.
    const again = fakeQueue([already]);
    expect(await migrateLegacyTaskSchedules(again.queue)).toBe(0);
  });
});
