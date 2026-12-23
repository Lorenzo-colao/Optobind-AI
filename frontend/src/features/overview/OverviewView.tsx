import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import {
  Activity,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Award,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  FlaskConical,
  GitCompareArrows,
  Layers,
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

/** Crisp inline SVG micro-sparkline for Bento KPI cards */
function Sparkline({
  values,
  color,
}: {
  values: number[];
  color: string;
}) {
  if (values.length < 2) return null;
  const w = 72;
  const h = 28;
  const pad = 2.5;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const pts = values.map((v, i) => {
    const x = pad + (i / (values.length - 1)) * (w - pad * 2);
    const y = h - pad - ((v - min) / range) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const areaPts = `${pad},${h - pad} ${pts.join(" ")} ${(w - pad).toFixed(1)},${h - pad}`;
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="shrink-0 overflow-visible" aria-hidden="true">
      <polygon points={areaPts} fill={color} fillOpacity={0.12} />
      <polyline
        points={pts.join(" ")}
        fill="none"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function KpiBentoCard({
  label,
  value,
  subtext,
  badgeText,
  badgeTone = "neutral",
  icon: Icon,
  iconBg,
  iconColor,
  sparkValues,
  sparkColor,
  valueClassName,
  loading,
}: {
  label: string;
  value: React.ReactNode;
  subtext: string;
  badgeText?: string;
  badgeTone?: "neutral" | "pass" | "warn" | "fail" | "accent";
  icon: React.ComponentType<{ className?: string }>;
  iconBg: string;
  iconColor: string;
  sparkValues?: number[];
  sparkColor?: string;
  valueClassName?: string;
  loading?: boolean;
}) {
  return (
    <div className="bento-card flex flex-col justify-between gap-3 p-5">
      <div className="flex items-start justify-between gap-3">
        <span className="text-[12.5px] font-medium text-[var(--text-secondary)]">{label}</span>
        <div
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]"
          style={{ backgroundColor: iconBg, color: iconColor }}
        >
          <Icon className="h-[18px] w-[18px]" />
        </div>
      </div>

      <div className="flex items-end justify-between gap-2">
        <div className={cn("font-mono-num text-[28px] font-semibold leading-none tracking-[-0.03em] text-[var(--text-primary)]", valueClassName)}>
          {loading ? <Skeleton className="h-7 w-20" /> : value}
        </div>
        {!loading && sparkValues && sparkValues.length >= 2 && sparkColor && (
          <Sparkline values={sparkValues} color={sparkColor} />
        )}
      </div>

      <div className="flex items-center justify-between gap-2 pt-0.5">
        <span className="truncate text-[11.5px] text-[var(--text-muted)]">{subtext}</span>
        {badgeText && <Badge tone={badgeTone}>{badgeText}</Badge>}
      </div>
    </div>
  );
}

function RuntimeWidget({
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
  const [expanded, setExpanded] = useState(false);

  const vramTotal = colab?.vram_total_mb ?? 0;
  const vramFree = colab?.vram_free_mb ?? 0;
  const vramUsed = vramTotal > 0 ? Math.max(0, vramTotal - vramFree) : 0;
  const vramPct = vramTotal > 0 ? Math.min(100, (vramUsed / vramTotal) * 100) : 0;
  const weightsEntries = Object.entries(colab?.weights ?? {});

  return (
    <section className="bento-card flex flex-col gap-3 p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div
            className="flex h-8 w-8 items-center justify-center rounded-[10px]"
            style={{
              backgroundColor: connected ? "var(--status-pass-soft)" : "var(--bg-subtle)",
              color: connected ? "var(--status-pass)" : "var(--text-muted)",
            }}
          >
            <Cpu className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">Runtime GPU</h3>
            <p className="text-[11px] text-[var(--text-muted)]">
              {connected ? colab?.gpu_name || "Worker Colab actif" : "Colab hors ligne · WSL2 prêt"}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          title="Actualiser la télémétrie"
          className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[8px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
        </button>
      </div>

      {loading ? (
        <Skeleton className="h-9 w-full" />
      ) : connected ? (
        <div className="space-y-2.5">
          {vramTotal > 0 && (
            <div>
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[var(--text-muted)]">VRAM utilisée</span>
                <span className="font-mono-num font-medium text-[var(--text-primary)]">
                  {(vramUsed / 1024).toFixed(1)} / {(vramTotal / 1024).toFixed(1)} Go ({Math.round(vramPct)}%)
                </span>
              </div>
              <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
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
          )}

          {weightsEntries.length > 0 && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="flex w-full cursor-pointer items-center justify-between rounded-[8px] bg-[var(--bg-subtle)] px-3 py-1.5 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <span>
                Poids modèles :{" "}
                <strong className="font-mono-num text-[var(--text-primary)]">
                  {weightsEntries.filter(([, ok]) => ok).length}/{weightsEntries.length}
                </strong>
              </span>
              {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          )}

          {expanded && weightsEntries.length > 0 && (
            <div className="grid grid-cols-2 gap-1.5">
              {weightsEntries.map(([key, ready]) => (
                <div
                  key={key}
                  className="flex items-center justify-between rounded-[7px] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px]"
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
          )}
        </div>
      ) : (
        <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
          Connectez votre tunnel Colab A100/L4 pour diffuser de nouvelles campagnes ou utilisez le mode local.
        </p>
      )}

      <Button
        variant={connected ? "secondary" : "primary"}
        size="sm"
        className="w-full"
        onClick={onConnect}
      >
        <Server className="h-3.5 w-3.5" />
        {connected ? "Gérer la connexion Colab" : "Connecter Colab GPU"}
      </Button>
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
    <section className="bento-card overflow-hidden p-6">
      <div className="mb-5">
        <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
          Démarrage rapide en 3 étapes
        </h2>
        <p className="mt-1 text-[12.5px] text-[var(--text-muted)]">
          Aucune campagne détectée dans l&apos;espace de travail. Suivez le parcours guidé ou chargez le dataset de démonstration.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {steps.map((s) => {
          const Icon = s.icon;
          return (
            <div
              key={s.num}
              className="flex flex-col justify-between gap-4 rounded-[12px] bg-[var(--bg-subtle)] p-4"
            >
              <div>
                <div className="flex items-center gap-2.5">
                  <span className="font-mono-num inline-flex h-6 w-6 items-center justify-center rounded-[8px] bg-[var(--accent-soft)] text-[11.5px] font-semibold text-[var(--accent)]">
                    {s.num}
                  </span>
                  <Icon className="h-4 w-4 text-[var(--text-secondary)]" />
                  <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">{s.title}</h3>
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
    const chronological = [...realRuns]
      .filter((r) => r.n_validated > 0)
      .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
      .slice(-14);

    const totalValidated = realRuns.reduce((acc, r) => acc + (r.n_validated || 0), 0);
    const totalPassed = realRuns.reduce((acc, r) => acc + (r.n_passed || 0), 0);
    const passRate = totalValidated > 0 ? (totalPassed / totalValidated) * 100 : 0;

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
      passRate,
      bestPlddt,
      recordRun,
      sparkScores: chronological.map((r) => r.best_score || 0),
      sparkValidated: chronological.map((r) => r.n_validated || 0),
      sparkPlddt: chronological.map((r) => r.best_plddt || 0),
      sparkPassed: chronological.map((r) => r.n_passed || 0),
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
    if (sortCol !== col) return <ArrowUpDown className="h-3 w-3 opacity-35" />;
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
        subtitle="Suivi multi-campagnes, performance des modèles et pilotage rapide"
        actions={
          <>
            {toast && <Badge tone="warn">{toast}</Badge>}
            {!mockMode ? (
              <Button variant="secondary" size="sm" onClick={handleActivateDemo}>
                <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                Démo (520)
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
              Lancer un run
            </Button>
          </>
        }
      />

      <div className="flex-1 overflow-y-auto px-6 pb-6 pt-2">
        <div className="mx-auto flex max-w-[1440px] flex-col gap-5">
          {/* 4 Floating Bento KPI Cards (Setproduct analytics style) */}
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiBentoCard
              label="Campagnes de production"
              value={stats.realCount}
              subtext={`${targetsCount} cibles · ${ligandsCount} ligands`}
              badgeText={`${runs.length} total`}
              badgeTone="accent"
              icon={FlaskConical}
              iconBg="var(--accent-soft)"
              iconColor="var(--accent)"
              sparkValues={stats.sparkScores}
              sparkColor="#6366f1"
              loading={runsQuery.isLoading}
            />

            <KpiBentoCard
              label="Structures validées 3D"
              value={stats.totalValidated}
              subtext="Chai-1 & Boltz-2"
              badgeText="All-Atom"
              badgeTone="neutral"
              icon={Layers}
              iconBg="rgba(56, 189, 248, 0.14)"
              iconColor="#0284c7"
              sparkValues={stats.sparkValidated}
              sparkColor="#0ea5e9"
              loading={runsQuery.isLoading}
            />

            <KpiBentoCard
              label="Candidats PASS"
              value={stats.totalPassed}
              subtext="Critères validés"
              badgeText={stats.totalValidated > 0 ? `${stats.passRate.toFixed(1)}% taux` : "0%"}
              badgeTone={stats.totalPassed > 0 ? "pass" : "neutral"}
              icon={Award}
              iconBg="var(--status-pass-soft)"
              iconColor="var(--status-pass)"
              sparkValues={stats.sparkPassed}
              sparkColor="#10b981"
              valueClassName={stats.totalPassed > 0 ? "text-[var(--status-pass)]" : undefined}
              loading={runsQuery.isLoading}
            />

            <KpiBentoCard
              label="Meilleur pLDDT global"
              value={
                <span className="inline-flex items-center gap-2">
                  {stats.bestPlddt > 0 && (
                    <span
                      className="h-3 w-3 rounded-full"
                      style={{ backgroundColor: plddtColor(stats.bestPlddt) }}
                    />
                  )}
                  <span>{stats.bestPlddt > 0 ? stats.bestPlddt.toFixed(1) : "—"}</span>
                </span>
              }
              subtext={stats.bestPlddt >= 90 ? "Très haute confiance" : "Confiance AlphaFold"}
              badgeText={stats.bestPlddt >= 85 ? "≥ 85 cible" : "En cours"}
              badgeTone={stats.bestPlddt >= 85 ? "pass" : "warn"}
              icon={Activity}
              iconBg="var(--status-warn-soft)"
              iconColor="var(--status-warn)"
              sparkValues={stats.sparkPlddt}
              sparkColor="#f59e0b"
              loading={runsQuery.isLoading}
            />
          </section>

          {/* Hero Bento Grid: 8-col Trend Chart + 4-col Record Run & Runtime GPU */}
          {!runsQuery.isLoading && runs.length > 0 && (
            <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <CampaignTrendChart
                runs={filteredRuns}
                onSelectRun={handleOpenRun}
                className="lg:col-span-8"
              />

              <div className="flex flex-col gap-4 lg:col-span-4">
                {/* Record Campaign Spotlight Card */}
                <section className="bento-card flex flex-1 flex-col justify-between gap-4 p-5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-[var(--status-warn-soft)] text-[var(--status-warn)]">
                        <Trophy className="h-4 w-4" />
                      </div>
                      <div>
                        <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                          Meilleure campagne
                        </h3>
                        <p className="text-[11px] text-[var(--text-muted)]">Record de score composite</p>
                      </div>
                    </div>
                    {stats.recordRun && (
                      <Badge tone={stats.recordRun.n_passed > 0 ? "pass" : "accent"}>
                        {stats.recordRun.n_passed > 0 ? `${stats.recordRun.n_passed} PASS` : "Top Score"}
                      </Badge>
                    )}
                  </div>

                  {stats.recordRun ? (
                    <>
                      <div className="rounded-[12px] bg-[var(--bg-subtle)] p-3.5">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="font-mono-num text-[30px] font-semibold leading-none tracking-[-0.03em] text-[var(--accent)]">
                            {stats.recordRun.best_score.toFixed(1)}
                          </span>
                          <span className="font-mono-num text-[12px] text-[var(--text-secondary)]">
                            pLDDT{" "}
                            <strong className="text-[var(--text-primary)]">
                              {stats.recordRun.best_plddt.toFixed(1)}
                            </strong>
                          </span>
                        </div>
                        <div
                          className="font-mono-num mt-2 truncate text-[12px] font-medium text-[var(--text-primary)]"
                          title={stats.recordRun.run_id}
                        >
                          {stats.recordRun.run_id}
                        </div>
                        <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                          <span>{stats.recordRun.n_validated} structures validées</span>
                          <span>{formatRelativeTime(stats.recordRun.timestamp)}</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <Button
                          variant="primary"
                          size="sm"
                          className="flex-1"
                          onClick={() => handleOpenRun(stats.recordRun!.run_id)}
                        >
                          Explorer
                          <ArrowRight className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={stats.recordRun.n_validated < 2 || busyAction === `cmp:${stats.recordRun.run_id}`}
                          onClick={() => handleCompareTop3Run(stats.recordRun!.run_id)}
                        >
                          <GitCompareArrows className="h-3.5 w-3.5" />
                          Top-3
                        </Button>
                      </div>
                    </>
                  ) : (
                    <div className="py-6 text-center text-[12.5px] text-[var(--text-muted)]">
                      Aucune campagne évaluée.
                    </div>
                  )}
                </section>

                {/* Runtime GPU Card */}
                <RuntimeWidget
                  colab={workspaceQuery.data?.colab}
                  loading={workspaceQuery.isLoading}
                  onConnect={() => setColabModalOpen(true)}
                  onRefresh={() => {
                    workspaceQuery.refetch();
                    runsQuery.refetch();
                  }}
                  refreshing={workspaceQuery.isFetching || runsQuery.isFetching}
                />
              </div>
            </section>
          )}

          {/* Guided Onboarding OR Campaign History Bento Table */}
          {!runsQuery.isLoading && runs.length === 0 ? (
            <GuidedOnboarding
              onOpenBuilder={() => setActiveView("builder")}
              onOpenPipeline={() => setActiveView("pipeline")}
              onStartDemo={handleActivateDemo}
            />
          ) : (
            <section className="bento-card overflow-hidden">
              {/* Filter & Search Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-4">
                <div className="flex flex-wrap items-center gap-3">
                  <div>
                    <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                      Historique des campagnes
                    </h2>
                  </div>
                  <Badge mono tone="neutral">
                    {filteredRuns.length} / {runs.length}
                  </Badge>

                  {/* Segmented Origin Filter Pills */}
                  <div className="flex items-center gap-0.5 rounded-[10px] bg-[var(--bg-subtle)] p-1">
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
                          "h-7 cursor-pointer rounded-[7px] px-2.5 text-[11.5px] font-medium transition-all",
                          originFilter === id
                            ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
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
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Rechercher un run…"
                    className="h-9 w-[240px] rounded-[10px] border border-[var(--border)] bg-[var(--bg-subtle)] pr-8 pl-9 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-colors focus:border-[var(--accent)] focus:bg-[var(--bg-surface)]"
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch("")}
                      className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      aria-label="Effacer la recherche"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {runsQuery.isLoading ? (
                <div className="space-y-2.5 p-5">
                  <Skeleton className="h-10 w-full" />
                  <Skeleton className="h-10 w-full" />
                  <Skeleton className="h-10 w-full" />
                </div>
              ) : filteredRuns.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-3 py-12 text-center">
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
                  <table className="w-full border-collapse text-left text-[12.5px]">
                    <thead>
                      <tr className="border-b border-[var(--border)] bg-[var(--bg-subtle)]/70 text-[11px] font-semibold tracking-[0.02em] text-[var(--text-muted)] uppercase">
                        <th
                          onClick={() => toggleSort("run_id")}
                          className="cursor-pointer px-5 py-3 select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center gap-1.5">
                            Campagne {renderSortIcon("run_id")}
                          </span>
                        </th>
                        <th className="px-3 py-3">Origine</th>
                        <th
                          onClick={() => toggleSort("n_total")}
                          className="cursor-pointer px-3 py-3 text-right select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            Total {renderSortIcon("n_total")}
                          </span>
                        </th>
                        <th
                          onClick={() => toggleSort("n_validated")}
                          className="cursor-pointer px-3 py-3 text-right select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            Validés {renderSortIcon("n_validated")}
                          </span>
                        </th>
                        <th
                          onClick={() => toggleSort("n_passed")}
                          className="cursor-pointer px-3 py-3 text-right select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            PASS {renderSortIcon("n_passed")}
                          </span>
                        </th>
                        <th
                          onClick={() => toggleSort("best_plddt")}
                          className="cursor-pointer px-3 py-3 text-right select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            pLDDT max {renderSortIcon("best_plddt")}
                          </span>
                        </th>
                        <th
                          onClick={() => toggleSort("best_score")}
                          className="cursor-pointer px-3 py-3 text-right select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            Score {renderSortIcon("best_score")}
                          </span>
                        </th>
                        <th
                          onClick={() => toggleSort("timestamp")}
                          className="cursor-pointer px-3 py-3 text-right select-none hover:text-[var(--text-primary)]"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            Date {renderSortIcon("timestamp")}
                          </span>
                        </th>
                        <th className="px-5 py-3 text-right">Actions</th>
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
                            className="h-[46px] cursor-pointer transition-colors hover:bg-[var(--bg-hover)]/75"
                          >
                            <td className="max-w-[280px] truncate px-5 font-medium text-[var(--text-primary)]">
                              <span className="font-mono-num" title={run.run_id}>
                                {run.run_id}
                              </span>
                            </td>
                            <td className="px-3">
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
                            <td className="font-mono-num px-3 text-right text-[var(--text-secondary)]">
                              {run.n_total}
                            </td>
                            <td className="font-mono-num px-3 text-right text-[var(--text-secondary)]">
                              {run.n_validated}
                            </td>
                            <td className="font-mono-num px-3 text-right">
                              {run.n_passed > 0 ? (
                                <Badge tone="pass" mono>
                                  {run.n_passed}
                                </Badge>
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
                                <div className="relative ml-auto inline-flex w-[72px] items-center justify-end overflow-hidden rounded-[6px] bg-[var(--bg-subtle)] px-2 py-1">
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
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={run.n_validated < 2 || isCmpBusy}
                                  onClick={() => handleCompareTop3Run(run.run_id)}
                                  title="Comparer le Top-3 de cette campagne"
                                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/50 hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-35"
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
                                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/50 hover:text-[var(--accent)] disabled:opacity-40"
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
