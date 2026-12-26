import * as React from "react";
import * as echarts from "echarts";
import { RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { useStudioStore } from "@/store/useStudioStore";
import { attachCtrlWheelZoom, isRangeZoomed, stepChartZoom } from "@/ui/charts/ctrlWheelZoom";
import {
  editorialAxisPointer,
  editorialIdealZoneColor,
  editorialSplitLine,
  editorialThresholdLabel,
  editorialThresholdLine,
  editorialTooltipBase,
  EDITORIAL_CHART_FONT,
} from "@/ui/charts/chartTheme";
import { cn } from "@/ui/design-system";
import { plddtColor, plddtTierLabel } from "./molstarLoader";

export interface PlddtChartProps {
  values: number[];
  highlightedResidue?: number | null;
  onSelectResidue?: (residueNum: number) => void;
  className?: string;
  height?: number;
}

export function PlddtChart({
  values,
  highlightedResidue = null,
  onSelectResidue,
  className,
  height = 210,
}: PlddtChartProps) {
  const theme = useStudioStore((s) => s.theme);
  const [isZoomed, setIsZoomed] = React.useState(false);
  const chartDivRef = React.useRef<HTMLDivElement | null>(null);
  const chartRef = React.useRef<echarts.ECharts | null>(null);
  const zoomRangeRef = React.useRef<[number, number]>([0, 100]);
  const onSelectRef = React.useRef(onSelectResidue);
  onSelectRef.current = onSelectResidue;

  const stats = React.useMemo(() => {
    if (!values.length) return null;
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;
    let above90 = 0;
    for (const v of values) {
      sum += v;
      if (v < min) min = v;
      if (v > max) max = v;
      if (v >= 90) above90 += 1;
    }
    return {
      mean: sum / values.length,
      min,
      max,
      pct90: (above90 / values.length) * 100,
    };
  }, [values]);

  // Initialize ECharts instance using Canvas 2D renderer (never WebGL)
  React.useEffect(() => {
    const el = chartDivRef.current;
    if (!el) return;

    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    chartRef.current = chart;

    chart.on("click", (params: echarts.ECElementEvent) => {
      if (typeof params.dataIndex === "number") {
        onSelectRef.current?.(params.dataIndex + 1);
      }
    });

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

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            chart.resize();
          })
        : null;
    ro?.observe(el);

    return () => {
      ro?.disconnect();
      detachWheelZoom();
      chart.off("datazoom", handleDataZoom);
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  React.useEffect(() => {
    zoomRangeRef.current = [0, 100];
    setIsZoomed(false);
  }, [values]);

  // Update chart option when data, theme, or highlightedResidue changes
  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    if (!values.length) {
      chart.clear();
      return;
    }

    const isDark = theme === "dark";
    const chartFont = EDITORIAL_CHART_FONT;
    const textPrimary = isDark ? "#f4f4f7" : "#09090b";
    const textMuted = isDark ? "#767d8d" : "#687082";
    const borderCol = isDark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.09)";
    const surfaceBg = isDark ? "#111216" : "#ffffff";
    const accent = isDark ? "#60a5fa" : "#2563eb";

    const xLabels = values.map((_, i) => String(i + 1));

    const markLineData: Array<Record<string, unknown>> = [
      {
        yAxis: 90,
        lineStyle: editorialThresholdLine(isDark ? "#60a5fa" : "#2563eb", 0.55),
        label: editorialThresholdLabel(theme, isDark ? "#60a5fa" : "#2563eb", {
          formatter: "90",
          position: "insideEndTop",
          distance: [4, 3],
          borderColor: isDark ? "rgba(96, 165, 250, 0.35)" : "rgba(37, 99, 235, 0.3)",
        }),
      },
      {
        yAxis: 70,
        lineStyle: editorialThresholdLine(isDark ? "#38bdf8" : "#0284c7", 0.5),
        label: editorialThresholdLabel(theme, isDark ? "#38bdf8" : "#0284c7", {
          formatter: "70",
          position: "insideEndTop",
          distance: [4, 3],
          borderColor: isDark ? "rgba(56, 189, 248, 0.3)" : "rgba(2, 132, 199, 0.28)",
        }),
      },
      {
        yAxis: 50,
        lineStyle: editorialThresholdLine(isDark ? "#fbbf24" : "#ca8a04", 0.42),
        label: editorialThresholdLabel(theme, isDark ? "#fbbf24" : "#a16207", {
          formatter: "50",
          position: "insideEndTop",
          distance: [4, 3],
          borderColor: isDark ? "rgba(251, 191, 36, 0.3)" : "rgba(202, 138, 4, 0.28)",
        }),
      },
    ];

    if (
      highlightedResidue !== null &&
      highlightedResidue >= 1 &&
      highlightedResidue <= values.length
    ) {
      markLineData.push({
        xAxis: highlightedResidue - 1,
        lineStyle: { color: accent, type: "solid", width: 1.4, opacity: 0.85 },
        label: editorialThresholdLabel(theme, accent, {
          formatter: `R${highlightedResidue}`,
          position: "end",
          distance: 4,
          borderColor: isDark ? "rgba(96, 165, 250, 0.45)" : "rgba(37, 99, 235, 0.35)",
        }),
      });
    }

    const option: echarts.EChartsOption = {
      animationDuration: 220,
      backgroundColor: "transparent",
      grid: { left: 40, right: 16, top: 24, bottom: 28 },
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
        ...editorialTooltipBase(theme, textPrimary),
        trigger: "axis",
        axisPointer: editorialAxisPointer(theme),
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params];
          const item = list[0] as { dataIndex?: number; value?: number } | undefined;
          if (!item || typeof item.value !== "number" || typeof item.dataIndex !== "number") return "";
          const resNum = item.dataIndex + 1;
          const v = item.value;
          const col = plddtColor(v);
          return [
            `<div style="font-variant-numeric:tabular-nums">`,
            `<div style="color:${textMuted};font-size:10.5px;margin-bottom:3px">Résidu ${resNum}</div>`,
            `<div style="display:flex;align-items:center;gap:6px"><span style="display:inline-block;width:7px;height:7px;border-radius:99px;background:${col};box-shadow:0 0 6px ${col}"></span>`,
            `<strong>${v.toFixed(1)}</strong><span style="color:${textMuted};font-size:11px">· ${plddtTierLabel(v)}</span></div>`,
            `</div>`,
          ].join("");
        },
      },
      xAxis: {
        type: "category",
        data: xLabels,
        boundaryGap: false,
        axisLine: { lineStyle: { color: borderCol } },
        axisTick: { show: false },
        axisLabel: {
          color: textMuted,
          fontSize: 10,
          fontWeight: 500,
          margin: 9,
          hideOverlap: true,
          fontFamily: chartFont,
          interval: Math.max(0, Math.floor(values.length / 7) - 1),
        },
      },
      yAxis: {
        type: "value",
        min: 0,
        max: 100,
        interval: 25,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: editorialSplitLine(theme),
        axisLabel: {
          color: textMuted,
          fontSize: 10,
          fontWeight: 500,
          margin: 10,
          fontFamily: chartFont,
        },
      },
      visualMap: {
        show: false,
        dimension: 1,
        pieces: [
          { lt: 50, color: "#ff7d45" },
          { gte: 50, lt: 70, color: "#facc15" },
          { gte: 70, lt: 90, color: "#38bdf8" },
          { gte: 90, color: isDark ? "#3b82f6" : "#1d4ed8" },
        ],
      },
      series: [
        {
          name: "pLDDT",
          type: "line",
          showSymbol: false,
          symbol: "circle",
          symbolSize: 6,
          smooth: 0.16,
          data: values,
          lineStyle: { width: 2, cap: "round" },
          areaStyle: { opacity: isDark ? 0.12 : 0.09 },
          emphasis: {
            scale: 1.2,
            itemStyle: {
              borderColor: surfaceBg,
              borderWidth: 2,
            },
          },
          markArea: {
            silent: true,
            itemStyle: { color: editorialIdealZoneColor(theme, "accent") },
            data: [[{ yAxis: 90 }, { yAxis: 100 }]],
          },
          markLine: {
            silent: true,
            symbol: "none",
            data: markLineData as never,
          },
        },
      ],
    };

    chart.setOption(option, true);
  }, [values, theme, highlightedResidue]);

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
    <div
      className={cn(
        "rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] overflow-hidden",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-1.5">
        <div className="flex items-center gap-2">
          <span className="text-[12px] font-medium text-[var(--text-primary)]">
            Profil pLDDT par résidu
          </span>
          <div
            className="inline-flex items-center rounded-[6px] bg-[var(--bg-surface)] p-0.5 border border-[var(--border)]/70"
            title="Ctrl + molette pour zoomer · Glisser pour déplacer"
          >
            <button
              type="button"
              onClick={() => handleStepZoom(0.75)}
              title="Zoomer (Ctrl + molette)"
              aria-label="Zoomer le profil pLDDT"
              className="flex h-4.5 w-4.5 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ZoomIn className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => handleStepZoom(1.333)}
              disabled={!isZoomed}
              title="Dézoomer (Ctrl + molette)"
              aria-label="Dézoomer le profil pLDDT"
              className="flex h-4.5 w-4.5 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-30"
            >
              <ZoomOut className="h-3 w-3" />
            </button>
            {isZoomed && (
              <button
                type="button"
                onClick={handleResetZoom}
                title="Réinitialiser le zoom"
                className="flex h-4.5 cursor-pointer items-center gap-0.5 rounded-[4px] bg-[var(--accent-soft)] px-1 text-[10px] font-medium text-[var(--accent)]"
              >
                <RotateCcw className="h-2.5 w-2.5" />
                Reset
              </button>
            )}
          </div>
        </div>
        {stats && (
          <div className="flex items-center gap-3 text-[11px] font-mono-num text-[var(--text-secondary)]">
            <span title="Moyenne Cα (B-factor PDB) — peut différer légèrement du pLDDT tout-atome global">
              Moy. Cα <strong className="text-[var(--text-primary)]">{stats.mean.toFixed(1)}</strong>
            </span>
            <span>
              Min <strong className="text-[var(--text-primary)]">{stats.min.toFixed(1)}</strong>
            </span>
            <span>
              &ge;90 <strong className="text-[var(--text-primary)]">{stats.pct90.toFixed(0)}%</strong>
            </span>
          </div>
        )}
      </div>

      {!values.length ? (
        <div
          style={{ height }}
          className="flex items-center justify-center px-4 text-[12px] text-[var(--text-muted)]"
        >
          Scores pLDDT par résidu indisponibles pour cette variante.
        </div>
      ) : (
        <div
          ref={chartDivRef}
          style={{ height }}
          className="w-full cursor-pointer"
          aria-label="Graphique pLDDT par résidu"
        />
      )}
    </div>
  );
}
