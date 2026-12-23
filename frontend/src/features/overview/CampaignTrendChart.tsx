import * as React from "react";
import * as echarts from "echarts";
import { TrendingUp } from "lucide-react";
import type { RunSummary } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import { cn } from "@/ui/design-system";
import { readThemeColors } from "../analytics/metrics";

export interface CampaignTrendChartProps {
  runs: RunSummary[];
  onSelectRun: (runId: string) => void;
  className?: string;
}

type TrendMetric = "best_score" | "best_plddt" | "n_passed";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function shortRunLabel(runId: string): string {
  if (runId.length <= 14) return runId;
  return `${runId.slice(0, 5)}…${runId.slice(-7)}`;
}

export function CampaignTrendChart({ runs, onSelectRun, className }: CampaignTrendChartProps) {
  const theme = useStudioStore((s) => s.theme);
  const [metric, setMetric] = React.useState<TrendMetric>("best_score");
  const elRef = React.useRef<HTMLDivElement | null>(null);
  const chartRef = React.useRef<echarts.ECharts | null>(null);
  const orderedRef = React.useRef<RunSummary[]>([]);
  const onSelectRunRef = React.useRef(onSelectRun);

  React.useEffect(() => {
    onSelectRunRef.current = onSelectRun;
  }, [onSelectRun]);

  // Chronological (oldest -> newest) last 24 runs with validated 3D designs
  const ordered = React.useMemo(() => {
    const valid = runs.filter((r) => r.n_validated > 0 && (r.best_plddt > 0 || r.best_score > 0));
    const sorted = [...valid].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    return sorted.slice(-24);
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

    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.off("click", handleClick);
      chart.dispose();
      chartRef.current = null;
    };
  }, [hasData]);

  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const c = readThemeColors();

    const labels = ordered.map((r) => shortRunLabel(r.run_id));
    const values = ordered.map((r) =>
      metric === "best_score"
        ? Number((r.best_score || 0).toFixed(1))
        : metric === "best_plddt"
          ? Number((r.best_plddt || 0).toFixed(1))
          : r.n_passed || 0,
    );
    const validatedCounts = ordered.map((r) => r.n_validated || 0);

    const metricLabel =
      metric === "best_score"
        ? "Meilleur Score"
        : metric === "best_plddt"
          ? "Meilleur pLDDT"
          : "Candidats PASS";
    const threshold = metric === "best_plddt" ? 85 : metric === "best_score" ? 70 : null;
    const yMin = metric === "best_plddt" ? 50 : 0;
    const yMax = metric === "best_plddt" || metric === "best_score" ? 100 : undefined;
    const isPassMetric = metric === "n_passed";
    const lineColor = isPassMetric ? c.pass : c.accent;

    const areaGradient = new echarts.graphic.LinearGradient(0, 0, 0, 1, [
      {
        offset: 0,
        color: isPassMetric ? "rgba(16, 185, 129, 0.24)" : "rgba(99, 102, 241, 0.24)",
      },
      {
        offset: 1,
        color: isPassMetric ? "rgba(16, 185, 129, 0.01)" : "rgba(99, 102, 241, 0.01)",
      },
    ]);

    const option: echarts.EChartsOption = {
      animation: true,
      animationDuration: 260,
      backgroundColor: "transparent",
      grid: { top: 20, right: 44, bottom: 54, left: 66 },
      tooltip: {
        trigger: "axis",
        confine: true,
        backgroundColor: c.bgSurface,
        borderColor: c.borderStrong,
        borderWidth: 1,
        padding: [10, 12],
        extraCssText: "border-radius: 12px; box-shadow: 0 12px 32px rgba(15,23,42,0.18);",
        textStyle: {
          color: c.textPrimary,
          fontSize: 11.5,
          fontFamily: '"Geist Variable", "Geist", system-ui, sans-serif',
        },
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [params];
          const first = arr[0] as { dataIndex?: number } | undefined;
          const r = typeof first?.dataIndex === "number" ? orderedRef.current[first.dataIndex] : null;
          if (!r) return "";
          const dt = r.timestamp ? new Date(r.timestamp * 1000).toLocaleDateString("fr-FR") : "—";
          return `<div style="min-width:205px;">
            <div style="font-weight:600;font-family:var(--font-mono);font-size:11.5px;margin-bottom:6px;">${escapeHtml(r.run_id)}</div>
            <div style="display:flex;justify-content:space-between;gap:14px;margin-bottom:2px;">
              <span style="color:${c.textMuted};">Date · Origine</span>
              <span style="font-family:var(--font-mono);">${escapeHtml(dt)} · ${escapeHtml(r.origin)}</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:14px;margin-bottom:2px;">
              <span style="color:${c.textMuted};">Meilleur Score</span>
              <span style="font-family:var(--font-mono);font-weight:600;color:${c.accent};">${(r.best_score || 0).toFixed(1)}</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:14px;margin-bottom:2px;">
              <span style="color:${c.textMuted};">Meilleur pLDDT</span>
              <span style="font-family:var(--font-mono);font-weight:600;">${(r.best_plddt || 0).toFixed(1)}</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:14px;">
              <span style="color:${c.textMuted};">PASS / Validés / Total</span>
              <span style="font-family:var(--font-mono);">${r.n_passed} / ${r.n_validated} / ${r.n_total}</span>
            </div>
            <div style="margin-top:6px;padding-top:5px;border-top:1px solid ${c.border};color:${c.textMuted};font-size:10.5px;">
              Cliquer pour explorer cette campagne
            </div>
          </div>`;
        },
      },
      xAxis: {
        type: "category",
        data: labels,
        axisLine: { lineStyle: { color: c.border } },
        axisTick: { show: false },
        axisLabel: {
          color: c.textMuted,
          fontSize: 10,
          rotate: labels.length > 10 ? 22 : 0,
          margin: 10,
          fontFamily: '"Geist Mono Variable", "Geist Mono", ui-monospace, monospace',
        },
      },
      yAxis: [
        {
          type: "value",
          min: yMin,
          max: yMax,
          splitNumber: 4,
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { lineStyle: { color: c.border, type: "dashed", opacity: 0.7 } },
          axisLabel: {
            color: c.textMuted,
            fontSize: 10.5,
            fontFamily: '"Geist Mono Variable", "Geist Mono", ui-monospace, monospace',
          },
        },
        {
          type: "value",
          splitNumber: 3,
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { show: false },
          axisLabel: {
            color: c.textMuted,
            fontSize: 10,
            fontFamily: '"Geist Mono Variable", "Geist Mono", ui-monospace, monospace',
          },
        },
      ],
      series: [
        {
          name: "Validés 3D",
          type: "bar",
          yAxisIndex: 1,
          barMaxWidth: 14,
          data: validatedCounts,
          itemStyle: { color: c.borderStrong, opacity: 0.35, borderRadius: [4, 4, 0, 0] },
          z: 1,
        },
        {
          name: metricLabel,
          type: "line",
          yAxisIndex: 0,
          smooth: 0.32,
          symbol: "circle",
          symbolSize: 7,
          data: values,
          lineStyle: { color: lineColor, width: 2.5 },
          itemStyle: {
            color: c.bgSurface,
            borderColor: lineColor,
            borderWidth: 2.5,
          },
          areaStyle: {
            color: areaGradient,
          },
          markLine:
            threshold !== null
              ? {
                  symbol: ["none", "none"],
                  silent: true,
                  lineStyle: { color: c.warn, type: "dashed", width: 1.2, opacity: 0.75 },
                  label: {
                    formatter: `Cible ${threshold}`,
                    color: c.warn,
                    fontSize: 10,
                    fontWeight: 600,
                    position: "insideEndTop",
                    fontFamily: "var(--font-mono)",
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

  return (
    <section className={cn("bento-card flex flex-col overflow-hidden", className)}>
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4 pb-2">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-[var(--accent-soft)] text-[var(--accent)]">
            <TrendingUp className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-[14.5px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
              Progression inter-campagnes
            </h2>
            <p className="text-[11.5px] text-[var(--text-muted)]">
              {ordered.length} derniers runs validés 3D · barres = volume évalué
            </p>
          </div>
        </div>

        <div className="flex items-center gap-0.5 rounded-[10px] bg-[var(--bg-subtle)] p-1">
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
              onClick={() => setMetric(id)}
              className={cn(
                "h-7 cursor-pointer rounded-[7px] px-3 text-[12px] font-medium transition-all",
                metric === id
                  ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {ordered.length === 0 ? (
        <div className="flex flex-1 min-h-[240px] items-center justify-center text-[13px] text-[var(--text-muted)]">
          Aucune campagne avec designs validés 3D dans le filtre courant.
        </div>
      ) : (
        <div ref={elRef} className="min-h-[250px] flex-1 w-full px-3 pb-2" />
      )}
    </section>
  );
}
