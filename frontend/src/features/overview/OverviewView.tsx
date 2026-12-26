import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Copy,
  GitCompareArrows,
  Loader2,
  Play,
  Radio,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Target,
  Trophy,
  X,
} from "lucide-react";
import { api } from "@/api/client";
import type { RunSummary } from "@/api/types";
import { mergePipelineConfig } from "@/schemas/pipelineConfig";
import { useStudioStore } from "@/store/useStudioStore";
import { plddtColor } from "@/features/viewer-3d/molstarLoader";
import { isPassed, isValidated, parseNum } from "@/features/analytics/metrics";
import { Badge, Button, Skeleton, cn } from "@/ui/design-system";
import { CampaignTrendChart } from "./CampaignTrendChart";

type OriginFilter = "all" | "real" | "passed" | "colab" | "local";
type SortCol =
  | "timestamp"
  | "run_id"
  | "n_total"
  | "n_validated"
  | "n_passed"
  | "best_plddt"
  | "best_score";

function formatRelativeTime(tsSeconds: number): string {
  if (!tsSeconds) return "—";
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000 - tsSeconds));
  if (diffSec < 60) return "à l’instant";
  if (diffSec < 3600) return `il y a ${Math.floor(diffSec / 60)} min`;
  if (diffSec < 86400) return `il y a ${Math.floor(diffSec / 3600)} h`;
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return `il y a ${days} j`;
  return new Date(tsSeconds * 1000).toLocaleDateString("fr-FR");
}

function isDryRun(run: RunSummary): boolean {
  return run.origin.toLowerCase().includes("dry");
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
      desc: "Inspectez un code RCSB/UniProt, choisissez le site métallique et le fluorophore.",
      action: "Ouvrir Cible & Contigs",
      icon: Target,
      onClick: onOpenBuilder,
    },
    {
      num: "2",
      title: "Lancer une campagne GPU",
      desc: "Choisissez votre profil (Express, Standard ou Production) et lancez sur Colab ou Local.",
      action: "Ouvrir Pipeline Studio",
      icon: SlidersHorizontal,
      onClick: onOpenPipeline,
    },
    {
      num: "3",
      title: "Tester avec la démo",
      desc: "Explorez un jeu de données complet (520 designs, Holo↔Apo 3D, PAE/pLDDT).",
      action: "Activer la démo",
      icon: Play,
      onClick: onStartDemo,
      primary: true,
    },
  ];

  return (
    <section className="bento-card overflow-hidden p-6">
      <div className="mb-5">
        <h2 className="font-[var(--font-display)] text-[16px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
          Démarrage rapide
        </h2>
        <p className="mt-1 text-[12.5px] text-[var(--text-muted)]">
          Aucune campagne détectée dans l&apos;espace de travail.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {steps.map((s) => {
          const Icon = s.icon;
          return (
            <div
              key={s.num}
              className="flex flex-col justify-between gap-4 rounded-[12px] border border-[var(--border)]/70 bg-[var(--bg-track)]/45 p-4"
            >
              <div>
                <div className="flex items-center gap-2.5">
                  <span className="font-mono-num inline-flex h-6 w-6 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[11.5px] font-semibold text-[var(--accent)]">
                    {s.num}
                  </span>
                  <Icon className="h-4 w-4 text-[var(--text-secondary)]" />
                  <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                    {s.title}
                  </h3>
                </div>
                <p className="mt-2.5 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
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
  const setActiveJobId = useStudioStore((s) => s.setActiveJobId);
  const setLiveJobStatus = useStudioStore((s) => s.setLiveJobStatus);
  const setLiveJobError = useStudioStore((s) => s.setLiveJobError);
  const setCompareSelection = useStudioStore((s) => s.setCompareSelection);
  const setDraftConfig = useStudioStore((s) => s.setDraftConfig);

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
    const passRate = totalValidated > 0 ? (totalPassed / totalValidated) * 100 : 0;

    let recordRun: RunSummary | null = null;
    for (const r of realRuns) {
      if (!recordRun) {
        recordRun = r;
        continue;
      }
      const rHasPass = (r.n_passed || 0) > 0;
      const curHasPass = (recordRun.n_passed || 0) > 0;
      if (rHasPass && !curHasPass) {
        recordRun = r;
      } else if (rHasPass === curHasPass) {
        if (rHasPass && (r.n_passed || 0) !== (recordRun.n_passed || 0)) {
          if ((r.n_passed || 0) > (recordRun.n_passed || 0)) recordRun = r;
        } else if ((r.best_score || 0) > (recordRun.best_score || 0)) {
          recordRun = r;
        }
      }
    }
    const bestPlddt = realRuns.reduce((m, r) => Math.max(m, r.best_plddt || 0), 0);

    return {
      realCount: realRuns.length,
      totalValidated,
      totalPassed,
      passRate,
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
      if (
        q &&
        !r.run_id.toLowerCase().includes(q) &&
        !r.origin.toLowerCase().includes(q) &&
        !(r.target_name ?? "").toLowerCase().includes(q) &&
        !(r.ligand_name ?? "").toLowerCase().includes(q)
      ) {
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

  const handleOpenLiveRun = (runId: string) => {
    setLiveJobError(null);
    setLiveJobStatus(null);
    setActiveJobId(runId);
    setActiveView("live-run");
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
    if (sortCol !== col) return <ArrowUpDown className="h-3 w-3 opacity-35" />;
    return sortDesc ? (
      <ArrowDown className="h-3 w-3 text-[var(--accent)]" />
    ) : (
      <ArrowUp className="h-3 w-3 text-[var(--accent)]" />
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Editorial Command Header matching Cible & Contigs, Pipeline Studio & Live Run */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-4 border-b border-[var(--border)] bg-[var(--bg-surface)] px-7 py-4">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2.5">
            <h1 className="font-[var(--font-display)] text-[20px] font-bold leading-tight tracking-[-0.025em] text-[var(--text-primary)]">
              Vue d&apos;ensemble
            </h1>
            {toast && <Badge tone="warn">{toast}</Badge>}
            {mockMode && (
              <button
                type="button"
                onClick={() => setMockMode(false)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--status-warn-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--status-warn)] hover:opacity-85"
              >
                <span>Mode Démo actif</span>
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
          <p className="text-[12.5px] leading-snug text-[var(--text-secondary)]">
            Synthèse des campagnes, progression des modèles et accès direct aux runs.
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          <Button
            variant="secondary"
            size="icon"
            className="h-9 w-9"
            onClick={() => {
              workspaceQuery.refetch();
              runsQuery.refetch();
            }}
            disabled={workspaceQuery.isFetching || runsQuery.isFetching}
            title="Actualiser"
            aria-label="Actualiser"
          >
            <RefreshCw
              className={cn(
                "h-3.5 w-3.5",
                (workspaceQuery.isFetching || runsQuery.isFetching) && "animate-spin",
              )}
            />
          </Button>
          <Button
            variant="secondary"
            size="sm"
            className="h-9 px-3 text-[12.5px]"
            onClick={() => setActiveView("builder")}
          >
            <Target className="h-3.5 w-3.5" />
            <span>Nouvelle cible</span>
          </Button>
          <Button
            variant="primary"
            size="sm"
            className="h-9 px-4 text-[13px] font-semibold"
            onClick={() => setActiveView("pipeline")}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Lancer un run</span>
          </Button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-7 py-4">
        <div className="mx-auto flex max-w-[1440px] flex-col gap-4">
          {/* Unified Single-Surface Top KPI Ribbon (Replaces 4 bulky cards + duplicate Colab GPU widget) */}
          <section className="bento-card shrink-0 overflow-hidden">
            <div className="grid grid-cols-1 divide-y divide-[var(--border)]/70 lg:grid-cols-12 lg:divide-x lg:divide-y-0">
              {/* Segment 1 (3 cols): Campaigns */}
              <div className="flex flex-col justify-between gap-2 px-5 py-3.5 lg:col-span-3">
                <div className="flex items-center justify-between text-[12px] font-medium text-[var(--text-secondary)]">
                  <span>Campagnes</span>
                  <span className="font-mono-num text-[11.5px] text-[var(--text-muted)]">
                    {runs.length} total
                  </span>
                </div>
                <div className="flex items-baseline gap-2.5">
                  <span className="font-display-num text-[24px] font-bold leading-none tracking-[-0.03em] text-[var(--text-primary)]">
                    {runsQuery.isLoading ? <Skeleton className="h-6 w-12" /> : stats.realCount}
                  </span>
                  <span className="text-[12px] text-[var(--text-muted)]">production</span>
                </div>
                <div className="font-mono-num text-[11.5px] text-[var(--text-muted)]">
                  {targetsCount} cibles · {ligandsCount} fluorophores
                </div>
              </div>

              {/* Segment 2 (3 cols): Validated & PASS */}
              <div className="flex flex-col justify-between gap-2 px-5 py-3.5 lg:col-span-3">
                <div className="flex items-center justify-between text-[12px] font-medium text-[var(--text-secondary)]">
                  <span>Structures validées 3D</span>
                  <span
                    className={cn(
                      "font-mono-num text-[11.5px] font-medium",
                      stats.totalPassed > 0
                        ? "text-[var(--status-pass)]"
                        : "text-[var(--text-muted)]",
                    )}
                  >
                    {stats.totalValidated > 0 ? `${stats.passRate.toFixed(1)}% PASS` : "0%"}
                  </span>
                </div>
                <div className="flex items-baseline gap-3">
                  <span className="font-display-num text-[24px] font-bold leading-none tracking-[-0.03em] text-[var(--text-primary)]">
                    {runsQuery.isLoading ? <Skeleton className="h-6 w-16" /> : stats.totalValidated}
                  </span>
                  <span
                    className={cn(
                      "font-mono-num text-[13px] font-semibold",
                      stats.totalPassed > 0
                        ? "text-[var(--status-pass)]"
                        : "text-[var(--text-muted)]",
                    )}
                  >
                    {stats.totalPassed} PASS
                  </span>
                </div>
                <div className="text-[11.5px] text-[var(--text-muted)]">
                  Chai-1, Boltz-2 &amp; OpenMM MD
                </div>
              </div>

              {/* Segment 3 (2 cols): Best Global pLDDT */}
              <div className="flex flex-col justify-between gap-2 px-5 py-3.5 lg:col-span-2">
                <div className="flex items-center justify-between text-[12px] font-medium text-[var(--text-secondary)]">
                  <span>Meilleur pLDDT</span>
                </div>
                <div className="flex items-center gap-2">
                  {stats.bestPlddt > 0 && (
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: plddtColor(stats.bestPlddt) }}
                    />
                  )}
                  <span className="font-display-num text-[24px] font-bold leading-none tracking-[-0.03em] text-[var(--text-primary)]">
                    {runsQuery.isLoading ? (
                      <Skeleton className="h-6 w-14" />
                    ) : stats.bestPlddt > 0 ? (
                      stats.bestPlddt.toFixed(1)
                    ) : (
                      "—"
                    )}
                  </span>
                </div>
                <div className="text-[11.5px] text-[var(--text-muted)]">
                  {stats.bestPlddt >= 90
                    ? "Très haute confiance"
                    : stats.bestPlddt >= 85
                      ? "Seuil ≥ 85 atteint"
                      : "Confiance structurale"}
                </div>
              </div>

              {/* Segment 4 (4 cols): Record Campaign Spotlight */}
              <div className="flex flex-col justify-between gap-2 px-5 py-3.5 lg:col-span-4">
                <div className="flex items-center justify-between gap-2 text-[12px] font-medium text-[var(--text-secondary)]">
                  <span className="inline-flex items-center gap-1.5">
                    <Trophy className="h-3.5 w-3.5 text-[var(--status-warn)]" />
                    Meilleure campagne
                  </span>
                  {stats.recordRun && (
                    <span className="font-mono-num text-[11.5px] text-[var(--text-muted)]">
                      {formatRelativeTime(stats.recordRun.timestamp)}
                    </span>
                  )}
                </div>

                {stats.recordRun ? (
                  <>
                    <div className="flex items-baseline justify-between gap-3">
                      <div className="flex min-w-0 items-baseline gap-2">
                        <span className="font-display-num text-[24px] font-bold leading-none tracking-[-0.03em] text-[var(--accent)]">
                          {stats.recordRun.best_score.toFixed(1)}
                        </span>
                        <span
                          className="font-mono-num truncate text-[12.5px] font-medium text-[var(--text-primary)]"
                          title={stats.recordRun.run_id}
                        >
                          {stats.recordRun.run_id}
                        </span>
                      </div>
                      <span className="font-mono-num shrink-0 text-[11.5px] text-[var(--text-muted)]">
                        pLDDT {stats.recordRun.best_plddt.toFixed(1)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-num text-[11.5px] text-[var(--text-muted)]">
                        {stats.recordRun.n_passed > 0 ? (
                          <>
                            <span className="font-semibold text-[var(--status-pass)]">
                              {stats.recordRun.n_passed} PASS
                            </span>{" "}
                            · {stats.recordRun.n_validated} validés
                          </>
                        ) : (
                          <>
                            {stats.recordRun.n_validated} validés · 0 PASS
                          </>
                        )}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleOpenRun(stats.recordRun!.run_id)}
                          className="inline-flex cursor-pointer items-center gap-1 text-[12px] font-medium text-[var(--accent)] hover:underline"
                        >
                          <span>Explorer</span>
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="text-[12.5px] text-[var(--text-muted)]">
                    Aucune campagne évaluée.
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* Compact Full-Width Trend Chart */}
          {!runsQuery.isLoading && runs.length > 0 && (
            <CampaignTrendChart runs={filteredRuns} onSelectRun={handleOpenRun} />
          )}

          {/* Guided Onboarding OR Campaign History Table (Now Visible Above The Fold!) */}
          {!runsQuery.isLoading && runs.length === 0 ? (
            <GuidedOnboarding
              onOpenBuilder={() => setActiveView("builder")}
              onOpenPipeline={() => setActiveView("pipeline")}
              onStartDemo={handleActivateDemo}
            />
          ) : (
            <section className="bento-card overflow-hidden">
              {/* Filter & Search Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-3">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-2">
                    <Activity className="h-4 w-4 text-[var(--accent)]" />
                    <h2 className="font-[var(--font-display)] text-[14px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                      Historique des campagnes
                    </h2>
                    <span className="font-mono-num text-[12px] text-[var(--text-muted)]">
                      ({filteredRuns.length}/{runs.length})
                    </span>
                  </div>

                  {/* Segmented Origin Filter */}
                  <div className="seg-track">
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
                        data-active={originFilter === id}
                        onClick={() => setOriginFilter(id)}
                        className="seg-item h-7 px-2.5 text-[12px]"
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
                    className="h-8 w-[220px] rounded-[8px] border border-[var(--border)] bg-[var(--bg-track)] pr-7 pl-8 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-colors focus:border-[var(--accent)] focus:bg-[var(--bg-surface)]"
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch("")}
                      className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      aria-label="Effacer la recherche"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {runsQuery.isLoading ? (
                <div className="space-y-2.5 p-5">
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                </div>
              ) : filteredRuns.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
                  <p className="text-[13px] text-[var(--text-muted)]">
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
                  <table className="w-full border-collapse text-left text-[13px]">
                    <thead>
                      <tr className="border-b border-[var(--border)] bg-[var(--bg-subtle)]/55 text-[12px] font-medium text-[var(--text-muted)]">
                        <th
                          onClick={() => toggleSort("run_id")}
                          className="cursor-pointer px-4 py-2.5 select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center gap-1.5">
                            Campagne &amp; Système {renderSortIcon("run_id")}
                          </span>
                        </th>
                        <th className="px-2.5 py-2.5">Origine</th>
                        <th
                          onClick={() => toggleSort("n_total")}
                          className="cursor-pointer px-3 py-2.5 text-right select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            Total {renderSortIcon("n_total")}
                          </span>
                        </th>
                        <th
                          onClick={() => toggleSort("n_validated")}
                          className="cursor-pointer px-3 py-2.5 text-right select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            Validés {renderSortIcon("n_validated")}
                          </span>
                        </th>
                        <th
                          onClick={() => toggleSort("n_passed")}
                          className="cursor-pointer px-3 py-2.5 text-right select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            PASS {renderSortIcon("n_passed")}
                          </span>
                        </th>
                        <th
                          onClick={() => toggleSort("best_plddt")}
                          className="cursor-pointer whitespace-nowrap px-3 py-2.5 text-right select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            pLDDT {renderSortIcon("best_plddt")}
                          </span>
                        </th>
                        <th
                          onClick={() => toggleSort("best_score")}
                          className="cursor-pointer px-3 py-2.5 text-right select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            Score {renderSortIcon("best_score")}
                          </span>
                        </th>
                        <th
                          onClick={() => toggleSort("timestamp")}
                          className="cursor-pointer px-3 py-2.5 text-right select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            Date {renderSortIcon("timestamp")}
                          </span>
                        </th>
                        <th className="px-5 py-2.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]/60">
                      {filteredRuns.map((run) => {
                        const scorePct = Math.max(0, Math.min(100, run.best_score || 0));
                        const isCmpBusy = busyAction === `cmp:${run.run_id}`;
                        const isCfgBusy = busyAction === `cfg:${run.run_id}`;
                        const isColab = run.origin.toLowerCase().includes("colab");
                        return (
                          <tr
                            key={run.run_id}
                            onClick={() => handleOpenRun(run.run_id)}
                            className="h-[48px] cursor-pointer transition-colors hover:bg-[var(--bg-hover)]/65"
                          >
                            <td className="max-w-[235px] px-4 py-1.5">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className="font-mono-num truncate font-medium text-[var(--text-primary)]"
                                  title={run.run_id}
                                >
                                  {run.run_id}
                                </span>
                                {run.run_kind === "lead_opt" && (
                                  <span className="shrink-0 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[9.5px] leading-none font-semibold text-[var(--accent)]">
                                    Opt.
                                  </span>
                                )}
                              </div>
                              {(run.target_name || run.ligand_name) && (
                                <div
                                  className="font-mono-num mt-0.5 truncate text-[11px] text-[var(--text-muted)]"
                                  title={[run.target_name, run.ligand_name].filter(Boolean).join(" · ")}
                                >
                                  {run.target_name || "—"}
                                  {run.ligand_name ? ` · ${run.ligand_name}` : ""}
                                </div>
                              )}
                            </td>
                            <td className="px-2.5 whitespace-nowrap">
                              <span
                                className={cn(
                                  "text-[12px] font-medium",
                                  isColab
                                    ? "text-[var(--accent)]"
                                    : "text-[var(--text-muted)]",
                                )}
                              >
                                {isColab ? "Colab" : run.origin}
                              </span>
                            </td>
                            <td className="font-mono-num px-3 text-right text-[var(--text-secondary)]">
                              {run.n_total}
                            </td>
                            <td className="font-mono-num px-3 text-right text-[var(--text-secondary)]">
                              {run.n_validated}
                            </td>
                            <td className="font-mono-num px-3 text-right">
                              {run.n_passed > 0 ? (
                                <span className="font-semibold text-[var(--status-pass)]">
                                  {run.n_passed}
                                </span>
                              ) : (
                                <span className="text-[var(--text-muted)]">0</span>
                              )}
                            </td>
                            <td className="font-mono-num px-3 text-right">
                              {run.best_plddt > 0 ? (
                                <span className="inline-flex items-center justify-end gap-1.5 font-medium text-[var(--text-primary)]">
                                  <span
                                    className="h-2 w-2 rounded-full"
                                    style={{ backgroundColor: plddtColor(run.best_plddt) }}
                                  />
                                  {run.best_plddt.toFixed(1)}
                                </span>
                              ) : (
                                <span className="text-[var(--text-muted)]">—</span>
                              )}
                            </td>
                            <td className="px-3 text-right">
                              {run.best_score > 0 ? (
                                <div className="relative ml-auto inline-flex w-[68px] items-center justify-end overflow-hidden rounded-[6px] bg-[var(--bg-track)] px-2 py-0.5">
                                  <div
                                    className="pointer-events-none absolute inset-y-0 left-0 rounded-[6px] bg-[var(--accent-soft)]"
                                    style={{ width: `${scorePct}%` }}
                                  />
                                  <span className="font-mono-num relative z-10 text-[12px] font-semibold text-[var(--text-primary)]">
                                    {run.best_score.toFixed(1)}
                                  </span>
                                </div>
                              ) : (
                                <span className="font-mono-num text-[var(--text-muted)]">—</span>
                              )}
                            </td>
                            <td className="font-mono-num px-3 text-right whitespace-nowrap text-[12px] text-[var(--text-muted)]">
                              {formatRelativeTime(run.timestamp)}
                            </td>
                            <td
                              className="px-5 text-right whitespace-nowrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleOpenLiveRun(run.run_id)}
                                  title="Ouvrir le suivi complet dans Run en direct"
                                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] border border-[var(--border)] bg-[var(--bg-control)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/50 hover:text-[var(--accent)]"
                                >
                                  <Radio className="h-3 w-3" />
                                  <span>Suivi</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={run.n_validated < 2 || isCmpBusy}
                                  onClick={() => handleCompareTop3Run(run.run_id)}
                                  title="Comparer le Top-3 de cette campagne"
                                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] border border-[var(--border)] bg-[var(--bg-control)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/50 hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-35"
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
                                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] border border-[var(--border)] bg-[var(--bg-control)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/50 hover:text-[var(--accent)] disabled:opacity-40"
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
