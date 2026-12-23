import { motion } from "framer-motion";
import { AlertCircle, Check, Layers } from "lucide-react";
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

/**
 * Clean vertical 11-step Pipeline Stepper Bento Card (replaces the cramped horizontal scrolling DAG).
 */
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
    <aside className="bento-card flex h-full min-h-0 flex-col overflow-hidden">
      {/* Stepper Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-3">
        <h2 className="text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
          Étapes du pipeline
        </h2>
        <Badge tone="neutral" mono>
          {enabledCount}/11
        </Badge>
      </div>

      {/* Live job badge when running */}
      {isJobRunning && currentJobStage && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--accent-soft)] px-4 py-1.5 text-[11.5px]">
          <span className="inline-flex items-center gap-2 font-medium text-[var(--accent)]">
            <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--accent)]" />
            En cours : {currentJobStage}
          </span>
          <span className="font-mono-num font-semibold text-[var(--accent)]">
            {Math.round(activeJobStatus.progress_pct)}%
          </span>
        </div>
      )}

      {/* Vertical stage list — fits all 11 stages cleanly on desktop without clipping */}
      <nav aria-label="Étapes du pipeline" className="min-h-0 flex-1 overflow-y-auto p-2 space-y-0.5">
        {/* All stages quick item */}
        <button
          type="button"
          onClick={() => onSelectStage("all")}
          className={cn(
            "relative flex w-full cursor-pointer items-center justify-between rounded-[9px] px-2.5 py-1.5 text-left text-[12.5px] font-medium transition-colors",
            selectedStage === "all"
              ? "text-[var(--accent)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
          )}
        >
          {selectedStage === "all" && (
            <motion.span
              layoutId="pipeline-step-active"
              transition={SPRING}
              className="pointer-events-none absolute inset-0 rounded-[9px] bg-[var(--accent-soft)]"
            />
          )}
          <span className="relative z-10 inline-flex items-center gap-2.5">
            <span
              className={cn(
                "flex h-5 w-5 items-center justify-center rounded-[6px]",
                selectedStage === "all"
                  ? "bg-[var(--accent-solid)] text-white"
                  : "bg-[var(--bg-subtle)] text-[var(--text-muted)]",
              )}
            >
              <Layers className="h-3 w-3" />
            </span>
            <span>Toutes les étapes</span>
          </span>
        </button>

        <div className="my-1 h-px bg-[var(--border)]" />

        {PIPELINE_STAGES.map((stage, idx) => {
          const isSelected = selectedStage === stage.id;
          const enabled = stageEnabled[stage.id];
          const errCount = errorsByStage[stage.id] ?? 0;
          const isLiveActive = isJobRunning && currentJobStage === stage.id;
          const isLiveDone =
            completedAll || (isJobRunning && activeIdx >= 0 && idx < activeIdx && enabled);
          const hasToggle = Boolean(STAGE_TOGGLE_PATHS[stage.id]);

          return (
            <div
              key={stage.id}
              className={cn(
                "relative flex items-center justify-between gap-2 rounded-[9px] px-2.5 py-1.5 transition-colors",
                isSelected
                  ? "text-[var(--accent)]"
                  : !enabled
                    ? "opacity-50 hover:bg-[var(--bg-hover)]/60 hover:opacity-85"
                    : "hover:bg-[var(--bg-hover)]",
              )}
            >
              {isSelected && (
                <motion.span
                  layoutId="pipeline-step-active"
                  transition={SPRING}
                  className="pointer-events-none absolute inset-0 rounded-[9px] bg-[var(--accent-soft)]"
                />
              )}

              <button
                type="button"
                onClick={() => onSelectStage(stage.id)}
                className="relative z-10 flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
              >
                <span
                  className={cn(
                    "font-mono-num inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[6px] text-[10.5px] font-semibold transition-colors",
                    isLiveDone
                      ? "bg-[var(--status-pass)] text-white"
                      : isLiveActive || isSelected
                        ? "bg-[var(--accent-solid)] text-white"
                        : errCount > 0
                          ? "bg-[var(--status-fail-soft)] text-[var(--status-fail)]"
                          : "bg-[var(--bg-subtle)] text-[var(--text-muted)]",
                  )}
                >
                  {isLiveDone ? <Check className="h-3 w-3" /> : idx + 1}
                </span>

                <span
                  className={cn(
                    "truncate text-[12.5px] font-medium leading-tight",
                    isSelected ? "text-[var(--accent)]" : "text-[var(--text-primary)]",
                  )}
                >
                  {stage.shortLabel}
                </span>
              </button>

              <div className="relative z-10 flex shrink-0 items-center gap-1.5">
                {errCount > 0 && (
                  <span
                    className="font-mono-num inline-flex items-center gap-0.5 rounded-full bg-[var(--status-fail)] px-1.5 py-0.5 text-[10px] font-semibold text-white"
                    title={`${errCount} erreur(s) de validation`}
                  >
                    <AlertCircle className="h-2.5 w-2.5" />
                    {errCount}
                  </span>
                )}
                {hasToggle && (
                  <Switch
                    checked={enabled}
                    onCheckedChange={(v) => onToggleStage(stage.id, v)}
                    aria-label={`Activer ${stage.label}`}
                  />
                )}
              </div>
            </div>
          );
        })}
      </nav>
    </aside>
  );
}
