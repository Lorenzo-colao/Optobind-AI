import * as React from "react";
import * as echarts from "echarts";
import { RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { useStudioStore } from "@/store/useStudioStore";
import { attachCtrlWheelZoom, isRangeZoomed, stepChartZoom } from "@/ui/charts/ctrlWheelZoom";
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
    const chartFont = '"Inter Variable", "Inter", system-ui, -apple-system, sans-serif';
    const textPrimary = isDark ? "#f1f5ff" : "#0f172a";
    const textMuted = isDark ? "#8292b0" : "#64748b";
    const borderCol = isDark ? "rgba(125,155,210,0.16)" : "#e5e9f2";
    const surfaceBg = isDark ? "#111520" : "#ffffff";
    const accent = isDark ? "#68a0ff" : "#3b6ef5";

    const xLabels = values.map((_, i) => String(i + 1));

    const markLineData: Array<Record<string, unknown>> = [
      {
        yAxis: 90,
        lineStyle: { color: "#2563eb", type: "dashed", width: 1, opacity: 0.65 },
        label: { formatter: "90", color: isDark ? "#60a5fa" : "#2563eb", backgroundColor: surfaceBg, padding: [1, 4], borderRadius: 3, fontSize: 10, fontFamily: chartFont, position: "insideEndTop" },
      },
      {
        yAxis: 70,
        lineStyle: { color: "#38bdf8", type: "dashed", width: 1, opacity: 0.7 },
        label: { formatter: "70", color: isDark ? "#38bdf8" : "#0284c7", backgroundColor: surfaceBg, padding: [1, 4], borderRadius: 3, fontSize: 10, fontFamily: chartFont, position: "insideEndTop" },
      },
      {
        yAxis: 50,
        lineStyle: { color: "#facc15", type: "dashed", width: 1, opacity: 0.6 },
        label: { formatter: "50", color: isDark ? "#facc15" : "#a16207", backgroundColor: surfaceBg, padding: [1, 4], borderRadius: 3, fontSize: 10, fontFamily: chartFont, position: "insideEndTop" },
      },
    ];

    if (
      highlightedResidue !== null &&
      highlightedResidue >= 1 &&
      highlightedResidue <= values.length
    ) {
      markLineData.push({
        xAxis: highlightedResidue - 1,
        lineStyle: { color: accent, type: "solid", width: 1.5, opacity: 0.9 },
        label: {
          formatter: `R${highlightedResidue}`,
          color: accent,
          fontSize: 10.5,
          fontWeight: 600,
          fontFamily: chartFont,
          position: "insideEndTop",
        },
      });
    }

    const option: echarts.EChartsOption = {
      animationDuration: 180,
      backgroundColor: "transparent",
      grid: { left: 44, right: 16, top: 20, bottom: 32 },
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
        backgroundColor: surfaceBg,
        borderColor: borderCol,
        borderWidth: 1,
        padding: [8, 12],
        extraCssText: "border-radius: 10px; box-shadow: 0 10px 28px rgba(15,23,42,0.16);",
        textStyle: { color: textPrimary, fontSize: 12, fontFamily: chartFont },
        axisPointer: {
          type: "line",
          lineStyle: { color: accent, width: 1, type: "dashed" },
        },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params];
          const item = list[0] as { dataIndex?: number; value?: number } | undefined;
          if (!item || typeof item.value !== "number" || typeof item.dataIndex !== "number") return "";
          const resNum = item.dataIndex + 1;
          const v = item.value;
          const col = plddtColor(v);
          return [
            `<div style="font-variant-numeric:tabular-nums">`,
            `<div style="color:${textMuted};font-size:11px;margin-bottom:2px">Résidu ${resNum}</div>`,
            `<div><span style="display:inline-block;width:8px;height:8px;border-radius:99px;background:${col};margin-right:6px"></span>`,
            `<strong>${v.toFixed(1)}</strong> · ${plddtTierLabel(v)}</div>`,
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
          fontSize: 10.5,
          fontWeight: 500,
          margin: 10,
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
        splitLine: { lineStyle: { color: borderCol, type: "dashed", opacity: 0.6 } },
        axisLabel: {
          color: textMuted,
          fontSize: 10.5,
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
          { gte: 50, lt: 70, color: "#ffdb13" },
          { gte: 70, lt: 90, color: "#65cbf3" },
          { gte: 90, color: "#0053d6" },
        ],
      },
      series: [
        {
          name: "pLDDT",
          type: "line",
          showSymbol: false,
          symbolSize: 6,
          smooth: 0.12,
          data: values,
          lineStyle: { width: 1.75 },
          areaStyle: { opacity: isDark ? 0.14 : 0.11 },
          markArea: {
            silent: true,
            itemStyle: { opacity: isDark ? 0.045 : 0.05 },
            data: [
              [{ yAxis: 90, itemStyle: { color: "#0053d6" } }, { yAxis: 100 }],
              [{ yAxis: 70, itemStyle: { color: "#65cbf3" } }, { yAxis: 90 }],
              [{ yAxis: 50, itemStyle: { color: "#ffdb13" } }, { yAxis: 70 }],
              [{ yAxis: 0, itemStyle: { color: "#ff7d45" } }, { yAxis: 50 }],
            ],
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
