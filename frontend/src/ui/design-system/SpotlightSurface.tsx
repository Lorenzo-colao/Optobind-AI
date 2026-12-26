import * as React from "react";
import { cn } from "./cn";

export interface SpotlightSurfaceProps extends React.HTMLAttributes<HTMLElement> {
  as?: "section" | "div";
}

/**
 * Raycast / Linear cursor-tracking radial catch-light surface.
 * Updates CSS variables directly on the DOM node (zero React re-renders during pointer motion).
 */
export function SpotlightSurface({
  as = "section",
  className,
  children,
  onMouseMove,
  ...rest
}: SpotlightSurfaceProps) {
  const ref = React.useRef<HTMLElement | null>(null);

  const handleMouseMove = (e: React.MouseEvent<HTMLElement>) => {
    const el = ref.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      el.style.setProperty("--spot-x", `${e.clientX - rect.left}px`);
      el.style.setProperty("--spot-y", `${e.clientY - rect.top}px`);
    }
    onMouseMove?.(e);
  };

  const Tag = as;
  return (
    <Tag
      ref={ref as never}
      onMouseMove={handleMouseMove}
      className={cn("spotlight-surface", className)}
      {...rest}
    >
      {children}
    </Tag>
  );
}
