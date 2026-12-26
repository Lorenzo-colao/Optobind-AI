import { motion } from "framer-motion";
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
 * Connected vertical pipeline configuration rail mirroring LiveRunView's timeline
 * with live active-stage spine, sliding selection indicator, and Micro-Signal badges.
 */
export function PipelineDag({
  selectedStage,
  onSelectStage,
  stageEnabled,
  onToggleStage,
  errorsByStage,
}: PipelineDagProps) {
  const enabledCount = PIPELINE_STAGES.filter((s) => stageEnabled[s.id]).length;
  const coveragePct = Math.round((enabledCount / PIPELINE_STAGES.length) * 100);

  return (
    <aside className="flex h-full min-h-0 flex-col overflow-hidden border-r border-[var(--border)] bg-[var(--bg-subtle)]/40">
      {/* Rail Header + 2px Active Stage Coverage Bar */}
      <div className="shrink-0 border-b border-[var(--border)]">
        <div className="flex items-center justify-between gap-2 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="font-[var(--font-display)] text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
              Étapes du pipeline
            </h2>
          </div>
          <span className="font-mono-num rounded-[5px] border border-[var(--border)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
            {enabledCount}/{PIPELINE_STAGES.length}
          </span>
        </div>
        <div className="h-[2px] w-full bg-[var(--bg-track)]">
          <div
            className="h-full bg-gradient-to-r from-[#2563eb] to-[#34d399] transition-[width] duration-300"
            style={{ width: `${coveragePct}%` }}
          />
        </div>
      </div>

      {/* Connected Vertical Stage List */}
      <nav aria-label="Étapes du pipeline" className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        <button
          type="button"
          onClick={() => onSelectStage("all")}
          className={cn(
            "relative flex w-full cursor-pointer items-center gap-3 rounded-[9px] px-[12px] py-2 text-left text-[13px] transition-colors",
            selectedStage === "all"
              ? "font-semibold text-[var(--text-primary)]"
              : "font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/65 hover:text-[var(--text-primary)]",
          )}
        >
          {selectedStage === "all" && (
            <motion.span
              layoutId="pipeline-dag-active"
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="pointer-events-none absolute inset-0 rounded-[9px] bg-[var(--bg-pill-active)] shadow-[var(--shadow-pill-active)]"
            />
          )}
          <span
            className={cn(
              "relative z-10 flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-full text-[11px]",
              selectedStage === "all"
                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                : "bg-[var(--bg-subtle)] text-[var(--text-muted)]",
            )}
          >
            <Layers className="h-3 w-3" />
          </span>
          <span className="relative z-10 truncate">Vue complète</span>
        </button>

        <div className="my-2.5 h-px bg-[var(--border)]/70" />

        <div className="relative space-y-0.5">
          {PIPELINE_STAGES.map((stage, idx) => {
            const isSelected = selectedStage === stage.id;
            const enabled = stageEnabled[stage.id];
            const errCount = errorsByStage[stage.id] ?? 0;
            const hasToggle = Boolean(STAGE_TOGGLE_PATHS[stage.id]);
            const isLast = idx === PIPELINE_STAGES.length - 1;
            const nextEnabled = !isLast ? stageEnabled[PIPELINE_STAGES[idx + 1].id] : false;
            const activeSegment = enabled && nextEnabled;

            return (
              <div key={stage.id} className="relative">
                {/* Connected vertical pipeline spine aligned to 20px node centers (px-[12px] + 10px = 22.0px exact) */}
                {!isLast && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "pointer-events-none absolute top-1/2 h-[calc(100%+2px)] transition-colors duration-250",
                      activeSegment
                        ? "left-[21px] w-[2px] bg-[var(--accent)]/35"
                        : "left-[21.5px] w-0 border-l border-dashed border-[var(--border-strong)]/60 bg-transparent",
                    )}
                  />
                )}

                <div
                  className={cn(
                    "group relative flex items-center justify-between gap-2 rounded-[9px] px-[12px] py-2 transition-colors",
                    !isSelected &&
                      (enabled
                        ? "hover:bg-[var(--bg-hover)]/65"
                        : "opacity-45 hover:bg-[var(--bg-hover)]/50 hover:opacity-80"),
                  )}
                >
                  {isSelected && (
                    <motion.span
                      layoutId="pipeline-dag-active"
                      transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                      className="pointer-events-none absolute inset-0 rounded-[9px] bg-[var(--bg-pill-active)] shadow-[var(--shadow-pill-active)]"
                    />
                  )}

                  <button
                    type="button"
                    onClick={() => onSelectStage(stage.id)}
                    className="relative z-10 flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
                  >
                    <span
                      className={cn(
                        "font-mono-num relative z-10 inline-flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-full text-[10.5px] font-semibold transition-all",
                        errCount > 0
                          ? "bg-[var(--status-fail-soft)] text-[var(--status-fail)] ring-1 ring-[var(--status-fail)]/40"
                          : isSelected
                            ? "bg-[var(--accent-solid)] text-white shadow-[0_0_10px_rgba(96,165,250,0.45)]"
                            : enabled
                              ? "border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                              : "border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-muted)]",
                      )}
                    >
                      {idx + 1}
                    </span>

                    <span
                      className={cn(
                        "truncate text-[13px] leading-snug tracking-[-0.01em]",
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

                  <div className="relative z-10 flex shrink-0 items-center gap-2">
                    {errCount > 0 && (
                      <span
                        className="font-mono-num inline-flex items-center gap-1 rounded-[5px] border border-[var(--status-fail)]/30 bg-[var(--status-fail-soft)]/55 px-1.5 py-0.5 text-[10px] leading-none font-semibold text-[var(--status-fail)]"
                        title={`${errCount} erreur(s) de validation`}
                      >
                        <AlertCircle className="h-2.5 w-2.5" />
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
                      <span className="rounded-[5px] border border-[var(--border)] bg-[var(--bg-surface)]/80 px-1.5 py-0.5 text-[10px] leading-none font-medium text-[var(--text-muted)]">
                        Requis
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </nav>
    </aside>
  );
}
