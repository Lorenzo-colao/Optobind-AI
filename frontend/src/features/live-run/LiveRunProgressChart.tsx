import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as echarts from "echarts";
import { useStudioStore } from "@/store/useStudioStore";
import { readThemeColors } from "@/features/analytics/metrics";
import { cn } from "@/ui/design-system";
import {
  attachCtrlWheelZoom,
  attachValueAxisZoomPan,
  computeValueZoomBounds,
  getChartGridRect,
  isRangeZoomed,
  readRenderedValueBounds,
  stepChartZoom,
  type ValueBounds2D,
  type ZoomState2D,
} from "@/ui/charts/ctrlWheelZoom";
import { ChartZoomControls } from "@/ui/charts/ChartZoomControls";
import {
  editorialIdealZoneColor,
  editorialSplitLine,
  editorialThresholdLabel,
  editorialThresholdLine,
  editorialTooltipBase,
  EDITORIAL_CHART_FONT,
  formatEditorialAxisTick,
} from "@/ui/charts/chartTheme";
import type {
  LiveCandidateRecord,
  LiveRunTelemetry,
  LiveStageSummary,
  StageBreakdownSegment,
} from "./parseLiveRunTelemetry";

export interface LiveRunProgressChartProps {
  stage: LiveStageSummary;
  telemetry: LiveRunTelemetry;
}

const CHART_FONT = EDITORIAL_CHART_FONT;

interface ChartSpec {
  title: string;
  subtitle: string;
  emptyMessage: string;
  option: echarts.EChartsOption | null;
}

function toneRgb(tone: StageBreakdownSegment["tone"], isDark: boolean): string {
  if (tone === "pass") return isDark ? "52, 211, 153" : "5, 150, 105";
  if (tone === "accent") return isDark ? "96, 165, 250" : "37, 99, 235";
  if (tone === "warn") return isDark ? "251, 191, 36" : "217, 119, 6";
  if (tone === "fail") return isDark ? "251, 113, 133" : "225, 29, 72";
  return isDark ? "148, 163, 184" : "100, 116, 139";
}

function horizontalBarGradient(rgb: string, isDark: boolean) {
  return new echarts.graphic.LinearGradient(1, 0, 0, 0, [
    { offset: 0, color: `rgba(${rgb}, ${isDark ? 0.92 : 0.88})` },
    { offset: 1, color: `rgba(${rgb}, ${isDark ? 0.28 : 0.32})` },
  ]);
}

function verticalBarGradient(rgb: string, isDark: boolean) {
  return new echarts.graphic.LinearGradient(0, 0, 0, 1, [
    { offset: 0, color: `rgba(${rgb}, ${isDark ? 0.92 : 0.88})` },
    { offset: 1, color: `rgba(${rgb}, ${isDark ? 0.26 : 0.3})` },
  ]);
}

function buildPlddtMrmsdScatter(
  candidates: LiveCandidateRecord[],
  c: ReturnType<typeof readThemeColors>,
  theme: "dark" | "light",
): echarts.EChartsOption | null {
  const plottable = candidates.filter((p) => p.plddt !== null && p.mrmsd !== null);
  if (plottable.length === 0) return null;

  const isDark = theme === "dark";
  const warnBorder = isDark ? "rgba(251, 191, 36, 0.38)" : "rgba(217, 119, 6, 0.34)";
  const passZone = editorialIdealZoneColor(theme, "pass");

  const passPts = plottable
    .filter((p) => p.status === "PASS")
    .map((p) => ({
      value: [p.plddt as number, p.mrmsd as number],
      name: p.variantName,
      iptm: p.iptm,
      photo: p.photo,
      switchScore: p.switchScore,
      bindProb: p.bindProb,
    }));
  const failPts = plottable
    .filter((p) => p.status !== "PASS")
    .map((p) => ({
      value: [p.plddt as number, p.mrmsd as number],
      name: p.variantName,
      iptm: p.iptm,
      photo: p.photo,
      failReason: p.failReason,
    }));

  return {
    animation: true,
    animationDuration: 260,
    backgroundColor: "transparent",
    grid: { top: 38, right: 24, bottom: 44, left: 56 },
    tooltip: {
      ...editorialTooltipBase(theme, c.textPrimary),
      trigger: "item",
      formatter: (params: unknown) => {
        const p = params as {
          seriesName?: string;
          data?: {
            name?: string;
            value?: [number, number];
            iptm?: number | null;
            photo?: number | null;
            failReason?: string | null;
          };
        };
        const d = p?.data;
        if (!d?.name || !d?.value) return "";
        const isPass = p.seriesName === "PASS";
        const dotCol = isPass ? c.pass : c.fail;
        const extras: string[] = [];
        if (d.iptm != null) extras.push(`ipTM ${d.iptm.toFixed(3)}`);
        if (d.photo != null) extras.push(`Photo ${d.photo.toFixed(1)}`);
        if (d.failReason) extras.push(d.failReason);
        return `<div style="min-width:190px;font-variant-numeric:tabular-nums">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:5px">
            <span style="display:inline-flex;align-items:center;gap:6px;font-weight:600;font-size:11.5px">
              <span style="width:7px;height:7px;border-radius:99px;background:${dotCol};box-shadow:0 0 7px ${dotCol}"></span>
              ${d.name}
            </span>
            <span style="color:${dotCol};font-weight:600;font-size:10px">${p.seriesName}</span>
          </div>
          <div style="display:flex;justify-content:space-between;gap:14px;font-size:11.5px">
            <span style="color:${c.textMuted}">pLDDT · mRMSD</span>
            <span><strong>${d.value[0].toFixed(1)}</strong> · <strong>${d.value[1].toFixed(2)} Å</strong></span>
          </div>
          ${extras.length ? `<div style="color:${c.textMuted};margin-top:4px;padding-top:4px;border-top:1px solid ${c.border};font-size:10.5px">${extras.join(" · ")}</div>` : ""}
        </div>`;
      },
    },
    legend: {
      top: 0,
      left: 56,
      textStyle: { color: c.textSecondary, fontSize: 11, fontFamily: CHART_FONT },
      itemWidth: 8,
      itemHeight: 8,
      icon: "circle",
    },
    xAxis: {
      type: "value",
      name: "pLDDT",
      nameLocation: "middle",
      nameGap: 28,
      min: 60,
      max: 100,
      nameTextStyle: { color: c.textSecondary, fontSize: 11, fontWeight: 500, fontFamily: CHART_FONT },
      axisLine: { lineStyle: { color: c.border } },
      axisTick: { show: false },
      splitLine: editorialSplitLine(theme),
      axisLabel: { color: c.textMuted, fontSize: 10.5, fontWeight: 500, margin: 8, fontFamily: CHART_FONT },
    },
    yAxis: {
      type: "value",
      name: "mRMSD (Å)",
      nameLocation: "middle",
      nameGap: 40,
      min: 0,
      scale: true,
      nameTextStyle: { color: c.textSecondary, fontSize: 11, fontWeight: 500, fontFamily: CHART_FONT },
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: editorialSplitLine(theme),
      axisLabel: { color: c.textMuted, fontSize: 10.5, fontWeight: 500, margin: 8, fontFamily: CHART_FONT },
    },
    series: [
      {
        name: "FAIL",
        type: "scatter",
        symbolSize: 9.5,
        data: failPts,
        itemStyle: {
          color: c.fail,
          opacity: 0.82,
          borderColor: isDark ? "rgba(255,255,255,0.2)" : "rgba(15,23,42,0.16)",
          borderWidth: 0.8,
        },
        emphasis: {
          scale: 1.4,
          itemStyle: {
            borderColor: c.textPrimary,
            borderWidth: 1.5,
            shadowColor: c.fail,
            shadowBlur: 10,
          },
        },
        markArea: {
          silent: true,
          itemStyle: { color: passZone },
          data: [[{ xAxis: 85, yAxis: -Infinity }, { xAxis: Infinity, yAxis: 1.5 }]] as never,
        },
        markLine: {
          animation: false,
          symbol: ["none", "none"],
          silent: true,
          lineStyle: editorialThresholdLine(c.warn, 0.72),
          data: [
            {
              xAxis: 85,
              label: editorialThresholdLabel(theme, c.warn, {
                formatter: "pLDDT ≥ 85",
                position: "end",
                distance: 4,
                borderColor: warnBorder,
              }),
            },
            {
              yAxis: 1.5,
              label: editorialThresholdLabel(theme, c.warn, {
                formatter: "mRMSD ≤ 1.5 Å",
                position: "insideEndBottom",
                distance: [6, 4],
                borderColor: warnBorder,
              }),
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
          shadowColor: `rgba(${toneRgb("pass", isDark)}, ${isDark ? 0.55 : 0.28})`,
          shadowBlur: 10,
        },
        emphasis: {
          scale: 1.35,
          itemStyle: {
            shadowColor: c.pass,
            shadowBlur: 14,
          },
        },
        z: 5,
      },
    ],
  };
}

function buildStageChartSpec(
  stage: LiveStageSummary,
  telemetry: LiveRunTelemetry,
  showGlobal: boolean,
  c: ReturnType<typeof readThemeColors>,
  theme: "dark" | "light",
): ChartSpec {
  const isDark = theme === "dark";
  const baseTooltip = editorialTooltipBase(theme, c.textPrimary);
  const shadowPointer = {
    type: "shadow" as const,
    shadowStyle: {
      color: isDark ? "rgba(255, 255, 255, 0.035)" : "rgba(15, 23, 42, 0.04)",
    },
  };
  const warnBorder = isDark ? "rgba(251, 191, 36, 0.38)" : "rgba(217, 119, 6, 0.34)";
  const passBorder = isDark ? "rgba(52, 211, 153, 0.38)" : "rgba(5, 150, 105, 0.34)";
  const passZone = editorialIdealZoneColor(theme, "pass");

  if (showGlobal) {
    return {
      title: "Vue globale — Qualité 3D (pLDDT vs mRMSD)",
      subtitle: "Tous les candidats validés 3D consolidés sur le run",
      emptyMessage: "Aucun candidat validé 3D reçu pour l’instant.",
      option: buildPlddtMrmsdScatter(telemetry.candidates, c, theme),
    };
  }

  // 1. BoltzGen — Burial % per scaffold OR Retention bar chart
  if (stage.id === "boltzgen") {
    const withBurial = stage.artifacts.filter((a) => a.burialPct != null);
    if (withBurial.length > 0) {
      return {
        title: "BoltzGen — Enfouissement du ligand (Burial %)",
        subtitle: "Squelettes retenus et taux d’enfouissement de la cavité (seuil 60 %)",
        emptyMessage: "En attente des squelettes générés par BoltzGen…",
        option: {
          animationDuration: 260,
          backgroundColor: "transparent",
          grid: { top: 30, right: 40, bottom: 38, left: 112 },
          tooltip: { ...baseTooltip, trigger: "axis", axisPointer: shadowPointer },
          xAxis: {
            type: "value",
            name: "Burial (%)",
            nameLocation: "middle",
            nameGap: 24,
            min: 0,
            max: 100,
            nameTextStyle: { color: c.textSecondary, fontSize: 11, fontFamily: CHART_FONT },
            splitLine: editorialSplitLine(theme),
            axisLabel: { color: c.textMuted, fontSize: 10.5, fontWeight: 500, fontFamily: CHART_FONT, formatter: "{value}%" },
          },
          yAxis: {
            type: "category",
            data: withBurial.map((a) => a.name),
            axisLine: { lineStyle: { color: c.border } },
            axisTick: { show: false },
            axisLabel: { color: c.textPrimary, fontSize: 11, fontWeight: 500, fontFamily: CHART_FONT },
          },
          series: [
            {
              name: "Burial (%)",
              type: "bar",
              barMaxWidth: 22,
              data: withBurial.map((a) => {
                const rgb = toneRgb((a.burialPct as number) >= 60 ? "pass" : "warn", isDark);
                return {
                  value: a.burialPct as number,
                  itemStyle: {
                    color: horizontalBarGradient(rgb, isDark),
                    borderRadius: [0, 5, 5, 0],
                  },
                };
              }),
              label: { show: true, position: "right", formatter: "{c}%", color: c.textSecondary, fontSize: 11, fontWeight: 600, fontFamily: CHART_FONT },
            },
            {
              type: "line",
              silent: true,
              showSymbol: false,
              tooltip: { show: false },
              data: [],
              z: 0,
              markArea: {
                silent: true,
                itemStyle: { color: passZone },
                data: [[{ xAxis: 60 }, { xAxis: Infinity }]] as never,
              },
              markLine: {
                animation: false,
                symbol: ["none", "none"],
                silent: true,
                lineStyle: editorialThresholdLine(c.warn, 0.78),
                data: [
                  {
                    xAxis: 60,
                    label: editorialThresholdLabel(theme, c.warn, {
                      formatter: "Seuil 60%",
                      position: "end",
                      distance: 4,
                      borderColor: warnBorder,
                    }),
                  },
                ] as never,
              },
            },
          ],
        },
      };
    }
    if (stage.breakdown.length > 0) {
      return {
        title: "BoltzGen — Sélection des squelettes",
        subtitle: "Répartition entre squelettes retenus et écartés au filtrage géométrique",
        emptyMessage: "En attente du bilan BoltzGen…",
        option: {
          animationDuration: 260,
          backgroundColor: "transparent",
          grid: { top: 20, right: 42, bottom: 32, left: 190 },
          tooltip: { ...baseTooltip, trigger: "axis", axisPointer: shadowPointer },
          xAxis: {
            type: "value",
            splitLine: editorialSplitLine(theme),
            axisLabel: { color: c.textMuted, fontSize: 10.5, fontWeight: 500, fontFamily: CHART_FONT },
          },
          yAxis: {
            type: "category",
            data: stage.breakdown.map((b) => b.label),
            axisLine: { lineStyle: { color: c.border } },
            axisTick: { show: false },
            axisLabel: { color: c.textPrimary, fontSize: 11, fontWeight: 500, fontFamily: CHART_FONT },
          },
          series: [
            {
              type: "bar",
              barMaxWidth: 22,
              data: stage.breakdown.map((b) => ({
                value: b.count,
                itemStyle: {
                  color: horizontalBarGradient(toneRgb(b.tone, isDark), isDark),
                  borderRadius: [0, 5, 5, 0],
                },
              })),
              label: { show: true, position: "right", color: c.textSecondary, fontSize: 11, fontWeight: 600, fontFamily: CHART_FONT },
            },
          ],
        },
      };
    }
    return {
      title: "BoltzGen — Squelettes 3D",
      subtitle: "Diffusion de squelettes tout-atome autour du motif et du ligand",
      emptyMessage: "Le graphique apparaîtra dès les premiers squelettes validés par BoltzGen.",
      option: null,
    };
  }

  // 2. LigandMPNN — Sequences per scaffold / generation volume
  if (stage.id === "ligandmpnn") {
    const items = stage.artifacts.filter((a) => a.seqCount != null);
    if (items.length > 0) {
      const accentRgb = toneRgb("accent", isDark);
      return {
        title: "LigandMPNN — Séquences générées par squelette",
        subtitle: "Volume d’inverse folding conçu avant le pré-filtrage biophysique",
        emptyMessage: "En attente des séquences LigandMPNN…",
        option: {
          animationDuration: 260,
          backgroundColor: "transparent",
          grid: { top: 20, right: 48, bottom: 38, left: 120 },
          tooltip: { ...baseTooltip, trigger: "axis", axisPointer: shadowPointer },
          xAxis: {
            type: "value",
            name: "Séquences",
            nameLocation: "middle",
            nameGap: 24,
            nameTextStyle: { color: c.textSecondary, fontSize: 11, fontFamily: CHART_FONT },
            splitLine: editorialSplitLine(theme),
            axisLabel: { color: c.textMuted, fontSize: 10.5, fontWeight: 500, fontFamily: CHART_FONT },
          },
          yAxis: {
            type: "category",
            data: items.map((a) => a.name),
            axisLine: { lineStyle: { color: c.border } },
            axisTick: { show: false },
            axisLabel: { color: c.textPrimary, fontSize: 11, fontWeight: 500, fontFamily: CHART_FONT },
          },
          series: [
            {
              name: "Séquences",
              type: "bar",
              barMaxWidth: 22,
              data: items.map((a) => ({
                value: a.seqCount as number,
                itemStyle: {
                  color: horizontalBarGradient(accentRgb, isDark),
                  borderRadius: [0, 5, 5, 0],
                },
              })),
              label: { show: true, position: "right", formatter: "{c} séq.", color: c.textSecondary, fontSize: 11, fontWeight: 600, fontFamily: CHART_FONT },
            },
          ],
        },
      };
    }
    return {
      title: "LigandMPNN — Séquences",
      subtitle: "Design de séquences sensibles au ligand et au métal",
      emptyMessage: "En attente de la génération des séquences LigandMPNN.",
      option: null,
    };
  }

  // 3. Pre-Filter — Horizontal Rejection & Promotion Breakdown Chart
  if (stage.id === "prefilter") {
    if (stage.breakdown.length > 0) {
      const rev = [...stage.breakdown].reverse();
      return {
        title: "Smart Pre-Filter — Répartition & causes de rejet CPU",
        subtitle: "Séquences promues en 3D, mises en réserve ou écartées (solubilité, liabilités, Cys)",
        emptyMessage: "En attente du bilan Pre-Filter…",
        option: {
          animationDuration: 260,
          backgroundColor: "transparent",
          grid: { top: 20, right: 44, bottom: 36, left: 185 },
          tooltip: { ...baseTooltip, trigger: "axis", axisPointer: shadowPointer },
          xAxis: {
            type: "value",
            name: "Nombre de séquences",
            nameLocation: "middle",
            nameGap: 24,
            nameTextStyle: { color: c.textSecondary, fontSize: 11, fontFamily: CHART_FONT },
            splitLine: editorialSplitLine(theme),
            axisLabel: { color: c.textMuted, fontSize: 10.5, fontWeight: 500, fontFamily: CHART_FONT },
          },
          yAxis: {
            type: "category",
            data: rev.map((b) => b.label),
            axisLine: { lineStyle: { color: c.border } },
            axisTick: { show: false },
            axisLabel: { color: c.textPrimary, fontSize: 11, fontWeight: 500, fontFamily: CHART_FONT },
          },
          series: [
            {
              name: "Séquences",
              type: "bar",
              barMaxWidth: 20,
              data: rev.map((b) => ({
                value: b.count,
                itemStyle: {
                  color: horizontalBarGradient(toneRgb(b.tone, isDark), isDark),
                  borderRadius: [0, 5, 5, 0],
                },
              })),
              label: { show: true, position: "right", formatter: "{c}", color: c.textSecondary, fontSize: 11, fontWeight: 600, fontFamily: CHART_FONT },
            },
          ],
        },
      };
    }
    return {
      title: "Smart Pre-Filter — Criblage CPU",
      subtitle: "Répartition des séquences qualifiées et motifs d’élimination",
      emptyMessage: "En attente des résultats du Smart Pre-Filter.",
      option: null,
    };
  }

  // 4. Chai-1 Express — pLDDT Express Bar Chart vs Cutoff 75
  if (stage.id === "chai_express") {
    const items = stage.artifacts.filter((a) => a.plddt != null);
    if (items.length > 0) {
      return {
        title: "Chai-1 Express — Criblage rapide (pLDDT)",
        subtitle: "Candidats promus vers Chai-1 Haute Précision vs écartés (seuil 75)",
        emptyMessage: "En attente du criblage Chai-1 Express…",
        option: {
          animationDuration: 260,
          backgroundColor: "transparent",
          grid: { top: 30, right: 38, bottom: 38, left: 145 },
          tooltip: { ...baseTooltip, trigger: "axis", axisPointer: shadowPointer },
          xAxis: {
            type: "value",
            name: "pLDDT Express",
            nameLocation: "middle",
            nameGap: 24,
            min: 50,
            max: 100,
            nameTextStyle: { color: c.textSecondary, fontSize: 11, fontFamily: CHART_FONT },
            splitLine: editorialSplitLine(theme),
            axisLabel: { color: c.textMuted, fontSize: 10.5, fontWeight: 500, fontFamily: CHART_FONT },
          },
          yAxis: {
            type: "category",
            data: items.map((a) => a.name),
            axisLine: { lineStyle: { color: c.border } },
            axisTick: { show: false },
            axisLabel: { color: c.textPrimary, fontSize: 11, fontWeight: 500, fontFamily: CHART_FONT },
          },
          series: [
            {
              name: "pLDDT Express",
              type: "bar",
              barMaxWidth: 20,
              data: items.map((a) => ({
                value: a.plddt as number,
                itemStyle: {
                  color: horizontalBarGradient(toneRgb(a.tone, isDark), isDark),
                  borderRadius: [0, 5, 5, 0],
                },
              })),
              label: { show: true, position: "right", color: c.textSecondary, fontSize: 11, fontWeight: 600, fontFamily: CHART_FONT },
            },
            {
              type: "line",
              silent: true,
              showSymbol: false,
              tooltip: { show: false },
              data: [],
              z: 0,
              markArea: {
                silent: true,
                itemStyle: { color: passZone },
                data: [[{ xAxis: 75 }, { xAxis: Infinity }]] as never,
              },
              markLine: {
                animation: false,
                symbol: ["none", "none"],
                silent: true,
                lineStyle: editorialThresholdLine(c.warn, 0.78),
                data: [
                  {
                    xAxis: 75,
                    label: editorialThresholdLabel(theme, c.warn, {
                      formatter: "Seuil 75",
                      position: "end",
                      distance: 4,
                      borderColor: warnBorder,
                    }),
                  },
                ] as never,
              },
            },
          ],
        },
      };
    }
    return {
      title: "Chai-1 Express — Criblage rapide",
      subtitle: "Sélection des Top-K candidats avant la passe Haute Précision",
      emptyMessage: "En attente des scores Chai-1 Express.",
      option: null,
    };
  }

  // 5 & 6. Chai-1 HQ & Auto-Refine — Stage-scoped pLDDT vs mRMSD scatter
  if (stage.id === "chai_hq" || stage.id === "auto_refine") {
    return {
      title: `${stage.shortLabel} — Qualité 3D (pLDDT vs mRMSD)`,
      subtitle: "Zone idéale en bas à droite : pLDDT ≥ 85 et mRMSD ≤ 1.5 Å",
      emptyMessage: `En attente des repliements 3D de l’étape ${stage.shortLabel}.`,
      option: buildPlddtMrmsdScatter(stage.stageCandidates, c, theme),
    };
  }

  // 7 & 8. Allostery & Switch Design — Switch vs ΔPhoto scatter
  if (stage.id === "allostery" || stage.id === "switch_design") {
    const pts = stage.stageCandidates.filter((p) => p.switchScore !== null);
    const hasDeltaPhoto = pts.some((p) => p.deltaPhoto !== null);
    if (pts.length > 0 && hasDeltaPhoto) {
      return {
        title: `${stage.shortLabel} — Contraste Allostérique (Switch vs ΔPhoto)`,
        subtitle: "Performance ON/OFF Holo vs Apo (seuil Switch ≥ 20)",
        emptyMessage: "En attente des scores allostériques…",
        option: {
          animationDuration: 260,
          backgroundColor: "transparent",
          grid: { top: 32, right: 28, bottom: 44, left: 58 },
          tooltip: {
            ...baseTooltip,
            trigger: "item",
            formatter: (params: unknown) => {
              const d = (params as { data?: { name?: string; value?: [number, number]; deltaBurial?: number | null } })?.data;
              if (!d?.name || !d?.value) return "";
              const col = d.value[0] >= 20 ? c.pass : c.warn;
              return `<div style="min-width:190px;font-variant-numeric:tabular-nums">
                <div style="display:flex;align-items:center;gap:6px;font-weight:600;font-size:11.5px;margin-bottom:5px">
                  <span style="width:7px;height:7px;border-radius:99px;background:${col};box-shadow:0 0 7px ${col}"></span>
                  ${d.name}
                </div>
                <div style="display:flex;justify-content:space-between;gap:14px;font-size:11.5px">
                  <span style="color:${c.textMuted}">Switch · ΔPhoto</span>
                  <span><strong>${d.value[0].toFixed(1)}</strong> · <strong>${d.value[1] >= 0 ? "+" : ""}${d.value[1].toFixed(1)}</strong></span>
                </div>
                ${d.deltaBurial != null ? `<div style="color:${c.textMuted};font-size:10.5px;margin-top:4px;padding-top:4px;border-top:1px solid ${c.border}">ΔBurial : +${d.deltaBurial.toFixed(1)}%</div>` : ""}
              </div>`;
            },
          },
          xAxis: {
            type: "value",
            name: "Score Switch (/100)",
            nameLocation: "middle",
            nameGap: 28,
            min: 0,
            max: 65,
            nameTextStyle: { color: c.textSecondary, fontSize: 11, fontWeight: 500, fontFamily: CHART_FONT },
            axisLine: { lineStyle: { color: c.border } },
            axisTick: { show: false },
            splitLine: editorialSplitLine(theme),
            axisLabel: { color: c.textMuted, fontSize: 10.5, fontWeight: 500, margin: 8, fontFamily: CHART_FONT },
          },
          yAxis: {
            type: "value",
            name: "ΔPhoto (ON − OFF)",
            nameLocation: "middle",
            nameGap: 42,
            nameTextStyle: { color: c.textSecondary, fontSize: 11, fontWeight: 500, fontFamily: CHART_FONT },
            axisLine: { show: false },
            axisTick: { show: false },
            splitLine: editorialSplitLine(theme),
            axisLabel: { color: c.textMuted, fontSize: 10.5, fontWeight: 500, margin: 8, fontFamily: CHART_FONT },
          },
          series: [
            {
              name: "Candidats",
              type: "scatter",
              symbolSize: 12.5,
              data: pts.map((p) => {
                const ok = (p.switchScore as number) >= 20;
                return {
                  value: [p.switchScore as number, p.deltaPhoto ?? 0],
                  name: p.variantName,
                  deltaBurial: p.deltaBurial,
                  itemStyle: {
                    color: ok ? c.pass : c.warn,
                    borderColor: c.bgSurface,
                    borderWidth: 2,
                    shadowColor: `rgba(${toneRgb(ok ? "pass" : "warn", isDark)}, ${isDark ? 0.5 : 0.25})`,
                    shadowBlur: 9,
                  },
                };
              }),
              label: { show: true, position: "top", distance: 6, formatter: "{b}", color: c.textSecondary, fontSize: 10, fontFamily: CHART_FONT },
              markArea: {
                silent: true,
                itemStyle: { color: passZone },
                data: [[{ xAxis: 20, yAxis: 0 }, { xAxis: Infinity, yAxis: Infinity }]] as never,
              },
              markLine: {
                animation: false,
                symbol: ["none", "none"],
                silent: true,
                lineStyle: editorialThresholdLine(c.warn, 0.75),
                data: [
                  {
                    xAxis: 20,
                    label: editorialThresholdLabel(theme, c.warn, {
                      formatter: "Switch ≥ 20",
                      position: "end",
                      distance: 4,
                      borderColor: warnBorder,
                    }),
                  },
                  {
                    yAxis: 0,
                    lineStyle: editorialThresholdLine(c.textMuted, 0.45),
                    label: editorialThresholdLabel(theme, c.textSecondary, {
                      formatter: "ΔPhoto 0",
                      position: "insideEndTop",
                      distance: [6, 4],
                    }),
                  },
                ] as never,
              },
            },
          ],
        },
      };
    }
    return {
      title: `${stage.shortLabel} — Contraste ON/OFF`,
      subtitle: "Différence Holo (avec ion) vs Apo (sans ion)",
      emptyMessage: `En attente des évaluations ${stage.shortLabel}.`,
      option: null,
    };
  }

  // 9 & 10. Boltz-2 & Maturation — P(bind) vs LigΔ (Å) scatter
  if (stage.id === "boltz2" || stage.id === "maturation") {
    const pts = stage.stageCandidates.filter((p) => p.bindProb !== null && p.ligShift !== null);
    if (pts.length > 0) {
      return {
        title: `${stage.shortLabel} — Affinité P(bind) vs Stabilité Pose LigΔ`,
        subtitle: "Zone idéale en bas à droite : P(bind) ≥ 0.45 et LigΔ ≤ 2.0 Å",
        emptyMessage: "En attente des prédictions Boltz-2…",
        option: {
          animationDuration: 260,
          backgroundColor: "transparent",
          grid: { top: 32, right: 28, bottom: 44, left: 58 },
          tooltip: {
            ...baseTooltip,
            trigger: "item",
            formatter: (params: unknown) => {
              const d = (params as { data?: { name?: string; value?: [number, number]; kd?: number | null; dg?: number | null } })?.data;
              if (!d?.name || !d?.value) return "";
              const ok = d.value[0] >= 0.45 && d.value[1] <= 2.0;
              const col = ok ? c.pass : c.accent;
              const extras: string[] = [];
              if (d.kd != null) extras.push(`Kd ${d.kd.toFixed(2)} µM`);
              if (d.dg != null) extras.push(`ΔG ${d.dg.toFixed(2)} kcal/mol`);
              return `<div style="min-width:190px;font-variant-numeric:tabular-nums">
                <div style="display:flex;align-items:center;gap:6px;font-weight:600;font-size:11.5px;margin-bottom:5px">
                  <span style="width:7px;height:7px;border-radius:99px;background:${col};box-shadow:0 0 7px ${col}"></span>
                  ${d.name}
                </div>
                <div style="display:flex;justify-content:space-between;gap:14px;font-size:11.5px">
                  <span style="color:${c.textMuted}">P(bind) · LigΔ</span>
                  <span><strong>${d.value[0].toFixed(2)}</strong> · <strong>${d.value[1].toFixed(2)} Å</strong></span>
                </div>
                ${extras.length ? `<div style="color:${c.textMuted};font-size:10.5px;margin-top:4px;padding-top:4px;border-top:1px solid ${c.border}">${extras.join(" · ")}</div>` : ""}
              </div>`;
            },
          },
          xAxis: {
            type: "value",
            name: "P(bind)",
            nameLocation: "middle",
            nameGap: 28,
            min: 0,
            max: 1,
            nameTextStyle: { color: c.textSecondary, fontSize: 11, fontWeight: 500, fontFamily: CHART_FONT },
            axisLine: { lineStyle: { color: c.border } },
            axisTick: { show: false },
            splitLine: editorialSplitLine(theme),
            axisLabel: { color: c.textMuted, fontSize: 10.5, fontWeight: 500, margin: 8, fontFamily: CHART_FONT },
          },
          yAxis: {
            type: "value",
            name: "LigΔ (Å)",
            nameLocation: "middle",
            nameGap: 42,
            min: 0,
            max: 3.0,
            nameTextStyle: { color: c.textSecondary, fontSize: 11, fontWeight: 500, fontFamily: CHART_FONT },
            axisLine: { show: false },
            axisTick: { show: false },
            splitLine: editorialSplitLine(theme),
            axisLabel: { color: c.textMuted, fontSize: 10.5, fontWeight: 500, margin: 8, fontFamily: CHART_FONT },
          },
          series: [
            {
              name: "Boltz-2",
              type: "scatter",
              symbolSize: 12.5,
              data: pts.map((p) => {
                const ok = (p.bindProb as number) >= 0.45 && (p.ligShift as number) <= 2.0;
                return {
                  value: [p.bindProb as number, p.ligShift as number],
                  name: p.variantName,
                  kd: p.kdUm,
                  dg: p.deltaG,
                  itemStyle: {
                    color: ok ? c.pass : c.accent,
                    borderColor: c.bgSurface,
                    borderWidth: 2,
                    shadowColor: `rgba(${toneRgb(ok ? "pass" : "accent", isDark)}, ${isDark ? 0.5 : 0.25})`,
                    shadowBlur: 9,
                  },
                };
              }),
              label: { show: true, position: "top", distance: 6, formatter: "{b}", color: c.textSecondary, fontSize: 10, fontFamily: CHART_FONT },
              markArea: {
                silent: true,
                itemStyle: { color: passZone },
                data: [[{ xAxis: 0.45, yAxis: -Infinity }, { xAxis: Infinity, yAxis: 2.0 }]] as never,
              },
              markLine: {
                animation: false,
                symbol: ["none", "none"],
                silent: true,
                lineStyle: editorialThresholdLine(c.warn, 0.75),
                data: [
                  {
                    xAxis: 0.45,
                    label: editorialThresholdLabel(theme, c.warn, {
                      formatter: "P(bind) ≥ 0.45",
                      position: "end",
                      distance: 4,
                      borderColor: warnBorder,
                    }),
                  },
                  {
                    yAxis: 2.0,
                    label: editorialThresholdLabel(theme, c.warn, {
                      formatter: "LigΔ ≤ 2.0 Å",
                      position: "insideEndTop",
                      distance: [6, 4],
                      borderColor: warnBorder,
                    }),
                  },
                ] as never,
              },
            },
          ],
        },
      };
    }
    return {
      title: `${stage.shortLabel} — Affinité & Consensus`,
      subtitle: "Probabilité de liaison P(bind) et dérive de pose ligand LigΔ",
      emptyMessage: `En attente des scores ${stage.shortLabel}.`,
      option: null,
    };
  }

  // 11. MD & Reporting — Grouped Bar Chart Holo Lig vs Apo Lig (Å)
  const mdPts = stage.stageCandidates.filter((p) => p.mdHoloLig !== null);
  if (mdPts.length > 0) {
    const passRgb = toneRgb("pass", isDark);
    const accentRgb = toneRgb("accent", isDark);
    return {
      title: "OpenMM MD 310 K — Stabilité Holo (ON) vs Libération Apo (OFF)",
      subtitle: "Un bon biosenseur garde le ligand ≤ 2.5 Å en Holo et le relâche (> 3.0 Å) en Apo",
      emptyMessage: "En attente des trajectoires OpenMM MD…",
      option: {
        animationDuration: 260,
        backgroundColor: "transparent",
        grid: { top: 38, right: 24, bottom: 42, left: 54 },
        tooltip: { ...baseTooltip, trigger: "axis", axisPointer: shadowPointer },
        legend: {
          top: 0,
          right: 12,
          textStyle: { color: c.textSecondary, fontSize: 11, fontFamily: CHART_FONT },
          itemWidth: 10,
          itemHeight: 8,
          icon: "roundRect",
        },
        xAxis: {
          type: "category",
          data: mdPts.map((p) => p.variantName),
          axisLine: { lineStyle: { color: c.border } },
          axisTick: { show: false },
          axisLabel: { color: c.textPrimary, fontSize: 11, fontWeight: 500, margin: 10, fontFamily: CHART_FONT },
        },
        yAxis: {
          type: "value",
          name: "RMSD Ligand (Å)",
          nameLocation: "middle",
          nameGap: 38,
          min: 0,
          nameTextStyle: { color: c.textSecondary, fontSize: 11, fontWeight: 500, fontFamily: CHART_FONT },
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: editorialSplitLine(theme),
          axisLabel: { color: c.textMuted, fontSize: 10.5, fontWeight: 500, margin: 8, fontFamily: CHART_FONT },
        },
        series: [
          {
            name: "Holo (ON · cible présente)",
            type: "bar",
            barMaxWidth: 26,
            data: mdPts.map((p) => p.mdHoloLig as number),
            itemStyle: {
              color: verticalBarGradient(passRgb, isDark),
              borderRadius: [5, 5, 0, 0],
            },
            label: { show: true, position: "top", formatter: "{c} Å", color: c.textPrimary, fontSize: 10.5, fontWeight: 600, fontFamily: CHART_FONT },
          },
          {
            name: "Apo (OFF · sans cible)",
            type: "bar",
            barMaxWidth: 26,
            data: mdPts.map((p) => p.mdApoLig ?? 0),
            itemStyle: {
              color: verticalBarGradient(accentRgb, isDark),
              borderRadius: [5, 5, 0, 0],
            },
            label: { show: true, position: "top", formatter: "{c} Å", color: c.textSecondary, fontSize: 10.5, fontWeight: 500, fontFamily: CHART_FONT },
          },
          {
            type: "line",
            silent: true,
            showSymbol: false,
            tooltip: { show: false },
            data: [],
            z: 0,
            markArea: {
              silent: true,
              itemStyle: { color: passZone },
              data: [[{ yAxis: -Infinity }, { yAxis: 2.5 }]] as never,
            },
            markLine: {
              animation: false,
              symbol: ["none", "none"],
              silent: true,
              data: [
                {
                  yAxis: 2.5,
                  lineStyle: editorialThresholdLine(c.warn, 0.78),
                  label: editorialThresholdLabel(theme, c.warn, {
                    formatter: "Holo ≤ 2.5 Å",
                    position: "insideEndBottom",
                    distance: [6, 4],
                    borderColor: warnBorder,
                  }),
                },
                {
                  yAxis: 3.0,
                  lineStyle: editorialThresholdLine(c.pass, 0.72),
                  label: editorialThresholdLabel(theme, c.pass, {
                    formatter: "Apo > 3.0 Å",
                    position: "insideEndTop",
                    distance: [6, 4],
                    borderColor: passBorder,
                  }),
                },
              ] as never,
            },
          },
        ],
      },
    };
  }

  if (!telemetry.mdExecuted && telemetry.candidates.length > 0) {
    return {
      title: "Rapport final — Synthèse pLDDT vs mRMSD",
      subtitle: "Aucune simulation MD 310 K sur ce run — vue consolidée des candidats exportés",
      emptyMessage: "Aucun candidat structuré dans le rapport final.",
      option: buildPlddtMrmsdScatter(telemetry.candidates, c, theme),
    };
  }

  return {
    title: "OpenMM MD 310 K — Dynamique Moléculaire",
    subtitle: "Comparaison de stabilité du fluorophore entre états Holo et Apo",
    emptyMessage: "Les courbes et barres MD apparaîtront dès la fin de la première simulation OpenMM.",
    option: null,
  };
}

function isValue2DOption(opt: echarts.EChartsOption | null): boolean {
  if (!opt) return false;
  const xType = Array.isArray(opt.xAxis)
    ? opt.xAxis[0]?.type
    : (opt.xAxis as { type?: string } | undefined)?.type;
  const yType = Array.isArray(opt.yAxis)
    ? opt.yAxis[0]?.type
    : (opt.yAxis as { type?: string } | undefined)?.type;
  return xType === "value" && yType === "value";
}

function decorateAxisTicks(axis: unknown): unknown {
  if (!axis) return axis;
  const patchOne = (ax: Record<string, unknown>) => {
    if (ax.type !== "value") return ax;
    const prevLabel = (ax.axisLabel as Record<string, unknown> | undefined) ?? {};
    if (prevLabel.formatter) return { ...ax, axisLabel: { hideOverlap: true, ...prevLabel } };
    return {
      ...ax,
      axisLabel: {
        hideOverlap: true,
        ...prevLabel,
        formatter: formatEditorialAxisTick,
      },
    };
  };
  return Array.isArray(axis)
    ? axis.map((a) => patchOne(a as Record<string, unknown>))
    : patchOne(axis as Record<string, unknown>);
}

function decorateWithZoom(
  opt: echarts.EChartsOption,
  value2d: boolean,
  ranges: ZoomState2D,
): echarts.EChartsOption {
  const xAxis = decorateAxisTicks(opt.xAxis) as echarts.EChartsOption["xAxis"];
  const yAxis = decorateAxisTicks(opt.yAxis) as echarts.EChartsOption["yAxis"];
  if (value2d) {
    const seriesList = Array.isArray(opt.series)
      ? opt.series.map((s) => ({ ...s, clip: true }))
      : opt.series;
    return { ...opt, xAxis, yAxis, series: seriesList };
  }
  return {
    ...opt,
    xAxis,
    yAxis,
    dataZoom: [
      {
        id: "zoom-x",
        type: "inside",
        xAxisIndex: 0,
        filterMode: "none",
        start: ranges.x[0],
        end: ranges.x[1],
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
        start: ranges.y[0],
        end: ranges.y[1],
        zoomLock: true,
        zoomOnMouseWheel: false,
        moveOnMouseMove: true,
        moveOnMouseWheel: false,
        preventDefaultMouseMove: false,
      },
    ],
  };
}

export function LiveRunProgressChart({ stage, telemetry }: LiveRunProgressChartProps) {
  const theme = useStudioStore((s) => s.theme);
  const [showGlobal, setShowGlobal] = useState(false);
  const [isZoomed, setIsZoomed] = useState(false);
  const elRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const viewBoundsRef = useRef<ValueBounds2D | null>(null);
  const baseBoundsRef = useRef<ValueBounds2D | null>(null);
  const zoomRangesRef = useRef<ZoomState2D>({ x: [0, 100], y: [0, 100] });

  const spec = useMemo(() => {
    const c = readThemeColors();
    return buildStageChartSpec(stage, telemetry, showGlobal, c, theme);
  }, [stage, telemetry, showGlobal, theme]);

  const value2d = useMemo(() => isValue2DOption(spec.option), [spec.option]);

  // Only re-apply ECharts option when the actual plotted data, stage, mode, or theme changes
  // (prevents 1s polling ticks on elapsed_sec from resetting/re-animating the chart!)
  const dataKey = useMemo(() => {
    const scopeKey = showGlobal
      ? telemetry.candidates.map((p) => `${p.variantName}:${p.plddt}:${p.mrmsd}:${p.status}`).join("|")
      : [
          stage.artifacts.map((a) => `${a.name}:${a.burialPct}:${a.plddt}:${a.seqCount}:${a.tone}`).join("|"),
          stage.breakdown.map((b) => `${b.label}:${b.count}:${b.tone}`).join("|"),
          stage.stageCandidates
            .map((p) => `${p.variantName}:${p.plddt}:${p.mrmsd}:${p.switchScore}:${p.deltaPhoto}:${p.bindProb}:${p.ligShift}:${p.mdHoloLig}:${p.mdApoLig}:${p.status}`)
            .join("|"),
        ].join("#");
    return `${theme}::${showGlobal ? "global" : stage.id}::${scopeKey}`;
  }, [theme, showGlobal, stage.id, stage.artifacts, stage.breakdown, stage.stageCandidates, telemetry.candidates]);

  const hasChart = spec.option !== null;
  const specRef = useRef(spec);
  specRef.current = spec;
  const value2dRef = useRef(value2d);
  value2dRef.current = value2d;

  const applyViewBounds = useCallback((next: ValueBounds2D | null) => {
    viewBoundsRef.current = next;
    setIsZoomed(next !== null);
    const chart = chartRef.current;
    if (!chart) return;
    if (!next) {
      if (specRef.current.option) {
        chart.setOption(
          decorateWithZoom(specRef.current.option, true, zoomRangesRef.current),
          { notMerge: true },
        );
      }
      return;
    }
    chart.setOption({
      animation: false,
      xAxis: { min: next.xMin, max: next.xMax },
      yAxis: { min: next.yMin, max: next.yMax },
    });
  }, []);

  // Reset zoom cleanly when switching stage or toggling Nuage 3D global
  useEffect(() => {
    viewBoundsRef.current = null;
    baseBoundsRef.current = null;
    zoomRangesRef.current = { x: [0, 100], y: [0, 100] };
    setIsZoomed(false);
  }, [stage.id, showGlobal]);

  useEffect(() => {
    const el = elRef.current;
    if (!el || !hasChart) return;

    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    chartRef.current = chart;
    if (specRef.current.option) {
      chart.setOption(
        decorateWithZoom(specRef.current.option, value2dRef.current, zoomRangesRef.current),
        { notMerge: true },
      );
    }

    const handleDataZoom = () => {
      if (value2dRef.current) return;
      const opt = chart.getOption() as {
        dataZoom?: Array<{ id?: string; start?: number; end?: number }>;
      };
      const dzList = opt?.dataZoom ?? [];
      const zx = dzList.find((d) => d.id === "zoom-x") ?? dzList[0];
      const zy = dzList.find((d) => d.id === "zoom-y") ?? dzList[1];
      const next: ZoomState2D = {
        x: [zx?.start ?? 0, zx?.end ?? 100],
        y: [zy?.start ?? 0, zy?.end ?? 100],
      };
      zoomRangesRef.current = next;
      setIsZoomed(isRangeZoomed(next.x) || isRangeZoomed(next.y));
    };
    chart.on("datazoom", handleDataZoom);

    const detachZoom = value2d
      ? attachValueAxisZoomPan({
          el,
          chart,
          getBounds: () => viewBoundsRef.current,
          getBaseBounds: () => baseBoundsRef.current,
          setBaseBounds: (base) => {
            baseBoundsRef.current = base;
          },
          applyBounds: applyViewBounds,
          isPanDisabled: () => false,
        })
      : attachCtrlWheelZoom({
          el,
          chart,
          axes: "xy",
          getRanges: () => zoomRangesRef.current,
          setRanges: (next) => {
            zoomRangesRef.current = next;
            setIsZoomed(isRangeZoomed(next.x) || isRangeZoomed(next.y));
          },
        });

    let rafId = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => chartRef.current?.resize());
    });
    ro.observe(el);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      detachZoom();
      chart.off("datazoom", handleDataZoom);
      chart.dispose();
      chartRef.current = null;
    };
  }, [hasChart, value2d, applyViewBounds]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !specRef.current.option) return;
    const opt = decorateWithZoom(specRef.current.option, value2dRef.current, zoomRangesRef.current);
    chart.setOption(opt, { notMerge: true });
    if (value2dRef.current && viewBoundsRef.current) {
      const b = viewBoundsRef.current;
      chart.setOption({
        animation: false,
        xAxis: { min: b.xMin, max: b.xMax },
        yAxis: { min: b.yMin, max: b.yMax },
      });
    }
  }, [dataKey]);

  const handleStepZoom = (scale: number) => {
    const chart = chartRef.current;
    const el = elRef.current;
    if (!chart || !el) return;
    if (value2dRef.current) {
      const rect = el.getBoundingClientRect();
      const grid = getChartGridRect(chart, rect.width, rect.height);
      const rendered = readRenderedValueBounds(chart, grid);
      if (!rendered) return;
      const current = viewBoundsRef.current ?? rendered;
      let base = baseBoundsRef.current;
      if (!base) {
        base = rendered;
        baseBoundsRef.current = base;
      }
      const pivotX = (current.xMin + current.xMax) / 2;
      const pivotY = (current.yMin + current.yMax) / 2;
      const next = computeValueZoomBounds(current, base, scale, pivotX, pivotY);
      if (next === null) baseBoundsRef.current = null;
      applyViewBounds(next);
      return;
    }
    stepChartZoom(
      chart,
      "xy",
      scale,
      () => zoomRangesRef.current,
      (next) => {
        zoomRangesRef.current = next;
        setIsZoomed(isRangeZoomed(next.x) || isRangeZoomed(next.y));
      },
    );
  };

  const handleResetZoom = () => {
    if (value2dRef.current) {
      baseBoundsRef.current = null;
      applyViewBounds(null);
      return;
    }
    zoomRangesRef.current = { x: [0, 100], y: [0, 100] };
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
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-[var(--font-display)] truncate text-[15px] font-semibold leading-snug tracking-[-0.015em] text-[var(--text-primary)]">
            {spec.title}
          </h3>
          <p className="mt-0.5 truncate text-[12.5px] leading-snug text-[var(--text-secondary)]">{spec.subtitle}</p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {hasChart && (
            <ChartZoomControls
              isZoomed={isZoomed}
              onZoomIn={() => handleStepZoom(0.75)}
              onZoomOut={() => handleStepZoom(1.333)}
              onReset={handleResetZoom}
            />
          )}
          {telemetry.candidates.length > 0 && (
            <div className="seg-track shrink-0">
              <button
                type="button"
                data-active={!showGlobal}
                onClick={() => setShowGlobal(false)}
                className="seg-item h-7 px-2.5 text-[12px]"
              >
                {stage.shortLabel}
              </button>
              <button
                type="button"
                data-active={showGlobal}
                onClick={() => setShowGlobal(true)}
                className="seg-item h-7 px-2.5 text-[12px]"
              >
                Nuage 3D global
              </button>
            </div>
          )}
        </div>
      </div>

      {hasChart ? (
        <div
          key="live-chart-host"
          ref={elRef}
          title="Ctrl + molette : zoomer sur le curseur · Glisser : déplacer"
          className={cn(
            "min-h-[280px] w-full flex-1",
            isZoomed && "cursor-grab active:cursor-grabbing",
          )}
          aria-label={spec.title}
        />
      ) : (
        <div
          key="live-chart-empty"
          className="flex min-h-[260px] flex-1 flex-col items-center justify-center gap-2 rounded-[12px] border border-[var(--border)]/60 bg-[var(--bg-subtle)]/30 px-6 text-center"
        >
          <div className="text-[13px] font-medium text-[var(--text-primary)]">
            Aucune donnée graphique pour {stage.shortLabel}
          </div>
          <p className="max-w-sm text-[12px] text-[var(--text-muted)]">{spec.emptyMessage}</p>
        </div>
      )}
    </div>
  );
}
