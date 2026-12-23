import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, type FieldErrors } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import yaml from "js-yaml";
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Download,
  GitCompare,
  Save,
  Terminal,
  Trash2,
  Upload,
} from "lucide-react";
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

  const [selectedStage, setSelectedStage] = useState<StageId | "all">("all");
  const [activePresetId, setActivePresetId] = useState<string>("");
  const [diffOpen, setDiffOpen] = useState(false);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [presetDesc, setPresetDesc] = useState("");
  const [showConsole, setShowConsole] = useState(true);
  const [liveJobStatus, setLiveJobStatus] = useState<JobStatus | null>(null);
  const [toastMsg, setToastMsg] = useState<{ tone: "pass" | "fail"; text: string } | null>(null);

  const importInputRef = useRef<HTMLInputElement | null>(null);
  const lastSyncedJsonRef = useRef<string>("");

  const form = useForm<PipelineConfig>({
    resolver: zodResolver(pipelineConfigSchema),
    defaultValues: draftConfig,
    mode: "onChange",
  });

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

  // Watched stage toggle flags for DAG
  const preFilterEnabled = form.watch("pre_filter.enabled");
  const expressEnabled = form.watch("alphafold.express_funnel");
  const refineEnabled = form.watch("refinement.enabled");
  const allosteryEnabled = form.watch("allostery.enabled");
  const switchEnabled = form.watch("refinement.multistate_switch");
  const boltz2Enabled = form.watch("boltz2.enabled");
  const maturationEnabled = form.watch("refinement.boltz2_maturation");
  const mdEnabled = form.watch("md.enabled");

  const stageEnabled: Record<StageId, boolean> = useMemo(
    () => ({
      boltzgen: true,
      ligandmpnn: true,
      prefilter: Boolean(preFilterEnabled),
      chai_express: Boolean(expressEnabled),
      chai_hq: true,
      auto_refine: Boolean(refineEnabled),
      allostery: Boolean(allosteryEnabled),
      switch_design: Boolean(switchEnabled),
      boltz2: Boolean(boltz2Enabled),
      maturation: Boolean(maturationEnabled),
      md_reporting: Boolean(mdEnabled),
    }),
    [
      preFilterEnabled,
      expressEnabled,
      refineEnabled,
      allosteryEnabled,
      switchEnabled,
      boltz2Enabled,
      maturationEnabled,
      mdEnabled,
    ],
  );

  const handleToggleStage = (stage: StageId, enabled: boolean) => {
    const path = STAGE_TOGGLE_PATHS[stage];
    if (!path) return;
    form.setValue(path, enabled, { shouldDirty: true, shouldValidate: true });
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
    const name = presetName.trim() || (asDuplicate && activePreset ? `${activePreset.name} (copie)` : "");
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
        subtitle="DAG interactif 11 étapes, éditeur de paramètres Zod & console d'exécution SSE"
        actions={
          <>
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
              variant={showConsole ? "secondary" : "ghost"}
              size="sm"
              onClick={() => setShowConsole((v) => !v)}
            >
              <Terminal className="h-3.5 w-3.5" />
              Console
            </Button>
          </>
        }
      />

      {/* Presets & Reproducibility Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-rail)] px-4 py-2">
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
            className="h-7 min-w-[200px] rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
          >
            <option value="">— Brouillon personnalisé —</option>
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.source === "builtin" ? "Intégré" : "Perso"})
              </option>
            ))}
          </select>

          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setPresetName(activePreset?.source === "user" ? activePreset.name : "");
              setPresetDesc(activePreset?.description || "");
              setSaveDialogOpen(true);
            }}
          >
            <Save className="h-3.5 w-3.5" />
            Sauvegarder
          </Button>
          <Button variant="ghost" size="sm" onClick={handleDuplicateActive} title="Dupliquer">
            <Copy className="h-3.5 w-3.5" />
            Dupliquer
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={!activePreset || activePreset.source !== "user"}
            onClick={handleDeleteActive}
            title="Supprimer le preset utilisateur"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={presets.length === 0}
            onClick={() => setDiffOpen(true)}
          >
            <GitCompare className="h-3.5 w-3.5" />
            Comparer (Diff)
          </Button>
        </div>

        <div className="flex items-center gap-1.5">
          <input
            ref={importInputRef}
            type="file"
            accept=".yaml,.yml,.json"
            onChange={handleImportFile}
            className="hidden"
          />
          <Button variant="ghost" size="sm" onClick={() => importInputRef.current?.click()}>
            <Upload className="h-3.5 w-3.5" />
            Importer
          </Button>
          <Button variant="ghost" size="sm" onClick={handleExportYaml}>
            <Download className="h-3.5 w-3.5" />
            YAML
          </Button>
          <Button variant="ghost" size="sm" onClick={handleExportJson}>
            <Download className="h-3.5 w-3.5" />
            JSON
          </Button>
        </div>
      </div>

      {/* Interactive 11-stage DAG */}
      <PipelineDag
        selectedStage={selectedStage}
        onSelectStage={setSelectedStage}
        stageEnabled={stageEnabled}
        onToggleStage={handleToggleStage}
        errorsByStage={errorsByStage}
        activeJobStatus={liveJobStatus}
      />

      {/* Dynamic Parameter Editor */}
      <ParameterPanel
        form={form}
        selectedStage={selectedStage}
        targets={targets}
        ligands={ligands}
        errorsByStage={errorsByStage}
      />

      {/* Live SSE Execution Console */}
      {showConsole && (
        <LiveConsole
          draftConfig={form.getValues()}
          isValid={totalErrors === 0}
          onJobStatusChange={setLiveJobStatus}
        />
      )}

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
        draftConfig={form.getValues()}
        presets={presets}
        initialPresetId={activePresetId || presets[0]?.id}
        onApplyPreset={applyPreset}
      />
    </div>
  );
}
