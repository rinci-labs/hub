import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { act, screen, waitFor } from "@testing-library/react";

import { api, type AuthSession, type EmailEvent } from "@/api";
import { Dashboard } from "@/dashboard-app";
import { fakeApi, iso, json, makeSession, renderPage, stubFetch } from "./helpers";

let withTokenSpy: ReturnType<typeof spyOn> | null = null;
let fetchStub: ReturnType<typeof stubFetch> | null = null;

afterEach(() => {
  withTokenSpy?.mockRestore();
  withTokenSpy = null;
  fetchStub?.restore();
  fetchStub = null;
});

function makeEmail(overrides: Partial<EmailEvent> = {}): EmailEvent {
  return {
    id: "e-1",
    userId: "u-me",
    apiKeyId: null,
    requestId: "req-1",
    jobId: "job-1",
    to: "ada@example.com",
    subject: "Welcome aboard",
    status: "sent",
    provider: "smtp",
    messageId: null,
    error: null,
    metadata: {},
    createdAt: iso,
    ...overrides,
  };
}

/**
 * Render the dashboard with a fake client. `stream` answers the event stream
 * request; every other request (Better Auth session) gets "no session".
 */
function renderDashboard(options: {
  hash: string;
  stream: () => Response;
  api?: Parameters<typeof fakeApi>[0];
  session?: AuthSession;
}) {
  window.location.hash = options.hash;
  const { fake, client } = fakeApi(options.api);
  withTokenSpy = spyOn(api, "withToken").mockImplementation(() => client);
  const streamCalls: string[] = [];
  fetchStub = stubFetch(({ url }) => {
    if (url.endsWith("/api/dashboard/stream")) {
      streamCalls.push(url);
      return options.stream();
    }
    return json(null);
  });
  const utils = renderPage(
    <Dashboard onLogout={mock(() => {})} onSessionChange={mock(() => {})} session={options.session ?? makeSession()} />,
  );
  return { ...utils, fake, streamCalls };
}

function openStream() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    response: () => new Response(body, { headers: { "content-type": "text/event-stream" } }),
    write: (text: string) => controller.enqueue(encoder.encode(text)),
  };
}

describe("dashboard realtime updates", () => {
  it("shows the live indicator and refetches email events on an email signal", async () => {
    const stream = openStream();
    const { fake, streamCalls } = renderDashboard({
      hash: "#/emails",
      stream: stream.response,
      api: { emailEvents: async () => ({ emailEvents: [makeEmail()] }) },
    });
    await waitFor(() => expect(streamCalls).toHaveLength(1));
    expect(screen.queryByRole("status", { name: "Live updates on" })).toBeNull();
    act(() => stream.write(`retry: 3000\n\nevent: ready\ndata: {"v":1}\n\n`));
    expect(await screen.findByRole("status", { name: "Live updates on" })).toBeTruthy();

    await waitFor(() => expect(fake.emailEvents).toHaveBeenCalled());
    const before = fake.emailEvents.mock.calls.length;
    act(() =>
      stream.write(
        `event: email\ndata: ${JSON.stringify({ v: 1, type: "email", tenantId: "t-1", status: "sent", at: iso })}\n\n`,
      ),
    );
    await waitFor(() => expect(fake.emailEvents.mock.calls.length).toBeGreaterThan(before), { timeout: 2000 });
  });

  it("falls back to polling email events while one is in flight when the stream is unavailable", async () => {
    let calls = 0;
    const { fake } = renderDashboard({
      hash: "#/emails",
      stream: () => new Response(null, { status: 503 }),
      api: {
        emailEvents: async () => {
          calls += 1;
          return { emailEvents: [makeEmail({ status: calls === 1 ? "queued" : "sent" })] };
        },
      },
    });
    await waitFor(() => expect(fake.emailEvents).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("status", { name: "Live updates on" })).toBeNull();
    // About five seconds later the queued email is fetched again; once it is
    // sent, polling stops.
    await waitFor(() => expect(fake.emailEvents).toHaveBeenCalledTimes(2), { timeout: 7000 });
    await new Promise((resolve) => setTimeout(resolve, 5500));
    expect(fake.emailEvents).toHaveBeenCalledTimes(2);
  }, 15_000);
});
