import { useMemo, useState } from "react";
import {
  Controller,
  get,
  type UseFormReturn,
} from "react-hook-form";
import yaml from "js-yaml";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Filter,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import type { LigandFileInfo, TargetFileInfo } from "@/api/types";
import {
  DEFAULT_COMPOSITE_WEIGHTS,
  DEFAULT_MD_WEIGHTS,
  DEFAULT_PIPELINE_CONFIG,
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

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => v === b[i]);
  }
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(a - b) < 1e-9;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Clean, airy form field (Linear / Stripe Settings style — no heavy nested card walls).
 */
function FieldRow({
  def,
  form,
  targets,
  ligands,
  isModified,
  onResetField,
}: {
  def: ParameterFieldDef;
  form: UseFormReturn<PipelineConfig>;
  targets: TargetFileInfo[];
  ligands: LigandFileInfo[];
  isModified: boolean;
  onResetField: () => void;
}) {
  const error = getFieldError(form, def.path);

  if (def.kind === "boolean") {
    return (
      <div
        className={cn(
          "flex items-center justify-between gap-4 rounded-[10px] px-3.5 py-2.5 transition-colors",
          error
            ? "bg-[var(--status-fail-soft)]/40 ring-1 ring-[var(--status-fail)]/40"
            : isModified
              ? "bg-[var(--accent-soft)]/45"
              : "bg-[var(--bg-subtle)]/70",
        )}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            {isModified && (
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]"
                title="Modifié"
              />
            )}
            <label
              htmlFor={def.path}
              className="truncate text-[12.5px] font-medium text-[var(--text-primary)]"
            >
              {def.label}
            </label>
            <InfoTooltip
              content={
                <div className="space-y-1">
                  <div className="font-code text-[10.5px] text-[var(--text-muted)]">{def.path}</div>
                  <div>{def.description}</div>
                </div>
              }
            >
              <span className="inline-flex h-4 w-4 shrink-0 cursor-help items-center justify-center rounded-full bg-[var(--bg-hover)] text-[10px] font-medium text-[var(--text-muted)]">
                ?
              </span>
            </InfoTooltip>
          </div>
          <p className="mt-0.5 truncate text-[11.5px] text-[var(--text-muted)]">
            {def.description}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {isModified && (
            <button
              type="button"
              onClick={onResetField}
              title="Rétablir la valeur par défaut"
              aria-label={`Réinitialiser ${def.label}`}
              className="cursor-pointer rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          )}
          <Controller
            control={form.control}
            name={def.path}
            render={({ field }) => (
              <Switch
                id={def.path}
                checked={Boolean(field.value)}
                onCheckedChange={(checked) => field.onChange(checked)}
                aria-label={def.label}
              />
            )}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 rounded-[10px] px-3.5 py-2.5 transition-colors",
        error
          ? "bg-[var(--status-fail-soft)]/35 ring-1 ring-[var(--status-fail)]/40"
          : isModified
            ? "bg-[var(--accent-soft)]/35"
            : "bg-[var(--bg-subtle)]/65",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {isModified && (
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]"
              title="Modifié par rapport aux valeurs par défaut"
            />
          )}
          <label
            htmlFor={def.path}
            className="truncate text-[12.5px] font-medium text-[var(--text-primary)]"
          >
            {def.label}
          </label>
          <InfoTooltip
            content={
              <div className="space-y-1">
                <div className="font-code text-[10.5px] text-[var(--text-muted)]">{def.path}</div>
                <div>{def.description}</div>
              </div>
            }
          >
            <span className="inline-flex h-4 w-4 shrink-0 cursor-help items-center justify-center rounded-full bg-[var(--bg-hover)] text-[10px] font-medium text-[var(--text-muted)]">
              ?
            </span>
          </InfoTooltip>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isModified && (
            <button
              type="button"
              onClick={onResetField}
              title="Rétablir la valeur par défaut"
              aria-label={`Réinitialiser ${def.label}`}
              className="cursor-pointer rounded-md p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
            >
              <RotateCcw className="h-3 w-3" />
            </button>
          )}
          {def.unit && (
            <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
              {def.unit}
            </span>
          )}
        </div>
      </div>

      <Controller
        control={form.control}
        name={def.path}
        render={({ field }) => {
          const inputClass =
            "font-mono-num h-[var(--control-height)] w-full rounded-[8px] border border-[var(--border)] bg-[var(--bg-surface)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--accent)] focus:outline-none";

          if (def.kind === "select") {
            return (
              <select
                id={def.path}
                value={String(field.value ?? "")}
                onChange={(e) => field.onChange(e.target.value)}
                className={inputClass}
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
            const isLigand = def.kind === "ligandSelect";
            const items = isLigand ? ligands : targets;
            const curVal = String(field.value ?? "");
            const hasCur = items.some((i) => i.path === curVal);
            return (
              <select
                id={def.path}
                value={isLigand ? (hasCur ? curVal : "") : hasCur ? curVal : ""}
                onChange={(e) => {
                  if (isLigand || e.target.value) {
                    field.onChange(e.target.value);
                  }
                }}
                className={inputClass}
              >
                {isLigand ? (
                  <option value="">Aucun / Auto (embarqué dans le PDB)</option>
                ) : (
                  !hasCur && <option value="">{curVal || "— Choisir —"}</option>
                )}
                {isLigand && curVal && !hasCur && (
                  <option value={curVal}>{curVal}</option>
                )}
                {items.map((item) => (
                  <option key={item.path} value={item.path}>
                    {item.name}
                  </option>
                ))}
              </select>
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
                className={inputClass}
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
                className={inputClass}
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
              className={inputClass}
            />
          );
        }}
      />

      {error && (
        <div className="flex items-start gap-1.5 text-[11.5px] text-[var(--status-fail)]">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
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
  const [onlyModified, setOnlyModified] = useState(false);
  const [viewMode, setViewMode] = useState<"form" | "yaml">("form");
  const [copiedYaml, setCopiedYaml] = useState(false);
  const [advancedByStage, setAdvancedByStage] = useState<Partial<Record<StageId, boolean>>>({});
  const [showScoringWeights, setShowScoringWeights] = useState(false);

  const watchedConfig = form.watch();
  const minLength = watchedConfig.design.min_length;
  const maxLength = watchedConfig.design.max_length;
  const scoringWeights = watchedConfig.scoring_weights;
  const currentTargetPath = watchedConfig.inputs.target;
  const currentContigs = watchedConfig.rfdiffusion.contigs;

  const lengthErr =
    getFieldError(form, "design.min_length") || getFieldError(form, "design.max_length");

  const selectedTargetInfo = useMemo(
    () => targets.find((t) => t.path === currentTargetPath) ?? null,
    [targets, currentTargetPath],
  );

  const modifiedPaths = useMemo(() => {
    const set = new Set<string>();
    for (const def of PARAMETER_FIELDS) {
      const cur = get(watchedConfig, def.path);
      const base = get(DEFAULT_PIPELINE_CONFIG, def.path);
      if (!valuesEqual(cur, base)) set.add(def.path);
    }
    return set;
  }, [watchedConfig]);

  const liveYamlText = useMemo(() => {
    if (viewMode !== "yaml") return "";
    try {
      return yaml.dump(watchedConfig, { sortKeys: false, lineWidth: 100 });
    } catch {
      return "# Impossible de sérialiser la configuration courante";
    }
  }, [watchedConfig, viewMode]);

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
        { ...cur, composite: { ...DEFAULT_COMPOSITE_WEIGHTS } },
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
        { ...cur, md: { ...DEFAULT_MD_WEIGHTS } },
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

  const handleCopyYaml = async () => {
    try {
      await navigator.clipboard.writeText(liveYamlText);
      setCopiedYaml(true);
      window.setTimeout(() => setCopiedYaml(false), 1600);
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]">
      {/* Clean single-row parameter toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border)] px-5 py-3">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] max-w-[300px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Rechercher un paramètre…"
              className="h-8 w-full rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)] pr-3 pl-8 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:bg-[var(--bg-surface)] focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => setOnlyModified((v) => !v)}
            className={cn(
              "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[9px] border px-3 text-[12px] font-medium transition-colors",
              onlyModified
                ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                : "border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
            )}
          >
            <Filter className="h-3.5 w-3.5" />
            <span>Modifiés</span>
            <span className="font-mono-num rounded-full bg-[var(--bg-surface)] px-1.5 text-[10.5px]">
              {modifiedPaths.size}
            </span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setViewMode("form");
              setShowScoringWeights((v) => !v);
            }}
            className={cn(
              "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[9px] border px-3 text-[12px] font-medium transition-colors",
              showScoringWeights
                ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                : "border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
            )}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Pondérations</span>
            {scoringWeights && (
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
            )}
          </button>

          <div className="flex items-center gap-0.5 rounded-[9px] bg-[var(--bg-subtle)] p-1">
            <button
              type="button"
              onClick={() => setViewMode("form")}
              className={cn(
                "h-6 cursor-pointer rounded-[6px] px-2.5 text-[11.5px] font-medium transition-all",
                viewMode === "form"
                  ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
              )}
            >
              Éditeur
            </button>
            <button
              type="button"
              onClick={() => setViewMode("yaml")}
              className={cn(
                "inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] px-2.5 text-[11.5px] font-medium transition-all",
                viewMode === "yaml"
                  ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
              )}
            >
              <Code2 className="h-3 w-3" />
              YAML
            </button>
          </div>
        </div>
      </div>

      {/* Body: Live YAML Preview OR Clean Airy Stage Settings */}
      {viewMode === "yaml" ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-5">
          <div className="mb-3 flex shrink-0 items-center justify-between">
            <div className="flex items-center gap-2 text-[13px]">
              <Code2 className="h-4 w-4 text-[var(--accent)]" />
              <span className="font-semibold text-[var(--text-primary)]">
                Configuration YAML active
              </span>
              <Badge mono tone="neutral">
                {modifiedPaths.size} modifié{modifiedPaths.size > 1 ? "s" : ""}
              </Badge>
            </div>
            <Button size="sm" variant="secondary" onClick={handleCopyYaml}>
              {copiedYaml ? (
                <>
                  <Check className="h-3.5 w-3.5 text-[var(--status-pass)]" />
                  Copié
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copier YAML
                </>
              )}
            </Button>
          </div>
          <pre className="font-code min-h-0 flex-1 overflow-auto rounded-[12px] border border-[var(--border)] bg-[var(--bg-canvas)] p-4 text-[12px] leading-relaxed text-[var(--text-primary)] select-all">
            {liveYamlText}
          </pre>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
          <div className="mx-auto flex max-w-[1120px] flex-col gap-6">
            {/* Smart Embedded Contigs Sync Hint */}
            {selectedTargetInfo?.embedded_contigs &&
              currentContigs !== selectedTargetInfo.embedded_contigs && (
                <div className="flex items-center justify-between gap-3 rounded-[10px] bg-[var(--accent-soft)] px-3.5 py-2.5 text-[12px]">
                  <div className="flex min-w-0 items-center gap-2">
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                    <span className="truncate text-[var(--text-primary)]">
                      Contigs intégrés dans <strong>{selectedTargetInfo.name}</strong> :{" "}
                      <code className="font-code font-semibold text-[var(--accent)]">
                        {selectedTargetInfo.embedded_contigs}
                      </code>
                    </span>
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    className="shrink-0"
                    onClick={() =>
                      form.setValue("rfdiffusion.contigs", selectedTargetInfo.embedded_contigs!, {
                        shouldDirty: true,
                        shouldValidate: true,
                      })
                    }
                  >
                    Appliquer
                  </Button>
                </div>
              )}

            {/* Optional Scoring Weights Drawer */}
            {showScoringWeights && (
              <section className="space-y-4 rounded-[12px] border border-[var(--border)] bg-[var(--bg-subtle)]/40 p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                        Pondérations de scoring (optionnel)
                      </h3>
                      <Badge tone={scoringWeights ? "accent" : "neutral"}>
                        {scoringWeights ? "Personnalisé" : "Formule officielle"}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                      Désactivé par défaut pour préserver la formule exacte de composite_score et MD_Score.
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={resetScoringDefaults}
                    disabled={!scoringWeights}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Réinitialiser
                  </Button>
                </div>

                <div className="space-y-4 border-t border-[var(--border)] pt-3">
                  <div>
                    <div className="mb-2.5 flex items-center justify-between">
                      <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                        composite_score (14 poids)
                      </span>
                      <Switch
                        checked={compositeActive}
                        onCheckedChange={toggleCompositeWeights}
                        aria-label="Activer les poids personnalisés composite_score"
                      />
                    </div>
                    {compositeActive && (
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                        {COMPOSITE_WEIGHT_FIELDS.map((wf) => {
                          const fieldName = `scoring_weights.composite.${wf.key}` as const;
                          return (
                            <div
                              key={wf.key}
                              className="flex flex-col gap-1 rounded-[9px] bg-[var(--bg-surface)] px-3 py-2 border border-[var(--border)]"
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
                                    className="font-mono-num h-8 w-full rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)]"
                                  />
                                )}
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="border-t border-[var(--border)] pt-3">
                    <div className="mb-2.5 flex items-center justify-between">
                      <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                        MD_Score (5 poids)
                      </span>
                      <Switch
                        checked={mdWeightsActive}
                        onCheckedChange={toggleMdWeights}
                        aria-label="Activer les poids personnalisés MD_Score"
                      />
                    </div>
                    {mdWeightsActive && (
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
                        {MD_WEIGHT_FIELDS.map((wf) => {
                          const fieldName = `scoring_weights.md.${wf.key}` as const;
                          return (
                            <div
                              key={wf.key}
                              className="flex flex-col gap-1 rounded-[9px] bg-[var(--bg-surface)] px-3 py-2 border border-[var(--border)]"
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
                                    className="font-mono-num h-8 w-full rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)]"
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

            {/* Clean Stage Sections (no heavy cards-inside-cards!) */}
            {visibleStages.map((stage, stageIdx) => {
              const stageFields = PARAMETER_FIELDS.filter((f) => f.stage === stage.id);
              const showAdv =
                Boolean(advancedByStage[stage.id]) || needle.length > 0 || onlyModified;
              const filtered = stageFields.filter((f) => {
                if (!showAdv && f.advanced) return false;
                if (onlyModified && !modifiedPaths.has(f.path)) return false;
                if (!needle) return true;
                return (
                  f.label.toLowerCase().includes(needle) ||
                  f.path.toLowerCase().includes(needle) ||
                  f.description.toLowerCase().includes(needle) ||
                  f.group.toLowerCase().includes(needle)
                );
              });
              const advCount = stageFields.filter((f) => f.advanced).length;
              const modCount = stageFields.filter((f) => modifiedPaths.has(f.path)).length;
              const errCount = errorsByStage[stage.id] ?? 0;

              if ((needle || onlyModified) && filtered.length === 0) return null;

              const groups = new Map<string, ParameterFieldDef[]>();
              for (const f of filtered) {
                const list = groups.get(f.group) ?? [];
                list.push(f);
                groups.set(f.group, list);
              }

              return (
                <section
                  key={stage.id}
                  className={cn(stageIdx > 0 && "border-t border-[var(--border)] pt-6")}
                >
                  {/* Stage Header */}
                  <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                          {stage.label}
                        </h2>
                        {modCount > 0 && (
                          <Badge tone="accent" mono>
                            {modCount} modifié{modCount > 1 ? "s" : ""}
                          </Badge>
                        )}
                        {errCount > 0 && (
                          <Badge tone="fail" mono>
                            <AlertCircle className="h-3 w-3" />
                            {errCount} erreur{errCount > 1 ? "s" : ""}
                          </Badge>
                        )}
                      </div>
                      <p className="mt-1 text-[12.5px] text-[var(--text-muted)]">
                        {stage.description}
                      </p>
                    </div>

                    {advCount > 0 && !needle && !onlyModified && (
                      <button
                        type="button"
                        onClick={() => toggleStageAdvanced(stage.id)}
                        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[9px] bg-[var(--bg-subtle)] px-3 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        {showAdv ? (
                          <ChevronDown className="h-3.5 w-3.5 text-[var(--accent)]" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                        <span>Paramètres avancés ({advCount})</span>
                      </button>
                    )}
                  </div>

                  <div className="space-y-5">
                    {/* Dual-thumb AA Length slider inside stage 1 (boltzgen) */}
                    {stage.id === "boltzgen" &&
                      !onlyModified &&
                      (!needle || "longueur min_length max_length aa".includes(needle)) && (
                        <div className="rounded-[10px] bg-[var(--bg-subtle)]/70 px-4 py-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                                Longueur cible du squelette
                              </span>
                              <InfoTooltip content="Plage de longueur en acides aminés (30–500 AA) vérifiée en temps réel face aux contigs.">
                                <span className="inline-flex h-4 w-4 cursor-help items-center justify-center rounded-full bg-[var(--bg-hover)] text-[10px] text-[var(--text-muted)]">
                                  ?
                                </span>
                              </InfoTooltip>
                            </div>
                            <Badge tone={lengthErr ? "fail" : "accent"} mono>
                              {minLength} – {maxLength} AA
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
                            className="mt-2"
                          />
                          <div className="font-mono-num mt-1 flex justify-between text-[11px] text-[var(--text-muted)]">
                            <span>30 AA</span>
                            <span>265 AA</span>
                            <span>500 AA</span>
                          </div>
                          {lengthErr && (
                            <div className="mt-1.5 flex items-center gap-1.5 text-[11.5px] text-[var(--status-fail)]">
                              <AlertCircle className="h-3.5 w-3.5" />
                              <span>{lengthErr}</span>
                            </div>
                          )}
                        </div>
                      )}

                    {Array.from(groups.entries()).map(([groupName, fields]) => (
                      <div key={groupName} className="space-y-2.5">
                        <div className="text-[12px] font-semibold text-[var(--text-secondary)]">
                          {groupName}
                        </div>
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                          {fields.map((def) => (
                            <FieldRow
                              key={def.path}
                              def={def}
                              form={form}
                              targets={targets}
                              ligands={ligands}
                              isModified={modifiedPaths.has(def.path)}
                              onResetField={() => {
                                const defVal = get(DEFAULT_PIPELINE_CONFIG, def.path);
                                form.setValue(def.path, defVal as never, {
                                  shouldDirty: true,
                                  shouldValidate: true,
                                });
                              }}
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              );
            })}

            {(needle || onlyModified) &&
              visibleStages.every((stage) => {
                const stageFields = PARAMETER_FIELDS.filter((f) => f.stage === stage.id);
                return !stageFields.some(
                  (f) =>
                    (!onlyModified || modifiedPaths.has(f.path)) &&
                    (!needle ||
                      f.label.toLowerCase().includes(needle) ||
                      f.path.toLowerCase().includes(needle) ||
                      f.description.toLowerCase().includes(needle) ||
                      f.group.toLowerCase().includes(needle)),
                );
              }) && (
                <div className="py-12 text-center text-[13px] text-[var(--text-muted)]">
                  {onlyModified
                    ? "Aucun paramètre modifié dans cette étape."
                    : `Aucun paramètre ne correspond à « ${search} ».`}
                </div>
              )}
          </div>
        </div>
      )}
    </div>
  );
}
