import * as echarts from "echarts";

export const EDITORIAL_CHART_FONT =
  '"Inter Variable", "Inter", system-ui, -apple-system, sans-serif';

/**
 * Unified frosted-glass tooltip matching the Cinema 3D Viewer & Linear Obsidian Precision.
 */
export function editorialTooltipBase(
  theme: "dark" | "light",
  textPrimary: string,
): Partial<echarts.TooltipComponentOption> {
  const isDark = theme === "dark";
  return {
    confine: true,
    backgroundColor: isDark ? "rgba(13, 14, 19, 0.92)" : "rgba(255, 255, 255, 0.96)",
    borderColor: isDark ? "rgba(255, 255, 255, 0.13)" : "rgba(15, 23, 42, 0.11)",
    borderWidth: 1,
    padding: [9, 12],
    extraCssText: isDark
      ? "border-radius: 8px; backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px); box-shadow: inset 0 1px 0 rgba(255,255,255,0.08), 0 16px 38px -8px rgba(0,0,0,0.78);"
      : "border-radius: 8px; backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px); box-shadow: 0 12px 30px -8px rgba(15,23,42,0.14);",
    textStyle: {
      color: textPrimary,
      fontSize: 11.5,
      fontFamily: EDITORIAL_CHART_FONT,
    },
  };
}

/**
 * Ultra-whisper solid hairline gridline — keeps dashed strokes exclusively for semantic thresholds.
 */
export function editorialSplitLine(theme: "dark" | "light") {
  return {
    lineStyle: {
      color: theme === "dark" ? "rgba(255, 255, 255, 0.045)" : "rgba(15, 23, 42, 0.055)",
      type: "solid" as const,
      width: 1,
    },
  };
}

/**
 * Crisp vertical hover crosshair for time-series / sequential scientific traces.
 */
export function editorialAxisPointer(theme: "dark" | "light") {
  return {
    type: "line" as const,
    lineStyle: {
      color: theme === "dark" ? "rgba(255, 255, 255, 0.18)" : "rgba(15, 23, 42, 0.18)",
      width: 1,
      type: "solid" as const,
    },
  };
}

/**
 * Frosted micro-pill badge for markLine thresholds — zero overlap with left Y-axis ticks,
 * never rotated sideways on vertical thresholds, legible over any curve or bar.
 */
export function editorialThresholdLabel(
  theme: "dark" | "light",
  color: string,
  opts?: {
    formatter?: string;
    position?: "insideEndTop" | "insideEndBottom" | "end" | "insideStartTop";
    distance?: number | [number, number];
    borderColor?: string;
  },
) {
  const isDark = theme === "dark";
  return {
    show: true,
    formatter: opts?.formatter,
    position: opts?.position ?? "insideEndTop",
    distance: opts?.distance ?? [6, 5],
    rotate: 0,
    color,
    backgroundColor: isDark ? "rgba(17, 18, 22, 0.92)" : "rgba(255, 255, 255, 0.98)",
    borderColor: opts?.borderColor ?? (isDark ? "rgba(255, 255, 255, 0.14)" : "rgba(15, 23, 42, 0.16)"),
    borderWidth: 1,
    borderRadius: 4,
    padding: [2, 6] as [number, number],
    fontSize: 10,
    fontWeight: 600 as const,
    lineHeight: 13,
    fontFamily: EDITORIAL_CHART_FONT,
  };
}

/**
 * Clean semantic threshold stroke (reserved exclusively for scientific gates / cutoffs).
 */
export function editorialThresholdLine(color: string, opacity = 0.72) {
  return {
    color,
    type: [4, 4] as [number, number],
    width: 1.15,
    opacity,
  };
}

/**
 * Multi-stop vertical luminous area gradient for editorial line charts.
 */
export function editorialAreaGradient(
  rgb: string,
  theme: "dark" | "light",
  peakAlpha?: number,
) {
  const peak = peakAlpha ?? (theme === "dark" ? 0.24 : 0.18);
  return new echarts.graphic.LinearGradient(0, 0, 0, 1, [
    { offset: 0, color: `rgba(${rgb}, ${peak})` },
    { offset: 0.55, color: `rgba(${rgb}, ${(peak * 0.28).toFixed(3)})` },
    { offset: 1, color: `rgba(${rgb}, 0)` },
  ]);
}

/**
 * Calibrated whisper-soft emerald fill for scientific "Zone idéale" target corridors & quadrants.
 */
export function editorialIdealZoneColor(theme: "dark" | "light", tone: "pass" | "accent" = "pass"): string {
  const isDark = theme === "dark";
  if (tone === "accent") {
    return isDark ? "rgba(59, 130, 246, 0.065)" : "rgba(37, 99, 235, 0.065)";
  }
  return isDark ? "rgba(52, 211, 153, 0.055)" : "rgba(5, 150, 105, 0.075)";
}

/**
 * Clean human-readable numeric tick formatter that prevents IEEE-754 float noise when zoomed.
 */
export function formatEditorialAxisTick(v: number): string {
  if (!Number.isFinite(v)) return "";
  if (Math.abs(v) < 1e-9) return "0";
  const abs = Math.abs(v);
  if (abs >= 100) return String(Math.round(v));
  if (abs >= 10) return Number(v.toFixed(1)).toString();
  if (abs >= 1) return Number(v.toFixed(2)).toString();
  return Number(v.toFixed(3)).toString();
}


