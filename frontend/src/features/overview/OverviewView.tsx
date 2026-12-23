import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  GitCompareArrows,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Server,
  SlidersHorizontal,
  Sparkles,
  Target,
  Trophy,
  X,
  XCircle,
} from "lucide-react";
import { api } from "@/api/client";
import type { ColabHealth, RunSummary } from "@/api/types";
import { mergePipelineConfig } from "@/schemas/pipelineConfig";
import { useStudioStore } from "@/store/useStudioStore";
import { plddtColor } from "@/features/viewer-3d/molstarLoader";
import { isPassed, isValidated, parseNum } from "@/features/analytics/metrics";
import { Badge, Button, PanelHeader, Skeleton, cn } from "@/ui/design-system";
import { CampaignTrendChart } from "./CampaignTrendChart";

const EASE_OUT = [0.16, 1, 0.3, 1] as const;

const WEIGHT_LABELS: Record<string, string> = {
  boltzgen: "BoltzGen",
  rfdiffusion: "RFdiffusion-AA",
  ligandmpnn: "LigandMPNN",
  solublempnn: "SolubleMPNN",
  proteinmpnn: "ProteinMPNN",
  chai_1: "Chai-1",
  "chai-1": "Chai-1",
  boltz2: "Boltz-2",
  "boltz-2": "Boltz-2",
  esm2: "ESM-2",
};

type OriginFilter = "all" | "real" | "passed" | "colab" | "local";
type SortCol = "timestamp" | "run_id" | "n_total" | "n_validated" | "n_passed" | "best_plddt" | "best_score";

function formatRelativeTime(tsSeconds: number): string {
  if (!tsSeconds) return "—";
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000 - tsSeconds));
  if (diffSec < 60) return "à l'instant";
  if (diffSec < 3600) return `il y a ${Math.floor(diffSec / 60)} min`;
  if (diffSec < 86400) return `il y a ${Math.floor(diffSec / 3600)} h`;
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return `il y a ${days} j`;
  return new Date(tsSeconds * 1000).toLocaleDateString("fr-FR");
}

function isDryRun(run: RunSummary): boolean {
  return run.origin.toLowerCase().includes("dry");
}

function TelemetryBar({
  colab,
  loading,
  onConnect,
  onRefresh,
  refreshing,
}: {
  colab: ColabHealth | undefined;
  loading: boolean;
  onConnect: () => void;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  const connected = Boolean(colab?.connected);
  const [expanded, setExpanded] = useState(connected);

  const vramTotal = colab?.vram_total_mb ?? 0;
  const vramFree = colab?.vram_free_mb ?? 0;
  const vramUsed = vramTotal > 0 ? Math.max(0, vramTotal - vramFree) : 0;
  const vramPct = vramTotal > 0 ? Math.min(100, (vramUsed / vramTotal) * 100) : 0;
  const weightsEntries = Object.entries(colab?.weights ?? {});

  return (
    <section className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)]">
      <div className="flex flex-wrap items-center justify-between gap-3 px-[var(--panel-pad)] py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <Cpu className="h-4 w-4 text-[var(--text-secondary)]" />
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">
            Runtime GPU
          </span>
          {loading ? (
            <Skeleton className="h-5 w-24" />
          ) : connected ? (
            <>
              <Badge tone="pass">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-pass)]" />
                {colab?.gpu_name || "GPU connecté"}
              </Badge>
              {vramTotal > 0 && (
                <span className="font-mono-num text-[11.5px] text-[var(--text-secondary)]">
                  VRAM {(vramUsed / 1024).toFixed(1)} / {(vramTotal / 1024).toFixed(1)} Go ({Math.round(vramPct)}%)
                </span>
              )}
              {colab?.latency_ms !== undefined && (
                <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                  · {colab.latency_ms} ms
                </span>
              )}
            </>
          ) : (
            <>
              <Badge tone="neutral">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--text-muted)]" />
                Colab hors ligne
              </Badge>
              <span className="hidden text-[11.5px] text-[var(--text-muted)] md:inline">
                Exécution locale WSL2 &amp; Dry-Run disponible
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {connected && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[11px]"
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? "Masquer détails" : "Poids & détails"}
              {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="h-7"
            onClick={onRefresh}
            disabled={refreshing}
            title="Actualiser la télémétrie"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
            Actualiser
          </Button>
          <Button variant={connected ? "secondary" : "primary"} size="sm" className="h-7" onClick={onConnect}>
            <Server className="h-3.5 w-3.5" />
            {connected ? "Gérer Colab" : "Connecter Colab"}
          </Button>
        </div>
      </div>

      {connected && expanded && (
        <div className="divide-y divide-[var(--border)] border-t border-[var(--border)]">
          <div className="grid grid-cols-1 divide-y divide-[var(--border)] md:grid-cols-3 md:divide-x md:divide-y-0">
            <div className="px-[var(--panel-pad)] py-2.5">
              <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                <span>Mémoire VRAM</span>
                <span className="font-mono-num text-[var(--text-secondary)]">
                  {(vramFree / 1024).toFixed(1)} Go libres
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
                <motion.div
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: vramTotal > 0 ? vramPct / 100 : 0 }}
                  transition={{ duration: 0.4, ease: EASE_OUT }}
                  style={{ transformOrigin: "left" }}
                  className={cn(
                    "h-full w-full rounded-full",
                    vramPct > 85
                      ? "bg-[var(--status-fail)]"
                      : vramPct > 65
                        ? "bg-[var(--status-warn)]"
                        : "bg-[var(--accent)]",
                  )}
                />
              </div>
            </div>
            <div className="px-[var(--panel-pad)] py-2.5">
              <div className="text-[11px] text-[var(--text-muted)]">Tunnel &amp; Driver</div>
              <div className="font-mono-num mt-0.5 truncate text-[12px] text-[var(--text-primary)]">
                {colab?.url || "—"} {colab?.driver ? `· Driver ${colab.driver}` : ""}
              </div>
            </div>
            <div className="px-[var(--panel-pad)] py-2.5">
              <div className="text-[11px] text-[var(--text-muted)]">Commit Worker</div>
              <div className="font-mono-num mt-0.5 text-[12px] text-[var(--text-primary)]">
                {colab?.git_commit || "N/A"}
                {colab?.active_job_id ? ` · Job ${colab.active_job_id}` : " · Prêt"}
              </div>
            </div>
          </div>

          {weightsEntries.length > 0 && (
            <div className="px-[var(--panel-pad)] py-2.5">
              <div className="mb-1.5 flex items-center justify-between text-[11px]">
                <span className="font-medium text-[var(--text-muted)]">Poids modèles détectés</span>
                <span className="font-mono-num text-[var(--text-secondary)]">
                  {weightsEntries.filter(([, ok]) => ok).length} / {weightsEntries.length} prêts
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-5">
                {weightsEntries.map(([key, ready]) => (
                  <div
                    key={key}
                    className="flex items-center justify-between rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11.5px]"
                  >
                    <span className="truncate text-[var(--text-secondary)]">
                      {WEIGHT_LABELS[key.toLowerCase()] ?? key}
                    </span>
                    {ready ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-pass)]" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 shrink-0 text-[var(--status-fail)]" />
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function GuidedOnboarding({
  onOpenBuilder,
  onOpenPipeline,
  onStartDemo,
}: {
  onOpenBuilder: () => void;
  onOpenPipeline: () => void;
  onStartDemo: () => void;
}) {
  const steps = [
    {
      num: "1",
      title: "Préparer la cible 3D",
      desc: "Chargez un template biosenseur 1-clic, vérifiez la coordination métal et ajustez les contigs N→C.",
      action: "Ouvrir Cible & Contigs",
      icon: Target,
      onClick: onOpenBuilder,
    },
    {
      num: "2",
      title: "Configurer le pipeline",
      desc: "Activez les étapes du DAG 11 phases, estimez la durée A100/T4 et lancez en flux SSE.",
      action: "Ouvrir Pipeline Studio",
      icon: SlidersHorizontal,
      onClick: onOpenPipeline,
    },
    {
      num: "3",
      title: "Explorer la campagne démo",
      desc: "Activez instantanément le jeu de données simulé (520 candidats, Holo↔Apo 3D, PAE/pLDDT).",
      action: "Activer la démo (520)",
      icon: Play,
      onClick: onStartDemo,
      primary: true,
    },
  ];

  return (
    <section className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)]">
      <div className="border-b border-[var(--border)] px-[var(--panel-pad)] py-3">
        <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
          Démarrage rapide en 3 étapes
        </h2>
        <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
          Aucune campagne détectée dans l&apos;espace de travail. Suivez le parcours guidé ou chargez le dataset de démonstration.
        </p>
      </div>
      <div className="grid grid-cols-1 divide-y divide-[var(--border)] md:grid-cols-3 md:divide-x md:divide-y-0">
        {steps.map((s) => {
          const Icon = s.icon;
          return (
            <div key={s.num} className="flex flex-col justify-between gap-4 p-[var(--panel-pad)]">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono-num inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[11px] font-semibold text-[var(--text-secondary)]">
                    {s.num}
                  </span>
                  <Icon className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">{s.title}</h3>
                </div>
                <p className="mt-2 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                  {s.desc}
                </p>
              </div>
              <div>
                <Button variant={s.primary ? "primary" : "secondary"} size="sm" onClick={s.onClick}>
                  {s.action}
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function OverviewView() {
  const mockMode = useStudioStore((s) => s.mockMode);
  const setMockMode = useStudioStore((s) => s.setMockMode);
  const setActiveView = useStudioStore((s) => s.setActiveView);
  const setCurrentRunId = useStudioStore((s) => s.setCurrentRunId);
  const setCompareSelection = useStudioStore((s) => s.setCompareSelection);
  const setDraftConfig = useStudioStore((s) => s.setDraftConfig);
  const setColabModalOpen = useStudioStore((s) => s.setColabModalOpen);

  const [search, setSearch] = useState("");
  const [originFilter, setOriginFilter] = useState<OriginFilter>("real");
  const [sortCol, setSortCol] = useState<SortCol>("timestamp");
  const [sortDesc, setSortDesc] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const workspaceQuery = useQuery({
    queryKey: ["workspace", mockMode],
    queryFn: () => api.getWorkspace(),
    staleTime: 15_000,
  });

  const runsQuery = useQuery({
    queryKey: ["runs", mockMode],
    queryFn: () => api.listRuns(),
    staleTime: 10_000,
  });

  const runs: RunSummary[] = runsQuery.data ?? [];
  const targetsCount = workspaceQuery.data?.targets?.length ?? 0;
  const ligandsCount = workspaceQuery.data?.ligands?.length ?? 0;

  const stats = useMemo(() => {
    const realRuns = runs.filter((r) => !isDryRun(r));
    const totalValidated = realRuns.reduce((acc, r) => acc + (r.n_validated || 0), 0);
    const totalPassed = realRuns.reduce((acc, r) => acc + (r.n_passed || 0), 0);
    let recordRun: RunSummary | null = null;
    for (const r of realRuns) {
      if (!recordRun || (r.best_score || 0) > (recordRun.best_score || 0)) {
        recordRun = r;
      }
    }
    const bestPlddt = realRuns.reduce((m, r) => Math.max(m, r.best_plddt || 0), 0);
    return {
      realCount: realRuns.length,
      dryCount: runs.length - realRuns.length,
      totalValidated,
      totalPassed,
      bestPlddt,
      recordRun,
    };
  }, [runs]);

  const filteredRuns = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = runs.filter((r) => {
      if (originFilter === "real" && isDryRun(r)) return false;
      if (originFilter === "passed" && (r.n_passed || 0) <= 0) return false;
      if (originFilter === "colab" && !r.origin.toLowerCase().includes("colab")) return false;
      if (originFilter === "local" && (isDryRun(r) || r.origin.toLowerCase().includes("colab"))) {
        return false;
      }
      if (q && !r.run_id.toLowerCase().includes(q) && !r.origin.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });

    list.sort((a, b) => {
      let cmp = 0;
      if (sortCol === "run_id") cmp = a.run_id.localeCompare(b.run_id);
      else cmp = (Number(a[sortCol]) || 0) - (Number(b[sortCol]) || 0);
      return sortDesc ? -cmp : cmp;
    });
    return list;
  }, [runs, search, originFilter, sortCol, sortDesc]);

  const toggleSort = (col: SortCol) => {
    if (sortCol === col) setSortDesc((d) => !d);
    else {
      setSortCol(col);
      setSortDesc(col !== "run_id");
    }
  };

  const handleActivateDemo = () => {
    setMockMode(true);
    setActiveView("analytics");
  };

  const handleOpenRun = (runId: string) => {
    setCurrentRunId(runId);
    setActiveView("analytics");
  };

  const handleCompareTop3Run = async (runId: string) => {
    setBusyAction(`cmp:${runId}`);
    try {
      const detail = await api.getRunDetail(runId);
      const rows = detail.variants ?? [];
      const ranked = [...rows]
        .filter((r) => isValidated(r))
        .sort((a, b) => {
          const pa = Number(isPassed(a));
          const pb = Number(isPassed(b));
          if (pa !== pb) return pb - pa;
          return (parseNum(b.composite_score) ?? -1) - (parseNum(a.composite_score) ?? -1);
        });
      const pick = (ranked.length >= 2 ? ranked : rows).slice(0, 3).map((r) => r.variant_name);
      setCurrentRunId(runId);
      setCompareSelection(pick);
      setActiveView("compare");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCloneRunConfig = async (runId: string) => {
    setBusyAction(`cfg:${runId}`);
    try {
      const detail = await api.getRunDetail(runId);
      if (detail.config && Object.keys(detail.config).length > 0) {
        const merged = mergePipelineConfig(detail.config);
        setDraftConfig(merged);
        setActiveView("pipeline");
      } else {
        setToast(`Aucun snapshot YAML trouvé pour ${runId}.`);
        window.setTimeout(() => setToast(null), 3000);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const renderSortIcon = (col: SortCol) => {
    if (sortCol !== col) return <ArrowUpDown className="h-2.5 w-2.5 opacity-40" />;
    return sortDesc ? (
      <ArrowDown className="h-3 w-3 text-[var(--accent)]" />
    ) : (
      <ArrowUp className="h-3 w-3 text-[var(--accent)]" />
    );
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <PanelHeader
        title="Vue d'ensemble"
        subtitle="Pilotage multi-campagnes, progression des runs, télémétrie GPU & clonage de configs"
        actions={
          <>
            {toast && <Badge tone="warn">{toast}</Badge>}
            {!mockMode ? (
              <Button variant="secondary" size="sm" onClick={handleActivateDemo}>
                <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                Mode Démo (520)
              </Button>
            ) : (
              <Button variant="subtle" size="sm" onClick={() => setMockMode(false)}>
                Quitter la démo
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => setActiveView("builder")}>
              <Target className="h-3.5 w-3.5" />
              Nouvelle cible
            </Button>
            <Button variant="primary" size="sm" onClick={() => setActiveView("pipeline")}>
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Pipeline Studio
            </Button>
          </>
        }
      />

      <div className="flex-1 overflow-y-auto p-[var(--panel-pad)]">
        <div className="mx-auto flex max-w-[1360px] flex-col gap-[var(--panel-gap)]">
          {/* Unified High-Signal KPI Strip (no fragmented card walls) */}
          <section className="grid grid-cols-2 divide-y divide-[var(--border)] overflow-hidden rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] sm:grid-cols-3 lg:grid-cols-5 lg:divide-x lg:divide-y-0">
            <div className="px-4 py-3">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">Campagnes</div>
              <div className="font-mono-num mt-1 text-[20px] font-semibold leading-none text-[var(--text-primary)]">
                {runsQuery.isLoading ? "—" : stats.realCount}
              </div>
              <div className="font-mono-num mt-1 text-[10.5px] text-[var(--text-muted)]">
                +{stats.dryCount} dry-run · {targetsCount} cibles · {ligandsCount} lig.
              </div>
            </div>

            <div className="px-4 py-3">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">Validés 3D</div>
              <div className="font-mono-num mt-1 text-[20px] font-semibold leading-none text-[var(--text-primary)]">
                {runsQuery.isLoading ? "—" : stats.totalValidated}
              </div>
              <div className="mt-1 text-[10.5px] text-[var(--text-muted)]">
                Structures repliées Chai-1 / B2
              </div>
            </div>

            <div className="px-4 py-3">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">Candidats PASS</div>
              <div
                className={cn(
                  "font-mono-num mt-1 text-[20px] font-semibold leading-none",
                  stats.totalPassed > 0 ? "text-[var(--status-pass)]" : "text-[var(--text-primary)]",
                )}
              >
                {runsQuery.isLoading ? "—" : stats.totalPassed}
              </div>
              <div className="mt-1 text-[10.5px] text-[var(--text-muted)]">
                Tous critères stricts validés
              </div>
            </div>

            <div className="px-4 py-3">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">Record pLDDT</div>
              <div className="font-mono-num mt-1 flex items-center gap-1.5 text-[20px] font-semibold leading-none text-[var(--text-primary)]">
                {stats.bestPlddt > 0 && (
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: plddtColor(stats.bestPlddt) }}
                  />
                )}
                <span>{stats.bestPlddt > 0 ? stats.bestPlddt.toFixed(1) : "—"}</span>
              </div>
              <div className="mt-1 text-[10.5px] text-[var(--text-muted)]">
                {stats.bestPlddt >= 90 ? "Très haute confiance" : "Confiance structurale"}
              </div>
            </div>

            <div className="col-span-2 px-4 py-3 sm:col-span-1">
              <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                <span>Meilleure campagne</span>
                <Trophy className="h-3.5 w-3.5 text-[var(--status-warn)]" />
              </div>
              {stats.recordRun ? (
                <button
                  type="button"
                  onClick={() => handleOpenRun(stats.recordRun!.run_id)}
                  className="mt-1 block w-full cursor-pointer text-left group"
                >
                  <div className="font-mono-num text-[20px] font-semibold leading-none text-[var(--accent)] group-hover:underline">
                    {stats.recordRun.best_score.toFixed(1)}
                  </div>
                  <div className="font-mono-num mt-1 truncate text-[10.5px] text-[var(--text-secondary)]">
                    {stats.recordRun.run_id}
                  </div>
                </button>
              ) : (
                <div className="font-mono-num mt-1 text-[20px] font-semibold leading-none text-[var(--text-muted)]">
                  —
                </div>
              )}
            </div>
          </section>

          {/* Compact Collapsible GPU / Colab Telemetry Bar */}
          <TelemetryBar
            colab={workspaceQuery.data?.colab}
            loading={workspaceQuery.isLoading}
            onConnect={() => setColabModalOpen(true)}
            onRefresh={() => {
              workspaceQuery.refetch();
              runsQuery.refetch();
            }}
            refreshing={workspaceQuery.isFetching || runsQuery.isFetching}
          />

          {/* Multi-Campaign Progression Chart */}
          {!runsQuery.isLoading && runs.length > 0 && (
            <CampaignTrendChart runs={filteredRuns} onSelectRun={handleOpenRun} />
          )}

          {/* Guided Onboarding OR Power-User Filterable Campaigns Table */}
          {!runsQuery.isLoading && runs.length === 0 ? (
            <GuidedOnboarding
              onOpenBuilder={() => setActiveView("builder")}
              onOpenPipeline={() => setActiveView("pipeline")}
              onStartDemo={handleActivateDemo}
            />
          ) : (
            <section className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)]">
              {/* Filter & Search Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-[var(--panel-pad)] py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                    Historique des campagnes
                  </h2>
                  <Badge mono>
                    {filteredRuns.length} / {runs.length}
                  </Badge>

                  {/* Origin Filter Pills */}
                  <div className="flex items-center rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5">
                    {(
                      [
                        ["real", "Production"],
                        ["all", "Toutes"],
                        ["passed", "Avec PASS"],
                        ["colab", "Colab"],
                        ["local", "Local"],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setOriginFilter(id)}
                        className={cn(
                          "h-5 cursor-pointer rounded-[3px] px-2 text-[10.5px] font-medium transition-colors",
                          originFilter === id
                            ? "border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--accent)]"
                            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                        )}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Search Input */}
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Rechercher un run…"
                    className="h-7 w-[220px] rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] pr-7 pl-8 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch("")}
                      className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      aria-label="Effacer la recherche"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>

              {runsQuery.isLoading ? (
                <div className="space-y-2 p-[var(--panel-pad)]">
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                </div>
              ) : filteredRuns.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
                  <p className="text-[12.5px] text-[var(--text-muted)]">
                    Aucune campagne ne correspond à ce filtre.
                  </p>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setSearch("");
                      setOriginFilter("all");
                    }}
                  >
                    Afficher les {runs.length} campagnes
                  </Button>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-[12px]">
                    <thead>
                      <tr className="border-b border-[var(--border)] bg-[var(--bg-subtle)] text-[11px] font-medium text-[var(--text-muted)]">
                        <th
                          onClick={() => toggleSort("run_id")}
                          className="cursor-pointer px-4 py-2 select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center gap-1">
                            Identifiant {renderSortIcon("run_id")}
                          </span>
                        </th>
                        <th className="px-2.5 py-2">Origine</th>
                        <th
                          onClick={() => toggleSort("n_total")}
                          className="cursor-pointer px-2.5 py-2 text-right select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            Total {renderSortIcon("n_total")}
                          </span>
                        </th>
                        <th
                          onClick={() => toggleSort("n_validated")}
                          className="cursor-pointer px-2.5 py-2 text-right select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            Validés {renderSortIcon("n_validated")}
                          </span>
                        </th>
                        <th
                          onClick={() => toggleSort("n_passed")}
                          className="cursor-pointer px-2.5 py-2 text-right select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            PASS {renderSortIcon("n_passed")}
                          </span>
                        </th>
                        <th
                          onClick={() => toggleSort("best_plddt")}
                          className="cursor-pointer px-2.5 py-2 text-right select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            Max pLDDT {renderSortIcon("best_plddt")}
                          </span>
                        </th>
                        <th
                          onClick={() => toggleSort("best_score")}
                          className="cursor-pointer px-2.5 py-2 text-right select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            Score {renderSortIcon("best_score")}
                          </span>
                        </th>
                        <th
                          onClick={() => toggleSort("timestamp")}
                          className="cursor-pointer px-2.5 py-2 text-right select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            Date {renderSortIcon("timestamp")}
                          </span>
                        </th>
                        <th className="px-4 py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {filteredRuns.map((run) => {
                        const scorePct = Math.max(0, Math.min(100, run.best_score || 0));
                        const isCmpBusy = busyAction === `cmp:${run.run_id}`;
                        const isCfgBusy = busyAction === `cfg:${run.run_id}`;
                        return (
                          <tr
                            key={run.run_id}
                            onClick={() => handleOpenRun(run.run_id)}
                            className="h-[var(--row-height)] cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                          >
                            <td className="max-w-[260px] truncate px-4 font-medium text-[var(--text-primary)]">
                              <span className="font-mono-num" title={run.run_id}>
                                {run.run_id}
                              </span>
                            </td>
                            <td className="px-2.5">
                              <Badge
                                tone={
                                  run.origin.toLowerCase().includes("colab")
                                    ? "accent"
                                    : run.origin.toLowerCase().includes("demo") ||
                                        run.origin.toLowerCase().includes("démo")
                                      ? "warn"
                                      : "neutral"
                                }
                              >
                                {run.origin}
                              </Badge>
                            </td>
                            <td className="font-mono-num px-2.5 text-right text-[var(--text-secondary)]">
                              {run.n_total}
                            </td>
                            <td className="font-mono-num px-2.5 text-right text-[var(--text-secondary)]">
                              {run.n_validated}
                            </td>
                            <td className="font-mono-num px-2.5 text-right">
                              <span
                                className={
                                  run.n_passed > 0
                                    ? "font-semibold text-[var(--status-pass)]"
                                    : "text-[var(--text-muted)]"
                                }
                              >
                                {run.n_passed}
                              </span>
                            </td>
                            <td className="font-mono-num px-2.5 text-right">
                              {run.best_plddt > 0 ? (
                                <span className="inline-flex items-center justify-end gap-1.5 font-medium text-[var(--text-primary)]">
                                  <span
                                    className="h-1.5 w-1.5 rounded-full"
                                    style={{ backgroundColor: plddtColor(run.best_plddt) }}
                                  />
                                  {run.best_plddt.toFixed(1)}
                                </span>
                              ) : (
                                <span className="text-[var(--text-muted)]">—</span>
                              )}
                            </td>
                            <td className="px-2.5 text-right">
                              {run.best_score > 0 ? (
                                <div className="relative ml-auto inline-flex w-[64px] items-center justify-end overflow-hidden rounded-[3px] px-1.5 py-0.5">
                                  <div
                                    className="pointer-events-none absolute inset-y-0 left-0 rounded-[3px] bg-[var(--accent)]/15"
                                    style={{ width: `${scorePct}%` }}
                                  />
                                  <span className="font-mono-num relative z-10 font-semibold text-[var(--text-primary)]">
                                    {run.best_score.toFixed(1)}
                                  </span>
                                </div>
                              ) : (
                                <span className="font-mono-num text-[var(--text-muted)]">—</span>
                              )}
                            </td>
                            <td className="font-mono-num px-2.5 text-right whitespace-nowrap text-[var(--text-muted)]">
                              {formatRelativeTime(run.timestamp)}
                            </td>
                            <td
                              className="px-4 text-right whitespace-nowrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={run.n_validated < 2 || isCmpBusy}
                                  onClick={() => handleCompareTop3Run(run.run_id)}
                                  title="Comparer le Top-3 de cette campagne"
                                  className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border)] bg-[var(--bg-subtle)] px-1.5 text-[10.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]/50 hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-35"
                                >
                                  {isCmpBusy ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <GitCompareArrows className="h-3 w-3" />
                                  )}
                                  <span>Top-3</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isCfgBusy}
                                  onClick={() => handleCloneRunConfig(run.run_id)}
                                  title="Cloner la configuration YAML dans Pipeline Studio"
                                  className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border)] bg-[var(--bg-subtle)] px-1.5 text-[10.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]/50 hover:text-[var(--accent)] disabled:opacity-40"
                                >
                                  {isCfgBusy ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                  <span>Config</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
