import * as React from "react";
import * as echarts from "echarts";
import { RotateCcw } from "lucide-react";
import type { VariantRow } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import { attachCtrlWheelZoom, isRangeZoomed } from "@/ui/charts/ctrlWheelZoom";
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
  const [isZoomed, setIsZoomed] = React.useState(false);
  const elRef = React.useRef<HTMLDivElement | null>(null);
  const chartRef = React.useRef<echarts.ECharts | null>(null);
  const zoomRangeRef = React.useRef<[number, number]>([0, 100]);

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

    let rafId = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        chartRef.current?.resize();
      });
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      detachWheelZoom();
      chart.off("datazoom", handleDataZoom);
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  React.useEffect(() => {
    zoomRangeRef.current = [0, 100];
    setIsZoomed(false);
  }, [config.key]);

  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const c = readThemeColors();

    const chartFont = '"Inter Variable", "Inter", system-ui, -apple-system, sans-serif';
    const option: echarts.EChartsOption = {
      animation: false,
      backgroundColor: "transparent",
      grid: { top: 18, right: 12, bottom: 24, left: 36 },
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
          fontSize: 10.5,
          fontWeight: 500,
          hideOverlap: true,
          interval: Math.max(0, Math.floor(hist.labels.length / 4) - 1),
          fontFamily: chartFont,
        },
      },
      yAxis: {
        type: "value",
        splitNumber: 3,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: c.border, opacity: 0.55, type: "dashed" } },
        axisLabel: {
          color: c.textMuted,
          fontSize: 10.5,
          fontWeight: 500,
          fontFamily: chartFont,
        },
      },
      series: [
        {
          name: "Total",
          type: "bar",
          barGap: "-100%",
          barCategoryGap: "18%",
          data: hist.allCounts,
          itemStyle: { color: c.borderStrong, opacity: 0.35, borderRadius: [3, 3, 0, 0] },
          z: 1,
        },
        {
          name: "Filtrés",
          type: "bar",
          barCategoryGap: "18%",
          data: hist.filteredCounts,
          itemStyle: { color: c.accent, opacity: 0.92, borderRadius: [3, 3, 0, 0] },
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
    <div className="flex min-h-[140px] min-w-0 flex-1 flex-col rounded-[10px] border border-[var(--border)]/70 bg-[var(--bg-subtle)]/35 p-2.5">
      <div className="mb-1 flex items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
            {config.title}
          </span>
          {isZoomed && (
            <button
              type="button"
              onClick={handleResetZoom}
              title="Réinitialiser le zoom (Ctrl + molette)"
              aria-label="Réinitialiser le zoom"
              className="inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-85"
            >
              <RotateCcw className="h-2.5 w-2.5" />
            </button>
          )}
        </div>
        <div className="font-mono-num flex shrink-0 items-center gap-1.5">
          {hist.median !== null && (
            <span className="text-[10.5px] text-[var(--text-muted)]" title="Médiane">
              {hist.median.toFixed(config.decimals)}
              {config.unit ?? ""}
            </span>
          )}
          <span className="rounded bg-[var(--status-pass-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--status-pass)]">
            {hist.passPct.toFixed(0)}%
          </span>
        </div>
      </div>
      <div className="mb-1 flex h-5 items-center justify-between gap-1">
        {headerExtra ? (
          headerExtra
        ) : (
          <span className="font-mono-num text-[10px] text-[var(--text-muted)]">
            Seuil {config.direction === "gte" ? "≥" : "≤"} {config.threshold}
            {config.unit ?? ""}
          </span>
        )}
      </div>
      <div ref={elRef} className="min-h-[96px] w-full flex-1" />
    </div>
  );
}

type ThirdMetricMode = "composite_score" | "allosteric_switch_score" | "boltz2_bind_prob" | "md_stability_score";

export function DistributionHistograms({
  allRows,
  filteredRows,
  className,
}: DistributionHistogramsProps) {
  const activeFilters = useStudioStore((s) => s.activeFilters);
  const [thirdMode, setThirdMode] = React.useState<ThirdMetricMode>("composite_score");

  const hasBoltz2 = React.useMemo(
    () => extractValues(allRows, "boltz2_bind_prob").length > 0,
    [allRows],
  );
  const hasSwitch = React.useMemo(
    () => extractValues(allRows, "allosteric_switch_score").length > 0,
    [allRows],
  );
  const hasMd = React.useMemo(
    () => extractValues(allRows, "md_stability_score").length > 0,
    [allRows],
  );

  const thirdConfig: HistogramConfig = React.useMemo(() => {
    if (thirdMode === "allosteric_switch_score") {
      return {
        key: "allosteric_switch_score",
        title: "Switch ON/OFF",
        threshold: activeFilters.minSwitch ?? 20,
        direction: "gte",
        min: 0,
        max: 70,
        bins: 14,
        decimals: 0,
      };
    }
    if (thirdMode === "boltz2_bind_prob") {
      return {
        key: "boltz2_bind_prob",
        title: "Boltz-2 P(bind)",
        threshold: activeFilters.minBindProb ?? 0.45,
        direction: "gte",
        min: 0,
        max: 1,
        bins: 12,
        decimals: 2,
      };
    }
    if (thirdMode === "md_stability_score") {
      return {
        key: "md_stability_score",
        title: "Score MD 310 K",
        threshold: 55,
        direction: "gte",
        min: 0,
        max: 100,
        bins: 12,
        decimals: 0,
      };
    }
    return {
      key: "composite_score",
      title: "Score composite",
      threshold: 65,
      direction: "gte",
      min: 0,
      max: 100,
      bins: 16,
      decimals: 0,
    };
  }, [thirdMode, activeFilters.minSwitch, activeFilters.minBindProb]);

  const thirdModes: Array<{ id: ThirdMetricMode; label: string; show: boolean }> = [
    { id: "composite_score", label: "Score", show: true },
    { id: "allosteric_switch_score", label: "Switch", show: hasSwitch },
    { id: "boltz2_bind_prob", label: "B2", show: hasBoltz2 },
    { id: "md_stability_score", label: "MD", show: hasMd },
  ];

  return (
    <div
      className={cn(
        "grid h-full min-h-0 gap-2.5 overflow-y-auto bg-[var(--bg-surface)] p-2.5",
        className,
      )}
      style={{ gridTemplateColumns: "repeat(auto-fit, minmax(155px, 1fr))" }}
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
          title: "mRMSD motif",
          unit: " Å",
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
          <div className="inline-flex shrink-0 items-center rounded-[6px] bg-[var(--bg-surface)] p-0.5 border border-[var(--border)]/70">
            {thirdModes
              .filter((m) => m.show)
              .map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setThirdMode(m.id)}
                  className={cn(
                    "cursor-pointer rounded-[4px] px-1.5 py-0.5 text-[10px] font-medium leading-none transition-colors",
                    thirdMode === m.id
                      ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                  )}
                >
                  {m.label}
                </button>
              ))}
          </div>
        }
      />
    </div>
  );
}
