import { useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Atom,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Crosshair,
  Download,
  FileCode2,
  FlaskConical,
  Hammer,
  Layers,
  Link2,
  Loader2,
  Maximize2,
  Minimize2,
  Search,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { api } from "@/api/client";
import { ApiError, type PdbBuildResult, type PdbInspectResult } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import { Button, InfoTooltip, Slider, Switch, cn } from "@/ui/design-system";
import type { MolstarFocusTarget } from "@/features/viewer-3d/MolstarViewport";
import {
  analyzePdbGeometry,
  BIOSENSOR_TEMPLATES,
  type BiosensorTemplate,
  type GapRow,
} from "./pdbGeometry";

const ION_PRETTY: Record<string, string> = {
  CA: "Ca²⁺",
  ZN: "Zn²⁺",
  MG: "Mg²⁺",
  FE: "Fe²⁺/³⁺",
  MN: "Mn²⁺",
  CU: "Cu²⁺",
  CO: "Co²⁺",
  NI: "Ni²⁺",
  NA: "Na⁺",
  K: "K⁺",
};

export interface TargetViewerSlotProps {
  pdbText: string | null;
  format: "pdb" | "cif";
  filename: string;
  highlightedResidue: number | null;
  focusTarget?: MolstarFocusTarget | null;
  topOverlay?: React.ReactNode;
}

export interface TargetBuilderViewProps {
  viewerSlot?: (props: TargetViewerSlotProps) => React.ReactNode;
}

type ExtractionMode = "metal_site" | "ligand_pocket" | "domain";
type WizardStep = 1 | 2 | 3;
type GeometryTab = "coordination" | "gaps" | "summary";

const MODE_CARDS: Array<{
  id: ExtractionMode;
  label: string;
  shortDesc: string;
  icon: typeof Atom;
}> = [
  {
    id: "metal_site",
    label: "Site métallique",
    shortDesc: "Ion + coordinateurs",
    icon: Atom,
  },
  {
    id: "ligand_pocket",
    label: "Poche ligand",
    shortDesc: "Molécule + poche",
    icon: FlaskConical,
  },
  {
    id: "domain",
    label: "Domaine",
    shortDesc: "Chaîne / plage AA",
    icon: Layers,
  },
];

const WIZARD_STEPS: Array<{ id: WizardStep; title: string }> = [
  { id: 1, title: "Source" },
  { id: 2, title: "Site & Fluo" },
  { id: 3, title: "Construire" },
];

const SPRING = { type: "spring" as const, stiffness: 420, damping: 34, mass: 0.9 };

function normalizeServerGaps(raw: Array<Record<string, unknown>> | undefined): GapRow[] {
  if (!raw || raw.length === 0) return [];
  return raw.map((g) => {
    const dist = Number(g.distance_a ?? g.ca_distance ?? g.distance ?? 0);
    const from = String(g.from ?? g.start ?? g.res_a ?? g.prev ?? "—");
    const to = String(g.to ?? g.end ?? g.res_b ?? g.next ?? "—");
    const fromNum = parseInt(from.replace(/[^\d]/g, ""), 10);
    const toNum = parseInt(to.replace(/[^\d]/g, ""), 10);
    const minLinker = dist > 4.4 ? Math.max(2, Math.ceil(dist / 3.2)) : null;
    const note = String(
      g.note ??
        g.recommended ??
        (g.min_aa
          ? `Linker prévu : ${g.min_aa}–${g.max_aa ?? g.min_aa} AA`
          : minLinker !== null
            ? `Linker conseillé : ${minLinker}–${minLinker + 3} AA`
            : "Rupture détectée"),
    );
    return {
      from,
      to,
      fromResseq: Number.isFinite(fromNum) ? fromNum : 0,
      toResseq: Number.isFinite(toNum) ? toNum : 0,
      distanceA: Number.isFinite(dist) ? dist : 0,
      minLinkerAa: minLinker,
      status: dist > 11 ? "gap" : dist > 4.4 ? "warn" : "ok",
      note,
    };
  });
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const str = String(reader.result || "");
      const idx = str.indexOf(",");
      resolve(idx >= 0 ? str.slice(idx + 1) : str);
    };
    reader.onerror = () => reject(new Error("Lecture du fichier impossible."));
    reader.readAsDataURL(file);
  });
}

export function TargetBuilderView({ viewerSlot }: TargetBuilderViewProps) {
  const queryClient = useQueryClient();
  const mockMode = useStudioStore((s) => s.mockMode);
  const draftConfig = useStudioStore((s) => s.draftConfig);
  const setActiveView = useStudioStore((s) => s.setActiveView);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [step, setStep] = useState<WizardStep>(1);
  const [source, setSource] = useState(draftConfig.inputs.target || "1CLL");
  const [recentFilter, setRecentFilter] = useState("");
  const [mode, setMode] = useState<ExtractionMode>("metal_site");
  const [selectedEntity, setSelectedEntity] = useState<string>("");
  const [residueRange, setResidueRange] = useState("");
  const [maxAnchorResidues, setMaxAnchorResidues] = useState(4);
  const [pocketCutoff, setPocketCutoff] = useState(4.5);

  const [biosensorMode, setBiosensorMode] = useState(true);
  const [ligandPath, setLigandPath] = useState(
    draftConfig.inputs.ligand || "inputs/ligands/DFHBI-1T.sdf",
  );
  const [pubchemQuery, setPubchemQuery] = useState("");
  const [reporterDistance, setReporterDistance] = useState(
    draftConfig.rfdiffusion.boltzgen_allosteric_distance ?? 6.8,
  );
  const [outputName, setOutputName] = useState("");

  const pipelineMinLen = draftConfig.design.min_length || 120;
  const pipelineMaxLen = draftConfig.design.max_length || 150;

  const [inspectResult, setInspectResult] = useState<PdbInspectResult | null>(null);
  const [buildResult, setBuildResult] = useState<PdbBuildResult | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewFormat, setPreviewFormat] = useState<"pdb" | "cif">("pdb");
  const [previewFilename, setPreviewFilename] = useState("target.pdb");
  const [highlightedResidue, setHighlightedResidue] = useState<number | null>(null);
  const [focusTarget, setFocusTarget] = useState<MolstarFocusTarget | null>(null);
  const [geomTab, setGeomTab] = useState<GeometryTab>("coordination");
  const [auditOpen, setAuditOpen] = useState(true);
  const [focus3D, setFocus3D] = useState(false);

  const [inspecting, setInspecting] = useState(false);
  const [building, setBuilding] = useState(false);
  const [fetchingLig, setFetchingLig] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [showErrorDetail, setShowErrorDetail] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const workspaceQuery = useQuery({
    queryKey: ["workspace", mockMode],
    queryFn: () => api.getWorkspace(),
    staleTime: 15_000,
  });

  // Already sorted most-recent first by backend; reinforce client-side when mtime is present
  const targets = useMemo(() => {
    const list = [...(workspaceQuery.data?.targets ?? [])];
    list.sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0) || a.name.localeCompare(b.name));
    return list;
  }, [workspaceQuery.data?.targets]);

  const recentSources = useMemo(() => {
    const list = [...(workspaceQuery.data?.recent_sources ?? [])];
    list.sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0) || a.code.localeCompare(b.code));
    return list;
  }, [workspaceQuery.data?.recent_sources]);

  type UnifiedRecentItem =
    | {
        key: string;
        kind: "target";
        label: string;
        meta: string;
        path: string;
        mtime: number;
      }
    | {
        key: string;
        kind: "source";
        label: string;
        meta: string;
        code: string;
        path: string;
        mtime: number;
      };

  const unifiedRecents = useMemo<UnifiedRecentItem[]>(() => {
    const items: UnifiedRecentItem[] = [
      ...targets.map((t) => ({
        key: `target:${t.path}`,
        kind: "target" as const,
        label: t.name,
        meta: `${t.n_residues} AA`,
        path: t.path,
        mtime: t.mtime ?? 0,
      })),
      ...recentSources.map((s) => ({
        key: `source:${s.code}`,
        kind: "source" as const,
        label: s.code,
        meta: s.source_kind === "uniprot" ? "UniProt" : "RCSB",
        code: s.code,
        path: s.path,
        mtime: s.mtime ?? 0,
      })),
    ];
    items.sort((a, b) => b.mtime - a.mtime || a.label.localeCompare(b.label));
    return items;
  }, [targets, recentSources]);

  const filteredRecents = useMemo(() => {
    const q = recentFilter.trim().toLowerCase();
    if (!q) return unifiedRecents;
    return unifiedRecents.filter(
      (item) =>
        item.label.toLowerCase().includes(q) || item.meta.toLowerCase().includes(q),
    );
  }, [unifiedRecents, recentFilter]);

  const ligands = useMemo(() => {
    const list = [...(workspaceQuery.data?.ligands ?? [])];
    list.sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0) || a.name.localeCompare(b.name));
    return list;
  }, [workspaceQuery.data?.ligands]);

  // Load preview for current target on mount if available
  useEffect(() => {
    let active = true;
    const initial = draftConfig.inputs.target;
    if (!initial) return;
    api
      .previewPdb(initial)
      .then((res) => {
        if (!active) return;
        setPreviewText(res.pdb_text);
        setPreviewFormat(res.format);
        setPreviewFilename(res.filename);
      })
      .catch(() => {
        /* ignore if file doesn't exist yet */
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mockMode]);

  const setErr = (err: unknown) => {
    if (err instanceof ApiError) {
      setErrorMsg(err.message);
      setErrorDetail(err.technicalDetail || null);
    } else {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setErrorDetail(null);
    }
    setSuccessMsg(null);
    setShowErrorDetail(false);
  };

  const clearFeedback = () => {
    setErrorMsg(null);
    setErrorDetail(null);
    setSuccessMsg(null);
    setShowErrorDetail(false);
  };

  const applyTemplate = async (tpl: BiosensorTemplate) => {
    clearFeedback();
    setMode(tpl.mode);
    setBiosensorMode(true);
    setReporterDistance(tpl.reporterDistance);
    setPocketCutoff(tpl.pocketCutoff);
    setMaxAnchorResidues(tpl.maxAnchors);
    setHighlightedResidue(null);

    const matchingLig = ligands.find((l) =>
      l.name.toLowerCase().includes(tpl.ligandHint.toLowerCase()),
    );
    if (matchingLig) setLigandPath(matchingLig.path);
    else setPubchemQuery(tpl.pubchemFallback);

    const matchingTarget = targets.find((t) =>
      t.name.toLowerCase().includes(tpl.targetHint.toLowerCase()),
    );

    if (matchingTarget) {
      setSource(matchingTarget.path);
      try {
        const prev = await api.previewPdb(matchingTarget.path);
        setPreviewText(prev.pdb_text);
        setPreviewFormat(prev.format);
        setPreviewFilename(prev.filename);
        setStep(3);
        setSuccessMsg(`Template « ${tpl.name} » chargé (${matchingTarget.name}).`);
      } catch {
        setStep(3);
        setSuccessMsg(`Template « ${tpl.name} » appliqué.`);
      }
    } else {
      setSource(tpl.sourceCode);
      setStep(1);
      setSuccessMsg(`Template « ${tpl.name} » pré-rempli (${tpl.sourceCode}).`);
    }
  };

  const handleInspect = async (overrideSource?: string) => {
    clearFeedback();
    const targetSrc = (overrideSource ?? source).trim();
    if (!targetSrc) {
      setErrorMsg("Indiquez un code PDB (ex. 1CLL), un ID UniProt ou un fichier.");
      return;
    }
    setInspecting(true);
    try {
      const res = await api.inspectPdb(targetSrc);
      setInspectResult(res);
      setBuildResult(null);
      setPreviewText(res.pdb_text);
      setPreviewFormat("pdb");
      setPreviewFilename(res.resolved_pdb.split(/[\\/]/).pop() || `${targetSrc}.pdb`);
      setHighlightedResidue(null);

      // Auto-pick best extraction mode & first entity + focus 3D camera on it
      if (res.metals?.length) {
        const m0 = res.metals[0];
        const seq0 = m0.res_seq ?? m0.resseq;
        const elem0 = (m0.element || m0.res_name || "ION").toUpperCase();
        setMode("metal_site");
        setSelectedEntity(m0.id);
        setFocusTarget({
          auth_asym_id: m0.chain,
          auth_seq_id: seq0,
          auth_comp_id: (m0.res_name || m0.element || "").toUpperCase() || undefined,
          label: `${ION_PRETTY[elem0] || elem0} ${m0.chain}:${seq0 ?? ""}`,
          nonce: Date.now(),
        });
      } else if (res.ligands?.length) {
        const l0 = res.ligands[0];
        const seq0 = l0.res_seq ?? l0.resseq;
        const rname0 = l0.res_name ?? l0.resname ?? "LIG";
        setMode("ligand_pocket");
        setSelectedEntity(l0.id);
        setFocusTarget({
          auth_asym_id: l0.chain,
          auth_seq_id: seq0,
          auth_comp_id: rname0,
          label: `${rname0} ${l0.chain}:${seq0 ?? ""}`,
          nonce: Date.now(),
        });
      } else if (res.chains?.length) {
        const c0 = res.chains[0];
        const cid = c0.chain ?? c0.id ?? "A";
        setMode("domain");
        setSelectedEntity(cid);
        setFocusTarget({
          auth_asym_id: cid,
          label: `Chaîne ${cid}`,
          nonce: Date.now(),
        });
      } else {
        setSelectedEntity("");
        setFocusTarget(null);
      }

      setSuccessMsg(
        `Inspecté : ${res.chains?.length ?? 0} chaîne(s), ${res.metals?.length ?? 0} ion(s), ${res.ligands?.length ?? 0} ligand(s).`,
      );
      queryClient.invalidateQueries({ queryKey: ["workspace"] });
      setStep(2);
    } catch (err) {
      setErr(err);
    } finally {
      setInspecting(false);
    }
  };

  const handleSelectExistingTarget = async (path: string) => {
    if (!path) return;
    clearFeedback();
    setSource(path);
    setBuildResult(null);
    setHighlightedResidue(null);
    try {
      const prev = await api.previewPdb(path);
      setPreviewText(prev.pdb_text);
      setPreviewFormat(prev.format);
      setPreviewFilename(prev.filename);
    } catch (err) {
      setErr(err);
    }
  };

  const handleUploadPdb = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    clearFeedback();
    setUploading(true);
    try {
      const b64 = await readFileAsBase64(file);
      const uploaded = await api.uploadFile("target", file.name, b64);
      setSource(uploaded.path);
      await queryClient.invalidateQueries({ queryKey: ["workspace"] });
      await handleInspect(uploaded.path);
    } catch (err) {
      setErr(err);
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  };

  const handleFetchPubchem = async () => {
    clearFeedback();
    if (!pubchemQuery.trim()) {
      setErrorMsg("Saisissez un nom chimique (ex. DFHO), un CID PubChem ou un SMILES.");
      return;
    }
    setFetchingLig(true);
    try {
      const res = await api.fetchPubchem(pubchemQuery.trim());
      setLigandPath(res.path);
      setPubchemQuery("");
      await queryClient.invalidateQueries({ queryKey: ["workspace"] });
      setSuccessMsg(
        `${res.name} (${res.n_heavy_atoms} atomes) téléchargé et enregistré dans vos fluorophores récents.`,
      );
    } catch (err) {
      setErr(err);
    } finally {
      setFetchingLig(false);
    }
  };

  const handleBuild = async () => {
    clearFeedback();
    if (!source.trim()) {
      setErrorMsg("Choisissez d'abord un PDB source à l'étape 1.");
      setStep(1);
      return;
    }
    setBuilding(true);
    try {
      const payload: Record<string, unknown> = {
        source: source.trim(),
        mode,
        output_name: outputName.trim(),
        pocket_cutoff: pocketCutoff,
        max_anchor_residues: maxAnchorResidues,
        min_length: pipelineMinLen,
        max_length: pipelineMaxLen,
        reporter_distance: reporterDistance,
      };
      if (mode === "metal_site" && selectedEntity) payload.metal_id = selectedEntity;
      if (mode === "ligand_pocket" && selectedEntity) payload.ligand_id = selectedEntity;
      if (mode === "domain") {
        if (selectedEntity) payload.target_chain = selectedEntity;
        if (residueRange.trim()) payload.residue_range = residueRange.trim();
      }
      if (biosensorMode && ligandPath.trim()) {
        payload.reporter_ligand = ligandPath.trim();
      }
      const res = await api.buildPdb(payload);
      setBuildResult(res);
      setPreviewText(res.pdb_text);
      setPreviewFormat("pdb");
      setPreviewFilename(res.output_pdb.split(/[\\/]/).pop() || "target.pdb");
      setSource(res.output_pdb);
      setHighlightedResidue(null);
      if (res.ligand_sdf) setLigandPath(res.ligand_sdf);
      await queryClient.invalidateQueries({ queryKey: ["workspace"] });
      setSuccessMsg(`PDB créé : ${res.output_pdb.split(/[\\/]/).pop()}`);
    } catch (err) {
      setErr(err);
    } finally {
      setBuilding(false);
    }
  };

  const handleDownloadPreview = () => {
    if (!previewText) return;
    const blob = new Blob([previewText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = previewFilename || "target.pdb";
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleApplyToPipeline = () => {
    clearFeedback();
    const cur = useStudioStore.getState().draftConfig;
    const resolvedTarget = buildResult?.output_pdb || source.trim();
    const resolvedLigand = biosensorMode
      ? buildResult?.ligand_sdf || ligandPath.trim()
      : cur.inputs.ligand;

    useStudioStore.getState().patchDraftConfig({
      inputs: {
        ...cur.inputs,
        target: resolvedTarget,
        ligand: resolvedLigand,
      },
      rfdiffusion: {
        ...cur.rfdiffusion,
        contigs: "auto",
        boltzgen_allosteric_distance: reporterDistance,
        boltzgen_lock_fluorophore: biosensorMode,
      },
    });
    setActiveView("pipeline");
  };

  interface EntityCardItem {
    id: string;
    label: string;
    meta: string;
    detail?: string;
    focus: Omit<MolstarFocusTarget, "nonce">;
  }

  const entities = useMemo<EntityCardItem[]>(() => {
    if (!inspectResult) return [];
    if (mode === "metal_site") {
      return (inspectResult.metals ?? []).map((m) => {
        const seq = m.res_seq ?? m.resseq;
        const elem = (m.element || m.res_name || "ION").toUpperCase();
        const prettyIon = ION_PRETTY[elem] || elem;
        const nCoord = m.n_coordinating ?? m.count ?? m.coordinating_residues?.length ?? 0;
        const coords = m.coordinating_residues ?? [];
        const meanDist =
          coords.length > 0
            ? coords.reduce((s, r) => s + (r.distance_angstrom || 0), 0) / coords.length
            : null;
        const residueSummary = coords
          .slice(0, 6)
          .map((r) => `${r.res_name}${r.res_seq}`)
          .join(", ");
        return {
          id: m.id,
          label: `${prettyIon} · Chaîne ${m.chain}:${seq ?? "?"}`,
          meta:
            nCoord > 0
              ? `${nCoord} coord.${meanDist ? ` · ${meanDist.toFixed(2)} Å` : ""}`
              : "ion",
          detail: residueSummary || m.geometry || undefined,
          focus: {
            auth_asym_id: m.chain,
            auth_seq_id: seq,
            auth_comp_id: (m.res_name || m.element || "").toUpperCase() || undefined,
            label: `${prettyIon} ${m.chain}:${seq ?? ""}`,
          },
        };
      });
    }
    if (mode === "ligand_pocket") {
      return (inspectResult.ligands ?? []).map((l) => {
        const seq = l.res_seq ?? l.resseq;
        const rname = l.res_name ?? l.resname ?? "LIG";
        const nAtoms = l.n_heavy_atoms ?? l.n_atoms;
        const nPocket = l.n_pocket_residues ?? l.pocket_residues?.length;
        const pocketPreview = (l.pocket_residues ?? []).slice(0, 5).join(", ");
        return {
          id: l.id,
          label: `${rname} · Chaîne ${l.chain}:${seq ?? "?"}`,
          meta:
            [nAtoms ? `${nAtoms} at.` : null, nPocket ? `${nPocket} rés. poche` : null]
              .filter(Boolean)
              .join(" · ") || "ligand",
          detail: pocketPreview || undefined,
          focus: {
            auth_asym_id: l.chain,
            auth_seq_id: seq,
            auth_comp_id: rname,
            label: `${rname} ${l.chain}:${seq ?? ""}`,
          },
        };
      });
    }
    return (inspectResult.chains ?? []).map((c) => {
      const cid = c.chain ?? c.id ?? "A";
      const rng = c.residue_range ?? c.range;
      return {
        id: cid,
        label: `Chaîne ${cid}`,
        meta: rng ? `${rng} · ${c.n_residues} AA` : `${c.n_residues} AA`,
        detail: c.sequence_preview ? `${c.sequence_preview.slice(0, 34)}…` : undefined,
        focus: {
          auth_asym_id: cid,
          label: `Chaîne ${cid}`,
        },
      };
    });
  }, [inspectResult, mode]);

  const geomReport = useMemo(() => analyzePdbGeometry(previewText), [previewText]);

  const gapRows = useMemo(() => {
    const server = normalizeServerGaps(buildResult?.gaps);
    if (server.length > 0) return server;
    return geomReport.gaps;
  }, [buildResult, geomReport.gaps]);

  const allCoordBonds = useMemo(() => {
    if (mode === "metal_site" && selectedEntity && geomReport.metals.length > 1) {
      const matched = geomReport.metals.find(
        (m) =>
          m.id.toUpperCase() === selectedEntity.toUpperCase() ||
          `${m.element}:${m.chain}:${m.resseq}`.toUpperCase() === selectedEntity.toUpperCase(),
      );
      if (matched) return matched.bonds;
    }
    return geomReport.metals.flatMap((m) => m.bonds);
  }, [geomReport.metals, mode, selectedEntity]);

  const hasLoadedTarget = Boolean(previewText);
  const metalPretty = geomReport.metals[0]
    ? ION_PRETTY[geomReport.metals[0].element] || geomReport.metals[0].element
    : null;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdb,.cif,.mmcif"
        onChange={handleUploadPdb}
        className="hidden"
      />

      {/* Linear-style 52px Single-Line Command Header */}
      <header className="ide-header">
        <div className="flex min-w-0 items-center gap-3">
          <h1 className="font-[var(--font-display)] shrink-0 text-[15.5px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            Cible &amp; Contigs
          </h1>
          <span aria-hidden="true" className="hidden h-3.5 w-px bg-[var(--border-strong)] sm:block" />
          <p className="hidden truncate text-[12px] text-[var(--text-muted)] sm:block">
            Préparation PDB, site métallique &amp; fluorophore
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Popover.Root>
            <Popover.Trigger asChild>
              <Button variant="secondary" size="sm" className="h-8 px-2.5 text-[12px]">
                <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>Templates</span>
                <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              </Button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="end"
                sideOffset={6}
                className="z-50 w-[300px] space-y-1 rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-2 text-[12.5px]"
                style={{ boxShadow: "var(--shadow-popover)" }}
              >
                <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)]">
                  Modèles biosenseurs prêts à l&apos;emploi
                </div>
                {BIOSENSOR_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => applyTemplate(tpl)}
                    className="flex w-full cursor-pointer flex-col gap-0.5 rounded-[7px] px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <span className="font-semibold text-[var(--text-primary)]">{tpl.name}</span>
                    <span className="text-[11.5px] text-[var(--text-muted)]">{tpl.subtitle}</span>
                  </button>
                ))}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>

          <Button
            variant="primary"
            size="sm"
            className="h-8 px-3.5 text-[12px] font-semibold"
            onClick={handleApplyToPipeline}
            disabled={!source.trim()}
          >
            <span>Envoyer au Pipeline</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </header>

      {/* Main 2-Column Edge-to-Edge Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* LEFT COLUMN: Clean 3-Step Guided Builder */}
        {!focus3D && (
          <section className="flex h-full min-h-0 w-[430px] shrink-0 flex-col overflow-hidden border-r border-[var(--border)] bg-[var(--bg-surface)]">
            {/* Numbered Stepper Header with animated 2px progress hairline */}
            <div className="relative shrink-0 border-b border-[var(--border)] px-4 py-3">
              <div className="seg-track grid w-full grid-cols-3">
                {WIZARD_STEPS.map((s) => {
                  const active = step === s.id;
                  const done =
                    (s.id === 1 && hasLoadedTarget) ||
                    (s.id === 2 && Boolean(inspectResult && selectedEntity)) ||
                    (s.id === 3 && Boolean(buildResult));
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setStep(s.id)}
                      className={cn(
                        "relative flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-[7px] px-2 text-[12px] font-medium transition-colors",
                        active
                          ? "text-[var(--text-primary)]"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                      )}
                    >
                      {active && (
                        <motion.span
                          layoutId="target-wizard-step"
                          transition={SPRING}
                          className="absolute inset-0 rounded-[7px] bg-[var(--bg-pill-active)] shadow-[var(--shadow-pill-active)]"
                        />
                      )}
                      <span
                        className={cn(
                          "font-mono-num relative z-10 inline-flex h-[17px] w-[17px] shrink-0 items-center justify-center rounded-full text-[10.5px] font-semibold",
                          done && !active
                            ? "bg-[var(--status-pass-soft)] text-[var(--status-pass)]"
                            : active
                              ? "bg-[var(--accent-solid)] text-white"
                              : "bg-[var(--bg-hover)] text-[var(--text-muted)]",
                        )}
                      >
                        {done && !active ? <Check className="h-2.5 w-2.5" /> : s.id}
                      </span>
                      <span className="relative z-10 truncate">{s.title}</span>
                    </button>
                  );
                })}
              </div>
              <div className="absolute right-0 bottom-0 left-0 h-[2px] bg-transparent">
                <div
                  className={cn(
                    "h-full transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]",
                    buildResult
                      ? "bg-gradient-to-r from-[#2563eb] to-[#34d399]"
                      : "bg-[var(--accent)]",
                  )}
                  style={{ width: `${(step / 3) * 100}%` }}
                />
              </div>
            </div>

            {/* Inline Feedback Toast */}
            {(errorMsg || successMsg) && (
              <div className="shrink-0 border-b border-[var(--border)] px-4 py-2.5">
                {errorMsg && (
                  <div className="rounded-[9px] bg-[var(--status-fail-soft)] px-3 py-2 text-[12px] text-[var(--status-fail)]">
                    <div className="flex items-start gap-2">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div>{errorMsg}</div>
                        {errorDetail && (
                          <button
                            type="button"
                            onClick={() => setShowErrorDetail((v) => !v)}
                            className="mt-1 cursor-pointer text-[11px] underline opacity-85 hover:opacity-100"
                          >
                            {showErrorDetail ? "Masquer les détails" : "Détails techniques"}
                          </button>
                        )}
                        {showErrorDetail && errorDetail && (
                          <pre className="font-code mt-1.5 max-h-24 overflow-auto rounded bg-[var(--bg-surface)] p-2 text-[10.5px] text-[var(--text-secondary)]">
                            {errorDetail}
                          </pre>
                        )}
                      </div>
                    </div>
                  </div>
                )}
                {successMsg && !errorMsg && (
                  <div className="flex items-start gap-2 rounded-[9px] bg-[var(--status-pass-soft)] px-3 py-2 text-[12px] text-[var(--status-pass)]">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{successMsg}</span>
                  </div>
                )}
              </div>
            )}

            {/* Step Body */}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <AnimatePresence mode="wait" initial={false}>
                {/* ==================== STEP 1 : SOURCE & RÉCENTS ==================== */}
                {step === 1 && (
                  <motion.div
                    key="step-1"
                    initial={{ opacity: 0, x: -6 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 6 }}
                    transition={{ duration: 0.14 }}
                    className="flex min-h-0 flex-1 flex-col gap-4 p-5"
                  >
                    {/* RCSB / UniProt Input */}
                    <div className="shrink-0 space-y-2">
                      <label className="block text-[12.5px] font-semibold text-[var(--text-primary)]">
                        Code RCSB, UniProt ou chemin
                      </label>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={source}
                          onChange={(e) => setSource(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") handleInspect();
                          }}
                          placeholder="ex. 1CLL, 2CBA, P0DP23…"
                          className="font-mono-num h-9 min-w-0 flex-1 rounded-[9px] border border-[var(--border)] bg-[var(--bg-control)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                        />
                        <Button
                          variant="primary"
                          size="sm"
                          className="h-9 shrink-0 px-3.5 text-[12.5px]"
                          onClick={() => handleInspect()}
                          disabled={inspecting || mockMode}
                        >
                          {inspecting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Search className="h-3.5 w-3.5" />
                          )}
                          <span>Inspecter</span>
                        </Button>
                      </div>
                    </div>

                    {/* Inspected Summary Strip (when just inspected) */}
                    {inspectResult && (
                      <div className="flex shrink-0 items-center justify-between rounded-[9px] border border-[var(--status-pass)]/30 bg-[var(--status-pass-soft)]/45 px-3.5 py-2 text-[12px]">
                        <span className="font-medium text-[var(--text-primary)]">
                          Structure inspectée
                        </span>
                        <span className="font-mono-num text-[11.5px] text-[var(--text-secondary)]">
                          {inspectResult.chains?.length ?? 0} ch. ·{" "}
                          <strong className="text-[var(--accent)]">
                            {inspectResult.metals?.length ?? 0} ion(s)
                          </strong>{" "}
                          · {inspectResult.ligands?.length ?? 0} lig.
                        </span>
                      </div>
                    )}

                    {/* Merged "Récents" Scrollable List (Built PDBs + Cached RCSB/UniProt Codes) */}
                    <div className="flex min-h-0 flex-1 flex-col border-t border-[var(--border)]/70 pt-4">
                      <div className="mb-2.5 flex shrink-0 items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                          <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                            Récents
                          </span>
                          <span className="font-mono-num text-[11.5px] text-[var(--text-muted)]">
                            ({unifiedRecents.length})
                          </span>
                        </div>

                        <Button
                          variant="secondary"
                          size="sm"
                          className="h-7 px-2.5 text-[11.5px]"
                          disabled={uploading || mockMode}
                          onClick={() => fileInputRef.current?.click()}
                        >
                          {uploading ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Upload className="h-3 w-3" />
                          )}
                          <span>Importer .pdb</span>
                        </Button>
                      </div>

                      {unifiedRecents.length > 6 && (
                        <div className="relative mb-2 shrink-0">
                          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                          <input
                            type="text"
                            value={recentFilter}
                            onChange={(e) => setRecentFilter(e.target.value)}
                            placeholder="Filtrer (1CLL, Ca3…)"
                            className="h-8 w-full rounded-[8px] border border-[var(--border)] bg-[var(--bg-track)] pr-7 pl-8 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                          />
                          {recentFilter && (
                            <button
                              type="button"
                              onClick={() => setRecentFilter("")}
                              className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                              aria-label="Effacer le filtre"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      )}

                      {unifiedRecents.length === 0 ? (
                        <div className="flex flex-col items-center justify-center gap-2 rounded-[10px] border border-dashed border-[var(--border)] p-5 text-center text-[12px] text-[var(--text-muted)]">
                          <span>Aucun PDB récent pour l&apos;instant.</span>
                          <div className="flex flex-wrap justify-center gap-1.5">
                            {["1CLL", "2CBA", "1A1L", "1STP"].map((code) => (
                              <button
                                key={code}
                                type="button"
                                onClick={() => {
                                  setSource(code);
                                  if (!mockMode) handleInspect(code);
                                }}
                                className="font-mono-num cursor-pointer rounded-[6px] border border-[var(--border)] bg-[var(--bg-control)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                              >
                                {code}
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <div className="min-h-0 flex-1 overflow-y-auto rounded-[10px] border border-[var(--border)]/80 bg-[var(--bg-track)]/45 divide-y divide-[var(--border)]/50">
                          {filteredRecents.length === 0 ? (
                            <div className="px-3 py-6 text-center text-[12px] text-[var(--text-muted)]">
                              Aucun élément correspondant à « {recentFilter} ».
                            </div>
                          ) : (
                            filteredRecents.map((item) => {
                              const active =
                                item.kind === "source"
                                  ? source.trim().toUpperCase() === item.code.toUpperCase() ||
                                    source === item.path
                                  : source === item.path;
                              return (
                                <div
                                  key={item.key}
                                  className={cn(
                                    "group flex items-center justify-between gap-2 px-3 py-2 transition-colors",
                                    active
                                      ? "bg-[var(--accent-soft)]/80"
                                      : "hover:bg-[var(--bg-hover)]/65",
                                  )}
                                >
                                  <button
                                    type="button"
                                    disabled={item.kind === "source" && (inspecting || mockMode)}
                                    onClick={() => {
                                      if (item.kind === "source") {
                                        setSource(item.code);
                                        handleInspect(item.code);
                                      } else {
                                        handleSelectExistingTarget(item.path);
                                      }
                                    }}
                                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                                  >
                                    <span
                                      className={cn(
                                        "h-1.5 w-1.5 shrink-0 rounded-full",
                                        active
                                          ? "bg-[var(--accent)]"
                                          : item.kind === "source"
                                            ? "bg-[var(--accent)]/45"
                                            : "bg-[var(--border-strong)]",
                                      )}
                                    />
                                    <span
                                      className={cn(
                                        "font-mono-num truncate text-[12.5px]",
                                        active
                                          ? "font-semibold text-[var(--accent)]"
                                          : "font-medium text-[var(--text-primary)]",
                                      )}
                                      title={item.label}
                                    >
                                      {item.label}
                                    </span>
                                  </button>

                                  <div className="flex shrink-0 items-center gap-2">
                                    <span
                                      className={cn(
                                        "font-mono-num text-[11.5px]",
                                        item.kind === "source"
                                          ? "text-[var(--accent)]/85"
                                          : "text-[var(--text-muted)]",
                                      )}
                                    >
                                      {item.meta}
                                    </span>
                                    <button
                                      type="button"
                                      disabled={inspecting || mockMode}
                                      onClick={() => {
                                        const targetArg =
                                          item.kind === "source" ? item.code : item.path;
                                        setSource(targetArg);
                                        handleInspect(targetArg);
                                      }}
                                      title="Inspecter (étape 2)"
                                      className={cn(
                                        "cursor-pointer rounded-[6px] p-1 text-[var(--text-muted)] transition-opacity hover:bg-[var(--bg-control)] hover:text-[var(--accent)]",
                                        active ? "opacity-100" : "opacity-0 group-hover:opacity-100",
                                      )}
                                    >
                                      <Search className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                </div>
                              );
                            })
                          )}
                        </div>
                      )}
                    </div>
                  </motion.div>
                )}

                {/* ==================== STEP 2 : SITE ACTIF & FLUOROPHORE ==================== */}
                {step === 2 && (
                  <motion.div
                    key="step-2"
                    initial={{ opacity: 0, x: -6 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 6 }}
                    transition={{ duration: 0.14 }}
                    className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5"
                  >
                    {/* Compact 3-Column Extraction Mode Selector */}
                    <div className="space-y-2">
                      <label className="block text-[12.5px] font-semibold text-[var(--text-primary)]">
                        Type d&apos;extraction
                      </label>
                      <div className="grid grid-cols-3 gap-2">
                        {MODE_CARDS.map((m) => {
                          const Icon = m.icon;
                          const active = mode === m.id;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => {
                                setMode(m.id);
                                setSelectedEntity("");
                              }}
                              className={cn(
                                "flex cursor-pointer flex-col items-start gap-1 rounded-[9px] border px-3 py-2.5 text-left transition-all",
                                active
                                  ? "border-[var(--accent)]/55 bg-[var(--accent-soft)]"
                                  : "border-[var(--border)] bg-[var(--bg-control)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-control-hover)]",
                              )}
                            >
                              <Icon
                                className={cn(
                                  "h-4 w-4",
                                  active ? "text-[var(--accent)]" : "text-[var(--text-muted)]",
                                )}
                              />
                              <span
                                className={cn(
                                  "text-[12px] font-semibold leading-tight",
                                  active ? "text-[var(--accent)]" : "text-[var(--text-primary)]",
                                )}
                              >
                                {m.label}
                              </span>
                              <span className="text-[11px] leading-tight text-[var(--text-muted)]">
                                {m.shortDesc}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Entity Picker (ions / ligands / chains) with instant 3D camera zoom */}
                    {entities.length > 0 ? (
                      <div className="space-y-2 border-t border-[var(--border)]/70 pt-4">
                        <div className="flex items-center justify-between">
                          <label className="block text-[12.5px] font-semibold text-[var(--text-primary)]">
                            {mode === "metal_site"
                              ? "Ion métallique à verrouiller"
                              : mode === "ligand_pocket"
                                ? "Ligand à extraire"
                                : "Chaîne protéique"}
                          </label>
                          <span className="text-[11px] text-[var(--text-muted)]">
                            Clic = zoom 3D
                          </span>
                        </div>
                        <div className="max-h-48 overflow-y-auto rounded-[10px] border border-[var(--border)]/80 bg-[var(--bg-track)]/45 divide-y divide-[var(--border)]/50">
                          {entities.map((ent) => {
                            const active = selectedEntity === ent.id;
                            return (
                              <button
                                key={ent.id}
                                type="button"
                                onClick={() => {
                                  setSelectedEntity(ent.id);
                                  setHighlightedResidue(null);
                                  setFocusTarget({ ...ent.focus, nonce: Date.now() });
                                }}
                                className={cn(
                                  "flex w-full cursor-pointer flex-col gap-0.5 px-3 py-2 text-left transition-colors",
                                  active
                                    ? "bg-[var(--accent-soft)]/80"
                                    : "hover:bg-[var(--bg-hover)]/65",
                                )}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span
                                    className={cn(
                                      "text-[12.5px] font-semibold",
                                      active ? "text-[var(--accent)]" : "text-[var(--text-primary)]",
                                    )}
                                  >
                                    {ent.label}
                                  </span>
                                  <span className="inline-flex shrink-0 items-center gap-1.5">
                                    <span className="font-mono-num text-[11.5px] font-medium text-[var(--status-pass)]">
                                      {ent.meta}
                                    </span>
                                    <Crosshair
                                      className={cn(
                                        "h-3.5 w-3.5",
                                        active ? "text-[var(--accent)]" : "text-[var(--text-muted)]",
                                      )}
                                    />
                                  </span>
                                </div>
                                {ent.detail && (
                                  <div className="font-mono-num truncate text-[11px] text-[var(--text-muted)]">
                                    {ent.detail}
                                  </div>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-2 rounded-[9px] border border-[var(--border)] bg-[var(--bg-track)]/50 px-3.5 py-2.5 text-[12px] text-[var(--text-muted)]">
                        <span>Inspectez le PDB pour choisir un site précis (sinon auto).</span>
                        <Button
                          size="sm"
                          variant="secondary"
                          className="h-7 shrink-0 px-2.5 text-[11.5px]"
                          disabled={inspecting || mockMode}
                          onClick={() => handleInspect()}
                        >
                          Inspecter
                        </Button>
                      </div>
                    )}

                    {/* Mode-specific options */}
                    {mode === "domain" && (
                      <div className="space-y-1.5">
                        <label className="block text-[12px] font-medium text-[var(--text-secondary)]">
                          Plage de résidus optionnelle (ex. 15-110)
                        </label>
                        <input
                          type="text"
                          value={residueRange}
                          onChange={(e) => setResidueRange(e.target.value)}
                          placeholder="Vide = chaîne entière"
                          className="font-mono-num h-9 w-full rounded-[9px] border border-[var(--border)] bg-[var(--bg-control)] px-3 text-[12.5px] text-[var(--text-primary)]"
                        />
                      </div>
                    )}

                    {mode === "ligand_pocket" && (
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <label className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)]">
                            <span>Résidus d&apos;ancrage</span>
                            <InfoTooltip content="Nombre de résidus clés verrouillés autour du ligand (0 = 100 % de novo, 4 = recommandé).">
                              <span className="inline-flex h-4 w-4 cursor-help items-center justify-center rounded-full bg-[var(--bg-hover)] text-[10px]">
                                ?
                              </span>
                            </InfoTooltip>
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={12}
                            value={maxAnchorResidues}
                            onChange={(e) =>
                              setMaxAnchorResidues(
                                Math.max(0, Math.min(12, Number(e.target.value) || 0)),
                              )
                            }
                            className="font-mono-num h-9 w-full rounded-[9px] border border-[var(--border)] bg-[var(--bg-control)] px-3 text-[12.5px] text-[var(--text-primary)]"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)]">
                            <span>Rayon poche (Å)</span>
                            <InfoTooltip content="Distance autour du ligand pour repérer les résidus en contact (défaut 4.5 Å).">
                              <span className="inline-flex h-4 w-4 cursor-help items-center justify-center rounded-full bg-[var(--bg-hover)] text-[10px]">
                                ?
                              </span>
                            </InfoTooltip>
                          </label>
                          <input
                            type="number"
                            min={2.5}
                            max={8.0}
                            step={0.1}
                            value={pocketCutoff}
                            onChange={(e) =>
                              setPocketCutoff(
                                Math.max(2.5, Math.min(8.0, Number(e.target.value) || 4.5)),
                              )
                            }
                            className="font-mono-num h-9 w-full rounded-[9px] border border-[var(--border)] bg-[var(--bg-control)] px-3 text-[12.5px] text-[var(--text-primary)]"
                          />
                        </div>
                      </div>
                    )}

                    {/* Fluorophore Biosensor Section (Flat Hairline Separation) */}
                    <div className="space-y-3.5 border-t border-[var(--border)]/70 pt-4">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                            Fluorophore biosenseur
                          </div>
                          <p className="text-[11.5px] text-[var(--text-muted)]">
                            Place un ligand <code className="font-code">.sdf</code> ou motif{" "}
                            <code className="font-code">.pdb</code> près du site actif.
                          </p>
                        </div>
                        <Switch
                          checked={biosensorMode}
                          onCheckedChange={setBiosensorMode}
                          aria-label="Activer le fluorophore biosenseur"
                        />
                      </div>

                      {biosensorMode && (
                        <div className="space-y-3">
                          <div className="space-y-1.5">
                            <label className="block text-[12px] font-medium text-[var(--text-secondary)]">
                              Récents (.sdf ou motif .pdb)
                            </label>
                            <select
                              value={ligands.some((l) => l.path === ligandPath) ? ligandPath : ""}
                              onChange={(e) => {
                                if (e.target.value) setLigandPath(e.target.value);
                              }}
                              className="ui-select font-mono-num h-9 w-full truncate px-2.5 text-[12.5px]"
                            >
                              {!ligands.some((l) => l.path === ligandPath) && (
                                <option value="">
                                  {ligandPath.split(/[\\/]/).pop() || "— Choisir un fluorophore —"}
                                </option>
                              )}
                              {ligands.map((l) => {
                                const isMotifPdb = l.name.toLowerCase().endsWith(".pdb");
                                return (
                                  <option key={l.path} value={l.path}>
                                    {isMotifPdb ? `[Motif 3D] ${l.name}` : l.name} (
                                    {l.size_kb.toFixed(1)} Ko)
                                  </option>
                                );
                              })}
                            </select>
                            {ligandPath.toLowerCase().endsWith(".pdb") && (
                              <p className="text-[11.5px] leading-snug text-[var(--accent)]">
                                Motif 3D : place le fluorophore et ses résidus d&apos;ancrage en
                                bloc rigide à côté de la cible.
                              </p>
                            )}
                          </div>

                          <div className="space-y-1.5">
                            <label className="block text-[12px] font-medium text-[var(--text-secondary)]">
                              Télécharger depuis PubChem
                            </label>
                            <div className="flex gap-2">
                              <input
                                type="text"
                                value={pubchemQuery}
                                onChange={(e) => setPubchemQuery(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") handleFetchPubchem();
                                }}
                                placeholder="DFHO, DFHBI-1T, CID ou SMILES…"
                                className="h-9 min-w-0 flex-1 rounded-[9px] border border-[var(--border)] bg-[var(--bg-control)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                              />
                              <Button
                                variant="secondary"
                                size="sm"
                                className="h-9 shrink-0 px-3 text-[12px]"
                                onClick={handleFetchPubchem}
                                disabled={fetchingLig || mockMode}
                              >
                                {fetchingLig ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  "Récupérer"
                                )}
                              </Button>
                            </div>
                          </div>

                          <div className="space-y-1.5 pt-0.5">
                            <div className="flex items-center justify-between text-[12px]">
                              <span className="text-[var(--text-secondary)]">
                                Distance cible ↔ fluorophore
                              </span>
                              <div className="flex items-center gap-2">
                                <span className="font-mono-num font-semibold text-[var(--accent)]">
                                  {reporterDistance.toFixed(1)} Å
                                </span>
                                {Math.abs(reporterDistance - 6.8) > 0.05 && (
                                  <button
                                    type="button"
                                    onClick={() => setReporterDistance(6.8)}
                                    className="cursor-pointer rounded bg-[var(--bg-control)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:text-[var(--accent)]"
                                  >
                                    Défaut 6.8 Å
                                  </button>
                                )}
                              </div>
                            </div>
                            <Slider
                              value={[reporterDistance]}
                              min={4.0}
                              max={18.0}
                              step={0.1}
                              onValueChange={([v]) => setReporterDistance(v)}
                              aria-label="Distance allostérique"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </motion.div>
                )}

                {/* ==================== STEP 3 : CONSTRUCTION DU PDB ==================== */}
                {step === 3 && (
                  <motion.div
                    key="step-3"
                    initial={{ opacity: 0, x: -6 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 6 }}
                    transition={{ duration: 0.14 }}
                    className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5"
                  >
                    <div className="space-y-1.5">
                      <label className="block text-[12.5px] font-semibold text-[var(--text-primary)]">
                        Nom du fichier PDB à créer
                      </label>
                      <input
                        type="text"
                        value={outputName}
                        onChange={(e) => setOutputName(e.target.value)}
                        placeholder="Auto (ex. 1cll_metal_site.pdb)"
                        className="font-mono-num h-9 w-full rounded-[9px] border border-[var(--border)] bg-[var(--bg-control)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>

                    {/* Clean Hairline Summary (Zero Clutter, No Redundant Advanced Contigs) */}
                    <div className="divide-y divide-[var(--border)]/60 rounded-[10px] border border-[var(--border)]/80 bg-[var(--bg-track)]/45 text-[12.5px]">
                      <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                        <span className="text-[var(--text-muted)]">Source</span>
                        <span className="font-mono-num truncate font-medium text-[var(--text-primary)]">
                          {source.split(/[\\/]/).pop() || "—"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                        <span className="text-[var(--text-muted)]">Site verrouillé</span>
                        <span className="truncate font-medium text-[var(--text-primary)]">
                          {entities.find((e) => e.id === selectedEntity)?.label ??
                            MODE_CARDS.find((m) => m.id === mode)?.label}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                        <span className="text-[var(--text-muted)]">Fluorophore</span>
                        <span className="font-mono-num truncate font-medium text-[var(--text-primary)]">
                          {biosensorMode
                            ? `${ligandPath.split(/[\\/]/).pop() || "auto"} · ${reporterDistance.toFixed(1)} Å`
                            : "Aucun"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                        <span className="text-[var(--text-muted)]">Contigs &amp; taille</span>
                        <span className="font-mono-num text-[var(--accent)]">
                          Auto ({pipelineMinLen}–{pipelineMaxLen} AA)
                        </span>
                      </div>
                    </div>

                    <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
                      Les contigs s&apos;adaptent automatiquement à la longueur choisie dans{" "}
                      <strong className="text-[var(--text-secondary)]">Pipeline Studio</strong>.
                    </p>

                    <div className="space-y-2.5 pt-1">
                      <Button
                        variant="primary"
                        size="md"
                        className="h-10 w-full text-[13px] font-semibold"
                        onClick={handleBuild}
                        disabled={building || mockMode}
                      >
                        {building ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Hammer className="h-4 w-4" />
                        )}
                        <span>{building ? "Construction du PDB…" : "Construire mon PDB"}</span>
                      </Button>

                      {buildResult && (
                        <Button
                          variant="secondary"
                          size="md"
                          className="h-9 w-full text-[12.5px]"
                          onClick={handleApplyToPipeline}
                        >
                          <span>Envoyer vers Pipeline Studio</span>
                          <ArrowRight className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Stepper Footer Navigation */}
            <div className="flex shrink-0 items-center justify-between border-t border-[var(--border)] px-4 py-3">
              <Button
                variant="ghost"
                size="sm"
                disabled={step === 1}
                onClick={() => setStep((s) => Math.max(1, s - 1) as WizardStep)}
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Précédent</span>
              </Button>

              <span className="font-mono-num text-[11.5px] text-[var(--text-muted)]">
                Étape {step} / 3
              </span>

              {step < 3 ? (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => setStep((s) => Math.min(3, s + 1) as WizardStep)}
                >
                  <span>Suivant</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!source.trim()}
                  onClick={handleApplyToPipeline}
                >
                  <span>Ouvrir Pipeline</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          </section>
        )}

        {/* RIGHT COLUMN: Full-Bleed Immersive Cinema 3D Viewport (+44px) + Hairline Geometry Audit */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]">
          <section className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="relative min-h-[260px] flex-1 overflow-hidden">
              {viewerSlot ? (
                viewerSlot({
                  pdbText: previewText,
                  format: previewFormat,
                  filename: previewFilename,
                  highlightedResidue,
                  focusTarget,
                  topOverlay: (
                    <div className="flex min-w-0 items-center gap-1.5">
                      <div className="cinema-glass flex h-[30px] min-w-0 max-w-[240px] items-center gap-1.5 overflow-hidden rounded-[8px] px-2 text-[11px] whitespace-nowrap 2xl:max-w-[340px]">
                        <span
                          className="font-mono-num max-w-[90px] truncate font-semibold text-[var(--text-primary)] 2xl:max-w-[140px]"
                          title={previewFilename}
                        >
                          {previewFilename}
                        </span>
                        {geomReport.nResidues > 0 && (
                          <span className="font-mono-num hidden shrink-0 text-[var(--text-muted)] 2xl:inline">
                            · {geomReport.nResidues} AA
                          </span>
                        )}
                        {geomReport.metals.length > 0 && (
                          <span className="font-mono-num shrink-0 font-medium text-[var(--accent)]">
                            · {metalPretty} (CN {geomReport.metals[0].bonds.length})
                          </span>
                        )}
                        {geomReport.metalToLigandCenterA !== null && (
                          <span
                            className={cn(
                              "font-mono-num shrink-0 font-semibold",
                              geomReport.couplingStatus === "optimal"
                                ? "text-[var(--status-pass)]"
                                : geomReport.couplingStatus === "close"
                                  ? "text-[var(--status-fail)]"
                                  : "text-[var(--status-warn)]",
                            )}
                            title="Distance centre métal ↔ fluorophore (optimal : 5.0–10.5 Å)"
                          >
                            · {geomReport.metalToLigandCenterA.toFixed(1)} Å
                          </span>
                        )}
                      </div>
                      <div className="cinema-glass flex h-[30px] shrink-0 items-center gap-0.5 rounded-[8px] px-1">
                        <button
                          type="button"
                          disabled={!previewText}
                          onClick={handleDownloadPreview}
                          title="Télécharger ce PDB"
                          aria-label="Télécharger PDB"
                          className="inline-flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-[6px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-40"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setFocus3D((v) => !v)}
                          title={focus3D ? "Afficher l'assistant à gauche" : "Plein écran 3D"}
                          aria-label={focus3D ? "Afficher l'assistant" : "Plein écran 3D"}
                          className={cn(
                            "inline-flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-[6px] transition-colors",
                            focus3D
                              ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
                          )}
                        >
                          {focus3D ? (
                            <Minimize2 className="h-3.5 w-3.5" />
                          ) : (
                            <Maximize2 className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  ),
                })
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                  <Box className="h-8 w-8 text-[var(--text-muted)]" />
                  <div className="text-[13px] font-medium text-[var(--text-primary)]">
                    {previewText ? previewFilename : "Aperçu 3D Mol*"}
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Collapsible 3-Tab Geometry Audit Drawer (flush hairline top border) */}
          <section
            className={cn(
              "flex shrink-0 flex-col overflow-hidden border-t border-[var(--border)] bg-[var(--bg-surface)] transition-all",
              auditOpen ? "h-[212px]" : "h-auto",
            )}
          >
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2">
              <div className="seg-track">
                {(
                  [
                    {
                      id: "coordination",
                      label: `Coordination (${allCoordBonds.length})`,
                      icon: Atom,
                    },
                    {
                      id: "gaps",
                      label: geomReport.hasBreaks
                        ? `Pontages Cα (${gapRows.length})`
                        : "Continuité Cα ✓",
                      icon: Link2,
                    },
                    { id: "summary", label: "Résumé", icon: FileCode2 },
                  ] as const
                ).map((t) => {
                  const Icon = t.icon;
                  const active = geomTab === t.id && auditOpen;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      data-active={active}
                      onClick={() => {
                        setGeomTab(t.id);
                        setAuditOpen(true);
                      }}
                      className="seg-item h-7 px-2.5 text-[12px]"
                    >
                      <Icon className={cn("h-3.5 w-3.5", active && "text-[var(--accent)]")} />
                      <span>{t.label}</span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setAuditOpen((o) => !o)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-[7px] px-2 py-1 text-[11.5px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <span>{auditOpen ? "Réduire" : "Afficher"}</span>
                {auditOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronUp className="h-3.5 w-3.5" />
                )}
              </button>
            </div>

            {auditOpen && (
              <div className="min-h-0 flex-1 overflow-y-auto border-t border-[var(--border)] px-4 py-2.5 text-[12.5px]">
                {geomTab === "coordination" &&
                  (allCoordBonds.length === 0 ? (
                    <div className="flex h-full items-center justify-center text-[var(--text-muted)]">
                      Aucun ion métallique détecté dans la structure affichée.
                    </div>
                  ) : (
                    <table className="w-full border-collapse text-left">
                      <thead>
                        <tr className="border-b border-[var(--border)] text-[11.5px] font-medium text-[var(--text-muted)]">
                          <th className="py-1.5 pr-3">Résidu</th>
                          <th className="py-1.5 pr-3">Atome donneur</th>
                          <th className="py-1.5 pr-3 text-right">Distance</th>
                          <th className="py-1.5 text-right">3D</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)]/50">
                        {allCoordBonds.map((b, i) => (
                          <tr
                            key={`${b.chain}-${b.resseq}-${b.atomName}-${i}`}
                            onClick={() => setHighlightedResidue(b.resseq)}
                            className="cursor-pointer transition-colors hover:bg-[var(--bg-hover)]/55"
                          >
                            <td className="font-mono-num py-1.5 pr-3 font-medium text-[var(--text-primary)]">
                              {b.resname} {b.chain}:{b.resseq}
                            </td>
                            <td className="font-mono-num py-1.5 pr-3 text-[var(--text-secondary)]">
                              {b.atomName}
                            </td>
                            <td className="font-mono-num py-1.5 pr-3 text-right">
                              <div className="ml-auto inline-flex items-center gap-2">
                                <span
                                  className="relative hidden h-[4px] w-14 overflow-hidden rounded-full bg-[var(--border-strong)]/50 sm:inline-block"
                                  title="Zone de coordination idéale : 2.0–2.6 Å"
                                >
                                  <span
                                    className="absolute inset-y-0 bg-[var(--status-pass)]/30"
                                    style={{ left: "16%", width: "50%" }}
                                  />
                                  <span
                                    className={cn(
                                      "absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full",
                                      b.status === "ideal"
                                        ? "bg-[var(--status-pass)]"
                                        : "bg-[var(--status-warn)]",
                                    )}
                                    style={{
                                      left: `${Math.max(4, Math.min(96, ((b.distanceA - 1.8) / 1.2) * 100))}%`,
                                    }}
                                  />
                                </span>
                                <span
                                  className={cn(
                                    "font-semibold",
                                    b.status === "ideal"
                                      ? "text-[var(--status-pass)]"
                                      : "text-[var(--status-warn)]",
                                  )}
                                >
                                  {b.distanceA.toFixed(2)} Å
                                </span>
                              </div>
                            </td>
                            <td className="py-1.5 text-right">
                              <Crosshair className="ml-auto h-3.5 w-3.5 text-[var(--accent)]" />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ))}

                {geomTab === "gaps" &&
                  (gapRows.length === 0 ? (
                    <div className="flex h-full items-center justify-center gap-2 text-[var(--status-pass)]">
                      <CheckCircle2 className="h-4 w-4" />
                      <span>Aucun pontage requis — squelette continu (~3.8 Å entre Cα).</span>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {geomReport.hasBreaks && (
                        <p className="text-[11.5px] text-[var(--text-muted)]">
                          Résidus disjoints (distance Cα &gt; 4.4 Å vs 3.8 Å normal) — reliés
                          automatiquement par BoltzGen.
                        </p>
                      )}
                      <table className="w-full border-collapse text-left">
                        <thead>
                          <tr className="border-b border-[var(--border)] text-[11.5px] font-medium text-[var(--text-muted)]">
                            <th className="py-1 pr-3">Segment</th>
                            <th className="py-1 pr-3 text-right">Distance Cα</th>
                            <th className="py-1">Pontage</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border)]/50">
                          {gapRows.map((g, i) => (
                            <tr
                              key={`${g.from}-${g.to}-${i}`}
                              onClick={() => g.fromResseq > 0 && setHighlightedResidue(g.fromResseq)}
                              className="cursor-pointer transition-colors hover:bg-[var(--bg-hover)]/55"
                            >
                              <td className="font-mono-num py-1.5 pr-3 font-medium text-[var(--text-primary)]">
                                {g.from} → {g.to}
                              </td>
                              <td
                                className={cn(
                                  "font-mono-num py-1.5 pr-3 text-right font-semibold",
                                  g.status === "ok"
                                    ? "text-[var(--status-pass)]"
                                    : "text-[var(--status-warn)]",
                                )}
                              >
                                {g.distanceA.toFixed(1)} Å
                              </td>
                              <td className="py-1.5 text-[var(--text-secondary)]">{g.note}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}

                {geomTab === "summary" && (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="py-1">
                      <div className="text-[11.5px] text-[var(--text-muted)]">Résidus</div>
                      <div className="font-display-num mt-0.5 text-[20px] font-bold text-[var(--text-primary)]">
                        {geomReport.nResidues} AA
                      </div>
                    </div>
                    <div className="py-1">
                      <div className="text-[11.5px] text-[var(--text-muted)]">Ions</div>
                      <div className="font-display-num mt-0.5 text-[20px] font-bold text-[var(--accent)]">
                        {geomReport.metals.length}
                      </div>
                    </div>
                    <div className="py-1">
                      <div className="text-[11.5px] text-[var(--text-muted)]">Ligands</div>
                      <div className="font-display-num mt-0.5 text-[20px] font-bold text-[var(--text-primary)]">
                        {geomReport.ligands.length}
                      </div>
                    </div>
                    <div className="py-1">
                      <div className="text-[11.5px] text-[var(--text-muted)]">Pontages Cα</div>
                      <div className="font-display-num mt-0.5 text-[20px] font-bold text-[var(--text-primary)]">
                        {geomReport.hasBreaks ? gapRows.length : 0}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
