import * as React from "react";
import * as Popover from "@radix-ui/react-popover";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import {
  BarChart3,
  Box,
  ChevronDown,
  Columns2,
  Download,
  FileSpreadsheet,
  FolderArchive,
  RefreshCw,
  RotateCcw,
  ScatterChart,
  Search,
  SlidersHorizontal,
  Table2,
  Trophy,
  X,
} from "lucide-react";
import {
  Panel,
  PanelGroup,
  PanelResizeHandle,
  type ImperativePanelGroupHandle,
} from "react-resizable-panels";
import { api, isApiMockMode } from "@/api/client";
import type { VariantRow } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import { Badge, Button, PanelHeader, Skeleton, cn } from "@/ui/design-system";
import { DistributionHistograms } from "./DistributionHistograms";
import { ScatterParetoChart } from "./ScatterParetoChart";
import { VirtualizedVariantTable } from "./VirtualizedVariantTable";
import { applyFilters, countActiveFilters, isPassed, isValidated, parseNum } from "./metrics";

export interface InspectorSlotProps {
  runId: string;
  variant: VariantRow | null;
  rankIndex: number | null;
  totalCount: number;
  onPrevVariant: () => void;
  onNextVariant: () => void;
  isFocus3D: boolean;
  onToggleFocus3D: () => void;
}

export interface AnalyticsExplorerViewProps {
  inspectorSlot: (props: InspectorSlotProps) => React.ReactNode;
}

type LayoutMode = "balanced" | "focus3d" | "focusData" | "table";
type FunnelStage = "all" | "validated" | "allostery" | "boltz2" | "md" | "passed";
type ChartTab = "scatter" | "distributions";

interface ThresholdFieldProps {
  label: string;
  value: number | null;
  placeholder: string;
  step?: string;
  unit?: string;
  onChange: (val: number | null) => void;
}

function ThresholdField({
  label,
  value,
  placeholder,
  step = "0.1",
  unit,
  onChange,
}: ThresholdFieldProps) {
  return (
    <label className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11.5px] focus-within:border-[var(--accent)]">
      <span className="whitespace-nowrap text-[var(--text-secondary)]">{label}</span>
      <div className="flex items-center gap-1">
        <input
          type="number"
          step={step}
          value={value === null ? "" : value}
          placeholder={placeholder}
          onChange={(e) => {
            const raw = e.target.value.trim();
            if (raw === "") {
              onChange(null);
              return;
            }
            const n = Number(raw);
            if (Number.isFinite(n)) onChange(n);
          }}
          className="font-mono-num w-14 bg-transparent text-right text-[12px] font-medium text-[var(--text-primary)] placeholder:text-[var(--text-muted)]/60 outline-none"
        />
        {unit && <span className="font-mono-num text-[10px] text-[var(--text-muted)]">{unit}</span>}
      </div>
    </label>
  );
}

function triggerRunDownload(runId: string, kind: "csv" | "xlsx" | "zip"): void {
  if (isApiMockMode()) {
    const content = `mock ${kind.toUpperCase()} export for ${runId}`;
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${runId}_report.${kind}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  const a = document.createElement("a");
  a.href = `/api/runs/${encodeURIComponent(runId)}/download/${kind}`;
  a.download = `${runId}_${kind === "zip" ? "bundle.zip" : `report.${kind}`}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function hasAllostery(r: VariantRow): boolean {
  return parseNum(r.allosteric_switch_score) !== null || Boolean(r.has_apo_pdb);
}

function hasBoltz2(r: VariantRow): boolean {
  return (
    parseNum(r.boltz2_bind_prob) !== null ||
    parseNum(r.boltz2_consensus_score) !== null ||
    Boolean(r.has_boltz2_pdb)
  );
}

function hasMd(r: VariantRow): boolean {
  return (
    parseNum(r.md_stability_score) !== null ||
    parseNum(r.md_holo_lig_rmsd_a) !== null ||
    Boolean(r.has_md_holo_pdb)
  );
}

const LAYOUT_OPTIONS: Array<{
  id: LayoutMode;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  hLayout: [number, number];
  vLayout: [number, number];
}> = [
  { id: "balanced", label: "Équilibré", icon: Columns2, hLayout: [56, 44], vLayout: [47, 53] },
  { id: "focus3d", label: "Focus 3D", icon: Box, hLayout: [34, 66], vLayout: [0, 100] },
  { id: "focusData", label: "Analytics", icon: BarChart3, hLayout: [62, 38], vLayout: [52, 48] },
  { id: "table", label: "Tableau", icon: Table2, hLayout: [100, 0], vLayout: [0, 100] },
];

function shortVariantLabel(variantName: string, runId?: string | null): string {
  if (runId && variantName.startsWith(`${runId}_`)) {
    return variantName.slice(runId.length + 1);
  }
  const idx = variantName.indexOf("scaffold_");
  if (idx > 0) return variantName.slice(idx);
  return variantName;
}

export function AnalyticsExplorerView({ inspectorSlot }: AnalyticsExplorerViewProps) {
  const currentRunId = useStudioStore((s) => s.currentRunId);
  const setCurrentRunId = useStudioStore((s) => s.setCurrentRunId);
  const selectedVariantId = useStudioStore((s) => s.selectedVariantId);
  const setSelectedVariantId = useStudioStore((s) => s.setSelectedVariantId);
  const activeFilters = useStudioStore((s) => s.activeFilters);
  const updateFilters = useStudioStore((s) => s.updateFilters);
  const resetFilters = useStudioStore((s) => s.resetFilters);
  const mockMode = useStudioStore((s) => s.mockMode);

  const [layoutMode, setLayoutMode] = React.useState<LayoutMode>("balanced");
  const [funnelStage, setFunnelStage] = React.useState<FunnelStage>("all");
  const [chartTab, setChartTab] = React.useState<ChartTab>("scatter");

  const hGroupRef = React.useRef<ImperativePanelGroupHandle | null>(null);
  const vGroupRef = React.useRef<ImperativePanelGroupHandle | null>(null);
  const searchInputRef = React.useRef<HTMLInputElement | null>(null);

  const runsQuery = useQuery({
    queryKey: ["runs", mockMode],
    queryFn: () => api.listRuns(),
    staleTime: 15_000,
  });

  // Auto-select newest run when currentRunId is null or no longer present
  React.useEffect(() => {
    const runs = runsQuery.data;
    if (!runs || runs.length === 0) return;
    const exists = currentRunId ? runs.some((r) => r.run_id === currentRunId) : false;
    if (!currentRunId || !exists) {
      const sorted = [...runs].sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
      setCurrentRunId(sorted[0].run_id);
    }
  }, [runsQuery.data, currentRunId, setCurrentRunId]);

  // Reset funnel stage when switching runs
  React.useEffect(() => {
    setFunnelStage("all");
  }, [currentRunId]);

  const detailQuery = useQuery({
    queryKey: ["run-detail", currentRunId, mockMode],
    queryFn: () => api.getRunDetail(currentRunId!),
    enabled: Boolean(currentRunId),
    staleTime: 30_000,
  });

  const allRows = detailQuery.data?.variants ?? [];

  const funnelCounts = React.useMemo(() => {
    let validated = 0;
    let allostery = 0;
    let boltz2 = 0;
    let md = 0;
    let passed = 0;
    for (const r of allRows) {
      if (isValidated(r)) validated++;
      if (hasAllostery(r)) allostery++;
      if (hasBoltz2(r)) boltz2++;
      if (hasMd(r)) md++;
      if (isPassed(r)) passed++;
    }
    return { all: allRows.length, validated, allostery, boltz2, md, passed };
  }, [allRows]);

  const topCandidate = React.useMemo(() => {
    if (allRows.length === 0) return null;
    return allRows.find((r) => isPassed(r)) ?? allRows[0];
  }, [allRows]);

  const filteredRows = React.useMemo(() => {
    const base = applyFilters(allRows, activeFilters);
    if (funnelStage === "allostery") return base.filter(hasAllostery);
    if (funnelStage === "boltz2") return base.filter(hasBoltz2);
    if (funnelStage === "md") return base.filter(hasMd);
    return base;
  }, [allRows, activeFilters, funnelStage]);

  const selectedVariant = React.useMemo(() => {
    if (!selectedVariantId) return null;
    return allRows.find((r) => r.variant_name === selectedVariantId) ?? null;
  }, [allRows, selectedVariantId]);

  const selectedRankIndex = React.useMemo(() => {
    if (!selectedVariantId) return null;
    const idx = filteredRows.findIndex((r) => r.variant_name === selectedVariantId);
    return idx >= 0 ? idx : null;
  }, [filteredRows, selectedVariantId]);

  // Auto-select top candidate once a run loads if nothing is selected
  React.useEffect(() => {
    if (allRows.length === 0 || selectedVariantId) return;
    if (topCandidate) setSelectedVariantId(topCandidate.variant_name);
  }, [allRows.length, selectedVariantId, topCandidate, setSelectedVariantId]);

  const handleSelectPrev = React.useCallback(() => {
    if (filteredRows.length === 0) return;
    if (selectedRankIndex === null) {
      setSelectedVariantId(filteredRows[0].variant_name);
      return;
    }
    const nextIdx = Math.max(0, selectedRankIndex - 1);
    setSelectedVariantId(filteredRows[nextIdx].variant_name);
  }, [filteredRows, selectedRankIndex, setSelectedVariantId]);

  const handleSelectNext = React.useCallback(() => {
    if (filteredRows.length === 0) return;
    if (selectedRankIndex === null) {
      setSelectedVariantId(filteredRows[0].variant_name);
      return;
    }
    const nextIdx = Math.min(filteredRows.length - 1, selectedRankIndex + 1);
    setSelectedVariantId(filteredRows[nextIdx].variant_name);
  }, [filteredRows, selectedRankIndex, setSelectedVariantId]);

  // Keyboard navigation: ↑/↓ or j/k to scrub variants, / to focus search
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (isTyping) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "ArrowDown" || e.key === "j") {
        e.preventDefault();
        handleSelectNext();
      } else if (e.key === "ArrowUp" || e.key === "k") {
        e.preventDefault();
        handleSelectPrev();
      } else if (e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSelectNext, handleSelectPrev]);

  const applyLayoutMode = React.useCallback((mode: LayoutMode) => {
    setLayoutMode(mode);
    const preset = LAYOUT_OPTIONS.find((o) => o.id === mode);
    if (!preset) return;
    if (mode !== "table") {
      window.requestAnimationFrame(() => {
        try {
          hGroupRef.current?.setLayout(preset.hLayout);
          vGroupRef.current?.setLayout(preset.vLayout);
        } catch {
          /* ignore if panel group not mounted yet */
        }
      });
    }
  }, []);

  const handleFunnelClick = (stage: FunnelStage) => {
    setFunnelStage(stage);
    if (stage === "all") {
      updateFilters({ status: "all" });
    } else if (stage === "validated") {
      updateFilters({ status: "validated" });
    } else if (stage === "passed") {
      updateFilters({ status: "passed" });
    } else {
      updateFilters({ status: "validated" });
    }
  };

  const handleResetAllFilters = () => {
    resetFilters();
    setFunnelStage("all");
  };

  const activeThresholdCount = [
    activeFilters.minPlddt,
    activeFilters.maxMrmsd,
    activeFilters.maxRmsd,
    activeFilters.minIptm,
    activeFilters.minSwitch,
    activeFilters.minBindProb,
    activeFilters.maxMdLig,
  ].filter((v) => v !== null).length;

  const totalActiveFilterCount =
    countActiveFilters(activeFilters) +
    (funnelStage !== "all" && funnelStage !== "validated" && funnelStage !== "passed" ? 1 : 0);

  const runs = runsQuery.data ?? [];

  const handleRefresh = () => {
    runsQuery.refetch();
    if (currentRunId) detailQuery.refetch();
  };

  // Active scientific lens helpers
  const isLensHighConf = activeFilters.minPlddt === 90 && activeFilters.maxMrmsd === 1.0;
  const isLensSwitch = activeFilters.minSwitch === 20;
  const isLensBoltz2 = activeFilters.minBindProb === 0.45;
  const isLensMd = activeFilters.maxMdLig === 3.5;

  const activeThresholdChips: Array<{ label: string; onClear: () => void }> = [];
  if (activeFilters.minPlddt !== null) {
    activeThresholdChips.push({
      label: `pLDDT ≥ ${activeFilters.minPlddt}`,
      onClear: () => updateFilters({ minPlddt: null }),
    });
  }
  if (activeFilters.maxMrmsd !== null) {
    activeThresholdChips.push({
      label: `mRMSD ≤ ${activeFilters.maxMrmsd} Å`,
      onClear: () => updateFilters({ maxMrmsd: null }),
    });
  }
  if (activeFilters.maxRmsd !== null) {
    activeThresholdChips.push({
      label: `RMSD ≤ ${activeFilters.maxRmsd} Å`,
      onClear: () => updateFilters({ maxRmsd: null }),
    });
  }
  if (activeFilters.minIptm !== null) {
    activeThresholdChips.push({
      label: `ipTM ≥ ${activeFilters.minIptm}`,
      onClear: () => updateFilters({ minIptm: null }),
    });
  }
  if (activeFilters.minSwitch !== null) {
    activeThresholdChips.push({
      label: `Switch ≥ ${activeFilters.minSwitch}`,
      onClear: () => updateFilters({ minSwitch: null }),
    });
  }
  if (activeFilters.minBindProb !== null) {
    activeThresholdChips.push({
      label: `P(bind) ≥ ${activeFilters.minBindProb}`,
      onClear: () => updateFilters({ minBindProb: null }),
    });
  }
  if (activeFilters.maxMdLig !== null) {
    activeThresholdChips.push({
      label: `MD Lig ≤ ${activeFilters.maxMdLig} Å`,
      onClear: () => updateFilters({ maxMdLig: null }),
    });
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]">
      {/* Top Bar with Run Picker, Workspace Layout Switcher & Exports */}
      <PanelHeader
        title="Explorateur"
        subtitle={
          detailQuery.data?.summary
            ? `${detailQuery.data.summary.n_total} designs · ${detailQuery.data.summary.n_validated} validés 3D · ${detailQuery.data.summary.n_passed} PASS`
            : "Analyse Pareto, superposition Holo↔Apo et inspection 3D"
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {/* Run selector */}
            <select
              value={currentRunId ?? ""}
              onChange={(e) => setCurrentRunId(e.target.value || null)}
              aria-label="Sélectionner un run"
              className="font-mono-num h-[var(--control-height)] max-w-[250px] truncate whitespace-nowrap rounded-[10px] border border-[var(--border)] bg-[var(--bg-surface)] px-3 text-[12px] leading-none text-[var(--text-primary)] shadow-[0_1px_2px_rgba(15,23,42,0.04)] outline-none focus:border-[var(--accent)]"
            >
              {runs.length === 0 && <option value="">Aucun run disponible</option>}
              {runs.map((r) => (
                <option key={r.run_id} value={r.run_id}>
                  {r.run_id} ({r.n_passed}/{r.n_total})
                </option>
              ))}
            </select>

            {/* Workspace Layout Switcher */}
            <div
              role="group"
              aria-label="Disposition de l’explorateur"
              className="hidden items-center rounded-[10px] bg-[var(--bg-surface)] p-1 shadow-[0_1px_2px_rgba(15,23,42,0.04)] border border-[var(--border)] md:flex"
            >
              {LAYOUT_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = layoutMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => applyLayoutMode(opt.id)}
                    className={cn(
                      "relative inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 text-[11.5px] font-medium transition-colors",
                      active
                        ? "text-[var(--accent)]"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                    )}
                    title={`Vue ${opt.label}`}
                  >
                    {active && (
                      <motion.span
                        layoutId="explorer-layout-pill"
                        transition={{ type: "spring", stiffness: 420, damping: 34, mass: 0.9 }}
                        className="absolute inset-0 rounded-[7px] bg-[var(--accent-soft)]"
                      />
                    )}
                    <Icon className={cn("relative z-10 h-3.5 w-3.5", active && "text-[var(--accent)]")} />
                    <span className="relative z-10 hidden xl:inline">{opt.label}</span>
                  </button>
                );
              })}
            </div>

            <Button
              size="icon"
              variant="secondary"
              onClick={handleRefresh}
              title="Rafraîchir les données du run"
              aria-label="Rafraîchir"
              className="h-[var(--control-height)] w-[var(--control-height)]"
            >
              <RefreshCw
                className={cn(
                  "h-3.5 w-3.5",
                  (runsQuery.isFetching || detailQuery.isFetching) && "animate-spin",
                )}
              />
            </Button>

            {/* Compact Export Popover */}
            <Popover.Root>
              <Popover.Trigger asChild>
                <Button size="sm" variant="secondary" disabled={!currentRunId} className="h-[var(--control-height)]">
                  <Download className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Export run</span>
                  <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                </Button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  align="end"
                  sideOffset={6}
                  className="z-50 w-[200px] rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 text-[12px] text-[var(--text-primary)]"
                  style={{ boxShadow: "var(--shadow-popover)" }}
                >
                  <button
                    type="button"
                    onClick={() => currentRunId && triggerRunDownload(currentRunId, "csv")}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span>Rapport CSV complet</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => currentRunId && triggerRunDownload(currentRunId, "xlsx")}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span>Classeur Excel (.xlsx)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => currentRunId && triggerRunDownload(currentRunId, "zip")}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <FolderArchive className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span>Archive ZIP complète</span>
                  </button>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          </div>
        }
      />

      {/* Unified Airy Bento Command & Filter Bar (fits 1 crisp row at 1280px+) */}
      <div className="mx-6 mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2 bento-card px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Funnel stage segmented bar */}
          {allRows.length > 0 && (
            <div className="flex flex-wrap items-center gap-0.5 rounded-[9px] bg-[var(--bg-subtle)] p-0.5">
              {(
                [
                  { id: "all", label: "Tous", count: funnelCounts.all, tone: "neutral" },
                  { id: "validated", label: "Validés", count: funnelCounts.validated, tone: "neutral" },
                  { id: "allostery", label: "Allostérie", count: funnelCounts.allostery, tone: "neutral" },
                  { id: "boltz2", label: "Boltz-2", count: funnelCounts.boltz2, tone: "neutral" },
                  { id: "md", label: "MD", count: funnelCounts.md, tone: "neutral" },
                  { id: "passed", label: "PASS", count: funnelCounts.passed, tone: "pass" },
                ] as const
              ).map((step) => {
                const active =
                  funnelStage === step.id ||
                  (funnelStage === "all" && step.id === activeFilters.status);
                const disabled = step.count === 0 && step.id !== "all";
                return (
                  <button
                    key={step.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => handleFunnelClick(step.id)}
                    className={cn(
                      "inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] px-2 text-[11.5px] font-medium transition-all disabled:cursor-not-allowed disabled:opacity-35",
                      active
                        ? step.tone === "pass"
                          ? "bg-[var(--bg-surface)] text-[var(--status-pass)] shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
                          : "bg-[var(--bg-surface)] text-[var(--accent)] shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                    )}
                  >
                    <span>{step.label}</span>
                    <span className="font-mono-num text-[11px] opacity-80">{step.count}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Search input */}
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              ref={searchInputRef}
              type="text"
              value={activeFilters.search}
              onChange={(e) => updateFilters({ search: e.target.value })}
              placeholder="Rechercher…  (/)"
              className="h-8 w-[150px] xl:w-[185px] rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)] pr-7 pl-8 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-colors focus:border-[var(--accent)] focus:bg-[var(--bg-surface)]"
            />
            {activeFilters.search && (
              <button
                type="button"
                onClick={() => updateFilters({ search: "" })}
                className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                aria-label="Effacer la recherche"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Unified Filters & Quick Lenses Popover */}
          <Popover.Root>
            <Popover.Trigger asChild>
              <button
                type="button"
                className={cn(
                  "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[9px] border px-3 text-[12px] font-medium transition-colors",
                  activeThresholdCount > 0
                    ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
                )}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>Filtres</span>
                {activeThresholdCount > 0 && (
                  <span className="font-mono-num rounded-full bg-[var(--accent)] px-1.5 py-0.5 text-[10px] leading-none font-semibold text-white">
                    {activeThresholdCount}
                  </span>
                )}
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="start"
                sideOffset={8}
                className="z-50 w-[330px] space-y-3 rounded-[14px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3.5 text-[var(--text-primary)]"
                style={{ boxShadow: "var(--shadow-popover)" }}
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] font-semibold">Raccourcis scientifiques</span>
                    {activeThresholdCount > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          updateFilters({
                            minPlddt: null,
                            maxMrmsd: null,
                            maxRmsd: null,
                            minIptm: null,
                            minSwitch: null,
                            minBindProb: null,
                            maxMdLig: null,
                          })
                        }
                        className="cursor-pointer text-[11.5px] font-medium text-[var(--accent)] hover:underline"
                      >
                        Effacer tout
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        updateFilters(
                          isLensHighConf
                            ? { minPlddt: null, maxMrmsd: null }
                            : { minPlddt: 90, maxMrmsd: 1.0 },
                        )
                      }
                      className={cn(
                        "h-7 cursor-pointer rounded-full border px-2.5 text-[11.5px] font-medium transition-colors",
                        isLensHighConf
                          ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                          : "border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                      )}
                    >
                      pLDDT ≥ 90 &amp; mRMSD ≤ 1
                    </button>
                    {funnelCounts.allostery > 0 && (
                      <button
                        type="button"
                        onClick={() => updateFilters({ minSwitch: isLensSwitch ? null : 20 })}
                        className={cn(
                          "h-7 cursor-pointer rounded-full border px-2.5 text-[11.5px] font-medium transition-colors",
                          isLensSwitch
                            ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                        )}
                      >
                        Switch ≥ 20
                      </button>
                    )}
                    {funnelCounts.boltz2 > 0 && (
                      <button
                        type="button"
                        onClick={() => updateFilters({ minBindProb: isLensBoltz2 ? null : 0.45 })}
                        className={cn(
                          "h-7 cursor-pointer rounded-full border px-2.5 text-[11.5px] font-medium transition-colors",
                          isLensBoltz2
                            ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                        )}
                      >
                        P(bind) ≥ 0.45
                      </button>
                    )}
                    {funnelCounts.md > 0 && (
                      <button
                        type="button"
                        onClick={() => updateFilters({ maxMdLig: isLensMd ? null : 3.5 })}
                        className={cn(
                          "h-7 cursor-pointer rounded-full border px-2.5 text-[11.5px] font-medium transition-colors",
                          isLensMd
                            ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                        )}
                      >
                        MD Lig ≤ 3.5 Å
                      </button>
                    )}
                  </div>
                </div>

                <div className="border-t border-[var(--border)] pt-2.5">
                  <div className="mb-2 text-[11.5px] font-semibold text-[var(--text-secondary)]">
                    Seuils numériques précis
                  </div>
                  <div className="grid grid-cols-1 gap-1.5">
                    <ThresholdField
                      label="pLDDT moyen ≥"
                      value={activeFilters.minPlddt}
                      placeholder="85"
                      step="1"
                      onChange={(v) => updateFilters({ minPlddt: v })}
                    />
                    <ThresholdField
                      label="mRMSD motif ≤"
                      value={activeFilters.maxMrmsd}
                      placeholder="1.5"
                      step="0.1"
                      unit="Å"
                      onChange={(v) => updateFilters({ maxMrmsd: v })}
                    />
                    <ThresholdField
                      label="RMSD global ≤"
                      value={activeFilters.maxRmsd}
                      placeholder="2.0"
                      step="0.1"
                      unit="Å"
                      onChange={(v) => updateFilters({ maxRmsd: v })}
                    />
                    <ThresholdField
                      label="ipTM interface ≥"
                      value={activeFilters.minIptm}
                      placeholder="0.50"
                      step="0.05"
                      onChange={(v) => updateFilters({ minIptm: v })}
                    />
                    <ThresholdField
                      label="Switch ON/OFF ≥"
                      value={activeFilters.minSwitch}
                      placeholder="20"
                      step="1"
                      onChange={(v) => updateFilters({ minSwitch: v })}
                    />
                    <ThresholdField
                      label="Boltz-2 P(bind) ≥"
                      value={activeFilters.minBindProb}
                      placeholder="0.45"
                      step="0.05"
                      onChange={(v) => updateFilters({ minBindProb: v })}
                    />
                    <ThresholdField
                      label="MD Holo Lig ≤"
                      value={activeFilters.maxMdLig}
                      placeholder="3.5"
                      step="0.2"
                      unit="Å"
                      onChange={(v) => updateFilters({ maxMdLig: v })}
                    />
                  </div>
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>

          {/* Active threshold chips (only shown when active) */}
          {activeThresholdChips.map((chip) => (
            <Badge key={chip.label} tone="accent" mono>
              {chip.label}
              <button
                type="button"
                onClick={chip.onClear}
                className="ml-0.5 cursor-pointer hover:text-[var(--text-primary)]"
                aria-label={`Retirer ${chip.label}`}
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          ))}

          {activeFilters.brushedVariantNames && activeFilters.brushedVariantNames.length > 0 && (
            <Badge tone="accent" mono>
              Brush: {activeFilters.brushedVariantNames.length}
              <button
                type="button"
                onClick={() => updateFilters({ brushedVariantNames: null })}
                className="ml-0.5 cursor-pointer hover:text-[var(--text-primary)]"
                aria-label="Effacer le filtre brush"
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          )}

          {totalActiveFilterCount > 0 && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-[11.5px] text-[var(--text-muted)]"
              onClick={handleResetAllFilters}
            >
              <RotateCcw className="h-3 w-3" />
              Reset
            </Button>
          )}
        </div>

        {/* Right: Top #1 Spotlight Pill + Animated Counter */}
        <div className="flex shrink-0 items-center gap-2 text-[12px]">
          {topCandidate && (
            <button
              type="button"
              onClick={() => {
                setSelectedVariantId(topCandidate.variant_name);
                if (layoutMode === "table") applyLayoutMode("balanced");
              }}
              title="Inspecter le meilleur candidat du run"
              className="hidden cursor-pointer items-center gap-1.5 rounded-full bg-[var(--status-warn-soft)] px-2.5 py-1 text-[11.5px] font-medium transition-opacity hover:opacity-85 2xl:inline-flex"
            >
              <Trophy className="h-3.5 w-3.5 text-[var(--status-warn)]" />
              <span
                className="font-mono-num max-w-[145px] truncate text-[var(--text-primary)]"
                title={topCandidate.variant_name}
              >
                {shortVariantLabel(topCandidate.variant_name, currentRunId)}
              </span>
              <span className="font-mono-num font-semibold text-[var(--accent)]">
                {parseNum(topCandidate.composite_score)?.toFixed(1) ?? "—"}
              </span>
            </button>
          )}

          <div className="flex items-center gap-1.5 rounded-full bg-[var(--bg-subtle)] px-3 py-1">
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span
                key={filteredRows.length}
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 4 }}
                transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                className="font-mono-num font-semibold text-[var(--accent)]"
              >
                {filteredRows.length}
              </motion.span>
            </AnimatePresence>
            <span className="font-mono-num text-[var(--text-muted)]">/ {allRows.length}</span>
          </div>
        </div>
      </div>

      {/* Main Content Floating Bento Split Panes */}
      <div className="min-h-0 flex-1 overflow-hidden px-6 pb-5">
        {runsQuery.isLoading || (currentRunId && detailQuery.isLoading) ? (
          <div className="grid h-full grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="flex flex-col gap-4 lg:col-span-2">
              <Skeleton className="h-[300px] w-full rounded-[14px]" />
              <Skeleton className="h-[260px] w-full rounded-[14px]" />
            </div>
            <Skeleton className="h-full w-full rounded-[14px]" />
          </div>
        ) : detailQuery.isError ? (
          <div className="bento-card flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
            <p className="text-[13.5px] font-medium text-[var(--status-fail)]">
              Impossible de charger les données de la campagne.
            </p>
            <p className="max-w-md text-[12px] text-[var(--text-muted)]">
              {detailQuery.error instanceof Error
                ? detailQuery.error.message
                : "Erreur inconnue."}
            </p>
            <Button size="sm" onClick={handleRefresh}>
              <RefreshCw className="h-3.5 w-3.5" />
              Réessayer
            </Button>
          </div>
        ) : !currentRunId || runs.length === 0 ? (
          <div className="bento-card flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
            <BarChart3 className="h-8 w-8 text-[var(--text-muted)]" />
            <p className="text-[14.5px] font-semibold text-[var(--text-primary)]">
              Aucune campagne disponible
            </p>
            <p className="max-w-md text-[12.5px] text-[var(--text-muted)]">
              Lancez un pipeline dans Pipeline Studio ou activez le mode démo pour explorer un jeu de
              520 designs réalistes.
            </p>
          </div>
        ) : layoutMode === "table" ? (
          <div className="bento-card h-full overflow-hidden">
            <VirtualizedVariantTable
              runId={currentRunId}
              rows={filteredRows}
              onRowDoubleClick={() => applyLayoutMode("balanced")}
            />
          </div>
        ) : (
          <PanelGroup
            ref={hGroupRef}
            direction="horizontal"
            autoSaveId="optobind-explorer-h-v4"
          >
            {/* Left Pane: Focus 3D gives 100% height to the variant table; Balanced & Analytics split Charts / Table cleanly */}
            <Panel defaultSize={56} minSize={26}>
              {layoutMode === "focus3d" ? (
                <div className="bento-card h-full min-h-0 overflow-hidden">
                  <VirtualizedVariantTable
                    runId={currentRunId}
                    rows={filteredRows}
                    onRowDoubleClick={() => applyLayoutMode("balanced")}
                  />
                </div>
              ) : (
                <PanelGroup
                  ref={vGroupRef}
                  direction="vertical"
                  autoSaveId="optobind-explorer-v-v4"
                >
                  <Panel defaultSize={47} minSize={26}>
                    <div className="bento-card flex h-full min-h-0 flex-col overflow-hidden">
                      {/* Clean segmented header: Scatter Pareto OR Distributions — NEVER stacked overlapping */}
                      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-subtle)]/40 px-3 py-1.5">
                        <div className="inline-flex items-center gap-0.5 rounded-[8px] bg-[var(--bg-subtle)] p-0.5">
                          <button
                            type="button"
                            onClick={() => setChartTab("scatter")}
                            className={cn(
                              "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-[6px] px-2.5 text-[11.5px] font-medium transition-colors",
                              chartTab === "scatter"
                                ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-[0_1px_2px_rgba(15,23,42,0.1)]"
                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                            )}
                          >
                            <ScatterChart className="h-3.5 w-3.5" />
                            <span>Nuage Pareto</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setChartTab("distributions")}
                            className={cn(
                              "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-[6px] px-2.5 text-[11.5px] font-medium transition-colors",
                              chartTab === "distributions"
                                ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-[0_1px_2px_rgba(15,23,42,0.1)]"
                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                            )}
                          >
                            <BarChart3 className="h-3.5 w-3.5" />
                            <span>Distributions</span>
                          </button>
                        </div>
                        <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                          {chartTab === "scatter"
                            ? "Clic : inspecter · Double-clic : comparer"
                            : "pLDDT · mRMSD · Score / Switch / B2 / MD"}
                        </span>
                      </div>

                      <div className="min-h-0 flex-1 overflow-hidden">
                        {chartTab === "scatter" ? (
                          <ScatterParetoChart allRows={allRows} filteredRows={filteredRows} />
                        ) : (
                          <DistributionHistograms allRows={allRows} filteredRows={filteredRows} />
                        )}
                      </div>
                    </div>
                  </Panel>

                  <PanelResizeHandle />

                  <Panel defaultSize={53} minSize={24}>
                    <div className="bento-card h-full min-h-0 overflow-hidden">
                      <VirtualizedVariantTable runId={currentRunId} rows={filteredRows} />
                    </div>
                  </Panel>
                </PanelGroup>
              )}
            </Panel>

            <PanelResizeHandle />

            {/* Right Pane: Synced Variant Inspector */}
            <Panel defaultSize={44} minSize={26}>
              <div className="bento-card h-full min-h-0 overflow-hidden">
                {inspectorSlot({
                  runId: currentRunId,
                  variant: selectedVariant,
                  rankIndex: selectedRankIndex,
                  totalCount: filteredRows.length,
                  onPrevVariant: handleSelectPrev,
                  onNextVariant: handleSelectNext,
                  isFocus3D: layoutMode === "focus3d",
                  onToggleFocus3D: () =>
                    applyLayoutMode(layoutMode === "focus3d" ? "balanced" : "focus3d"),
                })}
              </div>
            </Panel>
          </PanelGroup>
        )}
      </div>
    </div>
  );
}
