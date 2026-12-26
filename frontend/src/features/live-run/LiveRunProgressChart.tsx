import { useEffect, useMemo, useRef, useState } from "react";
import * as echarts from "echarts";
import { useStudioStore } from "@/store/useStudioStore";
import { readThemeColors } from "@/features/analytics/metrics";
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

const CHART_FONT = '"Inter Variable", "Inter", system-ui, -apple-system, sans-serif';

interface ChartSpec {
  title: string;
  subtitle: string;
  emptyMessage: string;
  option: echarts.EChartsOption | null;
}

function toneColor(tone: StageBreakdownSegment["tone"], c: ReturnType<typeof readThemeColors>): string {
  if (tone === "pass") return c.pass;
  if (tone === "accent") return c.accent;
  if (tone === "warn") return c.warn;
  if (tone === "fail") return c.fail;
  return c.textMuted;
}

function buildPlddtMrmsdScatter(
  candidates: LiveCandidateRecord[],
  c: ReturnType<typeof readThemeColors>,
): echarts.EChartsOption | null {
  const plottable = candidates.filter((p) => p.plddt !== null && p.mrmsd !== null);
  if (plottable.length === 0) return null;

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
    animationDuration: 240,
    backgroundColor: "transparent",
    grid: { top: 28, right: 24, bottom: 44, left: 56 },
    tooltip: {
      trigger: "item",
      confine: true,
      backgroundColor: c.bgSurface,
      borderColor: c.border,
      borderWidth: 1,
      padding: [8, 12],
      extraCssText: "border-radius: 10px; box-shadow: 0 10px 28px rgba(15,23,42,0.2);",
      textStyle: { color: c.textPrimary, fontSize: 12, fontFamily: CHART_FONT },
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
        const extras: string[] = [];
        if (d.iptm != null) extras.push(`ipTM ${d.iptm.toFixed(3)}`);
        if (d.photo != null) extras.push(`Photo ${d.photo.toFixed(1)}`);
        if (d.failReason) extras.push(d.failReason);
        return `<div style="font-variant-numeric:tabular-nums">
          <div style="font-weight:600;margin-bottom:4px">${d.name} <span style="color:${p.seriesName === "PASS" ? c.pass : c.fail};font-size:10.5px">${p.seriesName}</span></div>
          <div>pLDDT : <strong>${d.value[0].toFixed(1)}</strong> · mRMSD : <strong>${d.value[1].toFixed(2)} Å</strong></div>
          ${extras.length ? `<div style="color:${c.textMuted};margin-top:2px;font-size:11px">${extras.join(" · ")}</div>` : ""}
        </div>`;
      },
    },
    legend: {
      top: 0,
      right: 12,
      textStyle: { color: c.textSecondary, fontSize: 11, fontFamily: CHART_FONT },
      itemWidth: 10,
      itemHeight: 10,
    },
    xAxis: {
      type: "value",
      name: "pLDDT",
      nameLocation: "middle",
      nameGap: 28,
      min: 60,
      max: 100,
      nameTextStyle: { color: c.textSecondary, fontSize: 11.5, fontWeight: 500, fontFamily: CHART_FONT },
      axisLine: { lineStyle: { color: c.border } },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: c.border, type: "dashed", opacity: 0.5 } },
      axisLabel: { color: c.textMuted, fontSize: 11, fontFamily: CHART_FONT },
    },
    yAxis: {
      type: "value",
      name: "mRMSD (Å)",
      nameLocation: "middle",
      nameGap: 40,
      min: 0,
      scale: true,
      nameTextStyle: { color: c.textSecondary, fontSize: 11.5, fontWeight: 500, fontFamily: CHART_FONT },
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: c.border, type: "dashed", opacity: 0.5 } },
      axisLabel: { color: c.textMuted, fontSize: 11, fontFamily: CHART_FONT },
    },
    series: [
      {
        name: "FAIL",
        type: "scatter",
        symbolSize: 10,
        data: failPts,
        itemStyle: { color: c.fail, opacity: 0.8 },
        markLine: {
          animation: false,
          symbol: ["none", "none"],
          silent: true,
          lineStyle: { color: c.warn, type: "dashed", width: 1.2, opacity: 0.7 },
          data: [
            { xAxis: 85, label: { formatter: "pLDDT 85", color: c.warn, fontSize: 10, position: "insideEndTop", fontFamily: CHART_FONT } },
            { yAxis: 1.5, label: { formatter: "mRMSD 1.5 Å", color: c.warn, fontSize: 10, position: "insideEndTop", fontFamily: CHART_FONT } },
          ] as never,
        },
      },
      {
        name: "PASS",
        type: "scatter",
        symbolSize: 13,
        data: passPts,
        itemStyle: { color: c.pass, borderColor: c.bgSurface, borderWidth: 2 },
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
): ChartSpec {
  const baseTooltip = {
    confine: true,
    backgroundColor: c.bgSurface,
    borderColor: c.border,
    borderWidth: 1,
    padding: [8, 12],
    extraCssText: "border-radius: 10px; box-shadow: 0 10px 28px rgba(15,23,42,0.2);",
    textStyle: { color: c.textPrimary, fontSize: 12, fontFamily: CHART_FONT },
  };

  if (showGlobal) {
    return {
      title: "Vue globale — Qualité 3D (pLDDT vs mRMSD)",
      subtitle: "Tous les candidats validés 3D consolidés sur le run",
      emptyMessage: "Aucun candidat validé 3D reçu pour l’instant.",
      option: buildPlddtMrmsdScatter(telemetry.candidates, c),
    };
  }

  // 1. BoltzGen — Burial % per scaffold OR Retention bar chart
  if (stage.id === "boltzgen") {
    const withBurial = stage.artifacts.filter((a) => a.burialPct != null);
    if (withBurial.length > 0) {
      return {
        title: "BoltzGen — Enfouissement du ligand (Burial %)",
        subtitle: "Squelettes retenus et taux d’enfouissement de la cavité (seuil 60%)",
        emptyMessage: "En attente des squelettes générés par BoltzGen…",
        option: {
          animationDuration: 240,
          backgroundColor: "transparent",
          grid: { top: 24, right: 32, bottom: 38, left: 110 },
          tooltip: { ...baseTooltip, trigger: "axis", axisPointer: { type: "shadow" } },
          xAxis: {
            type: "value",
            name: "Burial (%)",
            nameLocation: "middle",
            nameGap: 24,
            min: 0,
            max: 100,
            nameTextStyle: { color: c.textSecondary, fontSize: 11, fontFamily: CHART_FONT },
            splitLine: { lineStyle: { color: c.border, type: "dashed", opacity: 0.5 } },
            axisLabel: { color: c.textMuted, fontSize: 11, fontFamily: CHART_FONT, formatter: "{value}%" },
          },
          yAxis: {
            type: "category",
            data: withBurial.map((a) => a.name),
            axisLine: { lineStyle: { color: c.border } },
            axisTick: { show: false },
            axisLabel: { color: c.textPrimary, fontSize: 11.5, fontFamily: CHART_FONT },
          },
          series: [
            {
              name: "Burial (%)",
              type: "bar",
              barMaxWidth: 26,
              data: withBurial.map((a) => ({
                value: a.burialPct as number,
                itemStyle: {
                  color: (a.burialPct as number) >= 60 ? c.pass : c.warn,
                  borderRadius: [0, 6, 6, 0],
                },
              })),
              label: { show: true, position: "right", formatter: "{c}%", color: c.textPrimary, fontSize: 11, fontFamily: CHART_FONT },
              markLine: {
                animation: false,
                symbol: ["none", "none"],
                silent: true,
                lineStyle: { color: c.warn, type: "dashed", width: 1.2 },
                data: [{ xAxis: 60, label: { formatter: "Seuil 60%", position: "insideEndTop", color: c.warn, fontSize: 10.5, fontFamily: CHART_FONT } }] as never,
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
          animationDuration: 240,
          backgroundColor: "transparent",
          grid: { top: 24, right: 40, bottom: 32, left: 190 },
          tooltip: { ...baseTooltip, trigger: "axis", axisPointer: { type: "shadow" } },
          xAxis: {
            type: "value",
            splitLine: { lineStyle: { color: c.border, type: "dashed", opacity: 0.5 } },
            axisLabel: { color: c.textMuted, fontSize: 11, fontFamily: CHART_FONT },
          },
          yAxis: {
            type: "category",
            data: stage.breakdown.map((b) => b.label),
            axisLine: { lineStyle: { color: c.border } },
            axisTick: { show: false },
            axisLabel: { color: c.textPrimary, fontSize: 11.5, fontFamily: CHART_FONT },
          },
          series: [
            {
              type: "bar",
              barMaxWidth: 28,
              data: stage.breakdown.map((b) => ({
                value: b.count,
                itemStyle: { color: toneColor(b.tone, c), borderRadius: [0, 6, 6, 0] },
              })),
              label: { show: true, position: "right", color: c.textPrimary, fontSize: 11, fontFamily: CHART_FONT },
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
      return {
        title: "LigandMPNN — Séquences générées par squelette",
        subtitle: "Volume d’inverse folding conçu avant le pré-filtrage biophysique",
        emptyMessage: "En attente des séquences LigandMPNN…",
        option: {
          animationDuration: 240,
          backgroundColor: "transparent",
          grid: { top: 24, right: 36, bottom: 38, left: 120 },
          tooltip: { ...baseTooltip, trigger: "axis", axisPointer: { type: "shadow" } },
          xAxis: {
            type: "value",
            name: "Séquences",
            nameLocation: "middle",
            nameGap: 24,
            nameTextStyle: { color: c.textSecondary, fontSize: 11, fontFamily: CHART_FONT },
            splitLine: { lineStyle: { color: c.border, type: "dashed", opacity: 0.5 } },
            axisLabel: { color: c.textMuted, fontSize: 11, fontFamily: CHART_FONT },
          },
          yAxis: {
            type: "category",
            data: items.map((a) => a.name),
            axisLine: { lineStyle: { color: c.border } },
            axisTick: { show: false },
            axisLabel: { color: c.textPrimary, fontSize: 11.5, fontFamily: CHART_FONT },
          },
          series: [
            {
              name: "Séquences",
              type: "bar",
              barMaxWidth: 26,
              data: items.map((a) => ({
                value: a.seqCount as number,
                itemStyle: { color: c.accent, borderRadius: [0, 6, 6, 0] },
              })),
              label: { show: true, position: "right", formatter: "{c} séq.", color: c.textPrimary, fontSize: 11, fontFamily: CHART_FONT },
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
          animationDuration: 240,
          backgroundColor: "transparent",
          grid: { top: 20, right: 44, bottom: 36, left: 185 },
          tooltip: { ...baseTooltip, trigger: "axis", axisPointer: { type: "shadow" } },
          xAxis: {
            type: "value",
            name: "Nombre de séquences",
            nameLocation: "middle",
            nameGap: 24,
            nameTextStyle: { color: c.textSecondary, fontSize: 11, fontFamily: CHART_FONT },
            splitLine: { lineStyle: { color: c.border, type: "dashed", opacity: 0.5 } },
            axisLabel: { color: c.textMuted, fontSize: 11, fontFamily: CHART_FONT },
          },
          yAxis: {
            type: "category",
            data: rev.map((b) => b.label),
            axisLine: { lineStyle: { color: c.border } },
            axisTick: { show: false },
            axisLabel: { color: c.textPrimary, fontSize: 11.5, fontFamily: CHART_FONT },
          },
          series: [
            {
              name: "Séquences",
              type: "bar",
              barMaxWidth: 24,
              data: rev.map((b) => ({
                value: b.count,
                itemStyle: { color: toneColor(b.tone, c), borderRadius: [0, 6, 6, 0] },
              })),
              label: { show: true, position: "right", formatter: "{c}", color: c.textPrimary, fontSize: 11.5, fontFamily: CHART_FONT },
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
          animationDuration: 240,
          backgroundColor: "transparent",
          grid: { top: 24, right: 36, bottom: 38, left: 145 },
          tooltip: { ...baseTooltip, trigger: "axis", axisPointer: { type: "shadow" } },
          xAxis: {
            type: "value",
            name: "pLDDT Express",
            nameLocation: "middle",
            nameGap: 24,
            min: 50,
            max: 100,
            nameTextStyle: { color: c.textSecondary, fontSize: 11, fontFamily: CHART_FONT },
            splitLine: { lineStyle: { color: c.border, type: "dashed", opacity: 0.5 } },
            axisLabel: { color: c.textMuted, fontSize: 11, fontFamily: CHART_FONT },
          },
          yAxis: {
            type: "category",
            data: items.map((a) => a.name),
            axisLine: { lineStyle: { color: c.border } },
            axisTick: { show: false },
            axisLabel: { color: c.textPrimary, fontSize: 11.5, fontFamily: CHART_FONT },
          },
          series: [
            {
              name: "pLDDT Express",
              type: "bar",
              barMaxWidth: 24,
              data: items.map((a) => ({
                value: a.plddt as number,
                itemStyle: { color: toneColor(a.tone, c), borderRadius: [0, 6, 6, 0] },
              })),
              label: { show: true, position: "right", color: c.textPrimary, fontSize: 11, fontFamily: CHART_FONT },
              markLine: {
                animation: false,
                symbol: ["none", "none"],
                silent: true,
                lineStyle: { color: c.warn, type: "dashed", width: 1.2 },
                data: [{ xAxis: 75, label: { formatter: "Seuil 75", position: "insideEndTop", color: c.warn, fontSize: 10.5, fontFamily: CHART_FONT } }] as never,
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
      option: buildPlddtMrmsdScatter(stage.stageCandidates, c),
    };
  }

  // 7 & 8. Allostery & Switch Design — Switch vs ΔPhoto scatter (or Switch bars)
  if (stage.id === "allostery" || stage.id === "switch_design") {
    const pts = stage.stageCandidates.filter((p) => p.switchScore !== null);
    const hasDeltaPhoto = pts.some((p) => p.deltaPhoto !== null);
    if (pts.length > 0 && hasDeltaPhoto) {
      return {
        title: `${stage.shortLabel} — Contraste Allostérique (Switch vs ΔPhoto)`,
        subtitle: "Performance ON/OFF Holo vs Apo (seuil Switch ≥ 20)",
        emptyMessage: "En attente des scores allostériques…",
        option: {
          animationDuration: 240,
          backgroundColor: "transparent",
          grid: { top: 28, right: 28, bottom: 44, left: 58 },
          tooltip: {
            ...baseTooltip,
            trigger: "item",
            formatter: (params: unknown) => {
              const d = (params as { data?: { name?: string; value?: [number, number]; deltaBurial?: number | null } })?.data;
              if (!d?.name || !d?.value) return "";
              return `<div style="font-variant-numeric:tabular-nums">
                <div style="font-weight:600;margin-bottom:4px">${d.name}</div>
                <div>Switch : <strong>${d.value[0].toFixed(1)} / 100</strong> · ΔPhoto : <strong>${d.value[1] >= 0 ? "+" : ""}${d.value[1].toFixed(1)}</strong></div>
                ${d.deltaBurial != null ? `<div style="color:${c.textMuted};font-size:11px;margin-top:2px">ΔBurial : +${d.deltaBurial.toFixed(1)}%</div>` : ""}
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
            nameTextStyle: { color: c.textSecondary, fontSize: 11.5, fontWeight: 500, fontFamily: CHART_FONT },
            splitLine: { lineStyle: { color: c.border, type: "dashed", opacity: 0.5 } },
            axisLabel: { color: c.textMuted, fontSize: 11, fontFamily: CHART_FONT },
          },
          yAxis: {
            type: "value",
            name: "ΔPhoto (ON − OFF)",
            nameLocation: "middle",
            nameGap: 42,
            nameTextStyle: { color: c.textSecondary, fontSize: 11.5, fontWeight: 500, fontFamily: CHART_FONT },
            splitLine: { lineStyle: { color: c.border, type: "dashed", opacity: 0.5 } },
            axisLabel: { color: c.textMuted, fontSize: 11, fontFamily: CHART_FONT },
          },
          series: [
            {
              name: "Candidats",
              type: "scatter",
              symbolSize: 14,
              data: pts.map((p) => ({
                value: [p.switchScore as number, p.deltaPhoto ?? 0],
                name: p.variantName,
                deltaBurial: p.deltaBurial,
                itemStyle: {
                  color: (p.switchScore as number) >= 20 ? c.pass : c.warn,
                  borderColor: c.bgSurface,
                  borderWidth: 2,
                },
              })),
              label: { show: true, position: "top", formatter: "{b}", color: c.textSecondary, fontSize: 10.5, fontFamily: CHART_FONT },
              markLine: {
                animation: false,
                symbol: ["none", "none"],
                silent: true,
                lineStyle: { color: c.warn, type: "dashed", width: 1.2 },
                data: [
                  { xAxis: 20, label: { formatter: "Switch 20", position: "insideEndTop", color: c.warn, fontSize: 10.5, fontFamily: CHART_FONT } },
                  { yAxis: 0, label: { formatter: "ΔPhoto 0", position: "insideEndTop", color: c.textMuted, fontSize: 10.5, fontFamily: CHART_FONT } },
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
          animationDuration: 240,
          backgroundColor: "transparent",
          grid: { top: 28, right: 28, bottom: 44, left: 58 },
          tooltip: {
            ...baseTooltip,
            trigger: "item",
            formatter: (params: unknown) => {
              const d = (params as { data?: { name?: string; value?: [number, number]; kd?: number | null; dg?: number | null } })?.data;
              if (!d?.name || !d?.value) return "";
              const extras: string[] = [];
              if (d.kd != null) extras.push(`Kd ${d.kd.toFixed(2)} µM`);
              if (d.dg != null) extras.push(`ΔG ${d.dg.toFixed(2)} kcal/mol`);
              return `<div style="font-variant-numeric:tabular-nums">
                <div style="font-weight:600;margin-bottom:4px">${d.name}</div>
                <div>P(bind) : <strong>${d.value[0].toFixed(2)}</strong> · LigΔ : <strong>${d.value[1].toFixed(2)} Å</strong></div>
                ${extras.length ? `<div style="color:${c.textMuted};font-size:11px;margin-top:2px">${extras.join(" · ")}</div>` : ""}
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
            nameTextStyle: { color: c.textSecondary, fontSize: 11.5, fontWeight: 500, fontFamily: CHART_FONT },
            splitLine: { lineStyle: { color: c.border, type: "dashed", opacity: 0.5 } },
            axisLabel: { color: c.textMuted, fontSize: 11, fontFamily: CHART_FONT },
          },
          yAxis: {
            type: "value",
            name: "LigΔ (Å)",
            nameLocation: "middle",
            nameGap: 42,
            min: 0,
            max: 3.0,
            nameTextStyle: { color: c.textSecondary, fontSize: 11.5, fontWeight: 500, fontFamily: CHART_FONT },
            splitLine: { lineStyle: { color: c.border, type: "dashed", opacity: 0.5 } },
            axisLabel: { color: c.textMuted, fontSize: 11, fontFamily: CHART_FONT },
          },
          series: [
            {
              name: "Boltz-2",
              type: "scatter",
              symbolSize: 14,
              data: pts.map((p) => ({
                value: [p.bindProb as number, p.ligShift as number],
                name: p.variantName,
                kd: p.kdUm,
                dg: p.deltaG,
                itemStyle: {
                  color: (p.bindProb as number) >= 0.45 && (p.ligShift as number) <= 2.0 ? c.pass : c.accent,
                  borderColor: c.bgSurface,
                  borderWidth: 2,
                },
              })),
              label: { show: true, position: "top", formatter: "{b}", color: c.textSecondary, fontSize: 10.5, fontFamily: CHART_FONT },
              markLine: {
                animation: false,
                symbol: ["none", "none"],
                silent: true,
                lineStyle: { color: c.warn, type: "dashed", width: 1.2 },
                data: [
                  { xAxis: 0.45, label: { formatter: "P(bind) 0.45", position: "insideEndTop", color: c.warn, fontSize: 10.5, fontFamily: CHART_FONT } },
                  { yAxis: 2.0, label: { formatter: "LigΔ 2.0 Å", position: "insideEndTop", color: c.warn, fontSize: 10.5, fontFamily: CHART_FONT } },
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
    return {
      title: "OpenMM MD 310 K — Stabilité Holo (ON) vs Libération Apo (OFF)",
      subtitle: "Un bon biosenseur garde le ligand < 2.5 Å en Holo et le relâche (> 3 Å) en Apo",
      emptyMessage: "En attente des trajectoires OpenMM MD…",
      option: {
        animationDuration: 240,
        backgroundColor: "transparent",
        grid: { top: 34, right: 24, bottom: 42, left: 56 },
        tooltip: { ...baseTooltip, trigger: "axis", axisPointer: { type: "shadow" } },
        legend: {
          top: 0,
          right: 12,
          textStyle: { color: c.textSecondary, fontSize: 11, fontFamily: CHART_FONT },
          itemWidth: 10,
          itemHeight: 10,
        },
        xAxis: {
          type: "category",
          data: mdPts.map((p) => p.variantName),
          axisLine: { lineStyle: { color: c.border } },
          axisTick: { show: false },
          axisLabel: { color: c.textPrimary, fontSize: 11.5, fontFamily: CHART_FONT },
        },
        yAxis: {
          type: "value",
          name: "RMSD Ligand (Å)",
          nameLocation: "middle",
          nameGap: 38,
          min: 0,
          nameTextStyle: { color: c.textSecondary, fontSize: 11.5, fontWeight: 500, fontFamily: CHART_FONT },
          splitLine: { lineStyle: { color: c.border, type: "dashed", opacity: 0.5 } },
          axisLabel: { color: c.textMuted, fontSize: 11, fontFamily: CHART_FONT },
        },
        series: [
          {
            name: "Holo (ON · cible présente)",
            type: "bar",
            barMaxWidth: 32,
            data: mdPts.map((p) => p.mdHoloLig as number),
            itemStyle: { color: c.pass, borderRadius: [6, 6, 0, 0] },
            label: { show: true, position: "top", formatter: "{c} Å", color: c.textPrimary, fontSize: 11, fontFamily: CHART_FONT },
            markLine: {
              animation: false,
              symbol: ["none", "none"],
              silent: true,
              data: [
                {
                  yAxis: 2.5,
                  lineStyle: { color: c.warn, type: "dashed", width: 1.3 },
                  label: {
                    formatter: "Holo ≤ 2.5 Å",
                    position: "insideEndTop",
                    color: c.warn,
                    backgroundColor: c.bgSurface,
                    padding: [2, 5],
                    borderRadius: 4,
                    fontSize: 10.5,
                    fontWeight: 600,
                    fontFamily: CHART_FONT,
                  },
                },
                {
                  yAxis: 3.0,
                  lineStyle: { color: c.pass, type: "dotted", width: 1.3 },
                  label: {
                    formatter: "Apo > 3.0 Å",
                    position: "insideStartTop",
                    color: c.pass,
                    backgroundColor: c.bgSurface,
                    padding: [2, 5],
                    borderRadius: 4,
                    fontSize: 10.5,
                    fontWeight: 600,
                    fontFamily: CHART_FONT,
                  },
                },
              ] as never,
            },
          },
          {
            name: "Apo (OFF · sans cible)",
            type: "bar",
            barMaxWidth: 32,
            data: mdPts.map((p) => p.mdApoLig ?? 0),
            itemStyle: { color: c.accent, opacity: 0.72, borderRadius: [6, 6, 0, 0] },
            label: { show: true, position: "top", formatter: "{c} Å", color: c.textSecondary, fontSize: 11, fontFamily: CHART_FONT },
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
      option: buildPlddtMrmsdScatter(telemetry.candidates, c),
    };
  }

  return {
    title: "OpenMM MD 310 K — Dynamique Moléculaire",
    subtitle: "Comparaison de stabilité du fluorophore entre états Holo et Apo",
    emptyMessage: "Les courbes et barres MD apparaîtront dès la fin de la première simulation OpenMM.",
    option: null,
  };
}

export function LiveRunProgressChart({ stage, telemetry }: LiveRunProgressChartProps) {
  const theme = useStudioStore((s) => s.theme);
  const [showGlobal, setShowGlobal] = useState(false);
  const elRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  const spec = useMemo(() => {
    const c = readThemeColors();
    return buildStageChartSpec(stage, telemetry, showGlobal, c);
  }, [stage, telemetry, showGlobal, theme]);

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

  useEffect(() => {
    const el = elRef.current;
    if (!el || !hasChart) return;

    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    chartRef.current = chart;
    if (specRef.current.option) {
      chart.setOption(specRef.current.option, { notMerge: true });
    }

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
  }, [hasChart]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !specRef.current.option) return;
    chart.setOption(specRef.current.option, { notMerge: true });
  }, [dataKey]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-[var(--font-display)] truncate text-[15px] font-semibold leading-snug tracking-[-0.015em] text-[var(--text-primary)]">
            {spec.title}
          </h3>
          <p className="mt-0.5 truncate text-[12.5px] leading-snug text-[var(--text-secondary)]">{spec.subtitle}</p>
        </div>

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

      {hasChart ? (
        <div
          key="live-chart-host"
          ref={elRef}
          className="min-h-[280px] w-full flex-1"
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
