import { useMemo, useState } from "react";
import {
  Controller,
  get,
  type UseFormReturn,
} from "react-hook-form";
import {
  AlertCircle,
  RotateCcw,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import type { LigandFileInfo, TargetFileInfo } from "@/api/types";
import {
  DEFAULT_COMPOSITE_WEIGHTS,
  DEFAULT_MD_WEIGHTS,
  PIPELINE_STAGES,
  type CompositeScoringWeights,
  type MDScoringWeights,
  type PipelineConfig,
  type StageId,
} from "@/schemas/pipelineConfig";
import { Badge, Button, InfoTooltip, Slider, Switch, cn } from "@/ui/design-system";
import {
  COMPOSITE_WEIGHT_FIELDS,
  MD_WEIGHT_FIELDS,
  PARAMETER_FIELDS,
  type ParameterFieldDef,
} from "./fieldCatalog";

export interface ParameterPanelProps {
  form: UseFormReturn<PipelineConfig>;
  selectedStage: StageId | "all";
  targets: TargetFileInfo[];
  ligands: LigandFileInfo[];
  errorsByStage: Partial<Record<StageId, number>>;
}

function getFieldError(form: UseFormReturn<PipelineConfig>, path: string): string | undefined {
  const err = get(form.formState.errors, path) as { message?: string } | undefined;
  return err?.message;
}

function FieldRow({
  def,
  form,
  targets,
  ligands,
}: {
  def: ParameterFieldDef;
  form: UseFormReturn<PipelineConfig>;
  targets: TargetFileInfo[];
  ligands: LigandFileInfo[];
}) {
  const error = getFieldError(form, def.path);

  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 rounded-[var(--radius-sm)] border px-3 py-2 transition-colors",
        error
          ? "border-[var(--status-fail)]/60 bg-[var(--status-fail-soft)]/30"
          : "border-[var(--border)] bg-[var(--bg-subtle)]/60",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <label
            htmlFor={def.path}
            className="truncate text-[12px] font-medium text-[var(--text-primary)]"
          >
            {def.label}
          </label>
          <InfoTooltip
            content={
              <div className="space-y-1">
                <div className="font-mono-num text-[10.5px] text-[var(--text-muted)]">{def.path}</div>
                <div>{def.description}</div>
              </div>
            }
          >
            <span className="inline-flex h-3.5 w-3.5 shrink-0 cursor-help items-center justify-center rounded-full border border-[var(--border-strong)] text-[9.5px] font-semibold text-[var(--text-muted)]">
              ?
            </span>
          </InfoTooltip>
        </div>
        {def.unit && (
          <span className="font-mono-num shrink-0 text-[10.5px] text-[var(--text-muted)]">
            {def.unit}
          </span>
        )}
      </div>

      <Controller
        control={form.control}
        name={def.path}
        render={({ field }) => {
          if (def.kind === "boolean") {
            return (
              <div className="flex items-center justify-between pt-0.5">
                <span className="text-[11px] text-[var(--text-muted)]">
                  {field.value ? "Activé" : "Désactivé"}
                </span>
                <Switch
                  id={def.path}
                  checked={Boolean(field.value)}
                  onCheckedChange={(checked) => field.onChange(checked)}
                  aria-label={def.label}
                />
              </div>
            );
          }

          if (def.kind === "select") {
            return (
              <select
                id={def.path}
                value={String(field.value ?? "")}
                onChange={(e) => field.onChange(e.target.value)}
                className="h-[var(--control-height)] w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              >
                {(def.options ?? []).map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            );
          }

          if (def.kind === "targetSelect" || def.kind === "ligandSelect") {
            const items = def.kind === "targetSelect" ? targets : ligands;
            const curVal = String(field.value ?? "");
            const hasCur = items.some((i) => i.path === curVal);
            return (
              <div className="space-y-1">
                <select
                  id={def.path}
                  value={hasCur ? curVal : ""}
                  onChange={(e) => {
                    if (e.target.value) field.onChange(e.target.value);
                  }}
                  className="font-mono-num h-[var(--control-height)] w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                >
                  {!hasCur && <option value="">{curVal || "— Choisir —"}</option>}
                  {items.map((item) => (
                    <option key={item.path} value={item.path}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </div>
            );
          }

          if (def.kind === "tags") {
            const arr = Array.isArray(field.value) ? (field.value as string[]) : [];
            return (
              <input
                id={def.path}
                type="text"
                value={arr.join(", ")}
                placeholder={def.placeholder}
                onChange={(e) => {
                  const next = e.target.value
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean);
                  field.onChange(next);
                }}
                className="font-mono-num h-[var(--control-height)] w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
            );
          }

          if (def.kind === "number" || def.kind === "integer") {
            return (
              <input
                id={def.path}
                type="number"
                min={def.min}
                max={def.max}
                step={def.step ?? (def.kind === "integer" ? 1 : 0.1)}
                value={
                  typeof field.value === "number" && Number.isFinite(field.value)
                    ? field.value
                    : ""
                }
                onChange={(e) => {
                  const raw = e.target.value;
                  if (raw === "") {
                    field.onChange(def.min ?? 0);
                    return;
                  }
                  const n = Number(raw);
                  field.onChange(def.kind === "integer" ? Math.round(n) : n);
                }}
                className="font-mono-num h-[var(--control-height)] w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            );
          }

          return (
            <input
              id={def.path}
              type="text"
              value={String(field.value ?? "")}
              placeholder={def.placeholder}
              onChange={(e) => field.onChange(e.target.value)}
              className="font-mono-num h-[var(--control-height)] w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          );
        }}
      />

      {error && (
        <div className="flex items-start gap-1 text-[11px] text-[var(--status-fail)]">
          <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
          <span>{error}</span>
        </div>
      )}
    </div>
  );
}

export function ParameterPanel({
  form,
  selectedStage,
  targets,
  ligands,
  errorsByStage,
}: ParameterPanelProps) {
  const [search, setSearch] = useState("");
  const [advancedByStage, setAdvancedByStage] = useState<Partial<Record<StageId, boolean>>>({});
  const [showScoringWeights, setShowScoringWeights] = useState(false);

  const minLength = form.watch("design.min_length");
  const maxLength = form.watch("design.max_length");
  const scoringWeights = form.watch("scoring_weights");
  const lengthErr =
    getFieldError(form, "design.min_length") || getFieldError(form, "design.max_length");

  const visibleStages = useMemo(() => {
    if (selectedStage === "all") return PIPELINE_STAGES;
    return PIPELINE_STAGES.filter((s) => s.id === selectedStage);
  }, [selectedStage]);

  const needle = search.trim().toLowerCase();

  const toggleStageAdvanced = (stageId: StageId) => {
    setAdvancedByStage((prev) => ({ ...prev, [stageId]: !prev[stageId] }));
  };

  const compositeActive = Boolean(scoringWeights?.composite);
  const mdWeightsActive = Boolean(scoringWeights?.md);

  const toggleCompositeWeights = (enable: boolean) => {
    const cur = form.getValues("scoring_weights") ?? {};
    if (enable) {
      form.setValue(
        "scoring_weights",
        {
          ...cur,
          composite: { ...DEFAULT_COMPOSITE_WEIGHTS },
        },
        { shouldDirty: true, shouldValidate: true },
      );
    } else {
      const nextMd = cur.md ?? null;
      form.setValue(
        "scoring_weights",
        nextMd ? { composite: null, md: nextMd } : null,
        { shouldDirty: true, shouldValidate: true },
      );
    }
  };

  const toggleMdWeights = (enable: boolean) => {
    const cur = form.getValues("scoring_weights") ?? {};
    if (enable) {
      form.setValue(
        "scoring_weights",
        {
          ...cur,
          md: { ...DEFAULT_MD_WEIGHTS },
        },
        { shouldDirty: true, shouldValidate: true },
      );
    } else {
      const nextComp = cur.composite ?? null;
      form.setValue(
        "scoring_weights",
        nextComp ? { composite: nextComp, md: null } : null,
        { shouldDirty: true, shouldValidate: true },
      );
    }
  };

  const resetScoringDefaults = () => {
    form.setValue("scoring_weights", null, { shouldDirty: true, shouldValidate: true });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Parameter filter bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-surface)] px-4 py-2">
        <div className="relative flex-1 min-w-[200px] max-w-[360px]">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filtrer les 150+ paramètres (nom, clé, description)..."
            className="h-7 w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] pl-8 pr-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant={showScoringWeights ? "primary" : "secondary"}
            size="sm"
            onClick={() => setShowScoringWeights((v) => !v)}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Pondérations de scoring
            <Badge tone={scoringWeights ? "accent" : "neutral"} mono className="ml-0.5">
              {scoringWeights ? "Perso" : "Défaut"}
            </Badge>
          </Button>
        </div>
      </div>

      {/* Scrollable stage sections */}
      <div className="flex-1 overflow-y-auto p-[var(--panel-pad)]">
        <div className="mx-auto flex max-w-[1360px] flex-col gap-[var(--panel-gap)]">
          {/* Optional Scoring Weights section */}
          {showScoringWeights && (
            <section className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)]">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-[var(--panel-pad)] py-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                      Pondérations de scoring (optionnel)
                    </h2>
                    <Badge tone={scoringWeights ? "accent" : "neutral"} mono>
                      {scoringWeights ? "personnalisé" : "null = défaut exact"}
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                    Laissez à <code className="font-mono-num">null</code> pour préserver la formule officielle exacte de <code className="font-mono-num">composite_score</code> et <code className="font-mono-num">MD_Score</code>.
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={resetScoringDefaults}
                  disabled={!scoringWeights}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Réinitialiser (null)
                </Button>
              </div>

              <div className="divide-y divide-[var(--border)]">
                {/* Composite score weights */}
                <div className="p-[var(--panel-pad)]">
                  <div className="mb-3 flex items-center justify-between">
                    <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                      composite_score (14 poids)
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-[var(--text-muted)]">
                        {compositeActive ? "Personnalisé" : "null = défaut exact"}
                      </span>
                      <Switch
                        checked={compositeActive}
                        onCheckedChange={toggleCompositeWeights}
                        aria-label="Activer les poids personnalisés composite_score"
                      />
                    </div>
                  </div>
                  {compositeActive && (
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                      {COMPOSITE_WEIGHT_FIELDS.map((wf) => {
                        const fieldName = `scoring_weights.composite.${wf.key}` as const;
                        return (
                          <div
                            key={wf.key}
                            className="flex flex-col gap-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)]/60 px-3 py-2"
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                                {wf.label}
                              </span>
                              <InfoTooltip content={wf.description}>
                                <span className="cursor-help text-[10px] text-[var(--text-muted)]">?</span>
                              </InfoTooltip>
                            </div>
                            <Controller
                              control={form.control}
                              name={fieldName as `scoring_weights.composite.${keyof CompositeScoringWeights}`}
                              render={({ field }) => (
                                <input
                                  type="number"
                                  min={0}
                                  max={wf.max}
                                  step={wf.step}
                                  value={typeof field.value === "number" ? field.value : DEFAULT_COMPOSITE_WEIGHTS[wf.key]}
                                  onChange={(e) => field.onChange(Number(e.target.value) || 0)}
                                  className="font-mono-num h-7 w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-[12px] text-[var(--text-primary)]"
                                />
                              )}
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* MD score weights */}
                <div className="p-[var(--panel-pad)]">
                  <div className="mb-3 flex items-center justify-between">
                    <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                      MD_Score (5 poids)
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-[var(--text-muted)]">
                        {mdWeightsActive ? "Personnalisé" : "null = défaut exact"}
                      </span>
                      <Switch
                        checked={mdWeightsActive}
                        onCheckedChange={toggleMdWeights}
                        aria-label="Activer les poids personnalisés MD_Score"
                      />
                    </div>
                  </div>
                  {mdWeightsActive && (
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
                      {MD_WEIGHT_FIELDS.map((wf) => {
                        const fieldName = `scoring_weights.md.${wf.key}` as const;
                        return (
                          <div
                            key={wf.key}
                            className="flex flex-col gap-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)]/60 px-3 py-2"
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                                {wf.label}
                              </span>
                              <InfoTooltip content={wf.description}>
                                <span className="cursor-help text-[10px] text-[var(--text-muted)]">?</span>
                              </InfoTooltip>
                            </div>
                            <Controller
                              control={form.control}
                              name={fieldName as `scoring_weights.md.${keyof MDScoringWeights}`}
                              render={({ field }) => (
                                <input
                                  type="number"
                                  min={0}
                                  max={wf.max}
                                  step={wf.step}
                                  value={typeof field.value === "number" ? field.value : DEFAULT_MD_WEIGHTS[wf.key]}
                                  onChange={(e) => field.onChange(Number(e.target.value) || 0)}
                                  className="font-mono-num h-7 w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-[12px] text-[var(--text-primary)]"
                                />
                              )}
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </section>
          )}

          {/* Stage parameter sections */}
          {visibleStages.map((stage) => {
            const stageFields = PARAMETER_FIELDS.filter((f) => f.stage === stage.id);
            const showAdv = Boolean(advancedByStage[stage.id]) || needle.length > 0;
            const filtered = stageFields.filter((f) => {
              if (!showAdv && f.advanced) return false;
              if (!needle) return true;
              return (
                f.label.toLowerCase().includes(needle) ||
                f.path.toLowerCase().includes(needle) ||
                f.description.toLowerCase().includes(needle) ||
                f.group.toLowerCase().includes(needle)
              );
            });
            const advCount = stageFields.filter((f) => f.advanced).length;
            const errCount = errorsByStage[stage.id] ?? 0;

            if (needle && filtered.length === 0) return null;

            // Group by sub-group
            const groups = new Map<string, ParameterFieldDef[]>();
            for (const f of filtered) {
              const list = groups.get(f.group) ?? [];
              list.push(f);
              groups.set(f.group, list);
            }

            return (
              <section
                key={stage.id}
                className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-[var(--panel-pad)] py-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                        {stage.label}
                      </h2>
                      <Badge mono>{stageFields.length} params</Badge>
                      {errCount > 0 && (
                        <Badge tone="fail" mono>
                          <AlertCircle className="h-3 w-3" />
                          {errCount} erreur{errCount > 1 ? "s" : ""}
                        </Badge>
                      )}
                    </div>
                    <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                      {stage.description}
                    </p>
                  </div>

                  {advCount > 0 && !needle && (
                    <div className="flex items-center gap-2">
                      <span className="text-[11.5px] text-[var(--text-secondary)]">
                        Avancé ({advCount})
                      </span>
                      <Switch
                        checked={showAdv}
                        onCheckedChange={() => toggleStageAdvanced(stage.id)}
                        aria-label={`Afficher les paramètres avancés de ${stage.label}`}
                      />
                    </div>
                  )}
                </div>

                <div className="space-y-4 p-[var(--panel-pad)]">
                  {/* Dual-thumb AA Length slider inside stage 1 (boltzgen) */}
                  {stage.id === "boltzgen" &&
                    (!needle || "longueur min_length max_length aa".includes(needle)) && (
                      <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)]/60 px-3 py-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[12px] font-medium text-[var(--text-primary)]">
                              Longueur cible du squelette (min_length / max_length)
                            </span>
                            <InfoTooltip content="Plage de longueur en acides aminés (30–500 AA) vérifiée en temps réel face aux contigs.">
                              <span className="cursor-help text-[10px] text-[var(--text-muted)]">?</span>
                            </InfoTooltip>
                          </div>
                          <Badge tone={lengthErr ? "fail" : "accent"} mono>
                            {minLength}–{maxLength} AA
                          </Badge>
                        </div>
                        <Slider
                          value={[minLength, maxLength]}
                          min={30}
                          max={500}
                          step={1}
                          minStepsBetweenThumbs={1}
                          onValueChange={(vals) => {
                            if (vals.length === 2) {
                              form.setValue("design.min_length", vals[0], {
                                shouldDirty: true,
                                shouldValidate: true,
                              });
                              form.setValue("design.max_length", vals[1], {
                                shouldDirty: true,
                                shouldValidate: true,
                              });
                            }
                          }}
                          aria-label="Longueur cible en acides aminés"
                          className="mt-1"
                        />
                        <div className="font-mono-num flex justify-between text-[10.5px] text-[var(--text-muted)]">
                          <span>30 AA</span>
                          <span>265 AA</span>
                          <span>500 AA</span>
                        </div>
                        {lengthErr && (
                          <div className="mt-1 flex items-center gap-1 text-[11px] text-[var(--status-fail)]">
                            <AlertCircle className="h-3 w-3" />
                            <span>{lengthErr}</span>
                          </div>
                        )}
                      </div>
                    )}

                  {Array.from(groups.entries()).map(([groupName, items]) => (
                    <div key={groupName} className="space-y-2">
                      <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-muted)]">
                        {groupName}
                      </div>
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                        {items.map((def) => (
                          <FieldRow
                            key={def.path}
                            def={def}
                            form={form}
                            targets={targets}
                            ligands={ligands}
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
