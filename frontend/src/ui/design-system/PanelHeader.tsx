import * as React from "react";
import { cn } from "./cn";

export function PanelHeader({
  title,
  subtitle,
  actions,
  className,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        "flex shrink-0 flex-wrap items-center justify-between gap-3 bg-transparent px-6 pt-5 pb-3",
        className,
      )}
    >
      <div className="min-w-0">
        <h1 className="truncate text-[21px] font-bold tracking-[-0.025em] text-[var(--text-primary)] leading-tight">
          {title}
        </h1>
        {subtitle && (
          <p className="mt-1 truncate text-[13px] font-normal text-[var(--text-muted)]">
            {subtitle}
          </p>
        )}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
