import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  ArrowDownToLine,
  Copy,
  Download,
  Play,
  RotateCw,
  Search,
  Square,
  Terminal,
} from "lucide-react";
import { api } from "@/api/client";
import type { ExecMode, JobStatus, LogLevel } from "@/api/types";
import type { PipelineConfig } from "@/schemas/pipelineConfig";
import { useStudioStore } from "@/store/useStudioStore";
import { Badge, Button, cn } from "@/ui/design-system";

export interface LiveConsoleProps {
  draftConfig: PipelineConfig;
  isValid: boolean;
  onJobStatusChange?: (status: JobStatus | null) => void;
}

const EXEC_MODES: Array<{ id: ExecMode; label: string }> = [
  { id: "colab", label: "Colab GPU" },
  { id: "local_wsl", label: "Local WSL2" },
  { id: "dry_run", label: "Dry-Run CPU" },
];

const LEVEL_FILTERS: Array<LogLevel | "ALL"> = ["ALL", "INFO", "WARN", "ERROR"];
const SPRING = { type: "spring" as const, stiffness: 420, damping: 34, mass: 0.9 };

function classifyLogLevel(line: string): LogLevel {
  const up = line.toUpperCase();
  if (up.includes("ERROR") || up.includes("EXCEPTION") || up.includes("TRACEBACK") || up.includes("FAIL")) {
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

export function LiveConsole({
  draftConfig,
  isValid,
  onJobStatusChange,
}: LiveConsoleProps) {
  const mockMode = useStudioStore((s) => s.mockMode);
  const activeJobId = useStudioStore((s) => s.activeJobId);
  const setActiveJobId = useStudioStore((s) => s.setActiveJobId);

  const [execMode, setExecMode] = useState<ExecMode>(mockMode ? "dry_run" : "colab");
  const [runIdInput, setRunIdInput] = useState("");
  const [jobStatus, setJobStatus] = useState<JobStatus | null>(null);
  const [levelFilter, setLevelFilter] = useState<LogLevel | "ALL">("ALL");
  const [logSearch, setLogSearch] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const logScrollRef = useRef<HTMLDivElement | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  const subscribeToJob = (runId: string) => {
    unsubscribeRef.current?.();
    unsubscribeRef.current = api.subscribeJobStream(
      runId,
      (st) => {
        setJobStatus(st);
        onJobStatusChange?.(st);
      },
      (finalSt) => {
        setJobStatus(finalSt);
        onJobStatusChange?.(finalSt);
      },
      (err) => {
        setLaunchError(err.message);
      },
    );
  };

  useEffect(() => {
    if (activeJobId && !jobStatus) {
      subscribeToJob(activeJobId);
    }
    return () => {
      unsubscribeRef.current?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (autoScroll && logScrollRef.current) {
      logScrollRef.current.scrollTop = logScrollRef.current.scrollHeight;
    }
  }, [jobStatus?.logs, autoScroll]);

  const isRunning =
    jobStatus?.status === "running" ||
    jobStatus?.status === "starting" ||
    jobStatus?.status === "queued";

  const handleLaunch = async () => {
    setLaunchError(null);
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
      setActiveJobId(res.run_id);
      setRunIdInput(res.run_id);
      subscribeToJob(res.run_id);
    } catch (err) {
      setLaunchError(err instanceof Error ? err.message : String(err));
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
    try {
      const res = await api.rerunStage(activeJobId, draftConfig);
      setActiveJobId(res.run_id);
      setRunIdInput(res.run_id);
      subscribeToJob(res.run_id);
    } catch (err) {
      setLaunchError(err instanceof Error ? err.message : String(err));
    }
  };

  const parsedLogs = useMemo(() => {
    const raw = jobStatus?.logs ?? [];
    return raw.map((line, index) => ({
      index,
      level: classifyLogLevel(line),
      text: line,
    }));
  }, [jobStatus?.logs]);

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
    <section className="flex h-[268px] shrink-0 flex-col border-t border-[var(--border)] bg-[var(--bg-surface)]">
      {/* Execution toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
            <Terminal className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            Console SSE
          </div>

          {/* Mode switcher */}
          <div className="flex rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5">
            {EXEC_MODES.map((m) => {
              const active = execMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setExecMode(m.id)}
                  className={cn(
                    "relative cursor-pointer rounded-[5px] px-2 py-0.5 text-[11px] font-medium transition-colors",
                    active ? "text-[var(--text-primary)]" : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]",
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId="exec-mode-pill"
                      transition={SPRING}
                      className="absolute inset-0 rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-surface)]"
                    />
                  )}
                  <span className="relative z-10">{m.label}</span>
                </button>
              );
            })}
          </div>

          {mockMode && (
            <Badge tone="warn">Mode Démo : routage simulé auto</Badge>
          )}

          <input
            type="text"
            value={runIdInput}
            onChange={(e) => setRunIdInput(e.target.value)}
            placeholder="run_id (auto)"
            className="font-mono-num h-7 w-40 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-1.5">
          {!isRunning ? (
            <Button
              variant="primary"
              size="sm"
              disabled={!isValid}
              onClick={handleLaunch}
              title={!isValid ? "Corrigez les erreurs Zod avant de lancer" : undefined}
            >
              <Play className="h-3.5 w-3.5" />
              Lancer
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
        </div>
      </div>

      {/* Live progress bar & telemetry readout */}
      <div className="flex flex-wrap items-center gap-4 border-b border-[var(--border)] bg-[var(--bg-subtle)]/50 px-4 py-1.5 text-[11px]">
        <div className="flex min-w-[200px] flex-1 items-center gap-2.5">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--bg-hover)]">
            <motion.div
              initial={{ scaleX: 0 }}
              animate={{ scaleX: Math.min(1, Math.max(0, (jobStatus?.progress_pct ?? 0) / 100)) }}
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
          <span className="font-mono-num w-10 text-right font-semibold text-[var(--text-primary)]">
            {Math.round(jobStatus?.progress_pct ?? 0)}%
          </span>
        </div>

        <div className="font-mono-num flex flex-wrap items-center gap-3 text-[var(--text-secondary)]">
          <span>
            Étape :{" "}
            <strong className="text-[var(--text-primary)]">
              {jobStatus?.stage ?? "idle"}
            </strong>
          </span>
          <span>Écoulé : {formatDuration(jobStatus?.elapsed_sec)}</span>
          <span>ETA : {formatDuration(jobStatus?.eta_sec)}</span>
          <span>
            VRAM :{" "}
            {vramTotal > 0
              ? `${(vramUsed / 1024).toFixed(1)} / ${(vramTotal / 1024).toFixed(1)} Go`
              : "—"}
          </span>
        </div>
      </div>

      {/* Log filter bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-1.5">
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
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={logSearch}
              onChange={(e) => setLogSearch(e.target.value)}
              placeholder="Rechercher..."
              className="h-6 w-40 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] pl-6 pr-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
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
              : "Aucun log actif. Cliquez sur « Lancer » pour démarrer le flux SSE."}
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
    </section>
  );
}
