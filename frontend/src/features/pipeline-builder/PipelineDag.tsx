import { motion } from "framer-motion";
import { AlertCircle, Check, ChevronRight, Layers } from "lucide-react";
import { PIPELINE_STAGES, type StageId } from "@/schemas/pipelineConfig";
import type { JobStatus } from "@/api/types";
import { Badge, Switch, cn } from "@/ui/design-system";
import { STAGE_TOGGLE_PATHS } from "./fieldCatalog";

export interface PipelineDagProps {
  selectedStage: StageId | "all";
  onSelectStage: (stage: StageId | "all") => void;
  stageEnabled: Record<StageId, boolean>;
  onToggleStage: (stage: StageId, enabled: boolean) => void;
  errorsByStage: Partial<Record<StageId, number>>;
  activeJobStatus?: JobStatus | null;
}

const SPRING = { type: "spring" as const, stiffness: 420, damping: 34, mass: 0.9 };

export function PipelineDag({
  selectedStage,
  onSelectStage,
  stageEnabled,
  onToggleStage,
  errorsByStage,
  activeJobStatus,
}: PipelineDagProps) {
  const isJobRunning =
    activeJobStatus?.status === "running" ||
    activeJobStatus?.status === "starting" ||
    activeJobStatus?.status === "queued";
  const currentJobStage = activeJobStatus?.stage;
  const activeIdx = PIPELINE_STAGES.findIndex((s) => s.id === currentJobStage);
  const completedAll = activeJobStatus?.status === "completed";

  const enabledCount = PIPELINE_STAGES.filter((s) => stageEnabled[s.id]).length;

  return (
    <section className="shrink-0 border-b border-[var(--border)] bg-[var(--bg-surface)] px-4 py-3">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-[12px] font-semibold text-[var(--text-primary)]">
            Pipeline DAG (11 étapes)
          </span>
          <Badge mono>{enabledCount} / 11 actives</Badge>
          {isJobRunning && currentJobStage && (
            <Badge tone="accent" mono>
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
              {currentJobStage} · {Math.round(activeJobStatus.progress_pct)}%
            </Badge>
          )}
        </div>

        <button
          type="button"
          onClick={() => onSelectStage("all")}
          className={cn(
            "relative inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors",
            selectedStage === "all"
              ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
              : "border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]",
          )}
        >
          <Layers className="h-3 w-3" />
          Toutes les étapes
        </button>
      </div>

      {/* Horizontal scrollable 11-node DAG */}
      <div className="overflow-x-auto pb-1">
        <div className="flex min-w-max items-stretch gap-1">
          {PIPELINE_STAGES.map((stage, idx) => {
            const isSelected = selectedStage === stage.id;
            const enabled = stageEnabled[stage.id];
            const errCount = errorsByStage[stage.id] ?? 0;
            const isLiveActive = isJobRunning && currentJobStage === stage.id;
            const isLiveDone =
              completedAll || (isJobRunning && activeIdx >= 0 && idx < activeIdx && enabled);
            const hasToggle = Boolean(STAGE_TOGGLE_PATHS[stage.id]);

            return (
              <div key={stage.id} className="flex items-center">
                <div
                  className={cn(
                    "relative flex w-[134px] flex-col justify-between rounded-[var(--radius-sm)] border p-2 transition-colors",
                    isSelected
                      ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                      : isLiveActive
                        ? "border-[var(--accent)] bg-[var(--bg-subtle)]"
                        : errCount > 0
                          ? "border-[var(--status-fail)]/60 bg-[var(--status-fail-soft)]/50"
                          : enabled
                            ? "border-[var(--border)] bg-[var(--bg-subtle)] hover:border-[var(--border-strong)]"
                            : "border-dashed border-[var(--border)] bg-[var(--bg-canvas)] opacity-60 hover:opacity-90",
                  )}
                >
                  {isSelected && (
                    <motion.span
                      layoutId="dag-selected-ring"
                      transition={SPRING}
                      className="pointer-events-none absolute inset-0 rounded-[var(--radius-sm)] ring-1 ring-[var(--accent)]"
                    />
                  )}

                  {/* Animated conduit pulse on active stage */}
                  {isLiveActive && (
                    <motion.div
                      initial={{ opacity: 0.3, scaleX: 0.15 }}
                      animate={{ opacity: [0.4, 1, 0.4], scaleX: [0.2, 1, 0.2] }}
                      transition={{ duration: 1.6, repeat: Infinity, ease: "easeInOut" }}
                      style={{ transformOrigin: "left" }}
                      className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] rounded-b-[var(--radius-sm)] bg-[var(--accent)]"
                    />
                  )}

                  <div className="flex items-center justify-between gap-1">
                    <button
                      type="button"
                      onClick={() => onSelectStage(stage.id)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                    >
                      <span
                        className={cn(
                          "font-mono-num inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold",
                          isLiveDone
                            ? "bg-[var(--status-pass)] text-white"
                            : isLiveActive
                              ? "bg-[var(--accent)] text-white"
                              : "bg-[var(--bg-hover)] text-[var(--text-secondary)]",
                        )}
                      >
                        {isLiveDone ? <Check className="h-2.5 w-2.5" /> : idx + 1}
                      </span>
                      <span className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                        {stage.shortLabel}
                      </span>
                    </button>

                    {errCount > 0 && (
                      <span
                        className="font-mono-num inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--status-fail)] px-1.5 text-[10px] font-semibold text-white"
                        title={`${errCount} erreur(s) de validation`}
                      >
                        <AlertCircle className="h-2.5 w-2.5" />
                        {errCount}
                      </span>
                    )}
                  </div>

                  <div className="mt-1.5 flex items-center justify-between gap-1">
                    <button
                      type="button"
                      onClick={() => onSelectStage(stage.id)}
                      className="truncate text-left text-[10.5px] text-[var(--text-muted)] cursor-pointer"
                    >
                      {stage.optional ? (enabled ? "Activée" : "Ignorée") : "Requise"}
                    </button>

                    {hasToggle && (
                      <Switch
                        checked={enabled}
                        onCheckedChange={(v) => onToggleStage(stage.id, v)}
                        aria-label={`Basculer ${stage.label}`}
                      />
                    )}
                  </div>
                </div>

                {idx < PIPELINE_STAGES.length - 1 && (
                  <div className="relative flex w-4 shrink-0 items-center justify-center">
                    <ChevronRight
                      className={cn(
                        "h-3.5 w-3.5 transition-colors",
                        isLiveDone
                          ? "text-[var(--status-pass)]"
                          : isLiveActive
                            ? "animate-pulse text-[var(--accent)]"
                            : "text-[var(--border-strong)]",
                      )}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
