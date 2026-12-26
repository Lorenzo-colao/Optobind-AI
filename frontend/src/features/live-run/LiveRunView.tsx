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
  History,
  Layers,
  Radio,
  RotateCw,
  Search,
  Sparkles,
  Square,
  Target,
  Terminal,
  X,
} from "lucide-react";
import { api } from "@/api/client";
import type { ExecMode, LogLevel } from "@/api/types";
import { mergePipelineConfig, type StageId } from "@/schemas/pipelineConfig";
import { useStudioStore } from "@/store/useStudioStore";
import { plddtColor } from "@/features/viewer-3d/molstarLoader";
import { Button, cn } from "@/ui/design-system";
import {
  parseLiveRunTelemetry,
  type LiveStageState,
  type LiveStageSummary,
} from "./parseLiveRunTelemetry";
import { LiveRunProgressChart } from "./LiveRunProgressChart";
import { StageInspectorView } from "./StageInspectorView";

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
      <span className="relative z-10 flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-full bg-[var(--status-pass)] text-[#071412]">
        <Check className="h-3 w-3 stroke-[2.8]" />
      </span>
    );
  }
  if (state === "running") {
    return (
      <span className="relative z-10 flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-full border-[1.5px] border-[var(--accent)] bg-[var(--bg-surface)]">
        <span className="h-[8px] w-[8px] animate-pulse rounded-full bg-[var(--accent)]" />
      </span>
    );
  }
  if (state === "failed") {
    return (
      <span className="relative z-10 flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-full bg-[var(--status-fail)] text-white">
        <X className="h-3 w-3 stroke-[2.8]" />
      </span>
    );
  }
  if (state === "skipped") {
    return (
      <span className="relative z-10 flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-full border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)]">
        <span className="h-[4px] w-[4px] rounded-full bg-[var(--text-muted)]/40" />
      </span>
    );
  }
  return (
    <span className="relative z-10 flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)]">
      <span className="h-[6px] w-[6px] rounded-full bg-[var(--border-strong)]" />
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
  const setCurrentRunId = useStudioStore((s) => s.setCurrentRunId);
  const setSelectedVariantId = useStudioStore((s) => s.setSelectedVariantId);
  const setActiveView = useStudioStore((s) => s.setActiveView);

  const [rightTab, setRightTab] = useState<RightTab>("results");
  const [pinnedStage, setPinnedStage] = useState<StageId | null>(null);
  const [showAllCandidates, setShowAllCandidates] = useState(false);
  const [showDisabledStages, setShowDisabledStages] = useState(false);
  const [levelFilter, setLevelFilter] = useState<LogLevel | "ALL">("ALL");
  const [filterByStage, setFilterByStage] = useState(false);
  const [logSearch, setLogSearch] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [runPickerOpen, setRunPickerOpen] = useState(false);
  const [runPickerSearch, setRunPickerSearch] = useState("");

  const logScrollRef = useRef<HTMLDivElement | null>(null);
  const runPickerRef = useRef<HTMLDivElement | null>(null);

  const workspaceQ = useQuery({
    queryKey: ["workspace", mockMode],
    queryFn: () => api.getWorkspace(),
    refetchInterval: mockMode ? false : 15_000,
  });

  const runsQ = useQuery({
    queryKey: ["runs", mockMode],
    queryFn: () => api.listRuns(),
    refetchInterval: mockMode ? false : 30_000,
  });

  const jobsQ = useQuery({
    queryKey: ["jobs", mockMode],
    queryFn: () => api.listJobs(),
    refetchInterval: mockMode ? false : 10_000,
  });

  const runningJobs = useMemo(
    () =>
      (jobsQ.data ?? []).filter(
        (j) => j.status === "running" || j.status === "starting" || j.status === "queued",
      ),
    [jobsQ.data],
  );

  const historicalRuns = useMemo(() => {
    const runningIds = new Set(runningJobs.map((j) => j.run_id));
    return (runsQ.data ?? []).filter((r) => !runningIds.has(r.run_id));
  }, [runsQ.data, runningJobs]);

  const handleSelectRun = (runId: string, originHint?: string) => {
    setRunPickerOpen(false);
    setRunPickerSearch("");
    if (runId === activeJobId) return;
    setPinnedStage(null);
    setLiveJobError(null);
    setLiveJobStatus(null);
    const execMode: ExecMode =
      originHint === "Colab Sync" || originHint === "colab"
        ? "colab"
        : originHint === "dry_run"
          ? "dry_run"
          : "local_wsl";
    setActiveJobMeta({
      runId,
      execMode,
      target: "",
      ligand: "",
      config: draftConfig,
      startedAt: Date.now(),
    });
    setActiveJobId(runId);
  };

  // Auto-select an active running job or the latest archived run when entering LiveRunView
  useEffect(() => {
    if (activeJobId) return;
    if (runningJobs.length > 0) {
      handleSelectRun(runningJobs[0].run_id, runningJobs[0].mode);
      return;
    }
    if (historicalRuns.length > 0) {
      handleSelectRun(historicalRuns[0].run_id, historicalRuns[0].origin);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeJobId, runningJobs.length, historicalRuns.length]);

  // Close run picker on outside click / Escape
  useEffect(() => {
    if (!runPickerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (runPickerRef.current && !runPickerRef.current.contains(e.target as Node)) {
        setRunPickerOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setRunPickerOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [runPickerOpen]);

  const cfgForStages = useMemo(() => {
    if (liveJobStatus?.config && typeof liveJobStatus.config === "object") {
      return mergePipelineConfig(liveJobStatus.config as Record<string, unknown>);
    }
    return activeJobMeta?.config ?? draftConfig;
  }, [liveJobStatus?.config, activeJobMeta?.config, draftConfig]);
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

  // Follow active stage automatically — always guaranteed to point to an executed/active stage
  const defaultStageId: StageId = useMemo(() => {
    if (telemetry.activeStageId && activeStages.some((s) => s.id === telemetry.activeStageId)) {
      return telemetry.activeStageId;
    }
    if (isCompleted) {
      for (let i = activeStages.length - 1; i >= 0; i--) {
        const st = activeStages[i];
        if (st.stageCandidates.length > 0 || st.artifacts.length > 0) return st.id;
      }
      return activeStages[activeStages.length - 1]?.id ?? "md_reporting";
    }
    return activeStages[0]?.id ?? "boltzgen";
  }, [telemetry.activeStageId, activeStages, isCompleted]);

  const focusedStageId: StageId =
    pinnedStage && visibleStages.some((s) => s.id === pinnedStage)
      ? pinnedStage
      : defaultStageId;

  const focusedStage: LiveStageSummary =
    telemetry.stages.find((s) => s.id === focusedStageId) ?? activeStages[0] ?? telemetry.stages[0];

  const liveActiveStage: LiveStageSummary =
    (telemetry.activeStageId && activeStages.some((s) => s.id === telemetry.activeStageId)
      ? telemetry.stages.find((s) => s.id === telemetry.activeStageId)
      : null) ?? focusedStage;

  const activeStageIndex = Math.max(
    1,
    activeStages.findIndex((s) => s.id === (telemetry.activeStageId ?? focusedStageId)) + 1,
  );
  const completedStagesCount = activeStages.filter((s) => s.state === "done").length;

  // Dynamic selection funnel adapted to run kind & actually active stages (placed before early return to obey Rules of Hooks)
  const funnelSteps = useMemo(() => {
    const activeIds = new Set(activeStages.map((s) => s.id));
    const matStage = telemetry.stages.find((s) => s.id === "maturation");
    const b2Stage = telemetry.stages.find((s) => s.id === "boltz2");
    const steps: Array<{
      label: string;
      value: number | null;
      active: boolean;
      highlight?: boolean;
      stageId?: StageId;
    }> = [];

    if (telemetry.runKind === "lead_opt") {
      steps.push({
        label: "Parent",
        value: b2Stage && b2Stage.stageCandidates.length > 0 ? b2Stage.stageCandidates.length : 1,
        active: focusedStageId === "boltz2",
        stageId: activeIds.has("boltz2") ? "boltz2" : undefined,
      });
      if (activeIds.has("maturation")) {
        const nMut = matStage?.stageCandidates.length ?? 0;
        steps.push({
          label: "Mutants",
          value: nMut > 0 ? nMut : (isCompleted ? 0 : null),
          active: focusedStageId === "maturation",
          stageId: "maturation",
        });
      }
      if (telemetry.mdExecuted) {
        steps.push({
          label: "MD 310 K",
          value: telemetry.funnel.mdCount > 0 ? telemetry.funnel.mdCount : (isCompleted ? 0 : null),
          active: focusedStageId === "md_reporting",
          stageId: "md_reporting",
        });
      } else if (activeIds.has("boltz2")) {
        steps.push({
          label: "Boltz-2",
          value: telemetry.funnel.boltz2Count > 0 ? telemetry.funnel.boltz2Count : null,
          active: focusedStageId === "boltz2",
          stageId: "boltz2",
        });
      }
      steps.push({
        label: "PASS",
        value: telemetry.funnel.passCount > 0 ? telemetry.funnel.passCount : (telemetry.candidates.length > 0 ? 0 : null),
        highlight: true,
        active: false,
        stageId: "md_reporting",
      });
      return steps;
    }

    if (telemetry.runKind === "skip_validation") {
      steps.push({
        label: "Squelettes",
        value: telemetry.funnel.scaffoldsKept ?? telemetry.funnel.scaffoldsGenerated,
        active: focusedStageId === "boltzgen",
        stageId: "boltzgen",
      });
      steps.push({
        label: "Séquences",
        value: telemetry.funnel.sequencesKept ?? telemetry.funnel.sequencesGenerated,
        active: focusedStageId === "ligandmpnn",
        stageId: "ligandmpnn",
      });
      return steps;
    }

    if (activeIds.has("boltzgen")) {
      steps.push({
        label: "Squelettes",
        value: telemetry.funnel.scaffoldsKept ?? telemetry.funnel.scaffoldsGenerated,
        active: focusedStageId === "boltzgen",
        stageId: "boltzgen",
      });
    }
    if (activeIds.has("ligandmpnn") || activeIds.has("prefilter")) {
      steps.push({
        label: "Séquences",
        value: telemetry.funnel.sequencesKept ?? telemetry.funnel.sequencesGenerated,
        active: focusedStageId === "ligandmpnn" || focusedStageId === "prefilter",
        stageId: activeIds.has("prefilter") ? "prefilter" : "ligandmpnn",
      });
    }
    if (activeIds.has("chai_express") || activeIds.has("chai_hq")) {
      steps.push({
        label: "Validés 3D",
        value: telemetry.funnel.validated3D > 0 ? telemetry.funnel.validated3D : null,
        active: focusedStageId === "chai_express" || focusedStageId === "chai_hq",
        stageId: activeIds.has("chai_hq") ? "chai_hq" : "chai_express",
      });
    }
    if (steps.length < 3 && activeIds.has("boltz2")) {
      steps.push({
        label: "Boltz-2",
        value: telemetry.funnel.boltz2Count > 0 ? telemetry.funnel.boltz2Count : null,
        active: focusedStageId === "boltz2",
        stageId: "boltz2",
      });
    }
    if (steps.length < 3 && telemetry.mdExecuted) {
      steps.push({
        label: "MD 310 K",
        value: telemetry.funnel.mdCount > 0 ? telemetry.funnel.mdCount : null,
        active: focusedStageId === "md_reporting",
        stageId: "md_reporting",
      });
    }
    if (activeIds.has("chai_hq") || activeIds.has("boltz2") || activeIds.has("maturation") || telemetry.candidates.length > 0) {
      steps.push({
        label: "PASS",
        value: telemetry.funnel.passCount > 0 ? telemetry.funnel.passCount : (telemetry.candidates.length > 0 ? 0 : null),
        highlight: true,
        active: false,
        stageId: activeIds.has("md_reporting") ? "md_reporting" : undefined,
      });
    }
    return steps.slice(0, 4);
  }, [activeStages, telemetry, focusedStageId, isCompleted]);

  // Auto-scroll console viewport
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

  const handleOpenCandidate = (variantName: string) => {
    if (!activeJobId) return;
    setCurrentRunId(activeJobId);
    setSelectedVariantId(variantName);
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

  const isLoadingHistory = !activeJobId && (runsQ.isLoading || jobsQ.isLoading);

  if (!activeJobId) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 bg-[var(--bg-canvas)] p-8 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-[14px] bg-[var(--accent-soft)] text-[var(--accent)]">
          <Activity className="h-5 w-5" />
        </div>
        <div className="space-y-1.5">
          <h2 className="font-[var(--font-display)] text-[18px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            {isLoadingHistory ? "Chargement de l’historique des runs…" : "Aucun run disponible"}
          </h2>
          <p className="max-w-sm text-[13px] leading-relaxed text-[var(--text-muted)]">
            {isLoadingHistory
              ? "Récupération des campagnes en cours et archivées."
              : "Lancez une campagne depuis Pipeline Studio pour suivre l’avancement, les métriques et chaque candidat en temps réel."}
          </p>
        </div>
        {!isLoadingHistory && (
          <Button variant="primary" size="md" onClick={() => setActiveView("pipeline")}>
            Ouvrir Pipeline Studio
            <ArrowRight className="h-4 w-4" />
          </Button>
        )}
      </div>
    );
  }

  const colab = workspaceQ.data?.colab;
  const effectiveMode = liveJobStatus?.mode ?? activeJobMeta?.execMode ?? "colab";
  const rawGpuName =
    liveJobStatus?.gpu_name ||
    (colab?.connected ? colab.gpu_name : null) ||
    (effectiveMode === "local_wsl"
      ? "Local WSL2"
      : effectiveMode === "dry_run"
        ? "Simulation CPU"
        : "Colab GPU");
  const gpuShortName = rawGpuName.replace(/^NVIDIA\s+/i, "").replace(/-SXM4-/i, " ");
  const vramTotalMb =
    liveJobStatus?.vram_total_mb || (colab?.connected ? colab.vram_total_mb : 0) || 0;
  const vramUsedMb =
    liveJobStatus?.vram_used_mb ??
    (colab?.connected && colab.vram_total_mb && colab.vram_free_mb !== undefined
      ? Math.max(0, colab.vram_total_mb - colab.vram_free_mb)
      : 0);
  const vramPct = vramTotalMb > 0 ? Math.min(100, Math.max(0, (vramUsedMb / vramTotalMb) * 100)) : 0;

  const progressPct = telemetry.computedProgressPct;
  const etaSec = telemetry.estimatedEtaSec;
  const targetName =
    telemetry.parsedTargetName ||
    (liveJobStatus?.target || activeJobMeta?.target || draftConfig.inputs.target).split(/[\\/]/).pop() ||
    "—";
  const ligandName =
    telemetry.parsedLigandName ||
    (liveJobStatus?.ligand || activeJobMeta?.ligand || draftConfig.inputs.ligand).split(/[\\/]/).pop() ||
    "—";
  const runtimeLabel =
    effectiveMode === "colab"
      ? "Colab GPU"
      : effectiveMode === "local_wsl"
        ? "Local WSL2"
        : "Simulation";

  const filteredHistoricalRuns = runPickerSearch.trim()
    ? historicalRuns.filter((r) =>
        r.run_id.toLowerCase().includes(runPickerSearch.trim().toLowerCase()),
      )
    : historicalRuns;

  const statusMeta = !liveJobStatus
    ? {
        label: "Chargement…",
        pillCls: "border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--text-muted)]",
        dotCls: "bg-[var(--text-muted)] animate-pulse",
      }
    : isCompleted
      ? {
          label: "Terminé",
          pillCls: "border-[var(--status-pass)]/30 bg-[var(--status-pass-soft)]/45 text-[var(--status-pass)]",
          dotCls: "bg-[var(--status-pass)]",
        }
      : isFailed
        ? {
            label: "Erreur",
            pillCls: "border-[var(--status-fail)]/30 bg-[var(--status-fail-soft)]/45 text-[var(--status-fail)]",
            dotCls: "bg-[var(--status-fail)]",
          }
        : isCancelled
          ? {
              label: "Annulé",
              pillCls: "border-[var(--status-warn)]/30 bg-[var(--status-warn-soft)]/45 text-[var(--status-warn)]",
              dotCls: "bg-[var(--status-warn)]",
            }
          : {
              label: "En cours",
              pillCls: "border-[var(--accent)]/35 bg-[var(--accent-soft)]/60 text-[var(--accent)]",
              dotCls: "bg-[var(--accent)] animate-pulse",
            };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Linear-style 52px Single-Line Command Header */}
      <header className="ide-header">
        <div className="flex min-w-0 items-center gap-2.5">
          {/* Editorial Run Switcher Title (Live + Historical Runs) */}
          <div ref={runPickerRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setRunPickerOpen((v) => !v)}
              className={cn(
                "group -ml-2 inline-flex cursor-pointer items-center gap-1.5 rounded-[7px] px-2 py-1 text-left transition-colors",
                runPickerOpen
                  ? "bg-[var(--accent-soft)]/70"
                  : "hover:bg-[var(--bg-hover)]/80",
              )}
              title="Changer de run (en cours ou historique)"
            >
              <span className="font-[var(--font-display)] max-w-[240px] truncate text-[15.5px] font-semibold leading-tight tracking-[-0.02em] text-[var(--text-primary)]">
                {activeJobId}
              </span>
              <ChevronDown
                className={cn(
                  "h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150 group-hover:text-[var(--text-primary)]",
                  runPickerOpen && "rotate-180 text-[var(--accent)]",
                )}
              />
            </button>

              {runPickerOpen && (
                <div className="absolute left-0 top-full z-50 mt-2 w-[376px] overflow-hidden rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-[var(--shadow-popover)]">
                  <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-3.5 py-2.5">
                    <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    <input
                      type="text"
                      value={runPickerSearch}
                      onChange={(e) => setRunPickerSearch(e.target.value)}
                      placeholder="Rechercher un run…"
                      autoFocus
                      className="w-full bg-transparent text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                    />
                    {runPickerSearch && (
                      <button
                        type="button"
                        onClick={() => setRunPickerSearch("")}
                        className="cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="max-h-[360px] overflow-y-auto p-2">
                    {runningJobs.length > 0 && (
                      <div className="mb-2">
                        <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium text-[var(--accent)]">
                          <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
                          En cours ({runningJobs.length})
                        </div>
                        {runningJobs.map((rj) => {
                          const selected = rj.run_id === activeJobId;
                          return (
                            <button
                              key={rj.run_id}
                              type="button"
                              onClick={() => handleSelectRun(rj.run_id, rj.mode)}
                              className={cn(
                                "flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[8px] px-2.5 py-2 text-left transition-colors",
                                selected
                                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                  : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]",
                              )}
                            >
                              <div className="min-w-0">
                                <div className="font-mono-num truncate text-[13px] font-semibold">
                                  {rj.run_id}
                                </div>
                                <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                                  {rj.stage} · {rj.mode === "colab" ? "Colab GPU" : "Local"}
                                </div>
                              </div>
                              <span className="font-mono-num shrink-0 text-[12px] font-semibold text-[var(--accent)]">
                                {Math.round(rj.progress_pct ?? 0)}%
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <div>
                      <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                        <History className="h-3.5 w-3.5" />
                        Historique ({filteredHistoricalRuns.length})
                      </div>
                      {filteredHistoricalRuns.length === 0 ? (
                        <div className="px-2.5 py-5 text-center text-[12.5px] text-[var(--text-muted)]">
                          Aucun run trouvé
                        </div>
                      ) : (
                        filteredHistoricalRuns.map((run) => {
                          const selected = run.run_id === activeJobId;
                          return (
                            <button
                              key={run.run_id}
                              type="button"
                              onClick={() => handleSelectRun(run.run_id, run.origin)}
                              className={cn(
                                "flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[8px] px-2.5 py-2 text-left transition-colors",
                                selected
                                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                  : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]",
                              )}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono-num truncate text-[13px] font-semibold">
                                    {run.run_id}
                                  </span>
                                  {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                                </div>
                                <div className="font-mono-num mt-0.5 flex items-center gap-2 text-[11.5px] text-[var(--text-muted)]">
                                  <span>{run.n_total} cand.</span>
                                  {run.best_plddt !== null && (
                                    <span>pLDDT {run.best_plddt.toFixed(1)}</span>
                                  )}
                                  <span>· {run.origin === "Colab Sync" ? "Colab" : "Local"}</span>
                                </div>
                              </div>
                              <span
                                className={cn(
                                  "font-mono-num inline-flex shrink-0 items-center gap-1 rounded-[5px] border px-1.5 py-0.5 text-[10.5px] font-medium",
                                  run.n_passed > 0
                                    ? "border-[var(--status-pass)]/30 bg-[var(--status-pass-soft)]/45 text-[var(--status-pass)]"
                                    : "border-transparent text-[var(--text-muted)]",
                                )}
                              >
                                {run.n_passed} PASS
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>

            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-[5px] border px-2 py-0.5 text-[11px] font-medium",
                statusMeta.pillCls,
              )}
            >
              <span className={cn("h-1.5 w-1.5 rounded-full", statusMeta.dotCls)} />
              {statusMeta.label}
            </span>
            {telemetry.runKind === "lead_opt" && (
              <span
                title="Mode Lead Optimization : reprise directe d'un candidat existant sans régénérer de squelettes"
                className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--accent)]/30 bg-[var(--accent-soft)]/55 px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]"
              >
                <Sparkles className="h-3 w-3" />
                Optimisation
              </span>
            )}
            {telemetry.runKind === "skip_validation" && (
              <span className="rounded-[5px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                Squelettes & Séquences
              </span>
            )}
            {liveJobStatus?.is_reconstructed && (
              <span
                title="Reconstruit depuis report.csv, md_validation.csv et les structures PDB du run"
                className="inline-flex items-center gap-1.5 rounded-[5px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-muted)]"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--text-muted)]/75" />
                Archive
              </span>
            )}
            {mockMode && (
              <span className="inline-flex items-center gap-1.5 rounded-[5px] border border-[var(--status-warn)]/30 bg-[var(--status-warn-soft)]/45 px-2 py-0.5 text-[11px] font-medium text-[var(--status-warn)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-warn)]" />
                Mode Démo
              </span>
            )}

          <span aria-hidden="true" className="hidden h-3.5 w-px bg-[var(--border-strong)] lg:block" />

          {/* Clean inline single-row metadata */}
          <div className="hidden min-w-0 items-center gap-2 overflow-hidden text-[12px] text-[var(--text-muted)] lg:flex">
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <Target className="h-3 w-3 shrink-0 text-[var(--accent)]/85" />
              <span className="font-mono-num max-w-[140px] truncate text-[var(--text-secondary)]">{targetName}</span>
            </span>
            <span aria-hidden="true" className="opacity-45">·</span>
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <FlaskConical className="h-3 w-3 shrink-0 text-[var(--status-pass)]/85" />
              <span className="font-mono-num max-w-[110px] truncate text-[var(--text-secondary)]">{ligandName}</span>
            </span>
            <span aria-hidden="true" className="hidden opacity-45 xl:inline">·</span>
            <span className="hidden items-center gap-1.5 xl:inline-flex">
              <Cpu className="h-3 w-3 shrink-0" />
              <span className="truncate">{runtimeLabel}</span>
            </span>
            {telemetry.runKind === "lead_opt" && telemetry.leadOptParent && (
              <>
                <span aria-hidden="true" className="hidden opacity-45 2xl:inline">·</span>
                <span
                  title={`Candidat parent optimisé : ${telemetry.leadOptParent}`}
                  className="hidden min-w-0 items-center gap-1 text-[var(--accent)] 2xl:inline-flex"
                >
                  <Sparkles className="h-3 w-3 shrink-0" />
                  <span className="font-mono-num max-w-[200px] truncate">
                    {telemetry.leadOptParent}
                  </span>
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {isRunning && (
            <div className="font-mono-num hidden items-center gap-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[12px] text-[var(--text-secondary)] md:inline-flex">
              <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              <span className="font-semibold text-[var(--text-primary)]">
                {formatDuration(liveJobStatus?.elapsed_sec)}
              </span>
              {etaSec ? (
                <span className="text-[11px] text-[var(--text-muted)]">
                  · ~{formatDuration(etaSec)}
                </span>
              ) : null}
            </div>
          )}

          {isRunning ? (
            <button
              type="button"
              onClick={handleCancel}
              disabled={busyAction}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--bg-control)] px-3 text-[12px] font-medium text-[var(--text-secondary)] shadow-[var(--shadow-btn-secondary)] transition-all hover:border-[var(--status-fail)]/40 hover:bg-[var(--status-fail-soft)] hover:text-[var(--status-fail)] active:scale-[0.98] disabled:opacity-45"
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
            </>
          )}
        </div>
      </header>

      {/* Main Content — Edge-to-Edge Scientific IDE */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {liveJobError && (
          <div className="flex shrink-0 items-center gap-2 border-b border-[var(--status-fail)]/30 bg-[var(--status-fail-soft)] px-6 py-2 text-[12.5px] text-[var(--status-fail)]">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{liveJobError}</span>
          </div>
        )}

        {/* Unified Live Telemetry Ribbon (flush hairline edge-to-edge) */}
        <section className="relative shrink-0 overflow-hidden border-b border-[var(--border)] bg-[var(--bg-surface)]">
          <div className="grid grid-cols-1 divide-y divide-[var(--border)]/70 lg:grid-cols-12 lg:divide-x lg:divide-y-0">
            {/* Segment 1: Progress & Active Stage */}
            <div className="flex flex-col justify-between px-6 py-4 lg:col-span-3">
              <div className="flex items-center justify-between text-[12px] font-medium text-[var(--text-secondary)]">
                <span>Avancement</span>
                <span className="font-mono-num text-[var(--text-muted)]">
                  {isCompleted
                    ? `${activeStages.length}/${activeStages.length} étapes`
                    : `Étape ${activeStageIndex}/${activeStages.length}`}
                </span>
              </div>
              <div className="mt-2 flex items-baseline gap-2.5">
                <span className="font-display-num text-[24px] font-bold leading-none tracking-[-0.03em] text-[var(--text-primary)]">
                  {progressPct}%
                </span>
                <span
                  className={cn(
                    "truncate text-[13px] font-medium",
                    isCompleted ? "text-[var(--status-pass)]" : "text-[var(--accent)]",
                  )}
                >
                  {isCompleted ? "Terminé" : liveActiveStage.shortLabel}
                </span>
              </div>
              {/* Micro segmented progress indicator */}
              <div className="mt-3 flex items-center gap-1.5">
                {activeStages.map((st) => (
                  <span
                    key={st.id}
                    title={st.label}
                    className={cn(
                      "h-1.5 flex-1 rounded-full transition-colors duration-300",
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

            {/* Segment 2: Dynamic Live Visual Funnel */}
            <div className="flex flex-col justify-between px-6 py-4 lg:col-span-4">
              <div className="flex items-center justify-between text-[12px] font-medium text-[var(--text-secondary)]">
                <span>
                  {telemetry.runKind === "lead_opt"
                    ? "Flux d’optimisation"
                    : "Entonnoir de sélection"}
                </span>
                {telemetry.runKind === "lead_opt" && telemetry.maturationCycles ? (
                  <span className="font-mono-num text-[11.5px] font-medium text-[var(--accent)]">
                    {telemetry.maturationCycles} cycle{telemetry.maturationCycles > 1 ? "s" : ""}
                  </span>
                ) : telemetry.funnel.mdCount > 0 ? (
                  <span className="font-mono-num text-[11.5px] font-medium text-[var(--status-pass)]">
                    {telemetry.funnel.mdCount} MD 310 K
                  </span>
                ) : null}
              </div>
              <div
                className={cn(
                  "mt-2 grid gap-3",
                  funnelSteps.length <= 2
                    ? "grid-cols-2"
                    : funnelSteps.length === 3
                      ? "grid-cols-3"
                      : "grid-cols-4",
                )}
              >
                {(() => {
                  const maxFunnel = Math.max(
                    1,
                    ...funnelSteps.map((s) => (typeof s.value === "number" ? s.value : 0)),
                  );
                  return funnelSteps.map((fs) => {
                    const barPct =
                      fs.value !== null && fs.value > 0
                        ? Math.max(8, Math.min(100, (fs.value / maxFunnel) * 100))
                        : 0;
                    return (
                      <button
                        key={fs.label}
                        type="button"
                        disabled={!fs.stageId}
                        onClick={() => {
                          if (fs.stageId) {
                            setPinnedStage(fs.stageId === telemetry.activeStageId ? null : fs.stageId);
                            setShowAllCandidates(false);
                          }
                        }}
                        className={cn(
                          "min-w-0 rounded-[7px] text-left transition-colors",
                          fs.stageId ? "cursor-pointer hover:opacity-85" : "cursor-default",
                        )}
                      >
                        <div
                          className={cn(
                            "font-display-num text-[24px] font-bold leading-none tracking-[-0.03em]",
                            fs.value === null
                              ? "text-[var(--text-muted)]/45"
                              : fs.highlight && fs.value > 0
                                ? "text-[var(--status-pass)]"
                                : "text-[var(--text-primary)]",
                          )}
                        >
                          {fs.value !== null ? fs.value : "—"}
                        </div>
                        <div className="mt-1.5 h-[2.5px] w-full overflow-hidden rounded-full bg-[var(--border-strong)]/45">
                          <div
                            className={cn(
                              "h-full rounded-full transition-[width] duration-300",
                              fs.highlight && (fs.value ?? 0) > 0
                                ? "bg-[var(--status-pass)]"
                                : fs.active
                                  ? "bg-[var(--accent)]"
                                  : "bg-[var(--text-secondary)]/55",
                            )}
                            style={{ width: `${barPct}%` }}
                          />
                        </div>
                        <div
                          className={cn(
                            "mt-1 truncate text-[11.5px]",
                            fs.active ? "font-medium text-[var(--accent)]" : "text-[var(--text-muted)]",
                          )}
                        >
                          {fs.label}
                        </div>
                      </button>
                    );
                  });
                })()}
              </div>
            </div>

            {/* Segment 3: Live Champion */}
            <div className="flex flex-col justify-between px-6 py-4 lg:col-span-3">
              <div className="flex items-center justify-between text-[12px] font-medium text-[var(--text-secondary)]">
                <span>
                  {telemetry.best.plddt !== null || telemetry.best.bindProb !== null
                    ? "Meilleur candidat"
                    : "État actuel"}
                </span>
                {telemetry.best.switchScore !== null && (
                  <span className="font-mono-num text-[11.5px] text-[var(--text-muted)]">
                    Switch <strong className="font-semibold text-[var(--text-primary)]">{telemetry.best.switchScore.toFixed(1)}</strong>
                  </span>
                )}
              </div>

              {telemetry.best.plddt !== null ? (
                <>
                  <div className="mt-2 flex items-baseline gap-2">
                    <span
                      className="h-2 w-2 shrink-0 self-center rounded-full"
                      style={{ backgroundColor: plddtColor(telemetry.best.plddt) }}
                    />
                    <span className="font-display-num text-[24px] font-bold leading-none tracking-[-0.03em] text-[var(--text-primary)]">
                      {telemetry.best.plddt.toFixed(1)}
                    </span>
                    <span className="text-[12px] text-[var(--text-muted)]">pLDDT</span>
                    {telemetry.best.bindProb !== null ? (
                      <span className="font-mono-num ml-auto text-[12px] font-medium text-[var(--status-pass)]">
                        P(b) {telemetry.best.bindProb.toFixed(2)}
                      </span>
                    ) : telemetry.best.mrmsd !== null ? (
                      <span className="font-mono-num ml-auto text-[12px] text-[var(--text-secondary)]">
                        {telemetry.best.mrmsd.toFixed(2)} Å
                      </span>
                    ) : null}
                  </div>
                  <div className="font-mono-num mt-1.5 truncate text-[12px] text-[var(--text-muted)]" title={telemetry.best.championName ?? undefined}>
                    {telemetry.best.championName}
                  </div>
                </>
              ) : telemetry.best.bindProb !== null ? (
                <>
                  <div className="mt-2 flex items-baseline gap-2">
                    <span className="font-display-num text-[24px] font-bold leading-none tracking-[-0.03em] text-[var(--text-primary)]">
                      {telemetry.best.bindProb.toFixed(2)}
                    </span>
                    <span className="text-[12px] text-[var(--text-muted)]">P(bind)</span>
                    {telemetry.best.kdUm !== null && (
                      <span className="font-mono-num ml-auto text-[12px] font-medium text-[var(--status-pass)]">
                        {telemetry.best.kdUm.toFixed(2)} µM
                      </span>
                    )}
                  </div>
                  <div className="font-mono-num mt-1.5 truncate text-[12px] text-[var(--text-muted)]" title={telemetry.best.championName ?? undefined}>
                    {telemetry.best.championName}
                  </div>
                </>
              ) : (
                <>
                  <div className="mt-2 truncate text-[15px] font-semibold text-[var(--text-primary)]">
                    {isRunning ? `${liveActiveStage.shortLabel} en cours` : isCompleted ? "Aucun candidat 3D" : statusMeta.label}
                  </div>
                  <div className="font-mono-num mt-1.5 truncate text-[12px] text-[var(--text-muted)]">
                    {rawLogs.length} événements · {completedStagesCount}/{activeStages.length} terminées
                  </div>
                </>
              )}
            </div>

            {/* Segment 4: Runtime / Summary */}
            <div className="flex flex-col justify-between px-6 py-4 lg:col-span-2">
              <div className="flex items-center justify-between text-[12px] font-medium text-[var(--text-secondary)]">
                <span>{isRunning ? "Ressource GPU" : "Exécution"}</span>
                {isRunning && vramTotalMb > 0 && (
                  <span className="font-mono-num text-[11.5px] text-[var(--text-muted)]">
                    {(vramUsedMb / 1024).toFixed(1)}/{(vramTotalMb / 1024).toFixed(0)} Go
                  </span>
                )}
              </div>
              <div className="mt-2 truncate text-[15px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]" title={rawGpuName}>
                {isRunning
                  ? gpuShortName
                  : (liveJobStatus?.elapsed_sec ?? 0) > 0
                    ? formatDuration(liveJobStatus?.elapsed_sec)
                    : gpuShortName}
              </div>
              <div className="mt-2">
                {isRunning && vramTotalMb > 0 ? (
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
                    <div
                      className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300"
                      style={{ width: `${vramPct}%` }}
                    />
                  </div>
                ) : (
                  <div className="truncate text-[12px] text-[var(--text-muted)]">
                    {isRunning
                      ? "Calcul actif"
                      : (liveJobStatus?.elapsed_sec ?? 0) > 0
                        ? gpuShortName
                        : `${rawLogs.length} lignes de log`}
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
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left: Clean Connected Timeline */}
          <aside className="flex w-[240px] shrink-0 flex-col overflow-hidden border-r border-[var(--border)] bg-[var(--bg-subtle)]/40 xl:w-[272px]">
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-[var(--accent)]" />
                <span className="font-[var(--font-display)] text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                  Étapes du run
                </span>
                <span className="font-mono-num text-[12px] text-[var(--text-muted)]">
                  · {activeStages.length}
                </span>
              </div>
              {isRunning && pinnedStage && (
                <button
                  type="button"
                  onClick={() => setPinnedStage(null)}
                  className="cursor-pointer rounded-[6px] bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] transition-opacity hover:opacity-90"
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
                      {/* Vertical timeline rail connecting node centers (px-[12px] + 20px/2 = 22px exact) */}
                      {!isLast && (
                        <span
                          aria-hidden="true"
                          className={cn(
                            "pointer-events-none absolute top-1/2 left-[21px] h-[calc(100%+4px)] w-[2px] transition-colors duration-300",
                            connectorFilled
                              ? "bg-[var(--status-pass)]/50"
                              : st.state === "running"
                                ? "bg-[var(--accent)]/40"
                                : "bg-[var(--border)]",
                          )}
                        />
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setPinnedStage(st.id === telemetry.activeStageId ? null : st.id);
                          setShowAllCandidates(false);
                        }}
                        className={cn(
                          "group relative flex w-full cursor-pointer items-center gap-3 rounded-[9px] px-[12px] py-2.5 text-left transition-colors",
                          !selected && "hover:bg-[var(--bg-hover)]/65",
                          st.state === "skipped" && "opacity-45",
                        )}
                      >
                        {selected && (
                          <motion.span
                            layoutId="liverun-stage-pill"
                            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                            className="pointer-events-none absolute inset-0 rounded-[9px] bg-[var(--bg-pill-active)] shadow-[var(--shadow-pill-active)]"
                          />
                        )}
                        <TimelineNode state={st.state} />

                        <div className="relative z-10 min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={cn(
                                "truncate text-[13.5px] leading-snug tracking-[-0.01em]",
                                selected || st.state === "running"
                                  ? "font-semibold text-[var(--text-primary)]"
                                  : st.state === "done"
                                    ? "font-medium text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]"
                                    : "font-normal text-[var(--text-muted)]",
                              )}
                            >
                              {st.shortLabel}
                            </span>

                            {st.badgeText && (
                              <span
                                className={cn(
                                  "font-mono-num shrink-0 text-[12px] font-medium",
                                  st.state === "running"
                                    ? "text-[var(--accent)]"
                                    : selected
                                      ? "text-[var(--text-primary)]"
                                      : "text-[var(--text-muted)]",
                                )}
                              >
                                {st.badgeText}
                              </span>
                            )}
                          </div>

                          {(st.state === "running" || st.state === "skipped" || st.errorCount > 0) && (
                            <div className="mt-0.5 flex items-center gap-2 text-[11.5px]">
                              {st.state === "running" && (
                                <span className="font-medium text-[var(--accent)]">En cours…</span>
                              )}
                              {st.state === "skipped" && (
                                <span className="text-[var(--text-muted)]">{st.skipLabel ?? "Non exécutée"}</span>
                              )}
                              {st.errorCount > 0 && (
                                <span className="font-medium text-[var(--status-fail)]">
                                  {st.errorCount} erreur{st.errorCount > 1 ? "s" : ""}
                                </span>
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
              <div className="shrink-0 border-t border-[var(--border)] px-3 py-2.5">
                <button
                  type="button"
                  onClick={() => setShowDisabledStages((v) => !v)}
                  className="flex w-full cursor-pointer items-center justify-between rounded-[8px] px-2.5 py-1.5 text-[12px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
                >
                  <span>
                    {showDisabledStages
                      ? "Masquer les étapes non exécutées"
                      : `+ ${skippedStages.length} étape${skippedStages.length > 1 ? "s" : ""} non exécutée${skippedStages.length > 1 ? "s" : ""}`}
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

          {/* Right: Unified Adaptive Live Workspace */}
          <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]">
            {/* Clean Single-Purpose Top Bar */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-6 py-3">
              <div className="seg-track" role="tablist" aria-label="Vue du run en direct">
                {(
                  [
                    { id: "results" as RightTab, label: "Tableau", icon: Radio, count: null },
                    { id: "chart" as RightTab, label: "Graphique", icon: BarChart3, count: null },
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
                      onClick={() => setRightTab(t.id)}
                      className={cn(
                        "relative inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[6px] px-3 text-[12px] font-medium transition-colors",
                        active
                          ? "text-[var(--text-primary)]"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                      )}
                    >
                      {active && (
                        <motion.span
                          layoutId="liverun-tab-pill"
                          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                          className="absolute inset-0 rounded-[6px] bg-[var(--bg-pill-active)] shadow-[var(--shadow-pill-active)]"
                        />
                      )}
                      <Icon className={cn("relative z-10 h-3.5 w-3.5", active ? "text-[var(--accent)]" : "opacity-75")} />
                      <span className="relative z-10">{t.label}</span>
                      {t.count !== null && t.count > 0 && (
                        <span className="font-mono-num relative z-10 ml-0.5 text-[11px] text-[var(--text-muted)]">
                          {t.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2.5">
                {rightTab === "results" && telemetry.candidates.length > 0 && (
                  <div className="seg-track shrink-0">
                    <button
                      type="button"
                      data-active={!showAllCandidates}
                      onClick={() => setShowAllCandidates(false)}
                      className="seg-item h-7 px-2.5 text-[12px]"
                    >
                      {focusedStage.shortLabel}
                    </button>
                    <button
                      type="button"
                      data-active={showAllCandidates}
                      onClick={() => setShowAllCandidates(true)}
                      className="seg-item h-7 px-2.5 text-[12px]"
                    >
                      Tous ({telemetry.candidates.length})
                    </button>
                  </div>
                )}

                {telemetry.totalWarnings > 0 && (
                  <button
                    type="button"
                    onClick={handleJumpToWarnings}
                    className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[6px] border border-[var(--status-warn)]/30 bg-[var(--status-warn-soft)]/55 px-2.5 text-[11.5px] font-medium text-[var(--status-warn)] transition-opacity hover:opacity-90"
                    title="Filtrer les avertissements dans la console"
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                    <span className="font-mono-num">{telemetry.totalWarnings} avert.</span>
                  </button>
                )}
              </div>
            </div>

            {/* Tab 1: Stage-Scoped Visual Inspector */}
            {rightTab === "results" && (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                {/* Editorial Stage Title Header */}
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border)]/70 bg-[var(--bg-subtle)]/30 px-6 py-4">
                  <div className="flex min-w-0 items-center gap-3.5">
                    <TimelineNode state={focusedStage.state} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2.5">
                        <h2 className="font-[var(--font-display)] truncate text-[16px] font-semibold leading-snug tracking-[-0.018em] text-[var(--text-primary)]">
                          {showAllCandidates ? "Tous les candidats du run" : focusedStage.label}
                        </h2>
                        {!showAllCandidates && (
                          <span className="hidden rounded-[5px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)] md:inline">
                            {focusedStage.moduleTag}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[13px] leading-snug text-[var(--text-secondary)]">
                        {showAllCandidates
                          ? `${telemetry.candidates.length} candidats consolidés sur l’ensemble des étapes`
                          : focusedStage.description}
                      </p>
                    </div>
                  </div>
                </div>

                <StageInspectorView
                  stage={focusedStage}
                  allCandidates={telemetry.candidates}
                  showAllCandidates={showAllCandidates}
                  isRunning={isRunning}
                  runKind={telemetry.runKind}
                  leadOptParent={telemetry.leadOptParent}
                  mdExecuted={telemetry.mdExecuted}
                  onSelectStage={(nextId) => {
                    setPinnedStage(nextId === telemetry.activeStageId ? null : nextId);
                    setShowAllCandidates(false);
                  }}
                  onOpenLogs={() => {
                    setFilterByStage(true);
                    setRightTab("logs");
                  }}
                  onOpenCandidate={handleOpenCandidate}
                />

                {/* Live GPU Heartbeat Strip at bottom */}
                {latestLogLine && (
                  <button
                    type="button"
                    onClick={() => setRightTab("logs")}
                    className="flex shrink-0 cursor-pointer items-center gap-2.5 border-t border-[var(--border)]/70 bg-[var(--bg-track)]/75 px-6 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]/60"
                  >
                    <span
                      className={cn(
                        "h-1.5 w-1.5 shrink-0 rounded-full",
                        isRunning ? "bg-[var(--accent)] animate-pulse" : "bg-[var(--status-pass)]",
                      )}
                    />
                    <span className="font-code min-w-0 flex-1 truncate text-[12px] text-[var(--text-secondary)]">
                      {latestLogLine}
                    </span>
                    <span className="shrink-0 text-[12px] font-medium text-[var(--accent)]">
                      Console →
                    </span>
                  </button>
                )}
              </div>
            )}

            {/* Tab 2: Stage-Adaptive Live Charts */}
            {rightTab === "chart" && (
              <motion.div
                key="tab-chart"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                className="flex min-h-0 flex-1 flex-col p-5"
              >
                <LiveRunProgressChart stage={focusedStage} telemetry={telemetry} />
              </motion.div>
            )}

            {/* Tab 3: Full Filterable Console Logs */}
            {rightTab === "logs" && (
              <motion.div
                key="tab-logs"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                className="flex min-h-0 flex-1 flex-col overflow-hidden"
              >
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
                  className="font-code min-h-0 flex-1 overflow-y-auto bg-[var(--bg-canvas)] py-2 text-[11.5px] leading-[1.62]"
                >
                  {parsedLogs.length === 0 ? (
                    <div className="flex h-full items-center justify-center text-[13px] text-[var(--text-muted)]">
                      Aucune ligne de log pour ce filtre.
                    </div>
                  ) : (
                    parsedLogs.map((entry) => {
                      const tagMatch = /^(\s*\[[^\]]+\])(.*)$/.exec(entry.text);
                      return (
                        <div
                          key={entry.index}
                          className={cn(
                            "flex items-baseline gap-3 px-4 py-[1.5px] transition-colors hover:bg-[var(--bg-hover)]/45",
                            entry.level === "ERROR" && "bg-[var(--status-fail-soft)]/35",
                            entry.level === "WARN" && "bg-[var(--status-warn-soft)]/20",
                            entry.isPass && "bg-[var(--status-pass-soft)]/20",
                            entry.isModule && "mt-2 border-t border-[var(--border)]/70 pt-2",
                          )}
                        >
                          <span className="font-mono-num w-9 shrink-0 select-none text-right text-[10.5px] text-[var(--text-muted)]/55">
                            {entry.index + 1}
                          </span>
                          <span
                            className={cn(
                              "min-w-0 flex-1 whitespace-pre-wrap break-words",
                              entry.level === "ERROR"
                                ? "text-[var(--status-fail)]"
                                : entry.level === "WARN"
                                  ? "text-[var(--status-warn)]"
                                  : entry.isPass
                                    ? "font-medium text-[var(--status-pass)]"
                                    : entry.isModule
                                      ? "font-semibold text-[var(--accent)]"
                                      : "text-[var(--text-secondary)]",
                            )}
                          >
                            {tagMatch ? (
                              <>
                                <span
                                  className={cn(
                                    "mr-1.5 rounded-[3px] px-1 py-0.5 text-[10.5px] font-semibold",
                                    entry.level === "ERROR"
                                      ? "bg-[var(--status-fail-soft)] text-[var(--status-fail)]"
                                      : entry.level === "WARN"
                                        ? "bg-[var(--status-warn-soft)] text-[var(--status-warn)]"
                                        : entry.isPass
                                          ? "bg-[var(--status-pass-soft)] text-[var(--status-pass)]"
                                          : "bg-[var(--accent-soft)] text-[var(--accent)]",
                                  )}
                                >
                                  {tagMatch[1].trim()}
                                </span>
                                {tagMatch[2]}
                              </>
                            ) : (
                              entry.text
                            )}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </motion.div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
