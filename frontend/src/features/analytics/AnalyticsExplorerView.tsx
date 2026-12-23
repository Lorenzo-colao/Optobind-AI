import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import {
  BarChart3,
  ChevronDown,
  ChevronUp,
  Download,
  FileSpreadsheet,
  FolderArchive,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { api, isApiMockMode } from "@/api/client";
import type { VariantRow } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import { Badge, Button, PanelHeader, Skeleton, cn } from "@/ui/design-system";
import { DistributionHistograms } from "./DistributionHistograms";
import { ScatterParetoChart } from "./ScatterParetoChart";
import { VirtualizedVariantTable } from "./VirtualizedVariantTable";
import { applyFilters, countActiveFilters, isPassed, isValidated } from "./metrics";

export interface AnalyticsExplorerViewProps {
  inspectorSlot: (props: { runId: string; variant: VariantRow | null }) => React.ReactNode;
}

interface ThresholdFieldProps {
  label: string;
  value: number | null;
  placeholder: string;
  step?: string;
  onChange: (val: number | null) => void;
}

function ThresholdField({ label, value, placeholder, step = "0.1", onChange }: ThresholdFieldProps) {
  return (
    <label className="flex h-6 shrink-0 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-1.5 text-[11px] focus-within:border-[var(--accent)]">
      <span className="whitespace-nowrap text-[var(--text-muted)]">{label}</span>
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
        className="font-mono-num w-11 bg-transparent text-right text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]/60 outline-none"
      />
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

export function AnalyticsExplorerView({ inspectorSlot }: AnalyticsExplorerViewProps) {
  const currentRunId = useStudioStore((s) => s.currentRunId);
  const setCurrentRunId = useStudioStore((s) => s.setCurrentRunId);
  const selectedVariantId = useStudioStore((s) => s.selectedVariantId);
  const setSelectedVariantId = useStudioStore((s) => s.setSelectedVariantId);
  const activeFilters = useStudioStore((s) => s.activeFilters);
  const updateFilters = useStudioStore((s) => s.updateFilters);
  const resetFilters = useStudioStore((s) => s.resetFilters);
  const mockMode = useStudioStore((s) => s.mockMode);

  const [histogramsOpen, setHistogramsOpen] = React.useState(true);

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

  const detailQuery = useQuery({
    queryKey: ["run-detail", currentRunId, mockMode],
    queryFn: () => api.getRunDetail(currentRunId!),
    enabled: Boolean(currentRunId),
    staleTime: 30_000,
  });

  const allRows = detailQuery.data?.variants ?? [];

  const filteredRows = React.useMemo(
    () => applyFilters(allRows, activeFilters),
    [allRows, activeFilters],
  );

  const statusCounts = React.useMemo(() => {
    let validated = 0;
    let passed = 0;
    for (const r of allRows) {
      if (isValidated(r)) validated++;
      if (isPassed(r)) passed++;
    }
    return { all: allRows.length, validated, passed };
  }, [allRows]);

  const selectedVariant = React.useMemo(() => {
    if (!selectedVariantId) return null;
    return allRows.find((r) => r.variant_name === selectedVariantId) ?? null;
  }, [allRows, selectedVariantId]);

  // Auto-select top candidate once a run loads if nothing is selected
  React.useEffect(() => {
    if (allRows.length === 0 || selectedVariantId) return;
    const firstPass = allRows.find((r) => isPassed(r)) ?? allRows[0];
    if (firstPass) setSelectedVariantId(firstPass.variant_name);
  }, [allRows, selectedVariantId, setSelectedVariantId]);

  const activeFilterCount = countActiveFilters(activeFilters);
  const runs = runsQuery.data ?? [];

  const handleRefresh = () => {
    runsQuery.refetch();
    if (currentRunId) detailQuery.refetch();
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]">
      {/* Top Bar */}
      <PanelHeader
        title="Explorateur & Analytics"
        subtitle={
          detailQuery.data?.summary
            ? `${detailQuery.data.summary.n_total} designs · ${detailQuery.data.summary.n_validated} validés 3D · ${detailQuery.data.summary.n_passed} PASS`
            : "Analyse Pareto, filtrage multi-critères et inspection 3D"
        }
        actions={
          <>
            <select
              value={currentRunId ?? ""}
              onChange={(e) => setCurrentRunId(e.target.value || null)}
              aria-label="Sélectionner un run"
              className="font-mono-num h-[var(--control-height)] max-w-[260px] rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
            >
              {runs.length === 0 && <option value="">Aucun run disponible</option>}
              {runs.map((r) => (
                <option key={r.run_id} value={r.run_id}>
                  {r.run_id} ({r.n_passed}/{r.n_total})
                </option>
              ))}
            </select>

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

            <div className="hidden items-center gap-1 border-l border-[var(--border)] pl-2 sm:flex">
              <Button
                size="sm"
                variant="subtle"
                disabled={!currentRunId}
                onClick={() => currentRunId && triggerRunDownload(currentRunId, "csv")}
                title="Télécharger report.csv complet"
              >
                <Download className="h-3.5 w-3.5" />
                CSV
              </Button>
              <Button
                size="sm"
                variant="subtle"
                disabled={!currentRunId}
                onClick={() => currentRunId && triggerRunDownload(currentRunId, "xlsx")}
                title="Télécharger report.xlsx complet"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                XLSX
              </Button>
              <Button
                size="sm"
                variant="subtle"
                disabled={!currentRunId}
                onClick={() => currentRunId && triggerRunDownload(currentRunId, "zip")}
                title="Télécharger l'archive ZIP complète du run"
              >
                <FolderArchive className="h-3.5 w-3.5" />
                ZIP
              </Button>
            </div>
          </>
        }
      />

      {/* Dynamic Multi-Criteria Filter Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-surface)] px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Status segmented chips */}
          <div className="flex items-center rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5">
            {(
              [
                ["all", "Tous", statusCounts.all],
                ["validated", "Validés 3D", statusCounts.validated],
                ["passed", "PASS", statusCounts.passed],
              ] as const
            ).map(([status, label, count]) => {
              const active = activeFilters.status === status;
              return (
                <button
                  key={status}
                  type="button"
                  onClick={() => updateFilters({ status })}
                  className={cn(
                    "relative inline-flex h-5 items-center gap-1 rounded-[4px] px-2 text-[11px] font-medium transition-colors cursor-pointer",
                    active
                      ? "text-[var(--text-primary)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]",
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId="analytics-status-pill"
                      transition={{ type: "spring", stiffness: 420, damping: 34, mass: 0.9 }}
                      className="absolute inset-0 rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg-surface)]"
                    />
                  )}
                  <span className="relative z-10">{label}</span>
                  <span className="font-mono-num relative z-10 text-[10px] text-[var(--text-muted)]">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Search input */}
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={activeFilters.search}
              onChange={(e) => updateFilters({ search: e.target.value })}
              placeholder="Rechercher variant / séquence..."
              className="h-6 w-[180px] rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] pr-6 pl-6 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
            />
            {activeFilters.search && (
              <button
                type="button"
                onClick={() => updateFilters({ search: "" })}
                className="absolute top-1/2 right-1.5 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                aria-label="Effacer la recherche"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          {/* Numeric Threshold Inputs */}
          <ThresholdField
            label="pLDDT >="
            value={activeFilters.minPlddt}
            placeholder="85"
            step="1"
            onChange={(v) => updateFilters({ minPlddt: v })}
          />
          <ThresholdField
            label="mRMSD <="
            value={activeFilters.maxMrmsd}
            placeholder="1.5"
            step="0.1"
            onChange={(v) => updateFilters({ maxMrmsd: v })}
          />
          <ThresholdField
            label="RMSD <="
            value={activeFilters.maxRmsd}
            placeholder="2.0"
            step="0.1"
            onChange={(v) => updateFilters({ maxRmsd: v })}
          />
          <ThresholdField
            label="ipTM >="
            value={activeFilters.minIptm}
            placeholder="0.5"
            step="0.05"
            onChange={(v) => updateFilters({ minIptm: v })}
          />
          <ThresholdField
            label="Switch >="
            value={activeFilters.minSwitch}
            placeholder="20"
            step="1"
            onChange={(v) => updateFilters({ minSwitch: v })}
          />
          <ThresholdField
            label="P(bind) >="
            value={activeFilters.minBindProb}
            placeholder="0.5"
            step="0.05"
            onChange={(v) => updateFilters({ minBindProb: v })}
          />
          <ThresholdField
            label="MD Lig <="
            value={activeFilters.maxMdLig}
            placeholder="3.5"
            step="0.2"
            onChange={(v) => updateFilters({ maxMdLig: v })}
          />

          {activeFilters.brushedVariantNames && activeFilters.brushedVariantNames.length > 0 && (
            <Badge tone="accent" mono>
              Brush: {activeFilters.brushedVariantNames.length}
              <button
                type="button"
                onClick={() => updateFilters({ brushedVariantNames: null })}
                className="ml-0.5 hover:text-[var(--text-primary)] cursor-pointer"
                aria-label="Effacer le filtre brush"
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          )}

          {activeFilterCount > 0 && (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px] text-[var(--text-muted)]"
              onClick={resetFilters}
            >
              <RotateCcw className="h-3 w-3" />
              Réinitialiser ({activeFilterCount})
            </Button>
          )}
        </div>

        {/* Live Animated X / N Counter */}
        <div className="flex shrink-0 items-center gap-2 text-[12px]">
          <div className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-0.5">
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
            <span className="hidden text-[11px] text-[var(--text-secondary)] lg:inline">
              designs passent les seuils
            </span>
          </div>
        </div>
      </div>

      {/* Main Content Split Panes */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {runsQuery.isLoading || (currentRunId && detailQuery.isLoading) ? (
          <div className="grid h-full grid-cols-1 gap-4 p-4 lg:grid-cols-3">
            <div className="flex flex-col gap-3 lg:col-span-2">
              <Skeleton className="h-[300px] w-full" />
              <Skeleton className="h-[260px] w-full" />
            </div>
            <Skeleton className="h-full w-full" />
          </div>
        ) : detailQuery.isError ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
            <p className="text-[13px] font-medium text-[var(--status-fail)]">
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
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
            <BarChart3 className="h-8 w-8 text-[var(--text-muted)]" />
            <p className="text-[14px] font-medium text-[var(--text-primary)]">
              Aucune campagne disponible
            </p>
            <p className="max-w-md text-[12px] text-[var(--text-muted)]">
              Lancez un pipeline dans Pipeline Studio ou activez le mode démo pour explorer un jeu de
              520 designs réalistes.
            </p>
          </div>
        ) : (
          <PanelGroup direction="horizontal" autoSaveId="optobind-explorer-h">
            {/* Left Pane: Vertical split Charts / Virtualized Table */}
            <Panel defaultSize={64} minSize={35}>
              <PanelGroup direction="vertical" autoSaveId="optobind-explorer-v">
                <Panel defaultSize={52} minSize={24}>
                  <div className="flex h-full min-h-0 flex-col bg-[var(--bg-surface)]">
                    <div className="min-h-0 flex-1">
                      <ScatterParetoChart allRows={allRows} filteredRows={filteredRows} />
                    </div>
                    <div className="flex shrink-0 items-center justify-between border-t border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-1">
                      <span className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                        <BarChart3 className="h-3 w-3 text-[var(--text-muted)]" />
                        Distributions liées (pLDDT, mRMSD, Score / Switch)
                      </span>
                      <button
                        type="button"
                        onClick={() => setHistogramsOpen((o) => !o)}
                        className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {histogramsOpen ? "Masquer" : "Afficher"}
                        {histogramsOpen ? (
                          <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronUp className="h-3 w-3" />
                        )}
                      </button>
                    </div>
                    {histogramsOpen && (
                      <DistributionHistograms allRows={allRows} filteredRows={filteredRows} />
                    )}
                  </div>
                </Panel>

                <PanelResizeHandle />

                <Panel defaultSize={48} minSize={22}>
                  <VirtualizedVariantTable runId={currentRunId} rows={filteredRows} />
                </Panel>
              </PanelGroup>
            </Panel>

            <PanelResizeHandle />

            {/* Right Pane: Synced Variant Inspector */}
            <Panel defaultSize={36} minSize={24}>
              <div className="h-full min-h-0 overflow-hidden bg-[var(--bg-surface)]">
                {inspectorSlot({ runId: currentRunId, variant: selectedVariant })}
              </div>
            </Panel>
          </PanelGroup>
        )}
      </div>
    </div>
  );
}
