import { useEffect, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { CloudOffIcon } from "lucide-react";
import { ApiUnreachableError, apiHost } from "../api-error";
import { defaultApiBase } from "../config";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

const pingMs = 10_000;

/**
 * - ok: the queries on screen get answers.
 * - stale: the API does not answer; the page shows what it loaded before.
 * - missing: the API does not answer and the page has data it never loaded.
 */
export type ApiStatus = "ok" | "stale" | "missing";

function nextStatus(queryClient: QueryClient, current: ApiStatus): ApiStatus {
  const active = queryClient.getQueryCache().findAll({ type: "active" });
  const failed = active.filter((query) => query.state.error instanceof ApiUnreachableError);
  if (failed.length > 0) return failed.some((query) => query.state.data === undefined) ? "missing" : "stale";
  // A retry clears the error first: wait for its result, so the banner does not blink.
  return active.some((query) => query.state.fetchStatus === "fetching") ? current : "ok";
}

/**
 * Whether the API answers the queries on screen. While it does not, asks
 * `/live` every 10 seconds and refetches once that answers.
 */
export function useApiStatus(): ApiStatus {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<ApiStatus>("ok");

  useEffect(
    () => queryClient.getQueryCache().subscribe(() => setStatus((current) => nextStatus(queryClient, current))),
    [queryClient],
  );

  const down = status !== "ok";
  useEffect(() => {
    if (!down) return;
    const timer = setInterval(() => {
      fetch(`${defaultApiBase.replace(/\/$/, "")}/live`, { signal: AbortSignal.timeout(pingMs - 1000) })
        .then((response) => (response.ok ? queryClient.invalidateQueries() : undefined))
        // Still down: the next ping asks again.
        .catch(() => undefined);
    }, pingMs);
    return () => clearInterval(timer);
  }, [down, queryClient]);

  return status;
}

/** Above the page while the API does not answer. */
export function ApiUnreachableBanner({ status }: { status: Exclude<ApiStatus, "ok"> }) {
  const queryClient = useQueryClient();
  return (
    <Alert variant="destructive">
      <CloudOffIcon />
      <AlertDescription className="grid gap-3">
        <span>
          The API at <span className="break-all">{apiHost}</span> is not answering.{" "}
          {status === "missing"
            ? "This page cannot be shown right now."
            : "What you see may be out of date, and changes cannot be saved."}{" "}
          It refreshes by itself once the API is back.
        </span>
        <Button className="w-fit" onPress={() => void queryClient.invalidateQueries()} size="sm" type="button" variant="outline">
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}
