import * as React from "react";
import * as echarts from "echarts";
import { Activity } from "lucide-react";
import type { VariantDiagnostics } from "@/api/types";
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

type MdPlotMode = "twist" | "lig_rmsd";

export interface MdTrajectoryChartProps {
  trajectory: NonNullable<VariantDiagnostics["md_trajectory"]>;
  className?: string;
}

const CHART_FONT = EDITORIAL_CHART_FONT;

export function MdTrajectoryChart({ trajectory, className }: MdTrajectoryChartProps) {
  const theme = useStudioStore((s) => s.theme);
  const [mode, setMode] = React.useState<MdPlotMode>("twist");
  const [isZoomed, setIsZoomed] = React.useState(false);
  const elRef = React.useRef<HTMLDivElement | null>(null);
  const chartRef = React.useRef<echarts.ECharts | null>(null);
  const zoomRangeRef = React.useRef<[number, number]>([0, 100]);

  const holoFrames = trajectory.holo?.frames ?? [];
  const apoFrames = trajectory.apo?.frames ?? [];
  const hasTwist =
    holoFrames.some((f) => f.methine_twist_deg !== null) ||
    apoFrames.some((f) => f.methine_twist_deg !== null);
  const hasLig =
    holoFrames.some((f) => f.lig_rmsd_a !== null) ||
    apoFrames.some((f) => f.lig_rmsd_a !== null);

  const effectiveMode: MdPlotMode =
    mode === "twist" && !hasTwist && hasLig ? "lig_rmsd" : mode;

  const solventLabel = trajectory.holo?.solvent_model || trajectory.apo?.solvent_model || "GBn2";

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

    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(el);
    return () => {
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
  }, [effectiveMode, trajectory]);

  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const c = readThemeColors();

    const baseFrames = holoFrames.length >= apoFrames.length ? holoFrames : apoFrames;
    const xLabels = baseFrames.map((f) =>
      f.time_ns < 0.01 ? `${(f.time_ns * 1000).toFixed(1)} ps` : `${f.time_ns.toFixed(2)} ns`,
    );

    const isDark = theme === "dark";
    const isTwist = effectiveMode === "twist";
    const holoData = holoFrames.map((f) =>
      isTwist ? f.methine_twist_deg : f.lig_rmsd_a,
    );
    const apoData = apoFrames.map((f) =>
      isTwist ? f.methine_twist_deg : f.lig_rmsd_a,
    );
    const passRgb = isDark ? "52, 211, 153" : "5, 150, 105";
    const failRgb = isDark ? "251, 113, 133" : "225, 29, 72";
    const passBorder = isDark ? "rgba(52, 211, 153, 0.36)" : "rgba(5, 150, 105, 0.32)";
    const warnBorder = isDark ? "rgba(251, 191, 36, 0.38)" : "rgba(217, 119, 6, 0.34)";

    const series: echarts.SeriesOption[] = [];
    if (holoFrames.length > 0) {
      series.push({
        name: "Holo (ON)",
        type: "line",
        smooth: 0.22,
        showSymbol: false,
        symbol: "circle",
        symbolSize: 6.5,
        data: holoData,
        lineStyle: {
          color: c.pass,
          width: 2.2,
          cap: "round",
          shadowColor: `rgba(${passRgb}, ${isDark ? 0.42 : 0.2})`,
          shadowBlur: 10,
          shadowOffsetY: 3,
        },
        itemStyle: { color: c.pass, borderColor: c.bgSurface, borderWidth: 2 },
        areaStyle: {
          color: editorialAreaGradient(passRgb, theme, isDark ? 0.2 : 0.14),
        },
        markArea: {
          silent: true,
          itemStyle: { color: editorialIdealZoneColor(theme, "pass") },
          data: [[{ yAxis: 0 }, { yAxis: isTwist ? 15 : 2.5 }]],
        },
        markLine: {
          animation: false,
          symbol: ["none", "none"],
          silent: true,
          data: isTwist
            ? [
                {
                  yAxis: 15,
                  lineStyle: editorialThresholdLine(c.pass, 0.68),
                  label: editorialThresholdLabel(theme, c.pass, {
                    formatter: "Planarité ON ≤ 15°",
                    position: "insideEndTop",
                    distance: [6, 4],
                    borderColor: passBorder,
                  }),
                },
              ]
            : [
                {
                  yAxis: 2.5,
                  lineStyle: editorialThresholdLine(c.warn, 0.72),
                  label: editorialThresholdLabel(theme, c.warn, {
                    formatter: "Seuil Holo ≤ 2.5 Å",
                    position: "insideEndTop",
                    distance: [6, 4],
                    borderColor: warnBorder,
                  }),
                },
              ],
        },
      });
    }
    if (apoFrames.length > 0) {
      series.push({
        name: "Apo (OFF)",
        type: "line",
        smooth: 0.22,
        showSymbol: false,
        symbol: "circle",
        symbolSize: 6.5,
        data: apoData,
        lineStyle: {
          color: c.fail,
          width: 1.9,
          type: [5, 4],
          shadowColor: `rgba(${failRgb}, ${isDark ? 0.3 : 0.14})`,
          shadowBlur: 8,
        },
        itemStyle: { color: c.fail, borderColor: c.bgSurface, borderWidth: 2 },
      });
    }

    const unit = isTwist ? "°" : " Å";
    const option: echarts.EChartsOption = {
      animationDuration: 260,
      backgroundColor: "transparent",
      grid: { top: 20, right: 16, bottom: 26, left: 40 },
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
          const list = Array.isArray(params) ? params : [params];
          const first = list[0] as { axisValueLabel?: string } | undefined;
          if (!first) return "";
          let holoV: number | null = null;
          let apoV: number | null = null;
          const rows = list
            .map((p) => {
              const item = p as { seriesName?: string; value?: number | null; color?: string };
              const v = typeof item.value === "number" && Number.isFinite(item.value) ? item.value : null;
              if (item.seriesName?.startsWith("Holo")) holoV = v;
              if (item.seriesName?.startsWith("Apo")) apoV = v;
              return `<div style="display:flex;align-items:center;justify-content:space-between;gap:14px;margin-top:3px;font-size:11.5px;">
                <span style="display:inline-flex;align-items:center;gap:6px;color:${c.textSecondary};">
                  <span style="width:7px;height:7px;border-radius:99px;background:${item.color ?? c.accent};"></span>
                  ${item.seriesName ?? ""}
                </span>
                <strong style="font-variant-numeric:tabular-nums;">${v !== null ? `${v.toFixed(isTwist ? 1 : 2)}${unit}` : "—"}</strong>
              </div>`;
            })
            .join("");
          const deltaRow =
            holoV !== null && apoV !== null
              ? (() => {
                  const d = apoV - holoV;
                  const col = d > 0 ? c.pass : c.textMuted;
                  return `<div style="margin-top:6px;padding-top:5px;border-top:1px solid ${c.border};display:flex;justify-content:space-between;gap:14px;font-size:11px;">
                    <span style="color:${c.textMuted};">Δ (Apo − Holo)</span>
                    <strong style="color:${col};font-variant-numeric:tabular-nums;">${d >= 0 ? "+" : ""}${d.toFixed(isTwist ? 1 : 2)}${unit}</strong>
                  </div>`;
                })()
              : "";
          return `<div style="min-width:170px;font-variant-numeric:tabular-nums;">
            <div style="font-size:10.5px;color:${c.textMuted};margin-bottom:2px;">t = ${first.axisValueLabel ?? ""}</div>
            ${rows}
            ${deltaRow}
          </div>`;
        },
      },
      xAxis: {
        type: "category",
        data: xLabels,
        boundaryGap: false,
        axisLine: { lineStyle: { color: c.border } },
        axisTick: { show: false },
        axisLabel: { color: c.textMuted, fontSize: 10, fontWeight: 500, margin: 8, hideOverlap: true, fontFamily: CHART_FONT },
      },
      yAxis: {
        type: "value",
        min: 0,
        splitNumber: 4,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: editorialSplitLine(theme),
        axisLabel: {
          color: c.textMuted,
          fontSize: 10,
          fontWeight: 500,
          margin: 8,
          formatter: (val: number) => `${val}${isTwist ? "°" : ""}`,
          fontFamily: CHART_FONT,
        },
      },
      series,
    };

    chart.setOption(option, { notMerge: true });
  }, [holoFrames, apoFrames, effectiveMode, theme]);

  if (!hasTwist && !hasLig) return null;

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
        "overflow-hidden rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)]",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Activity className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
            Trajectoire MD 310 K
          </span>
          <span className="font-mono-num rounded-[5px] border border-[var(--accent)]/30 bg-[var(--accent-soft)]/50 px-1.5 py-0.5 text-[10px] leading-none font-semibold text-[var(--accent)]">
            {solventLabel}
          </span>
          <div className="hidden items-center gap-2.5 border-l border-[var(--border)] pl-2 text-[10.5px] text-[var(--text-muted)] sm:flex">
            {holoFrames.length > 0 && (
              <span className="inline-flex items-center gap-1">
                <span className="h-[2px] w-2.5 rounded-full bg-[var(--status-pass)]" />
                Holo
              </span>
            )}
            {apoFrames.length > 0 && (
              <span className="inline-flex items-center gap-1">
                <span className="h-0 w-2.5 border-t-[1.5px] border-dashed border-[var(--status-fail)]" />
                Apo
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <ChartZoomControls
            size="xs"
            isZoomed={isZoomed}
            onZoomIn={() => handleStepZoom(0.75)}
            onZoomOut={() => handleStepZoom(1.333)}
            onReset={handleResetZoom}
          />
          <div className="seg-track">
            {hasTwist && (
              <button
                type="button"
                data-active={effectiveMode === "twist"}
                onClick={() => setMode("twist")}
                className="seg-item h-[22px] px-2 text-[10.5px]"
              >
                Planarité DFHBI (°)
              </button>
            )}
            {hasLig && (
              <button
                type="button"
                data-active={effectiveMode === "lig_rmsd"}
                onClick={() => setMode("lig_rmsd")}
                className="seg-item h-[22px] px-2 text-[10.5px]"
              >
                RMSD Ligand (Å)
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="h-[175px] w-full p-1.5">
        <div
          ref={elRef}
          title="Ctrl + molette : zoomer · Glisser : déplacer"
          className={cn("h-full w-full", isZoomed && "cursor-grab active:cursor-grabbing")}
        />
      </div>
    </div>
  );
}
