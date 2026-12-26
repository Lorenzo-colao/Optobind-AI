import * as React from "react";
import * as Popover from "@radix-ui/react-popover";
import * as echarts from "echarts";
import { ArrowLeftRight, BoxSelect, RotateCcw, SlidersHorizontal, TrendingUp, X, ZoomIn, ZoomOut } from "lucide-react";
import type { VariantRow } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import {
  attachValueAxisZoomPan,
  computeValueZoomBounds,
  getChartGridRect,
  readRenderedValueBounds,
  type ValueBounds2D,
} from "@/ui/charts/ctrlWheelZoom";
import {
  editorialIdealZoneColor,
  editorialSplitLine,
  editorialThresholdLabel,
  editorialThresholdLine,
  editorialTooltipBase,
  EDITORIAL_CHART_FONT,
} from "@/ui/charts/chartTheme";
import { StudioSelect, cn } from "@/ui/design-system";
import {
  AXIS_CANDIDATES,
  COMPARE_TINTS,
  VIRIDIS_STOPS,
  computeParetoFrontier,
  formatMetricValue,
  getMetricDef,
  isPassed,
  parseNum,
  readThemeColors,
} from "./metrics";

export interface ScatterParetoChartProps {
  allRows: VariantRow[];
  filteredRows: VariantRow[];
  className?: string;
}

const COLOR_BY_OPTIONS = [
  "composite_score",
  "passed",
  "plddt_mean",
  "iptm",
  "motif_rmsd_angstrom",
  "rmsd_angstrom",
  "allosteric_switch_score",
  "photophysics_score",
  "boltz2_ligand_shift_a",
  "boltz2_bind_prob",
  "boltz2_kd_um",
  "md_stability_score",
] as const;

interface ScatterPreset {
  id: string;
  label: string;
  xKey: string;
  yKey: string;
  colorKey: string;
}

const SCATTER_PRESETS: ScatterPreset[] = [
  {
    id: "quality",
    label: "3D",
    xKey: "plddt_mean",
    yKey: "motif_rmsd_angstrom",
    colorKey: "composite_score",
  },
  {
    id: "switch",
    label: "Switch",
    xKey: "allosteric_switch_score",
    yKey: "delta_photophysics_on_off",
    colorKey: "plddt_mean",
  },
  {
    id: "boltz2",
    label: "Boltz-2",
    xKey: "boltz2_bind_prob",
    yKey: "boltz2_ligand_shift_a",
    colorKey: "boltz2_kd_um",
  },
  {
    id: "md",
    label: "MD",
    xKey: "md_holo_lig_rmsd_a",
    yKey: "md_apo_lig_rmsd_a",
    colorKey: "md_stability_score",
  },
];

interface PointDatum {
  value: [number, number, number];
  variantName: string;
  passed: boolean;
  colorRaw: string | number | boolean | undefined;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatAxisTick(v: number): string {
  if (!Number.isFinite(v)) return "";
  if (Math.abs(v) < 1e-9) return "0";
  const abs = Math.abs(v);
  if (abs >= 100) return String(Math.round(v));
  if (abs >= 10) return Number(v.toFixed(1)).toString();
  if (abs >= 1) return Number(v.toFixed(2)).toString();
  return Number(v.toFixed(3)).toString();
}

function isValidCoord(key: string, v: number | null): v is number {
  if (v === null) return false;
  if (key === "plddt_mean" && v <= 0) return false;
  if (key.includes("rmsd") && v >= 90) return false;
  return true;
}

export function ScatterParetoChart({
  allRows,
  filteredRows,
  className,
}: ScatterParetoChartProps) {
  const theme = useStudioStore((s) => s.theme);
  const selectedVariantId = useStudioStore((s) => s.selectedVariantId);
  const setSelectedVariantId = useStudioStore((s) => s.setSelectedVariantId);
  const compareSelection = useStudioStore((s) => s.compareSelection);
  const toggleCompareVariant = useStudioStore((s) => s.toggleCompareVariant);
  const activeFilters = useStudioStore((s) => s.activeFilters);
  const brushedVariantNames = activeFilters.brushedVariantNames;
  const updateFilters = useStudioStore((s) => s.updateFilters);

  const [xKey, setXKey] = React.useState<string>("plddt_mean");
  const [yKey, setYKey] = React.useState<string>("motif_rmsd_angstrom");
  const [colorKey, setColorKey] = React.useState<string>("composite_score");
  const [showPareto, setShowPareto] = React.useState<boolean>(true);
  const [brushMode, setBrushMode] = React.useState<boolean>(false);
  const [isZoomed, setIsZoomed] = React.useState<boolean>(false);

  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const chartRef = React.useRef<echarts.ECharts | null>(null);
  const mainPointsRef = React.useRef<PointDatum[]>([]);
  const viewBoundsRef = React.useRef<ValueBounds2D | null>(null);
  const baseBoundsRef = React.useRef<ValueBounds2D | null>(null);
  const brushModeRef = React.useRef<boolean>(false);
  brushModeRef.current = brushMode;

  const applyViewBounds = React.useCallback((next: ValueBounds2D | null) => {
    viewBoundsRef.current = next;
    setIsZoomed(next !== null);
    const chart = chartRef.current;
    if (!chart) return;
    const resetVal = null as unknown as number;
    chart.setOption({
      animation: false,
      xAxis: {
        min: next ? next.xMin : resetVal,
        max: next ? next.xMax : resetVal,
      },
      yAxis: {
        min: next ? next.yMin : resetVal,
        max: next ? next.yMax : resetVal,
      },
    });
  }, []);

  const xDef = React.useMemo(() => getMetricDef(xKey), [xKey]);
  const yDef = React.useMemo(() => getMetricDef(yKey), [yKey]);
  const colorDef = React.useMemo(() => getMetricDef(colorKey), [colorKey]);

  const isBooleanColor = colorKey === "passed";

  // Check which presets actually have data in this run
  const presetAvailability = React.useMemo(() => {
    const map: Record<string, boolean> = {};
    for (const preset of SCATTER_PRESETS) {
      let count = 0;
      for (const r of allRows) {
        if (
          isValidCoord(preset.xKey, parseNum(r[preset.xKey])) &&
          isValidCoord(preset.yKey, parseNum(r[preset.yKey]))
        ) {
          count++;
          if (count >= 1) break;
        }
      }
      map[preset.id] = count > 0;
    }
    return map;
  }, [allRows]);

  const plotSource = React.useMemo(() => {
    return brushedVariantNames && brushedVariantNames.length > 0 ? allRows : filteredRows;
  }, [allRows, filteredRows, brushedVariantNames]);

  const mainPoints = React.useMemo<PointDatum[]>(() => {
    const out: PointDatum[] = [];
    for (const r of plotSource) {
      const xv = parseNum(r[xKey]);
      const yv = parseNum(r[yKey]);
      if (!isValidCoord(xKey, xv) || !isValidCoord(yKey, yv)) continue;
      const passed = isPassed(r);
      const cv = isBooleanColor ? (passed ? 1 : 0) : (parseNum(r[colorKey]) ?? NaN);
      out.push({
        value: [xv, yv, cv],
        variantName: r.variant_name,
        passed,
        colorRaw: r[colorKey],
      });
    }
    return out;
  }, [plotSource, xKey, yKey, colorKey, isBooleanColor]);

  React.useEffect(() => {
    mainPointsRef.current = mainPoints;
  }, [mainPoints]);

  const colorBounds = React.useMemo<[number, number]>(() => {
    if (isBooleanColor) return [0, 1];
    let min = Infinity;
    let max = -Infinity;
    for (const p of mainPoints) {
      const c = p.value[2];
      if (!Number.isFinite(c)) continue;
      if (c < min) min = c;
      if (c > max) max = c;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
    if (min === max) return [min - 1, max + 1];
    return [min, max];
  }, [mainPoints, isBooleanColor]);

  const paretoPoints = React.useMemo(() => {
    if (!showPareto) return [];
    const frontier = computeParetoFrontier(
      filteredRows,
      xKey,
      yKey,
      xDef.direction ?? "higher",
      yDef.direction ?? "lower",
    );
    return frontier
      .map((r) => {
        const xv = parseNum(r[xKey]);
        const yv = parseNum(r[yKey]);
        if (xv === null || yv === null) return null;
        return { value: [xv, yv] as [number, number], variantName: r.variant_name };
      })
      .filter((d): d is { value: [number, number]; variantName: string } => d !== null);
  }, [filteredRows, showPareto, xKey, yKey, xDef.direction, yDef.direction]);

  const comparePoints = React.useMemo(() => {
    if (compareSelection.length === 0) return [];
    const byName = new Map(allRows.map((r) => [r.variant_name, r]));
    return compareSelection
      .map((name, idx) => {
        const r = byName.get(name);
        if (!r) return null;
        const xv = parseNum(r[xKey]);
        const yv = parseNum(r[yKey]);
        if (!isValidCoord(xKey, xv) || !isValidCoord(yKey, yv)) return null;
        return {
          value: [xv, yv] as [number, number],
          variantName: name,
          itemStyle: {
            color: "transparent",
            borderColor: COMPARE_TINTS[idx % COMPARE_TINTS.length].css,
            borderWidth: 2.5,
          },
        };
      })
      .filter((d): d is NonNullable<typeof d> => d !== null);
  }, [allRows, compareSelection, xKey, yKey]);

  const selectedPoint = React.useMemo(() => {
    if (!selectedVariantId) return [];
    const r = allRows.find((row) => row.variant_name === selectedVariantId);
    if (!r) return [];
    const xv = parseNum(r[xKey]);
    const yv = parseNum(r[yKey]);
    if (!isValidCoord(xKey, xv) || !isValidCoord(yKey, yv)) return [];
    return [{ value: [xv, yv] as [number, number], variantName: r.variant_name }];
  }, [allRows, selectedVariantId, xKey, yKey]);

  // Dynamic reference thresholds synced with activeFilters or catalog defaults
  const xThreshold = React.useMemo(() => {
    if (xKey === "plddt_mean") return activeFilters.minPlddt ?? xDef.threshold ?? null;
    if (xKey === "motif_rmsd_angstrom") return activeFilters.maxMrmsd ?? xDef.threshold ?? null;
    if (xKey === "rmsd_angstrom") return activeFilters.maxRmsd ?? xDef.threshold ?? null;
    if (xKey === "iptm") return activeFilters.minIptm ?? xDef.threshold ?? null;
    if (xKey === "allosteric_switch_score") return activeFilters.minSwitch ?? xDef.threshold ?? null;
    if (xKey === "boltz2_bind_prob") return activeFilters.minBindProb ?? xDef.threshold ?? null;
    if (xKey === "md_holo_lig_rmsd_a") return activeFilters.maxMdLig ?? xDef.threshold ?? null;
    return xDef.threshold ?? null;
  }, [xKey, xDef.threshold, activeFilters]);

  const yThreshold = React.useMemo(() => {
    if (yKey === "plddt_mean") return activeFilters.minPlddt ?? yDef.threshold ?? null;
    if (yKey === "motif_rmsd_angstrom") return activeFilters.maxMrmsd ?? yDef.threshold ?? null;
    if (yKey === "rmsd_angstrom") return activeFilters.maxRmsd ?? yDef.threshold ?? null;
    if (yKey === "iptm") return activeFilters.minIptm ?? yDef.threshold ?? null;
    if (yKey === "allosteric_switch_score") return activeFilters.minSwitch ?? yDef.threshold ?? null;
    if (yKey === "boltz2_bind_prob") return activeFilters.minBindProb ?? yDef.threshold ?? null;
    if (yKey === "md_holo_lig_rmsd_a") return activeFilters.maxMdLig ?? yDef.threshold ?? null;
    return yDef.threshold ?? null;
  }, [yKey, yDef.threshold, activeFilters]);

  // Initialize ECharts Canvas 2D once (never WebGL)
  React.useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    chartRef.current = chart;

    const extractVariantName = (params: echarts.ECElementEvent): string | null => {
      const data = params.data as { variantName?: string } | [number, number, number] | undefined;
      if (data && !Array.isArray(data) && typeof data.variantName === "string") {
        return data.variantName;
      }
      if (params.seriesIndex === 0 && typeof params.dataIndex === "number") {
        return mainPointsRef.current[params.dataIndex]?.variantName ?? null;
      }
      return null;
    };

    const handleClick = (params: echarts.ECElementEvent) => {
      const name = extractVariantName(params);
      if (name) setSelectedVariantId(name);
    };

    const handleDblClick = (params: echarts.ECElementEvent) => {
      const name = extractVariantName(params);
      if (name) toggleCompareVariant(name);
    };

    const handleBrushEnd = (params: unknown) => {
      const p = params as {
        areas?: Array<{
          coordRange?: [[number, number], [number, number]] | number[][];
        }>;
      };
      const areas = p?.areas ?? [];
      if (areas.length === 0) return;
      const range = areas[0]?.coordRange;
      if (!range || range.length < 2) return;
      const xBounds = range[0] as [number, number];
      const yBounds = range[1] as [number, number];
      const xMin = Math.min(xBounds[0], xBounds[1]);
      const xMax = Math.max(xBounds[0], xBounds[1]);
      const yMin = Math.min(yBounds[0], yBounds[1]);
      const yMax = Math.max(yBounds[0], yBounds[1]);

      const picked: string[] = [];
      for (const pt of mainPointsRef.current) {
        const [vx, vy] = pt.value;
        if (vx >= xMin && vx <= xMax && vy >= yMin && vy <= yMax) {
          picked.push(pt.variantName);
        }
      }
      if (picked.length > 0) {
        updateFilters({ brushedVariantNames: picked });
      }
    };

    const detachZoomPan = attachValueAxisZoomPan({
      el,
      chart,
      getBounds: () => viewBoundsRef.current,
      getBaseBounds: () => baseBoundsRef.current,
      setBaseBounds: (base) => {
        baseBoundsRef.current = base;
      },
      applyBounds: applyViewBounds,
      isPanDisabled: () => brushModeRef.current,
    });

    chart.on("click", handleClick);
    chart.on("dblclick", handleDblClick);
    chart.on("brushEnd", handleBrushEnd);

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
      detachZoomPan();
      chart.off("click", handleClick);
      chart.off("dblclick", handleDblClick);
      chart.off("brushEnd", handleBrushEnd);
      chart.dispose();
      chartRef.current = null;
    };
  }, [setSelectedVariantId, toggleCompareVariant, updateFilters, applyViewBounds]);

  // Reset zoom bounds whenever X or Y axis metric changes
  React.useEffect(() => {
    viewBoundsRef.current = null;
    baseBoundsRef.current = null;
    setIsZoomed(false);
  }, [xKey, yKey]);

  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.dispatchAction({
      type: "takeGlobalCursor",
      key: "brush",
      brushOption: brushMode
        ? { brushType: "rect", brushMode: "single" }
        : { brushType: false },
    });
  }, [brushMode]);

  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    if (!brushedVariantNames || brushedVariantNames.length === 0) {
      chart.dispatchAction({ type: "brush", areas: [] });
    }
  }, [brushedVariantNames]);

  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const c = readThemeColors();

    const brushedSet =
      brushedVariantNames && brushedVariantNames.length > 0
        ? new Set(brushedVariantNames)
        : null;

    const mainSeriesData = mainPoints.map((p) => {
      const inBrush = !brushedSet || brushedSet.has(p.variantName);
      if (isBooleanColor) {
        return {
          value: p.value,
          variantName: p.variantName,
          passed: p.passed,
          colorRaw: p.colorRaw,
          itemStyle: {
            color: p.passed ? c.pass : c.textMuted,
            opacity: inBrush ? (p.passed ? 0.92 : 0.45) : 0.14,
          },
        };
      }
      return {
        value: p.value,
        variantName: p.variantName,
        passed: p.passed,
        colorRaw: p.colorRaw,
        itemStyle: {
          opacity: inBrush ? 0.88 : 0.14,
        },
      };
    });

    const isDark = theme === "dark";
    const chartFont = EDITORIAL_CHART_FONT;
    const warnBorder = isDark ? "rgba(251, 191, 36, 0.38)" : "rgba(217, 119, 6, 0.34)";
    const markLineData: Array<Record<string, unknown>> = [];
    if (xThreshold !== null && mainPoints.length > 0) {
      markLineData.push({
        xAxis: xThreshold,
        label: editorialThresholdLabel(theme, c.warn, {
          formatter: `${xDef.shortLabel ?? xDef.label} ${xThreshold}`,
          position: "end",
          distance: 4,
          borderColor: warnBorder,
        }),
      });
    }
    if (yThreshold !== null && mainPoints.length > 0) {
      markLineData.push({
        yAxis: yThreshold,
        label: editorialThresholdLabel(theme, c.warn, {
          formatter: `${yDef.shortLabel ?? yDef.label} ${yThreshold}`,
          position: "insideEndTop",
          distance: [6, 4],
          borderColor: warnBorder,
        }),
      });
    }

    // Compute dynamic "Zone idéale" markArea without ever distorting auto-scaled axes
    let idealAreaData: Array<[Record<string, unknown>, Record<string, unknown>]> | null = null;
    if (mainPoints.length > 0 && (xThreshold !== null || yThreshold !== null)) {
      let xLo = Infinity;
      let xHi = -Infinity;
      let yLo = Infinity;
      let yHi = -Infinity;
      for (const p of mainPoints) {
        if (p.value[0] < xLo) xLo = p.value[0];
        if (p.value[0] > xHi) xHi = p.value[0];
        if (p.value[1] < yLo) yLo = p.value[1];
        if (p.value[1] > yHi) yHi = p.value[1];
      }
      if (viewBoundsRef.current) {
        xLo = viewBoundsRef.current.xMin;
        xHi = viewBoundsRef.current.xMax;
        yLo = viewBoundsRef.current.yMin;
        yHi = viewBoundsRef.current.yMax;
      }

      const resolveRange = (
        thresh: number | null,
        dir: "higher" | "lower" | undefined,
        lo: number,
        hi: number,
      ): [number, number] | null => {
        if (thresh === null || !dir) return [-Infinity, Infinity];
        if (dir === "higher") {
          if (thresh <= lo) return [-Infinity, Infinity];
          if (thresh >= hi) return null;
          return [thresh, Infinity];
        }
        if (thresh >= hi) return [-Infinity, Infinity];
        if (thresh <= lo) return null;
        return [-Infinity, thresh];
      };

      const xRange = resolveRange(xThreshold, xDef.direction, xLo, xHi);
      const yRange = resolveRange(yThreshold, yDef.direction, yLo, yHi);
      if (xRange && yRange) {
        const startCoord: Record<string, unknown> = {};
        const endCoord: Record<string, unknown> = {};
        if (xThreshold !== null && xDef.direction) {
          startCoord.xAxis = xRange[0];
          endCoord.xAxis = xRange[1];
        }
        if (yThreshold !== null && yDef.direction) {
          startCoord.yAxis = yRange[0];
          endCoord.yAxis = yRange[1];
        }
        if (Object.keys(startCoord).length > 0) {
          idealAreaData = [[startCoord, endCoord]];
        }
      }
    }

    const axisLabelStyle = {
      color: c.textMuted,
      fontFamily: chartFont,
      fontSize: 10.5,
      fontWeight: 500 as const,
      hideOverlap: true,
    };

    const option: echarts.EChartsOption = {
      animation: mainPoints.length < 400,
      animationDuration: 220,
      backgroundColor: "transparent",
      grid: {
        top: 28,
        right: isBooleanColor ? 22 : 76,
        bottom: 42,
        left: 56,
      },
      tooltip: {
        ...editorialTooltipBase(theme, c.textPrimary),
        trigger: "item",
        formatter: (params: unknown) => {
          const p = params as {
            data?: { variantName?: string; value?: number[]; passed?: boolean; colorRaw?: unknown };
          };
          const d = p?.data;
          if (!d?.variantName || !Array.isArray(d.value)) return "";
          const badgeColor = d.passed ? c.pass : c.textMuted;
          const badgeTxt = d.passed ? "PASS" : "FAIL";
          const colorLine = !isBooleanColor
            ? `<div style="display:flex;justify-content:space-between;gap:14px;">
                 <span style="color:${c.textMuted};">${escapeHtml(colorDef.shortLabel ?? colorDef.label)}</span>
                 <span style="font-family:var(--font-mono);font-variant-numeric:tabular-nums;">${escapeHtml(formatMetricValue(colorDef, d.colorRaw))}</span>
               </div>`
            : "";
          return `<div style="min-width:175px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:4px;">
              <span style="font-weight:600;font-family:var(--font-mono);font-size:11px;">${escapeHtml(d.variantName)}</span>
              <span style="color:${badgeColor};font-weight:600;font-size:10px;">${badgeTxt}</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:14px;">
              <span style="color:${c.textMuted};">${escapeHtml(xDef.shortLabel ?? xDef.label)}</span>
              <span style="font-family:var(--font-mono);font-variant-numeric:tabular-nums;">${escapeHtml(formatMetricValue(xDef, d.value[0]))}${xDef.unit ? ` ${escapeHtml(xDef.unit)}` : ""}</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:14px;">
              <span style="color:${c.textMuted};">${escapeHtml(yDef.shortLabel ?? yDef.label)}</span>
              <span style="font-family:var(--font-mono);font-variant-numeric:tabular-nums;">${escapeHtml(formatMetricValue(yDef, d.value[1]))}${yDef.unit ? ` ${escapeHtml(yDef.unit)}` : ""}</span>
            </div>
            ${colorLine}
            <div style="margin-top:4px;padding-top:3px;border-top:1px solid ${c.border};color:${c.textMuted};font-size:10px;">
              Clic : inspecter · Double-clic : comparer
            </div>
          </div>`;
        },
      },
      toolbox: { show: false },
      brush: {
        toolbox: [],
        xAxisIndex: 0,
        yAxisIndex: 0,
        brushStyle: {
          borderWidth: 1,
          color: "rgba(104, 160, 255, 0.16)",
          borderColor: c.accent,
        },
        throttleType: "debounce",
        throttleDelay: 120,
      },
      xAxis: {
        type: "value",
        min: viewBoundsRef.current?.xMin,
        max: viewBoundsRef.current?.xMax,
        name: `${xDef.shortLabel ?? xDef.label}${xDef.unit ? ` (${xDef.unit})` : ""}`,
        nameLocation: "middle",
        nameGap: 26,
        nameTextStyle: { color: c.textSecondary, fontSize: 11.5, fontWeight: 500, fontFamily: chartFont },
        scale: true,
        splitNumber: 5,
        axisLine: { lineStyle: { color: c.border, width: 1 } },
        axisTick: { show: false },
        splitLine: editorialSplitLine(theme),
        axisLabel: { ...axisLabelStyle, margin: 10, formatter: formatAxisTick },
      },
      yAxis: {
        type: "value",
        min: viewBoundsRef.current?.yMin,
        max: viewBoundsRef.current?.yMax,
        name: `${yDef.shortLabel ?? yDef.label}${yDef.unit ? ` (${yDef.unit})` : ""}`,
        nameLocation: "middle",
        nameGap: 42,
        nameTextStyle: { color: c.textSecondary, fontSize: 11.5, fontWeight: 500, fontFamily: chartFont },
        scale: true,
        splitNumber: 5,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: editorialSplitLine(theme),
        axisLabel: { ...axisLabelStyle, margin: 10, formatter: formatAxisTick },
      },
      visualMap: isBooleanColor
        ? undefined
        : {
            type: "continuous",
            seriesIndex: 0,
            dimension: 2,
            min: colorBounds[0],
            max: colorBounds[1],
            orient: "vertical",
            right: 6,
            top: "middle",
            itemHeight: 110,
            itemWidth: 8,
            text: [
              `${colorDef.shortLabel ?? ""} ${colorBounds[1].toFixed(colorDef.decimals === 0 ? 0 : 1)}`.trim(),
              colorBounds[0].toFixed(colorDef.decimals === 0 ? 0 : 1),
            ],
            textStyle: { color: c.textSecondary, fontSize: 10, fontWeight: 500, fontFamily: chartFont },
            inRange: {
              color:
                theme === "dark"
                  ? ["#6366f1", "#3b82f6", "#22d3ee", "#34d399", "#fbbf24"]
                  : VIRIDIS_STOPS,
            },
            outOfRange: { color: c.textMuted },
            calculable: false,
            formatter: (v: unknown) => {
              const n = Number(v);
              return Number.isFinite(n) ? n.toFixed(colorDef.decimals === 0 ? 0 : 1) : "";
            },
          },
      series: [
        {
          name: "Variants",
          type: "scatter",
          clip: true,
          large: true,
          largeThreshold: 200,
          symbolSize: mainPoints.length > 1000 ? 5 : mainPoints.length < 80 ? 8.5 : 7,
          data: mainSeriesData,
          itemStyle: {
            borderColor: isDark ? "rgba(255, 255, 255, 0.22)" : "rgba(15, 23, 42, 0.16)",
            borderWidth: 0.75,
          },
          emphasis: {
            scale: 1.5,
            itemStyle: {
              borderColor: c.textPrimary,
              borderWidth: 1.5,
              shadowColor: isDark ? "rgba(96, 165, 250, 0.6)" : "rgba(37, 99, 235, 0.35)",
              shadowBlur: 12,
            },
          },
          markArea: idealAreaData
            ? {
                silent: true,
                itemStyle: { color: editorialIdealZoneColor(theme, "pass") },
                data: idealAreaData as never,
              }
            : undefined,
          markLine:
            markLineData.length > 0
              ? {
                  symbol: ["none", "none"],
                  silent: true,
                  lineStyle: editorialThresholdLine(c.warn, 0.74),
                  data: markLineData as never,
                }
              : undefined,
          z: 2,
        },
        {
          name: "Pareto",
          type: "line",
          clip: true,
          showSymbol: true,
          symbol: "circle",
          symbolSize: 6.5,
          smooth: false,
          silent: false,
          data: paretoPoints,
          lineStyle: {
            color: c.accent,
            width: 1.6,
            type: [4, 4],
            shadowColor: isDark ? "rgba(96, 165, 250, 0.45)" : "rgba(37, 99, 235, 0.2)",
            shadowBlur: 8,
          },
          itemStyle: {
            color: c.bgSurface,
            borderColor: c.accent,
            borderWidth: 2,
          },
          z: 4,
        },
        {
          name: "Comparés",
          type: "scatter",
          clip: true,
          symbol: "circle",
          symbolSize: 15,
          data: comparePoints,
          z: 5,
        },
        {
          name: "Sélection",
          type: "scatter",
          clip: true,
          symbol: "circle",
          symbolSize: 17,
          data: selectedPoint,
          itemStyle: {
            color: "transparent",
            borderColor: c.textPrimary,
            borderWidth: 2,
          },
          z: 6,
        },
      ],
    };

    chart.setOption(option, { notMerge: true });
  }, [
    mainPoints,
    paretoPoints,
    comparePoints,
    selectedPoint,
    xDef,
    yDef,
    colorDef,
    colorBounds,
    isBooleanColor,
    brushedVariantNames,
    xThreshold,
    yThreshold,
    brushMode,
    theme,
  ]);

  const handleStepZoom = (scale: number) => {
    const chart = chartRef.current;
    const el = containerRef.current;
    if (!chart || !el) return;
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
  };

  const handleResetZoom = () => {
    baseBoundsRef.current = null;
    applyViewBounds(null);
  };

  const handleClearBrush = () => {
    updateFilters({ brushedVariantNames: null });
    chartRef.current?.dispatchAction({ type: "brush", areas: [] });
  };

  const handleSwapAxes = () => {
    setXKey(yKey);
    setYKey(xKey);
  };

  return (
    <div className={cn("flex h-full min-h-0 flex-col overflow-hidden bg-[var(--bg-surface)]", className)}>
      {/* Crisp toolbar: presets + compact Axes popover + matched Pareto/Brush pills (wraps cleanly on narrow splits) */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b border-[var(--border)]/70 px-3 py-1.5">
        <div className="flex shrink-0 items-center gap-2">
          {/* 1-Click Scientific View Presets */}
          <div className="seg-track">
            {SCATTER_PRESETS.map((preset) => {
              const active = xKey === preset.xKey && yKey === preset.yKey;
              const available = presetAvailability[preset.id];
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={!available}
                  data-active={active}
                  onClick={() => {
                    setXKey(preset.xKey);
                    setYKey(preset.yKey);
                    setColorKey(preset.colorKey);
                  }}
                  className="seg-item h-[24px] px-2 text-[11px]"
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          {/* Compact Axes & Color Popover */}
          <Popover.Root>
            <Popover.Trigger asChild>
              <button
                type="button"
                title="Choisir les axes X, Y et la couleur des points"
                className="pill-toggle h-[30px] px-2.5 text-[11px]"
              >
                <SlidersHorizontal className="h-3 w-3 text-[var(--text-muted)]" />
                <span>
                  {xDef.shortLabel ?? xDef.label} × {yDef.shortLabel ?? yDef.label}
                </span>
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="start"
                sideOffset={6}
                className="z-50 w-[270px] space-y-2.5 rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3 text-[var(--text-primary)]"
                style={{ boxShadow: "var(--shadow-popover)" }}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold">Axes &amp; couleur</span>
                  <button
                    type="button"
                    onClick={handleSwapAxes}
                    className="pill-toggle h-6 px-2 text-[11px]"
                  >
                    <ArrowLeftRight className="h-3 w-3" />
                    Inverser X/Y
                  </button>
                </div>
                <div className="space-y-1 text-[11px] text-[var(--text-muted)]">
                  <span>Axe X (abscisse)</span>
                  <StudioSelect
                    value={xKey}
                    onValueChange={setXKey}
                    ariaLabel="Axe X"
                    className="h-8 w-full"
                    popoverClassName="w-[248px]"
                    options={AXIS_CANDIDATES.map((m) => ({
                      value: m.key,
                      label: m.label,
                      meta: m.unit || undefined,
                    }))}
                  />
                </div>
                <div className="space-y-1 text-[11px] text-[var(--text-muted)]">
                  <span>Axe Y (ordonnée)</span>
                  <StudioSelect
                    value={yKey}
                    onValueChange={setYKey}
                    ariaLabel="Axe Y"
                    className="h-8 w-full"
                    popoverClassName="w-[248px]"
                    options={AXIS_CANDIDATES.map((m) => ({
                      value: m.key,
                      label: m.label,
                      meta: m.unit || undefined,
                    }))}
                  />
                </div>
                <div className="space-y-1 text-[11px] text-[var(--text-muted)]">
                  <span>Couleur des points</span>
                  <StudioSelect
                    value={colorKey}
                    onValueChange={setColorKey}
                    ariaLabel="Couleur des points"
                    className="h-8 w-full"
                    popoverClassName="w-[248px]"
                    options={COLOR_BY_OPTIONS.map((k) => {
                      const def = getMetricDef(k);
                      return {
                        value: k,
                        label: k === "passed" ? "Statut PASS / FAIL" : def.label,
                        meta: k === "passed" ? "bool" : def.unit || undefined,
                      };
                    })}
                  />
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {brushedVariantNames && brushedVariantNames.length > 0 && (
            <button
              type="button"
              data-active="true"
              className="pill-toggle h-[30px] px-2 text-[11px]"
              onClick={handleClearBrush}
            >
              <X className="h-3 w-3" />
              Brush ({brushedVariantNames.length})
            </button>
          )}
          <button
            type="button"
            data-active={showPareto}
            onClick={() => setShowPareto((v) => !v)}
            title="Afficher la frontière de Pareto"
            className="pill-toggle h-[30px] px-2.5 text-[11px]"
          >
            <TrendingUp className="h-3 w-3" />
            Pareto
          </button>
          <button
            type="button"
            data-active={brushMode}
            onClick={() => setBrushMode((v) => !v)}
            title="Sélection rectangulaire (brush)"
            className="pill-toggle h-[30px] px-2.5 text-[11px]"
          >
            <BoxSelect className="h-3 w-3" />
            Brush
          </button>
        </div>
      </div>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div
          ref={containerRef}
          className={cn("h-full w-full", isZoomed && !brushMode && "cursor-grab active:cursor-grabbing")}
          title="Ctrl + molette : zoomer sur le curseur · Glisser : déplacer"
        />
        {mainPoints.length > 0 && (
          <div
            className="absolute top-1.5 right-2 z-10 inline-flex items-center gap-0.5 rounded-[8px] border border-[var(--border)]/80 bg-[var(--bg-surface)]/88 p-0.5 backdrop-blur-xs"
            title="Ctrl + molette : zoomer · Glisser : déplacer"
          >
            <button
              type="button"
              onClick={() => handleStepZoom(0.75)}
              title="Zoomer (Ctrl + molette haut)"
              aria-label="Zoomer dans le graphique"
              className="flex h-5.5 w-5.5 cursor-pointer items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ZoomIn className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => handleStepZoom(1.333)}
              disabled={!isZoomed}
              title="Dézoomer (Ctrl + molette bas)"
              aria-label="Dézoomer le graphique"
              className="flex h-5.5 w-5.5 cursor-pointer items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-30"
            >
              <ZoomOut className="h-3 w-3" />
            </button>
            {isZoomed && (
              <button
                type="button"
                onClick={handleResetZoom}
                title="Réinitialiser le zoom"
                aria-label="Réinitialiser le zoom"
                className="flex h-5.5 cursor-pointer items-center gap-1 rounded-[5px] bg-[var(--accent-soft)] px-1.5 text-[10px] font-medium text-[var(--accent)] transition-colors hover:opacity-90"
              >
                <RotateCcw className="h-2.5 w-2.5" />
                <span>Reset</span>
              </button>
            )}
          </div>
        )}
        {mainPoints.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[12px] text-[var(--text-muted)]">
            Aucun point valide pour les axes sélectionnés.
          </div>
        )}
      </div>
    </div>
  );
}
