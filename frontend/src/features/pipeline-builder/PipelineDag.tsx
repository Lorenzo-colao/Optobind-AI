import { AlertCircle, Layers } from "lucide-react";
import { PIPELINE_STAGES, type StageId } from "@/schemas/pipelineConfig";
import { Switch, cn } from "@/ui/design-system";
import { STAGE_TOGGLE_PATHS } from "./fieldCatalog";

export interface PipelineDagProps {
  selectedStage: StageId | "all";
  onSelectStage: (stage: StageId | "all") => void;
  stageEnabled: Record<StageId, boolean>;
  onToggleStage: (stage: StageId, enabled: boolean) => void;
  errorsByStage: Partial<Record<StageId, number>>;
}

/**
 * Calm, intuitive vertical pipeline configuration rail aligned with LiveRunView typography.
 */
export function PipelineDag({
  selectedStage,
  onSelectStage,
  stageEnabled,
  onToggleStage,
  errorsByStage,
}: PipelineDagProps) {
  const enabledCount = PIPELINE_STAGES.filter((s) => stageEnabled[s.id]).length;

  return (
    <aside className="flex h-full min-h-0 flex-col overflow-hidden border-r border-[var(--border)] bg-[var(--bg-subtle)]/40">
      {/* Rail Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-5 py-3.5">
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-[var(--accent)]" />
          <h2 className="font-[var(--font-display)] text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
            Étapes du pipeline
          </h2>
        </div>
        <span className="font-mono-num text-[12px] text-[var(--text-muted)]">
          {enabledCount}/{PIPELINE_STAGES.length}
        </span>
      </div>

      {/* Vertical stage list */}
      <nav aria-label="Étapes du pipeline" className="min-h-0 flex-1 overflow-y-auto px-3 py-3 space-y-0.5">
        <button
          type="button"
          onClick={() => onSelectStage("all")}
          className={cn(
            "flex w-full cursor-pointer items-center gap-3 rounded-[10px] px-3 py-2 text-left text-[13px] transition-colors",
            selectedStage === "all"
              ? "bg-[var(--bg-pill-active)] font-semibold text-[var(--text-primary)] shadow-[var(--shadow-pill-active)]"
              : "font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/65 hover:text-[var(--text-primary)]",
          )}
        >
          <span
            className={cn(
              "flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px]",
              selectedStage === "all"
                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                : "bg-[var(--bg-subtle)] text-[var(--text-muted)]",
            )}
          >
            <Layers className="h-3 w-3" />
          </span>
          <span className="truncate">Vue complète</span>
        </button>

        <div className="my-2 h-px bg-[var(--border)]/70" />

        {PIPELINE_STAGES.map((stage, idx) => {
          const isSelected = selectedStage === stage.id;
          const enabled = stageEnabled[stage.id];
          const errCount = errorsByStage[stage.id] ?? 0;
          const hasToggle = Boolean(STAGE_TOGGLE_PATHS[stage.id]);

          return (
            <div
              key={stage.id}
              className={cn(
                "group flex items-center justify-between gap-2 rounded-[10px] px-3 py-2 transition-colors",
                isSelected
                  ? "bg-[var(--bg-pill-active)] shadow-[var(--shadow-pill-active)]"
                  : !enabled
                    ? "opacity-45 hover:bg-[var(--bg-hover)]/50 hover:opacity-80"
                    : "hover:bg-[var(--bg-hover)]/65",
              )}
            >
              <button
                type="button"
                onClick={() => onSelectStage(stage.id)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
              >
                <span
                  className={cn(
                    "font-mono-num inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold transition-colors",
                    errCount > 0
                      ? "bg-[var(--status-fail-soft)] text-[var(--status-fail)]"
                      : isSelected
                        ? "bg-[var(--accent-solid)] text-white"
                        : enabled
                          ? "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                          : "border border-dashed border-[var(--border-strong)] text-[var(--text-muted)]",
                  )}
                >
                  {idx + 1}
                </span>

                <span
                  className={cn(
                    "truncate text-[13.5px] leading-snug tracking-[-0.01em]",
                    isSelected
                      ? "font-semibold text-[var(--text-primary)]"
                      : enabled
                        ? "font-medium text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]"
                        : "font-normal text-[var(--text-muted)]",
                  )}
                >
                  {stage.shortLabel}
                </span>
              </button>

              <div className="flex shrink-0 items-center gap-2">
                {errCount > 0 && (
                  <span
                    className="font-mono-num inline-flex items-center gap-0.5 rounded-full bg-[var(--status-fail-soft)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--status-fail)]"
                    title={`${errCount} erreur(s) de validation`}
                  >
                    <AlertCircle className="h-3 w-3" />
                    {errCount}
                  </span>
                )}
                {hasToggle ? (
                  <Switch
                    checked={enabled}
                    onCheckedChange={(v) => onToggleStage(stage.id, v)}
                    aria-label={`Activer ${stage.label}`}
                  />
                ) : (
                  <span className="text-[11px] text-[var(--text-muted)]/70">Requis</span>
                )}
              </div>
            </div>
          );
        })}
      </nav>
    </aside>
  );
}
