import { RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { cn } from "@/ui/design-system";

export interface ChartZoomControlsProps {
  isZoomed: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
  canZoomIn?: boolean;
  size?: "sm" | "xs";
  label?: string;
  iconOnlyReset?: boolean;
  hint?: string;
  className?: string;
}

/**
 * Unified Obsidian Precision `+ / − / Reset` chart zoom capsule matching ScatterParetoChart.
 */
export function ChartZoomControls({
  isZoomed,
  onZoomIn,
  onZoomOut,
  onReset,
  canZoomIn = true,
  size = "sm",
  label,
  iconOnlyReset = false,
  hint = "Ctrl + molette : zoomer · Glisser : déplacer",
  className,
}: ChartZoomControlsProps) {
  const btnCls =
    size === "xs"
      ? "flex h-4.5 w-4.5 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-30"
      : "flex h-5.5 w-5.5 cursor-pointer items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-30";

  const iconCls = size === "xs" ? "h-2.5 w-2.5" : "h-3 w-3";

  return (
    <div
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5 rounded-[7px] border border-[var(--border)]/80 bg-[var(--bg-surface)]/88 p-0.5 backdrop-blur-xs",
        className,
      )}
      title={hint}
    >
      <button
        type="button"
        onClick={onZoomIn}
        disabled={!canZoomIn}
        title="Zoomer (Ctrl + molette haut)"
        aria-label="Zoomer dans le graphique"
        className={btnCls}
      >
        <ZoomIn className={iconCls} />
      </button>
      <button
        type="button"
        onClick={onZoomOut}
        disabled={!isZoomed}
        title="Dézoomer (Ctrl + molette bas)"
        aria-label="Dézoomer le graphique"
        className={btnCls}
      >
        <ZoomOut className={iconCls} />
      </button>
      {isZoomed && (
        <button
          type="button"
          onClick={onReset}
          title="Réinitialiser le zoom"
          aria-label="Réinitialiser le zoom"
          className={cn(
            "flex cursor-pointer items-center justify-center gap-1 rounded-[4px] bg-[var(--accent-soft)] font-medium text-[var(--accent)] transition-opacity hover:opacity-90",
            iconOnlyReset
              ? size === "xs"
                ? "h-4.5 w-4.5"
                : "h-5.5 w-5.5"
              : size === "xs"
                ? "h-4.5 px-1 text-[9.5px]"
                : "h-5.5 px-1.5 text-[10px]",
          )}
        >
          <RotateCcw className="h-2.5 w-2.5" />
          {!iconOnlyReset && <span>{label ?? "Reset"}</span>}
        </button>
      )}
    </div>
  );
}
