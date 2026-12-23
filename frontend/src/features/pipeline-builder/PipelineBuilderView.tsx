import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, type FieldErrors } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import yaml from "js-yaml";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  Cpu,
  Download,
  Flame,
  Gauge,
  GitCompare,
  Save,
  Terminal,
  Trash2,
  Upload,
  Zap,
} from "lucide-react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { api } from "@/api/client";
import type { JobStatus, PresetItem } from "@/api/types";
import {
  mergePipelineConfig,
  pipelineConfigSchema,
  type PipelineConfig,
  type StageId,
} from "@/schemas/pipelineConfig";
import { useStudioStore } from "@/store/useStudioStore";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  PanelHeader,
} from "@/ui/design-system";
import { ConfigDiffModal } from "./ConfigDiffModal";
import {
  estimateCampaignCost,
  formatEstDuration,
  GPU_PROFILES,
  type GpuProfileId,
} from "./computeEstimator";
import { PARAMETER_FIELDS, STAGE_TOGGLE_PATHS } from "./fieldCatalog";
import { LiveConsole } from "./LiveConsole";
import { ParameterPanel } from "./ParameterPanel";
import { PipelineDag } from "./PipelineDag";

function collectErrorPaths(errors: FieldErrors, prefix = "", out: string[] = []): string[] {
  if (!errors || typeof errors !== "object") return out;
  for (const [k, v] of Object.entries(errors)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (!v) continue;
    if (typeof (v as { message?: unknown }).message === "string") {
      out.push(path);
    } else if (typeof v === "object") {
      collectErrorPaths(v as FieldErrors, path, out);
    }
  }
  return out;
}

function downloadFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function PipelineBuilderView() {
  const queryClient = useQueryClient();
  const mockMode = useStudioStore((s) => s.mockMode);
  const draftConfig = useStudioStore((s) => s.draftConfig);
  const setDraftConfig = useStudioStore((s) => s.setDraftConfig);
  const activeJobId = useStudioStore((s) => s.activeJobId);

  const [selectedStage, setSelectedStage] = useState<StageId | "all">("all");
  const [activePresetId, setActivePresetId] = useState<string>("");
  const [gpuProfile, setGpuProfile] = useState<GpuProfileId>("a100_40");
  const [diffOpen, setDiffOpen] = useState(false);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [presetDesc, setPresetDesc] = useState("");
  const [consoleState, setConsoleState] = useState<"collapsed" | "split" | "expanded">(
    activeJobId ? "split" : "collapsed",
  );
  const [liveJobStatus, setLiveJobStatus] = useState<JobStatus | null>(null);
  const [toastMsg, setToastMsg] = useState<{ tone: "pass" | "fail"; text: string } | null>(null);

  const importInputRef = useRef<HTMLInputElement | null>(null);
  const lastSyncedJsonRef = useRef<string>("");

  const form = useForm<PipelineConfig>({
    resolver: zodResolver(pipelineConfigSchema),
    defaultValues: draftConfig,
    mode: "onChange",
  });

  const watchedConfig = form.watch();

  const flashToast = (tone: "pass" | "fail", text: string) => {
    setToastMsg({ tone, text });
    window.setTimeout(() => setToastMsg(null), 3200);
  };

  // Pull external draftConfig changes (e.g. from TargetBuilderView)
  useEffect(() => {
    const serialized = JSON.stringify(draftConfig);
    if (serialized !== lastSyncedJsonRef.current) {
      lastSyncedJsonRef.current = serialized;
      form.reset(draftConfig);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftConfig]);

  // Push local form edits to store
  useEffect(() => {
    const sub = form.watch((values) => {
      try {
        const merged = mergePipelineConfig(values as Record<string, unknown>);
        const serialized = JSON.stringify(merged);
        if (serialized !== lastSyncedJsonRef.current) {
          lastSyncedJsonRef.current = serialized;
          setDraftConfig(merged);
        }
      } catch {
        /* ignore transient partial state */
      }
    });
    return () => sub.unsubscribe();
  }, [form, setDraftConfig]);

  const workspaceQuery = useQuery({
    queryKey: ["workspace", mockMode],
    queryFn: () => api.getWorkspace(),
    staleTime: 15_000,
  });

  const presetsQuery = useQuery({
    queryKey: ["presets", mockMode],
    queryFn: () => api.listPresets(),
    staleTime: 15_000,
  });

  const presets = presetsQuery.data ?? [];
  const targets = workspaceQuery.data?.targets ?? [];
  const ligands = workspaceQuery.data?.ligands ?? [];

  const activePreset = useMemo(
    () => presets.find((p) => p.id === activePresetId) ?? null,
    [presets, activePresetId],
  );

  // Calibrated compute, throughput & VRAM estimate
  const estimate = useMemo(
    () => estimateCampaignCost(watchedConfig, gpuProfile),
    [watchedConfig, gpuProfile],
  );

  const stageEnabled: Record<StageId, boolean> = useMemo(
    () => ({
      boltzgen: true,
      ligandmpnn: true,
      prefilter: Boolean(watchedConfig.pre_filter.enabled),
      chai_express: Boolean(watchedConfig.alphafold.express_funnel),
      chai_hq: true,
      auto_refine: Boolean(watchedConfig.refinement.enabled),
      allostery: Boolean(watchedConfig.allostery.enabled),
      switch_design: Boolean(watchedConfig.refinement.multistate_switch),
      boltz2: Boolean(watchedConfig.boltz2.enabled),
      maturation: Boolean(watchedConfig.refinement.boltz2_maturation),
      md_reporting: Boolean(watchedConfig.md.enabled),
    }),
    [watchedConfig],
  );

  const handleToggleStage = (stage: StageId, enabled: boolean) => {
    const path = STAGE_TOGGLE_PATHS[stage];
    if (!path) return;
    form.setValue(path, enabled, { shouldDirty: true, shouldValidate: true });
  };

  // Apply 1-click compute intensity profile WITHOUT overwriting target, ligand, or contigs
  const applyIntensityProfile = (profile: "express" | "standard" | "a100_prod") => {
    const cur = form.getValues();
    let patch: Record<string, unknown> = {};
    if (profile === "express") {
      patch = {
        design: { ...cur.design, n_variants: 3 },
        rfdiffusion: { ...cur.rfdiffusion, boltzgen_oversample_factor: 2.0, num_steps: 35 },
        proteinmpnn: { ...cur.proteinmpnn, num_seq_per_target: 4 },
        pre_filter: { ...cur.pre_filter, enabled: true, top_k_per_scaffold: 1 },
        alphafold: { ...cur.alphafold, express_funnel: true, express_diffn_samples: 1, num_diffn_samples: 2 },
        allostery: { ...cur.allostery, enabled: false },
        refinement: { ...cur.refinement, enabled: false, multistate_switch: false, boltz2_maturation: false },
        boltz2: { ...cur.boltz2, enabled: false },
        md: { ...cur.md, enabled: false },
      };
    } else if (profile === "standard") {
      patch = {
        design: { ...cur.design, n_variants: 6 },
        rfdiffusion: { ...cur.rfdiffusion, boltzgen_oversample_factor: 3.0, num_steps: 50 },
        proteinmpnn: { ...cur.proteinmpnn, num_seq_per_target: 8 },
        pre_filter: { ...cur.pre_filter, enabled: true, top_k_per_scaffold: 2 },
        alphafold: { ...cur.alphafold, express_funnel: true, express_diffn_samples: 2, num_diffn_samples: 3 },
        allostery: { ...cur.allostery, enabled: true, top_k: 4 },
        refinement: {
          ...cur.refinement,
          enabled: true,
          multistate_switch: true,
          boltz2_maturation: true,
          maturation_cycles: 1,
          maturation_batch_per_parent: 10,
        },
        boltz2: { ...cur.boltz2, enabled: true, top_k: 4 },
        md: { ...cur.md, enabled: true, top_k: 2, md_ns: 0.4 },
      };
    } else {
      patch = {
        design: { ...cur.design, n_variants: 12 },
        rfdiffusion: { ...cur.rfdiffusion, boltzgen_oversample_factor: 5.0, num_steps: 50 },
        proteinmpnn: { ...cur.proteinmpnn, num_seq_per_target: 8 },
        pre_filter: { ...cur.pre_filter, enabled: true, top_k_per_scaffold: 2 },
        alphafold: { ...cur.alphafold, express_funnel: true, express_diffn_samples: 2, num_diffn_samples: 5 },
        allostery: { ...cur.allostery, enabled: true, top_k: 6 },
        refinement: {
          ...cur.refinement,
          enabled: true,
          multistate_switch: true,
          boltz2_maturation: true,
          maturation_cycles: 2,
          maturation_batch_per_parent: 16,
        },
        boltz2: { ...cur.boltz2, enabled: true, top_k: 6 },
        md: { ...cur.md, enabled: true, top_k: 4, md_ns: 0.4, check_apo: true },
      };
    }

    const merged = mergePipelineConfig({ ...cur, ...patch });
    lastSyncedJsonRef.current = JSON.stringify(merged);
    form.reset(merged);
    setDraftConfig(merged);
    flashToast(
      "pass",
      profile === "express"
        ? "Profil Express appliqué (cible & contigs conservés)"
        : profile === "standard"
          ? "Profil Standard appliqué (cible & contigs conservés)"
          : "Profil Production A100 appliqué (cible & contigs conservés)",
    );
  };

  // Compute Zod error count per stage
  const errorPaths = collectErrorPaths(form.formState.errors);
  const errorsByStage = useMemo(() => {
    const counts: Partial<Record<StageId, number>> = {};
    for (const errPath of errorPaths) {
      if (errPath.startsWith("design.min_length") || errPath.startsWith("design.max_length")) {
        counts.boltzgen = (counts.boltzgen ?? 0) + 1;
        continue;
      }
      const field = PARAMETER_FIELDS.find((f) => f.path === errPath);
      if (field) {
        counts[field.stage] = (counts[field.stage] ?? 0) + 1;
      }
    }
    return counts;
  }, [errorPaths]);

  const totalErrors = errorPaths.length;

  const applyPreset = (preset: PresetItem) => {
    const merged = mergePipelineConfig(preset.config as unknown as Record<string, unknown>);
    lastSyncedJsonRef.current = JSON.stringify(merged);
    form.reset(merged);
    setDraftConfig(merged);
    setActivePresetId(preset.id);
    flashToast("pass", `Preset chargé : ${preset.name}`);
  };

  const handleSavePreset = async (asDuplicate = false) => {
    const name =
      presetName.trim() || (asDuplicate && activePreset ? `${activePreset.name} (copie)` : "");
    if (!name) {
      flashToast("fail", "Nom du preset requis.");
      return;
    }
    try {
      const currentValues = form.getValues();
      const saved = await api.savePreset({
        name,
        description: presetDesc.trim(),
        config: currentValues,
      });
      await queryClient.invalidateQueries({ queryKey: ["presets"] });
      setActivePresetId(saved.id);
      setSaveDialogOpen(false);
      setPresetName("");
      setPresetDesc("");
      flashToast("pass", `Preset enregistré : ${saved.name}`);
    } catch (err) {
      flashToast("fail", err instanceof Error ? err.message : "Échec de sauvegarde.");
    }
  };

  const handleDuplicateActive = () => {
    if (!activePreset) {
      setPresetName("Nouveau preset");
      setPresetDesc("");
    } else {
      setPresetName(`${activePreset.name} (copie)`);
      setPresetDesc(activePreset.description || "");
    }
    setSaveDialogOpen(true);
  };

  const handleDeleteActive = async () => {
    if (!activePreset || activePreset.source !== "user") return;
    try {
      await api.deletePreset(activePreset.id);
      await queryClient.invalidateQueries({ queryKey: ["presets"] });
      setActivePresetId("");
      flashToast("pass", `Preset supprimé : ${activePreset.name}`);
    } catch (err) {
      flashToast("fail", err instanceof Error ? err.message : "Suppression impossible.");
    }
  };

  const handleExportYaml = () => {
    const text = yaml.dump(form.getValues(), { sortKeys: false, lineWidth: 100 });
    downloadFile("optobind_config.yaml", text, "application/x-yaml;charset=utf-8");
    flashToast("pass", "Configuration exportée en YAML.");
  };

  const handleExportJson = () => {
    const text = JSON.stringify(form.getValues(), null, 2);
    downloadFile("optobind_config.json", text, "application/json;charset=utf-8");
    flashToast("pass", "Configuration exportée en JSON.");
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const raw = file.name.endsWith(".json")
        ? (JSON.parse(text) as Record<string, unknown>)
        : (yaml.load(text) as Record<string, unknown>);
      const merged = mergePipelineConfig(raw);
      lastSyncedJsonRef.current = JSON.stringify(merged);
      form.reset(merged);
      setDraftConfig(merged);
      await form.trigger();
      flashToast("pass", `Configuration importée : ${file.name}`);
    } catch (err) {
      flashToast("fail", err instanceof Error ? err.message : "Fichier JSON/YAML invalide.");
    } finally {
      e.target.value = "";
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <PanelHeader
        title="Pipeline Studio"
        subtitle="DAG interactif 11 étapes, estimateur temps/VRAM temps réel & console SSE"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {toastMsg && (
              <Badge tone={toastMsg.tone}>
                {toastMsg.tone === "pass" ? (
                  <CheckCircle2 className="h-3 w-3" />
                ) : (
                  <AlertCircle className="h-3 w-3" />
                )}
                {toastMsg.text}
              </Badge>
            )}
            {totalErrors > 0 ? (
              <Badge tone="fail" mono>
                <AlertCircle className="h-3 w-3" />
                {totalErrors} erreur{totalErrors > 1 ? "s" : ""} Zod
              </Badge>
            ) : (
              <Badge tone="pass">
                <CheckCircle2 className="h-3 w-3" />
                Config valide
              </Badge>
            )}
            <Button
              variant={consoleState !== "collapsed" ? "secondary" : "ghost"}
              size="sm"
              onClick={() =>
                setConsoleState((s) => (s === "collapsed" ? "split" : "collapsed"))
              }
            >
              <Terminal className="h-3.5 w-3.5" />
              Console
            </Button>
          </div>
        }
      />

      {/* Unified Presets + Quick Profiles + Live Compute Estimator Bento Card */}
      <div className="bento-card mx-6 mb-3 shrink-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border)] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11.5px] font-medium text-[var(--text-muted)]">Preset</span>
            <select
              value={activePresetId}
              onChange={(e) => {
                const id = e.target.value;
                const p = presets.find((x) => x.id === id);
                if (p) applyPreset(p);
                else setActivePresetId("");
              }}
              className="h-8 min-w-[200px] rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            >
              <option value="">— Brouillon personnalisé —</option>
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.source === "builtin" ? "Intégré" : "Perso"})
                </option>
              ))}
            </select>

            <span className="mx-0.5 h-4 w-px bg-[var(--border)]" aria-hidden="true" />

            {/* 1-Click Compute Intensity Profiles (preserve target/ligand/contigs) */}
            <button
              type="button"
              onClick={() => applyIntensityProfile("express")}
              title="Test rapide (3 squelettes, sans Allostérie/Boltz-2/MD) — conserve cible & contigs"
              className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/50 hover:bg-[var(--accent-soft)]/50 hover:text-[var(--accent)]"
            >
              <Zap className="h-3 w-3 text-[var(--status-warn)]" />
              Express
            </button>
            <button
              type="button"
              onClick={() => applyIntensityProfile("standard")}
              title="Campagne équilibrée (6 squelettes, Allostérie + Boltz-2 + MD 2×)"
              className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/50 hover:bg-[var(--accent-soft)]/50 hover:text-[var(--accent)]"
            >
              <Gauge className="h-3 w-3 text-[var(--accent)]" />
              Standard
            </button>
            <button
              type="button"
              onClick={() => applyIntensityProfile("a100_prod")}
              title="Campagne Production A100 (60 diffusés → 12 sq., 2 cycles Maturation Switch, 8× MD 310 K)"
              className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/50 hover:bg-[var(--accent-soft)]/50 hover:text-[var(--accent)]"
            >
              <Flame className="h-3 w-3 text-[var(--status-pass)]" />
              A100 Prod
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <Button
              variant="secondary"
              size="sm"
              className="h-7 px-2.5 text-[11.5px]"
              onClick={() => {
                setPresetName(activePreset?.source === "user" ? activePreset.name : "");
                setPresetDesc(activePreset?.description || "");
                setSaveDialogOpen(true);
              }}
            >
              <Save className="h-3 w-3" />
              Sauvegarder
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[11.5px]"
              onClick={handleDuplicateActive}
              title="Dupliquer"
            >
              <Copy className="h-3 w-3" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[11.5px]"
              disabled={!activePreset || activePreset.source !== "user"}
              onClick={handleDeleteActive}
              title="Supprimer le preset utilisateur"
            >
              <Trash2 className="h-3 w-3" />
            </Button>
            <Button
              variant="secondary"
              size="sm"
              className="h-7 px-2.5 text-[11.5px]"
              disabled={presets.length === 0}
              onClick={() => setDiffOpen(true)}
            >
              <GitCompare className="h-3 w-3" />
              Diff
            </Button>
            <span className="mx-0.5 h-4 w-px bg-[var(--border)]" aria-hidden="true" />
            <input
              ref={importInputRef}
              type="file"
              accept=".yaml,.yml,.json"
              onChange={handleImportFile}
              className="hidden"
            />
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[11.5px]"
              onClick={() => importInputRef.current?.click()}
            >
              <Upload className="h-3 w-3" />
              Import
            </Button>
            <Button variant="ghost" size="sm" className="h-7 px-2 text-[11.5px]" onClick={handleExportYaml}>
              <Download className="h-3 w-3" />
              YAML
            </Button>
            <Button variant="ghost" size="sm" className="h-7 px-2 text-[11.5px]" onClick={handleExportJson}>
              JSON
            </Button>
          </div>
        </div>

        {/* Live Compute, Throughput & VRAM Estimator Row */}
        <div className="space-y-2 bg-[var(--bg-subtle)]/45 px-4 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <div className="flex flex-wrap items-center gap-2.5">
              <label className="flex items-center gap-1.5">
                <Cpu className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <select
                  value={gpuProfile}
                  onChange={(e) => setGpuProfile(e.target.value as GpuProfileId)}
                  aria-label="Profil GPU cible pour estimation"
                  className="font-mono-num h-7 rounded-[8px] border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-[11.5px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                >
                  {Object.values(GPU_PROFILES).map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.label}
                    </option>
                  ))}
                </select>
              </label>

              <span className="font-mono-num inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                <Clock className="h-3.5 w-3.5 text-[var(--accent)]" />
                {formatEstDuration(estimate.totalMinutes)}
              </span>

              <Badge
                tone={
                  estimate.vramRisk === "oom"
                    ? "fail"
                    : estimate.vramRisk === "tight"
                      ? "warn"
                      : "pass"
                }
                mono
              >
                VRAM ~{estimate.peakVramGb} / {GPU_PROFILES[gpuProfile].vramGb} Go
              </Badge>
            </div>

            {/* Pipeline Throughput Summary */}
            <div className="font-mono-num flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
              <span>
                <strong className="text-[var(--text-primary)]">{estimate.scaffoldsDiffused}</strong>{" "}
                diffusés
              </span>
              <span className="text-[var(--text-muted)]">→</span>
              <span>
                <strong className="text-[var(--text-primary)]">{estimate.scaffoldsKept}</strong> sq.
              </span>
              <span className="text-[var(--text-muted)]">→</span>
              <span>
                <strong className="text-[var(--text-primary)]">{estimate.mpnnSequences}</strong> MPNN
              </span>
              <span className="text-[var(--text-muted)]">→</span>
              <span>
                <strong className="text-[var(--text-primary)]">{estimate.chaiCandidates}</strong>{" "}
                Chai-1
              </span>
              {estimate.boltz2Candidates > 0 && (
                <>
                  <span className="text-[var(--text-muted)]">→</span>
                  <span>
                    <strong className="text-[var(--text-primary)]">
                      {estimate.boltz2Candidates}
                    </strong>{" "}
                    Boltz-2
                  </span>
                </>
              )}
              {estimate.mdSimulations > 0 && (
                <>
                  <span className="text-[var(--text-muted)]">→</span>
                  <span>
                    <strong className="text-[var(--status-pass)]">{estimate.mdSimulations}</strong> MD
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Stacked Stage Runtime Breakdown Bar */}
          <div className="flex items-center gap-3">
            <div className="flex h-2 flex-1 overflow-hidden rounded-full bg-[var(--bg-hover)]">
              {estimate.slices.map((s) => (
                <div
                  key={s.stage}
                  style={{ width: `${s.pct}%`, backgroundColor: s.color }}
                  title={`${s.label} : ${formatEstDuration(s.minutes)} (${Math.round(s.pct)}%)`}
                  className="h-full transition-all duration-200"
                />
              ))}
            </div>
            <div className="font-mono-num hidden shrink-0 items-center gap-2.5 text-[10.5px] text-[var(--text-muted)] lg:flex">
              {estimate.slices.map((s) => (
                <span key={s.stage} className="inline-flex items-center gap-1">
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: s.color }}
                  />
                  <span>{s.label}</span>
                  <span className="text-[var(--text-secondary)]">
                    {Math.max(1, Math.round(s.minutes))}m
                  </span>
                </span>
              ))}
            </div>
          </div>

          {/* Live Config Warnings */}
          {estimate.warnings.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-[var(--status-warn)]">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{estimate.warnings.join(" · ")}</span>
            </div>
          )}
        </div>
      </div>

      {/* Interactive 11-stage DAG */}
      {consoleState !== "expanded" && (
        <PipelineDag
          selectedStage={selectedStage}
          onSelectStage={setSelectedStage}
          stageEnabled={stageEnabled}
          onToggleStage={handleToggleStage}
          errorsByStage={errorsByStage}
          activeJobStatus={liveJobStatus}
        />
      )}

      {/* Main Resizable Parameter Editor + Console Workspace (Floating Bento Cards) */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-6 pb-5">
        {consoleState === "collapsed" ? (
          <>
            <div className="bento-card flex min-h-0 flex-1 flex-col overflow-hidden">
              <ParameterPanel
                form={form}
                selectedStage={selectedStage}
                targets={targets}
                ligands={ligands}
                errorsByStage={errorsByStage}
              />
            </div>
            <div className="bento-card shrink-0 overflow-hidden">
              <LiveConsole
                draftConfig={watchedConfig}
                isValid={totalErrors === 0}
                collapsed
                onToggleCollapse={() => setConsoleState("split")}
                onJobStatusChange={setLiveJobStatus}
              />
            </div>
          </>
        ) : consoleState === "expanded" ? (
          <div className="bento-card flex min-h-0 flex-1 flex-col overflow-hidden">
            <LiveConsole
              draftConfig={watchedConfig}
              isValid={totalErrors === 0}
              expanded
              onToggleCollapse={() => setConsoleState("collapsed")}
              onToggleExpand={() => setConsoleState("split")}
              onJobStatusChange={setLiveJobStatus}
            />
          </div>
        ) : (
          <PanelGroup direction="vertical" autoSaveId="optobind-pipeline-v-v3">
            <Panel defaultSize={62} minSize={24}>
              <div className="bento-card flex h-full min-h-0 flex-col overflow-hidden">
                <ParameterPanel
                  form={form}
                  selectedStage={selectedStage}
                  targets={targets}
                  ligands={ligands}
                  errorsByStage={errorsByStage}
                />
              </div>
            </Panel>
            <PanelResizeHandle />
            <Panel defaultSize={38} minSize={18}>
              <div className="bento-card flex h-full min-h-0 flex-col overflow-hidden">
                <LiveConsole
                  draftConfig={watchedConfig}
                  isValid={totalErrors === 0}
                  onToggleCollapse={() => setConsoleState("collapsed")}
                  onToggleExpand={() => setConsoleState("expanded")}
                  onJobStatusChange={setLiveJobStatus}
                />
              </div>
            </Panel>
          </PanelGroup>
        )}
      </div>

      {/* Save / Duplicate Preset Dialog */}
      <Dialog open={saveDialogOpen} onOpenChange={setSaveDialogOpen}>
        <DialogContent
          title="Enregistrer un preset"
          description="Sauvegardez l'ensemble de vos paramètres courants pour une reproductibilité totale."
        >
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]">
                Nom du preset
              </label>
              <input
                type="text"
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                placeholder="ex. Biosenseur Zn²⁺ Production"
                className="h-[var(--control-height)] w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]">
                Description (optionnelle)
              </label>
              <textarea
                rows={2}
                value={presetDesc}
                onChange={(e) => setPresetDesc(e.target.value)}
                placeholder="Objectif scientifique, compromis vitesse / précision..."
                className="w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="ghost" size="sm" onClick={() => setSaveDialogOpen(false)}>
                Annuler
              </Button>
              <Button variant="primary" size="sm" onClick={() => handleSavePreset(false)}>
                <Save className="h-3.5 w-3.5" />
                Enregistrer
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Visual Config Diff Modal */}
      <ConfigDiffModal
        open={diffOpen}
        onOpenChange={setDiffOpen}
        draftConfig={watchedConfig}
        presets={presets}
        initialPresetId={activePresetId || presets[0]?.id}
        onApplyPreset={applyPreset}
      />
    </div>
  );
}
