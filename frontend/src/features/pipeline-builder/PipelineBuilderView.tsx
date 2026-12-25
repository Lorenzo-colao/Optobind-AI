import { useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Controller, useForm, type FieldErrors } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import yaml from "js-yaml";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Download,
  FlaskConical,
  GitCompare,
  Loader2,
  MoreHorizontal,
  Play,
  Save,
  SlidersHorizontal,
  Target,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api } from "@/api/client";
import type { ExecMode, PresetItem } from "@/api/types";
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
  cn,
} from "@/ui/design-system";
import { ConfigDiffModal } from "./ConfigDiffModal";
import {
  estimateCampaignCost,
  formatEstDuration,
  GPU_PROFILES,
  type GpuProfileId,
} from "./computeEstimator";
import { PARAMETER_FIELDS, STAGE_TOGGLE_PATHS } from "./fieldCatalog";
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

function inferGpuProfile(gpuName?: string | null): GpuProfileId | null {
  if (!gpuName) return null;
  const up = gpuName.toUpperCase();
  if (up.includes("L4")) return "l4_24";
  if (up.includes("T4")) return "t4_16";
  if (up.includes("A100") && up.includes("80")) return "a100_80";
  if (up.includes("A100")) return "a100_40";
  return null;
}

const EXEC_MODES: Array<{ id: ExecMode; label: string }> = [
  { id: "colab", label: "Colab" },
  { id: "local_wsl", label: "Local" },
  { id: "dry_run", label: "Dry-Run" },
];

export function PipelineBuilderView() {
  const queryClient = useQueryClient();
  const mockMode = useStudioStore((s) => s.mockMode);
  const draftConfig = useStudioStore((s) => s.draftConfig);
  const setDraftConfig = useStudioStore((s) => s.setDraftConfig);
  const liveJobStatus = useStudioStore((s) => s.liveJobStatus);
  const setActiveJobId = useStudioStore((s) => s.setActiveJobId);
  const setActiveJobMeta = useStudioStore((s) => s.setActiveJobMeta);
  const setLiveJobStatus = useStudioStore((s) => s.setLiveJobStatus);
  const setLiveJobError = useStudioStore((s) => s.setLiveJobError);
  const setActiveView = useStudioStore((s) => s.setActiveView);
  const setColabModalOpen = useStudioStore((s) => s.setColabModalOpen);

  const [selectedStage, setSelectedStage] = useState<StageId | "all">("boltzgen");
  const [activePresetId, setActivePresetId] = useState<string>("");
  const [activeProfile, setActiveProfile] = useState<"express" | "standard" | "a100_prod" | null>(
    null,
  );
  const [execMode, setExecMode] = useState<ExecMode>(mockMode ? "dry_run" : "colab");
  const [runIdInput, setRunIdInput] = useState("");
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [diffOpen, setDiffOpen] = useState(false);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [presetDesc, setPresetDesc] = useState("");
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

  useEffect(() => {
    const serialized = JSON.stringify(draftConfig);
    if (serialized !== lastSyncedJsonRef.current) {
      lastSyncedJsonRef.current = serialized;
      form.reset(draftConfig);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftConfig]);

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

  const detectedGpu = inferGpuProfile(workspaceQuery.data?.colab?.gpu_name);
  const effectiveGpuProfile: GpuProfileId = detectedGpu ?? "a100_80";

  const presets = presetsQuery.data ?? [];
  const targets = workspaceQuery.data?.targets ?? [];
  const ligands = useMemo(
    () => (workspaceQuery.data?.ligands ?? []).filter((l) => !l.name.toLowerCase().endsWith(".pdb")),
    [workspaceQuery.data?.ligands],
  );

  const activePreset = useMemo(
    () => presets.find((p) => p.id === activePresetId) ?? null,
    [presets, activePresetId],
  );

  const estimate = useMemo(
    () => estimateCampaignCost(watchedConfig, effectiveGpuProfile),
    [watchedConfig, effectiveGpuProfile],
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
    setActivePresetId("");
    setActiveProfile(profile);
    flashToast(
      "pass",
      profile === "express"
        ? "Profil Express appliqué"
        : profile === "standard"
          ? "Profil Standard appliqué"
          : "Profil Production appliqué",
    );
  };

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

  const isRunning =
    liveJobStatus?.status === "running" ||
    liveJobStatus?.status === "starting" ||
    liveJobStatus?.status === "queued";

  const handleLaunch = async () => {
    setLaunchError(null);
    setLiveJobError(null);
    setLaunching(true);
    const currentCfg = form.getValues();
    const chosenId =
      runIdInput.trim() ||
      `camp_${new Date().toISOString().slice(11, 19).replace(/:/g, "")}`;
    try {
      const res = await api.startJob({
        run_id: chosenId,
        execution_mode: execMode,
        config: currentCfg,
        target: currentCfg.inputs.target,
        ligand: currentCfg.inputs.ligand,
      });
      setActiveJobMeta({
        runId: res.run_id,
        execMode,
        target: currentCfg.inputs.target,
        ligand: currentCfg.inputs.ligand,
        config: structuredClone(currentCfg),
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
        run_kind: "de_novo",
      });
      setActiveJobId(res.run_id);
      setRunIdInput("");
      setActiveView("live-run");
    } catch (err) {
      setLaunchError(err instanceof Error ? err.message : String(err));
    } finally {
      setLaunching(false);
    }
  };

  const applyPreset = (preset: PresetItem) => {
    const merged = mergePipelineConfig(preset.config as unknown as Record<string, unknown>);
    lastSyncedJsonRef.current = JSON.stringify(merged);
    form.reset(merged);
    setDraftConfig(merged);
    setActivePresetId(preset.id);
    setActiveProfile(null);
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

  const colabConnected = Boolean(workspaceQuery.data?.colab?.connected);
  const enabledStageCount = useMemo(
    () => Object.values(stageEnabled).filter(Boolean).length,
    [stageEnabled],
  );
  const unifiedProfileValue = activeProfile
    ? `profile:${activeProfile}`
    : activePresetId
      ? `preset:${activePresetId}`
      : "";

  const handleUnifiedProfileChange = (val: string) => {
    if (!val) {
      setActiveProfile(null);
      setActivePresetId("");
      return;
    }
    if (val.startsWith("profile:")) {
      const id = val.slice("profile:".length) as "express" | "standard" | "a100_prod";
      applyIntensityProfile(id);
      return;
    }
    if (val.startsWith("preset:")) {
      const id = val.slice("preset:".length);
      const preset = presets.find((p) => p.id === id);
      if (preset) applyPreset(preset);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <input
        ref={importInputRef}
        type="file"
        accept=".yaml,.yml,.json"
        onChange={handleImportFile}
        className="hidden"
      />

      {/* Top Editorial Command Header — Clear Primary Launch Action */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-4 border-b border-[var(--border)] bg-[var(--bg-surface)] px-7 py-4">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-[var(--font-display)] text-[20px] font-bold leading-tight tracking-[-0.025em] text-[var(--text-primary)]">
              Pipeline Studio
            </h1>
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
            {totalErrors > 0 && (
              <Badge tone="fail" mono>
                <AlertCircle className="h-3 w-3" />
                {totalErrors} erreur{totalErrors > 1 ? "s" : ""}
              </Badge>
            )}
          </div>
          <p className="text-[12.5px] leading-snug text-[var(--text-secondary)]">
            Choisissez votre cible, ajustez les étapes actives et lancez la campagne GPU.
          </p>
        </div>

        {/* Clean Launch Controls directly in Header (Zero Console Drawer!) */}
        <div className="flex shrink-0 flex-wrap items-center gap-2.5">
          {isRunning && (
            <button
              type="button"
              onClick={() => setActiveView("live-run")}
              className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-[9px] bg-[var(--accent-soft)] px-3 text-[12.5px] font-medium text-[var(--accent)] transition-opacity hover:opacity-90"
            >
              <Activity className="h-3.5 w-3.5 animate-pulse" />
              <span>Run en cours →</span>
            </button>
          )}

          {/* Execution Target Segmented Control */}
          <div className="seg-track" role="radiogroup" aria-label="Mode d'exécution">
            {EXEC_MODES.map((m) => {
              const active = execMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-active={active}
                  onClick={() => setExecMode(m.id)}
                  className="seg-item h-7 px-2.5 text-[12px]"
                >
                  {m.id === "colab" && (
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        colabConnected ? "bg-[var(--status-pass)]" : "bg-[var(--text-muted)]/50",
                      )}
                    />
                  )}
                  <span>{m.label}</span>
                </button>
              );
            })}
          </div>

          {/* Tidy Config & Presets Menu */}
          <Popover.Root>
            <Popover.Trigger asChild>
              <Button variant="secondary" size="sm" className="h-9 px-3 text-[12.5px]">
                <MoreHorizontal className="h-3.5 w-3.5" />
                <span>Config</span>
                <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              </Button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="end"
                sideOffset={6}
                className="z-50 w-[240px] rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-2 text-[13px] text-[var(--text-primary)]"
                style={{ boxShadow: "var(--shadow-popover)" }}
              >
                <div className="px-2.5 py-1.5">
                  <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-muted)]">
                    Nom du run (optionnel)
                  </label>
                  <input
                    type="text"
                    value={runIdInput}
                    onChange={(e) => setRunIdInput(e.target.value)}
                    placeholder="Auto (ex. camp_180512)"
                    className="font-mono-num h-8 w-full rounded-[8px] border border-[var(--border)] bg-[var(--bg-track)] px-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>

                <div className="my-1.5 h-px bg-[var(--border)]" />

                <button
                  type="button"
                  onClick={() => {
                    setPresetName(activePreset?.source === "user" ? activePreset.name : "");
                    setPresetDesc(activePreset?.description || "");
                    setSaveDialogOpen(true);
                  }}
                  className="flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left text-[12.5px] hover:bg-[var(--bg-hover)]"
                >
                  <Save className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>Sauvegarder en preset</span>
                </button>
                <button
                  type="button"
                  onClick={handleDuplicateActive}
                  className="flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left text-[12.5px] hover:bg-[var(--bg-hover)]"
                >
                  <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>Dupliquer la config</span>
                </button>
                <button
                  type="button"
                  disabled={presets.length === 0}
                  onClick={() => setDiffOpen(true)}
                  className="flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left text-[12.5px] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                >
                  <GitCompare className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>Comparer avec un preset</span>
                </button>
                {activePreset?.source === "user" && (
                  <button
                    type="button"
                    onClick={handleDeleteActive}
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left text-[12.5px] text-[var(--status-fail)] hover:bg-[var(--status-fail-soft)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Supprimer ce preset</span>
                  </button>
                )}

                <div className="my-1.5 h-px bg-[var(--border)]" />

                <button
                  type="button"
                  onClick={() => importInputRef.current?.click()}
                  className="flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left text-[12.5px] hover:bg-[var(--bg-hover)]"
                >
                  <Upload className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>Importer YAML / JSON</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportYaml}
                  className="flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left text-[12.5px] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>Exporter YAML</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportJson}
                  className="flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left text-[12.5px] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>Exporter JSON</span>
                </button>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>

          {/* Primary Campaign Launch CTA */}
          <Button
            variant="primary"
            size="sm"
            className="h-9 px-4 text-[13px] font-semibold"
            onClick={handleLaunch}
            disabled={launching || totalErrors > 0}
          >
            {launching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5 fill-current" />
            )}
            <span>{launching ? "Lancement…" : "Lancer la campagne"}</span>
          </Button>
        </div>
      </header>

      {/* Main Content */}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden px-7 py-4">
        {/* Launch Error Banner (only visible on launch failure, with quick Colab action if relevant) */}
        {launchError && (
          <div className="flex shrink-0 items-center justify-between gap-3 rounded-[10px] border border-[var(--status-fail)]/30 bg-[var(--status-fail-soft)] px-4 py-2.5 text-[12.5px] text-[var(--status-fail)]">
            <div className="flex min-w-0 items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span className="truncate">{launchError}</span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {launchError.toLowerCase().includes("colab") && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="h-7 px-2.5 text-[11.5px]"
                  onClick={() => setColabModalOpen(true)}
                >
                  Connecter Colab
                </Button>
              )}
              <button
                type="button"
                onClick={() => setLaunchError(null)}
                className="cursor-pointer rounded-md p-1 hover:bg-[var(--status-fail)]/15"
                aria-label="Fermer l'alerte"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Unified Single-Surface Campaign Setup Ribbon */}
        <section className="bento-card shrink-0 overflow-hidden">
          <div className="grid grid-cols-1 divide-y divide-[var(--border)]/70 lg:grid-cols-12 lg:divide-x lg:divide-y-0">
            {/* Segment 1 (6 cols): Target PDB & Fluorophore SDF */}
            <div className="flex flex-col justify-between gap-3 px-5 py-4 lg:col-span-6">
              <div className="flex items-center justify-between text-[12px] font-medium text-[var(--text-secondary)]">
                <span>Système cible</span>
                <span className="font-mono-num text-[11.5px] text-[var(--text-muted)]">
                  {watchedConfig.design.min_length}–{watchedConfig.design.max_length} AA · pH {watchedConfig.design.pH}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <Controller
                  control={form.control}
                  name="inputs.target"
                  render={({ field }) => {
                    const curVal = String(field.value ?? "");
                    const hasCur = targets.some((t) => t.path === curVal);
                    return (
                      <label className="min-w-0">
                        <span className="mb-1 flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-muted)]">
                          <Target className="h-3 w-3 text-[var(--accent)]" />
                          Cible PDB
                        </span>
                        <select
                          value={hasCur ? curVal : ""}
                          onChange={(e) => {
                            if (e.target.value) field.onChange(e.target.value);
                          }}
                          className="ui-select font-mono-num h-9 w-full truncate px-2.5 text-[12.5px]"
                        >
                          {!hasCur && (
                            <option value="">
                              {curVal ? curVal.split(/[\\/]/).pop() : "— Choisir PDB —"}
                            </option>
                          )}
                          {targets.map((t) => (
                            <option key={t.path} value={t.path}>
                              {t.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  }}
                />

                <Controller
                  control={form.control}
                  name="inputs.ligand"
                  render={({ field }) => {
                    const curVal = String(field.value ?? "");
                    const hasCur = ligands.some((l) => l.path === curVal);
                    return (
                      <label className="min-w-0">
                        <span className="mb-1 flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-muted)]">
                          <FlaskConical className="h-3 w-3 text-[var(--status-pass)]" />
                          Fluorophore SDF
                        </span>
                        <select
                          value={hasCur ? curVal : ""}
                          onChange={(e) => field.onChange(e.target.value)}
                          className="ui-select font-mono-num h-9 w-full truncate px-2.5 text-[12.5px]"
                        >
                          <option value="">Auto (embarqué PDB)</option>
                          {curVal && !hasCur && (
                            <option value={curVal}>{curVal.split(/[\\/]/).pop()}</option>
                          )}
                          {ligands.map((l) => (
                            <option key={l.path} value={l.path}>
                              {l.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  }}
                />
              </div>
            </div>

            {/* Segment 2 (4 cols): Unified Profile & Preset Dropdown */}
            <div className="flex flex-col justify-between gap-3 px-5 py-4 lg:col-span-4">
              <div className="flex items-center justify-between gap-2 text-[12px] font-medium text-[var(--text-secondary)]">
                <span className="inline-flex items-center gap-1.5">
                  <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--accent)]" />
                  Profil de campagne
                </span>
                <span className="font-mono-num text-[11.5px] text-[var(--text-muted)]">
                  {watchedConfig.design.n_variants} sq. · {enabledStageCount}/11 étapes
                </span>
              </div>

              <label className="min-w-0">
                <span className="mb-1 block text-[11.5px] font-medium text-[var(--text-muted)]">
                  Profil ou preset
                </span>
                <select
                  value={unifiedProfileValue}
                  onChange={(e) => handleUnifiedProfileChange(e.target.value)}
                  aria-label="Choisir un profil de campagne ou un preset"
                  className="ui-select h-9 w-full truncate px-2.5 text-[12.5px] font-medium"
                >
                  <option value="">Personnalisé</option>
                  <optgroup label="Profils rapides">
                    <option value="profile:express">Express — 3 squelettes</option>
                    <option value="profile:standard">Standard — 6 squelettes</option>
                    <option value="profile:a100_prod">Production — 12 squelettes</option>
                  </optgroup>
                  {presets.length > 0 && (
                    <optgroup label="Presets enregistrés">
                      {presets.map((p) => (
                        <option key={p.id} value={`preset:${p.id}`}>
                          {p.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </label>
            </div>

            {/* Segment 3 (2 cols): Minimal Calibrated Duration & Auto-VRAM Readout */}
            <div className="flex flex-col justify-between gap-2 px-5 py-4 lg:col-span-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] font-medium text-[var(--text-secondary)]">
                  <Clock className="h-3.5 w-3.5 text-[var(--accent)]" />
                  Estimation
                </span>
                {estimate.warnings.length > 0 && (
                  <span
                    className="inline-flex shrink-0 items-center text-[var(--status-warn)]"
                    title={estimate.warnings.join(" · ")}
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                  </span>
                )}
              </div>

              <div className="font-display-num text-[24px] font-bold leading-none tracking-[-0.03em] text-[var(--text-primary)]">
                {formatEstDuration(estimate.totalMinutes).replace(/^~/, "")}
              </div>

              <div className="font-mono-num truncate text-[12px] text-[var(--text-muted)]">
                ~{estimate.peakVramGb} Go VRAM ·{" "}
                <span className="text-[var(--text-secondary)]">
                  {detectedGpu ? GPU_PROFILES[detectedGpu].label : "auto"}
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Main 2-Column Full-Height Configuration Workspace (Zero Console Clutter!) */}
        <div className="flex min-h-0 flex-1 gap-4 overflow-hidden">
          <div className="hidden h-full w-[248px] shrink-0 md:block xl:w-[272px]">
            <PipelineDag
              selectedStage={selectedStage}
              onSelectStage={setSelectedStage}
              stageEnabled={stageEnabled}
              onToggleStage={handleToggleStage}
              errorsByStage={errorsByStage}
            />
          </div>

          <div className="bento-card flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <ParameterPanel
              form={form}
              selectedStage={selectedStage}
              targets={targets}
              ligands={ligands}
              errorsByStage={errorsByStage}
            />
          </div>
        </div>
      </div>

      {/* Save / Duplicate Preset Dialog */}
      <Dialog open={saveDialogOpen} onOpenChange={setSaveDialogOpen}>
        <DialogContent
          title="Enregistrer un preset"
          description="Sauvegardez l'ensemble de vos paramètres courants pour une reproductibilité totale."
        >
          <div className="space-y-3.5">
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-[var(--text-secondary)]">
                Nom du preset
              </label>
              <input
                type="text"
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                placeholder="ex. Biosenseur Ca²⁺ Production"
                className="h-9 w-full rounded-[9px] border border-[var(--border)] bg-[var(--bg-control)] px-3 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-[var(--text-secondary)]">
                Description (optionnelle)
              </label>
              <textarea
                rows={2}
                value={presetDesc}
                onChange={(e) => setPresetDesc(e.target.value)}
                placeholder="Objectif scientifique, compromis vitesse / précision…"
                className="w-full rounded-[9px] border border-[var(--border)] bg-[var(--bg-control)] px-3 py-2 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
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
