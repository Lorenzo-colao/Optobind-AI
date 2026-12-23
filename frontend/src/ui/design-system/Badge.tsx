import * as React from "react";
import { cn } from "./cn";

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: "neutral" | "accent" | "pass" | "warn" | "fail";
  mono?: boolean;
}

export function Badge({ className, tone = "neutral", mono = false, ...props }: BadgeProps) {
  const tones: Record<NonNullable<BadgeProps["tone"]>, string> = {
    neutral: "bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-transparent",
    accent: "bg-[var(--accent-soft)] text-[var(--accent)] border-transparent",
    pass: "bg-[var(--status-pass-soft)] text-[var(--status-pass)] border-transparent",
    warn: "bg-[var(--status-warn-soft)] text-[var(--status-warn)] border-transparent",
    fail: "bg-[var(--status-fail-soft)] text-[var(--status-fail)] border-transparent",
  };
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold leading-tight whitespace-nowrap",
        tones[tone],
        mono && "font-mono-num",
        className,
      )}
      {...props}
    />
  );
}
