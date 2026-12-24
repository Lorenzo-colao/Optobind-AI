import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import {
  Activity,
  AlertCircle,
  ArrowDownToLine,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  Circle,
  Copy,
  Cpu,
  Download,
  Loader2,
  MinusCircle,
  RotateCw,
  Search,
  Sparkles,
  Square,
  Terminal,
  Trophy,
  X,
  XCircle,
} from "lucide-react";
import { api } from "@/api/client";
import type { LogLevel } from "@/api/types";
import type { StageId } from "@/schemas/pipelineConfig";
import { useStudioStore } from "@/store/useStudioStore";
import { plddtColor } from "@/features/viewer-3d/molstarLoader";
import { Button, cn } from "@/ui/design-system";
import {
  parseLiveRunTelemetry,
  type LiveStageState,
  type LiveStageSummary,
} from "./parseLiveRunTelemetry";
import { LiveRunProgressChart } from "./LiveRunProgressChart";

type RightTab = "results" | "chart" | "logs";

const LEVEL_FILTERS: Array<LogLevel | "ALL"> = ["ALL", "INFO", "WARN", "ERROR"];

function formatDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "0m 00s";
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  return `${m}m ${String(r).padStart(2, "0")}s`;
}

function classifyLogLevel(line: string): LogLevel {
  const up = line.toUpperCase();
  if (up.includes("ERROR") || up.includes("EXCEPTION") || up.includes("TRACEBACK")) return "ERROR";
  if (up.includes("WARN")) return "WARN";
  if (up.includes("DEBUG")) return "DEBUG";
  return "INFO";
}

function StageStatusIcon({ state }: { state: LiveStageState }) {
  if (state === "running") {
    return <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--accent)]" />;
  }
  if (state === "done") {
    return <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--status-pass)]" />;
  }
  if (state === "failed") {
    return <XCircle className="h-4 w-4 shrink-0 text-[var(--status-fail)]" />;
  }
  if (state === "skipped") {
    return <MinusCircle className="h-4 w-4 shrink-0 text-[var(--text-muted)]/50" />;
  }
  return <Circle className="h-4 w-4 shrink-0 text-[var(--border-strong)]" />;
}

export function LiveRunView() {
  const queryClient = useQueryClient();
  const mockMode = useStudioStore((s) => s.mockMode);
  const activeJobId = useStudioStore((s) => s.activeJobId);
  const activeJobMeta = useStudioStore((s) => s.activeJobMeta);
  const liveJobStatus = useStudioStore((s) => s.liveJobStatus);
  const liveJobError = useStudioStore((s) => s.liveJobError);
  const draftConfig = useStudioStore((s) => s.draftConfig);
  const setActiveJobId = useStudioStore((s) => s.setActiveJobId);
  const setActiveJobMeta = useStudioStore((s) => s.setActiveJobMeta);
  const setLiveJobStatus = useStudioStore((s) => s.setLiveJobStatus);
  const setLiveJobError = useStudioStore((s) => s.setLiveJobError);
  const dismissActiveJob = useStudioStore((s) => s.dismissActiveJob);
  const setCurrentRunId = useStudioStore((s) => s.setCurrentRunId);
  const setActiveView = useStudioStore((s) => s.setActiveView);

  const [rightTab, setRightTab] = useState<RightTab>("results");
  const [pinnedStage, setPinnedStage] = useState<StageId | null>(null);
  const [levelFilter, setLevelFilter] = useState<LogLevel | "ALL">("ALL");
  const [filterByStage, setFilterByStage] = useState(false);
  const [logSearch, setLogSearch] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);
  const [busyAction, setBusyAction] = useState(false);

  const logScrollRef = useRef<HTMLDivElement | null>(null);

  const workspaceQ = useQuery({
    queryKey: ["workspace", mockMode],
    queryFn: () => api.getWorkspace(),
    refetchInterval: mockMode ? false : 15_000,
  });

  const cfgForStages = activeJobMeta?.config ?? draftConfig;
  const stageEnabled = useMemo<Partial<Record<StageId, boolean>>>(
    () => ({
      boltzgen: true,
      ligandmpnn: true,
      prefilter: Boolean(cfgForStages.pre_filter.enabled),
      chai_express: Boolean(cfgForStages.alphafold.express_funnel),
      chai_hq: true,
      auto_refine: Boolean(cfgForStages.refinement.enabled),
      allostery: Boolean(cfgForStages.allostery.enabled),
      switch_design: Boolean(cfgForStages.refinement.enabled && cfgForStages.refinement.multistate_switch),
      boltz2: Boolean(cfgForStages.boltz2.enabled),
      maturation: Boolean(cfgForStages.refinement.enabled && cfgForStages.refinement.boltz2_maturation),
      md_reporting: true,
    }),
    [cfgForStages],
  );

  const telemetry = useMemo(
    () => parseLiveRunTelemetry(liveJobStatus, stageEnabled),
    [liveJobStatus, stageEnabled],
  );

  const isRunning =
    liveJobStatus?.status === "running" ||
    liveJobStatus?.status === "starting" ||
    liveJobStatus?.status === "queued";
  const isCompleted = liveJobStatus?.status === "completed";
  const isFailed = liveJobStatus?.status === "failed";
  const isCancelled = liveJobStatus?.status === "cancelled";

  // Follow active stage automatically unless user manually clicked a specific stage
  const focusedStageId: StageId =
    pinnedStage ?? telemetry.activeStageId ?? (isCompleted ? "md_reporting" : "boltzgen");

  const focusedStage: LiveStageSummary =
    telemetry.stages.find((s) => s.id === focusedStageId) ?? telemetry.stages[0];

  // Auto-scroll log viewport
  useEffect(() => {
    if (rightTab === "logs" && autoScroll && logScrollRef.current) {
      logScrollRef.current.scrollTop = logScrollRef.current.scrollHeight;
    }
  }, [liveJobStatus?.logs, rightTab, autoScroll]);

  // Refresh run list when a job completes so Explorateur sees it immediately
  useEffect(() => {
    if (isCompleted) {
      queryClient.invalidateQueries({ queryKey: ["runs"] });
    }
  }, [isCompleted, queryClient]);

  const parsedLogs = useMemo(() => {
    const raw = liveJobStatus?.logs ?? [];
    const stageSet = filterByStage ? new Set(focusedStage.logIndices) : null;
    const needle = logSearch.trim().toLowerCase();
    return raw
      .map((text, index) => ({
        index,
        text,
        level: classifyLogLevel(text),
        isModule: /MODULE\s+\d|═══|───/i.test(text),
        isPass: /\bPASS\b/.test(text) && !/\bFAIL\b/.test(text),
      }))
      .filter((entry) => {
        if (stageSet && !stageSet.has(entry.index)) return false;
        if (levelFilter !== "ALL" && entry.level !== levelFilter) return false;
        if (needle && !entry.text.toLowerCase().includes(needle)) return false;
        return true;
      });
  }, [liveJobStatus?.logs, filterByStage, focusedStage.logIndices, levelFilter, logSearch]);

  const handleCancel = async () => {
    if (!activeJobId) return;
    setBusyAction(true);
    try {
      await api.cancelJob(activeJobId);
    } catch (err) {
      setLiveJobError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  };

  const handleRerun = async () => {
    if (!activeJobId) return;
    setBusyAction(true);
    setLiveJobError(null);
    setPinnedStage(null);
    try {
      const cfg = activeJobMeta?.config ?? draftConfig;
      const res = await api.rerunStage(activeJobId, cfg);
      const execMode = activeJobMeta?.execMode ?? (mockMode ? "dry_run" : "colab");
      setActiveJobMeta({
        runId: res.run_id,
        execMode,
        target: cfg.inputs.target,
        ligand: cfg.inputs.ligand,
        config: cfg,
        startedAt: Date.now(),
      });
      setLiveJobStatus({
        run_id: res.run_id,
        mode: mockMode ? "mock" : execMode,
        status: "starting",
        stage: "initializing",
        progress_pct: 0,
        elapsed_sec: 0,
        eta_sec: null,
        logs: [`[INFO] Relance de la campagne ${res.run_id}…`],
        next_offset: 0,
      });
      setActiveJobId(res.run_id);
    } catch (err) {
      setLiveJobError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  };

  const handleOpenInExplorer = () => {
    if (!activeJobId) return;
    setCurrentRunId(activeJobId);
    setActiveView("analytics");
  };

  const handleCopyLogs = async () => {
    try {
      await navigator.clipboard.writeText(parsedLogs.map((l) => l.text).join("\n"));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* ignore */
    }
  };

  const handleDownloadLogs = () => {
    const text = (liveJobStatus?.logs ?? []).join("\n");
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${activeJobId || "optobind_run"}.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!activeJobId) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 bg-[var(--bg-canvas)] p-6 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-[14px] bg-[var(--accent-soft)] text-[var(--accent)]">
          <Activity className="h-6 w-6" />
        </div>
        <div className="space-y-1">
          <h2 className="font-[var(--font-display)] text-[17px] font-semibold text-[var(--text-primary)]">
            Aucun run actif
          </h2>
          <p className="max-w-md text-[13px] text-[var(--text-muted)]">
            Lancez une campagne depuis Pipeline Studio pour suivre chaque étape et vos candidats en temps réel ici.
          </p>
        </div>
        <Button variant="primary" size="md" onClick={() => setActiveView("pipeline")}>
          Ouvrir Pipeline Studio
          <ArrowRight className="h-4 w-4" />
        </Button>
      </div>
    );
  }

  const colab = workspaceQ.data?.colab;
  const gpuName =
    liveJobStatus?.gpu_name ||
    (colab?.connected ? colab.gpu_name : null) ||
    (activeJobMeta?.execMode === "dry_run" ? "Mode Dry-Run CPU" : "GPU en attente");
  const vramTotalMb =
    liveJobStatus?.vram_total_mb || (colab?.connected ? colab.vram_total_mb : 0) || 0;
  const vramUsedMb =
    liveJobStatus?.vram_used_mb ??
    (colab?.connected && colab.vram_total_mb && colab.vram_free_mb !== undefined
      ? Math.max(0, colab.vram_total_mb - colab.vram_free_mb)
      : 0);
  const vramPct = vramTotalMb > 0 ? Math.min(100, Math.max(0, (vramUsedMb / vramTotalMb) * 100)) : 0;

  const progressPct = Math.min(100, Math.max(0, Math.round(liveJobStatus?.progress_pct ?? 0)));
  const targetName = (activeJobMeta?.target || draftConfig.inputs.target).split(/[\\/]/).pop() || "—";
  const ligandName = (activeJobMeta?.ligand || draftConfig.inputs.ligand).split(/[\\/]/).pop() || "—";

  const statusPill = isCompleted
    ? { label: "Terminé", cls: "bg-[var(--status-pass-soft)] text-[var(--status-pass)]", dot: "bg-[var(--status-pass)]" }
    : isFailed
      ? { label: "Erreur", cls: "bg-[var(--status-fail-soft)] text-[var(--status-fail)]", dot: "bg-[var(--status-fail)]" }
      : isCancelled
        ? { label: "Annulé", cls: "bg-[var(--status-warn-soft)] text-[var(--status-warn)]", dot: "bg-[var(--status-warn)]" }
        : { label: "En cours", cls: "bg-[var(--accent-soft)] text-[var(--accent)]", dot: "bg-[var(--accent)] animate-pulse" };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Crisp Editorial Top Header */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--bg-surface)] px-6 py-3.5">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-[var(--font-display)] truncate text-[18px] font-bold tracking-[-0.025em] text-[var(--text-primary)]">
              {activeJobId}
            </h1>
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
                statusPill.cls,
              )}
            >
              <span className={cn("h-1.5 w-1.5 rounded-full", statusPill.dot)} />
              {statusPill.label}
            </span>
            {mockMode && (
              <span className="rounded-full bg-[var(--status-warn-soft)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--status-warn)]">
                Mode Démo
              </span>
            )}
          </div>
          <p className="font-mono-num flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-[var(--text-muted)]">
            <span>{targetName}</span>
            <span className="opacity-45">·</span>
            <span>{ligandName}</span>
            <span className="opacity-45">·</span>
            <span>
              {activeJobMeta?.execMode === "colab"
                ? "Colab GPU"
                : activeJobMeta?.execMode === "local_wsl"
                  ? "Local WSL2"
                  : "Simulation / Dry-Run"}
            </span>
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {isRunning ? (
            <Button variant="danger" size="sm" onClick={handleCancel} disabled={busyAction}>
              <Square className="h-3.5 w-3.5" />
              Annuler le run
            </Button>
          ) : (
            <>
              <Button variant="secondary" size="sm" onClick={handleRerun} disabled={busyAction}>
                <RotateCw className="h-3.5 w-3.5" />
                Relancer
              </Button>
              {isCompleted && (
                <Button variant="primary" size="sm" onClick={handleOpenInExplorer}>
                  <span>Ouvrir dans l’Explorateur</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              )}
              <button
                type="button"
                onClick={dismissActiveJob}
                title="Fermer l’onglet Run en direct"
                aria-label="Fermer l’onglet Run en direct"
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-[8px] bg-[var(--bg-subtle)] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </>
          )}
        </div>
      </header>

      {/* Main Content */}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden px-6 py-4">
        {liveJobError && (
          <div className="flex shrink-0 items-center gap-2 rounded-[10px] border border-[var(--status-fail)]/30 bg-[var(--status-fail-soft)] px-3.5 py-2 text-[12px] text-[var(--status-fail)]">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{liveJobError}</span>
          </div>
        )}

        {/* Row 1: 4 Setproduct Hero KPI Cards */}
        <section className="grid shrink-0 grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {/* KPI 1: Global Progress */}
          <div className="bento-card flex flex-col justify-between p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium text-[var(--text-muted)]">Progression</span>
              <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                {formatDuration(liveJobStatus?.elapsed_sec)}
                {isRunning && liveJobStatus?.eta_sec ? ` · ETA ~${formatDuration(liveJobStatus.eta_sec)}` : ""}
              </span>
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2">
              <span className="font-display-num text-[24px] font-bold leading-none tracking-[-0.03em] text-[var(--text-primary)]">
                {progressPct}%
              </span>
              <span className="truncate text-[11.5px] font-medium text-[var(--accent)]">
                {isCompleted ? "Pipeline terminé" : focusedStage.shortLabel}
              </span>
            </div>
            <div className="mt-2.5 h-[4px] w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
              <motion.div
                initial={{ scaleX: 0 }}
                animate={{ scaleX: progressPct / 100 }}
                transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
                style={{ transformOrigin: "left" }}
                className={cn(
                  "h-full w-full rounded-full",
                  isFailed
                    ? "bg-[var(--status-fail)]"
                    : isCompleted
                      ? "bg-[var(--status-pass)]"
                      : "bg-[var(--accent-solid)]",
                )}
              />
            </div>
          </div>

          {/* KPI 2: Funnel & PASS */}
          <div className="bento-card flex flex-col justify-between p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium text-[var(--text-muted)]">Candidats &amp; PASS</span>
              <Sparkles className="h-3.5 w-3.5 text-[var(--status-pass)]" />
            </div>
            <div className="mt-1.5 flex items-baseline gap-2.5">
              <span className="font-display-num text-[24px] font-bold leading-none tracking-[-0.03em] text-[var(--text-primary)]">
                {telemetry.funnel.passCount}
              </span>
              <span className="text-[12px] font-semibold text-[var(--status-pass)]">PASS</span>
              <span className="font-mono-num ml-auto text-[11.5px] text-[var(--text-muted)]">
                {telemetry.funnel.validated3D} validés 3D
              </span>
            </div>
            <div className="font-mono-num mt-2 flex items-center gap-1.5 truncate text-[11px] text-[var(--text-muted)]">
              <span>{telemetry.funnel.scaffoldsKept ?? telemetry.funnel.scaffoldsGenerated ?? "—"} sq.</span>
              <span>→</span>
              <span>{telemetry.funnel.sequencesKept ?? telemetry.funnel.sequencesGenerated ?? "—"} séq.</span>
              <span>→</span>
              <span>{telemetry.funnel.validated3D} 3D</span>
              {telemetry.funnel.mdCount > 0 && (
                <>
                  <span>→</span>
                  <span className="text-[var(--status-pass)]">{telemetry.funnel.mdCount} MD</span>
                </>
              )}
            </div>
          </div>

          {/* KPI 3: Live Champion */}
          <div className="bento-card flex flex-col justify-between p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium text-[var(--text-muted)]">Meilleur en direct</span>
              <Trophy className="h-3.5 w-3.5 text-[var(--accent)]" />
            </div>
            <div className="mt-1.5 flex items-baseline gap-3">
              <div className="flex items-center gap-1.5">
                {telemetry.best.plddt !== null && (
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: plddtColor(telemetry.best.plddt) }}
                  />
                )}
                <span className="font-display-num text-[22px] font-bold leading-none tracking-[-0.025em] text-[var(--text-primary)]">
                  {telemetry.best.plddt !== null ? telemetry.best.plddt.toFixed(1) : "—"}
                </span>
                <span className="text-[11px] text-[var(--text-muted)]">pLDDT</span>
              </div>
              {telemetry.best.switchScore !== null && (
                <div className="font-mono-num ml-auto text-[11.5px] text-[var(--text-secondary)]">
                  Sw <strong className="text-[var(--text-primary)]">{telemetry.best.switchScore.toFixed(1)}</strong>
                </div>
              )}
            </div>
            <div className="font-mono-num mt-2 flex items-center justify-between gap-2 truncate text-[11px] text-[var(--text-muted)]">
              <span className="truncate">{telemetry.best.championName ?? "En attente de Chai-1…"}</span>
              {telemetry.best.bindProb !== null ? (
                <span className="shrink-0 text-[var(--text-secondary)]">
                  P(b) {telemetry.best.bindProb.toFixed(2)}
                </span>
              ) : telemetry.best.mrmsd !== null ? (
                <span className="shrink-0 text-[var(--text-secondary)]">
                  mRMSD {telemetry.best.mrmsd.toFixed(2)} Å
                </span>
              ) : null}
            </div>
          </div>

          {/* KPI 4: GPU & VRAM */}
          <div className="bento-card flex flex-col justify-between p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium text-[var(--text-muted)]">GPU &amp; VRAM</span>
              <Cpu className="h-3.5 w-3.5 text-[var(--accent)]" />
            </div>
            <div className="mt-1.5 truncate text-[13.5px] font-semibold text-[var(--text-primary)]" title={gpuName}>
              {gpuName}
            </div>
            <div className="mt-2 space-y-1">
              <div className="font-mono-num flex justify-between text-[11px] text-[var(--text-muted)]">
                <span>Mémoire GPU</span>
                <span>
                  {vramTotalMb > 0
                    ? `${(vramUsedMb / 1024).toFixed(1)} / ${(vramTotalMb / 1024).toFixed(0)} Go`
                    : "—"}
                </span>
              </div>
              <div className="h-[4px] w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300"
                  style={{ width: `${vramPct}%` }}
                />
              </div>
            </div>
          </div>
        </section>

        {/* Row 2: Interactive 11-Stage Stepper (Left) + Dynamic Live Results / Chart / Logs (Right) */}
        <div className="flex min-h-0 flex-1 gap-4 overflow-hidden">
          {/* Left: 11-Stage Live Visual Stepper */}
          <aside className="bento-card flex w-[290px] shrink-0 flex-col overflow-hidden xl:w-[320px]">
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--border)] px-4 py-2.5">
              <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                Étapes du pipeline
              </span>
              {pinnedStage && (
                <button
                  type="button"
                  onClick={() => setPinnedStage(null)}
                  className="cursor-pointer rounded-[6px] bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)] hover:opacity-90"
                >
                  Suivre active
                </button>
              )}
            </div>

            <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 py-1.5">
              {telemetry.stages.map((st, idx) => {
                const selected = focusedStageId === st.id;
                return (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setPinnedStage(st.id === telemetry.activeStageId ? null : st.id)}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-1.5 text-left transition-colors",
                      selected
                        ? "bg-[var(--accent-soft)]/80 text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent)]/30"
                        : "hover:bg-[var(--bg-hover)]",
                      st.state === "skipped" && "opacity-55",
                    )}
                  >
                    <StageStatusIcon state={st.state} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono-num text-[10px] text-[var(--text-muted)]">
                          {idx + 1}.
                        </span>
                        <span
                          className={cn(
                            "truncate text-[12.5px] font-medium",
                            st.state === "running"
                              ? "text-[var(--accent)] font-semibold"
                              : st.state === "done" || selected
                                ? "text-[var(--text-primary)]"
                                : "text-[var(--text-secondary)]",
                          )}
                        >
                          {st.shortLabel}
                        </span>
                      </div>
                      <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                        {st.state === "running"
                          ? "En cours d’exécution…"
                          : st.state === "skipped"
                            ? "Désactivée"
                            : st.moduleTag}
                      </div>
                    </div>
                    {st.badgeText && (
                      <span
                        className={cn(
                          "font-mono-num shrink-0 rounded-[6px] px-1.5 py-0.5 text-[10px] font-semibold",
                          st.state === "running"
                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]",
                        )}
                      >
                        {st.badgeText}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right: Dynamic Live Results, Chart & Logs */}
          <section className="bento-card flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {/* Crisp Underline Section Tabs */}
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border)] px-4 pt-2">
              <div className="flex items-center gap-1 -mb-px">
                {(
                  [
                    { id: "results" as RightTab, label: "Résultats en direct", icon: Sparkles, count: telemetry.candidates.length },
                    { id: "chart" as RightTab, label: "Nuage 3D en direct", icon: BarChart3, count: null },
                    { id: "logs" as RightTab, label: "Console logs", icon: Terminal, count: liveJobStatus?.logs?.length ?? 0 },
                  ]
                ).map((t) => {
                  const Icon = t.icon;
                  const active = rightTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setRightTab(t.id)}
                      className={cn(
                        "relative inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap px-3 pt-1.5 pb-2.5 text-[12.5px] font-medium transition-colors",
                        active
                          ? "text-[var(--text-primary)]"
                          : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]",
                      )}
                    >
                      <Icon className={cn("h-3.5 w-3.5", active ? "text-[var(--accent)]" : "text-[var(--text-muted)]")} />
                      <span>{t.label}</span>
                      {t.count !== null && t.count > 0 && (
                        <span className="font-mono-num rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.2 text-[10px] text-[var(--text-muted)]">
                          {t.count}
                        </span>
                      )}
                      {active && (
                        <motion.span
                          layoutId="live-run-tab-underline"
                          transition={{ type: "spring", stiffness: 460, damping: 36 }}
                          className="absolute right-2 bottom-0 left-2 h-[2px] rounded-full bg-[var(--accent)]"
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              <span className="hidden shrink-0 whitespace-nowrap rounded-full bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)] xl:inline-flex">
                {focusedStage.moduleTag}
              </span>
            </div>

            {/* Tab 1: Dynamic Live Stage Focus + Live Candidate Leaderboard */}
            {rightTab === "results" && (
              <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-4">
                {/* Active / Selected Stage Focus Strip */}
                <div className="shrink-0 rounded-[12px] bg-[var(--bg-subtle)]/55 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <StageStatusIcon state={focusedStage.state} />
                      <div>
                        <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                          {focusedStage.label}
                        </div>
                        <p className="text-[11.5px] text-[var(--text-muted)]">
                          {focusedStage.description}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {focusedStage.warnCount > 0 && (
                        <span className="font-mono-num rounded-full bg-[var(--status-warn-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-warn)]">
                          {focusedStage.warnCount} avert.
                        </span>
                      )}
                      {focusedStage.errorCount > 0 && (
                        <span className="font-mono-num rounded-full bg-[var(--status-fail-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-fail)]">
                          {focusedStage.errorCount} erreur(s)
                        </span>
                      )}
                    </div>
                  </div>
                  {focusedStage.highlights.length > 0 && (
                    <div className="mt-2.5 space-y-1 border-t border-[var(--border)]/60 pt-2">
                      {focusedStage.highlights.map((h, i) => (
                        <div key={i} className="font-mono-num text-[11.5px] text-[var(--text-secondary)]">
                          {h}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Live Candidate Feed Table */}
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[12px] border border-[var(--border)]/70 bg-[var(--bg-surface)]">
                  <div className="flex shrink-0 items-center justify-between border-b border-[var(--border)]/70 bg-[var(--bg-subtle)]/40 px-3.5 py-2">
                    <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                      Candidats évalués en direct ({telemetry.candidates.length})
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      Mise à jour automatique dès chaque retour GPU
                    </span>
                  </div>

                  {telemetry.candidates.length === 0 ? (
                    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
                      <Loader2 className={cn("h-5 w-5 text-[var(--accent)]", isRunning ? "animate-spin" : "hidden")} />
                      <div className="text-[13px] font-medium text-[var(--text-primary)]">
                        {isRunning
                          ? `Étape ${focusedStage.shortLabel} en cours…`
                          : "Aucun candidat validé 3D reçu pour l’instant."}
                      </div>
                      <p className="max-w-md text-[12px] text-[var(--text-muted)]">
                        Les designs apparaîtront automatiquement dans ce tableau au fil de la validation Chai-1, de l’allostérie ON/OFF, de Boltz-2 et de la dynamique MD.
                      </p>
                    </div>
                  ) : (
                    <div className="min-h-0 flex-1 overflow-auto">
                      <table className="w-full border-collapse text-left text-[12px]">
                        <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg-subtle)] text-[10.5px] font-semibold tracking-[0.02em] text-[var(--text-muted)] uppercase">
                          <tr>
                            <th className="px-3.5 py-2">Candidat</th>
                            <th className="px-2.5 py-2">pLDDT</th>
                            <th className="px-2.5 py-2">mRMSD</th>
                            <th className="px-2.5 py-2">Photo</th>
                            <th className="px-2.5 py-2">Switch</th>
                            <th className="px-2.5 py-2">Boltz-2</th>
                            <th className="px-2.5 py-2">MD Lig</th>
                            <th className="px-3 py-2 text-right">Statut</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border)]/50">
                          {telemetry.candidates.map((cand) => (
                            <motion.tr
                              key={cand.variantName}
                              initial={{ opacity: 0, y: 3 }}
                              animate={{ opacity: 1, y: 0 }}
                              transition={{ duration: 0.16 }}
                              className="hover:bg-[var(--bg-hover)]/60"
                            >
                              <td className="px-3.5 py-2">
                                <div className="font-mono-num font-medium text-[var(--text-primary)]">
                                  {cand.variantName}
                                </div>
                                {cand.failReason && (
                                  <div className="truncate text-[10.5px] text-[var(--status-fail)]">
                                    {cand.failReason}
                                  </div>
                                )}
                              </td>
                              <td className="font-mono-num px-2.5 py-2">
                                {cand.plddt !== null ? (
                                  <span className="inline-flex items-center gap-1.5 text-[var(--text-primary)]">
                                    <span
                                      className="h-1.5 w-1.5 rounded-full"
                                      style={{ backgroundColor: plddtColor(cand.plddt) }}
                                    />
                                    {cand.plddt.toFixed(1)}
                                  </span>
                                ) : (
                                  <span className="text-[var(--text-muted)]">—</span>
                                )}
                              </td>
                              <td className="font-mono-num px-2.5 py-2 text-[var(--text-primary)]">
                                {cand.mrmsd !== null ? `${cand.mrmsd.toFixed(2)} Å` : "—"}
                              </td>
                              <td className="font-mono-num px-2.5 py-2 text-[var(--text-secondary)]">
                                {cand.photo !== null ? cand.photo.toFixed(1) : "—"}
                              </td>
                              <td className="font-mono-num px-2.5 py-2 text-[var(--text-primary)]">
                                {cand.switchScore !== null ? cand.switchScore.toFixed(1) : "—"}
                              </td>
                              <td className="font-mono-num px-2.5 py-2 text-[var(--text-primary)]">
                                {cand.bindProb !== null ? (
                                  <span>
                                    {cand.bindProb.toFixed(2)}
                                    {cand.kdUm !== null && (
                                      <span className="ml-1 text-[10.5px] text-[var(--text-muted)]">
                                        ({cand.kdUm.toFixed(2)} µM)
                                      </span>
                                    )}
                                  </span>
                                ) : (
                                  <span className="text-[var(--text-muted)]">—</span>
                                )}
                              </td>
                              <td className="font-mono-num px-2.5 py-2 text-[var(--text-primary)]">
                                {cand.mdHoloLig !== null ? `${cand.mdHoloLig.toFixed(2)} Å` : "—"}
                              </td>
                              <td className="px-3 py-2 text-right">
                                <span
                                  className={cn(
                                    "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold",
                                    cand.status === "PASS"
                                      ? "bg-[var(--status-pass-soft)] text-[var(--status-pass)]"
                                      : cand.status === "FAIL"
                                        ? "bg-[var(--status-fail-soft)] text-[var(--status-fail)]"
                                        : "bg-[var(--accent-soft)] text-[var(--accent)]",
                                  )}
                                >
                                  {cand.status === "PASS" ? "PASS" : cand.status === "FAIL" ? "FAIL" : "En cours"}
                                </span>
                              </td>
                            </motion.tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Tab 2: Real-Time Scatter Chart */}
            {rightTab === "chart" && (
              <div className="flex min-h-0 flex-1 flex-col p-4">
                <LiveRunProgressChart candidates={telemetry.candidates} />
              </div>
            )}

            {/* Tab 3: Full Filterable Console Logs */}
            {rightTab === "logs" && (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {LEVEL_FILTERS.map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() => setLevelFilter(lvl)}
                        className={cn(
                          "cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                          levelFilter === lvl
                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text-secondary)]",
                        )}
                      >
                        {lvl}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setFilterByStage((v) => !v)}
                      className={cn(
                        "cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                        filterByStage
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                          : "border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text-secondary)]",
                      )}
                    >
                      Étape : {focusedStage.shortLabel}
                    </button>
                    <div className="relative">
                      <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
                      <input
                        type="text"
                        value={logSearch}
                        onChange={(e) => setLogSearch(e.target.value)}
                        placeholder="Filtrer les logs…"
                        className="h-7 w-48 rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)] pr-2.5 pl-7 text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Button
                      variant={autoScroll ? "secondary" : "ghost"}
                      size="sm"
                      className="h-7 px-2 text-[11px]"
                      onClick={() => setAutoScroll((v) => !v)}
                    >
                      <ArrowDownToLine className="h-3 w-3" />
                      Auto-scroll
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-[11px]"
                      onClick={handleCopyLogs}
                      disabled={parsedLogs.length === 0}
                    >
                      <Copy className="h-3 w-3" />
                      {copied ? "Copié" : "Copier"}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-[11px]"
                      onClick={handleDownloadLogs}
                      disabled={!liveJobStatus?.logs?.length}
                    >
                      <Download className="h-3 w-3" />
                      .log
                    </Button>
                  </div>
                </div>

                <div
                  ref={logScrollRef}
                  className="font-mono-num min-h-0 flex-1 overflow-y-auto bg-[var(--bg-canvas)] px-4 py-3 text-[11.5px] leading-relaxed"
                >
                  {parsedLogs.length === 0 ? (
                    <div className="flex h-full items-center justify-center text-[12px] text-[var(--text-muted)]">
                      Aucune ligne de log pour ce filtre.
                    </div>
                  ) : (
                    parsedLogs.map((entry) => (
                      <div
                        key={entry.index}
                        className={cn(
                          "whitespace-pre-wrap break-words",
                          entry.level === "ERROR"
                            ? "text-[var(--status-fail)]"
                            : entry.level === "WARN"
                              ? "text-[var(--status-warn)]"
                              : entry.isPass
                                ? "font-medium text-[var(--status-pass)]"
                                : entry.isModule
                                  ? "mt-1.5 font-semibold text-[var(--accent)]"
                                  : "text-[var(--text-secondary)]",
                        )}
                      >
                        {entry.text}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
