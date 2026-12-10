import type { ComponentProps } from "react";
import { Card as AlmachCard } from "@almach/ui/card";

import { cn } from "@/lib/utils";

function Card({ className, ...props }: ComponentProps<typeof AlmachCard>) {
  return (
    <AlmachCard
      className={cn("overflow-hidden rounded-xl text-sm shadow-none", className)}
      {...props}
    />
  );
}

/** Almach wraps a header's children in one column. The hub's headers often put
 *  a control beside the title, so the wrapper is flattened and each page lays
 *  the header out itself (a grid by default). */
function CardHeader({ className, ...props }: ComponentProps<typeof AlmachCard.Header>) {
  return (
    <AlmachCard.Header
      className={cn("grid auto-rows-min items-start justify-normal gap-1.5 last:pb-5 [&>div]:contents", className)}
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: ComponentProps<typeof AlmachCard.Title>) {
  return (
    <AlmachCard.Title
      className={cn("text-[15px] leading-snug font-medium tracking-normal", className)}
      {...props}
    />
  );
}

const CardDescription = AlmachCard.Description;
const CardContent = AlmachCard.Content;
const CardFooter = AlmachCard.Footer;

export { Card, CardHeader, CardFooter, CardTitle, CardDescription, CardContent };
