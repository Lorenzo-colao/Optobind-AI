import * as React from "react";
import * as echarts from "echarts";
import { Activity } from "lucide-react";
import type { VariantDiagnostics } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import { editorialSplitLine, editorialTooltipBase, EDITORIAL_CHART_FONT } from "@/ui/charts/chartTheme";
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
  const elRef = React.useRef<HTMLDivElement | null>(null);
  const chartRef = React.useRef<echarts.ECharts | null>(null);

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

    const baseFrames = holoFrames.length >= apoFrames.length ? holoFrames : apoFrames;
    const xLabels = baseFrames.map((f) =>
      f.time_ns < 0.01 ? `${(f.time_ns * 1000).toFixed(1)} ps` : `${f.time_ns.toFixed(2)} ns`,
    );

    const isTwist = effectiveMode === "twist";
    const holoData = holoFrames.map((f) =>
      isTwist ? f.methine_twist_deg : f.lig_rmsd_a,
    );
    const apoData = apoFrames.map((f) =>
      isTwist ? f.methine_twist_deg : f.lig_rmsd_a,
    );

    const series: echarts.SeriesOption[] = [];
    if (holoFrames.length > 0) {
      series.push({
        name: "Holo (ON)",
        type: "line",
        smooth: 0.25,
        symbol: "circle",
        symbolSize: 5,
        data: holoData,
        lineStyle: { color: c.pass, width: 2 },
        itemStyle: { color: c.pass },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: theme === "dark" ? "rgba(52, 211, 153, 0.16)" : "rgba(5, 150, 105, 0.14)" },
            { offset: 1, color: "rgba(52, 211, 153, 0.0)" },
          ]),
        },
        markArea: isTwist
          ? {
              silent: true,
              itemStyle: { color: "rgba(56, 217, 192, 0.10)" },
              data: [[{ yAxis: 0 }, { yAxis: 15 }]],
            }
          : undefined,
        markLine: {
          animation: false,
          symbol: ["none", "none"],
          silent: true,
          data: isTwist
            ? [
                {
                  yAxis: 15,
                  lineStyle: { color: c.pass, type: "dashed", width: 1.1 },
                  label: {
                    formatter: "Planarité ON ≤ 15°",
                    position: "insideEndTop",
                    color: c.pass,
                    backgroundColor: c.bgSurface,
                    padding: [1, 4],
                    borderRadius: 3,
                    fontSize: 10,
                    fontFamily: CHART_FONT,
                  },
                },
              ]
            : [
                {
                  yAxis: 2.5,
                  lineStyle: { color: c.warn, type: "dashed", width: 1.1 },
                  label: {
                    formatter: "Seuil Holo ≤ 2.5 Å",
                    position: "insideEndTop",
                    color: c.warn,
                    backgroundColor: c.bgSurface,
                    padding: [1, 4],
                    borderRadius: 3,
                    fontSize: 10,
                    fontFamily: CHART_FONT,
                  },
                },
              ],
        },
      });
    }
    if (apoFrames.length > 0) {
      series.push({
        name: "Apo (OFF)",
        type: "line",
        smooth: 0.25,
        symbol: "circle",
        symbolSize: 5,
        data: apoData,
        lineStyle: { color: c.fail, width: 2, type: "dashed" },
        itemStyle: { color: c.fail },
      });
    }

    const option: echarts.EChartsOption = {
      animationDuration: 220,
      backgroundColor: "transparent",
      grid: { top: 26, right: 16, bottom: 26, left: 42 },
      tooltip: {
        ...editorialTooltipBase(theme, c.textPrimary),
        trigger: "axis",
      },
      legend: {
        top: 0,
        right: 8,
        itemWidth: 12,
        itemHeight: 8,
        textStyle: { color: c.textSecondary, fontSize: 10.5, fontFamily: CHART_FONT },
      },
      xAxis: {
        type: "category",
        data: xLabels,
        axisLine: { lineStyle: { color: c.border } },
        axisTick: { show: false },
        axisLabel: { color: c.textMuted, fontSize: 10, fontFamily: CHART_FONT },
      },
      yAxis: {
        type: "value",
        min: 0,
        name: isTwist ? "Twist (°)" : "RMSD (Å)",
        nameTextStyle: { color: c.textMuted, fontSize: 10, fontFamily: CHART_FONT },
        splitLine: editorialSplitLine(theme),
        axisLabel: { color: c.textMuted, fontSize: 10, fontFamily: CHART_FONT },
      },
      series,
    };

    chart.setOption(option, { notMerge: true });
  }, [holoFrames, apoFrames, effectiveMode, theme]);

  if (!hasTwist && !hasLig) return null;

  return (
    <div
      className={cn(
        "overflow-hidden rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)]",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5">
        <div className="flex items-center gap-1.5">
          <Activity className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
            Trajectoire MD 310 K
          </span>
          <span className="font-mono-num rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
            {solventLabel}
          </span>
        </div>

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

      <div className="h-[175px] w-full p-1.5">
        <div ref={elRef} className="h-full w-full" />
      </div>
    </div>
  );
}
