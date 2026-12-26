import * as React from "react";
import * as echarts from "echarts";
import { Award } from "lucide-react";
import type { VariantRow } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import { ChartZoomControls } from "@/ui/charts/ChartZoomControls";
import {
  editorialIdealZoneColor,
  editorialTooltipBase,
  EDITORIAL_CHART_FONT,
} from "@/ui/charts/chartTheme";
import { cn } from "@/ui/design-system";
import { COMPARE_TINTS, parseNum, readThemeColors } from "../analytics/metrics";

export interface CompareRadarChartProps {
  candidates: VariantRow[];
  runId?: string | null;
  className?: string;
}

interface RadarAxisDef {
  id: string;
  label: string;
  key: string;
  unit: string;
  decimals: number;
  /** Maps raw metric value to a 0–100 normalized score (100 = ideal outer rim). */
  normalize: (v: number) => number;
  direction: "higher" | "lower";
}

const RADAR_AXES: RadarAxisDef[] = [
  {
    id: "plddt",
    label: "pLDDT",
    key: "plddt_mean",
    unit: "",
    decimals: 1,
    normalize: (v) => Math.max(0, Math.min(100, ((v - 50) / 50) * 100)),
    direction: "higher",
  },
  {
    id: "mrmsd",
    label: "Précision motif",
    key: "motif_rmsd_angstrom",
    unit: "Å",
    decimals: 2,
    normalize: (v) => Math.max(0, Math.min(100, (1 - v / 3.0) * 100)),
    direction: "lower",
  },
  {
    id: "switch",
    label: "Switch ON/OFF",
    key: "allosteric_switch_score",
    unit: "",
    decimals: 1,
    normalize: (v) => Math.max(0, Math.min(100, (v / 50) * 100)),
    direction: "higher",
  },
  {
    id: "photo",
    label: "Photophysique",
    key: "photophysics_score",
    unit: "",
    decimals: 1,
    normalize: (v) => Math.max(0, Math.min(100, v)),
    direction: "higher",
  },
  {
    id: "bind",
    label: "Boltz-2 P(bind)",
    key: "boltz2_bind_prob",
    unit: "",
    decimals: 2,
    normalize: (v) => Math.max(0, Math.min(100, v * 100)),
    direction: "higher",
  },
  {
    id: "md",
    label: "Stabilité MD",
    key: "md_stability_score",
    unit: "",
    decimals: 1,
    normalize: (v) => Math.max(0, Math.min(100, v)),
    direction: "higher",
  },
];

function shortLabel(name: string, runId?: string | null): string {
  if (runId && name.startsWith(`${runId}_`)) return name.slice(runId.length + 1);
  const idx = name.indexOf("scaffold_");
  if (idx > 0) return name.slice(idx);
  return name.length > 22 ? `…${name.slice(-20)}` : name;
}

function compactTag(name: string, runId?: string | null): string {
  const s = shortLabel(name, runId);
  return s.replace(/^scaffold_/i, "");
}

function getValidRaw(row: VariantRow, axis: RadarAxisDef): number | null {
  const n = parseNum(row[axis.key]);
  if (n === null) return null;
  if (axis.key === "plddt_mean" && n <= 0) return null;
  if (axis.key.includes("rmsd") && n >= 90) return null;
  return n;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const RADAR_ZOOM_MINS = [0, 25, 50, 70, 80] as const;

export function CompareRadarChart({ candidates, runId, className }: CompareRadarChartProps) {
  const theme = useStudioStore((s) => s.theme);
  const [commonAxesOnly, setCommonAxesOnly] = React.useState(true);
  const [zoomStep, setZoomStep] = React.useState(0);
  const chartElRef = React.useRef<HTMLDivElement | null>(null);
  const chartRef = React.useRef<echarts.ECharts | null>(null);
  const radarMin = RADAR_ZOOM_MINS[zoomStep];

  const axisCoverage = React.useMemo(() => {
    return RADAR_AXES.map((ax) => {
      const count = candidates.reduce((acc, c) => acc + (getValidRaw(c, ax) !== null ? 1 : 0), 0);
      return { axis: ax, count, isComplete: count === candidates.length && count > 0 };
    });
  }, [candidates]);

  const partialAxes = React.useMemo(
    () => axisCoverage.filter((a) => a.count > 0 && !a.isComplete),
    [axisCoverage],
  );

  // Use complete axes by default when >= 3 exist so missing MD/Switch metrics NEVER collapse to 0!
  const plottedAxes = React.useMemo(() => {
    const complete = axisCoverage.filter((a) => a.isComplete).map((a) => a.axis);
    if (commonAxesOnly && complete.length >= 3) return complete;
    const anyData = axisCoverage.filter((a) => a.count > 0).map((a) => a.axis);
    return anyData.length >= 3 ? anyData : RADAR_AXES;
  }, [axisCoverage, commonAxesOnly]);

  const seriesPayload = React.useMemo(() => {
    return candidates.map((cand, idx) => {
      const tint = COMPARE_TINTS[idx % COMPARE_TINTS.length].css;
      const rawValues = plottedAxes.map((ax) => getValidRaw(cand, ax));
      const allRawValues = RADAR_AXES.map((ax) => getValidRaw(cand, ax));
      const normValues = plottedAxes.map((ax, i) => {
        const rv = rawValues[i];
        return rv !== null ? Number(ax.normalize(rv).toFixed(1)) : 0;
      });
      return {
        index: idx + 1,
        name: shortLabel(cand.variant_name, runId),
        compact: compactTag(cand.variant_name, runId),
        fullName: cand.variant_name,
        tint,
        rawValues,
        allRawValues,
        normValues,
      };
    });
  }, [candidates, runId, plottedAxes]);

  const objectiveWinners = React.useMemo(() => {
    return RADAR_AXES.map((ax, axIdx) => {
      let bestIdx = -1;
      let bestVal: number | null = null;
      seriesPayload.forEach((s, cIdx) => {
        const rv = s.allRawValues[axIdx];
        if (rv === null) return;
        if (
          bestVal === null ||
          (ax.direction === "higher" ? rv > bestVal : rv < bestVal)
        ) {
          bestVal = rv;
          bestIdx = cIdx;
        }
      });
      return {
        axis: ax,
        winnerIdx: bestIdx,
        winnerName: bestIdx >= 0 ? seriesPayload[bestIdx].name : null,
        winnerCompact: bestIdx >= 0 ? `#${bestIdx + 1} ${seriesPayload[bestIdx].compact}` : null,
        winnerTint: bestIdx >= 0 ? seriesPayload[bestIdx].tint : null,
        winnerVal: bestVal as number | null,
      };
    });
  }, [seriesPayload]);

  const overallLeader = React.useMemo(() => {
    const counts = new Map<number, number>();
    let validAxes = 0;
    for (const w of objectiveWinners) {
      if (w.winnerIdx >= 0) {
        validAxes++;
        counts.set(w.winnerIdx, (counts.get(w.winnerIdx) ?? 0) + 1);
      }
    }
    let topIdx = -1;
    let topCount = 0;
    counts.forEach((cnt, idx) => {
      if (cnt > topCount) {
        topCount = cnt;
        topIdx = idx;
      }
    });
    if (topIdx < 0 || !seriesPayload[topIdx]) return null;
    return {
      item: seriesPayload[topIdx],
      wins: topCount,
      total: validAxes,
    };
  }, [objectiveWinners, seriesPayload]);

  React.useEffect(() => {
    const el = chartElRef.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    chartRef.current = chart;

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      if (e.deltaY === 0) return;
      e.preventDefault();
      setZoomStep((s) =>
        e.deltaY < 0
          ? Math.min(RADAR_ZOOM_MINS.length - 1, s + 1)
          : Math.max(0, s - 1),
      );
    };
    el.addEventListener("wheel", onWheel, { passive: false });

    let rafId = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => chartRef.current?.resize());
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      el.removeEventListener("wheel", onWheel);
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const c = readThemeColors();

    const isDark = theme === "dark";
    const chartFont = EDITORIAL_CHART_FONT;
    const option: echarts.EChartsOption = {
      animation: true,
      animationDuration: 280,
      backgroundColor: "transparent",
      tooltip: {
        ...editorialTooltipBase(theme, c.textPrimary),
        trigger: "item",
        formatter: (params: unknown) => {
          const p = params as { dataIndex?: number };
          const item = typeof p.dataIndex === "number" ? seriesPayload[p.dataIndex] : null;
          if (!item) return "";
          const lines = plottedAxes.map((ax, i) => {
            const rv = item.rawValues[i];
            const txt =
              rv !== null
                ? `${rv.toFixed(ax.decimals)}${ax.unit ? ` ${ax.unit}` : ""}`
                : "Non évalué";
            return `<div style="display:flex;justify-content:space-between;gap:14px;margin-top:2px;">
              <span style="color:${c.textMuted};">${escapeHtml(ax.label)}</span>
              <span style="font-variant-numeric:tabular-nums;font-weight:500;${rv === null ? `color:${c.textMuted};font-style:italic;` : ""}">${escapeHtml(txt)}</span>
            </div>`;
          }).join("");
          return `<div style="min-width:195px;">
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
              <span style="display:inline-block;width:7px;height:7px;border-radius:999px;background:${item.tint};box-shadow:0 0 8px ${item.tint};"></span>
              <span style="font-weight:600;font-size:11.5px;">#${item.index} ${escapeHtml(item.name)}</span>
            </div>
            ${lines}
          </div>`;
        },
      },
      radar: {
        radius: "66%",
        center: ["50%", "53%"],
        splitNumber: 4,
        axisNameGap: 12,
        indicator: plottedAxes.map((ax, idx) => ({
          name: ax.label,
          min: radarMin,
          max: 100,
          axisLabel: idx === 0
            ? {
                show: true,
                color: c.textMuted,
                fontSize: 9.5,
                fontFamily: chartFont,
                formatter: (val: number) => {
                  const mid = Math.round((radarMin + 100) / 2);
                  return Math.abs(val - mid) < 2 || val === 100 || (radarMin > 0 && Math.abs(val - radarMin) < 1)
                    ? String(Math.round(val))
                    : "";
                },
              }
            : { show: false },
        })),
        axisName: {
          color: c.textSecondary,
          fontSize: 11,
          fontWeight: 500,
          fontFamily: chartFont,
        },
        splitLine: {
          lineStyle: {
            color: isDark ? "rgba(255, 255, 255, 0.065)" : "rgba(15, 23, 42, 0.08)",
            width: 1,
          },
        },
        splitArea: {
          areaStyle: {
            color: [
              "transparent",
              isDark ? "rgba(255, 255, 255, 0.015)" : "rgba(15, 23, 42, 0.018)",
              "transparent",
              editorialIdealZoneColor(theme, "pass"),
            ],
          },
        },
        axisLine: {
          lineStyle: {
            color: isDark ? "rgba(255, 255, 255, 0.075)" : "rgba(15, 23, 42, 0.09)",
            width: 1,
          },
        },
      },
      series: [
        {
          type: "radar",
          symbol: "circle",
          symbolSize: 5.5,
          emphasis: {
            focus: "self",
            lineStyle: { width: 2.8 },
            areaStyle: { opacity: 0.28 },
          },
          data: seriesPayload.map((item) => ({
            name: `#${item.index} ${item.compact}`,
            value: item.normValues.map((v) => Math.max(radarMin, v)),
            lineStyle: {
              color: item.tint,
              width: 2.1,
              shadowColor: item.tint,
              shadowBlur: isDark ? 8 : 3,
            },
            itemStyle: {
              color: c.bgSurface,
              borderColor: item.tint,
              borderWidth: 2,
            },
            areaStyle: { color: item.tint, opacity: isDark ? 0.15 : 0.12 },
          })),
        },
      ],
    };

    chart.setOption(option, { notMerge: true });
  }, [seriesPayload, plottedAxes, theme, radarMin]);

  return (
    <div className={cn("flex h-full min-h-0 flex-col overflow-hidden bg-[var(--bg-surface)]", className)}>
      {/* Crisp 1-row Legend + Common-Axes Guard + Overall Verdict Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-1.5 text-[11px]">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          {seriesPayload.map((item) => (
            <span key={item.fullName} className="font-mono-num inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)]">
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: item.tint }} />
              <span>#{item.index} {item.compact}</span>
            </span>
          ))}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <ChartZoomControls
            size="xs"
            isZoomed={zoomStep > 0}
            canZoomIn={zoomStep < RADAR_ZOOM_MINS.length - 1}
            onZoomIn={() => setZoomStep((s) => Math.min(RADAR_ZOOM_MINS.length - 1, s + 1))}
            onZoomOut={() => setZoomStep((s) => Math.max(0, s - 1))}
            onReset={() => setZoomStep(0)}
            label={zoomStep > 0 ? `${radarMin}–100` : undefined}
            hint="Ctrl + molette : zoomer la plage haute du radar"
          />
          {partialAxes.length > 0 && (
            <button
              type="button"
              onClick={() => setCommonAxesOnly((v) => !v)}
              title={
                commonAxesOnly
                  ? `Axes partiels masqués (${partialAxes.map((p) => p.axis.label).join(", ")}) pour éviter un faux 0 — cliquer pour tout afficher`
                  : "Afficher uniquement les axes évalués sur tous les candidats"
              }
              className="cursor-pointer rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)]"
            >
              {commonAxesOnly ? `Axes communs (${plottedAxes.length})` : `Tous (${plottedAxes.length})`}
            </button>
          )}
          {overallLeader && (
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-[5px] border border-[var(--status-pass)]/30 bg-[var(--status-pass-soft)]/50 px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-pass)]">
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: overallLeader.item.tint }}
              />
              <span className="font-mono-num">
                #{overallLeader.item.index} {overallLeader.item.compact}
              </span>
              <span className="font-mono-num opacity-85">
                ({overallLeader.wins}/{overallLeader.total})
              </span>
            </span>
          )}
        </div>
      </div>

      {/* ECharts Canvas 2D Radar */}
      <div className="min-h-0 flex-1 overflow-hidden p-2">
        <div
          ref={chartElRef}
          title="Ctrl + molette : zoomer sur la plage haute du radar"
          className="h-full w-full"
        />
      </div>

      {/* Objective Leaders Summary Grid — zero truncation with compact IDs */}
      <div className="shrink-0 border-t border-[var(--border)] bg-[var(--bg-subtle)]/45 p-2.5">
        <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
          <Award className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>Meilleur candidat par critère</span>
        </div>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          {objectiveWinners.map((w) => (
            <div
              key={w.axis.id}
              title={w.winnerName ? `${w.axis.label} : ${w.winnerName}` : w.axis.label}
              className="rounded-[8px] border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1.5"
            >
              <div className="truncate text-[10px] text-[var(--text-muted)]">{w.axis.label}</div>
              {w.winnerCompact && w.winnerVal !== null ? (
                <div className="mt-0.5 flex items-baseline justify-between gap-1.5">
                  <span className="inline-flex min-w-0 items-center gap-1">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: w.winnerTint ?? undefined }}
                    />
                    <span className="font-mono-num truncate text-[11px] font-medium text-[var(--text-primary)]">
                      {w.winnerCompact}
                    </span>
                  </span>
                  <span className="font-mono-num shrink-0 text-[11px] font-semibold text-[var(--status-pass)]">
                    {w.winnerVal.toFixed(w.axis.decimals)}
                    {w.axis.unit ? ` ${w.axis.unit}` : ""}
                  </span>
                </div>
              ) : (
                <div className="font-mono-num mt-0.5 text-[11px] text-[var(--text-muted)]">—</div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
