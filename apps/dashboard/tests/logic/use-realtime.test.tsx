import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { streamUrl, useRealtime, useRealtimeStatus, RealtimeStatusProvider } from "@/use-realtime";
import { stubFetch, type Captured, type FetchStub } from "./fetch-stub";

let fetchStub: FetchStub | null = null;
let visibility: DocumentVisibilityState = "visible";
Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });

afterEach(() => {
  fetchStub?.restore();
  fetchStub = null;
  visibility = "visible";
});

/** Every stream request gets its own response the test can write to. */
function streams() {
  const encoder = new TextEncoder();
  const opened: Array<{ call: Captured; write: (text: string) => void }> = [];
  fetchStub = stubFetch((call) => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    });
    call.signal?.addEventListener("abort", () => {
      try {
        controller.error(new DOMException("aborted", "AbortError"));
      } catch {
        // already closed
      }
    });
    opened.push({ call, write: (text) => controller.enqueue(encoder.encode(text)) });
    return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8" } });
  });
  return opened;
}

const ready = `event: ready\ndata: {"v":1}\n\n`;
const signal = (type: string) =>
  `event: ${type}\ndata: ${JSON.stringify({ v: 1, type, tenantId: "t-1", at: "2026-01-01T00:00:00Z" })}\n\n`;

function Probe(props: { token: string | null; tenant: string | null; cacheKey: string }) {
  const status = useRealtime(props);
  return (
    <RealtimeStatusProvider status={status}>
      <StatusText />
    </RealtimeStatusProvider>
  );
}

function StatusText() {
  return <p data-testid="status">{useRealtimeStatus()}</p>;
}

function renderProbe(props: { token: string | null; tenant: string | null; cacheKey: string }) {
  const queryClient = new QueryClient();
  const invalidate = spyOn(queryClient, "invalidateQueries");
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <Probe {...props} />
    </QueryClientProvider>,
  );
  const keys = () => invalidate.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey));
  return { ...utils, queryClient, invalidate, keys };
}

const status = () => screen.getByTestId("status").textContent;

describe("useRealtime", () => {
  it("opens one stream with the session's token and tenant and goes live", async () => {
    const opened = streams();
    renderProbe({ token: "hub_key", tenant: "acme", cacheKey: "ck" });
    await waitFor(() => expect(opened).toHaveLength(1));
    expect(opened[0]!.call.url).toBe(streamUrl());
    expect(opened[0]!.call.headers.get("authorization")).toBe("Bearer hub_key");
    expect(opened[0]!.call.headers.get("x-tenant-id")).toBe("acme");
    expect(status()).toBe("connecting");
    act(() => opened[0]!.write(ready));
    await waitFor(() => expect(status()).toBe("live"));
  });

  it("invalidates the mapped keys once per batch after a short delay", async () => {
    const opened = streams();
    const { invalidate, keys } = renderProbe({ token: null, tenant: "acme", cacheKey: "ck" });
    await waitFor(() => expect(opened).toHaveLength(1));
    act(() => {
      opened[0]!.write(ready);
      opened[0]!.write(signal("email"));
      opened[0]!.write(signal("email"));
      opened[0]!.write(signal("log"));
    });
    await waitFor(() => expect(status()).toBe("live"));
    // Debounced: nothing right away.
    expect(invalidate).not.toHaveBeenCalled();
    await waitFor(() => expect(invalidate.mock.calls.length).toBeGreaterThan(0), { timeout: 1000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(keys().sort()).toEqual(
      [
        ["dashboard", "ck", "email-events"],
        ["dashboard", "ck", "summary"],
        ["dashboard", "ck", "analytics"],
        ["dashboard", "ck", "logs"],
      ]
        .map((key) => JSON.stringify(key))
        .sort(),
    );
  });

  it("pauses while the tab is hidden and resyncs when it is shown again", async () => {
    const opened = streams();
    const { keys } = renderProbe({ token: null, tenant: "acme", cacheKey: "ck" });
    await waitFor(() => expect(opened).toHaveLength(1));
    act(() => opened[0]!.write(ready));
    await waitFor(() => expect(status()).toBe("live"));

    visibility = "hidden";
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(status()).toBe("off"));
    expect(opened[0]!.call.signal?.aborted).toBe(true);

    visibility = "visible";
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(opened).toHaveLength(2));
    expect(keys()).toContain(JSON.stringify(["dashboard", "ck", "email-events"]));
    expect(keys()).toContain(JSON.stringify(["workflows", "ck", "runs"]));
  });

  it("reconnects for the new tenant and closes the old stream", async () => {
    const opened = streams();
    const queryClient = new QueryClient();
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <Probe cacheKey="ck:t-1" tenant="acme" token={null} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(opened).toHaveLength(1));
    rerender(
      <QueryClientProvider client={queryClient}>
        <Probe cacheKey="ck:t-2" tenant="globex" token={null} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(opened).toHaveLength(2));
    expect(opened[0]!.call.signal?.aborted).toBe(true);
    expect(opened[1]!.call.headers.get("x-tenant-id")).toBe("globex");
  });

  it("stops on unmount (sign out)", async () => {
    const opened = streams();
    const { unmount } = renderProbe({ token: null, tenant: "acme", cacheKey: "ck" });
    await waitFor(() => expect(opened).toHaveLength(1));
    unmount();
    expect(opened[0]!.call.signal?.aborted).toBe(true);
  });

  it("reports fallback when the server has no stream", async () => {
    fetchStub = stubFetch(() => new Response(null, { status: 503 }));
    renderProbe({ token: null, tenant: "acme", cacheKey: "ck" });
    await waitFor(() => expect(status()).toBe("fallback"));
  });
});
