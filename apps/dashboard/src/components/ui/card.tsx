import type { ComponentProps } from "react";
import { Card as RinciCard } from "@rinci/ui/card";

import { cn } from "@/lib/utils";

function Card({ className, ...props }: ComponentProps<typeof RinciCard>) {
  return (
    <RinciCard
      className={cn("overflow-hidden rounded-xl text-sm shadow-none", className)}
      {...props}
    />
  );
}

/** Rinci UI wraps a header's children in one column. The hub's headers often put
 *  a control beside the title, so the wrapper is flattened and each page lays
 *  the header out itself (a grid by default). */
function CardHeader({ className, ...props }: ComponentProps<typeof RinciCard.Header>) {
  return (
    <RinciCard.Header
      className={cn("grid auto-rows-min items-start justify-normal gap-1.5 last:pb-5 [&>div]:contents", className)}
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: ComponentProps<typeof RinciCard.Title>) {
  return (
    <RinciCard.Title
      className={cn("text-[15px] leading-snug font-medium tracking-normal", className)}
      {...props}
    />
  );
}

const CardDescription = RinciCard.Description;
const CardContent = RinciCard.Content;
const CardFooter = RinciCard.Footer;

export { Card, CardHeader, CardFooter, CardTitle, CardDescription, CardContent };
