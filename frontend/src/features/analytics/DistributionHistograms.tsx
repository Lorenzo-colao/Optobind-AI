import * as React from "react";
import * as echarts from "echarts";
import type { VariantRow } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import { cn } from "@/ui/design-system";
import { parseNum, readThemeColors } from "./metrics";

export interface DistributionHistogramsProps {
  allRows: VariantRow[];
  filteredRows: VariantRow[];
  className?: string;
}

interface HistogramConfig {
  key: string;
  title: string;
  unit?: string;
  threshold: number;
  direction: "gte" | "lte";
  min?: number;
  max?: number;
  bins: number;
  decimals: number;
}

function buildHistogramBins(
  allVals: number[],
  filteredVals: number[],
  cfg: HistogramConfig,
): {
  labels: string[];
  allCounts: number[];
  filteredCounts: number[];
  thresholdIndex: number;
  passPct: number;
  median: number | null;
} {
  if (allVals.length === 0) {
    return { labels: [], allCounts: [], filteredCounts: [], thresholdIndex: -1, passPct: 0, median: null };
  }

  let lo = cfg.min ?? Math.min(...allVals);
  let hi = cfg.max ?? Math.max(...allVals);
  if (lo === hi) {
    lo -= 1;
    hi += 1;
  }
  const width = (hi - lo) / cfg.bins;
  const allCounts = new Array<number>(cfg.bins).fill(0);
  const filteredCounts = new Array<number>(cfg.bins).fill(0);

  const toIdx = (v: number) => Math.max(0, Math.min(cfg.bins - 1, Math.floor((v - lo) / width)));
  for (const v of allVals) allCounts[toIdx(v)]++;
  for (const v of filteredVals) filteredCounts[toIdx(v)]++;

  const labels = Array.from({ length: cfg.bins }, (_, i) => {
    const start = lo + i * width;
    return cfg.decimals === 0 ? String(Math.round(start)) : start.toFixed(cfg.decimals);
  });

  const thresholdIndex =
    cfg.threshold >= lo && cfg.threshold <= hi
      ? Math.max(0, Math.min(cfg.bins - 1, Math.round((cfg.threshold - lo) / width)))
      : -1;

  const refVals = filteredVals.length > 0 ? filteredVals : allVals;
  const passCount = refVals.filter((v) =>
    cfg.direction === "gte" ? v >= cfg.threshold : v <= cfg.threshold,
  ).length;
  const sorted = [...refVals].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];

  return {
    labels,
    allCounts,
    filteredCounts,
    thresholdIndex,
    passPct: (passCount / refVals.length) * 100,
    median,
  };
}

function extractValues(rows: VariantRow[], key: string): number[] {
  const out: number[] = [];
  for (const r of rows) {
    const v = parseNum(r[key]);
    if (v === null) continue;
    if (key === "plddt_mean" && v <= 0) continue;
    if (key.includes("rmsd") && v >= 90) continue;
    out.push(v);
  }
  return out;
}

function MiniHistogram({
  config,
  allRows,
  filteredRows,
  headerExtra,
}: {
  config: HistogramConfig;
  allRows: VariantRow[];
  filteredRows: VariantRow[];
  headerExtra?: React.ReactNode;
}) {
  const theme = useStudioStore((s) => s.theme);
  const elRef = React.useRef<HTMLDivElement | null>(null);
  const chartRef = React.useRef<echarts.ECharts | null>(null);

  const hist = React.useMemo(() => {
    const allVals = extractValues(allRows, config.key);
    const filteredVals = extractValues(filteredRows, config.key);
    return buildHistogramBins(allVals, filteredVals, config);
  }, [allRows, filteredRows, config]);

  React.useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    chartRef.current = chart;
    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const c = readThemeColors();

    const chartFont = '"Inter Variable", "Inter", system-ui, -apple-system, sans-serif';
    const option: echarts.EChartsOption = {
      animation: false,
      backgroundColor: "transparent",
      grid: { top: 10, right: 10, bottom: 22, left: 30 },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        confine: true,
        backgroundColor: c.bgSurface,
        borderColor: c.border,
        borderWidth: 1,
        padding: [6, 10],
        extraCssText: "border-radius: 10px; box-shadow: 0 8px 24px rgba(15,23,42,0.14);",
        textStyle: { color: c.textPrimary, fontSize: 11, fontFamily: chartFont },
      },
      xAxis: {
        type: "category",
        data: hist.labels,
        axisLine: { lineStyle: { color: c.border } },
        axisTick: { show: false },
        axisLabel: {
          color: c.textMuted,
          fontSize: 10,
          fontWeight: 500,
          hideOverlap: true,
          interval: Math.max(0, Math.floor(hist.labels.length / 4) - 1),
          fontFamily: chartFont,
        },
      },
      yAxis: {
        type: "value",
        splitNumber: 2,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: c.border, opacity: 0.55, type: "dashed" } },
        axisLabel: {
          color: c.textMuted,
          fontSize: 10,
          fontWeight: 500,
          fontFamily: chartFont,
        },
      },
      series: [
        {
          name: "Total",
          type: "bar",
          barGap: "-100%",
          barCategoryGap: "16%",
          data: hist.allCounts,
          itemStyle: { color: c.borderStrong, opacity: 0.35, borderRadius: [3, 3, 0, 0] },
          z: 1,
        },
        {
          name: "Filtrés",
          type: "bar",
          barCategoryGap: "16%",
          data: hist.filteredCounts,
          itemStyle: { color: c.accent, opacity: 0.9, borderRadius: [3, 3, 0, 0] },
          z: 2,
          markLine:
            hist.thresholdIndex >= 0
              ? {
                  symbol: ["none", "none"],
                  silent: true,
                  lineStyle: { color: c.warn, type: "dashed", width: 1.5 },
                  label: {
                    show: true,
                    position: "insideEndTop",
                    formatter: `${config.threshold}`,
                    color: c.warn,
                    fontSize: 10,
                    fontWeight: 600,
                    fontFamily: chartFont,
                  },
                  data: [{ xAxis: hist.thresholdIndex }],
                }
              : undefined,
        },
      ],
    };

    chart.setOption(option, { notMerge: true });
  }, [hist, config.threshold, theme]);

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-[var(--bg-surface)] px-2.5 py-1.5">
      <div className="mb-0.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 truncate">
          <span className="truncate text-[11px] font-medium text-[var(--text-primary)]">
            {config.title}
          </span>
          {headerExtra}
        </div>
        <div className="font-mono-num flex shrink-0 items-center gap-2 text-[10px] text-[var(--text-muted)]">
          {hist.median !== null && (
            <span>
              méd. {hist.median.toFixed(config.decimals)}
              {config.unit ?? ""}
            </span>
          )}
          <span className="text-[var(--status-pass)]">{hist.passPct.toFixed(0)}%</span>
        </div>
      </div>
      <div ref={elRef} className="h-[88px] w-full" />
    </div>
  );
}

export function DistributionHistograms({
  allRows,
  filteredRows,
  className,
}: DistributionHistogramsProps) {
  const activeFilters = useStudioStore((s) => s.activeFilters);
  const [thirdMode, setThirdMode] = React.useState<"composite_score" | "allosteric_switch_score">(
    "composite_score",
  );

  const thirdConfig: HistogramConfig =
    thirdMode === "composite_score"
      ? {
          key: "composite_score",
          title: "Score composite",
          threshold: 65,
          direction: "gte",
          min: 0,
          max: 100,
          bins: 16,
          decimals: 0,
        }
      : {
          key: "allosteric_switch_score",
          title: "Switch ON/OFF",
          threshold: activeFilters.minSwitch ?? 20,
          direction: "gte",
          min: 0,
          max: 70,
          bins: 14,
          decimals: 0,
        };

  return (
    <div
      className={cn(
        "grid grid-cols-1 divide-y divide-[var(--border)] border-t border-[var(--border)] bg-[var(--bg-surface)] md:grid-cols-3 md:divide-x md:divide-y-0",
        className,
      )}
    >
      <MiniHistogram
        config={{
          key: "plddt_mean",
          title: "pLDDT moyen",
          threshold: activeFilters.minPlddt ?? 85,
          direction: "gte",
          min: 50,
          max: 100,
          bins: 16,
          decimals: 0,
        }}
        allRows={allRows}
        filteredRows={filteredRows}
      />
      <MiniHistogram
        config={{
          key: "motif_rmsd_angstrom",
          title: "mRMSD",
          unit: "Å",
          threshold: activeFilters.maxMrmsd ?? 1.5,
          direction: "lte",
          min: 0,
          max: 4,
          bins: 16,
          decimals: 1,
        }}
        allRows={allRows}
        filteredRows={filteredRows}
      />
      <MiniHistogram
        config={thirdConfig}
        allRows={allRows}
        filteredRows={filteredRows}
        headerExtra={
          <button
            type="button"
            onClick={() =>
              setThirdMode((m) =>
                m === "composite_score" ? "allosteric_switch_score" : "composite_score",
              )
            }
            className="rounded border border-[var(--border)] bg-[var(--bg-subtle)] px-1 py-0 text-[10px] text-[var(--text-muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text-primary)] cursor-pointer"
            title="Basculer entre Score composite et Switch allostérique"
          >
            {thirdMode === "composite_score" ? "Switch" : "Score"}
          </button>
        }
      />
    </div>
  );
}
