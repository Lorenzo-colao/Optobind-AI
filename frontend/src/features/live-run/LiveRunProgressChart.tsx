import { useEffect, useRef } from "react";
import * as echarts from "echarts";
import { useStudioStore } from "@/store/useStudioStore";
import { readThemeColors } from "@/features/analytics/metrics";
import type { LiveCandidateRecord } from "./parseLiveRunTelemetry";

export interface LiveRunProgressChartProps {
  candidates: LiveCandidateRecord[];
}

export function LiveRunProgressChart({ candidates }: LiveRunProgressChartProps) {
  const theme = useStudioStore((s) => s.theme);
  const elRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  const plottable = candidates.filter((c) => c.plddt !== null && c.mrmsd !== null);

  useEffect(() => {
    const el = elRef.current;
    if (!el || plottable.length === 0) return;

    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    chartRef.current = chart;

    let rafId = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => chartRef.current?.resize());
    });
    ro.observe(el);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, [plottable.length > 0]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || plottable.length === 0) return;
    const c = readThemeColors();
    const chartFont = '"Inter Variable", "Inter", system-ui, -apple-system, sans-serif';

    const passPts = plottable
      .filter((p) => p.status === "PASS")
      .map((p) => ({
        value: [p.plddt as number, p.mrmsd as number],
        name: p.variantName,
        switchScore: p.switchScore,
        bindProb: p.bindProb,
      }));
    const otherPts = plottable
      .filter((p) => p.status !== "PASS")
      .map((p) => ({
        value: [p.plddt as number, p.mrmsd as number],
        name: p.variantName,
        switchScore: p.switchScore,
        bindProb: p.bindProb,
      }));

    const option: echarts.EChartsOption = {
      animation: true,
      animationDuration: 240,
      backgroundColor: "transparent",
      grid: { top: 24, right: 24, bottom: 42, left: 54 },
      tooltip: {
        trigger: "item",
        confine: true,
        backgroundColor: c.bgSurface,
        borderColor: c.border,
        borderWidth: 1,
        padding: [8, 12],
        extraCssText: "border-radius: 10px; box-shadow: 0 10px 28px rgba(15,23,42,0.16);",
        textStyle: { color: c.textPrimary, fontSize: 12, fontFamily: chartFont },
        formatter: (params: unknown) => {
          const p = params as {
            seriesName?: string;
            data?: { name?: string; value?: [number, number]; switchScore?: number | null; bindProb?: number | null };
          };
          const d = p?.data;
          if (!d?.name || !d?.value) return "";
          const extras: string[] = [];
          if (d.switchScore !== null && d.switchScore !== undefined) extras.push(`Switch ${d.switchScore.toFixed(1)}`);
          if (d.bindProb !== null && d.bindProb !== undefined) extras.push(`P(bind) ${d.bindProb.toFixed(2)}`);
          return `<div style="font-variant-numeric:tabular-nums">
            <div style="font-weight:600;margin-bottom:4px">${d.name} <span style="color:${p.seriesName === "PASS" ? c.pass : c.textMuted};font-size:10.5px">${p.seriesName}</span></div>
            <div>pLDDT : <strong>${d.value[0].toFixed(1)}</strong> · mRMSD : <strong>${d.value[1].toFixed(2)} Å</strong></div>
            ${extras.length ? `<div style="color:${c.textMuted};margin-top:2px;font-size:11px">${extras.join(" · ")}</div>` : ""}
          </div>`;
        },
      },
      legend: {
        top: 0,
        right: 12,
        textStyle: { color: c.textSecondary, fontSize: 11, fontFamily: chartFont },
        itemWidth: 10,
        itemHeight: 10,
      },
      xAxis: {
        type: "value",
        name: "pLDDT",
        nameLocation: "middle",
        nameGap: 26,
        min: 55,
        max: 100,
        nameTextStyle: { color: c.textSecondary, fontSize: 11.5, fontWeight: 500, fontFamily: chartFont },
        axisLine: { lineStyle: { color: c.border } },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: c.border, type: "dashed", opacity: 0.55 } },
        axisLabel: { color: c.textMuted, fontSize: 11, fontFamily: chartFont },
      },
      yAxis: {
        type: "value",
        name: "mRMSD (Å)",
        nameLocation: "middle",
        nameGap: 38,
        min: 0,
        scale: true,
        nameTextStyle: { color: c.textSecondary, fontSize: 11.5, fontWeight: 500, fontFamily: chartFont },
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: c.border, type: "dashed", opacity: 0.55 } },
        axisLabel: { color: c.textMuted, fontSize: 11, fontFamily: chartFont },
      },
      series: [
        {
          name: "FAIL / en cours",
          type: "scatter",
          symbolSize: 9,
          data: otherPts,
          itemStyle: { color: c.accent, opacity: 0.72 },
          markLine: {
            symbol: ["none", "none"],
            silent: true,
            lineStyle: { color: c.warn, type: "dashed", width: 1.2, opacity: 0.7 },
            data: [
              {
                xAxis: 85,
                label: { formatter: "pLDDT 85", color: c.warn, fontSize: 10, position: "insideEndTop", fontFamily: chartFont },
              },
              {
                yAxis: 1.5,
                label: { formatter: "mRMSD 1.5 Å", color: c.warn, fontSize: 10, position: "insideEndTop", fontFamily: chartFont },
              },
            ] as never,
          },
        },
        {
          name: "PASS",
          type: "scatter",
          symbolSize: 12,
          data: passPts,
          itemStyle: {
            color: c.pass,
            borderColor: c.bgSurface,
            borderWidth: 2,
          },
          z: 5,
        },
      ],
    };

    chart.setOption(option, { notMerge: true });
  }, [plottable, theme]);

  if (plottable.length === 0) {
    return (
      <div className="flex h-full min-h-[280px] flex-col items-center justify-center gap-2 px-6 text-center">
        <div className="text-[13px] font-medium text-[var(--text-primary)]">
          En attente des premières validations 3D Chai-1…
        </div>
        <p className="max-w-sm text-[12px] text-[var(--text-muted)]">
          Dès que le GPU valide un candidat, son point <span className="font-mono-num">(pLDDT, mRMSD)</span> apparaît ici en temps réel.
        </p>
      </div>
    );
  }

  return <div ref={elRef} className="h-full min-h-[280px] w-full" aria-label="Nuage pLDDT vs mRMSD en direct" />;
}
