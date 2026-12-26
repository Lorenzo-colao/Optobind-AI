import * as React from "react";
import * as echarts from "echarts";
import { RotateCcw, TrendingUp } from "lucide-react";
import type { RunSummary } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import { attachCtrlWheelZoom, isRangeZoomed } from "@/ui/charts/ctrlWheelZoom";
import { cn } from "@/ui/design-system";
import { readThemeColors } from "../analytics/metrics";

export interface CampaignTrendChartProps {
  runs: RunSummary[];
  onSelectRun: (runId: string) => void;
  className?: string;
}

type TrendMetric = "best_score" | "best_plddt" | "n_passed";

const CHART_FONT = '"Inter Variable", "Inter", system-ui, -apple-system, sans-serif';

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
    const isPassMetric = metric === "n_passed";
    const lineColor = isPassMetric ? c.pass : c.accent;

    const areaGradient = new echarts.graphic.LinearGradient(0, 0, 0, 1, [
      {
        offset: 0,
        color: isPassMetric ? "rgba(56, 217, 192, 0.22)" : "rgba(104, 160, 255, 0.22)",
      },
      {
        offset: 1,
        color: isPassMetric ? "rgba(56, 217, 192, 0.0)" : "rgba(104, 160, 255, 0.0)",
      },
    ]);

    const barColor =
      theme === "dark" ? "rgba(148, 163, 184, 0.28)" : "rgba(100, 116, 139, 0.22)";

    const option: echarts.EChartsOption = {
      animation: true,
      animationDuration: 260,
      backgroundColor: "transparent",
      grid: { top: 26, right: 44, bottom: 26, left: 44 },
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
        trigger: "axis",
        confine: true,
        axisPointer: {
          type: "line",
          lineStyle: { color: c.borderStrong, width: 1, type: "dashed" },
        },
        backgroundColor: c.bgSurface,
        borderColor: c.borderStrong,
        borderWidth: 1,
        padding: [10, 14],
        extraCssText: "border-radius: 10px; box-shadow: 0 12px 32px rgba(0,0,0,0.28);",
        textStyle: {
          color: c.textPrimary,
          fontSize: 12,
          fontFamily: CHART_FONT,
        },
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
          return `<div style="min-width:220px;font-variant-numeric:tabular-nums;">
            <div style="font-weight:600;font-size:12.5px;margin-bottom:${sysStr ? "2px" : "6px"};color:${c.textPrimary};">${escapeHtml(r.run_id)}</div>
            ${sysStr ? `<div style="font-size:11px;color:${c.textSecondary};margin-bottom:6px;">${escapeHtml(sysStr)}</div>` : ""}
            <div style="display:flex;justify-content:space-between;gap:14px;margin-bottom:3px;font-size:11.5px;">
              <span style="color:${c.textMuted};">Date · Origine</span>
              <span>${escapeHtml(dt)} · ${escapeHtml(r.origin)}</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:14px;margin-bottom:3px;font-size:11.5px;">
              <span style="color:${c.textMuted};">Meilleur Score</span>
              <span style="font-weight:600;color:${c.accent};">${(r.best_score || 0).toFixed(1)}</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:14px;margin-bottom:3px;font-size:11.5px;">
              <span style="color:${c.textMuted};">Meilleur pLDDT</span>
              <span style="font-weight:600;">${(r.best_plddt || 0).toFixed(1)}</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:14px;font-size:11.5px;">
              <span style="color:${c.textMuted};">PASS / Validés / Total</span>
              <span>${r.n_passed} / ${r.n_validated} / ${r.n_total}</span>
            </div>
            <div style="margin-top:7px;padding-top:6px;border-top:1px solid ${c.border};color:${c.textMuted};font-size:11px;">
              Cliquer pour ouvrir dans l’Explorateur
            </div>
          </div>`;
        },
      },
      xAxis: {
        type: "category",
        data: labels,
        axisLine: { lineStyle: { color: c.border, width: 1 } },
        axisTick: { show: false },
        axisLabel: {
          color: c.textMuted,
          fontSize: 11,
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
          name: metricLabel,
          nameGap: 10,
          nameTextStyle: {
            color: c.textMuted,
            fontSize: 11,
            fontWeight: 500,
            align: "left",
            padding: [0, 0, 0, -26],
            fontFamily: CHART_FONT,
          },
          min: yMin,
          max: yMax,
          interval: yInterval,
          splitNumber: 4,
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { lineStyle: { color: c.border, type: "dashed", opacity: 0.55 } },
          axisLabel: {
            color: c.textMuted,
            fontSize: 11,
            margin: 8,
            fontFamily: CHART_FONT,
          },
        },
        {
          type: "value",
          name: "Validés",
          nameGap: 10,
          nameTextStyle: {
            color: c.textMuted,
            fontSize: 11,
            fontWeight: 500,
            align: "right",
            padding: [0, -22, 0, 0],
            fontFamily: CHART_FONT,
          },
          min: 0,
          max: rightMax,
          splitNumber: 4,
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { show: false },
          axisLabel: {
            color: c.textMuted,
            fontSize: 11,
            margin: 8,
            opacity: 0.85,
            fontFamily: CHART_FONT,
          },
        },
      ],
      series: [
        {
          name: "Validés 3D",
          type: "bar",
          yAxisIndex: 1,
          barMaxWidth: 16,
          data: validatedCounts,
          itemStyle: { color: barColor, borderRadius: [4, 4, 0, 0] },
          emphasis: {
            itemStyle: { color: c.accent, opacity: 0.42 },
          },
          z: 1,
        },
        {
          name: metricLabel,
          type: "line",
          yAxisIndex: 0,
          smooth: 0.32,
          showSymbol: true,
          symbol: "circle",
          symbolSize: 5,
          data: values,
          lineStyle: { color: lineColor, width: 2.25, cap: "round" },
          itemStyle: {
            color: c.bgSurface,
            borderColor: lineColor,
            borderWidth: 2,
          },
          emphasis: {
            scale: true,
            itemStyle: {
              color: lineColor,
              borderColor: c.bgSurface,
              borderWidth: 2,
            },
          },
          areaStyle: {
            color: areaGradient,
          },
          markLine:
            threshold !== null
              ? {
                  symbol: ["none", "none"],
                  silent: true,
                  lineStyle: { color: c.warn, type: "dashed", width: 1.2, opacity: 0.6 },
                  label: {
                    formatter: `Seuil ${threshold}`,
                    color: c.warn,
                    fontSize: 10.5,
                    fontWeight: 600,
                    position: "insideStartTop",
                    distance: 4,
                    fontFamily: CHART_FONT,
                  },
                  data: [{ yAxis: threshold }],
                }
              : undefined,
          z: 3,
        },
      ],
    };

    chart.setOption(option, { notMerge: true });
  }, [ordered, metric, theme, chartInstanceKey]);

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
        <div className="flex items-center gap-2">
          <TrendingUp className="h-4 w-4 text-[var(--accent)]" />
          <h2 className="font-[var(--font-display)] text-[14px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
            Progression inter-campagnes
          </h2>
          <span className="font-mono-num text-[11.5px] text-[var(--text-muted)]">
            · {ordered.length} derniers runs
          </span>
        </div>

        <div className="flex items-center gap-2">
          {isZoomed && (
            <button
              type="button"
              onClick={handleResetZoom}
              title="Réinitialiser le zoom"
              className="pill-toggle h-7 px-2.5 text-[11.5px]"
            >
              <RotateCcw className="h-3 w-3" />
              Reset
            </button>
          )}
          <div className="seg-track">
            {(
              [
                ["best_score", "Score"],
                ["best_plddt", "pLDDT"],
                ["n_passed", "PASS"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                data-active={metric === id}
                onClick={() => setMetric(id)}
                className="seg-item h-7 px-2.5 text-[12px]"
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {!hasData ? (
        <div className="flex h-[170px] items-center justify-center px-6 text-center text-[12.5px] text-[var(--text-muted)]">
          Lancez une campagne avec validation 3D pour visualiser la courbe de progression.
        </div>
      ) : (
        <div ref={elRef} className="h-[176px] w-full cursor-pointer px-2 pb-1" />
      )}
    </section>
  );
}
