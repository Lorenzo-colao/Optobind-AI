import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Loader2,
  Maximize2,
  Minimize2,
  Play,
  RotateCw,
  Search,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { api } from "@/api/client";
import type { ExecMode, JobStatus, LogLevel } from "@/api/types";
import type { PipelineConfig } from "@/schemas/pipelineConfig";
import { useStudioStore } from "@/store/useStudioStore";
import { Badge, Button, cn } from "@/ui/design-system";

export interface LiveConsoleProps {
  draftConfig: PipelineConfig;
  isValid: boolean;
  collapsed?: boolean;
  expanded?: boolean;
  onToggleCollapse?: () => void;
  onToggleExpand?: () => void;
  onJobStatusChange?: (status: JobStatus | null) => void;
}

const EXEC_MODES: Array<{ id: ExecMode; label: string }> = [
  { id: "colab", label: "Colab" },
  { id: "local_wsl", label: "Local" },
  { id: "dry_run", label: "Dry-Run" },
];

const LEVEL_FILTERS: Array<LogLevel | "ALL"> = ["ALL", "INFO", "WARN", "ERROR"];
const SPRING = { type: "spring" as const, stiffness: 420, damping: 34, mass: 0.9 };

function classifyLogLevel(line: string): LogLevel {
  const up = line.toUpperCase();
  if (up.includes("ERROR") || up.includes("EXCEPTION") || up.includes("TRACEBACK")) {
    return "ERROR";
  }
  if (up.includes("WARN")) return "WARN";
  if (up.includes("DEBUG")) return "DEBUG";
  return "INFO";
}

function formatDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "—";
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}m ${String(r).padStart(2, "0")}s`;
}

function parseLiveMetricsFromLogs(logs: string[]) {
  let bestPlddt: number | null = null;
  let bestSwitch: number | null = null;
  let bestBindProb: number | null = null;
  let passCount = 0;
  let validatedCount = 0;

  for (const line of logs) {
    const plddtMatch = /pLDDT\s*=\s*(\d+(?:\.\d+)?)/i.exec(line);
    if (plddtMatch) {
      const v = Number(plddtMatch[1]);
      if (Number.isFinite(v) && v <= 100) {
        validatedCount++;
        if (bestPlddt === null || v > bestPlddt) bestPlddt = v;
      }
      if (line.includes("PASS") && !line.includes("FAIL")) passCount++;
    }
    const swMatch = /Switch\s*=\s*(\d+(?:\.\d+)?)/i.exec(line);
    if (swMatch) {
      const v = Number(swMatch[1]);
      if (Number.isFinite(v) && (bestSwitch === null || v > bestSwitch)) bestSwitch = v;
    }
    const pbMatch = /P\(bind\)\s*=\s*(\d+(?:\.\d+)?)/i.exec(line);
    if (pbMatch) {
      const v = Number(pbMatch[1]);
      if (Number.isFinite(v) && (bestBindProb === null || v > bestBindProb)) bestBindProb = v;
    }
  }
  return { bestPlddt, bestSwitch, bestBindProb, passCount, validatedCount };
}

export function LiveConsole({
  draftConfig,
  isValid,
  collapsed = false,
  expanded = false,
  onToggleCollapse,
  onToggleExpand,
  onJobStatusChange,
}: LiveConsoleProps) {
  const mockMode = useStudioStore((s) => s.mockMode);
  const activeJobId = useStudioStore((s) => s.activeJobId);
  const jobStatus = useStudioStore((s) => s.liveJobStatus);
  const setActiveJobId = useStudioStore((s) => s.setActiveJobId);
  const setActiveJobMeta = useStudioStore((s) => s.setActiveJobMeta);
  const setLiveJobStatus = useStudioStore((s) => s.setLiveJobStatus);
  const setLiveJobError = useStudioStore((s) => s.setLiveJobError);
  const setCurrentRunId = useStudioStore((s) => s.setCurrentRunId);
  const setActiveView = useStudioStore((s) => s.setActiveView);
  const setColabModalOpen = useStudioStore((s) => s.setColabModalOpen);

  const [execMode, setExecMode] = useState<ExecMode>(mockMode ? "dry_run" : "colab");
  const [runIdInput, setRunIdInput] = useState("");
  const [levelFilter, setLevelFilter] = useState<LogLevel | "ALL">("ALL");
  const [logSearch, setLogSearch] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);
  const [copied, setCopied] = useState(false);

  const logScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    onJobStatusChange?.(jobStatus);
  }, [jobStatus, onJobStatusChange]);

  useEffect(() => {
    if (autoScroll && !collapsed && logScrollRef.current) {
      logScrollRef.current.scrollTop = logScrollRef.current.scrollHeight;
    }
  }, [jobStatus?.logs, autoScroll, collapsed]);

  const isRunning =
    jobStatus?.status === "running" ||
    jobStatus?.status === "starting" ||
    jobStatus?.status === "queued";

  const handleLaunch = async () => {
    setLaunchError(null);
    setLiveJobError(null);
    setLaunching(true);
    const chosenId =
      runIdInput.trim() ||
      `camp_${new Date().toISOString().slice(11, 19).replace(/:/g, "")}`;
    try {
      const res = await api.startJob({
        run_id: chosenId,
        execution_mode: execMode,
        config: draftConfig,
        target: draftConfig.inputs.target,
        ligand: draftConfig.inputs.ligand,
      });
      setActiveJobMeta({
        runId: res.run_id,
        execMode,
        target: draftConfig.inputs.target,
        ligand: draftConfig.inputs.ligand,
        config: structuredClone(draftConfig),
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
        logs: [`[INFO] Lancement de la campagne ${res.run_id}…`],
        next_offset: 0,
      });
      setActiveJobId(res.run_id);
      setRunIdInput(res.run_id);
      // Open the dedicated live-run monitor tab in the sidebar automatically
      setActiveView("live-run");
    } catch (err) {
      setLaunchError(err instanceof Error ? err.message : String(err));
    } finally {
      setLaunching(false);
    }
  };

  const handleCancel = async () => {
    if (!activeJobId) return;
    try {
      await api.cancelJob(activeJobId);
    } catch (err) {
      setLaunchError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRerun = async () => {
    if (!activeJobId) {
      handleLaunch();
      return;
    }
    setLaunchError(null);
    setLiveJobError(null);
    try {
      const res = await api.rerunStage(activeJobId, draftConfig);
      setActiveJobMeta({
        runId: res.run_id,
        execMode,
        target: draftConfig.inputs.target,
        ligand: draftConfig.inputs.ligand,
        config: structuredClone(draftConfig),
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
        logs: [`[INFO] Lancement de la campagne ${res.run_id}…`],
        next_offset: 0,
      });
      setActiveJobId(res.run_id);
      setRunIdInput(res.run_id);
      setActiveView("live-run");
    } catch (err) {
      setLaunchError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleOpenInExplorer = () => {
    if (!activeJobId) return;
    setCurrentRunId(activeJobId);
    setActiveView("analytics");
  };

  const parsedLogs = useMemo(() => {
    const raw = jobStatus?.logs ?? [];
    return raw.map((line, index) => ({
      index,
      level: classifyLogLevel(line),
      isModule: /MODULE\s+\d|===|──/i.test(line),
      isPass: /\bPASS\b/.test(line) && !/\bFAIL\b/.test(line),
      text: line,
    }));
  }, [jobStatus?.logs]);

  const liveMetrics = useMemo(
    () => parseLiveMetricsFromLogs(jobStatus?.logs ?? []),
    [jobStatus?.logs],
  );

  const filteredLogs = useMemo(() => {
    const needle = logSearch.trim().toLowerCase();
    return parsedLogs.filter((entry) => {
      if (levelFilter !== "ALL" && entry.level !== levelFilter) return false;
      if (needle && !entry.text.toLowerCase().includes(needle)) return false;
      return true;
    });
  }, [parsedLogs, levelFilter, logSearch]);

  const handleCopyLogs = async () => {
    const text = filteredLogs.map((l) => l.text).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* ignore */
    }
  };

  const handleDownloadLogs = () => {
    const text = (jobStatus?.logs ?? []).join("\n");
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${activeJobId || "optobind"}.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const vramUsed = jobStatus?.vram_used_mb ?? 0;
  const vramTotal = jobStatus?.vram_total_mb ?? 0;

  return (
    <section
      className={cn(
        "flex flex-col bg-[var(--bg-surface)]",
        collapsed ? "shrink-0" : "h-full min-h-0",
      )}
    >
      {/* Execution & Launch Dock Toolbar (single crisp horizontal row) */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleCollapse}
            className="flex cursor-pointer items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent)]"
          >
            <Terminal className="h-4 w-4 text-[var(--accent)]" />
            <span>Console</span>
            {onToggleCollapse &&
              (collapsed ? (
                <ChevronUp className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              ))}
          </button>

          {/* Mode switcher */}
          <div className="flex rounded-[9px] bg-[var(--bg-subtle)] p-0.5">
            {EXEC_MODES.map((m) => {
              const active = execMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setExecMode(m.id)}
                  className={cn(
                    "relative cursor-pointer rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                    active
                      ? "text-[var(--accent)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId="exec-mode-pill"
                      transition={SPRING}
                      className="absolute inset-0 rounded-[6px] bg-[var(--bg-surface)] shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
                    />
                  )}
                  <span className="relative z-10">{m.label}</span>
                </button>
              );
            })}
          </div>

          {mockMode && <Badge tone="warn">Démo</Badge>}

          <input
            type="text"
            value={runIdInput}
            onChange={(e) => setRunIdInput(e.target.value)}
            placeholder="Nom du run (auto)"
            className="font-mono-num h-8 w-36 rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:bg-[var(--bg-surface)] focus:outline-none"
          />

          {collapsed && jobStatus && (
            <Badge tone={jobStatus.status === "completed" ? "pass" : isRunning ? "accent" : "neutral"} mono>
              {jobStatus.stage} · {Math.round(jobStatus.progress_pct)}%
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {activeJobId && (
            <Button variant="secondary" size="sm" onClick={() => setActiveView("live-run")}>
              <span>Suivre en direct</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          )}
          {jobStatus?.status === "completed" && activeJobId && (
            <Button variant="secondary" size="sm" onClick={handleOpenInExplorer}>
              <span>Ouvrir dans l’Explorateur</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          )}

          {!isRunning ? (
            <Button
              variant="primary"
              size="sm"
              disabled={!isValid || launching}
              onClick={handleLaunch}
              title={!isValid ? "Corrigez les erreurs de configuration avant de lancer" : undefined}
            >
              {launching ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              {launching ? "Lancement…" : "Lancer"}
            </Button>
          ) : (
            <Button variant="danger" size="sm" onClick={handleCancel}>
              <Square className="h-3 w-3" />
              Annuler
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            disabled={isRunning || !activeJobId}
            onClick={handleRerun}
            title="Relancer depuis la configuration courante"
          >
            <RotateCw className="h-3.5 w-3.5" />
            Relancer
          </Button>
          {onToggleExpand && !collapsed && (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={onToggleExpand}
              title={expanded ? "Revenir à la vue partagée" : "Agrandir la console"}
              aria-label={expanded ? "Réduire la console" : "Agrandir la console"}
            >
              {expanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </Button>
          )}
        </div>
      </div>

      {/* Always-visible launch error banner (even when console dock is collapsed!) */}
      {launchError && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--status-fail)]/30 bg-[var(--status-fail-soft)] px-4 py-2 text-[12px] text-[var(--status-fail)]">
          <div className="flex min-w-0 items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span className="truncate font-medium" title={launchError}>
              {launchError}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {/colab/i.test(launchError) && (
              <Button
                variant="secondary"
                size="sm"
                className="h-6 px-2.5 text-[11px]"
                onClick={() => setColabModalOpen(true)}
              >
                Configurer Colab
              </Button>
            )}
            <button
              type="button"
              onClick={() => setLaunchError(null)}
              aria-label="Fermer l’erreur"
              className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] text-[var(--status-fail)] hover:bg-[var(--status-fail)]/15"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {!collapsed && (
        <>
          {/* Live progress bar, GPU telemetry & parsed scientific metrics */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-b border-[var(--border)] bg-[var(--bg-subtle)]/50 px-5 py-2 text-[11.5px]">
            <div className="flex min-w-[180px] max-w-[320px] flex-1 items-center gap-2.5">
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--bg-hover)]">
                <motion.div
                  initial={{ scaleX: 0 }}
                  animate={{
                    scaleX: Math.min(1, Math.max(0, (jobStatus?.progress_pct ?? 0) / 100)),
                  }}
                  transition={{ duration: 0.25 }}
                  style={{ transformOrigin: "left" }}
                  className={cn(
                    "h-full w-full rounded-full",
                    jobStatus?.status === "failed"
                      ? "bg-[var(--status-fail)]"
                      : jobStatus?.status === "completed"
                        ? "bg-[var(--status-pass)]"
                        : "bg-[var(--accent)]",
                  )}
                />
              </div>
              <span className="font-mono-num w-9 text-right font-semibold text-[var(--text-primary)]">
                {Math.round(jobStatus?.progress_pct ?? 0)}%
              </span>
            </div>

            <div className="font-mono-num flex flex-wrap items-center gap-3 text-[var(--text-secondary)]">
              <span>
                Étape : <strong className="text-[var(--text-primary)]">{jobStatus?.stage ?? "idle"}</strong>
              </span>
              <span>Écoulé : {formatDuration(jobStatus?.elapsed_sec)}</span>
              {liveMetrics.bestPlddt !== null && (
                <span>
                  Max pLDDT :{" "}
                  <strong className="text-[var(--accent)]">{liveMetrics.bestPlddt.toFixed(1)}</strong>
                </span>
              )}
              {liveMetrics.bestSwitch !== null && (
                <span>
                  Max Switch :{" "}
                  <strong className="text-[var(--status-pass)]">
                    {liveMetrics.bestSwitch.toFixed(1)}
                  </strong>
                </span>
              )}
              {liveMetrics.bestBindProb !== null && (
                <span>
                  Max P(bind) :{" "}
                  <strong className="text-[var(--text-primary)]">
                    {liveMetrics.bestBindProb.toFixed(2)}
                  </strong>
                </span>
              )}
              {liveMetrics.passCount > 0 && (
                <Badge tone="pass" mono>
                  {liveMetrics.passCount} PASS
                </Badge>
              )}
              <span>
                VRAM :{" "}
                {vramTotal > 0
                  ? `${(vramUsed / 1024).toFixed(1)} / ${(vramTotal / 1024).toFixed(1)} Go`
                  : "—"}
              </span>
            </div>
          </div>

          {/* Log filter bar */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-1">
            <div className="flex items-center gap-1">
              {LEVEL_FILTERS.map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setLevelFilter(lvl)}
                  className={cn(
                    "cursor-pointer rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors",
                    levelFilter === lvl
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "border-[var(--border)] bg-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]",
                  )}
                >
                  {lvl}
                </button>
              ))}
              <div className="relative ml-2">
                <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  placeholder="Filtrer les logs…"
                  className="h-6 w-48 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] pr-2 pl-6 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <Button
                variant={autoScroll ? "secondary" : "ghost"}
                size="sm"
                className="h-6 px-2 text-[11px]"
                onClick={() => setAutoScroll((v) => !v)}
              >
                <ArrowDownToLine className="h-3 w-3" />
                Auto-scroll
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-[11px]"
                onClick={handleCopyLogs}
                disabled={filteredLogs.length === 0}
              >
                <Copy className="h-3 w-3" />
                {copied ? "Copié" : "Copier"}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-[11px]"
                onClick={handleDownloadLogs}
                disabled={!jobStatus?.logs?.length}
              >
                <Download className="h-3 w-3" />
                .log
              </Button>
            </div>
          </div>

          {/* Log stream viewport */}
          <div
            ref={logScrollRef}
            className="font-mono-num min-h-0 flex-1 overflow-y-auto bg-[var(--bg-canvas)] px-4 py-2 text-[11.5px] leading-relaxed"
          >
            {launchError && (
              <div className="mb-1 text-[var(--status-fail)]">[ERROR] {launchError}</div>
            )}
            {filteredLogs.length === 0 ? (
              <div className="flex h-full items-center justify-center text-[12px] text-[var(--text-muted)]">
                {jobStatus?.logs?.length
                  ? "Aucune ligne ne correspond au filtre actif."
                  : "Prêt à exécuter. Sélectionnez un mode (Colab GPU / Local WSL2 / Dry-Run) puis cliquez sur « Lancer »."}
              </div>
            ) : (
              filteredLogs.map((entry) => (
                <div
                  key={entry.index}
                  className={cn(
                    "whitespace-pre-wrap break-all",
                    entry.level === "ERROR"
                      ? "text-[var(--status-fail)]"
                      : entry.level === "WARN"
                        ? "text-[var(--status-warn)]"
                        : entry.isPass
                          ? "font-medium text-[var(--status-pass)]"
                          : entry.isModule
                            ? "font-semibold text-[var(--accent)]"
                            : entry.level === "DEBUG"
                              ? "text-[var(--text-muted)]"
                              : "text-[var(--text-secondary)]",
                  )}
                >
                  {entry.text}
                </div>
              ))
            )}
          </div>
        </>
      )}
    </section>
  );
}
