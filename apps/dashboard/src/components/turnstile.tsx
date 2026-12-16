import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { branding } from "@/branding";
import { Button } from "@/components/ui/button";

/**
 * Cloudflare Turnstile, rendered explicitly. When the install sets a site key,
 * sign-in, sign-up and password reset need a fresh token in the
 * `x-captcha-response` header; each token works once.
 */

export const turnstileScriptUrl =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

export const captchaHeader = "x-captcha-response";

type TurnstileOptions = {
  sitekey: string;
  theme?: "light" | "dark" | "auto";
  action?: string;
  callback?: (token: string) => void;
  "expired-callback"?: () => void;
  "error-callback"?: (code?: string) => boolean | void;
};

/** The part of `window.turnstile` this app uses. */
export type TurnstileApi = {
  render(container: HTMLElement, options: TurnstileOptions): string | null | undefined;
  reset(widgetId?: string): void;
  remove(widgetId?: string): void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | null = null;

/** Add the Turnstile script once; later calls share the same promise. */
export function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (loading) return loading;
  const promise = new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = turnstileScriptUrl;
    script.async = true;
    script.defer = true;
    const fail = () => {
      script.remove();
      reject(new Error("Could not load the security check"));
    };
    script.addEventListener("load", () => {
      if (window.turnstile) resolve(window.turnstile);
      else fail();
    });
    script.addEventListener("error", fail);
    document.head.append(script);
  });
  loading = promise;
  // Settled: once loaded, window.turnstile answers later calls; after a
  // failure the next attempt adds the script again.
  const settle = () => {
    if (loading === promise) loading = null;
  };
  promise.then(settle, settle);
  return promise;
}

type Status = "loading" | "ready" | "failed";

/**
 * The widget itself. `onToken` gets a token when the check passes and null
 * when it expires or fails. Bump `resetSignal` to ask for a new token (after
 * every submit, since a token is single-use).
 */
export function Turnstile({
  siteKey,
  onToken,
  resetSignal = 0,
  action,
}: {
  siteKey: string;
  onToken: (token: string | null) => void;
  resetSignal?: number;
  action?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  const [status, setStatus] = useState<Status>("loading");
  const [hasToken, setHasToken] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    onTokenRef.current = onToken;
  }, [onToken]);

  useEffect(() => {
    let cancelled = false;
    const report = (token: string | null) => {
      if (cancelled) return;
      setHasToken(token !== null);
      onTokenRef.current(token);
    };
    loadTurnstile().then(
      (api) => {
        if (cancelled || !container.current) return;
        widgetId.current =
          api.render(container.current, {
            sitekey: siteKey,
            theme: branding.scheme === "light" ? "light" : "dark",
            ...(action ? { action } : {}),
            callback: (token) => {
              setFailed(false);
              report(token);
            },
            "expired-callback": () => {
              report(null);
              if (widgetId.current) api.reset(widgetId.current);
            },
            // Turnstile retries on its own after an error; resetting here as
            // well could loop on a bad site key, so the user retries instead.
            "error-callback": () => {
              report(null);
              setFailed(true);
              return true;
            },
          }) ?? null;
        setStatus("ready");
      },
      () => {
        if (!cancelled) setStatus("failed");
      },
    );
    return () => {
      cancelled = true;
      if (widgetId.current) window.turnstile?.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [siteKey, action]);

  useEffect(() => {
    if (resetSignal === 0 || !widgetId.current) return;
    setHasToken(false);
    setFailed(false);
    window.turnstile?.reset(widgetId.current);
  }, [resetSignal]);

  function retry() {
    setFailed(false);
    if (widgetId.current) window.turnstile?.reset(widgetId.current);
  }

  let hint: ReactNode = null;
  if (status === "failed") {
    hint = "The security check could not load. Reload the page to try again.";
  } else if (failed) {
    hint = (
      <>
        The security check failed.{" "}
        <Button
 variant="link"
          className="text-paper underline-offset-4 data-[hovered]:text-signal data-[hovered]:underline h-auto p-0 font-normal"
          onPress={retry}
          type="button"
        >
          Try again
        </Button>
      </>
    );
  } else if (!hasToken) {
    hint = "Complete the security check to continue.";
  }

  return (
    <div aria-label="Security check" className="grid gap-2" role="group">
      {/* Turnstile draws a fixed-width iframe; let it scroll rather than overflow on narrow screens. */}
      <div className="min-h-[65px] max-w-full overflow-x-auto" data-testid="turnstile-widget" ref={container} />
      {hint ? (
        <p aria-live="polite" className="text-xs text-dim">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/**
 * State for one form protected by Turnstile. `ready` is false until a token
 * arrives (always true without a site key); `headers()` gives the header to
 * send with the Better Auth call; call `reset()` after every submit.
 */
export function useTurnstile(siteKey: string | null, action?: string) {
  const [token, setTokenState] = useState<string | null>(null);
  const tokenRef = useRef<string | null>(null);
  const [resetSignal, setResetSignal] = useState(0);

  const setToken = useCallback((next: string | null) => {
    tokenRef.current = next;
    setTokenState(next);
  }, []);

  const reset = useCallback(() => {
    if (!siteKey) return;
    tokenRef.current = null;
    setTokenState(null);
    setResetSignal((count) => count + 1);
  }, [siteKey]);

  const headers = useCallback((): Record<string, string> | undefined => {
    const current = tokenRef.current;
    return siteKey && current ? { [captchaHeader]: current } : undefined;
  }, [siteKey]);

  const widget = useMemo(
    () =>
      siteKey ? (
        <Turnstile action={action} onToken={setToken} resetSignal={resetSignal} siteKey={siteKey} />
      ) : null,
    [siteKey, action, setToken, resetSignal],
  );

  return { ready: !siteKey || token !== null, headers, reset, widget };
}
