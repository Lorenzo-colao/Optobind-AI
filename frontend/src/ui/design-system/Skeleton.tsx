import { cn } from "./cn";

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "skeleton-shimmer rounded-[var(--radius-sm)]",
        className,
      )}
    />
  );
}
