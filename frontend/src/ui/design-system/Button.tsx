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
        "bg-gradient-to-b from-[#4c7ef8] to-[#3665e8] text-[var(--accent-ink)] border border-[#6da3ff]/35 shadow-[var(--shadow-btn-primary)] hover:from-[#5989fa] hover:to-[#3f6ff0]",
      secondary:
        "bg-[var(--bg-control)] text-[var(--text-primary)] border border-[var(--border)] shadow-[var(--shadow-btn-secondary)] hover:bg-[var(--bg-control-hover)] hover:border-[var(--border-strong)]",
      subtle:
        "bg-[var(--bg-track)] text-[var(--text-secondary)] border border-[var(--border)]/70 hover:bg-[var(--bg-control)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]",
      ghost:
        "bg-transparent text-[var(--text-secondary)] border border-transparent hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)]",
      danger:
        "bg-[var(--status-fail-soft)] text-[var(--status-fail)] border border-[var(--status-fail)]/30 hover:bg-[var(--status-fail)] hover:text-white",
    };

    const sizes: Record<NonNullable<ButtonProps["size"]>, string> = {
      sm: "h-7 px-2.5 text-[11.5px] gap-1.5 rounded-[8px]",
      md: "h-[var(--control-height)] px-3.5 text-[12.5px] gap-2 rounded-[var(--radius-sm)]",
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
