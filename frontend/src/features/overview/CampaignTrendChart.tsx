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
  if (runId.length <= 16) return runId;
  return `${runId.slice(0, 6)}…${runId.slice(-8)}`;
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

  // Take chronological (oldest -> newest) last 24 runs that have at least 1 validated design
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

    const option: echarts.EChartsOption = {
      animation: true,
      animationDuration: 220,
      backgroundColor: "transparent",
      grid: { top: 20, right: 44, bottom: 48, left: 52 },
      tooltip: {
        trigger: "axis",
        confine: true,
        backgroundColor: c.bgSurface,
        borderColor: c.borderStrong,
        borderWidth: 1,
        padding: [8, 10],
        textStyle: {
          color: c.textPrimary,
          fontSize: 11,
          fontFamily: '"Geist Variable", "Geist", system-ui, sans-serif',
        },
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [params];
          const first = arr[0] as { dataIndex?: number } | undefined;
          const r = typeof first?.dataIndex === "number" ? orderedRef.current[first.dataIndex] : null;
          if (!r) return "";
          const dt = r.timestamp ? new Date(r.timestamp * 1000).toLocaleDateString("fr-FR") : "—";
          return `<div style="min-width:190px;">
            <div style="font-weight:600;font-family:var(--font-mono);font-size:11px;margin-bottom:4px;">${escapeHtml(r.run_id)}</div>
            <div style="display:flex;justify-content:space-between;gap:12px;">
              <span style="color:${c.textMuted};">Date / Origine</span>
              <span style="font-family:var(--font-mono);">${escapeHtml(dt)} · ${escapeHtml(r.origin)}</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:12px;">
              <span style="color:${c.textMuted};">Meilleur Score</span>
              <span style="font-family:var(--font-mono);font-weight:600;">${(r.best_score || 0).toFixed(1)}</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:12px;">
              <span style="color:${c.textMuted};">Meilleur pLDDT</span>
              <span style="font-family:var(--font-mono);font-weight:600;">${(r.best_plddt || 0).toFixed(1)}</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:12px;">
              <span style="color:${c.textMuted};">PASS / Validés / Total</span>
              <span style="font-family:var(--font-mono);">${r.n_passed} / ${r.n_validated} / ${r.n_total}</span>
            </div>
            <div style="margin-top:4px;padding-top:3px;border-top:1px solid ${c.border};color:${c.textMuted};font-size:10px;">
              Cliquer pour ouvrir dans l’Explorateur
            </div>
          </div>`;
        },
      },
      xAxis: {
        type: "category",
        data: labels,
        axisLine: { lineStyle: { color: c.borderStrong } },
        axisTick: { show: false },
        axisLabel: {
          color: c.textMuted,
          fontSize: 9.5,
          rotate: labels.length > 10 ? 22 : 0,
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
          splitLine: { lineStyle: { color: c.border, type: "dashed", opacity: 0.55 } },
          axisLabel: {
            color: c.textMuted,
            fontSize: 10,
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
            fontSize: 9.5,
            fontFamily: '"Geist Mono Variable", "Geist Mono", ui-monospace, monospace',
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
          itemStyle: { color: c.borderStrong, opacity: 0.35, borderRadius: [2, 2, 0, 0] },
          z: 1,
        },
        {
          name: metricLabel,
          type: "line",
          yAxisIndex: 0,
          smooth: 0.25,
          symbol: "circle",
          symbolSize: 7,
          data: values,
          lineStyle: { color: metric === "n_passed" ? c.pass : c.accent, width: 2 },
          itemStyle: {
            color: c.bgSurface,
            borderColor: metric === "n_passed" ? c.pass : c.accent,
            borderWidth: 2,
          },
          areaStyle: {
            color: metric === "n_passed" ? "rgba(45,168,118,0.10)" : "rgba(47,143,157,0.10)",
          },
          markLine:
            threshold !== null
              ? {
                  symbol: ["none", "none"],
                  silent: true,
                  lineStyle: { color: c.warn, type: "dashed", width: 1, opacity: 0.7 },
                  label: {
                    formatter: `Seuil ${threshold}`,
                    color: c.warn,
                    fontSize: 9.5,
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
    <section
      className={cn(
        "rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)]",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-[var(--panel-pad)] py-2.5">
        <div className="flex items-center gap-2">
          <TrendingUp className="h-4 w-4 text-[var(--accent)]" />
          <h2 className="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
            Progression inter-campagnes
          </h2>
          <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
            ({ordered.length} derniers runs validés · barres = volume validé)
          </span>
        </div>

        <div className="flex items-center gap-0.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5">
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
                "h-6 cursor-pointer rounded-[4px] px-2.5 text-[11px] font-medium transition-colors",
                metric === id
                  ? "border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--accent)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {ordered.length === 0 ? (
        <div className="flex h-[180px] items-center justify-center text-[12px] text-[var(--text-muted)]">
          Aucune campagne avec designs validés 3D dans le filtre courant.
        </div>
      ) : (
        <div ref={elRef} className="h-[215px] w-full px-2 py-1" />
      )}
    </section>
  );
}
