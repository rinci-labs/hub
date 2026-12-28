import { useEffect } from "react";
import { RefreshCwIcon } from "lucide-react";
import { apiHost } from "../api-error";
import { docsPath } from "../paths";
import { BrandMark } from "@/components/brand";
import { Button } from "@/components/ui/button";

const retryMs = 10_000;

/**
 * Shown instead of the sign-in page and the dashboard while the API does not
 * answer. Tries again by itself until it does.
 */
export function ApiUnreachable({ onRetry }: { onRetry: () => void }) {
  useEffect(() => {
    const timer = setInterval(onRetry, retryMs);
    return () => clearInterval(timer);
  }, [onRetry]);

  return (
    <main className="flex min-h-[100dvh] flex-col items-center justify-center bg-ink px-4 py-10">
      <div className="w-full max-w-[420px]" role="alert">
        <BrandMark size={32} />
        <h1 className="mt-6 text-[24px] leading-tight font-medium tracking-tight">The API is not answering</h1>
        <p className="mt-3 text-sm leading-relaxed text-dim">
          This page loaded, but <span className="break-all text-paper">{apiHost}</span> did not respond, so signing in
          and your data are not available right now. If you were signed in, you still are.
        </p>
        <p className="mt-3 text-sm leading-relaxed text-dim">It tries again every 10 seconds.</p>
      </div>
      <div className="mt-7 flex w-full max-w-[420px] flex-wrap items-center gap-x-5 gap-y-3">
        <Button className="h-10" onPress={onRetry} type="button">
          <RefreshCwIcon data-icon="inline-start" />
          Try again
        </Button>
        <a className="text-sm text-dim underline-offset-4 hover:text-paper hover:underline" href={docsPath}>
          Read the docs
        </a>
      </div>
    </main>
  );
}
