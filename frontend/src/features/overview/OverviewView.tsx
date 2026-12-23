import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Cpu,
  Database,
  FlaskConical,
  Play,
  RefreshCw,
  Server,
  SlidersHorizontal,
  Sparkles,
  Target,
  XCircle,
} from "lucide-react";
import { api } from "@/api/client";
import type { ColabHealth, RunSummary } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import { Badge, Button, PanelHeader, Skeleton, cn } from "@/ui/design-system";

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

function plddtTextColor(val: number): string {
  if (val >= 90) return "text-[#0053D6] dark:text-[#65CBF3]";
  if (val >= 70) return "text-[var(--status-pass)]";
  if (val >= 50) return "text-[var(--status-warn)]";
  return "text-[var(--text-muted)]";
}

function TelemetrySection({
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
  const vramTotal = colab?.vram_total_mb ?? 0;
  const vramFree = colab?.vram_free_mb ?? 0;
  const vramUsed = vramTotal > 0 ? Math.max(0, vramTotal - vramFree) : 0;
  const vramPct = vramTotal > 0 ? Math.min(100, (vramUsed / vramTotal) * 100) : 0;
  const weightsEntries = Object.entries(colab?.weights ?? {});

  return (
    <section className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-[var(--panel-pad)] py-3">
        <div className="flex items-center gap-2.5">
          <Cpu className="h-4 w-4 text-[var(--text-secondary)]" />
          <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
            Télémétrie GPU & Runtime Colab
          </h2>
          {connected ? (
            <Badge tone="pass">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-pass)]" />
              Connecté
            </Badge>
          ) : (
            <Badge tone="neutral">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--text-muted)]" />
              Déconnecté
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={onRefresh}
            disabled={refreshing}
            title="Actualiser la télémétrie"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
            Actualiser
          </Button>
          <Button variant={connected ? "secondary" : "primary"} size="sm" onClick={onConnect}>
            <Server className="h-3.5 w-3.5" />
            {connected ? "Gérer Colab" : "Connecter Colab"}
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 gap-4 p-[var(--panel-pad)] md:grid-cols-3">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : (
        <div className="divide-y divide-[var(--border)]">
          <div className="grid grid-cols-1 divide-y divide-[var(--border)] md:grid-cols-4 md:divide-x md:divide-y-0">
            <div className="p-[var(--panel-pad)]">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">Accélérateur</div>
              <div className="mt-1 truncate text-[13px] font-medium text-[var(--text-primary)]">
                {connected ? colab?.gpu_name || "GPU détecté" : "Aucun runtime GPU"}
              </div>
              {connected && colab?.driver && (
                <div className="font-mono-num mt-0.5 text-[11px] text-[var(--text-muted)]">
                  Driver {colab.driver}
                </div>
              )}
            </div>

            <div className="p-[var(--panel-pad)]">
              <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                <span>VRAM utilisée</span>
                <span className="font-mono-num text-[var(--text-secondary)]">
                  {connected && vramTotal > 0
                    ? `${(vramUsed / 1024).toFixed(1)} / ${(vramTotal / 1024).toFixed(1)} Go`
                    : "—"}
                </span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
                <motion.div
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: connected && vramTotal > 0 ? vramPct / 100 : 0 }}
                  transition={{ duration: 0.45, ease: EASE_OUT }}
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
              <div className="font-mono-num mt-1 text-[11px] text-[var(--text-muted)]">
                {connected && vramTotal > 0
                  ? `${Math.round(vramPct)}% occupé · ${(vramFree / 1024).toFixed(1)} Go libre`
                  : "En attente de connexion"}
              </div>
            </div>

            <div className="p-[var(--panel-pad)]">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">Latence tunnel</div>
              <div className="font-mono-num mt-1 text-[15px] font-semibold text-[var(--text-primary)]">
                {connected && colab?.latency_ms !== undefined ? `${colab.latency_ms} ms` : "—"}
              </div>
              <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                {connected ? colab?.url || "worker actif" : "Pont local WSL2 / Dry-Run disponible"}
              </div>
            </div>

            <div className="p-[var(--panel-pad)]">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">Commit worker</div>
              <div className="font-mono-num mt-1 text-[13px] font-medium text-[var(--text-primary)]">
                {connected ? colab?.git_commit || "N/A" : "—"}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                {connected && colab?.active_job_id
                  ? `Job actif : ${colab.active_job_id}`
                  : connected
                    ? "Runtime prêt"
                    : colab?.error
                      ? "Erreur de connexion"
                      : "Non synchronisé"}
              </div>
            </div>
          </div>

          {weightsEntries.length > 0 && (
            <div className="px-[var(--panel-pad)] py-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--text-muted)]">
                  Matrice de disponibilité des poids modèles
                </span>
                <span className="font-mono-num text-[11px] text-[var(--text-secondary)]">
                  {weightsEntries.filter(([, ok]) => ok).length} / {weightsEntries.length} prêts
                </span>
              </div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-3 lg:grid-cols-5">
                {weightsEntries.map(([key, ready]) => (
                  <div
                    key={key}
                    className="flex items-center justify-between rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[12px]"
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
      desc: "Chargez un PDB/AFDB, isolez le site métallique ou la poche ligand et ajustez les contigs.",
      action: "Ouvrir Cible & Contigs",
      icon: Target,
      onClick: onOpenBuilder,
    },
    {
      num: "2",
      title: "Configurer le pipeline",
      desc: "Activez les étapes dans le DAG 11 phases, chargez un preset et vérifiez la validation Zod.",
      action: "Ouvrir Pipeline Studio",
      icon: SlidersHorizontal,
      onClick: onOpenPipeline,
    },
    {
      num: "3",
      title: "Explorer la campagne démo",
      desc: "Activez instantanément le jeu de données simulé (520 candidats, PAE/pLDDT et structures 3D).",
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
          Aucune campagne détectée dans l'espace de travail. Suivez le parcours guidé ou chargez le dataset de démonstration.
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
                <Button
                  variant={s.primary ? "primary" : "secondary"}
                  size="sm"
                  onClick={s.onClick}
                >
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
  const setColabModalOpen = useStudioStore((s) => s.setColabModalOpen);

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

  const bestPlddt = useMemo(() => {
    if (runs.length === 0) return 0;
    return Math.max(...runs.map((r) => r.best_plddt || 0));
  }, [runs]);

  const totalPassed = useMemo(() => {
    return runs.reduce((acc, r) => acc + (r.n_passed || 0), 0);
  }, [runs]);

  const handleActivateDemo = () => {
    setMockMode(true);
    setActiveView("analytics");
  };

  const handleOpenRun = (runId: string) => {
    setCurrentRunId(runId);
    setActiveView("analytics");
  };

  const kpis = [
    {
      label: "Cibles PDB",
      value: String(targetsCount),
      meta: "inputs/targets/",
      icon: Target,
    },
    {
      label: "Ligands SDF",
      value: String(ligandsCount),
      meta: "inputs/ligands/",
      icon: FlaskConical,
    },
    {
      label: "Campagnes",
      value: String(runs.length),
      meta: `${totalPassed} candidat${totalPassed > 1 ? "s" : ""} PASS`,
      icon: Database,
    },
    {
      label: "Meilleur pLDDT",
      value: bestPlddt > 0 ? bestPlddt.toFixed(1) : "—",
      meta: bestPlddt >= 90 ? "Confiance très élevée" : bestPlddt >= 70 ? "Confiance élevée" : "Aucune mesure",
      icon: Activity,
      valueClass: bestPlddt > 0 ? plddtTextColor(bestPlddt) : undefined,
    },
  ];

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <PanelHeader
        title="Vue d'ensemble"
        subtitle="Statut GPU, inventaire de l'espace de travail et campagnes récentes"
        actions={
          <>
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
            <Button variant="primary" size="sm" onClick={() => setActiveView("pipeline")}>
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Pipeline Studio
            </Button>
          </>
        }
      />

      <div className="flex-1 overflow-y-auto p-[var(--panel-pad)]">
        <div className="mx-auto flex max-w-[1360px] flex-col gap-[var(--panel-gap)]">
          {/* Resource counts */}
          <div className="grid grid-cols-2 gap-[var(--panel-gap)] lg:grid-cols-4">
            {kpis.map((item, idx) => {
              const Icon = item.icon;
              return (
                <motion.div
                  key={item.label}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.18, delay: idx * 0.03, ease: EASE_OUT }}
                  className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] p-[var(--panel-pad)]"
                >
                  <div className="flex items-center justify-between text-[12px] text-[var(--text-muted)]">
                    <span>{item.label}</span>
                    <Icon className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  </div>
                  <div
                    className={cn(
                      "font-mono-num mt-2 text-[22px] font-semibold leading-none tracking-[-0.02em] text-[var(--text-primary)]",
                      item.valueClass,
                    )}
                  >
                    {workspaceQuery.isLoading || runsQuery.isLoading ? "—" : item.value}
                  </div>
                  <div className="font-mono-num mt-1.5 text-[11px] text-[var(--text-muted)]">
                    {item.meta}
                  </div>
                </motion.div>
              );
            })}
          </div>

          {/* GPU / Colab Telemetry */}
          <TelemetrySection
            colab={workspaceQuery.data?.colab}
            loading={workspaceQuery.isLoading}
            onConnect={() => setColabModalOpen(true)}
            onRefresh={() => {
              workspaceQuery.refetch();
              runsQuery.refetch();
            }}
            refreshing={workspaceQuery.isFetching || runsQuery.isFetching}
          />

          {/* Quick Action bar when runs exist OR 3-click guided onboarding */}
          {!runsQuery.isLoading && runs.length === 0 ? (
            <GuidedOnboarding
              onOpenBuilder={() => setActiveView("builder")}
              onOpenPipeline={() => setActiveView("pipeline")}
              onStartDemo={handleActivateDemo}
            />
          ) : (
            <section className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)]">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-[var(--panel-pad)] py-3">
                <div className="flex items-center gap-2.5">
                  <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                    Campagnes récentes
                  </h2>
                  <Badge mono>{runs.length}</Badge>
                </div>
                <div className="flex items-center gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setActiveView("builder")}>
                    <Target className="h-3.5 w-3.5" />
                    Nouvelle cible
                  </Button>
                  {!mockMode && (
                    <Button variant="ghost" size="sm" onClick={handleActivateDemo}>
                      <Play className="h-3.5 w-3.5" />
                      Charger Démo (520)
                    </Button>
                  )}
                </div>
              </div>

              {runsQuery.isLoading ? (
                <div className="space-y-2 p-[var(--panel-pad)]">
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-[12px]">
                    <thead>
                      <tr className="border-b border-[var(--border)] bg-[var(--bg-subtle)] text-[11px] font-medium text-[var(--text-muted)]">
                        <th className="px-4 py-2">Identifiant du run</th>
                        <th className="px-3 py-2">Origine</th>
                        <th className="px-3 py-2 text-right">Candidats</th>
                        <th className="px-3 py-2 text-right">Validés</th>
                        <th className="px-3 py-2 text-right">PASS</th>
                        <th className="px-3 py-2 text-right">Meilleur pLDDT</th>
                        <th className="px-3 py-2 text-right">Score</th>
                        <th className="px-4 py-2 text-right">Mise à jour</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {runs.map((run) => (
                        <tr
                          key={run.run_id}
                          onClick={() => handleOpenRun(run.run_id)}
                          className="h-[var(--row-height)] cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                        >
                          <td className="px-4 font-medium text-[var(--text-primary)]">
                            <span className="font-mono-num">{run.run_id}</span>
                          </td>
                          <td className="px-3">
                            <Badge
                              tone={
                                run.origin.toLowerCase().includes("colab")
                                  ? "accent"
                                  : run.origin.toLowerCase().includes("demo") || run.origin.toLowerCase().includes("démo")
                                    ? "warn"
                                    : "neutral"
                              }
                            >
                              {run.origin}
                            </Badge>
                          </td>
                          <td className="font-mono-num px-3 text-right text-[var(--text-secondary)]">
                            {run.n_total}
                          </td>
                          <td className="font-mono-num px-3 text-right text-[var(--text-secondary)]">
                            {run.n_validated}
                          </td>
                          <td className="font-mono-num px-3 text-right">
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
                          <td className={cn("font-mono-num px-3 text-right font-medium", plddtTextColor(run.best_plddt))}>
                            {run.best_plddt > 0 ? run.best_plddt.toFixed(1) : "—"}
                          </td>
                          <td className="font-mono-num px-3 text-right text-[var(--text-primary)]">
                            {run.best_score > 0 ? run.best_score.toFixed(1) : "—"}
                          </td>
                          <td className="font-mono-num px-4 text-right text-[var(--text-muted)]">
                            {formatRelativeTime(run.timestamp)}
                          </td>
                        </tr>
                      ))}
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
