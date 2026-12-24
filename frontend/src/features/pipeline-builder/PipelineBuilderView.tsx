import { useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { useForm, type FieldErrors } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import yaml from "js-yaml";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Cpu,
  Download,
  Flame,
  Gauge,
  GitCompare,
  MoreHorizontal,
  Save,
  SlidersHorizontal,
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

function inferGpuProfile(gpuName?: string | null): GpuProfileId | null {
  if (!gpuName) return null;
  const up = gpuName.toUpperCase();
  if (up.includes("L4")) return "l4_24";
  if (up.includes("T4")) return "t4_16";
  if (up.includes("A100") && up.includes("80")) return "a100_80";
  if (up.includes("A100")) return "a100_40";
  return null;
}

export function PipelineBuilderView() {
  const queryClient = useQueryClient();
  const mockMode = useStudioStore((s) => s.mockMode);
  const draftConfig = useStudioStore((s) => s.draftConfig);
  const setDraftConfig = useStudioStore((s) => s.setDraftConfig);
  const activeJobId = useStudioStore((s) => s.activeJobId);

  // Default to stage 1 ("boltzgen") so users see a focused, uncluttered form right away
  const [selectedStage, setSelectedStage] = useState<StageId | "all">("boltzgen");
  const [activePresetId, setActivePresetId] = useState<string>("");
  const [activeProfile, setActiveProfile] = useState<"express" | "standard" | "a100_prod" | null>(
    null,
  );
  const [gpuProfile, setGpuProfile] = useState<GpuProfileId>("a100_40");
  const [gpuUserPinned, setGpuUserPinned] = useState(false);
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

  // Auto-match GPU estimator to live connected Colab GPU unless user manually picked one
  const detectedGpu = inferGpuProfile(workspaceQuery.data?.colab?.gpu_name);
  useEffect(() => {
    if (!gpuUserPinned && detectedGpu) {
      setGpuProfile(detectedGpu);
    }
  }, [detectedGpu, gpuUserPinned]);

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

  const isRunning =
    liveJobStatus?.status === "running" ||
    liveJobStatus?.status === "starting" ||
    liveJobStatus?.status === "queued";

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Hidden file input for Import YAML/JSON */}
      <input
        ref={importInputRef}
        type="file"
        accept=".yaml,.yml,.json"
        onChange={handleImportFile}
        className="hidden"
      />

      {/* Airy Header matching Vue d'ensemble */}
      <PanelHeader
        title="Pipeline Studio"
        subtitle="Configuration des étapes, estimation GPU et lancement des campagnes"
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
                {totalErrors} erreur{totalErrors > 1 ? "s" : ""}
              </Badge>
            ) : (
              <Badge tone="pass">
                <CheckCircle2 className="h-3 w-3" />
                Valide
              </Badge>
            )}

            {/* Single tidy Actions menu (replaces 7 noisy toolbar buttons) */}
            <Popover.Root>
              <Popover.Trigger asChild>
                <Button variant="secondary" size="sm">
                  <MoreHorizontal className="h-3.5 w-3.5" />
                  <span>Config</span>
                  <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                </Button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  align="end"
                  sideOffset={6}
                  className="z-50 w-[215px] rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1.5 text-[12.5px] text-[var(--text-primary)]"
                  style={{ boxShadow: "var(--shadow-popover)" }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setPresetName(activePreset?.source === "user" ? activePreset.name : "");
                      setPresetDesc(activePreset?.description || "");
                      setSaveDialogOpen(true);
                    }}
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <Save className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>Sauvegarder en preset</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDuplicateActive}
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span>Dupliquer la config</span>
                  </button>
                  <button
                    type="button"
                    disabled={presets.length === 0}
                    onClick={() => setDiffOpen(true)}
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  >
                    <GitCompare className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span>Comparer avec un preset</span>
                  </button>
                  {activePreset?.source === "user" && (
                    <button
                      type="button"
                      onClick={handleDeleteActive}
                      className="flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left text-[var(--status-fail)] hover:bg-[var(--status-fail-soft)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Supprimer ce preset</span>
                    </button>
                  )}

                  <div className="my-1.5 h-px bg-[var(--border)]" />

                  <button
                    type="button"
                    onClick={() => importInputRef.current?.click()}
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <Upload className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span>Importer YAML / JSON</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportYaml}
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span>Exporter YAML</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportJson}
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span>Exporter JSON</span>
                  </button>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>

            <Button
              variant={consoleState !== "collapsed" ? "primary" : "secondary"}
              size="sm"
              onClick={() =>
                setConsoleState((s) => (s === "collapsed" ? "split" : "collapsed"))
              }
            >
              <Terminal className="h-3.5 w-3.5" />
              <span>Console</span>
              {isRunning && (
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
              )}
            </Button>
          </div>
        }
      />

      {/* Top 2-Card Bento Summary Row (same calm rhythm as Vue d'ensemble) */}
      <section className="mx-6 mb-4 grid shrink-0 grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left Card (6 cols): Preset & Intensity Profile */}
        <div className="bento-card flex flex-col justify-between gap-3 p-4 lg:col-span-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-[8px] bg-[var(--accent-soft)] text-[var(--accent)]">
                <SlidersHorizontal className="h-3.5 w-3.5" />
              </div>
              <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                Preset &amp; Intensité
              </span>
            </div>

            <select
              value={activePresetId}
              onChange={(e) => {
                const id = e.target.value;
                const p = presets.find((x) => x.id === id);
                if (p) applyPreset(p);
                else setActivePresetId("");
              }}
              aria-label="Sélectionner un preset"
              className="h-8 min-w-[200px] max-w-[260px] rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            >
              <option value="">Brouillon personnalisé</option>
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {(
              [
                {
                  id: "express",
                  label: "Express",
                  meta: "3 sq. · rapide",
                  icon: Zap,
                  color: "var(--status-warn)",
                },
                {
                  id: "standard",
                  label: "Standard",
                  meta: "6 sq. · équilibré",
                  icon: Gauge,
                  color: "var(--accent)",
                },
                {
                  id: "a100_prod",
                  label: "Production",
                  meta: "12 sq. · complet",
                  icon: Flame,
                  color: "var(--status-pass)",
                },
              ] as const
            ).map((p) => {
              const Icon = p.icon;
              const isSelected = activeProfile === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyIntensityProfile(p.id)}
                  className={cn(
                    "flex cursor-pointer items-center gap-2.5 rounded-[10px] border px-3 py-2 text-left transition-all",
                    isSelected
                      ? "border-[var(--accent)]/50 bg-[var(--accent-soft)]"
                      : "border-transparent bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)]",
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" style={{ color: p.color }} />
                  <div className="min-w-0">
                    <div className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                      {p.label}
                    </div>
                    <div className="truncate text-[11px] text-[var(--text-muted)]">{p.meta}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Card (6 cols): Calibrated GPU Runtime & VRAM Estimator */}
        <div className="bento-card flex flex-col justify-between gap-2.5 p-4 lg:col-span-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <div className="flex items-baseline gap-2">
                <Clock className="h-4 w-4 self-center text-[var(--accent)]" />
                <span className="font-display-num text-[22px] font-bold leading-none tracking-[-0.025em] text-[var(--text-primary)]">
                  {formatEstDuration(estimate.totalMinutes)}
                </span>
              </div>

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

            <label className="flex items-center gap-1.5">
              <Cpu className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              <select
                value={gpuProfile}
                onChange={(e) => {
                  setGpuUserPinned(true);
                  setGpuProfile(e.target.value as GpuProfileId);
                }}
                aria-label="Profil GPU pour estimation"
                className="font-mono-num h-7 rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              >
                {Object.values(GPU_PROFILES).map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Slim runtime breakdown bar + compact throughput flow */}
          <div className="space-y-1.5">
            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
              {estimate.slices.map((s) => (
                <div
                  key={s.stage}
                  style={{ width: `${s.pct}%`, backgroundColor: s.color }}
                  title={`${s.label} : ${formatEstDuration(s.minutes)} (${Math.round(s.pct)}%)`}
                  className="h-full transition-all duration-200"
                />
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--text-muted)]">
              <div className="font-mono-num flex flex-wrap items-center gap-1.5">
                <span>
                  <strong className="text-[var(--text-primary)]">{estimate.scaffoldsDiffused}</strong>{" "}
                  diff.
                </span>
                <span>→</span>
                <span>
                  <strong className="text-[var(--text-primary)]">{estimate.scaffoldsKept}</strong> sq.
                </span>
                <span>→</span>
                <span>
                  <strong className="text-[var(--text-primary)]">{estimate.chaiCandidates}</strong>{" "}
                  Chai-1
                </span>
                {estimate.boltz2Candidates > 0 && (
                  <>
                    <span>→</span>
                    <span>
                      <strong className="text-[var(--text-primary)]">
                        {estimate.boltz2Candidates}
                      </strong>{" "}
                      B2
                    </span>
                  </>
                )}
                {estimate.mdSimulations > 0 && (
                  <>
                    <span>→</span>
                    <span>
                      <strong className="text-[var(--status-pass)]">{estimate.mdSimulations}</strong>{" "}
                      MD
                    </span>
                  </>
                )}
              </div>

              {estimate.warnings.length > 0 && (
                <span className="inline-flex items-center gap-1 text-[11px] text-[var(--status-warn)]">
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  <span className="truncate max-w-[260px]" title={estimate.warnings.join(" · ")}>
                    {estimate.warnings[0]}
                  </span>
                </span>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Main 2-Column Bento Workspace: Vertical Stepper (Left) + Settings & Console (Right) */}
      <div className="flex min-h-0 flex-1 gap-4 overflow-hidden px-6 pb-5">
        {consoleState !== "expanded" && (
          <div className="hidden h-full w-[264px] shrink-0 md:block">
            <PipelineDag
              selectedStage={selectedStage}
              onSelectStage={setSelectedStage}
              stageEnabled={stageEnabled}
              onToggleStage={handleToggleStage}
              errorsByStage={errorsByStage}
              activeJobStatus={liveJobStatus}
            />
          </div>
        )}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden">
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
            <PanelGroup direction="vertical" autoSaveId="optobind-pipeline-v-v4">
              <Panel defaultSize={58} minSize={24}>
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
              <Panel defaultSize={42} minSize={20}>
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
                className="h-[var(--control-height)] w-full rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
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
                className="w-full rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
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
