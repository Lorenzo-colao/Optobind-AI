import * as React from "react";
import * as Popover from "@radix-ui/react-popover";
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import {
  BarChart3,
  ChevronDown,
  Download,
  FileSpreadsheet,
  FolderArchive,
  ListOrdered,
  Loader2,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Table2,
  X,
} from "lucide-react";
import {
  Panel,
  PanelGroup,
  PanelResizeHandle,
  type ImperativePanelGroupHandle,
} from "react-resizable-panels";
import { api, isApiMockMode } from "@/api/client";
import type { ExportFormat, VariantRow } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import { Badge, Button, Skeleton, cn } from "@/ui/design-system";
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

type LayoutMode = "ranking" | "charts" | "table";
type FunnelStage = "all" | "validated" | "allostery" | "boltz2" | "md" | "passed";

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
}> = [
  { id: "ranking", label: "Liste", icon: ListOrdered },
  { id: "charts", label: "Graphiques", icon: BarChart3 },
  { id: "table", label: "Tableur", icon: Table2 },
];

export function AnalyticsExplorerView({ inspectorSlot }: AnalyticsExplorerViewProps) {
  const currentRunId = useStudioStore((s) => s.currentRunId);
  const setCurrentRunId = useStudioStore((s) => s.setCurrentRunId);
  const setActiveView = useStudioStore((s) => s.setActiveView);
  const setActiveJobId = useStudioStore((s) => s.setActiveJobId);
  const setLiveJobStatus = useStudioStore((s) => s.setLiveJobStatus);
  const setLiveJobError = useStudioStore((s) => s.setLiveJobError);
  const selectedVariantId = useStudioStore((s) => s.selectedVariantId);
  const setSelectedVariantId = useStudioStore((s) => s.setSelectedVariantId);
  const activeFilters = useStudioStore((s) => s.activeFilters);
  const updateFilters = useStudioStore((s) => s.updateFilters);
  const resetFilters = useStudioStore((s) => s.resetFilters);
  const mockMode = useStudioStore((s) => s.mockMode);

  const compareSelection = useStudioStore((s) => s.compareSelection);
  const [layoutMode, setLayoutMode] = React.useState<LayoutMode>("ranking");
  const [expanded3D, setExpanded3D] = React.useState(false);
  const [funnelStage, setFunnelStage] = React.useState<FunnelStage>("validated");
  const [exportingSubset, setExportingSubset] = React.useState<ExportFormat | null>(null);

  const hGroupRef = React.useRef<ImperativePanelGroupHandle | null>(null);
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

  // Default to validated 3D designs when switching runs (hides empty Pending rows)
  React.useEffect(() => {
    setFunnelStage("validated");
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

  const effectiveFunnelStage: FunnelStage =
    funnelStage === "validated" && funnelCounts.validated === 0 ? "all" : funnelStage;

  const filteredRows = React.useMemo(() => {
    const base = applyFilters(allRows, activeFilters);
    if (effectiveFunnelStage === "validated") return base.filter(isValidated);
    if (effectiveFunnelStage === "passed") return base.filter(isPassed);
    if (effectiveFunnelStage === "allostery") return base.filter(hasAllostery);
    if (effectiveFunnelStage === "boltz2") return base.filter(hasBoltz2);
    if (effectiveFunnelStage === "md") return base.filter(hasMd);
    return base;
  }, [allRows, activeFilters, effectiveFunnelStage]);

  const selectedVariant = React.useMemo(() => {
    if (!selectedVariantId) return null;
    return (
      allRows.find((r) => r.variant_name === selectedVariantId) ??
      allRows.find((r) => r.variant_name.endsWith(`_${selectedVariantId}`)) ??
      null
    );
  }, [allRows, selectedVariantId]);

  // Normalize short variant IDs (e.g. opened from Run en direct) to the exact full variant_name
  React.useEffect(() => {
    if (selectedVariant && selectedVariantId && selectedVariant.variant_name !== selectedVariantId) {
      setSelectedVariantId(selectedVariant.variant_name);
    }
  }, [selectedVariant, selectedVariantId, setSelectedVariantId]);

  const selectedRankIndex = React.useMemo(() => {
    const targetName = selectedVariant?.variant_name ?? selectedVariantId;
    if (!targetName) return null;
    const idx = filteredRows.findIndex((r) => r.variant_name === targetName);
    return idx >= 0 ? idx : null;
  }, [filteredRows, selectedVariant, selectedVariantId]);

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
    setExpanded3D(false);
  }, []);

  const toggleExpand3D = React.useCallback(() => {
    setExpanded3D((prev) => {
      const next = !prev;
      window.requestAnimationFrame(() => {
        try {
          hGroupRef.current?.setLayout(next ? [32, 68] : [47, 53]);
        } catch {
          /* ignore */
        }
      });
      return next;
    });
  }, []);

  const handleFunnelClick = (stage: FunnelStage) => {
    setFunnelStage(stage);
    updateFilters({ status: "all" });
  };

  const handleResetAllFilters = () => {
    resetFilters();
    setFunnelStage(funnelCounts.validated > 0 ? "validated" : "all");
  };

  const handleOpenLiveRun = () => {
    if (!currentRunId) return;
    setLiveJobError(null);
    setLiveJobStatus(null);
    setActiveJobId(currentRunId);
    setActiveView("live-run");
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

  const isNonDefaultStage =
    effectiveFunnelStage !== (funnelCounts.validated > 0 ? "validated" : "all");

  const totalActiveFilterCount =
    countActiveFilters(activeFilters) + (isNonDefaultStage ? 1 : 0);

  const runs = runsQuery.data ?? [];

  const handleRefresh = () => {
    runsQuery.refetch();
    if (currentRunId) detailQuery.refetch();
  };

  const subsetExportTargets = React.useMemo(() => {
    if (compareSelection.length > 0) return compareSelection;
    return filteredRows.map((r) => r.variant_name);
  }, [compareSelection, filteredRows]);

  const handleExportSubset = async (format: ExportFormat) => {
    if (!currentRunId || subsetExportTargets.length === 0) return;
    setExportingSubset(format);
    try {
      const blob = await api.exportVariants(currentRunId, subsetExportTargets, format);
      const ext = format === "pdb_zip" ? "pdb.zip" : format;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${currentRunId}_${subsetExportTargets.length}variants.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally {
      setExportingSubset(null);
    }
  };

  const STAGE_LABELS: Record<FunnelStage, string> = {
    all: "Tous",
    validated: "Validés 3D",
    allostery: "Allostérie",
    boltz2: "Boltz-2",
    md: "MD 310 K",
    passed: "PASS",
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
      {/* Editorial Command Header matching Vue d'ensemble, Cible & Contigs, Pipeline Studio & Live Run */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-4 border-b border-[var(--border)] bg-[var(--bg-surface)] px-7 py-4">
        <div className="min-w-0 space-y-1">
          <h1 className="font-[var(--font-display)] text-[20px] font-bold leading-tight tracking-[-0.025em] text-[var(--text-primary)]">
            Explorateur
          </h1>
          <p className="font-mono-num text-[12.5px] leading-snug text-[var(--text-secondary)]">
            {detailQuery.data?.summary
              ? `${detailQuery.data.summary.n_validated} validés 3D · ${detailQuery.data.summary.n_passed} PASS · ${detailQuery.data.summary.n_total} designs au total`
              : "Classement des candidats, analyse Pareto et inspection 3D"}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {/* Run selector */}
          <select
            value={currentRunId ?? ""}
            onChange={(e) => setCurrentRunId(e.target.value || null)}
            aria-label="Sélectionner un run"
            className="ui-select font-mono-num h-9 max-w-[235px] truncate pl-3 text-[12.5px]"
          >
            {runs.length === 0 && <option value="">Aucun run disponible</option>}
            {runs.map((r) => (
              <option key={r.run_id} value={r.run_id}>
                {r.run_id} ({r.n_validated} val. · {r.n_passed} PASS)
              </option>
            ))}
          </select>

          {/* Workspace Layout Switcher */}
          <div
            role="group"
            aria-label="Disposition de l’explorateur"
            className="seg-track hidden md:inline-flex"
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
                    "relative inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] font-medium transition-colors",
                    active
                      ? "text-[var(--text-primary)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                  )}
                  title={`Vue ${opt.label}`}
                >
                  {active && (
                    <motion.span
                      layoutId="explorer-layout-pill"
                      transition={{ type: "spring", stiffness: 420, damping: 34, mass: 0.9 }}
                      className="absolute inset-0 rounded-[7px] bg-[var(--bg-pill-active)] shadow-[var(--shadow-pill-active)]"
                    />
                  )}
                  <Icon className={cn("relative z-10 h-3.5 w-3.5", active && "text-[var(--accent)]")} />
                  <span className="relative z-10 hidden xl:inline">{opt.label}</span>
                </button>
              );
            })}
          </div>

          {currentRunId && (
            <Button
              size="sm"
              variant="secondary"
              onClick={handleOpenLiveRun}
              title="Ouvrir le suivi de cette campagne dans Run en direct"
              className="h-9 px-3 text-[12.5px]"
            >
              <Radio className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span className="hidden lg:inline">Suivi</span>
            </Button>
          )}

          <Button
            size="icon"
            variant="secondary"
            onClick={handleRefresh}
            title="Rafraîchir les données du run"
            aria-label="Rafraîchir"
            className="h-9 w-9"
          >
            <RefreshCw
              className={cn(
                "h-3.5 w-3.5",
                (runsQuery.isFetching || detailQuery.isFetching) && "animate-spin",
              )}
            />
          </Button>

          {/* Unified Single Export Popover */}
          <Popover.Root>
            <Popover.Trigger asChild>
              <Button size="sm" variant="secondary" disabled={!currentRunId} className="h-9 px-3 text-[12.5px]">
                {exportingSubset ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                <span className="hidden sm:inline">Exporter</span>
                <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              </Button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="end"
                sideOffset={6}
                className="z-50 w-[235px] rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1.5 text-[12px] text-[var(--text-primary)]"
                style={{ boxShadow: "var(--shadow-popover)" }}
              >
                <div className="px-2 py-1 text-[10.5px] font-semibold text-[var(--text-muted)]">
                  {compareSelection.length > 0
                    ? `Sélection (${compareSelection.length} designs)`
                    : `Liste filtrée (${filteredRows.length} designs)`}
                </div>
                {(
                  [
                    ["fasta", "Séquences FASTA (.fasta)"],
                    ["csv", "Tableau CSV filtré (.csv)"],
                    ["pdb_zip", "Structures PDB (.zip)"],
                  ] as Array<[ExportFormat, string]>
                ).map(([fmt, label]) => (
                  <button
                    key={fmt}
                    type="button"
                    disabled={exportingSubset !== null || subsetExportTargets.length === 0}
                    onClick={() => handleExportSubset(fmt)}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[11.5px] hover:bg-[var(--bg-hover)] disabled:opacity-45"
                  >
                    <span>{label}</span>
                    {exportingSubset === fmt && <Loader2 className="h-3 w-3 animate-spin" />}
                  </button>
                ))}

                <div className="my-1.5 border-t border-[var(--border)]" />
                <div className="px-2 py-1 text-[10.5px] font-semibold text-[var(--text-muted)]">
                  Rapport complet du run
                </div>
                <button
                  type="button"
                  onClick={() => currentRunId && triggerRunDownload(currentRunId, "csv")}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[11.5px] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>Rapport CSV complet</span>
                </button>
                <button
                  type="button"
                  onClick={() => currentRunId && triggerRunDownload(currentRunId, "xlsx")}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[11.5px] hover:bg-[var(--bg-hover)]"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>Classeur Excel (.xlsx)</span>
                </button>
                <button
                  type="button"
                  onClick={() => currentRunId && triggerRunDownload(currentRunId, "zip")}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[11.5px] hover:bg-[var(--bg-hover)]"
                >
                  <FolderArchive className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>Archive ZIP complète</span>
                </button>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
      </header>

      {/* Reusable crisp single-row Search + Unified Filter Popover (lives INSIDE the left pane — no extra stacked bar!) */}
      {(() => {
        const inlineFilterControls = (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            <div className="relative min-w-[115px] flex-1 max-w-[200px]">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                ref={searchInputRef}
                type="text"
                value={activeFilters.search}
                onChange={(e) => updateFilters({ search: e.target.value })}
                placeholder="Chercher…"
                className="h-8 w-full rounded-[8px] border border-[var(--border)] bg-[var(--bg-track)] pr-7 pl-8 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-colors focus:border-[var(--accent)] focus:bg-[var(--bg-surface)]"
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

            {/* Unified Filter Popover: Stage + Quick Lenses + Numeric Thresholds */}
            <Popover.Root>
              <Popover.Trigger asChild>
                <button
                  type="button"
                  data-active={isNonDefaultStage || activeThresholdCount > 0}
                  className="pill-toggle h-8 shrink-0 px-2.5 text-[11.5px]"
                  title="Filtrer les designs par étape du pipeline ou seuils numériques"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span className="font-medium text-[var(--text-primary)]">
                    {STAGE_LABELS[effectiveFunnelStage]}
                  </span>
                  <span className="font-mono-num text-[11px] text-[var(--accent)]">
                    ({filteredRows.length})
                  </span>
                  {activeThresholdCount > 0 && (
                    <span className="font-mono-num rounded-full bg-[var(--accent-solid)] px-1.5 py-0.5 text-[10px] leading-none font-semibold text-white">
                      +{activeThresholdCount}
                    </span>
                  )}
                  <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  align="start"
                  sideOffset={8}
                  className="z-50 w-[340px] space-y-3 rounded-[14px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3.5 text-[var(--text-primary)]"
                  style={{ boxShadow: "var(--shadow-popover)" }}
                >
                  {/* Step 1: Pipeline Stage */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
                        Filtrer par étape du pipeline
                      </span>
                      {totalActiveFilterCount > 0 && (
                        <button
                          type="button"
                          onClick={handleResetAllFilters}
                          className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--accent)] hover:underline"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Tout réinitialiser
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: "all", label: "Tous", count: funnelCounts.all },
                          { id: "validated", label: "Validés 3D", count: funnelCounts.validated },
                          { id: "allostery", label: "Allostérie", count: funnelCounts.allostery },
                          { id: "boltz2", label: "Boltz-2", count: funnelCounts.boltz2 },
                          { id: "md", label: "MD 310 K", count: funnelCounts.md },
                          { id: "passed", label: "PASS", count: funnelCounts.passed },
                        ] as const
                      ).map((step) => {
                        const active = effectiveFunnelStage === step.id;
                        const disabled = step.count === 0 && step.id !== "all";
                        return (
                          <button
                            key={step.id}
                            type="button"
                            disabled={disabled}
                            data-active={active}
                            onClick={() => handleFunnelClick(step.id)}
                            className="pill-toggle h-7 justify-between px-2 text-[11px] disabled:opacity-35"
                          >
                            <span className="truncate">{step.label}</span>
                            <span className="font-mono-num text-[10.5px] opacity-80">{step.count}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Step 2: Scientific Shortcuts */}
                  <div className="space-y-1.5 border-t border-[var(--border)] pt-2.5">
                    <div className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
                      Raccourcis scientifiques
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        data-active={isLensHighConf}
                        onClick={() =>
                          updateFilters(
                            isLensHighConf
                              ? { minPlddt: null, maxMrmsd: null }
                              : { minPlddt: 90, maxMrmsd: 1.0 },
                          )
                        }
                        className="pill-toggle h-7 px-2.5 text-[11px]"
                      >
                        pLDDT ≥ 90 &amp; mRMSD ≤ 1
                      </button>
                      {funnelCounts.allostery > 0 && (
                        <button
                          type="button"
                          data-active={isLensSwitch}
                          onClick={() => updateFilters({ minSwitch: isLensSwitch ? null : 20 })}
                          className="pill-toggle h-7 px-2.5 text-[11px]"
                        >
                          Switch ≥ 20
                        </button>
                      )}
                      {funnelCounts.boltz2 > 0 && (
                        <button
                          type="button"
                          data-active={isLensBoltz2}
                          onClick={() => updateFilters({ minBindProb: isLensBoltz2 ? null : 0.45 })}
                          className="pill-toggle h-7 px-2.5 text-[11px]"
                        >
                          P(bind) ≥ 0.45
                        </button>
                      )}
                      {funnelCounts.md > 0 && (
                        <button
                          type="button"
                          data-active={isLensMd}
                          onClick={() => updateFilters({ maxMdLig: isLensMd ? null : 3.5 })}
                          className="pill-toggle h-7 px-2.5 text-[11px]"
                        >
                          MD Lig ≤ 3.5 Å
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Step 3: Exact Numeric Thresholds */}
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

            {totalActiveFilterCount > 0 && (
              <button
                type="button"
                onClick={handleResetAllFilters}
                title="Réinitialiser tous les filtres"
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-[7px] px-2 text-[11px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Reset</span>
              </button>
            )}
          </div>
        );

        const activeChipsRow =
          activeThresholdChips.length > 0 ||
          (activeFilters.brushedVariantNames && activeFilters.brushedVariantNames.length > 0) ? (
            <div className="mx-6 mb-2.5 flex shrink-0 flex-wrap items-center gap-1.5">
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
                  Zone sélectionnée : {activeFilters.brushedVariantNames.length}
                  <button
                    type="button"
                    onClick={() => updateFilters({ brushedVariantNames: null })}
                    className="ml-0.5 cursor-pointer hover:text-[var(--text-primary)]"
                    aria-label="Effacer la sélection graphique"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </Badge>
              )}
            </div>
          ) : null;

        return (
          <>
            {activeChipsRow}

            {/* Main Content — Calm 2-Zone Master-Detail Split */}
            <div className="min-h-0 flex-1 overflow-hidden px-7 py-4">
              {runsQuery.isLoading || (currentRunId && detailQuery.isLoading) ? (
                <div className="grid h-full grid-cols-1 gap-4 lg:grid-cols-2">
                  <Skeleton className="h-full w-full rounded-[14px]" />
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
                    toolbarLeft={inlineFilterControls}
                    onRowDoubleClick={() => applyLayoutMode("ranking")}
                  />
                </div>
              ) : (
                <PanelGroup
                  ref={hGroupRef}
                  direction="horizontal"
                  autoSaveId="optobind-explorer-h-v7"
                >
                  {/* Left Pane: Full-height Liste OR Full-height Graphiques */}
                  <Panel defaultSize={47} minSize={30}>
                    {layoutMode === "ranking" ? (
                      <div className="bento-card h-full min-h-0 overflow-hidden">
                        <VirtualizedVariantTable
                          runId={currentRunId}
                          rows={filteredRows}
                          toolbarLeft={inlineFilterControls}
                        />
                      </div>
                    ) : (
                      <div className="flex h-full min-h-0 flex-col gap-3 overflow-hidden">
                        <div className="bento-card flex shrink-0 items-center justify-between gap-2 px-3 py-2">
                          {inlineFilterControls}
                        </div>
                        <div className="bento-card min-h-0 flex-[1.35] overflow-hidden">
                          <ScatterParetoChart allRows={allRows} filteredRows={filteredRows} />
                        </div>
                        <div className="bento-card min-h-[190px] flex-1 overflow-hidden">
                          <DistributionHistograms allRows={allRows} filteredRows={filteredRows} />
                        </div>
                      </div>
                    )}
                  </Panel>

                  <PanelResizeHandle />

                  {/* Right Pane: Serene Hero 3D Variant Inspector */}
                  <Panel defaultSize={53} minSize={34}>
                    <div className="bento-card h-full min-h-0 overflow-hidden">
                      {inspectorSlot({
                        runId: currentRunId,
                        variant: selectedVariant,
                        rankIndex: selectedRankIndex,
                        totalCount: filteredRows.length,
                        onPrevVariant: handleSelectPrev,
                        onNextVariant: handleSelectNext,
                        isFocus3D: expanded3D,
                        onToggleFocus3D: toggleExpand3D,
                      })}
                    </div>
                  </Panel>
                </PanelGroup>
              )}
            </div>
          </>
        );
      })()}
    </div>
  );
}
