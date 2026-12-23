import * as React from "react";
import { cn } from "./cn";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger" | "subtle";
  size?: "sm" | "md" | "icon";
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "secondary", size = "md", type = "button", ...props }, ref) => {
    const variants: Record<NonNullable<ButtonProps["variant"]>, string> = {
      primary:
        "bg-[var(--accent-solid)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] border border-transparent shadow-xs",
      secondary:
        "bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)]",
      subtle:
        "bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-transparent hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
      ghost:
        "bg-transparent text-[var(--text-secondary)] border border-transparent hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
      danger:
        "bg-[var(--status-fail-soft)] text-[var(--status-fail)] border border-[var(--status-fail)]/25 hover:bg-[var(--status-fail)] hover:text-white",
    };

    const sizes: Record<NonNullable<ButtonProps["size"]>, string> = {
      sm: "h-8 px-3 text-[12px] gap-1.5 rounded-[var(--radius-sm)]",
      md: "h-[var(--control-height)] px-3.5 text-[13px] gap-2 rounded-[var(--radius-sm)]",
      icon: "h-8 w-8 p-0 rounded-[var(--radius-sm)]",
    };

    return (
      <button
        ref={ref}
        type={type}
        className={cn(
          "inline-flex shrink-0 cursor-pointer items-center justify-center font-medium transition-all duration-150 select-none whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-45 active:scale-[0.98]",
          variants[variant],
          sizes[size],
          className,
        )}
        {...props}
      />
    );
  },
);
Button.displayName = "Button";
