import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
// Not from the kit index: it would bring the tables to the sign-in page.
import { ConfirmProvider } from "@/components/kit/confirm";
import { TooltipProvider } from "@/components/ui/tooltip";

// The API client already retries failed reads. Retrying again on top of that
// kept pages on their loading state for about 20 seconds when the API is down.
export const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

/** Data and tooltip context for the signed-in app and the sign-in pages. */
export default function Providers({ children }: { children: ReactNode }) {
  return (
    <TooltipProvider>
      <QueryClientProvider client={queryClient}>
        <ConfirmProvider>{children}</ConfirmProvider>
      </QueryClientProvider>
    </TooltipProvider>
  );
}
