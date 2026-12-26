import type * as echarts from "echarts";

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
    backgroundColor: isDark ? "rgba(15, 16, 21, 0.88)" : "rgba(255, 255, 255, 0.94)",
    borderColor: isDark ? "rgba(255, 255, 255, 0.13)" : "rgba(15, 23, 42, 0.12)",
    borderWidth: 1,
    padding: [9, 12],
    extraCssText: isDark
      ? "border-radius: 8px; backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); box-shadow: inset 0 1px 0 rgba(255,255,255,0.08), 0 14px 36px -8px rgba(0,0,0,0.75);"
      : "border-radius: 8px; backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); box-shadow: 0 12px 30px -8px rgba(15,23,42,0.14);",
    textStyle: {
      color: textPrimary,
      fontSize: 11.5,
      fontFamily: EDITORIAL_CHART_FONT,
    },
  };
}

/**
 * Whisper-quiet hairline gridline so the scientific data stays the sole hero.
 */
export function editorialSplitLine(theme: "dark" | "light") {
  return {
    lineStyle: {
      color: theme === "dark" ? "rgba(255, 255, 255, 0.055)" : "rgba(15, 23, 42, 0.06)",
      type: "dashed" as const,
      width: 1,
    },
  };
}
