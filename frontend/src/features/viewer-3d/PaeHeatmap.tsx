import * as React from "react";
import * as echarts from "echarts";
import { useStudioStore } from "@/store/useStudioStore";
import { cn } from "@/ui/design-system";

export type PaePalette = "viridis" | "cividis";

export interface PaeHeatmapProps {
  matrix: number[][] | null;
  stride?: number;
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
  onSelectResidue,
  className,
  height = 310,
}: PaeHeatmapProps) {
  const theme = useStudioStore((s) => s.theme);
  const [palette, setPalette] = React.useState<PaePalette>("viridis");
  const chartDivRef = React.useRef<HTMLDivElement | null>(null);
  const chartRef = React.useRef<echarts.ECharts | null>(null);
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

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            chart.resize();
          })
        : null;
    ro?.observe(el);

    return () => {
      ro?.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, [hasMatrix, safeStride]);

  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !hasMatrix) return;

    const isDark = theme === "dark";
    const chartFont = '"Inter Variable", "Inter", system-ui, -apple-system, sans-serif';
    const textPrimary = isDark ? "#f1f5ff" : "#0f172a";
    const textMuted = isDark ? "#8292b0" : "#64748b";
    const borderCol = isDark ? "rgba(125,155,210,0.16)" : "#e5e9f2";
    const surfaceBg = isDark ? "#111520" : "#ffffff";

    const tickInterval = Math.max(0, Math.floor(flatInfo.size / 6) - 1);

    const option: echarts.EChartsOption = {
      animation: false,
      backgroundColor: "transparent",
      grid: { left: 46, right: 60, top: 16, bottom: 36 },
      tooltip: {
        position: "top",
        backgroundColor: surfaceBg,
        borderColor: borderCol,
        borderWidth: 1,
        padding: [8, 12],
        extraCssText: "border-radius: 10px; box-shadow: 0 10px 28px rgba(15,23,42,0.16);",
        textStyle: { color: textPrimary, fontSize: 12, fontFamily: chartFont },
        formatter: (params: unknown) => {
          const item = params as { value?: [number, number, number] };
          if (!item?.value) return "";
          const [colIdx, rowIdx, val] = item.value;
          const resI = rowIdx * safeStride + 1;
          const resJ = colIdx * safeStride + 1;
          return `<div style="font-variant-numeric:tabular-nums">Résidu <strong>${resI}</strong> ↔ <strong>${resJ}</strong> : <strong>${val.toFixed(1)} Å</strong></div>`;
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
        itemWidth: 10,
        itemHeight: Math.max(120, Math.min(200, height - 90)),
        text: [`${flatInfo.maxVal} Å`, "0 Å"],
        textStyle: {
          color: textMuted,
          fontSize: 10.5,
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
        },
      ],
    };

    chart.setOption(option, true);
  }, [hasMatrix, flatInfo, palette, theme, safeStride, height]);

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
        </div>

        <div className="inline-flex items-center rounded-[4px] border border-[var(--border)] bg-[var(--bg-surface)] p-0.5 text-[10.5px]">
          <button
            type="button"
            onClick={() => setPalette("viridis")}
            className={cn(
              "px-2 py-0.5 rounded-[3px] font-medium transition-colors cursor-pointer",
              palette === "viridis"
                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
            )}
          >
            Viridis
          </button>
          <button
            type="button"
            onClick={() => setPalette("cividis")}
            className={cn(
              "px-2 py-0.5 rounded-[3px] font-medium transition-colors cursor-pointer",
              palette === "cividis"
                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
            )}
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
