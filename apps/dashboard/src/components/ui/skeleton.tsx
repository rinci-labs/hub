import { Skeleton as AlmachSkeleton, type SkeletonProps } from "@almach/ui/skeleton";

import { cn } from "@/lib/utils";

function Skeleton({ className, ...props }: SkeletonProps) {
  return <AlmachSkeleton className={cn("rounded-lg", className)} {...props} />;
}

export { Skeleton };
