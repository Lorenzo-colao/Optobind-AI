import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowDownToLine,
  ArrowRight,
  BarChart3,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Cpu,
  Download,
  FlaskConical,
  Layers,
  Radio,
  RotateCw,
  Search,
  Square,
  Target,
  Terminal,
  X,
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

const LEVEL_FILTERS: Array<{ id: LogLevel | "ALL"; label: string }> = [
  { id: "ALL", label: "Tout" },
  { id: "INFO", label: "Info" },
  { id: "WARN", label: "Avert." },
  { id: "ERROR", label: "Erreurs" },
];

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

function cleanLogDisplay(line: string): string {
  return line.replace(/^\[(INFO|WARN|WARNING|ERROR|DEBUG)\]\s*/i, "").trim();
}

function TimelineNode({ state }: { state: LiveStageState }) {
  if (state === "done") {
    return (
      <span className="relative z-10 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--status-pass)] text-[#071412] shadow-[0_0_0_3px_var(--bg-surface)]">
        <Check className="h-3 w-3 stroke-[2.8]" />
      </span>
    );
  }
  if (state === "running") {
    return (
      <span className="relative z-10 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] shadow-[0_0_0_3px_var(--bg-surface)]">
        <span className="absolute inset-0 animate-ping rounded-full bg-[var(--accent)]/35 [animation-duration:2s]" />
        <span className="relative h-2.5 w-2.5 rounded-full bg-[var(--accent)]" />
      </span>
    );
  }
  if (state === "failed") {
    return (
      <span className="relative z-10 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--status-fail)] text-white shadow-[0_0_0_3px_var(--bg-surface)]">
        <X className="h-3 w-3 stroke-[2.8]" />
      </span>
    );
  }
  if (state === "skipped") {
    return (
      <span className="relative z-10 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)]">
        <span className="h-1 w-1 rounded-full bg-[var(--text-muted)]/40" />
      </span>
    );
  }
  return (
    <span className="relative z-10 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)]">
      <span className="h-1.5 w-1.5 rounded-full bg-[var(--border-strong)]" />
    </span>
  );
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
  const [showDisabledStages, setShowDisabledStages] = useState(false);
  const [levelFilter, setLevelFilter] = useState<LogLevel | "ALL">("ALL");
  const [filterByStage, setFilterByStage] = useState(false);
  const [logSearch, setLogSearch] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);
  const [busyAction, setBusyAction] = useState(false);

  const logScrollRef = useRef<HTMLDivElement | null>(null);
  const feedScrollRef = useRef<HTMLDivElement | null>(null);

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

  const activeStages = useMemo(
    () => telemetry.stages.filter((s) => s.state !== "skipped"),
    [telemetry.stages],
  );
  const skippedStages = useMemo(
    () => telemetry.stages.filter((s) => s.state === "skipped"),
    [telemetry.stages],
  );
  const visibleStages = showDisabledStages ? telemetry.stages : activeStages;

  // Follow active stage automatically unless user manually pinned a stage
  const focusedStageId: StageId =
    pinnedStage ?? telemetry.activeStageId ?? (isCompleted ? "md_reporting" : "boltzgen");

  const focusedStage: LiveStageSummary =
    telemetry.stages.find((s) => s.id === focusedStageId) ?? telemetry.stages[0];

  const activeStageIndex = Math.max(
    1,
    activeStages.findIndex((s) => s.id === (telemetry.activeStageId ?? focusedStageId)) + 1,
  );
  const completedStagesCount = activeStages.filter((s) => s.state === "done").length;

  // Auto-scroll console & live stage feed
  useEffect(() => {
    if (rightTab === "logs" && autoScroll && logScrollRef.current) {
      logScrollRef.current.scrollTop = logScrollRef.current.scrollHeight;
    }
    if (rightTab === "results" && feedScrollRef.current) {
      feedScrollRef.current.scrollTop = feedScrollRef.current.scrollHeight;
    }
  }, [liveJobStatus?.logs, rightTab, autoScroll]);

  // Refresh run list when a job completes so Explorateur sees it immediately
  useEffect(() => {
    if (isCompleted) {
      queryClient.invalidateQueries({ queryKey: ["runs"] });
    }
  }, [isCompleted, queryClient]);

  const rawLogs = liveJobStatus?.logs ?? [];

  const parsedLogs = useMemo(() => {
    const stageSet = filterByStage ? new Set(focusedStage.logIndices) : null;
    const needle = logSearch.trim().toLowerCase();
    return rawLogs
      .map((text, index) => ({
        index,
        text,
        clean: cleanLogDisplay(text),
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
  }, [rawLogs, filterByStage, focusedStage.logIndices, levelFilter, logSearch]);

  // Focused stage live log lines (for early-stage live feed when candidates haven't arrived yet)
  const focusedStageFeed = useMemo(() => {
    const indices = focusedStage.logIndices;
    const source = indices.length > 0 ? indices.map((i) => ({ index: i, text: rawLogs[i] ?? "" })) : rawLogs.slice(-14).map((text, idx) => ({ index: Math.max(0, rawLogs.length - 14) + idx, text }));
    return source
      .filter((item) => item.text.trim().length > 0)
      .slice(-24)
      .map((item) => ({
        index: item.index,
        text: item.text,
        clean: cleanLogDisplay(item.text),
        level: classifyLogLevel(item.text),
        isModule: /MODULE\s+\d|═══|───/i.test(item.text),
        isPass: /\bPASS\b/.test(item.text) && !/\bFAIL\b/.test(item.text),
      }));
  }, [focusedStage.logIndices, rawLogs]);

  const latestLogLine = rawLogs.length > 0 ? cleanLogDisplay(rawLogs[rawLogs.length - 1]) : null;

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

  const handleJumpToWarnings = () => {
    setLevelFilter("WARN");
    setFilterByStage(false);
    setRightTab("logs");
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
    const text = rawLogs.join("\n");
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
      <div className="flex h-full flex-col items-center justify-center gap-4 bg-[var(--bg-canvas)] p-8 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-[14px] bg-[var(--accent-soft)] text-[var(--accent)]">
          <Activity className="h-5 w-5" />
        </div>
        <div className="space-y-1.5">
          <h2 className="font-[var(--font-display)] text-[18px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            Aucun run en cours
          </h2>
          <p className="max-w-sm text-[13px] leading-relaxed text-[var(--text-muted)]">
            Lancez une campagne depuis Pipeline Studio pour suivre l’avancement, les métriques et chaque candidat en temps réel.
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
  const rawGpuName =
    liveJobStatus?.gpu_name ||
    (colab?.connected ? colab.gpu_name : null) ||
    (activeJobMeta?.execMode === "local_wsl"
      ? "Local WSL2"
      : activeJobMeta?.execMode === "dry_run"
        ? "Simulation CPU"
        : "En attente GPU");
  const gpuShortName = rawGpuName.replace(/^NVIDIA\s+/i, "").replace(/-SXM4-/i, " ");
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
  const runtimeLabel =
    activeJobMeta?.execMode === "colab"
      ? "Colab GPU"
      : activeJobMeta?.execMode === "local_wsl"
        ? "Local WSL2"
        : "Simulation";

  const statusMeta = isCompleted
    ? { label: "Terminé", pillCls: "bg-[var(--status-pass-soft)] text-[var(--status-pass)]", dotCls: "bg-[var(--status-pass)]" }
    : isFailed
      ? { label: "Erreur", pillCls: "bg-[var(--status-fail-soft)] text-[var(--status-fail)]", dotCls: "bg-[var(--status-fail)]" }
      : isCancelled
        ? { label: "Annulé", pillCls: "bg-[var(--status-warn-soft)] text-[var(--status-warn)]", dotCls: "bg-[var(--status-warn)]" }
        : { label: "En cours", pillCls: "bg-[var(--accent-soft)] text-[var(--accent)]", dotCls: "bg-[var(--accent)] animate-pulse" };

  const funnelSteps = [
    { label: "Squelettes", value: telemetry.funnel.scaffoldsKept ?? telemetry.funnel.scaffoldsGenerated, active: focusedStageId === "boltzgen" },
    { label: "Séquences", value: telemetry.funnel.sequencesKept ?? telemetry.funnel.sequencesGenerated, active: focusedStageId === "ligandmpnn" || focusedStageId === "prefilter" },
    { label: "Validés 3D", value: telemetry.funnel.validated3D > 0 ? telemetry.funnel.validated3D : null, active: focusedStageId === "chai_express" || focusedStageId === "chai_hq" },
    { label: "PASS", value: telemetry.funnel.passCount > 0 ? telemetry.funnel.passCount : (telemetry.funnel.validated3D > 0 ? 0 : null), highlight: true, active: false },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Top Editorial Command Header */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-4 border-b border-[var(--border)] bg-[var(--bg-surface)] px-6 py-3.5">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-[var(--font-display)] truncate text-[20px] font-bold leading-none tracking-[-0.025em] text-[var(--text-primary)]">
              {activeJobId}
            </h1>
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
                statusMeta.pillCls,
              )}
            >
              <span className={cn("h-1.5 w-1.5 rounded-full", statusMeta.dotCls)} />
              {statusMeta.label}
            </span>
            {mockMode && (
              <span className="rounded-full bg-[var(--status-warn-soft)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--status-warn)]">
                Mode Démo
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5 rounded-[7px] bg-[var(--bg-track)] px-2 py-0.5 border border-[var(--border)]/70">
              <Target className="h-3 w-3 text-[var(--accent)]" />
              <span className="font-mono-num max-w-[200px] truncate">{targetName}</span>
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-[7px] bg-[var(--bg-track)] px-2 py-0.5 border border-[var(--border)]/70">
              <FlaskConical className="h-3 w-3 text-[var(--status-pass)]" />
              <span className="font-mono-num max-w-[160px] truncate">{ligandName}</span>
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-[7px] bg-[var(--bg-track)] px-2 py-0.5 border border-[var(--border)]/70 text-[var(--text-muted)]">
              <Cpu className="h-3 w-3" />
              <span>{runtimeLabel}</span>
            </span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div className="font-mono-num hidden items-center gap-1.5 rounded-[9px] border border-[var(--border)] bg-[var(--bg-track)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] md:inline-flex">
            <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span className="font-semibold text-[var(--text-primary)]">
              {formatDuration(liveJobStatus?.elapsed_sec)}
            </span>
            {isRunning && liveJobStatus?.eta_sec ? (
              <span className="text-[11px] text-[var(--text-muted)]">
                · ETA ~{formatDuration(liveJobStatus.eta_sec)}
              </span>
            ) : null}
          </div>

          {isRunning ? (
            <button
              type="button"
              onClick={handleCancel}
              disabled={busyAction}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[9px] border border-[var(--border)] bg-[var(--bg-control)] px-3 text-[12px] font-medium text-[var(--text-secondary)] shadow-[var(--shadow-btn-secondary)] transition-all hover:border-[var(--status-fail)]/40 hover:bg-[var(--status-fail-soft)] hover:text-[var(--status-fail)] active:scale-[0.98] disabled:opacity-45"
            >
              <Square className="h-3 w-3 fill-current text-[var(--status-fail)]" />
              <span>Arrêter</span>
            </button>
          ) : (
            <>
              <Button variant="secondary" size="sm" className="h-8 px-3 text-[12px]" onClick={handleRerun} disabled={busyAction}>
                <RotateCw className="h-3.5 w-3.5" />
                Relancer
              </Button>
              {isCompleted && (
                <Button variant="primary" size="sm" className="h-8 px-3.5 text-[12px]" onClick={handleOpenInExplorer}>
                  <span>Ouvrir dans l’Explorateur</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              )}
              <button
                type="button"
                onClick={dismissActiveJob}
                title="Fermer l’onglet Run en direct"
                aria-label="Fermer l’onglet Run en direct"
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-[9px] border border-[var(--border)] bg-[var(--bg-control)] text-[var(--text-muted)] shadow-[var(--shadow-btn-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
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

        {/* Unified Live Telemetry Ribbon (single sleek surface, zero generic card walls) */}
        <section className="bento-card relative shrink-0 overflow-hidden">
          <div className="grid grid-cols-1 divide-y divide-[var(--border)]/70 lg:grid-cols-12 lg:divide-x lg:divide-y-0">
            {/* Segment 1: Progress & Active Stage */}
            <div className="flex flex-col justify-between px-5 py-3.5 lg:col-span-3">
              <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                <span>Avancement</span>
                <span className="font-mono-num">
                  {isCompleted
                    ? `${activeStages.length}/${activeStages.length} étapes`
                    : `Étape ${activeStageIndex}/${activeStages.length}`}
                </span>
              </div>
              <div className="mt-1.5 flex items-baseline gap-2.5">
                <span className="font-display-num text-[26px] font-bold leading-none tracking-[-0.03em] text-[var(--text-primary)]">
                  {progressPct}%
                </span>
                <span
                  className={cn(
                    "truncate text-[12px] font-medium",
                    isCompleted ? "text-[var(--status-pass)]" : "text-[var(--accent)]",
                  )}
                >
                  {isCompleted ? "Terminé" : focusedStage.shortLabel}
                </span>
              </div>
              {/* Micro segmented progress indicator */}
              <div className="mt-2.5 flex items-center gap-1">
                {activeStages.map((st) => (
                  <span
                    key={st.id}
                    title={st.label}
                    className={cn(
                      "h-1 flex-1 rounded-full transition-colors duration-300",
                      st.state === "done"
                        ? "bg-[var(--status-pass)]"
                        : st.state === "running"
                          ? "bg-[var(--accent)] animate-pulse"
                          : st.state === "failed"
                            ? "bg-[var(--status-fail)]"
                            : "bg-[var(--bg-hover)]",
                    )}
                  />
                ))}
              </div>
            </div>

            {/* Segment 2: Live Visual Funnel */}
            <div className="flex flex-col justify-between px-5 py-3.5 lg:col-span-4">
              <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                <span>Entonnoir de sélection</span>
                {telemetry.funnel.mdCount > 0 && (
                  <span className="font-mono-num text-[var(--status-pass)]">
                    {telemetry.funnel.mdCount} MD 310 K
                  </span>
                )}
              </div>
              <div className="mt-1.5 grid grid-cols-4 gap-2">
                {funnelSteps.map((fs) => (
                  <div key={fs.label} className="min-w-0">
                    <div
                      className={cn(
                        "font-display-num text-[20px] font-bold leading-none tracking-[-0.025em]",
                        fs.value === null
                          ? "text-[var(--text-muted)]/45"
                          : fs.highlight && fs.value > 0
                            ? "text-[var(--status-pass)]"
                            : "text-[var(--text-primary)]",
                      )}
                    >
                      {fs.value !== null ? fs.value : "—"}
                    </div>
                    <div
                      className={cn(
                        "mt-1 truncate text-[10.5px]",
                        fs.active ? "font-medium text-[var(--accent)]" : "text-[var(--text-muted)]",
                      )}
                    >
                      {fs.label}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Segment 3: Live Champion (contextual before Chai-1) */}
            <div className="flex flex-col justify-between px-5 py-3.5 lg:col-span-3">
              <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                <span>{telemetry.best.plddt !== null ? "Meilleur candidat" : "État actuel"}</span>
                {telemetry.best.switchScore !== null && (
                  <span className="font-mono-num text-[var(--text-secondary)]">
                    Sw <strong className="text-[var(--text-primary)]">{telemetry.best.switchScore.toFixed(1)}</strong>
                  </span>
                )}
              </div>

              {telemetry.best.plddt !== null ? (
                <>
                  <div className="mt-1.5 flex items-baseline gap-2">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full self-center"
                      style={{ backgroundColor: plddtColor(telemetry.best.plddt) }}
                    />
                    <span className="font-display-num text-[24px] font-bold leading-none tracking-[-0.025em] text-[var(--text-primary)]">
                      {telemetry.best.plddt.toFixed(1)}
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">pLDDT</span>
                    {telemetry.best.bindProb !== null ? (
                      <span className="font-mono-num ml-auto text-[11.5px] font-medium text-[var(--status-pass)]">
                        P(b) {telemetry.best.bindProb.toFixed(2)}
                      </span>
                    ) : telemetry.best.mrmsd !== null ? (
                      <span className="font-mono-num ml-auto text-[11.5px] text-[var(--text-secondary)]">
                        {telemetry.best.mrmsd.toFixed(2)} Å
                      </span>
                    ) : null}
                  </div>
                  <div className="font-mono-num mt-1 truncate text-[11px] text-[var(--text-muted)]" title={telemetry.best.championName ?? undefined}>
                    {telemetry.best.championName}
                  </div>
                </>
              ) : (
                <>
                  <div className="mt-1.5 truncate text-[14px] font-semibold text-[var(--text-primary)]">
                    {isRunning ? `${focusedStage.shortLabel} en cours` : isCompleted ? "Aucun candidat 3D" : statusMeta.label}
                  </div>
                  <div className="font-mono-num mt-1 truncate text-[11px] text-[var(--text-muted)]">
                    {rawLogs.length} événements reçus · {completedStagesCount}/{activeStages.length} terminées
                  </div>
                </>
              )}
            </div>

            {/* Segment 4: Hardware & VRAM */}
            <div className="flex flex-col justify-between px-5 py-3.5 lg:col-span-2">
              <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                <span>Calcul</span>
                {vramTotalMb > 0 && (
                  <span className="font-mono-num text-[var(--text-secondary)]">
                    {(vramUsedMb / 1024).toFixed(1)}/{(vramTotalMb / 1024).toFixed(0)} Go
                  </span>
                )}
              </div>
              <div className="mt-1.5 truncate text-[13.5px] font-semibold text-[var(--text-primary)]" title={rawGpuName}>
                {gpuShortName}
              </div>
              <div className="mt-2">
                {vramTotalMb > 0 ? (
                  <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
                    <div
                      className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300"
                      style={{ width: `${vramPct}%` }}
                    />
                  </div>
                ) : (
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {isRunning ? "Exécution active" : "En veille"}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Continuous razor-thin progress line along the bottom edge */}
          <div className="h-[2.5px] w-full bg-[var(--bg-track)]">
            <motion.div
              initial={{ scaleX: 0 }}
              animate={{ scaleX: progressPct / 100 }}
              transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
              style={{ transformOrigin: "left" }}
              className={cn(
                "h-full w-full",
                isFailed
                  ? "bg-[var(--status-fail)]"
                  : isCompleted
                    ? "bg-[var(--status-pass)]"
                    : "bg-[var(--accent-solid)]",
              )}
            />
          </div>
        </section>

        {/* Main Split: Connected Vertical Pipeline Timeline (Left) + Adaptive Live Workspace (Right) */}
        <div className="flex min-h-0 flex-1 gap-4 overflow-hidden">
          {/* Left: Clean Connected Timeline */}
          <aside className="bento-card flex w-[272px] shrink-0 flex-col overflow-hidden xl:w-[296px]">
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--border)] px-4 py-3">
              <div className="flex items-center gap-2">
                <Layers className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span className="text-[12.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                  Pipeline
                </span>
                <span className="font-mono-num rounded-full bg-[var(--bg-track)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)]">
                  {activeStages.length}
                </span>
              </div>
              {pinnedStage && (
                <button
                  type="button"
                  onClick={() => setPinnedStage(null)}
                  className="cursor-pointer rounded-[6px] bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)] transition-opacity hover:opacity-90"
                >
                  Suivre
                </button>
              )}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
              <div className="relative space-y-1">
                {visibleStages.map((st, idx) => {
                  const selected = focusedStageId === st.id;
                  const isLast = idx === visibleStages.length - 1;
                  const nextState = !isLast ? visibleStages[idx + 1]?.state : null;
                  const connectorFilled = st.state === "done" && (nextState === "done" || nextState === "running");

                  return (
                    <div key={st.id} className="relative">
                      {/* Vertical timeline rail connecting nodes */}
                      {!isLast && (
                        <span
                          aria-hidden="true"
                          className={cn(
                            "pointer-events-none absolute top-6 bottom-[-10px] left-[19px] w-[1.5px] transition-colors duration-300",
                            connectorFilled
                              ? "bg-[var(--status-pass)]/60"
                              : st.state === "running"
                                ? "bg-[var(--accent)]/35"
                                : "bg-[var(--border)]",
                          )}
                        />
                      )}

                      <button
                        type="button"
                        onClick={() => setPinnedStage(st.id === telemetry.activeStageId ? null : st.id)}
                        className={cn(
                          "group relative flex w-full cursor-pointer items-center gap-3 rounded-[10px] px-2.5 py-2 text-left transition-all",
                          selected
                            ? "bg-[var(--bg-pill-active)] shadow-[var(--shadow-pill-active)]"
                            : "hover:bg-[var(--bg-hover)]/70",
                          st.state === "skipped" && "opacity-45",
                        )}
                      >
                        <TimelineNode state={st.state} />

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={cn(
                                "truncate text-[13px] tracking-[-0.01em]",
                                st.state === "running"
                                  ? "font-semibold text-[var(--text-primary)]"
                                  : st.state === "done" || selected
                                    ? "font-medium text-[var(--text-primary)]"
                                    : "font-medium text-[var(--text-secondary)]",
                              )}
                            >
                              {st.shortLabel}
                            </span>

                            {st.badgeText && (
                              <span
                                className={cn(
                                  "font-mono-num shrink-0 rounded-[6px] px-1.5 py-0.5 text-[10.5px] font-medium",
                                  st.state === "running"
                                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "bg-[var(--bg-track)] text-[var(--text-secondary)]",
                                )}
                              >
                                {st.badgeText}
                              </span>
                            )}
                          </div>

                          {(st.state === "running" || st.state === "skipped" || st.warnCount > 0 || st.errorCount > 0) && (
                            <div className="mt-0.5 flex items-center gap-2 text-[11px]">
                              {st.state === "running" && (
                                <span className="font-medium text-[var(--accent)]">En cours…</span>
                              )}
                              {st.state === "skipped" && (
                                <span className="text-[var(--text-muted)]">Désactivée</span>
                              )}
                              {st.errorCount > 0 && (
                                <span className="text-[var(--status-fail)]">{st.errorCount} err.</span>
                              )}
                              {st.warnCount > 0 && (
                                <span className="text-[var(--status-warn)]">{st.warnCount} avert.</span>
                              )}
                            </div>
                          )}
                        </div>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {skippedStages.length > 0 && (
              <div className="shrink-0 border-t border-[var(--border)] px-3 py-2">
                <button
                  type="button"
                  onClick={() => setShowDisabledStages((v) => !v)}
                  className="flex w-full cursor-pointer items-center justify-between rounded-[8px] px-2 py-1 text-[11.5px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
                >
                  <span>
                    {showDisabledStages
                      ? "Masquer les étapes désactivées"
                      : `+ ${skippedStages.length} étapes désactivées`}
                  </span>
                  {showDisabledStages ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            )}
          </aside>

          {/* Right: Unified Adaptive Live Workspace (Zero nested card walls) */}
          <section className="bento-card flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {/* Tactile Segmented Header */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-2.5">
              <div className="seg-track" role="tablist" aria-label="Vue du run en direct">
                {(
                  [
                    { id: "results" as RightTab, label: "Direct", icon: Radio, count: telemetry.candidates.length },
                    { id: "chart" as RightTab, label: "Nuage 3D", icon: BarChart3, count: null },
                    { id: "logs" as RightTab, label: "Console", icon: Terminal, count: rawLogs.length },
                  ]
                ).map((t) => {
                  const Icon = t.icon;
                  const active = rightTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-active={active}
                      onClick={() => setRightTab(t.id)}
                      className="seg-item"
                    >
                      <Icon className={cn("h-3.5 w-3.5", active ? "text-[var(--accent)]" : "opacity-75")} />
                      <span>{t.label}</span>
                      {t.count !== null && t.count > 0 && (
                        <span className="font-mono-num ml-0.5 rounded-full bg-[var(--bg-track)] px-1.5 py-0.2 text-[10px] text-[var(--text-muted)]">
                          {t.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2">
                {telemetry.totalWarnings > 0 && (
                  <button
                    type="button"
                    onClick={handleJumpToWarnings}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[var(--status-warn-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--status-warn)] transition-opacity hover:opacity-90"
                  >
                    <AlertTriangle className="h-3 w-3" />
                    <span className="font-mono-num">{telemetry.totalWarnings} avert.</span>
                  </button>
                )}
                <span className="hidden whitespace-nowrap text-[11.5px] font-medium text-[var(--text-muted)] sm:inline">
                  {focusedStage.label}
                </span>
              </div>
            </div>

            {/* Tab 1: Adaptive Direct View (Live Activity Feed early → Seamless Candidate Leaderboard once 3D starts) */}
            {rightTab === "results" && (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                {/* Flat Borderless Stage Context Strip */}
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border)]/70 bg-[var(--bg-subtle)]/35 px-5 py-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <TimelineNode state={focusedStage.state} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h2 className="truncate text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                          {focusedStage.label}
                        </h2>
                        <span className="hidden rounded-[6px] bg-[var(--bg-track)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)] md:inline">
                          {focusedStage.moduleTag}
                        </span>
                      </div>
                      <p className="truncate text-[12px] text-[var(--text-muted)]">
                        {focusedStage.description}
                      </p>
                    </div>
                  </div>

                  {focusedStage.highlights.length > 0 && (
                    <div className="font-mono-num max-w-md truncate rounded-[8px] border border-[var(--border)]/60 bg-[var(--bg-track)] px-3 py-1.5 text-[11.5px] text-[var(--text-secondary)]">
                      {focusedStage.highlights[focusedStage.highlights.length - 1]}
                    </div>
                  )}
                </div>

                {/* Body: Live Stage Activity Stream (before Chai-1) OR Live Candidate Leaderboard */}
                {telemetry.candidates.length === 0 ? (
                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    <div className="flex shrink-0 items-center justify-between border-b border-[var(--border)]/60 px-5 py-2.5">
                      <div className="flex items-center gap-2">
                        <span
                          className={cn(
                            "h-2 w-2 rounded-full",
                            isRunning ? "bg-[var(--accent)] animate-pulse" : "bg-[var(--text-muted)]/50",
                          )}
                        />
                        <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                          Activité en direct
                        </span>
                        <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                          ({focusedStageFeed.length} lignes)
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setRightTab("logs")}
                        className="cursor-pointer text-[11.5px] font-medium text-[var(--accent)] hover:underline"
                      >
                        Console complète →
                      </button>
                    </div>

                    <div
                      ref={feedScrollRef}
                      className="min-h-0 flex-1 overflow-y-auto px-5 py-3"
                    >
                      {focusedStageFeed.length === 0 ? (
                        <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                          <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                            Initialisation de l’étape {focusedStage.shortLabel}…
                          </span>
                          <span className="text-[12px] text-[var(--text-muted)]">
                            En attente des premiers événements du runner.
                          </span>
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          {focusedStageFeed.map((entry) => (
                            <div
                              key={entry.index}
                              className={cn(
                                "flex items-start gap-3 rounded-[8px] px-2.5 py-1.5 text-[12px] leading-relaxed",
                                entry.level === "ERROR"
                                  ? "bg-[var(--status-fail-soft)]/60 text-[var(--status-fail)]"
                                  : entry.level === "WARN"
                                    ? "bg-[var(--status-warn-soft)]/50 text-[var(--status-warn)]"
                                    : entry.isModule
                                      ? "bg-[var(--accent-soft)]/45 font-semibold text-[var(--accent)]"
                                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/45",
                              )}
                            >
                              <span className="font-mono-num w-6 shrink-0 pt-0.5 text-right text-[10.5px] text-[var(--text-muted)]/65">
                                {entry.index + 1}
                              </span>
                              <span className="font-mono-num min-w-0 flex-1 break-words">
                                {entry.clean}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Subtle Footer explaining next visual transition */}
                    <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--border)]/70 bg-[var(--bg-track)]/70 px-5 py-2.5 text-[11.5px] text-[var(--text-muted)]">
                      <span>
                        Le classement des candidats 3D (pLDDT, mRMSD, Switch, Boltz-2, MD) remplacera automatiquement ce flux dès l’étape Chai-1.
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    <div className="min-h-0 flex-1 overflow-auto">
                      <table className="w-full border-collapse text-left text-[12.5px]">
                        <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg-surface)] text-[10.5px] font-semibold tracking-[0.03em] text-[var(--text-muted)] uppercase">
                          <tr>
                            <th className="py-2.5 pr-3 pl-5">Candidat ({telemetry.candidates.length})</th>
                            <th className="px-3 py-2.5">pLDDT</th>
                            <th className="px-3 py-2.5">mRMSD</th>
                            <th className="px-3 py-2.5">Photo</th>
                            <th className="px-3 py-2.5">Switch</th>
                            <th className="px-3 py-2.5">Boltz-2</th>
                            <th className="px-3 py-2.5">MD Lig</th>
                            <th className="py-2.5 pr-5 pl-3 text-right">Statut</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border)]/50">
                          {telemetry.candidates.map((cand) => (
                            <motion.tr
                              key={cand.variantName}
                              initial={{ opacity: 0, y: 3 }}
                              animate={{ opacity: 1, y: 0 }}
                              transition={{ duration: 0.16 }}
                              className="transition-colors hover:bg-[var(--bg-hover)]/55"
                            >
                              <td className="py-2.5 pr-3 pl-5">
                                <div className="font-mono-num font-medium text-[var(--text-primary)]">
                                  {cand.variantName}
                                </div>
                                {cand.failReason && (
                                  <div className="mt-0.5 truncate text-[10.5px] text-[var(--status-fail)]">
                                    {cand.failReason}
                                  </div>
                                )}
                              </td>
                              <td className="font-mono-num px-3 py-2.5">
                                {cand.plddt !== null ? (
                                  <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                                    <span
                                      className="h-2 w-2 rounded-full"
                                      style={{ backgroundColor: plddtColor(cand.plddt) }}
                                    />
                                    {cand.plddt.toFixed(1)}
                                  </span>
                                ) : (
                                  <span className="text-[var(--text-muted)]">—</span>
                                )}
                              </td>
                              <td className="font-mono-num px-3 py-2.5 text-[var(--text-primary)]">
                                {cand.mrmsd !== null ? `${cand.mrmsd.toFixed(2)} Å` : "—"}
                              </td>
                              <td className="font-mono-num px-3 py-2.5 text-[var(--text-secondary)]">
                                {cand.photo !== null ? cand.photo.toFixed(1) : "—"}
                              </td>
                              <td className="font-mono-num px-3 py-2.5 text-[var(--text-primary)]">
                                {cand.switchScore !== null ? cand.switchScore.toFixed(1) : "—"}
                              </td>
                              <td className="font-mono-num px-3 py-2.5 text-[var(--text-primary)]">
                                {cand.bindProb !== null ? (
                                  <span>
                                    {cand.bindProb.toFixed(2)}
                                    {cand.kdUm !== null && (
                                      <span className="ml-1 text-[11px] text-[var(--text-muted)]">
                                        ({cand.kdUm.toFixed(2)} µM)
                                      </span>
                                    )}
                                  </span>
                                ) : (
                                  <span className="text-[var(--text-muted)]">—</span>
                                )}
                              </td>
                              <td className="font-mono-num px-3 py-2.5 text-[var(--text-primary)]">
                                {cand.mdHoloLig !== null ? `${cand.mdHoloLig.toFixed(2)} Å` : "—"}
                              </td>
                              <td className="py-2.5 pr-5 pl-3 text-right">
                                <span
                                  className={cn(
                                    "inline-flex items-center rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold",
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

                    {/* Live GPU Heartbeat Strip at bottom of leaderboard */}
                    {latestLogLine && (
                      <button
                        type="button"
                        onClick={() => setRightTab("logs")}
                        className="flex shrink-0 cursor-pointer items-center gap-2.5 border-t border-[var(--border)]/70 bg-[var(--bg-track)]/75 px-5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]/60"
                      >
                        <span
                          className={cn(
                            "h-1.5 w-1.5 shrink-0 rounded-full",
                            isRunning ? "bg-[var(--accent)] animate-pulse" : "bg-[var(--status-pass)]",
                          )}
                        />
                        <span className="font-mono-num min-w-0 flex-1 truncate text-[11.5px] text-[var(--text-muted)]">
                          {latestLogLine}
                        </span>
                        <span className="shrink-0 text-[11px] font-medium text-[var(--accent)]">
                          Logs →
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Tab 2: Real-Time Scatter Chart */}
            {rightTab === "chart" && (
              <div className="flex min-h-0 flex-1 flex-col p-5">
                <LiveRunProgressChart candidates={telemetry.candidates} />
              </div>
            )}

            {/* Tab 3: Full Filterable Console Logs */}
            {rightTab === "logs" && (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-5 py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="seg-track">
                      {LEVEL_FILTERS.map((lvl) => (
                        <button
                          key={lvl.id}
                          type="button"
                          data-active={levelFilter === lvl.id}
                          onClick={() => setLevelFilter(lvl.id)}
                          className="seg-item h-6 px-2.5 text-[11px]"
                        >
                          {lvl.label}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      data-active={filterByStage}
                      onClick={() => setFilterByStage((v) => !v)}
                      className="pill-toggle h-7 text-[11px]"
                    >
                      Étape : {focusedStage.shortLabel}
                    </button>

                    <div className="relative">
                      <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                      <input
                        type="text"
                        value={logSearch}
                        onChange={(e) => setLogSearch(e.target.value)}
                        placeholder="Rechercher dans les logs…"
                        className="h-7 w-52 rounded-[8px] border border-[var(--border)] bg-[var(--bg-track)] pr-2.5 pl-8 text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-active={autoScroll}
                      onClick={() => setAutoScroll((v) => !v)}
                      className="pill-toggle h-7 text-[11px]"
                    >
                      <ArrowDownToLine className="h-3 w-3" />
                      Auto-scroll
                    </button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2.5 text-[11px]"
                      onClick={handleCopyLogs}
                      disabled={parsedLogs.length === 0}
                    >
                      <Copy className="h-3 w-3" />
                      {copied ? "Copié" : "Copier"}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2.5 text-[11px]"
                      onClick={handleDownloadLogs}
                      disabled={rawLogs.length === 0}
                    >
                      <Download className="h-3 w-3" />
                      .log
                    </Button>
                  </div>
                </div>

                <div
                  ref={logScrollRef}
                  className="font-code min-h-0 flex-1 overflow-y-auto bg-[var(--bg-canvas)] px-5 py-3 text-[11.5px] leading-relaxed"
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
                          "whitespace-pre-wrap break-words py-0.5",
                          entry.level === "ERROR"
                            ? "text-[var(--status-fail)]"
                            : entry.level === "WARN"
                              ? "text-[var(--status-warn)]"
                              : entry.isPass
                                ? "font-medium text-[var(--status-pass)]"
                                : entry.isModule
                                  ? "mt-2 font-semibold text-[var(--accent)]"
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
