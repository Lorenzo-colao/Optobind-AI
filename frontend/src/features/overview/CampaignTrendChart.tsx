import * as React from "react";
import * as echarts from "echarts";
import { motion } from "framer-motion";
import { TrendingUp } from "lucide-react";
import type { RunSummary } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import { attachCtrlWheelZoom, isRangeZoomed, stepChartZoom } from "@/ui/charts/ctrlWheelZoom";
import { ChartZoomControls } from "@/ui/charts/ChartZoomControls";
import {
  editorialAreaGradient,
  editorialAxisPointer,
  editorialIdealZoneColor,
  editorialSplitLine,
  editorialThresholdLabel,
  editorialThresholdLine,
  editorialTooltipBase,
  EDITORIAL_CHART_FONT,
} from "@/ui/charts/chartTheme";
import { cn } from "@/ui/design-system";
import { readThemeColors } from "../analytics/metrics";

export interface CampaignTrendChartProps {
  runs: RunSummary[];
  onSelectRun: (runId: string) => void;
  className?: string;
}

type TrendMetric = "best_score" | "best_plddt" | "n_passed";

const CHART_FONT = EDITORIAL_CHART_FONT;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Unambiguous chronological X-axis labels (always includes day context so timestamps never look inverted). */
function formatUniqueAxisLabels(ordered: RunSummary[]): string[] {
  const dayCounts = new Map<string, number>();
  const dayKeys = ordered.map((run) => {
    if (run.timestamp && run.timestamp > 0) {
      const d = new Date(run.timestamp * 1000);
      const day = d
        .toLocaleDateString("fr-FR", { day: "numeric", month: "short" })
        .replace(".", "");
      dayCounts.set(day, (dayCounts.get(day) ?? 0) + 1);
      return day;
    }
    return "";
  });

  return ordered.map((run, idx) => {
    const day = dayKeys[idx];
    if (day && run.timestamp && run.timestamp > 0) {
      const totalOnDay = dayCounts.get(day) ?? 1;
      if (totalOnDay === 1) return day;
      const d = new Date(run.timestamp * 1000);
      const hh = String(d.getHours()).padStart(2, "0");
      return `${day} ${hh}h`;
    }
    const compact = run.run_id.replace(/^(camp|opt|run)_/i, "");
    return compact.length > 9 ? `${compact.slice(0, 8)}…` : compact || `#${idx + 1}`;
  });
}

export function CampaignTrendChart({ runs, onSelectRun, className }: CampaignTrendChartProps) {
  const theme = useStudioStore((s) => s.theme);
  const [metric, setMetric] = React.useState<TrendMetric>("best_score");
  const [isZoomed, setIsZoomed] = React.useState(false);
  const elRef = React.useRef<HTMLDivElement | null>(null);
  const chartRef = React.useRef<echarts.ECharts | null>(null);
  const zoomRangeRef = React.useRef<[number, number]>([0, 100]);
  const orderedRef = React.useRef<RunSummary[]>([]);
  const onSelectRunRef = React.useRef(onSelectRun);

  React.useEffect(() => {
    onSelectRunRef.current = onSelectRun;
  }, [onSelectRun]);

  // Chronological (oldest -> newest) last 20 runs with validated 3D designs
  const ordered = React.useMemo(() => {
    const valid = runs.filter((r) => r.n_validated > 0 && (r.best_plddt > 0 || r.best_score > 0));
    const sorted = [...valid].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    return sorted.slice(-20);
  }, [runs]);

  React.useEffect(() => {
    orderedRef.current = ordered;
  }, [ordered]);

  const hasData = ordered.length > 0;
  const [chartInstanceKey, setChartInstanceKey] = React.useState(0);

  React.useEffect(() => {
    if (!hasData) return;
    const el = elRef.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    chartRef.current = chart;
    setChartInstanceKey((k) => k + 1);

    const handleClick = (params: echarts.ECElementEvent) => {
      if (typeof params.dataIndex === "number") {
        const r = orderedRef.current[params.dataIndex];
        if (r) onSelectRunRef.current(r.run_id);
      }
    };
    chart.on("click", handleClick);

    const handleDataZoom = () => {
      const opt = chart.getOption() as {
        dataZoom?: Array<{ start?: number; end?: number }>;
      };
      const dz = opt?.dataZoom?.[0];
      const next: [number, number] = [dz?.start ?? 0, dz?.end ?? 100];
      zoomRangeRef.current = next;
      setIsZoomed(isRangeZoomed(next));
    };
    chart.on("datazoom", handleDataZoom);

    const detachWheelZoom = attachCtrlWheelZoom({
      el,
      chart,
      axes: "x",
      getRanges: () => ({ x: zoomRangeRef.current, y: [0, 100] }),
      setRanges: (next) => {
        zoomRangeRef.current = next.x;
        setIsZoomed(isRangeZoomed(next.x));
      },
    });

    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(el);
    return () => {
      ro.disconnect();
      detachWheelZoom();
      chart.off("click", handleClick);
      chart.off("datazoom", handleDataZoom);
      chart.dispose();
      chartRef.current = null;
    };
  }, [hasData]);

  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const c = readThemeColors();

    const labels = formatUniqueAxisLabels(ordered);
    const values = ordered.map((r) =>
      metric === "best_score"
        ? Number((r.best_score || 0).toFixed(1))
        : metric === "best_plddt"
          ? Number((r.best_plddt || 0).toFixed(1))
          : r.n_passed || 0,
    );
    const validatedCounts = ordered.map((r) => r.n_validated || 0);
    const maxValidated = Math.max(10, ...validatedCounts);
    const rightMax = Math.ceil(maxValidated / 10) * 10;

    const metricLabel =
      metric === "best_score"
        ? "Score"
        : metric === "best_plddt"
          ? "pLDDT"
          : "PASS";
    const threshold = metric === "best_plddt" ? 85 : metric === "best_score" ? 70 : null;
    const yMin = metric === "best_plddt" ? 50 : 0;
    const yMax = metric === "best_plddt" || metric === "best_score" ? 100 : undefined;
    const yInterval = metric === "best_plddt" ? 10 : metric === "best_score" ? 25 : undefined;
    const isDark = theme === "dark";
    const isPassMetric = metric === "n_passed";
    const lineColor = isPassMetric ? c.pass : c.accent;
    const lineRgb = isPassMetric
      ? isDark ? "52, 211, 153" : "5, 150, 105"
      : isDark ? "96, 165, 250" : "37, 99, 235";

    const areaGradient = editorialAreaGradient(lineRgb, theme, isDark ? 0.25 : 0.17);

    const barGradient = new echarts.graphic.LinearGradient(0, 0, 0, 1, [
      {
        offset: 0,
        color: isDark ? "rgba(148, 163, 184, 0.22)" : "rgba(15, 23, 42, 0.13)",
      },
      {
        offset: 1,
        color: isDark ? "rgba(148, 163, 184, 0.02)" : "rgba(15, 23, 42, 0.015)",
      },
    ]);

    const warnBorder = isDark ? "rgba(251, 191, 36, 0.38)" : "rgba(217, 119, 6, 0.34)";
    const passBandColor = editorialIdealZoneColor(theme, "pass");

    const option: echarts.EChartsOption = {
      animation: true,
      animationDuration: 320,
      animationEasing: "cubicOut",
      backgroundColor: "transparent",
      grid: { top: 20, right: 40, bottom: 26, left: 40 },
      dataZoom: [
        {
          id: "zoom-x",
          type: "inside",
          xAxisIndex: 0,
          filterMode: "none",
          start: zoomRangeRef.current[0],
          end: zoomRangeRef.current[1],
          zoomLock: true,
          zoomOnMouseWheel: false,
          moveOnMouseMove: true,
          moveOnMouseWheel: false,
          preventDefaultMouseMove: false,
        },
      ],
      tooltip: {
        ...editorialTooltipBase(theme, c.textPrimary),
        trigger: "axis",
        axisPointer: editorialAxisPointer(theme),
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [params];
          const first = arr[0] as { dataIndex?: number } | undefined;
          const r =
            typeof first?.dataIndex === "number" ? orderedRef.current[first.dataIndex] : null;
          if (!r) return "";
          const dt = r.timestamp
            ? new Date(r.timestamp * 1000).toLocaleString("fr-FR", {
                day: "numeric",
                month: "short",
                hour: "2-digit",
                minute: "2-digit",
              })
            : "—";
          const sysStr = [r.target_name, r.ligand_name].filter(Boolean).join(" · ");
          const activeVal =
            metric === "best_score"
              ? r.best_score || 0
              : metric === "best_plddt"
                ? r.best_plddt || 0
                : r.n_passed || 0;
          const deltaHtml =
            threshold !== null
              ? (() => {
                  const diff = activeVal - threshold;
                  const sign = diff >= 0 ? "+" : "";
                  const col = diff >= 0 ? c.pass : c.fail;
                  return `<span style="margin-left:6px;font-size:10.5px;font-weight:600;color:${col};">${sign}${diff.toFixed(1)}</span>`;
                })()
              : "";
          return `<div style="min-width:225px;font-variant-numeric:tabular-nums;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:${sysStr ? "2px" : "6px"};">
              <span style="display:inline-flex;align-items:center;gap:6px;font-weight:600;font-size:12px;color:${c.textPrimary};">
                <span style="width:7px;height:7px;border-radius:999px;background:${lineColor};box-shadow:0 0 8px rgba(${lineRgb},0.7);"></span>
                ${escapeHtml(r.run_id)}
              </span>
              <span style="font-size:10.5px;color:${c.textMuted};">${escapeHtml(dt)}</span>
            </div>
            ${sysStr ? `<div style="font-size:11px;color:${c.textSecondary};margin-bottom:7px;padding-left:13px;">${escapeHtml(sysStr)}</div>` : ""}
            <div style="display:flex;justify-content:space-between;gap:14px;margin-bottom:3.5px;font-size:11.5px;">
              <span style="color:${c.textMuted};">Meilleur Score</span>
              <span style="font-weight:600;color:${metric === "best_score" ? c.accent : c.textPrimary};">${(r.best_score || 0).toFixed(1)}${metric === "best_score" ? deltaHtml : ""}</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:14px;margin-bottom:3.5px;font-size:11.5px;">
              <span style="color:${c.textMuted};">Meilleur pLDDT</span>
              <span style="font-weight:600;color:${metric === "best_plddt" ? c.accent : c.textPrimary};">${(r.best_plddt || 0).toFixed(1)}${metric === "best_plddt" ? deltaHtml : ""}</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:14px;font-size:11.5px;">
              <span style="color:${c.textMuted};">PASS · Validés 3D · Total</span>
              <span><strong style="color:${r.n_passed > 0 ? c.pass : c.textSecondary};">${r.n_passed}</strong> · ${r.n_validated} · ${r.n_total}</span>
            </div>
            <div style="margin-top:7px;padding-top:6px;border-top:1px solid ${c.border};color:${c.textMuted};font-size:10.5px;">
              Cliquer pour inspecter dans l’Explorateur
            </div>
          </div>`;
        },
      },
      xAxis: {
        type: "category",
        data: labels,
        boundaryGap: true,
        axisLine: { lineStyle: { color: c.border, width: 1 } },
        axisTick: { show: false },
        axisLabel: {
          color: c.textMuted,
          fontSize: 10.5,
          fontWeight: 500,
          rotate: 0,
          margin: 10,
          hideOverlap: true,
          fontFamily: CHART_FONT,
        },
      },
      yAxis: [
        {
          type: "value",
          min: yMin,
          max: yMax,
          interval: yInterval,
          splitNumber: 4,
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: editorialSplitLine(theme),
          axisLabel: {
            color: c.textMuted,
            fontSize: 10.5,
            fontWeight: 500,
            margin: 10,
            fontFamily: CHART_FONT,
          },
        },
        {
          type: "value",
          min: 0,
          max: rightMax,
          splitNumber: 4,
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { show: false },
          axisLabel: {
            color: c.textMuted,
            fontSize: 10,
            fontWeight: 500,
            margin: 10,
            opacity: 0.65,
            fontFamily: CHART_FONT,
          },
        },
      ],
      series: [
        {
          name: "Validés 3D",
          type: "bar",
          yAxisIndex: 1,
          barMaxWidth: 8,
          data: validatedCounts,
          itemStyle: { color: barGradient, borderRadius: [3, 3, 0, 0] },
          emphasis: {
            itemStyle: {
              color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                { offset: 0, color: `rgba(${lineRgb}, 0.42)` },
                { offset: 1, color: `rgba(${lineRgb}, 0.06)` },
              ]),
            },
          },
          z: 1,
        },
        {
          name: metricLabel,
          type: "line",
          yAxisIndex: 0,
          smooth: 0.22,
          showSymbol: false,
          symbol: "circle",
          symbolSize: 7,
          data: values,
          lineStyle: {
            color: lineColor,
            width: 2.25,
            cap: "round",
            shadowColor: `rgba(${lineRgb}, ${isDark ? 0.45 : 0.22})`,
            shadowBlur: 12,
            shadowOffsetY: 3,
          },
          itemStyle: {
            color: lineColor,
            borderColor: c.bgSurface,
            borderWidth: 2,
          },
          emphasis: {
            scale: 1.25,
            itemStyle: {
              color: lineColor,
              borderColor: c.bgSurface,
              borderWidth: 2,
              shadowColor: `rgba(${lineRgb}, 0.85)`,
              shadowBlur: 10,
            },
          },
          areaStyle: {
            color: areaGradient,
          },
          markArea:
            threshold !== null && yMax !== undefined
              ? {
                  silent: true,
                  itemStyle: { color: passBandColor },
                  data: [[{ yAxis: threshold }, { yAxis: yMax }]],
                }
              : undefined,
          markLine:
            threshold !== null
              ? {
                  symbol: ["none", "none"],
                  silent: true,
                  lineStyle: editorialThresholdLine(c.warn, 0.72),
                  label: editorialThresholdLabel(theme, c.warn, {
                    formatter: `Seuil ${threshold}`,
                    position: "insideEndTop",
                    distance: [6, 4],
                    borderColor: warnBorder,
                  }),
                  data: [{ yAxis: threshold }],
                }
              : undefined,
          z: 3,
        },
      ],
    };

    chart.setOption(option, { notMerge: true });
  }, [ordered, metric, theme, chartInstanceKey]);

  const handleStepZoom = (scale: number) => {
    stepChartZoom(
      chartRef.current,
      "x",
      scale,
      () => ({ x: zoomRangeRef.current, y: [0, 100] }),
      (next) => {
        zoomRangeRef.current = next.x;
        setIsZoomed(isRangeZoomed(next.x));
      },
    );
  };

  const handleResetZoom = () => {
    zoomRangeRef.current = [0, 100];
    setIsZoomed(false);
    chartRef.current?.dispatchAction({
      type: "dataZoom",
      dataZoomIndex: 0,
      start: 0,
      end: 100,
    });
  };

  return (
    <section className={cn("bento-card flex flex-col overflow-hidden", className)}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)]/70 px-5 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <TrendingUp className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="font-[var(--font-display)] text-[14px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
              Progression inter-campagnes
            </h2>
            <span className="font-mono-num text-[11.5px] text-[var(--text-muted)]">
              · {ordered.length} derniers runs
            </span>
          </div>

          {hasData && (
            <div className="hidden items-center gap-3 border-l border-[var(--border)] pl-3 text-[11px] text-[var(--text-muted)] sm:flex">
              <span className="inline-flex items-center gap-1.5">
                <span
                  className={cn(
                    "h-[2px] w-3 rounded-full",
                    metric === "n_passed" ? "bg-[var(--status-pass)]" : "bg-[var(--accent)]",
                  )}
                />
                <span>
                  {metric === "best_score"
                    ? "Meilleur Score"
                    : metric === "best_plddt"
                      ? "Meilleur pLDDT"
                      : "Candidats PASS"}
                </span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-1.5 rounded-[1.5px] bg-[var(--text-muted)]/40" />
                <span>Validés 3D</span>
              </span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {hasData && (
            <ChartZoomControls
              isZoomed={isZoomed}
              onZoomIn={() => handleStepZoom(0.75)}
              onZoomOut={() => handleStepZoom(1.333)}
              onReset={handleResetZoom}
            />
          )}
          <div className="seg-track">
            {(
              [
                ["best_score", "Score"],
                ["best_plddt", "pLDDT"],
                ["n_passed", "PASS"],
              ] as const
            ).map(([id, label]) => {
              const active = metric === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setMetric(id)}
                  className={cn(
                    "relative inline-flex h-7 cursor-pointer items-center rounded-[6px] px-2.5 text-[12px] font-medium transition-colors",
                    active
                      ? "text-[var(--text-primary)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId="trend-metric-pill"
                      transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                      className="absolute inset-0 rounded-[6px] bg-[var(--bg-pill-active)] shadow-[var(--shadow-pill-active)]"
                    />
                  )}
                  <span className="relative z-10">{label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {!hasData ? (
        <div className="flex h-[180px] items-center justify-center px-6 text-center text-[12.5px] text-[var(--text-muted)]">
          Lancez une campagne avec validation 3D pour visualiser la courbe de progression.
        </div>
      ) : (
        <div
          ref={elRef}
          title="Ctrl + molette : zoomer · Glisser : déplacer · Cliquer : ouvrir le run"
          className={cn(
            "h-[192px] w-full px-2 pb-1.5 pt-1",
            isZoomed ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
          )}
        />
      )}
    </section>
  );
}
