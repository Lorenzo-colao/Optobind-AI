import * as React from "react";
import * as echarts from "echarts";
import { RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { useStudioStore } from "@/store/useStudioStore";
import { attachCtrlWheelZoom, isRangeZoomed, stepChartZoom } from "@/ui/charts/ctrlWheelZoom";
import { editorialTooltipBase, EDITORIAL_CHART_FONT } from "@/ui/charts/chartTheme";
import { cn } from "@/ui/design-system";

export type PaePalette = "viridis" | "cividis";

export interface PaeHeatmapProps {
  matrix: number[][] | null;
  stride?: number;
  highlightedResidue?: number | null;
  onSelectResidue?: (residueNum: number) => void;
  className?: string;
  height?: number;
}

const PALETTE_STOPS: Record<PaePalette, string[]> = {
  viridis: ["#440154", "#3b528b", "#21918c", "#5ec962", "#fde725"],
  cividis: ["#00224e", "#414d6b", "#7c7b78", "#bcac6d", "#fee838"],
};

export function PaeHeatmap({
  matrix,
  stride = 1,
  highlightedResidue = null,
  onSelectResidue,
  className,
  height = 310,
}: PaeHeatmapProps) {
  const theme = useStudioStore((s) => s.theme);
  const [palette, setPalette] = React.useState<PaePalette>("viridis");
  const [isZoomed, setIsZoomed] = React.useState(false);
  const chartDivRef = React.useRef<HTMLDivElement | null>(null);
  const chartRef = React.useRef<echarts.ECharts | null>(null);
  const zoomRangeRef = React.useRef<{ x: [number, number]; y: [number, number] }>({
    x: [0, 100],
    y: [0, 100],
  });
  const onSelectRef = React.useRef(onSelectResidue);
  onSelectRef.current = onSelectResidue;

  const safeStride = Math.max(1, Math.round(stride || 1));
  const hasMatrix = Boolean(matrix && matrix.length > 0 && matrix[0]?.length > 0);

  const flatInfo = React.useMemo(() => {
    if (!hasMatrix || !matrix) return { data: [] as Array<[number, number, number]>, labels: [] as string[], maxVal: 30, size: 0 };
    const size = matrix.length;
    const data: Array<[number, number, number]> = [];
    let maxVal = 0;
    for (let i = 0; i < size; i++) {
      const row = matrix[i];
      if (!row) continue;
      for (let j = 0; j < row.length; j++) {
        const val = Number(row[j]);
        if (Number.isFinite(val)) {
          data.push([j, i, Math.round(val * 10) / 10]);
          if (val > maxVal) maxVal = val;
        }
      }
    }
    const labels = Array.from({ length: size }, (_, idx) => String(idx * safeStride + 1));
    return {
      data,
      labels,
      maxVal: Math.max(15, Math.min(35, Math.ceil(maxVal / 5) * 5)),
      size,
    };
  }, [hasMatrix, matrix, safeStride]);

  // Initialize ECharts Canvas 2D renderer
  React.useEffect(() => {
    const el = chartDivRef.current;
    if (!el || !hasMatrix) return;

    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    chartRef.current = chart;

    chart.on("click", (params: echarts.ECElementEvent) => {
      if (Array.isArray(params.value) && typeof params.value[1] === "number") {
        const resNum = params.value[1] * safeStride + 1;
        onSelectRef.current?.(resNum);
      }
    });

    const handleDataZoom = () => {
      const opt = chart.getOption() as {
        dataZoom?: Array<{ id?: string; start?: number; end?: number }>;
      };
      const dzList = opt?.dataZoom ?? [];
      const zx = dzList.find((d) => d.id === "zoom-x") ?? dzList[0];
      const zy = dzList.find((d) => d.id === "zoom-y") ?? dzList[1];
      const xRange: [number, number] = [zx?.start ?? 0, zx?.end ?? 100];
      const yRange: [number, number] = [zy?.start ?? 0, zy?.end ?? 100];
      zoomRangeRef.current = { x: xRange, y: yRange };
      setIsZoomed(isRangeZoomed(xRange) || isRangeZoomed(yRange));
    };
    chart.on("datazoom", handleDataZoom);

    const detachWheelZoom = attachCtrlWheelZoom({
      el,
      chart,
      axes: "xy",
      invertY: true,
      getRanges: () => zoomRangeRef.current,
      setRanges: (next) => {
        zoomRangeRef.current = next;
        setIsZoomed(isRangeZoomed(next.x) || isRangeZoomed(next.y));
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
  }, [hasMatrix, safeStride]);

  React.useEffect(() => {
    zoomRangeRef.current = { x: [0, 100], y: [0, 100] };
    setIsZoomed(false);
  }, [matrix]);

  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !hasMatrix) return;

    const isDark = theme === "dark";
    const chartFont = EDITORIAL_CHART_FONT;
    const textPrimary = isDark ? "#f4f4f7" : "#09090b";
    const textMuted = isDark ? "#767d8d" : "#687082";
    const borderCol = isDark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.09)";

    const tickInterval = Math.max(0, Math.floor(flatInfo.size / 6) - 1);

    const highlightBin =
      highlightedResidue !== null && highlightedResidue >= 1
        ? Math.min(flatInfo.size - 1, Math.max(0, Math.round((highlightedResidue - 1) / safeStride)))
        : null;

    const option: echarts.EChartsOption = {
      animation: false,
      backgroundColor: "transparent",
      grid: { left: 46, right: 60, top: 16, bottom: 36 },
      dataZoom: [
        {
          id: "zoom-x",
          type: "inside",
          xAxisIndex: 0,
          filterMode: "none",
          start: zoomRangeRef.current.x[0],
          end: zoomRangeRef.current.x[1],
          zoomLock: true,
          zoomOnMouseWheel: false,
          moveOnMouseMove: true,
          moveOnMouseWheel: false,
          preventDefaultMouseMove: false,
        },
        {
          id: "zoom-y",
          type: "inside",
          yAxisIndex: 0,
          filterMode: "none",
          start: zoomRangeRef.current.y[0],
          end: zoomRangeRef.current.y[1],
          zoomLock: true,
          zoomOnMouseWheel: false,
          moveOnMouseMove: true,
          moveOnMouseWheel: false,
          preventDefaultMouseMove: false,
        },
      ],
      tooltip: {
        ...editorialTooltipBase(theme, textPrimary),
        position: "top",
        formatter: (params: unknown) => {
          const item = params as { value?: [number, number, number] };
          if (!item?.value) return "";
          const [colIdx, rowIdx, val] = item.value;
          const resI = rowIdx * safeStride + 1;
          const resJ = colIdx * safeStride + 1;
          const tierCol = val < 5 ? "#34d399" : val < 15 ? "#fbbf24" : "#fb7185";
          const tierTxt = val < 5 ? "Haute précision" : val < 15 ? "Modérée" : "Incertaine";
          return `<div style="font-variant-numeric:tabular-nums">
            <div style="color:${textMuted};font-size:10.5px;margin-bottom:3px">Résidu ${resI} ↔ ${resJ}</div>
            <div style="display:flex;align-items:center;gap:6px">
              <span style="width:7px;height:7px;border-radius:99px;background:${tierCol}"></span>
              <strong>${val.toFixed(1)} Å</strong>
              <span style="color:${textMuted};font-size:11px">· ${tierTxt}</span>
            </div>
            <div style="color:${textMuted};font-size:10px;margin-top:4px">Cliquer pour inspecter en 3D</div>
          </div>`;
        },
      },
      xAxis: {
        type: "category",
        data: flatInfo.labels,
        axisLine: { lineStyle: { color: borderCol } },
        axisTick: { show: false },
        axisLabel: {
          color: textMuted,
          fontSize: 10.5,
          fontWeight: 500,
          margin: 8,
          hideOverlap: true,
          fontFamily: chartFont,
          interval: tickInterval,
        },
      },
      yAxis: {
        type: "category",
        data: flatInfo.labels,
        inverse: true,
        axisLine: { lineStyle: { color: borderCol } },
        axisTick: { show: false },
        axisLabel: {
          color: textMuted,
          fontSize: 10.5,
          fontWeight: 500,
          margin: 8,
          hideOverlap: true,
          fontFamily: chartFont,
          interval: tickInterval,
        },
      },
      visualMap: {
        min: 0,
        max: flatInfo.maxVal,
        calculable: false,
        orient: "vertical",
        right: 8,
        top: "middle",
        itemWidth: 8,
        itemHeight: Math.max(120, Math.min(200, height - 90)),
        text: [`${flatInfo.maxVal} Å`, "0 Å"],
        textStyle: {
          color: textMuted,
          fontSize: 10,
          fontWeight: 500,
          fontFamily: chartFont,
        },
        inRange: {
          color: PALETTE_STOPS[palette],
        },
      },
      series: [
        {
          name: "PAE",
          type: "heatmap",
          data: flatInfo.data,
          progressive: 2000,
          emphasis: {
            itemStyle: {
              borderColor: "#ffffff",
              borderWidth: 1,
            },
          },
          markLine:
            highlightBin !== null
              ? {
                  symbol: ["none", "none"],
                  silent: true,
                  animation: false,
                  lineStyle: {
                    color: "#ffffff",
                    width: 1.25,
                    type: "dashed",
                    opacity: 0.9,
                  },
                  label: { show: false },
                  data: [{ xAxis: highlightBin }, { yAxis: highlightBin }],
                }
              : undefined,
        },
      ],
    };

    chart.setOption(option, true);
  }, [hasMatrix, flatInfo, palette, theme, safeStride, height, highlightedResidue]);

  const handleStepZoom = (scale: number) => {
    stepChartZoom(
      chartRef.current,
      "xy",
      scale,
      () => zoomRangeRef.current,
      (next) => {
        zoomRangeRef.current = next;
        setIsZoomed(isRangeZoomed(next.x) || isRangeZoomed(next.y));
      },
    );
  };

  const handleResetZoom = () => {
    zoomRangeRef.current = { x: [0, 100], y: [0, 100] };
    setIsZoomed(false);
    chartRef.current?.dispatchAction({
      type: "dataZoom",
      batch: [
        { dataZoomIndex: 0, start: 0, end: 100 },
        { dataZoomIndex: 1, start: 0, end: 100 },
      ],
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
            Erreur d’alignement prévue (PAE)
          </span>
          {hasMatrix && safeStride > 1 && (
            <span className="text-[10.5px] font-mono-num text-[var(--text-muted)]">
              pas ×{safeStride}
            </span>
          )}
          {hasMatrix && (
            <div
              className="inline-flex items-center rounded-[6px] bg-[var(--bg-surface)] p-0.5 border border-[var(--border)]/70"
              title="Ctrl + molette pour zoomer · Glisser pour déplacer"
            >
              <button
                type="button"
                onClick={() => handleStepZoom(0.75)}
                title="Zoomer (Ctrl + molette)"
                aria-label="Zoomer la carte PAE"
                className="flex h-4.5 w-4.5 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <ZoomIn className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => handleStepZoom(1.333)}
                disabled={!isZoomed}
                title="Dézoomer (Ctrl + molette)"
                aria-label="Dézoomer la carte PAE"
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
          )}
        </div>

        <div className="seg-track">
          <button
            type="button"
            data-active={palette === "viridis"}
            onClick={() => setPalette("viridis")}
            className="seg-item h-[22px] px-2 text-[10.5px]"
          >
            Viridis
          </button>
          <button
            type="button"
            data-active={palette === "cividis"}
            onClick={() => setPalette("cividis")}
            className="seg-item h-[22px] px-2 text-[10.5px]"
          >
            Cividis
          </button>
        </div>
      </div>

      {!hasMatrix ? (
        <div
          style={{ height }}
          className="flex flex-col items-center justify-center gap-1 px-6 text-center text-[12px] text-[var(--text-muted)]"
        >
          <span>Matrice PAE (`pae.npy`) absente pour cette variante.</span>
          <span className="text-[11px]">
            Activez la sortie PAE lors de la validation Chai-1 ou Boltz-2 pour afficher la carte.
          </span>
        </div>
      ) : (
        <div
          ref={chartDivRef}
          style={{ height }}
          className="w-full cursor-pointer"
          aria-label="Carte thermique PAE"
        />
      )}
    </div>
  );
}
