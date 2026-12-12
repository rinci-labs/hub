import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { defaultApiBase } from "./config";
import {
  createInvalidationBatcher,
  startRealtime,
  type RealtimeStatus,
} from "./realtime";

const RealtimeContext = createContext<RealtimeStatus>("off");

/** Stream status for pages that poll when it is not live. "off" outside the dashboard shell. */
export function useRealtimeStatus(): RealtimeStatus {
  return useContext(RealtimeContext);
}

export function RealtimeStatusProvider({ status, children }: { status: RealtimeStatus; children: ReactNode }) {
  return <RealtimeContext.Provider value={status}>{children}</RealtimeContext.Provider>;
}

function pageVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

export function streamUrl(apiBase = defaultApiBase): string {
  return `${apiBase.replace(/\/$/, "")}/api/dashboard/stream`;
}

/**
 * One event stream for the signed-in session and its current tenant. It
 * closes while the tab is hidden and refetches everything it covers when
 * the tab is shown again; a tenant or session change opens a new stream.
 */
export function useRealtime({
  token,
  tenant,
  cacheKey,
  enabled = true,
}: {
  token: string | null;
  tenant: string | null;
  cacheKey: string;
  enabled?: boolean;
}): RealtimeStatus {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<RealtimeStatus>(enabled ? "connecting" : "off");
  const [visible, setVisible] = useState(pageVisible);
  const wasHidden = useRef(false);

  useEffect(() => {
    const onChange = () => setVisible(pageVisible());
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);

  useEffect(() => {
    if (!enabled || !visible) {
      if (!visible) wasHidden.current = true;
      setStatus("off");
      return;
    }
    const batcher = createInvalidationBatcher(
      (queryKey) => void queryClient.invalidateQueries({ queryKey }),
      cacheKey,
    );
    if (wasHidden.current) {
      // Signals sent while the tab was hidden were missed.
      wasHidden.current = false;
      batcher.resync();
    }
    const connection = startRealtime({
      url: streamUrl(),
      token,
      tenant,
      onSignal: (signal) => batcher.add(signal.type),
      onStatus: setStatus,
      onReconnect: () => batcher.resync(),
    });
    return () => {
      connection.stop();
      batcher.cancel();
    };
  }, [enabled, visible, token, tenant, cacheKey, queryClient]);

  return status;
}
