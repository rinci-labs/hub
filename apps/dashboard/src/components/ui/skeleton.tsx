import { Skeleton as RinciSkeleton, type SkeletonProps } from "@rinci/ui/skeleton";

import { cn } from "@/lib/utils";

function Skeleton({ className, ...props }: SkeletonProps) {
  return <RinciSkeleton className={cn("rounded-lg", className)} {...props} />;
}

export { Skeleton };
