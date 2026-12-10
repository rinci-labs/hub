import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmProvider } from "@/components/kit";
import { TooltipProvider } from "@/components/ui/tooltip";

export const queryClient = new QueryClient();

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
