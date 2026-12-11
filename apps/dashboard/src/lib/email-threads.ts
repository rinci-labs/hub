import type { EmailEvent } from "@/api";

/** One email: every recorded state change for it, newest first. */
export type EmailThread = {
  key: string;
  latest: EmailEvent;
  events: EmailEvent[];
};

function requestKey(event: EmailEvent) {
  return event.requestId ? `${event.requestId}\n${event.to}\n${event.subject}` : null;
}

/**
 * The API stores one email event per state change (queued, processing, sent
 * or failed). Group the loaded events into one entry per email, newest
 * email first.
 *
 * Events with the same job id belong together. Some "queued" events are
 * recorded without a job id (legacy sends and resends), so an event without
 * one joins the job that shares its request id, recipient and subject. When
 * there is no such job, events group by request id, recipient and subject,
 * and an event with neither id stands alone.
 */
export function groupEmailEvents(events: EmailEvent[]): EmailThread[] {
  const jobByRequest = new Map<string, string>();
  for (const event of events) {
    const request = requestKey(event);
    if (event.jobId && request && !jobByRequest.has(request)) jobByRequest.set(request, event.jobId);
  }

  const keyOf = (event: EmailEvent) => {
    if (event.jobId) return `job:${event.jobId}`;
    const request = requestKey(event);
    if (request) {
      const job = jobByRequest.get(request);
      return job ? `job:${job}` : `request:${request}`;
    }
    return `event:${event.id}`;
  };

  const groups = new Map<string, EmailEvent[]>();
  for (const event of events) {
    const key = keyOf(event);
    const group = groups.get(key);
    if (group) group.push(event);
    else groups.set(key, [event]);
  }

  const time = (event: EmailEvent) => Date.parse(event.createdAt) || 0;
  return [...groups.entries()]
    .map(([key, group]) => {
      // A stable sort: events with the same time keep the API's order (newest first).
      const sorted = [...group].sort((a, b) => time(b) - time(a));
      return { key, latest: sorted[0]!, events: sorted };
    })
    .sort((a, b) => time(b.latest) - time(a.latest));
}
