import * as React from "react";
import * as Popover from "@radix-ui/react-popover";
import { useQuery, useMutation } from "@tanstack/react-query";
import { motion } from "framer-motion";
import {
  Activity,
  AlertCircle,
  Box,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Dna,
  Download,
  Eye,
  EyeOff,
  GitCompareArrows,
  Layers2,
  Loader2,
  Maximize2,
  Minimize2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Award,
} from "lucide-react";
import { api } from "@/api/client";
import type { DnaOptimizeResult, ExecMode, StructureKind, VariantRow } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import { Button, Switch, cn } from "@/ui/design-system";
import { MolstarViewport, type SuperposedStructure } from "./MolstarViewport";
import { kabschAlignStructureText } from "./kabschAlign";
import { SequenceRibbon } from "./SequenceRibbon";
import { PlddtChart } from "./PlddtChart";
import { PaeHeatmap } from "./PaeHeatmap";
import { MdTrajectoryChart } from "./MdTrajectoryChart";
import { fmtMetric, parseMetricNum, plddtColor } from "./molstarLoader";

export interface VariantInspectorProps {
  runId: string;
  variant: VariantRow | null;
  className?: string;
  rankIndex?: number | null;
  totalCount?: number;
  onPrevVariant?: () => void;
  onNextVariant?: () => void;
  isFocus3D?: boolean;
  onToggleFocus3D?: () => void;
}

type InspectorTab = "structure" | "pae" | "biophysics" | "dna";
type SuperposePairId = "holo_apo" | "md_holo_apo" | "chai_boltz2";

interface SuperposePairDef {
  id: SuperposePairId;
  label: string;
  refKind: StructureKind;
  refLabel: string;
  refColor: number;
  refCss: string;
  mobKind: StructureKind;
  mobLabel: string;
  mobColor: number;
  mobCss: string;
}

const SUPERPOSE_PAIRS: SuperposePairDef[] = [
  {
    id: "holo_apo",
    label: "Holo ↔ Apo",
    refKind: "predicted",
    refLabel: "Chai-1 Holo",
    refColor: 0x4f46e5,
    refCss: "#4f46e5",
    mobKind: "apo",
    mobLabel: "Apo (aligné)",
    mobColor: 0xf59e0b,
    mobCss: "#f59e0b",
  },
  {
    id: "md_holo_apo",
    label: "MD H↔A",
    refKind: "md_holo",
    refLabel: "MD Holo",
    refColor: 0x4f46e5,
    refCss: "#4f46e5",
    mobKind: "md_apo",
    mobLabel: "MD Apo (aligné)",
    mobColor: 0xf59e0b,
    mobCss: "#f59e0b",
  },
  {
    id: "chai_boltz2",
    label: "Chai ↔ B2",
    refKind: "predicted",
    refLabel: "Chai-1 Holo",
    refColor: 0x4f46e5,
    refCss: "#4f46e5",
    mobKind: "boltz2",
    mobLabel: "Boltz-2 (aligné)",
    mobColor: 0x10b981,
    mobCss: "#10b981",
  },
];

const STRUCTURE_LABELS: Array<{ kind: StructureKind; label: string; title: string }> = [
  { kind: "predicted", label: "Chai-1 Holo", title: "Structure prédite Chai-1 avec cible (Holo)" },
  { kind: "boltz2", label: "Boltz-2", title: "Validation croisée Boltz-2" },
  { kind: "apo", label: "Chai-1 Apo (sans cible)", title: "État sans cible (Apo)" },
  { kind: "md_holo", label: "MD Holo (310 K)", title: "Simulation dynamique OpenMM Holo 310 K" },
  { kind: "md_apo", label: "MD Apo (310 K)", title: "Simulation dynamique OpenMM Apo 310 K" },
  { kind: "scaffold", label: "Backbone initial", title: "Squelette généré initialement" },
];

function shortVariantLabel(variantName: string, runId?: string): string {
  if (runId && variantName.startsWith(`${runId}_`)) {
    return variantName.slice(runId.length + 1);
  }
  const idx = variantName.indexOf("scaffold_");
  if (idx > 0) return variantName.slice(idx);
  return variantName;
}

const INSPECTOR_TABS: Array<{
  id: InspectorTab;
  label: string;
  title: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "structure", label: "Structure 3D", title: "Structure 3D & séquence", icon: Box },
  { id: "pae", label: "PAE & pLDDT", title: "Matrice PAE & profil pLDDT", icon: Activity },
  { id: "biophysics", label: "Biophysique", title: "Biophysique & métriques", icon: SlidersHorizontal },
  { id: "dna", label: "ADN", title: "Synthèse ADN & codons", icon: Dna },
];

interface ThresholdGaugeProps {
  label: string;
  value: number | null;
  unit?: string;
  min: number;
  max: number;
  threshold: number;
  mode: "gte" | "lte";
  digits?: number;
}

function ThresholdGauge({
  label,
  value,
  unit = "",
  min,
  max,
  threshold,
  mode,
  digits = 1,
}: ThresholdGaugeProps) {
  const pct =
    value !== null
      ? Math.max(0, Math.min(100, ((value - min) / Math.max(0.0001, max - min)) * 100))
      : 0;
  const threshPct = Math.max(
    0,
    Math.min(100, ((threshold - min) / Math.max(0.0001, max - min)) * 100),
  );
  const ok =
    value !== null ? (mode === "gte" ? value >= threshold : value <= threshold) : null;

  return (
    <div className="space-y-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-[11.5px] font-medium text-[var(--text-secondary)]">
          {label}
        </span>
        <span
          className={cn(
            "font-mono-num text-[12px] font-semibold",
            ok === true
              ? "text-[var(--status-pass)]"
              : ok === false
                ? "text-[var(--status-fail)]"
                : "text-[var(--text-muted)]",
          )}
        >
          {value !== null ? `${value.toFixed(digits)}${unit}` : "—"}
        </span>
      </div>

      <div className="relative h-1.5 w-full overflow-visible rounded-full bg-[var(--bg-subtle)]">
        {value !== null && (
          <div
            className="h-full rounded-full transition-all duration-200"
            style={{
              width: `${pct}%`,
              backgroundColor: ok ? "var(--status-pass)" : "var(--status-fail)",
            }}
          />
        )}
        <div
          className="absolute -top-[2px] h-[10px] w-[1.5px] bg-[var(--text-primary)]/75"
          style={{ left: `${threshPct}%` }}
          title={`Seuil : ${mode === "gte" ? "≥" : "≤"} ${threshold}${unit}`}
        />
      </div>

      <div className="font-mono-num flex items-center justify-between text-[10px] text-[var(--text-muted)]">
        <span>
          {min}
          {unit}
        </span>
        <span>
          Seuil {mode === "gte" ? "≥" : "≤"} {threshold}
          {unit}
        </span>
        <span>
          {max}
          {unit}
        </span>
      </div>
    </div>
  );
}

function formatSignedDelta(
  holo: number | null,
  apo: number | null,
  digits = 1,
  unit = "",
  invertSign = false,
): { text: string; tone: "pass" | "fail" | "neutral" } {
  if (holo === null || apo === null) return { text: "—", tone: "neutral" };
  const diff = invertSign ? apo - holo : holo - apo;
  const sign = diff > 0 ? "+" : "";
  const text = `${sign}${diff.toFixed(digits)}${unit}`;
  if (Math.abs(diff) < 1e-4) return { text, tone: "neutral" };
  return { text, tone: diff > 0 ? "pass" : "fail" };
}

export function VariantInspector({
  runId,
  variant,
  className,
  rankIndex = null,
  totalCount = 0,
  onPrevVariant,
  onNextVariant,
  isFocus3D = false,
  onToggleFocus3D,
}: VariantInspectorProps) {
  const highlightedResidue = useStudioStore((s) => s.highlightedResidue);
  const setHighlightedResidue = useStudioStore((s) => s.setHighlightedResidue);
  const selectedStructureKind = useStudioStore((s) => s.selectedStructureKind);
  const setSelectedStructureKind = useStudioStore((s) => s.setSelectedStructureKind);
  const compareSelection = useStudioStore((s) => s.compareSelection);
  const toggleCompareVariant = useStudioStore((s) => s.toggleCompareVariant);
  const setActiveJobId = useStudioStore((s) => s.setActiveJobId);
  const setActiveJobMeta = useStudioStore((s) => s.setActiveJobMeta);
  const setLiveJobStatus = useStudioStore((s) => s.setLiveJobStatus);
  const setLiveJobError = useStudioStore((s) => s.setLiveJobError);
  const setActiveView = useStudioStore((s) => s.setActiveView);
  const draftConfig = useStudioStore((s) => s.draftConfig);

  const [tab, setTab] = React.useState<InspectorTab>("structure");
  const [optPopoverOpen, setOptPopoverOpen] = React.useState(false);
  const [optCycles, setOptCycles] = React.useState(2);
  const [optNumSeq, setOptNumSeq] = React.useState(16);
  const [optRunMd, setOptRunMd] = React.useState(true);
  const [optCheckB2Apo, setOptCheckB2Apo] = React.useState(true);
  const [optExecMode, setOptExecMode] = React.useState<ExecMode | null>(null);
  const [optError, setOptError] = React.useState<string | null>(null);
  const [show6cziBench, setShow6cziBench] = React.useState(true);
  const [colorMode, setColorMode] = React.useState<"plddt" | "chain" | "spectrum" | "illustrative">("plddt");
  const [reprMode, setReprMode] = React.useState<"cartoon" | "sticks">("cartoon");
  const [showBonds, setShowBonds] = React.useState(false);
  const [showSurface, setShowSurface] = React.useState(false);
  const [spinScene, setSpinScene] = React.useState(false);
  const [superposePair, setSuperposePair] = React.useState<SuperposePairId | null>(null);
  const [pairVisible, setPairVisible] = React.useState<{ ref: boolean; mob: boolean }>({
    ref: true,
    mob: true,
  });
  const [ribbonOpen, setRibbonOpen] = React.useState(false);
  const [copiedSeq, setCopiedSeq] = React.useState(false);

  // DNA Synthesis state
  const [dnaHost, setDnaHost] = React.useState<"ecoli" | "hek293">("ecoli");
  const [addHisTev, setAddHisTev] = React.useState(true);
  const [dnaResult, setDnaResult] = React.useState<DnaOptimizeResult | null>(null);
  const [copiedDna, setCopiedDna] = React.useState(false);

  const variantName = variant?.variant_name ?? "";

  // Reset DNA result and pair visibility when switching variant
  React.useEffect(() => {
    setDnaResult(null);
    setPairVisible({ ref: true, mob: true });
  }, [variantName, runId]);

  const diagnosticsQuery = useQuery({
    queryKey: ["diagnostics", runId, variantName],
    queryFn: () => api.getDiagnostics(runId, variantName),
    enabled: Boolean(runId && variantName),
    staleTime: 60_000,
  });

  const colabQuery = useQuery({
    queryKey: ["colab-status"],
    queryFn: () => api.getColabStatus(),
    staleTime: 15_000,
  });

  const bench6cziQuery = useQuery({
    queryKey: ["benchmark-6czi"],
    queryFn: () => api.getBenchmark6czi(),
    enabled: tab === "biophysics",
    staleTime: 600_000,
  });

  const resolvedOptMode: ExecMode =
    optExecMode ?? (colabQuery.data?.connected ? "colab" : "dry_run");

  const optimizeMutation = useMutation({
    mutationFn: () =>
      api.optimizeCandidate(runId, variantName, {
        cycles: optCycles,
        num_seq_per_parent: optNumSeq,
        sampling_temp: 0.25,
        run_md: optRunMd,
        check_boltz2_apo: optCheckB2Apo,
        exec_mode: resolvedOptMode,
      }),
    onSuccess: (res) => {
      setOptError(null);
      setOptPopoverOpen(false);
      setLiveJobError(null);
      const execMode = (res.mode as ExecMode) || resolvedOptMode;
      setLiveJobStatus({
        run_id: res.run_id,
        mode: execMode,
        status: "starting",
        stage: "initializing",
        progress_pct: 5,
        elapsed_sec: 0,
        logs: [`[INFO] Lancement Lead Optimization depuis ${variantName}…`],
        next_offset: 0,
        run_kind: "lead_opt",
        lead_opt_parent: variantName,
      });
      setActiveJobId(res.run_id);
      setActiveJobMeta({
        runId: res.run_id,
        execMode,
        target: "",
        ligand: "",
        config: {
          ...draftConfig,
          boltz2: { ...draftConfig.boltz2, enabled: true, check_apo: optCheckB2Apo },
          refinement: {
            ...draftConfig.refinement,
            enabled: true,
            boltz2_maturation: true,
            maturation_cycles: optCycles,
          },
          md: { ...draftConfig.md, enabled: optRunMd },
        },
        startedAt: Date.now(),
      });
      setActiveView("live-run");
    },
    onError: (err: unknown) => {
      setOptError(err instanceof Error ? err.message : "Échec du lancement de l'optimisation.");
    },
  });

  const availableKinds: StructureKind[] = React.useMemo(() => {
    const fromDiag = diagnosticsQuery.data?.available_structures;
    if (fromDiag && fromDiag.length > 0) return fromDiag;
    const fromRow = Array.isArray(variant?.available_structures)
      ? (variant.available_structures as unknown as StructureKind[])
      : null;
    if (fromRow && fromRow.length > 0) return fromRow;
    if (variant?.has_predicted_pdb) return ["predicted", "scaffold"];
    return ["scaffold"];
  }, [diagnosticsQuery.data?.available_structures, variant?.available_structures, variant?.has_predicted_pdb]);

  const availablePairs = React.useMemo(
    () =>
      SUPERPOSE_PAIRS.filter(
        (p) => availableKinds.includes(p.refKind) && availableKinds.includes(p.mobKind),
      ),
    [availableKinds],
  );

  // Fall back to single-structure mode if the active superposition pair is not available on this variant
  const activePair: SuperposePairDef | null = React.useMemo(() => {
    if (!superposePair) return null;
    return availablePairs.find((p) => p.id === superposePair) ?? null;
  }, [superposePair, availablePairs]);

  const activeKind: StructureKind = availableKinds.includes(selectedStructureKind)
    ? selectedStructureKind
    : availableKinds.includes("predicted")
      ? "predicted"
      : availableKinds[0];

  // Single-structure query
  const structureQuery = useQuery({
    queryKey: ["structure", runId, variantName, activeKind],
    queryFn: () => api.getStructure(runId, variantName, activeKind),
    enabled: Boolean(runId && variantName && tab === "structure" && !activePair),
    staleTime: 120_000,
  });

  // Superposition pair queries (reference + Kabsch-aligned mobile structure)
  const pairRefQuery = useQuery({
    queryKey: ["structure", runId, variantName, activePair?.refKind ?? "predicted"],
    queryFn: () => api.getStructure(runId, variantName, activePair!.refKind),
    enabled: Boolean(runId && variantName && tab === "structure" && activePair),
    staleTime: 120_000,
  });

  const pairMobQuery = useQuery({
    queryKey: [
      "structure",
      runId,
      variantName,
      activePair?.mobKind ?? "apo",
      "align",
      activePair?.refKind ?? "predicted",
    ],
    queryFn: () => api.getStructure(runId, variantName, activePair!.mobKind, activePair!.refKind),
    enabled: Boolean(runId && variantName && tab === "structure" && activePair),
    staleTime: 120_000,
  });

  // Guarantee exact Kabsch Cα superposition (uses server alignment when available, or instant client-side fallback!)
  const superposedResult = React.useMemo<{
    structures: SuperposedStructure[] | undefined;
    caRmsd: number | null;
  }>(() => {
    if (!activePair) return { structures: undefined, caRmsd: null };
    const out: SuperposedStructure[] = [];
    const refData = pairRefQuery.data;
    const mobData = pairMobQuery.data;
    let caRmsd: number | null = mobData?.ca_rmsd_a ?? null;

    if (refData?.pdb_text) {
      out.push({
        id: `${variantName}:${activePair.refKind}`,
        label: activePair.refLabel,
        pdbText: refData.pdb_text,
        format: refData.format,
        color: activePair.refColor,
        visible: pairVisible.ref,
      });
    }
    if (mobData?.pdb_text) {
      let mobText = mobData.pdb_text;
      if (refData?.pdb_text && !mobData.aligned_to) {
        const res = kabschAlignStructureText(
          mobData.pdb_text,
          mobData.format,
          refData.pdb_text,
          refData.format,
        );
        mobText = res.alignedText;
        caRmsd = res.caRmsd;
      }
      out.push({
        id: `${variantName}:${activePair.mobKind}:aligned`,
        label: activePair.mobLabel,
        pdbText: mobText,
        format: mobData.format,
        color: activePair.mobColor,
        visible: pairVisible.mob,
      });
    }
    return { structures: out.length > 0 ? out : undefined, caRmsd };
  }, [activePair, pairRefQuery.data, pairMobQuery.data, pairVisible, variantName]);

  const superposedStructures = superposedResult.structures;

  const dnaMutation = useMutation({
    mutationFn: () =>
      api.optimizeDna(
        diagnosticsQuery.data?.sequence || variant?.sequence || "",
        dnaHost,
        addHisTev,
        variantName,
      ),
    onSuccess: (res) => setDnaResult(res),
  });

  const handleCopySequence = async () => {
    const seq = diagnosticsQuery.data?.sequence || variant?.sequence || "";
    if (!seq) return;
    try {
      await navigator.clipboard.writeText(seq);
      setCopiedSeq(true);
      window.setTimeout(() => setCopiedSeq(false), 1600);
    } catch {
      /* ignore */
    }
  };

  const handleDownloadActivePdb = () => {
    const payload = activePair ? pairRefQuery.data : structureQuery.data;
    if (!payload?.pdb_text) return;
    const blob = new Blob([payload.pdb_text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = payload.filename || `${variantName}_${payload.kind}.${payload.format}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleCopyDna = async () => {
    if (!dnaResult?.fasta) return;
    try {
      await navigator.clipboard.writeText(dnaResult.fasta);
      setCopiedDna(true);
      window.setTimeout(() => setCopiedDna(false), 1600);
    } catch {
      /* ignore */
    }
  };

  const handleDownloadFasta = () => {
    if (!dnaResult?.fasta) return;
    const blob = new Blob([dnaResult.fasta], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${variantName}_${dnaResult.host}.fasta`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  if (!variant) {
    return (
      <div
        className={cn(
          "flex h-full min-h-[280px] flex-col items-center justify-center gap-2 bg-[var(--bg-surface)] px-6 text-center",
          className,
        )}
      >
        <Box className="h-7 w-7 text-[var(--text-muted)]" />
        <p className="text-[13px] font-medium text-[var(--text-primary)]">
          Aucune variante sélectionnée
        </p>
        <p className="max-w-xs text-[12px] text-[var(--text-muted)]">
          Cliquez sur un point du graphique ou utilisez les flèches ↑/↓ dans le tableau pour
          inspecter la structure 3D, la superposition Holo↔Apo et la biophysique.
        </p>
      </div>
    );
  }

  const passedStr = String(variant.passed ?? "").toLowerCase();
  const isPass =
    passedStr === "true" || passedStr === "1" || passedStr === "pass" || passedStr === "yes";
  const inCompare = compareSelection.includes(variant.variant_name);
  const compareFull = !inCompare && compareSelection.length >= 4;
  const sequence = diagnosticsQuery.data?.sequence || variant.sequence || "";

  const plddtVal = parseMetricNum(variant.plddt_mean);
  const mrmsdVal = parseMetricNum(variant.motif_rmsd_angstrom);
  const switchVal = parseMetricNum(variant.allosteric_switch_score);
  const bindProbVal = parseMetricNum(variant.boltz2_bind_prob);
  const mdLigVal =
    diagnosticsQuery.data?.md_metrics?.holo_lig_rmsd_a ??
    parseMetricNum(variant.md_holo_lig_rmsd_a);
  const mdApoLigVal =
    diagnosticsQuery.data?.md_metrics?.apo_lig_rmsd_a ??
    parseMetricNum(variant.md_apo_lig_rmsd_a);
  const mdScore =
    diagnosticsQuery.data?.md_metrics?.stability_score ??
    parseMetricNum(variant.md_stability_score);
  const mdHoloTwist = parseMetricNum(
    diagnosticsQuery.data?.md_metrics?.md_holo_twist_mean_deg ?? variant.md_holo_twist_mean_deg,
  );
  const mdApoTwist = parseMetricNum(
    diagnosticsQuery.data?.md_metrics?.md_apo_twist_mean_deg ?? variant.md_apo_twist_mean_deg,
  );
  const mdHoloPlanar = parseMetricNum(
    diagnosticsQuery.data?.md_metrics?.md_holo_planar_pct ?? variant.md_holo_planar_pct,
  );
  const mdApoPlanar = parseMetricNum(
    diagnosticsQuery.data?.md_metrics?.md_apo_planar_pct ?? variant.md_apo_planar_pct,
  );
  const mdSolventModel = String(
    diagnosticsQuery.data?.md_metrics?.md_solvent_model ?? variant.md_solvent_model ?? "",
  ).trim();

  const helixPct = parseMetricNum(variant.helix_pct) ?? 0;
  const betaPct = parseMetricNum(variant.beta_pct) ?? 0;
  const coilPct = parseMetricNum(variant.coil_pct) ?? Math.max(0, 100 - helixPct - betaPct);
  const ssTotal = Math.max(1, helixPct + betaPct + coilPct);

  // Holo vs Apo paired biophysical metrics
  const apoPlddt = parseMetricNum(variant.apo_plddt);
  const apoIptm = parseMetricNum(variant.apo_iptm);
  const apoBurial = parseMetricNum(variant.apo_ligand_burial_pct);
  const apoPhoto = parseMetricNum(variant.apo_photophysics_score);
  const holoIptm = parseMetricNum(variant.iptm);
  const holoBurial = parseMetricNum(variant.ligand_burial_pct);
  const holoPhoto = parseMetricNum(variant.photophysics_score);
  const pocketRmsd = parseMetricNum(variant.holo_apo_pocket_rmsd);
  const b2ApoProb = parseMetricNum(variant.boltz2_apo_bind_prob);
  const b2HoloKd = parseMetricNum(variant.boltz2_kd_um);
  const b2ApoKd = parseMetricNum(variant.boltz2_apo_kd_um);
  const b2DeltaDeltaG = parseMetricNum(variant.boltz2_delta_delta_g_kcal);
  const b2KdRatio = parseMetricNum(variant.boltz2_kd_ratio_apo_holo);

  const hasApoMetrics =
    apoPlddt !== null ||
    apoIptm !== null ||
    apoBurial !== null ||
    apoPhoto !== null ||
    pocketRmsd !== null ||
    mdApoLigVal !== null ||
    b2ApoProb !== null ||
    b2ApoKd !== null;

  const apoComparisonRows = [
    {
      label: "pLDDT moyen",
      holo: plddtVal !== null ? plddtVal.toFixed(1) : "—",
      apo: apoPlddt !== null ? apoPlddt.toFixed(1) : "—",
      delta: formatSignedDelta(plddtVal, apoPlddt, 1),
    },
    {
      label: "ipTM interface",
      holo: holoIptm !== null ? holoIptm.toFixed(3) : "—",
      apo: apoIptm !== null ? apoIptm.toFixed(3) : "—",
      delta: formatSignedDelta(holoIptm, apoIptm, 3),
    },
    {
      label: "Burial ligand",
      holo: holoBurial !== null ? `${holoBurial.toFixed(1)}%` : "—",
      apo: apoBurial !== null ? `${apoBurial.toFixed(1)}%` : "—",
      delta: formatSignedDelta(holoBurial, apoBurial, 1, "%"),
    },
    {
      label: "Photophysique",
      holo: holoPhoto !== null ? holoPhoto.toFixed(1) : "—",
      apo: apoPhoto !== null ? apoPhoto.toFixed(1) : "—",
      delta: formatSignedDelta(holoPhoto, apoPhoto, 1),
    },
    ...(b2ApoProb !== null
      ? [
          {
            label: "Boltz-2 P(bind)",
            holo: bindProbVal !== null ? bindProbVal.toFixed(2) : "—",
            apo: b2ApoProb.toFixed(2),
            delta: formatSignedDelta(bindProbVal, b2ApoProb, 2),
          },
        ]
      : []),
    ...(b2ApoKd !== null || b2DeltaDeltaG !== null
      ? [
          {
            label: "Boltz-2 Kd (ΔΔG)",
            holo: b2HoloKd !== null ? `${b2HoloKd.toFixed(2)} µM` : "—",
            apo: b2ApoKd !== null ? `${b2ApoKd.toFixed(1)} µM` : "—",
            delta:
              b2DeltaDeltaG !== null
                ? {
                    text: `${b2DeltaDeltaG > 0 ? "+" : ""}${b2DeltaDeltaG.toFixed(2)} kcal${b2KdRatio !== null ? ` (${b2KdRatio.toFixed(1)}×)` : ""}`,
                    tone: (b2DeltaDeltaG < -0.3 ? "pass" : b2DeltaDeltaG > 0.3 ? "fail" : "neutral") as "pass" | "fail" | "neutral",
                  }
                : { text: "—", tone: "neutral" as const },
          },
        ]
      : []),
    {
      label: "MD Lig RMSD (310 K)",
      holo: mdLigVal !== null ? `${mdLigVal.toFixed(2)} Å` : "—",
      apo: mdApoLigVal !== null ? `${mdApoLigVal.toFixed(2)} Å` : "—",
      // For a Turn-ON sensor, higher Apo Lig RMSD than Holo Lig RMSD is desirable (Apo - Holo > 0)
      delta: formatSignedDelta(mdLigVal, mdApoLigVal, 2, " Å", true),
    },
    ...(mdHoloTwist !== null || mdApoTwist !== null
      ? [
          {
            label: "MD Twist méthine",
            holo: mdHoloTwist !== null ? `${mdHoloTwist.toFixed(1)}°` : "—",
            apo: mdApoTwist !== null ? `${mdApoTwist.toFixed(1)}°` : "—",
            // Higher twist in Apo (OFF) than Holo (ON) = radiative locking in Holo
            delta: formatSignedDelta(mdHoloTwist, mdApoTwist, 1, "°", true),
          },
        ]
      : []),
    ...(mdHoloPlanar !== null || mdApoPlanar !== null
      ? [
          {
            label: "MD Planarité (≤ 15°)",
            holo: mdHoloPlanar !== null ? `${mdHoloPlanar.toFixed(0)}%` : "—",
            apo: mdApoPlanar !== null ? `${mdApoPlanar.toFixed(0)}%` : "—",
            delta: formatSignedDelta(mdHoloPlanar, mdApoPlanar, 0, "%"),
          },
        ]
      : []),
  ];

  const specItems: Array<{ label: string; value: string }> = [
    { label: "Longueur", value: `${variant.sequence_length || sequence.length} AA` },
    { label: "Masse mol.", value: fmtMetric(variant.mw_kda, 1, " kDa") },
    { label: "pI", value: fmtMetric(variant.pi, 2) },
    { label: "Charge pH 7", value: fmtMetric(variant.charge_ph7, 1) },
    { label: "GRAVY", value: fmtMetric(variant.gravy, 2) },
    { label: "Solubilité", value: fmtMetric(variant.solubility_percent, 0, "%") },
    { label: "pTM", value: fmtMetric(variant.ptm, 3) },
    { label: "ipTM", value: fmtMetric(variant.iptm, 3) },
    { label: "PAE inter", value: fmtMetric(variant.pae_inter, 2, " Å") },
    { label: "SASA", value: fmtMetric(variant.sasa, 0, " Å²") },
    { label: "ΔSASA", value: fmtMetric(variant.delta_sasa, 0, " Å²") },
    { label: "SASA hydroph.", value: fmtMetric(variant.hydrophobic_sasa_pct, 1, "%") },
    { label: "H-bonds int.", value: fmtMetric(variant.n_interface_hbonds, 0) },
    { label: "Ponts salins", value: fmtMetric(variant.n_interface_salt_bridges, 0) },
    { label: "Clashes", value: fmtMetric(variant.n_steric_clashes, 0) },
    { label: "Coord. métal", value: fmtMetric(variant.n_metal_coord, 0) },
    { label: "Dist. cible–rep.", value: fmtMetric(variant.target_reporter_dist_a, 1, " Å") },
    { label: "Rama outliers", value: fmtMetric(variant.ramachandran_outliers_pct, 1, "%") },
    { label: "Cys non app.", value: fmtMetric(variant.n_unpaired_cys, 0) },
    { label: "Liabilités", value: fmtMetric(variant.n_liabilities, 0) },
    { label: "BUNS", value: fmtMetric(variant.n_buns, 0) },
    { label: "Boltz-2 ΔG", value: fmtMetric(variant.boltz2_delta_g_kcal, 2, " kcal") },
    { label: "Boltz-2 Kd", value: fmtMetric(variant.boltz2_kd_um, 2, " µM") },
    { label: "Boltz-2 ΔΔG", value: fmtMetric(variant.boltz2_delta_delta_g_kcal, 2, " kcal") },
    { label: "Kd Apo/Holo", value: fmtMetric(variant.boltz2_kd_ratio_apo_holo, 1, "×") },
    { label: "Shift ligand", value: fmtMetric(variant.boltz2_ligand_shift_a, 2, " Å") },
    ...(mdSolventModel ? [{ label: "Solvant MD", value: mdSolventModel }] : []),
  ];

  const scoreVal = parseMetricNum(variant.composite_score);
  const scorePct = scoreVal !== null ? Math.max(0, Math.min(100, scoreVal)) : 0;
  const seqLen = parseMetricNum(variant.sequence_length) ?? sequence.length;

  // Scientific Wet-Lab Readiness Gate Audit (instant 1-second bottleneck diagnosis)
  const gateAudit: Array<{
    id: string;
    label: string;
    target: string;
    measured: string;
    status: "pass" | "near" | "fail" | "na";
  }> = [
    {
      id: "plddt",
      label: "Repliement pLDDT",
      target: "≥ 85.0",
      measured: plddtVal !== null ? plddtVal.toFixed(1) : "—",
      status: plddtVal === null ? "na" : plddtVal >= 85 ? "pass" : plddtVal >= 80 ? "near" : "fail",
    },
    {
      id: "mrmsd",
      label: "Motif mRMSD",
      target: "≤ 1.50 Å",
      measured: mrmsdVal !== null && mrmsdVal < 90 ? `${mrmsdVal.toFixed(2)} Å` : "—",
      status:
        mrmsdVal === null || mrmsdVal >= 90
          ? "na"
          : mrmsdVal <= 1.5
            ? "pass"
            : mrmsdVal <= 2.0
              ? "near"
              : "fail",
    },
    {
      id: "burial",
      label: "Enfouissement SASA",
      target: "≥ 85%",
      measured: holoBurial !== null ? `${holoBurial.toFixed(1)}%` : "—",
      status:
        holoBurial === null ? "na" : holoBurial >= 85 ? "pass" : holoBurial >= 75 ? "near" : "fail",
    },
    {
      id: "photo",
      label: "Photophysique Holo",
      target: "≥ 35.0",
      measured: holoPhoto !== null ? holoPhoto.toFixed(1) : "—",
      status:
        holoPhoto === null ? "na" : holoPhoto >= 35 ? "pass" : holoPhoto >= 25 ? "near" : "fail",
    },
    {
      id: "switch",
      label: "Switch ON/OFF",
      target: "≥ 20.0",
      measured: switchVal !== null ? switchVal.toFixed(1) : "—",
      status:
        switchVal === null ? "na" : switchVal >= 20 ? "pass" : switchVal >= 15 ? "near" : "fail",
    },
    {
      id: "boltz2",
      label: "Boltz-2 P(bind)",
      target: "≥ 0.45",
      measured: bindProbVal !== null ? bindProbVal.toFixed(2) : "—",
      status:
        bindProbVal === null
          ? "na"
          : bindProbVal >= 0.45
            ? "pass"
            : bindProbVal >= 0.35
              ? "near"
              : "fail",
    },
    {
      id: "md",
      label: "MD Holo Lig",
      target: "≤ 2.50 Å",
      measured: mdLigVal !== null ? `${mdLigVal.toFixed(2)} Å` : "—",
      status:
        mdLigVal === null ? "na" : mdLigVal <= 2.5 ? "pass" : mdLigVal <= 3.5 ? "near" : "fail",
    },
  ];
  const evaluatedGates = gateAudit.filter((g) => g.status !== "na");
  const passedGatesCount = evaluatedGates.filter((g) => g.status === "pass").length;
  const estDnaBp = sequence.length > 0 ? (sequence.length + (addHisTev ? 14 : 0)) * 3 + 3 : 0;
  const isPairLoading = Boolean(activePair && (pairRefQuery.isFetching || pairMobQuery.isFetching));
  const alignedCaRmsd = activePair ? superposedResult.caRmsd : null;

  const supportingKpis: Array<{
    key: string;
    label: string;
    value: string;
    unit?: string;
    dotColor?: string;
    tooltip: string;
  }> = [
    {
      key: "plddt",
      label: "pLDDT",
      value: plddtVal !== null ? plddtVal.toFixed(1) : "—",
      dotColor: plddtVal !== null ? plddtColor(plddtVal) : undefined,
      tooltip:
        plddtVal !== null
          ? `Confiance structurale AlphaFold / Chai-1 : ${plddtVal.toFixed(1)} (seuil cible ≥ 85)`
          : "pLDDT indisponible",
    },
    {
      key: "mrmsd",
      label: "mRMSD",
      value: mrmsdVal !== null && mrmsdVal < 90 ? mrmsdVal.toFixed(2) : "—",
      unit: mrmsdVal !== null && mrmsdVal < 90 ? "Å" : undefined,
      dotColor:
        mrmsdVal !== null && mrmsdVal < 90
          ? mrmsdVal <= 1.5
            ? "var(--status-pass)"
            : "var(--status-fail)"
          : undefined,
      tooltip:
        mrmsdVal !== null && mrmsdVal < 90
          ? `RMSD du motif fonctionnel : ${mrmsdVal.toFixed(2)} Å (seuil PASS ≤ 1.50 Å)`
          : "mRMSD indisponible",
    },
    {
      key: "switch",
      label: "Switch",
      value: switchVal !== null ? switchVal.toFixed(1) : "—",
      dotColor:
        switchVal !== null
          ? switchVal >= 20
            ? "var(--status-pass)"
            : "var(--text-muted)"
          : undefined,
      tooltip:
        switchVal !== null
          ? `Score de switch allostérique Holo ↔ Apo : ${switchVal.toFixed(1)} (cible ≥ 20)`
          : "Switch allostérique non calculé",
    },
    mdLigVal !== null
      ? {
          key: "md-lig",
          label: "MD Lig",
          value: mdLigVal.toFixed(2),
          unit: "Å",
          dotColor: mdLigVal <= 3.5 ? "var(--status-pass)" : "var(--status-fail)",
          tooltip: `RMSD moyen du ligand en MD 310 K : ${mdLigVal.toFixed(2)} Å (seuil PASS ≤ 3.50 Å)`,
        }
      : {
          key: "pbind",
          label: "P(bind)",
          value: bindProbVal !== null ? bindProbVal.toFixed(2) : "—",
          dotColor:
            bindProbVal !== null
              ? bindProbVal >= 0.45
                ? "var(--status-pass)"
                : "var(--text-muted)"
              : undefined,
          tooltip:
            bindProbVal !== null
              ? `Probabilité de liaison Boltz-2 : ${bindProbVal.toFixed(2)} (cible ≥ 0.45)`
              : "Affinité Boltz-2 non calculée",
        },
  ];

  return (
    <div className={cn("flex h-full min-h-0 flex-col overflow-hidden bg-[var(--bg-surface)]", className)}>
      {/* Editorial Inspector Header — 2 Spacious Rows (Never Crushes Variant Name) */}
      <div className="shrink-0 space-y-2.5 border-b border-[var(--border)] px-4 pt-3.5 pb-0">
        {/* Row 1: Full Variant Identity + Prev/Next & Expand */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <h3
              className="font-[var(--font-display)] truncate text-[16px] font-semibold leading-snug tracking-[-0.02em] text-[var(--text-primary)]"
              title={variant.variant_name}
            >
              {shortVariantLabel(variant.variant_name, runId)}
            </h3>
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold tracking-[0.02em]",
                isPass
                  ? "bg-[var(--status-pass-soft)] text-[var(--status-pass)]"
                  : "bg-[var(--status-fail-soft)] text-[var(--status-fail)]",
              )}
            >
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  isPass ? "bg-[var(--status-pass)]" : "bg-[var(--status-fail)]",
                )}
              />
              {isPass ? "PASS" : "FAIL"}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {rankIndex !== null && totalCount > 0 && (
              <div className="inline-flex items-center rounded-[8px] border border-[var(--border)] bg-[var(--bg-track)]/70 p-0.5">
                <button
                  type="button"
                  onClick={onPrevVariant}
                  disabled={!onPrevVariant || rankIndex <= 0}
                  title="Candidat précédent (↑)"
                  aria-label="Candidat précédent"
                  className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={onNextVariant}
                  disabled={!onNextVariant || rankIndex >= totalCount - 1}
                  title="Candidat suivant (↓)"
                  aria-label="Candidat suivant"
                  className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {onToggleFocus3D && (
              <button
                type="button"
                onClick={onToggleFocus3D}
                title={isFocus3D ? "Revenir à la vue équilibrée" : "Agrandir l’inspecteur 3D"}
                aria-label={isFocus3D ? "Réduire l’inspecteur 3D" : "Agrandir l’inspecteur 3D"}
                className={cn(
                  "flex h-7 w-7 cursor-pointer items-center justify-center rounded-[8px] border transition-colors",
                  isFocus3D
                    ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "border-[var(--border)] bg-[var(--bg-control)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]",
                )}
              >
                {isFocus3D ? (
                  <Minimize2 className="h-3.5 w-3.5" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5" />
                )}
              </button>
            )}
          </div>
        </div>

        {/* Row 2: Single-Line Metadata + Dedicated Action Buttons */}
        <div className="flex items-center justify-between gap-2">
          <div className="font-mono-num flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-[11.5px] text-[var(--text-muted)]">
            {rankIndex !== null && totalCount > 0 && (
              <span>
                #{rankIndex + 1}/{totalCount}
              </span>
            )}
            {rankIndex !== null && totalCount > 0 && seqLen > 0 && (
              <span className="opacity-45">·</span>
            )}
            {seqLen > 0 && <span>{seqLen} AA</span>}
            {variant.mw_kda !== null && variant.mw_kda !== undefined && (
              <>
                <span className="opacity-45">·</span>
                <span>{fmtMetric(variant.mw_kda, 1, " kDa")}</span>
              </>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <Popover.Root open={optPopoverOpen} onOpenChange={setOptPopoverOpen}>
              <Popover.Trigger asChild>
                <button
                  type="button"
                  disabled={!variant.has_predicted_pdb}
                  title="Lancer une Lead Optimization ciblée (Maturation photoLock + Boltz-2 ΔΔG + OpenMM MD) depuis ce candidat"
                  className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[8px] bg-[var(--accent-solid)] px-2.5 text-[12px] font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Optimiser</span>
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  align="end"
                  sideOffset={8}
                  className="z-50 w-[300px] space-y-3 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] p-3.5 shadow-[var(--shadow-lg)]"
                >
                  <div className="space-y-0.5">
                    <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                      Optimiser ce candidat
                    </div>
                    <p className="text-[11px] leading-snug text-[var(--text-muted)]">
                      Saute BoltzGen &amp; Express : lance directement Maturation poche (photoLock +
                      negApo), Boltz-2 Holo/Apo et OpenMM MD.
                    </p>
                  </div>

                  <div className="space-y-2 text-[11.5px]">
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--text-secondary)]">Cycles maturation</span>
                      <div className="inline-flex rounded-[6px] bg-[var(--bg-subtle)] p-0.5">
                        {[1, 2, 3].map((c) => (
                          <button
                            key={c}
                            type="button"
                            onClick={() => setOptCycles(c)}
                            className={cn(
                              "font-mono-num h-6 w-7 cursor-pointer rounded-[5px] text-[11px] font-medium transition-colors",
                              optCycles === c
                                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                            )}
                          >
                            {c}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-between">
                      <span className="text-[var(--text-secondary)]">Mutants / cycle</span>
                      <div className="inline-flex rounded-[6px] bg-[var(--bg-subtle)] p-0.5">
                        {[12, 16, 24].map((n) => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => setOptNumSeq(n)}
                            className={cn(
                              "font-mono-num h-6 px-2 cursor-pointer rounded-[5px] text-[11px] font-medium transition-colors",
                              optNumSeq === n
                                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                            )}
                          >
                            {n}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-between">
                      <span className="text-[var(--text-secondary)]">Boltz-2 Apo (ΔΔG)</span>
                      <Switch checked={optCheckB2Apo} onCheckedChange={setOptCheckB2Apo} />
                    </div>

                    <div className="flex items-center justify-between">
                      <span className="text-[var(--text-secondary)]">OpenMM MD 310 K (-O⁻)</span>
                      <Switch checked={optRunMd} onCheckedChange={setOptRunMd} />
                    </div>

                    <div className="flex items-center justify-between">
                      <span className="text-[var(--text-secondary)]">Exécution</span>
                      <select
                        value={resolvedOptMode}
                        onChange={(e) => setOptExecMode(e.target.value as ExecMode)}
                        className="ui-select h-7 px-2 text-[11px]"
                      >
                        <option value="colab" disabled={!colabQuery.data?.connected}>
                          Colab GPU {colabQuery.data?.connected ? "✓" : "(déconnecté)"}
                        </option>
                        <option value="local_wsl">Local GPU / WSL</option>
                        <option value="dry_run">Simulation rapide (Dry-Run)</option>
                      </select>
                    </div>
                  </div>

                  {optError && (
                    <div className="rounded-[6px] border border-[var(--status-fail)]/30 bg-[var(--status-fail-soft)] px-2.5 py-1.5 text-[11px] text-[var(--status-fail)]">
                      {optError}
                    </div>
                  )}

                  <Button
                    variant="primary"
                    className="h-8 w-full justify-center text-[12px]"
                    disabled={optimizeMutation.isPending}
                    onClick={() => optimizeMutation.mutate()}
                  >
                    {optimizeMutation.isPending ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Lancement…</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>Lancer l’optimisation</span>
                      </>
                    )}
                  </Button>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>

            <button
              type="button"
              disabled={compareFull}
              onClick={() => toggleCompareVariant(variant.variant_name)}
              title={
                compareFull
                  ? "Maximum 4 variantes en comparaison"
                  : inCompare
                    ? "Retirer de la comparaison"
                    : "Ajouter à la comparaison"
              }
              className={cn(
                "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[8px] border px-2.5 text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                inCompare
                  ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "border-[var(--border)] bg-[var(--bg-control)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]",
              )}
            >
              <GitCompareArrows className="h-3.5 w-3.5" />
              <span>{inCompare ? "Comparée" : "Comparer"}</span>
            </button>
          </div>
        </div>

        {/* Unified Single-Surface 5-Metric Strip (Properly Spaced Units & Hairline Dividers) */}
        <div className="grid grid-cols-5 divide-x divide-[var(--border)]/65 overflow-hidden rounded-[10px] border border-[var(--border)]/80 bg-[var(--bg-track)]/45">
          {/* Hero Score Segment */}
          <div
            className="flex flex-col justify-between px-2.5 py-2"
            title={
              scoreVal !== null
                ? `Score composite global : ${scoreVal.toFixed(1)} / 100`
                : "Score composite indisponible"
            }
          >
            <span className="truncate text-[11px] font-medium text-[var(--text-muted)]">Score</span>
            <div className="mt-1 flex items-baseline gap-0.5 whitespace-nowrap">
              <span className="font-display-num text-[16px] font-bold leading-none tracking-[-0.025em] text-[var(--accent)]">
                {scoreVal !== null ? scoreVal.toFixed(1) : "—"}
              </span>
            </div>
            <div className="mt-1.5 h-[2.5px] w-full overflow-hidden rounded-full bg-[var(--border)]/70">
              <div
                className="h-full rounded-full bg-[var(--accent-solid)] transition-[width] duration-300"
                style={{ width: `${scorePct}%` }}
              />
            </div>
          </div>

          {/* 4 Calm Supporting Metrics */}
          {supportingKpis.map((kpi) => (
            <div
              key={kpi.key}
              title={kpi.tooltip}
              className="flex flex-col justify-between px-2.5 py-2"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="truncate text-[11px] font-medium text-[var(--text-muted)]">
                  {kpi.label}
                </span>
                {kpi.dotColor && (
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: kpi.dotColor }}
                  />
                )}
              </div>
              <div className="mt-1 flex items-baseline whitespace-nowrap">
                <span
                  className={cn(
                    "font-display-num text-[15px] font-semibold leading-none tracking-[-0.015em]",
                    kpi.value === "—"
                      ? "text-[var(--text-muted)]"
                      : "text-[var(--text-primary)]",
                  )}
                >
                  {kpi.value}
                </span>
                {kpi.unit && (
                  <span className="ml-1 text-[11px] font-medium text-[var(--text-muted)]">
                    {kpi.unit}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* Fail reasons alert banner */}
        {!isPass && variant.fail_reasons && variant.fail_reasons !== "OK" && (
          <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--status-fail)]/30 bg-[var(--status-fail-soft)] px-2.5 py-1 text-[11px] text-[var(--status-fail)]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="leading-snug">{variant.fail_reasons}</span>
          </div>
        )}

        {/* Crisp Underline Navigation Tabs — visually unmistakable as section tabs (not another pill bar!) */}
        <div className="flex items-center gap-1 -mb-px">
          {INSPECTOR_TABS.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                title={t.title}
                onClick={() => setTab(t.id)}
                className={cn(
                  "relative inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap px-2.5 pt-1.5 pb-2.5 text-[12px] font-medium transition-colors",
                  active
                    ? "text-[var(--text-primary)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]",
                )}
              >
                <Icon className={cn("h-3.5 w-3.5", active && "text-[var(--accent)]")} />
                <span>{t.label}</span>
                {active && (
                  <motion.span
                    layoutId="inspector-subtab-underline"
                    transition={{ type: "spring", stiffness: 420, damping: 34, mass: 0.9 }}
                    className="absolute right-1 bottom-0 left-1 h-[2px] rounded-full bg-[var(--accent)]"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Inspector Body */}
      {tab === "structure" ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden p-3">
          {/* ONE crystal-clear labeled 3D bar: "Structure : [Chai-1 Holo ▾]" · "Superposer ▾" · "Options 3D ▾" */}
          <div className="flex shrink-0 items-center justify-between gap-2">
            <label className="flex min-w-0 items-center gap-2 text-[11.5px]">
              <span className="shrink-0 font-medium text-[var(--text-muted)]">Structure</span>
              <select
                aria-label="Choisir la structure 3D à afficher"
                value={activePair ? "__pair__" : activeKind}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === "__pair__") return;
                  setSuperposePair(null);
                  setSelectedStructureKind(val as StructureKind);
                }}
                className="ui-select h-8 min-w-[155px] pl-2.5 text-[12px] font-medium"
              >
                {activePair && (
                  <option value="__pair__">Superposition : {activePair.label}</option>
                )}
                {STRUCTURE_LABELS.filter((item) => availableKinds.includes(item.kind)).map((item) => (
                  <option key={item.kind} value={item.kind}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="flex shrink-0 items-center gap-1.5">
              {/* Compact Superposition Popover (Holo↔Apo, MD H↔A, Chai↔B2) */}
              {availablePairs.length > 0 && (
                <Popover.Root>
                  <Popover.Trigger asChild>
                    <button
                      type="button"
                      data-active={Boolean(activePair)}
                      className="pill-toggle h-8 px-2.5 text-[11.5px]"
                      title="Superposer deux états 3D (alignement Kabsch Cα)"
                    >
                      <Layers2 className="h-3.5 w-3.5" />
                      <span>{activePair ? activePair.label : "Superposer"}</span>
                      <ChevronDown className="h-3 w-3 opacity-70" />
                    </button>
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Content
                      align="end"
                      sideOffset={6}
                      className="z-50 w-[210px] rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1.5 text-[12px] text-[var(--text-primary)]"
                      style={{ boxShadow: "var(--shadow-popover)" }}
                    >
                      <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--text-muted)]">
                        Superposition Kabsch Cα
                      </div>
                      {availablePairs.map((pair) => {
                        const isActive = activePair?.id === pair.id;
                        return (
                          <button
                            key={pair.id}
                            type="button"
                            onClick={() => {
                              setSuperposePair(isActive ? null : pair.id);
                              setPairVisible({ ref: true, mob: true });
                            }}
                            className={cn(
                              "flex w-full cursor-pointer items-center justify-between rounded-[7px] px-2.5 py-1.5 text-left text-[11.5px] transition-colors",
                              isActive
                                ? "bg-[var(--accent-soft)] font-medium text-[var(--accent)]"
                                : "hover:bg-[var(--bg-hover)]",
                            )}
                          >
                            <span>{pair.label}</span>
                            {isActive && <Check className="h-3.5 w-3.5" />}
                          </button>
                        );
                      })}
                      {activePair && (
                        <button
                          type="button"
                          onClick={() => setSuperposePair(null)}
                          className="mt-1 flex w-full cursor-pointer items-center justify-center rounded-[7px] border-t border-[var(--border)] px-2.5 pt-2 pb-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        >
                          Revenir en vue simple
                        </button>
                      )}
                    </Popover.Content>
                  </Popover.Portal>
                </Popover.Root>
              )}

              {/* Crystal-clear "Options 3D" Popover */}
              <Popover.Root>
                <Popover.Trigger asChild>
                  <button
                    type="button"
                    className="pill-toggle h-8 px-2.5 text-[11.5px]"
                    title="Coloration, style, surface, rotation et téléchargement PDB"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span>Options 3D</span>
                    <ChevronDown className="h-3 w-3 opacity-70" />
                  </button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    align="end"
                    sideOffset={6}
                    className="z-50 w-[235px] space-y-3 rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3 text-[12px] text-[var(--text-primary)]"
                    style={{ boxShadow: "var(--shadow-popover)" }}
                  >
                    {!activePair && (
                      <div className="space-y-2">
                        <label className="block space-y-1">
                          <span className="text-[11px] font-medium text-[var(--text-muted)]">Coloration</span>
                          <select
                            aria-label="Coloration 3D"
                            value={colorMode}
                            onChange={(e) =>
                              setColorMode(e.target.value as "plddt" | "chain" | "spectrum" | "illustrative")
                            }
                            className="ui-select h-8 w-full pl-2.5 text-[12px]"
                          >
                            <option value="plddt">Confiance pLDDT</option>
                            <option value="chain">Par chaîne</option>
                            <option value="spectrum">Spectre N→C</option>
                            <option value="illustrative">Illustratif</option>
                          </select>
                        </label>
                        <label className="block space-y-1">
                          <span className="text-[11px] font-medium text-[var(--text-muted)]">Représentation</span>
                          <select
                            aria-label="Représentation 3D"
                            value={reprMode}
                            onChange={(e) => setReprMode(e.target.value as "cartoon" | "sticks")}
                            className="ui-select h-8 w-full pl-2.5 text-[12px]"
                          >
                            <option value="cartoon">Ruban (Cartoon)</option>
                            <option value="sticks">Bâtonnets (Sticks)</option>
                          </select>
                        </label>
                      </div>
                    )}

                    <div className="space-y-2 border-t border-[var(--border)] pt-2.5">
                      {!activePair && (
                        <div className="flex items-center justify-between text-[12px]">
                          <span className="text-[var(--text-secondary)]">Liaisons non covalentes</span>
                          <Switch checked={showBonds} onCheckedChange={setShowBonds} />
                        </div>
                      )}
                      <div className="flex items-center justify-between text-[12px]">
                        <span className="text-[var(--text-secondary)]">Surface translucide</span>
                        <Switch checked={showSurface} onCheckedChange={setShowSurface} />
                      </div>
                      <div className="flex items-center justify-between text-[12px]">
                        <span className="text-[var(--text-secondary)]">Rotation continue</span>
                        <Switch checked={spinScene} onCheckedChange={setSpinScene} />
                      </div>
                    </div>

                    <div className="border-t border-[var(--border)] pt-2.5">
                      <Button
                        variant="secondary"
                        size="sm"
                        className="w-full"
                        onClick={handleDownloadActivePdb}
                        disabled={!(activePair ? pairRefQuery.data?.pdb_text : structureQuery.data?.pdb_text)}
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Télécharger le PDB affiché</span>
                      </Button>
                    </div>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            </div>
          </div>

          {/* Active Superposition Controls + Live Δ Holo/Apo Strip */}
          {activePair && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--accent)]/30 bg-[var(--accent-soft)]/50 px-2.5 py-1.5 text-[11px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPairVisible((v) => ({ ...v, ref: !v.ref }))}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium transition-opacity",
                    !pairVisible.ref && "opacity-45",
                  )}
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: activePair.refCss }}
                  />
                  <span>{activePair.refLabel}</span>
                  {pairVisible.ref ? (
                    <Eye className="h-3 w-3 text-[var(--text-muted)]" />
                  ) : (
                    <EyeOff className="h-3 w-3 text-[var(--text-muted)]" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setPairVisible((v) => ({ ...v, mob: !v.mob }))}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium transition-opacity",
                    !pairVisible.mob && "opacity-45",
                  )}
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: activePair.mobCss }}
                  />
                  <span>{activePair.mobLabel}</span>
                  {pairVisible.mob ? (
                    <Eye className="h-3 w-3 text-[var(--text-muted)]" />
                  ) : (
                    <EyeOff className="h-3 w-3 text-[var(--text-muted)]" />
                  )}
                </button>
              </div>

              <div className="font-mono-num flex flex-wrap items-center gap-2.5 text-[11px] text-[var(--text-secondary)]">
                {alignedCaRmsd !== null && (
                  <span>
                    Cα RMSD{" "}
                    <strong className="text-[var(--text-primary)]">{alignedCaRmsd.toFixed(2)} Å</strong>
                  </span>
                )}
                {activePair.id === "holo_apo" && (
                  <>
                    {pocketRmsd !== null && (
                      <span>
                        ΔPoche{" "}
                        <strong className="text-[var(--text-primary)]">{pocketRmsd.toFixed(2)} Å</strong>
                      </span>
                    )}
                    {variant.delta_photophysics_on_off && (
                      <span>
                        ΔPhoto{" "}
                        <strong className="text-[var(--text-primary)]">
                          {variant.delta_photophysics_on_off}
                        </strong>
                      </span>
                    )}
                  </>
                )}
                {activePair.id === "md_holo_apo" && mdLigVal !== null && mdApoLigVal !== null && (
                  <span>
                    Lig Holo→Apo{" "}
                    <strong className="text-[var(--text-primary)]">
                      {mdLigVal.toFixed(2)} → {mdApoLigVal.toFixed(2)} Å
                    </strong>
                  </span>
                )}
                {activePair.id === "chai_boltz2" && variant.boltz2_ligand_shift_a && (
                  <span>
                    Shift Lig{" "}
                    <strong className="text-[var(--text-primary)]">
                      {fmtMetric(variant.boltz2_ligand_shift_a, 2, " Å")}
                    </strong>
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Full-Height Hero Mol* 3D Viewport */}
          <div className="min-h-0 flex-1 overflow-hidden">
            <MolstarViewport
              pdbText={activePair ? undefined : (structureQuery.data?.pdb_text ?? null)}
              format={activePair ? undefined : (structureQuery.data?.format ?? "pdb")}
              filename={structureQuery.data?.filename ?? variant.variant_name}
              structures={activePair ? superposedStructures : undefined}
              colorMode={colorMode}
              reprMode={reprMode}
              showBonds={showBonds}
              surface={showSurface}
              spin={spinScene}
              compactToolbar
              highlightedResidue={highlightedResidue}
              className="h-full w-full"
              emptyMessage={
                isPairLoading || structureQuery.isFetching
                  ? "Chargement de la structure 3D…"
                  : structureQuery.isError || pairRefQuery.isError || pairMobQuery.isError
                    ? "Impossible de charger ce fichier structurel."
                    : "Aucune structure 3D disponible pour ce mode."
              }
            />
          </div>

          {/* Sleek Collapsible Sequence Ribbon (1-line calm summary by default -> HUGE 3D viewport!) */}
          <div className="shrink-0">
            {ribbonOpen ? (
              <SequenceRibbon
                sequence={sequence}
                perResiduePlddt={diagnosticsQuery.data?.per_residue_plddt ?? []}
                motifPositions={diagnosticsQuery.data?.motif_positions ?? []}
                pocketPositions={diagnosticsQuery.data?.pocket_positions ?? []}
                liabilityPositions={diagnosticsQuery.data?.liability_positions ?? []}
                highlightedResidue={highlightedResidue}
                onSelectResidue={(res) => setHighlightedResidue(res)}
                onCollapse={() => setRibbonOpen(false)}
              />
            ) : (
              <div className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--border)]/80 bg-[var(--bg-track)]/60 px-3 py-1.5 text-[12px]">
                <button
                  type="button"
                  onClick={() => setRibbonOpen(true)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 overflow-hidden text-left text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <span className="font-mono-num shrink-0 whitespace-nowrap font-semibold text-[var(--text-primary)]">
                    Séquence · {sequence.length} AA
                  </span>
                  <span className="font-mono-num hidden items-center gap-2 whitespace-nowrap text-[11px] text-[var(--text-muted)] xl:inline-flex">
                    <span
                      className="inline-flex items-center gap-1"
                      title={`${(diagnosticsQuery.data?.motif_positions ?? []).length} résidus de motif`}
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
                      {(diagnosticsQuery.data?.motif_positions ?? []).length}
                    </span>
                    <span
                      className="inline-flex items-center gap-1"
                      title={`${(diagnosticsQuery.data?.pocket_positions ?? []).length} résidus de poche`}
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-pass)]" />
                      {(diagnosticsQuery.data?.pocket_positions ?? []).length}
                    </span>
                    <span
                      className="inline-flex items-center gap-1"
                      title={`${(diagnosticsQuery.data?.liability_positions ?? []).length} alertes séquence`}
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-fail)]" />
                      {(diagnosticsQuery.data?.liability_positions ?? []).length}
                    </span>
                  </span>
                </button>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleCopySequence}
                    disabled={!sequence}
                    className="pill-toggle h-6 px-2 text-[11px]"
                  >
                    {copiedSeq ? <Check className="h-3 w-3 text-[var(--status-pass)]" /> : <Copy className="h-3 w-3" />}
                    <span>{copiedSeq ? "Copié" : "Copier"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRibbonOpen(true)}
                    className="pill-toggle h-6 px-2 text-[11px]"
                    title="Ouvrir le ruban interactif résidu par résidu"
                  >
                    <span>Ruban</span>
                    <ChevronUp className="h-3 w-3" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
          {tab === "pae" && (
            <div className="space-y-3">
              {diagnosticsQuery.isFetching && !diagnosticsQuery.data ? (
                <div className="flex h-[220px] items-center justify-center gap-2 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] text-[12px] text-[var(--text-muted)]">
                  <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
                  <span>Chargement des diagnostics PAE &amp; pLDDT…</span>
                </div>
              ) : (
                <>
                  <PlddtChart
                    values={diagnosticsQuery.data?.per_residue_plddt ?? []}
                    highlightedResidue={highlightedResidue}
                    onSelectResidue={(res) => setHighlightedResidue(res)}
                  />
                  <PaeHeatmap
                    matrix={diagnosticsQuery.data?.pae_matrix ?? null}
                    stride={diagnosticsQuery.data?.pae_stride ?? 1}
                    onSelectResidue={(res) => setHighlightedResidue(res)}
                  />
                </>
              )}
            </div>
          )}

          {tab === "biophysics" && (
            <div className="space-y-3">
              {/* Scientific Wet-Lab Gate Scorecard — instant 1-second bottleneck diagnosis */}
              {evaluatedGates.length > 0 && (
                <div className="overflow-hidden rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)]">
                  <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5">
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                      {passedGatesCount === evaluatedGates.length ? (
                        <ShieldCheck className="h-3.5 w-3.5 text-[var(--status-pass)]" />
                      ) : (
                        <ShieldAlert className="h-3.5 w-3.5 text-[var(--status-warn)]" />
                      )}
                      Audit des Gates scientifiques
                    </span>
                    <span
                      className={cn(
                        "font-mono-num rounded-full px-2 py-0.5 text-[10.5px] font-semibold",
                        passedGatesCount === evaluatedGates.length
                          ? "bg-[var(--status-pass-soft)] text-[var(--status-pass)]"
                          : "bg-[var(--status-warn-soft)] text-[var(--status-warn)]",
                      )}
                    >
                      {passedGatesCount}/{evaluatedGates.length} OK
                    </span>
                  </div>
                  <div className="grid grid-cols-1 divide-y divide-[var(--border)]/60 text-[11.5px] sm:grid-cols-2 sm:divide-y-0">
                    {evaluatedGates.map((g) => (
                      <div
                        key={g.id}
                        className="flex items-center justify-between gap-2 border-b border-[var(--border)]/50 px-2.5 py-1.5 sm:odd:border-r"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[var(--text-secondary)]">{g.label}</div>
                          <div className="font-mono-num text-[10px] text-[var(--text-muted)]">
                            Seuil {g.target}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="font-mono-num font-semibold text-[var(--text-primary)]">
                            {g.measured}
                          </span>
                          <span
                            className={cn(
                              "rounded px-1.5 py-0.5 text-[9.5px] leading-none font-semibold",
                              g.status === "pass"
                                ? "bg-[var(--status-pass-soft)] text-[var(--status-pass)]"
                                : g.status === "near"
                                  ? "bg-[var(--status-warn-soft)] text-[var(--status-warn)]"
                                  : "bg-[var(--status-fail-soft)] text-[var(--status-fail)]",
                            )}
                          >
                            {g.status === "pass" ? "OK" : g.status === "near" ? "PROCHE" : "FAIL"}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Holo vs Apo dedicated comparative table */}
              {hasApoMetrics && (
                <div className="overflow-hidden rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)]">
                  <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5">
                    <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                      Comparaison d’états Holo (ON) ↔ Apo (OFF)
                    </span>
                    <div className="font-mono-num flex items-center gap-2 text-[10.5px] text-[var(--text-muted)]">
                      {pocketRmsd !== null && <span>ΔPoche {pocketRmsd.toFixed(2)} Å</span>}
                      {availablePairs.some((p) => p.id === "holo_apo") && (
                        <button
                          type="button"
                          onClick={() => {
                            setSuperposePair("holo_apo");
                            setTab("structure");
                          }}
                          className="cursor-pointer rounded border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white"
                        >
                          Voir en 3D
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="divide-y divide-[var(--border)] text-[11.5px]">
                    <div className="grid grid-cols-4 bg-[var(--bg-subtle)]/40 px-2.5 py-1 text-[10px] font-medium text-[var(--text-muted)]">
                      <span>Métrique</span>
                      <span className="text-right">Holo</span>
                      <span className="text-right">Apo</span>
                      <span className="text-right">Δ ON–OFF</span>
                    </div>
                    {apoComparisonRows.map((row) => (
                      <div
                        key={row.label}
                        className="grid grid-cols-4 items-center px-2.5 py-1.5"
                      >
                        <span className="truncate text-[var(--text-secondary)]">{row.label}</span>
                        <span className="font-mono-num text-right text-[var(--text-primary)]">
                          {row.holo}
                        </span>
                        <span className="font-mono-num text-right text-[var(--text-secondary)]">
                          {row.apo}
                        </span>
                        <span
                          className={cn(
                            "font-mono-num text-right font-medium",
                            row.delta.tone === "pass"
                              ? "text-[var(--status-pass)]"
                              : row.delta.tone === "fail"
                                ? "text-[var(--status-fail)]"
                                : "text-[var(--text-muted)]",
                          )}
                        >
                          {row.delta.text}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Dynamic MD 310 K Trajectory Chart (Planarity & Ligand RMSD Holo vs Apo) */}
              {diagnosticsQuery.data?.md_trajectory && (
                <MdTrajectoryChart trajectory={diagnosticsQuery.data.md_trajectory} />
              )}

              {/* Real-world Nature 2018 crystal benchmark (6CZI mFAP2b + DFHBI) */}
              {bench6cziQuery.data && (
                <div className="overflow-hidden rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)]">
                  <button
                    type="button"
                    onClick={() => setShow6cziBench((v) => !v)}
                    className="flex w-full cursor-pointer items-center justify-between bg-[var(--bg-subtle)] px-2.5 py-1.5 text-left"
                  >
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                      <Award className="h-3.5 w-3.5 text-[var(--accent)]" />
                      Étalon cristallin 6CZI (Nature 2018)
                    </span>
                    <span className="font-mono-num inline-flex items-center gap-1.5 text-[10.5px] text-[var(--text-muted)]">
                      <span>Kd exp. {bench6cziQuery.data.experimental.kd_um} µM</span>
                      {show6cziBench ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </span>
                  </button>
                  {show6cziBench && (
                    <div className="divide-y divide-[var(--border)] text-[11.5px]">
                      <div className="grid grid-cols-3 bg-[var(--bg-subtle)]/40 px-2.5 py-1 text-[10px] font-medium text-[var(--text-muted)]">
                        <span>Critère fluo</span>
                        <span className="text-right">Ce candidat</span>
                        <span className="text-right">6CZI (mFAP2b)</span>
                      </div>
                      {[
                        {
                          label: "Enfouissement SASA",
                          cand: holoBurial !== null ? `${holoBurial.toFixed(1)}%` : "—",
                          ref: `${bench6cziQuery.data.measured.ligand_burial_pct.toFixed(1)}%`,
                          ok: holoBurial !== null ? holoBurial >= 85 : null,
                        },
                        {
                          label: "Photophysique",
                          cand: holoPhoto !== null ? holoPhoto.toFixed(1) : "—",
                          ref:
                            bench6cziQuery.data.measured.photophysics_score !== null
                              ? bench6cziQuery.data.measured.photophysics_score.toFixed(1)
                              : "—",
                          ok: holoPhoto !== null ? holoPhoto >= 50 : null,
                        },
                        {
                          label: "Planarité SVD",
                          cand: fmtMetric(variant.fluorophore_planarity_rmsd, 3, " Å"),
                          ref:
                            bench6cziQuery.data.measured.planarity_rmsd !== null
                              ? `${bench6cziQuery.data.measured.planarity_rmsd.toFixed(3)} Å`
                              : "—",
                          ok:
                            parseMetricNum(variant.fluorophore_planarity_rmsd) !== null
                              ? (parseMetricNum(variant.fluorophore_planarity_rmsd) ?? 9) <= 0.15
                              : null,
                        },
                        {
                          label: "Twist méthine",
                          cand: fmtMetric(variant.fluorophore_twist_deg, 1, "°"),
                          ref:
                            bench6cziQuery.data.measured.methine_twist_deg !== null
                              ? `${bench6cziQuery.data.measured.methine_twist_deg.toFixed(1)}°`
                              : "—",
                          ok:
                            parseMetricNum(variant.fluorophore_twist_deg) !== null
                              ? (parseMetricNum(variant.fluorophore_twist_deg) ?? 90) <= 18
                              : null,
                        },
                        {
                          label: "Ponts H phénolate",
                          cand: fmtMetric(variant.fluorophore_phenolate_hbonds, 0),
                          ref: String(bench6cziQuery.data.measured.n_phenolate_hbonds),
                          ok:
                            parseMetricNum(variant.fluorophore_phenolate_hbonds) !== null
                              ? (parseMetricNum(variant.fluorophore_phenolate_hbonds) ?? 0) >= 1
                              : null,
                        },
                        {
                          label: "Affinité Kd",
                          cand: b2HoloKd !== null ? `${b2HoloKd.toFixed(2)} µM` : "—",
                          ref: `${bench6cziQuery.data.experimental.kd_um.toFixed(2)} µM`,
                          ok: b2HoloKd !== null ? b2HoloKd <= 10.0 : null,
                        },
                      ].map((row) => (
                        <div key={row.label} className="grid grid-cols-3 items-center px-2.5 py-1.5">
                          <span className="truncate text-[var(--text-secondary)]">{row.label}</span>
                          <span
                            className={cn(
                              "font-mono-num text-right font-medium",
                              row.ok === true
                                ? "text-[var(--status-pass)]"
                                : row.ok === false
                                  ? "text-[var(--status-warn)]"
                                  : "text-[var(--text-primary)]",
                            )}
                          >
                            {row.cand}
                          </span>
                          <span className="font-mono-num text-right text-[var(--text-muted)]">
                            {row.ref}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Threshold gauge bars */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <ThresholdGauge
                  label="pLDDT moyen"
                  value={plddtVal}
                  min={0}
                  max={100}
                  threshold={85}
                  mode="gte"
                />
                <ThresholdGauge
                  label="mRMSD motif"
                  value={mrmsdVal}
                  unit=" Å"
                  min={0}
                  max={4}
                  threshold={1.5}
                  mode="lte"
                  digits={2}
                />
                <ThresholdGauge
                  label="RMSD global"
                  value={parseMetricNum(variant.rmsd_angstrom)}
                  unit=" Å"
                  min={0}
                  max={6}
                  threshold={2.0}
                  mode="lte"
                  digits={2}
                />
                <ThresholdGauge
                  label="Burial ligand"
                  value={holoBurial}
                  unit="%"
                  min={0}
                  max={100}
                  threshold={85}
                  mode="gte"
                />
                <ThresholdGauge
                  label="Photophysique"
                  value={holoPhoto}
                  min={0}
                  max={100}
                  threshold={35}
                  mode="gte"
                />
                <ThresholdGauge
                  label="Switch allostérique"
                  value={switchVal}
                  min={0}
                  max={100}
                  threshold={20}
                  mode="gte"
                />
                <ThresholdGauge
                  label="Boltz-2 P(bind)"
                  value={bindProbVal}
                  min={0}
                  max={1}
                  threshold={0.45}
                  mode="gte"
                  digits={2}
                />
                <ThresholdGauge
                  label="MD Score (310 K)"
                  value={mdScore}
                  min={0}
                  max={100}
                  threshold={45}
                  mode="gte"
                />
              </div>

              {/* Secondary structure H / E / C bar */}
              <div className="space-y-2 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] p-2.5">
                <div className="flex items-center justify-between text-[11.5px]">
                  <span className="font-medium text-[var(--text-primary)]">
                    Structure secondaire
                  </span>
                  <div className="font-mono-num flex items-center gap-3 text-[11px] text-[var(--text-secondary)]">
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-[2px] bg-[#6366f1]" />H {helixPct.toFixed(1)}%
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-[2px] bg-[#f59e0b]" />E {betaPct.toFixed(1)}%
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-[2px] bg-[#8b9bb4]" />C {coilPct.toFixed(1)}%
                    </span>
                  </div>
                </div>
                <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                  <div
                    className="h-full bg-[#6366f1]"
                    style={{ width: `${(helixPct / ssTotal) * 100}%` }}
                  />
                  <div
                    className="h-full bg-[#f59e0b]"
                    style={{ width: `${(betaPct / ssTotal) * 100}%` }}
                  />
                  <div
                    className="h-full bg-[#8b9bb4]"
                    style={{ width: `${(coilPct / ssTotal) * 100}%` }}
                  />
                </div>
              </div>

              {/* Full physico-chemical spec grid */}
              <div className="grid grid-cols-2 gap-1.5">
                {specItems.map((item) => (
                  <div
                    key={item.label}
                    className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)]/55 px-2.5 py-1.5 text-[11.5px]"
                  >
                    <span className="truncate text-[var(--text-muted)]">{item.label}</span>
                    <span className="font-mono-num whitespace-nowrap font-medium text-[var(--text-primary)]">
                      {item.value}
                    </span>
                  </div>
                ))}
              </div>

              {/* Raw AA sequence box */}
              <div className="space-y-1.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] p-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                    Séquence brute ({sequence.length} AA)
                  </span>
                  <button
                    type="button"
                    onClick={handleCopySequence}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    {copiedSeq ? (
                      <>
                        <Check className="h-3 w-3 text-[var(--status-pass)]" />
                        <span>Copié</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>Copier</span>
                      </>
                    )}
                  </button>
                </div>
                <p className="font-mono-num break-all text-[11px] leading-relaxed text-[var(--text-primary)] select-all">
                  {sequence || "—"}
                </p>
              </div>
            </div>
          )}

          {tab === "dna" && (
            <div className="space-y-3">
              <div className="space-y-3 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-subtle)]/40 p-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1">
                    <label className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                      Organisme hôte
                    </label>
                    <div className="flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] p-0.5">
                      <button
                        type="button"
                        onClick={() => setDnaHost("ecoli")}
                        className={cn(
                          "cursor-pointer rounded-[4px] px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                          dnaHost === "ecoli"
                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                        )}
                      >
                        E. coli BL21(DE3)
                      </button>
                      <button
                        type="button"
                        onClick={() => setDnaHost("hek293")}
                        className={cn(
                          "cursor-pointer rounded-[4px] px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                          dnaHost === "hek293"
                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                        )}
                      >
                        HEK293
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 pt-4">
                    <Switch
                      id="his-tev-switch"
                      checked={addHisTev}
                      onCheckedChange={setAddHisTev}
                    />
                    <label
                      htmlFor="his-tev-switch"
                      className="cursor-pointer text-[12px] text-[var(--text-primary)] select-none"
                    >
                      Ajouter tag His6-TEV (N-ter)
                    </label>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] pt-1">
                  <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                    Entrée : {sequence.length} AA{addHisTev ? " (+14 AA His6-TEV)" : ""}
                  </span>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!sequence || dnaMutation.isPending}
                    onClick={() => dnaMutation.mutate()}
                  >
                    {dnaMutation.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Dna className="h-3.5 w-3.5" />
                    )}
                    <span>Optimiser l’ADN</span>
                  </Button>
                </div>
              </div>

              {dnaMutation.isError && (
                <div className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--status-fail)]/30 bg-[var(--status-fail-soft)] px-3 py-2 text-[12px] text-[var(--status-fail)]">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>
                    {dnaMutation.error instanceof Error
                      ? dnaMutation.error.message
                      : "Erreur lors de l’optimisation de codons."}
                  </span>
                </div>
              )}

              {!dnaResult && !dnaMutation.isPending && (
                <div className="space-y-2.5 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                      Pré-diagnostic clonage &amp; synthèse (IDT / Twist)
                    </span>
                    <span className="font-mono-num rounded bg-[var(--bg-subtle)] px-2 py-0.5 text-[10.5px] text-[var(--text-secondary)]">
                      {dnaHost === "ecoli" ? "Vecteur pET-28a(+)" : "Vecteur pcDNA3.1(+)"}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)]/65 px-2.5 py-2">
                      <div className="text-[10px] text-[var(--text-muted)]">Taille insert est.</div>
                      <div className="font-mono-num mt-0.5 text-[13px] font-semibold text-[var(--text-primary)]">
                        {estDnaBp > 0 ? `${estDnaBp} bp` : "—"}
                      </div>
                    </div>
                    <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)]/65 px-2.5 py-2">
                      <div className="text-[10px] text-[var(--text-muted)]">Masse protéine</div>
                      <div className="font-mono-num mt-0.5 text-[13px] font-semibold text-[var(--text-primary)]">
                        {fmtMetric(variant.mw_kda, 1, " kDa")}
                      </div>
                    </div>
                    <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)]/65 px-2.5 py-2">
                      <div className="text-[10px] text-[var(--text-muted)]">Cys libres</div>
                      <div className="font-mono-num mt-0.5 text-[13px] font-semibold text-[var(--text-primary)]">
                        {fmtMetric(variant.n_unpaired_cys, 0)}
                      </div>
                    </div>
                    <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)]/65 px-2.5 py-2">
                      <div className="text-[10px] text-[var(--text-muted)]">Solubilité</div>
                      <div className="font-mono-num mt-0.5 text-[13px] font-semibold text-[var(--text-primary)]">
                        {fmtMetric(variant.solubility_percent, 0, "%")}
                      </div>
                    </div>
                  </div>

                  <div className="rounded-[var(--radius-sm)] border border-[var(--border)]/70 bg-[var(--bg-subtle)]/40 px-2.5 py-2 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                    L&apos;optimisation élimine automatiquement les sites de restriction Golden Gate / clonage
                    (<span className="font-code text-[11px] text-[var(--text-primary)]">BsaI, BsmBI, NdeI, XhoI, EcoRI, BamHI</span>),
                    équilibre le taux GC (48–56 %) et évite les homopolymères &ge; 6 nt pour la synthèse gBlocks / Twist.
                  </div>
                </div>
              )}

              {dnaResult && (
                <div className="space-y-3 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] p-3">
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5">
                      <div className="text-[10.5px] text-[var(--text-muted)]">Longueur</div>
                      <div className="font-mono-num text-[13px] font-semibold text-[var(--text-primary)]">
                        {dnaResult.dna_length_bp} bp
                      </div>
                    </div>
                    <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5">
                      <div className="text-[10.5px] text-[var(--text-muted)]">Taux GC</div>
                      <div className="font-mono-num text-[13px] font-semibold text-[var(--text-primary)]">
                        {dnaResult.gc_percent.toFixed(1)}%
                      </div>
                    </div>
                    <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5">
                      <div className="text-[10.5px] text-[var(--text-muted)]">CAI</div>
                      <div className="font-mono-num text-[13px] font-semibold text-[var(--text-primary)]">
                        {dnaResult.cai !== undefined ? dnaResult.cai.toFixed(2) : "—"}
                      </div>
                    </div>
                    <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5">
                      <div className="text-[10.5px] text-[var(--text-muted)]">Sites retirés</div>
                      <div className="font-mono-num truncate text-[12px] font-medium text-[var(--text-primary)]">
                        {dnaResult.removed_sites && dnaResult.removed_sites.length > 0
                          ? dnaResult.removed_sites.join(", ")
                          : "Aucun"}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                        Séquence codante (FASTA)
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Button size="sm" variant="secondary" onClick={handleCopyDna}>
                          {copiedDna ? (
                            <>
                              <Check className="h-3.5 w-3.5 text-[var(--status-pass)]" />
                              <span>Copié</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" />
                              <span>Copier FASTA</span>
                            </>
                          )}
                        </Button>
                        <Button size="sm" variant="secondary" onClick={handleDownloadFasta}>
                          <Download className="h-3.5 w-3.5" />
                          <span>Télécharger</span>
                        </Button>
                      </div>
                    </div>

                    <pre className="font-mono-num max-h-[200px] overflow-auto rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] p-2.5 text-[11px] leading-relaxed whitespace-pre-wrap break-all text-[var(--text-primary)] select-all">
                      {dnaResult.fasta}
                    </pre>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
