import { useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { useQuery } from "@tanstack/react-query";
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
  Crosshair,
  Download,
  FileCode2,
  FlaskConical,
  FolderOpen,
  Hammer,
  Info,
  Layers,
  Link2,
  Loader2,
  Maximize2,
  Minimize2,
  Search,
  Sparkles,
  Upload,
} from "lucide-react";
import { api } from "@/api/client";
import { ApiError, type PdbBuildResult, type PdbInspectResult } from "@/api/types";
import { parseContigs, validateContigsAgainstLength } from "@/schemas/pipelineConfig";
import { useStudioStore } from "@/store/useStudioStore";
import { Badge, Button, InfoTooltip, PanelHeader, Slider, Switch, cn } from "@/ui/design-system";
import type { MolstarFocusTarget } from "@/features/viewer-3d/MolstarViewport";
import { ContigEditor } from "./ContigEditor";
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
  desc: string;
  icon: typeof Atom;
}> = [
  {
    id: "metal_site",
    label: "Site métallique",
    desc: "Extrait un ion (Ca²⁺, Zn²⁺…) + ses résidus coordinateurs",
    icon: Atom,
  },
  {
    id: "ligand_pocket",
    label: "Poche ligand",
    desc: "Extrait une petite molécule présente dans le PDB + sa poche",
    icon: FlaskConical,
  },
  {
    id: "domain",
    label: "Domaine protéique",
    desc: "Garde une chaîne ou plage de résidus (mode binder)",
    icon: Layers,
  },
];

const WIZARD_STEPS: Array<{ id: WizardStep; title: string; short: string }> = [
  { id: 1, title: "1. PDB source", short: "Entrée" },
  { id: 2, title: "2. Site & Fluo", short: "Extraction" },
  { id: 3, title: "3. Contigs & PDB", short: "Générer" },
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
    const minLinker = dist > 4.4 ? Math.max(1, Math.ceil(dist / 3.4)) : null;
    const note = String(
      g.note ??
        g.recommended ??
        (g.min_aa
          ? `Linker ≈ ${g.min_aa}–${g.max_aa ?? g.min_aa} AA`
          : minLinker !== null
            ? `Linker ≥ ${minLinker}–${minLinker + 3} AA`
            : "Gap détecté"),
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
  const mockMode = useStudioStore((s) => s.mockMode);
  const draftConfig = useStudioStore((s) => s.draftConfig);
  const setActiveView = useStudioStore((s) => s.setActiveView);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [step, setStep] = useState<WizardStep>(1);
  const [source, setSource] = useState(draftConfig.inputs.target || "1CLL");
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

  const [lengthRange, setLengthRange] = useState<[number, number]>([
    draftConfig.design.min_length || 120,
    draftConfig.design.max_length || 150,
  ]);
  const [contigs, setContigs] = useState(draftConfig.rfdiffusion.contigs || "auto");

  const [inspectResult, setInspectResult] = useState<PdbInspectResult | null>(null);
  const [buildResult, setBuildResult] = useState<PdbBuildResult | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewFormat, setPreviewFormat] = useState<"pdb" | "cif">("pdb");
  const [previewFilename, setPreviewFilename] = useState("target.pdb");
  const [highlightedResidue, setHighlightedResidue] = useState<number | null>(null);
  const [focusTarget, setFocusTarget] = useState<MolstarFocusTarget | null>(null);
  const [showAdvancedContigs, setShowAdvancedContigs] = useState(false);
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

  const targets = workspaceQuery.data?.targets ?? [];
  const ligands = workspaceQuery.data?.ligands ?? [];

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
        if (res.embedded_contigs && contigs === "auto") {
          setContigs(res.embedded_contigs);
          const parsed = parseContigs(res.embedded_contigs);
          if (
            parsed.ok &&
            !parsed.isAuto &&
            (parsed.totalMax < lengthRange[0] || parsed.totalMin > lengthRange[1])
          ) {
            setLengthRange([
              Math.max(30, parsed.totalMin),
              Math.min(500, Math.max(parsed.totalMin + 1, parsed.totalMax)),
            ]);
          }
        }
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
    setLengthRange(tpl.lengthRange);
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
        setContigs(prev.embedded_contigs || tpl.contigsHint);
        setStep(3);
        setSuccessMsg(`Template « ${tpl.name} » prêt depuis ${matchingTarget.name}.`);
      } catch {
        setContigs(tpl.contigsHint);
        setStep(3);
        setSuccessMsg(`Template « ${tpl.name} » appliqué.`);
      }
    } else {
      setSource(tpl.sourceCode);
      setContigs(tpl.contigsHint);
      setStep(1);
      setSuccessMsg(`Template « ${tpl.name} » pré-rempli (${tpl.sourceCode}). Cliquez sur Inspecter.`);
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
      setContigs("auto");
      setLengthRange([120, 150]);
      setShowAdvancedContigs(false);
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
        `Structure inspectée : ${res.chains?.length ?? 0} chaîne(s), ${res.metals?.length ?? 0} ion(s), ${res.ligands?.length ?? 0} ligand(s).`,
      );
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
      if (prev.embedded_contigs) {
        setContigs(prev.embedded_contigs);
        const parsed = parseContigs(prev.embedded_contigs);
        if (parsed.ok && !parsed.isAuto) {
          setLengthRange([
            Math.max(30, parsed.totalMin),
            Math.min(500, Math.max(parsed.totalMin + 1, parsed.totalMax)),
          ]);
        }
      }
      setSuccessMsg(`PDB existant chargé (${prev.filename}) — prêt pour le pipeline ou modifiable.`);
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
      workspaceQuery.refetch();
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
      workspaceQuery.refetch();
      setSuccessMsg(`Fluorophore .sdf téléchargé : ${res.name} (${res.n_heavy_atoms} atomes).`);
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
        min_length: lengthRange[0],
        max_length: lengthRange[1],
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
      if (res.contigs) setContigs(res.contigs);
      workspaceQuery.refetch();
      setSuccessMsg(`PDB créé : ${res.output_pdb} — vérifiez en 3D puis envoyez au Pipeline Studio.`);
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

  const contigValidation = useMemo(
    () => validateContigsAgainstLength(contigs, lengthRange[0], lengthRange[1]),
    [contigs, lengthRange],
  );

  const handleApplyToPipeline = () => {
    clearFeedback();
    if (!contigValidation.ok) {
      setErrorMsg(contigValidation.error || "Contigs invalides.");
      setStep(3);
      return;
    }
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
      design: {
        ...cur.design,
        min_length: lengthRange[0],
        max_length: lengthRange[1],
      },
      rfdiffusion: {
        ...cur.rfdiffusion,
        contigs: contigs.trim() || "auto",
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
          meta: [
            nAtoms ? `${nAtoms} at.` : null,
            nPocket ? `${nPocket} rés. poche` : null,
          ]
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

  // If a specific metal ion is selected (e.g. CA:A:151 on 1CLL), show its coordination sphere first!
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

  const defaultChain = useMemo(() => {
    if (mode === "domain" && selectedEntity && /^[A-Za-z]$/.test(selectedEntity)) {
      return selectedEntity.toUpperCase();
    }
    const c0 = inspectResult?.chains?.[0];
    return (c0?.chain ?? c0?.id ?? "A").toUpperCase().slice(0, 1);
  }, [mode, selectedEntity, inspectResult]);

  const hasLoadedTarget = Boolean(previewText);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdb,.cif,.mmcif"
        onChange={handleUploadPdb}
        className="hidden"
      />

      {/* Airy Header matching Vue d'ensemble & Pipeline Studio */}
      <PanelHeader
        title="Cible & Contigs"
        subtitle="1 seul PDB source (+ 1 fluorophore .sdf en mode biosenseur) → génère le PDB prêt pour un run"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {/* Clean Templates dropdown (replaces cluttered ribbon bar) */}
            <Popover.Root>
              <Popover.Trigger asChild>
                <Button variant="secondary" size="sm">
                  <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>Templates</span>
                  <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                </Button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  align="end"
                  sideOffset={6}
                  className="z-50 w-[300px] space-y-1 rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-2 text-[12px]"
                  style={{ boxShadow: "var(--shadow-popover)" }}
                >
                  <div className="px-2 py-1 text-[11px] font-medium text-[var(--text-muted)]">
                    Exemples prêts à l&apos;emploi
                  </div>
                  {BIOSENSOR_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => applyTemplate(tpl)}
                      className="flex w-full cursor-pointer flex-col gap-0.5 rounded-[8px] px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <span className="font-semibold text-[var(--text-primary)]">{tpl.name}</span>
                      <span className="text-[11px] text-[var(--text-muted)]">{tpl.subtitle}</span>
                    </button>
                  ))}
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>

            <Button
              variant="primary"
              size="sm"
              onClick={handleApplyToPipeline}
              disabled={!contigValidation.ok || !source.trim()}
            >
              <span>Envoyer au Pipeline</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        }
      />

      {/* Main 2-Column Bento Workspace */}
      <div className="flex min-h-0 flex-1 gap-4 overflow-hidden px-6 pb-5">
        {/* LEFT COLUMN: Clean 3-Step Guided PDB Builder Card */}
        {!focus3D && (
          <section className="bento-card flex h-full min-h-0 w-[470px] shrink-0 flex-col overflow-hidden">
            {/* 3-Step Segmented Stepper Header */}
            <div className="shrink-0 border-b border-[var(--border)] px-4 py-3">
              <div className="grid grid-cols-3 gap-1 rounded-[10px] bg-[var(--bg-subtle)] p-1">
                {WIZARD_STEPS.map((s) => {
                  const active = step === s.id;
                  const done =
                    (s.id === 1 && hasLoadedTarget) ||
                    (s.id === 2 && Boolean(selectedEntity || (biosensorMode && ligandPath))) ||
                    (s.id === 3 && Boolean(buildResult));
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setStep(s.id)}
                      className={cn(
                        "relative flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-[7px] px-2 text-[12px] font-medium transition-colors",
                        active
                          ? "text-[var(--accent)]"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                      )}
                    >
                      {active && (
                        <motion.span
                          layoutId="target-wizard-step"
                          transition={SPRING}
                          className="absolute inset-0 rounded-[7px] bg-[var(--bg-surface)] shadow-[0_1px_2px_rgba(15,23,42,0.12)]"
                        />
                      )}
                      {done && !active && (
                        <Check className="relative z-10 h-3 w-3 text-[var(--status-pass)]" />
                      )}
                      <span className="relative z-10 truncate">{s.title}</span>
                    </button>
                  );
                })}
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

            {/* Step Body (scrollable, spacious, focused) */}
            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              <AnimatePresence mode="wait" initial={false}>
                {/* ==================== STEP 1 : 1 SEUL PDB SOURCE ==================== */}
                {step === 1 && (
                  <motion.div
                    key="step-1"
                    initial={{ opacity: 0, x: -6 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 6 }}
                    transition={{ duration: 0.14 }}
                    className="space-y-5"
                  >
                    {/* Ultra-clear 1-PDB explanation */}
                    <div className="flex items-start gap-2.5 rounded-[10px] bg-[var(--accent-soft)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                      <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
                      <div>
                        <strong className="text-[var(--text-primary)]">1 seul PDB en entrée.</strong>{" "}
                        Choisissez la protéine d&apos;origine (code RCSB, UniProt ou fichier local).
                        Le fluorophore (<code className="font-code">.sdf</code>) s&apos;ajoute à l&apos;étape 2.
                      </div>
                    </div>

                    {/* Option A: Fetch / Inspect / Upload a new source PDB */}
                    <div className="space-y-2.5">
                      <label className="block text-[13px] font-semibold text-[var(--text-primary)]">
                        Créer depuis un code RCSB / UniProt ou un fichier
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
                          className="h-9 flex-1 rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:bg-[var(--bg-surface)] focus:outline-none"
                        />
                        <Button
                          variant="primary"
                          size="md"
                          onClick={() => handleInspect()}
                          disabled={inspecting || mockMode}
                        >
                          {inspecting ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Search className="h-4 w-4" />
                          )}
                          <span>Inspecter</span>
                        </Button>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                          <span>Exemples :</span>
                          {["1CLL", "2CBA", "1A1L", "1STP"].map((code) => (
                            <button
                              key={code}
                              type="button"
                              onClick={() => {
                                setSource(code);
                                if (!mockMode) handleInspect(code);
                              }}
                              className="cursor-pointer rounded-[6px] bg-[var(--bg-subtle)] px-2 py-0.5 font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                            >
                              {code}
                            </button>
                          ))}
                        </div>

                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={uploading || mockMode}
                          onClick={() => fileInputRef.current?.click()}
                        >
                          {uploading ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Upload className="h-3.5 w-3.5" />
                          )}
                          <span>Importer .pdb</span>
                        </Button>
                      </div>
                    </div>

                    {/* Inspected Summary Pill if just inspected */}
                    {inspectResult && (
                      <div className="rounded-[10px] border border-[var(--status-pass)]/30 bg-[var(--status-pass-soft)]/50 p-3.5 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                            Structure analysée
                          </span>
                          <Badge tone="pass">Prête</Badge>
                        </div>
                        <div className="grid grid-cols-3 gap-2 text-center">
                          <div className="rounded-[8px] bg-[var(--bg-surface)] py-1.5">
                            <div className="font-display-num text-[16px] font-bold text-[var(--text-primary)]">
                              {inspectResult.chains?.length ?? 0}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)]">Chaîne(s)</div>
                          </div>
                          <div className="rounded-[8px] bg-[var(--bg-surface)] py-1.5">
                            <div className="font-display-num text-[16px] font-bold text-[var(--accent)]">
                              {inspectResult.metals?.length ?? 0}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)]">Ion(s)</div>
                          </div>
                          <div className="rounded-[8px] bg-[var(--bg-surface)] py-1.5">
                            <div className="font-display-num text-[16px] font-bold text-[var(--status-pass)]">
                              {inspectResult.ligands?.length ?? 0}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)]">Ligand(s)</div>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Divider */}
                    <div className="flex items-center gap-3 text-[11.5px] text-[var(--text-muted)]">
                      <div className="h-px flex-1 bg-[var(--border)]" />
                      <span>ou ouvrir un PDB déjà construit</span>
                      <div className="h-px flex-1 bg-[var(--border)]" />
                    </div>

                    {/* Option B: Pick an existing PDB from inputs/targets/ */}
                    <div className="space-y-2">
                      <label className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-secondary)]">
                        <FolderOpen className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                        <span>Vos fichiers dans inputs/targets/ ({targets.length})</span>
                      </label>
                      <select
                        value={targets.some((t) => t.path === source) ? source : ""}
                        onChange={(e) => handleSelectExistingTarget(e.target.value)}
                        className="h-9 w-full rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      >
                        <option value="">— Sélectionner un PDB existant —</option>
                        {targets.map((t) => (
                          <option key={t.path} value={t.path}>
                            {t.name} ({t.n_residues} AA)
                          </option>
                        ))}
                      </select>
                      <p className="text-[11.5px] text-[var(--text-muted)]">
                        Si le PDB est déjà prêt (avec contigs intégrés), cliquez directement sur{" "}
                        <strong className="text-[var(--text-secondary)]">Envoyer au Pipeline</strong> en haut à droite.
                      </p>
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
                    className="space-y-5"
                  >
                    {/* Extraction mode cards */}
                    <div className="space-y-2">
                      <label className="block text-[13px] font-semibold text-[var(--text-primary)]">
                        Que voulez-vous extraire de ce PDB ?
                      </label>
                      <div className="space-y-2">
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
                                "flex w-full cursor-pointer items-center gap-3 rounded-[10px] border px-3.5 py-2.5 text-left transition-all",
                                active
                                  ? "border-[var(--accent)]/50 bg-[var(--accent-soft)]"
                                  : "border-transparent bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)]",
                              )}
                            >
                              <div
                                className={cn(
                                  "flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px]",
                                  active
                                    ? "bg-[var(--accent-solid)] text-white"
                                    : "bg-[var(--bg-surface)] text-[var(--text-muted)]",
                                )}
                              >
                                <Icon className="h-4 w-4" />
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                                  {m.label}
                                </div>
                                <div className="text-[11.5px] text-[var(--text-muted)]">{m.desc}</div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Entity Picker (ions / ligands / chains from Inspect) with instant 3D camera zoom */}
                    {entities.length > 0 ? (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <label className="block text-[12.5px] font-semibold text-[var(--text-primary)]">
                            {mode === "metal_site"
                              ? "Quel ion métallique garder ?"
                              : mode === "ligand_pocket"
                                ? "Quel ligand garder ?"
                                : "Quelle chaîne garder ?"}
                          </label>
                          <span className="text-[11px] text-[var(--text-muted)]">
                            Clic = zoomer en 3D
                          </span>
                        </div>
                        <div className="max-h-56 space-y-1.5 overflow-y-auto rounded-[10px] bg-[var(--bg-subtle)] p-1.5">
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
                                  "flex w-full cursor-pointer flex-col gap-1 rounded-[8px] border px-3 py-2 text-left transition-all",
                                  active
                                    ? "border-[var(--accent)]/45 bg-[var(--accent-soft)]"
                                    : "border-transparent hover:bg-[var(--bg-hover)]",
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
                      <div className="flex items-center justify-between gap-2 rounded-[9px] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-[12px] text-[var(--text-muted)]">
                        <span>Inspectez le PDB pour choisir un ion/ligand précis (sinon auto).</span>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={inspecting || mockMode}
                          onClick={() => handleInspect()}
                        >
                          Inspecter
                        </Button>
                      </div>
                    )}

                    {/* Mode-specific extraction options (only show what's actually used!) */}
                    {mode === "metal_site" && selectedEntity && (
                      <div className="flex items-start gap-2 rounded-[9px] bg-[var(--status-pass-soft)]/55 px-3.5 py-2.5 text-[12px] text-[var(--text-secondary)]">
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-pass)]" />
                        <span>
                          Les résidus coordinateurs de{" "}
                          <strong className="text-[var(--text-primary)]">
                            {entities.find((e) => e.id === selectedEntity)?.label ?? selectedEntity}
                          </strong>{" "}
                          seront extraits et verrouillés automatiquement.
                        </span>
                      </div>
                    )}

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
                          className="font-mono-num h-9 w-full rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3 text-[12.5px] text-[var(--text-primary)]"
                        />
                      </div>
                    )}

                    {mode === "ligand_pocket" && (
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <label className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)]">
                            <span>Résidus d&apos;ancrage</span>
                            <InfoTooltip content="Nombre de résidus clés verrouillés autour du ligand (0 = poche 100 % de novo, 4 = recommandé).">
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
                            className="font-mono-num h-9 w-full rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3 text-[12.5px] text-[var(--text-primary)]"
                          />
                          <div className="text-[11px] text-[var(--text-muted)]">
                            0 = 100 % de novo · 4 conseillé
                          </div>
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
                            className="font-mono-num h-9 w-full rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3 text-[12.5px] text-[var(--text-primary)]"
                          />
                          <div className="text-[11px] text-[var(--text-muted)]">
                            Défaut 4.5 Å (contacts directs)
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Biosensor Fluorophore (.sdf) Block — crystal clear it's a .sdf, NOT a 2nd PDB! */}
                    <div className="space-y-3 rounded-[12px] border border-[var(--border)] bg-[var(--bg-subtle)]/55 p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                            Ajouter un fluorophore (.sdf)
                          </div>
                          <p className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                            Mode biosenseur : place une molécule <code className="font-code">.sdf</code> à côté du site (pas besoin d&apos;un 2e PDB).
                          </p>
                        </div>
                        <Switch
                          checked={biosensorMode}
                          onCheckedChange={setBiosensorMode}
                          aria-label="Activer le mode biosenseur"
                        />
                      </div>

                      {biosensorMode && (
                        <div className="space-y-3 border-t border-[var(--border)] pt-3">
                          <div className="space-y-1.5">
                            <label className="block text-[12px] font-medium text-[var(--text-secondary)]">
                              Fluorophore local
                            </label>
                            <select
                              value={ligands.some((l) => l.path === ligandPath) ? ligandPath : ""}
                              onChange={(e) => {
                                if (e.target.value) setLigandPath(e.target.value);
                              }}
                              className="h-9 w-full rounded-[9px] border border-[var(--border)] bg-[var(--bg-surface)] px-3 text-[12.5px] text-[var(--text-primary)]"
                            >
                              {!ligands.some((l) => l.path === ligandPath) && (
                                <option value="">{ligandPath || "— Choisir un .sdf —"}</option>
                              )}
                              {ligands.map((l) => (
                                <option key={l.path} value={l.path}>
                                  {l.name} ({l.size_kb.toFixed(1)} Ko)
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="space-y-1.5">
                            <label className="block text-[12px] font-medium text-[var(--text-secondary)]">
                              Ou télécharger depuis PubChem (nom, CID ou SMILES)
                            </label>
                            <div className="flex gap-2">
                              <input
                                type="text"
                                value={pubchemQuery}
                                onChange={(e) => setPubchemQuery(e.target.value)}
                                placeholder="ex. DFHO, DFHBI-1T, 101889712"
                                className="h-9 flex-1 rounded-[9px] border border-[var(--border)] bg-[var(--bg-surface)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                              />
                              <Button
                                variant="secondary"
                                size="md"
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

                          <div className="space-y-1">
                            <div className="flex items-center justify-between text-[12px]">
                              <span className="text-[var(--text-secondary)]">
                                Distance cible ↔ fluorophore
                              </span>
                              <div className="flex items-center gap-2">
                                <span className="font-mono-num font-semibold text-[var(--accent)]">
                                  {reporterDistance.toFixed(1)} Å
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setReporterDistance(6.8)}
                                  className="cursor-pointer rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)] hover:text-[var(--accent)]"
                                >
                                  6.8 Å
                                </button>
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

                {/* ==================== STEP 3 : TAILLE & CONSTRUCTION DU PDB ==================== */}
                {step === 3 && (
                  <motion.div
                    key="step-3"
                    initial={{ opacity: 0, x: -6 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 6 }}
                    transition={{ duration: 0.14 }}
                    className="space-y-5"
                  >
                    {/* Output filename */}
                    <div className="space-y-1.5">
                      <label className="block text-[12.5px] font-semibold text-[var(--text-primary)]">
                        Nom du fichier PDB à créer
                      </label>
                      <input
                        type="text"
                        value={outputName}
                        onChange={(e) => setOutputName(e.target.value)}
                        placeholder="Laisser vide = nom automatique (ex. 1cll_metal_site.pdb)"
                        className="h-9 w-full rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>

                    {/* Dual-thumb AA Length slider */}
                    <div className="space-y-2 rounded-[10px] bg-[var(--bg-subtle)]/70 px-4 py-3">
                      <div className="flex items-center justify-between">
                        <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                          Taille de la protéine de novo
                        </span>
                        <Badge mono tone="accent">
                          {lengthRange[0]} – {lengthRange[1]} AA
                        </Badge>
                      </div>
                      <Slider
                        value={lengthRange}
                        min={30}
                        max={500}
                        step={1}
                        minStepsBetweenThumbs={1}
                        onValueChange={(vals) => {
                          if (vals.length === 2) setLengthRange([vals[0], vals[1]]);
                        }}
                        aria-label="Plage de longueur en acides aminés"
                      />
                      <div className="font-mono-num flex justify-between text-[11px] text-[var(--text-muted)]">
                        <span>30 AA</span>
                        <span>265 AA</span>
                        <span>500 AA</span>
                      </div>
                    </div>

                    {/* Primary Build Action Card with 1-glance summary */}
                    <div className="rounded-[12px] border border-[var(--accent)]/30 bg-[var(--accent-soft)]/50 p-4 space-y-3">
                      <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11.5px]">
                        <div className="truncate text-[var(--text-muted)]">
                          Source :{" "}
                          <strong className="text-[var(--text-primary)]">
                            {source.split(/[\\/]/).pop() || "—"}
                          </strong>
                        </div>
                        <div className="truncate text-[var(--text-muted)]">
                          Site :{" "}
                          <strong className="text-[var(--text-primary)]">
                            {entities.find((e) => e.id === selectedEntity)?.label ??
                              MODE_CARDS.find((m) => m.id === mode)?.label}
                          </strong>
                        </div>
                        <div className="truncate text-[var(--text-muted)]">
                          Fluo :{" "}
                          <strong className="text-[var(--text-primary)]">
                            {biosensorMode
                              ? `${ligandPath.split(/[\\/]/).pop() || "auto"} (${reporterDistance.toFixed(1)} Å)`
                              : "Aucun"}
                          </strong>
                        </div>
                        <div className="truncate text-[var(--text-muted)]">
                          Taille :{" "}
                          <strong className="text-[var(--text-primary)]">
                            {lengthRange[0]}–{lengthRange[1]} AA
                          </strong>
                        </div>
                      </div>

                      <Button
                        variant="primary"
                        size="md"
                        className="w-full"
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
                          className="w-full"
                          disabled={!contigValidation.ok}
                          onClick={handleApplyToPipeline}
                        >
                          <span>Envoyer ce PDB vers Pipeline Studio</span>
                          <ArrowRight className="h-4 w-4" />
                        </Button>
                      )}
                    </div>

                    {/* Clean collapsible Advanced Contigs disclosure (Auto by default!) */}
                    <div className="rounded-[10px] border border-[var(--border)] bg-[var(--bg-subtle)]/40">
                      <button
                        type="button"
                        onClick={() => setShowAdvancedContigs((v) => !v)}
                        className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 text-left"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                            Contigs (plan d&apos;assemblage)
                          </span>
                          <Badge
                            tone={!contigValidation.ok ? "fail" : contigs === "auto" ? "accent" : "pass"}
                            mono
                          >
                            {contigs === "auto" ? "Auto" : contigs.length > 22 ? `${contigs.slice(0, 22)}…` : contigs}
                          </Badge>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-[var(--text-muted)]">
                          <span>{showAdvancedContigs ? "Masquer" : "Modifier"}</span>
                          {showAdvancedContigs ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                          )}
                        </span>
                      </button>

                      {(showAdvancedContigs || !contigValidation.ok) && (
                        <div className="border-t border-[var(--border)] p-3.5">
                          <ContigEditor
                            value={contigs}
                            onChange={setContigs}
                            minLength={lengthRange[0]}
                            maxLength={lengthRange[1]}
                            onSyncLengthRange={setLengthRange}
                            onFocusResidue={(res) => setHighlightedResidue(res)}
                            defaultChain={defaultChain}
                          />
                        </div>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Clean Stepper Footer Navigation */}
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
                  disabled={!contigValidation.ok || !source.trim()}
                  onClick={handleApplyToPipeline}
                >
                  <span>Ouvrir Pipeline</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          </section>
        )}

        {/* RIGHT COLUMN: Live 3D Viewport + Collapsible Geometry Audit */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden">
          {/* Live 3D Preview Card */}
          <section className="bento-card flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span
                  className="max-w-[190px] truncate text-[13px] font-semibold text-[var(--text-primary)]"
                  title={previewFilename}
                >
                  {previewFilename}
                </span>
                {geomReport.nResidues > 0 && <Badge mono>{geomReport.nResidues} AA</Badge>}
                {geomReport.metals.length > 0 && (
                  <Badge tone="accent" mono>
                    {geomReport.metals[0].element} · CN={geomReport.metals[0].bonds.length}
                  </Badge>
                )}
                {geomReport.ligands.length > 0 && (
                  <Badge mono>
                    {geomReport.ligands[0].resname} ({geomReport.ligands[0].nAtoms} at.)
                  </Badge>
                )}
                {geomReport.metalToLigandCenterA !== null && (
                  <Badge
                    tone={
                      geomReport.couplingStatus === "optimal"
                        ? "pass"
                        : geomReport.couplingStatus === "close"
                          ? "fail"
                          : "warn"
                    }
                    mono
                    title="Distance métal ↔ fluorophore (optimal : 5.0–10.5 Å)"
                  >
                    d(M↔L) {geomReport.metalToLigandCenterA.toFixed(1)} Å
                  </Badge>
                )}
              </div>

              <div className="flex items-center gap-1">
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7"
                  disabled={!previewText}
                  onClick={handleDownloadPreview}
                  title="Télécharger ce PDB"
                  aria-label="Télécharger PDB"
                >
                  <Download className="h-3.5 w-3.5" />
                </Button>
                <Button
                  size="icon"
                  variant={focus3D ? "primary" : "ghost"}
                  className="h-7 w-7"
                  onClick={() => setFocus3D((v) => !v)}
                  title={focus3D ? "Afficher l'assistant à gauche" : "Plein écran 3D"}
                  aria-label={focus3D ? "Afficher l'assistant" : "Plein écran 3D"}
                >
                  {focus3D ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                </Button>
              </div>
            </div>

            <div className="relative min-h-[240px] flex-1 overflow-hidden p-2.5">
              {viewerSlot ? (
                viewerSlot({
                  pdbText: previewText,
                  format: previewFormat,
                  filename: previewFilename,
                  highlightedResidue,
                  focusTarget,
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

          {/* Compact Collapsible 3-Tab Geometry Audit Card */}
          <section
            className={cn(
              "bento-card flex shrink-0 flex-col overflow-hidden transition-all",
              auditOpen ? "h-[205px]" : "h-auto",
            )}
          >
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2">
              <div className="flex items-center gap-1 rounded-[9px] bg-[var(--bg-subtle)] p-0.5">
                {(
                  [
                    { id: "coordination", label: `Coordination (${allCoordBonds.length})`, icon: Atom },
                    { id: "gaps", label: `Continuité Cα (${gapRows.length})`, icon: Link2 },
                    { id: "summary", label: "Résumé", icon: FileCode2 },
                  ] as const
                ).map((t) => {
                  const Icon = t.icon;
                  const active = geomTab === t.id && auditOpen;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setGeomTab(t.id);
                        setAuditOpen(true);
                      }}
                      className={cn(
                        "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 text-[11.5px] font-medium transition-colors",
                        active
                          ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" />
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
                {auditOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
              </button>
            </div>

            {auditOpen && (
              <div className="min-h-0 flex-1 overflow-y-auto border-t border-[var(--border)] px-4 py-2.5 text-[12px]">
                {geomTab === "coordination" &&
                  (allCoordBonds.length === 0 ? (
                    <div className="flex h-full items-center justify-center text-[var(--text-muted)]">
                      Aucun ion métallique détecté dans la structure affichée.
                    </div>
                  ) : (
                    <table className="w-full border-collapse text-left">
                      <thead>
                        <tr className="border-b border-[var(--border)] text-[11px] font-medium text-[var(--text-muted)]">
                          <th className="py-1.5 pr-3">Résidu</th>
                          <th className="py-1.5 pr-3">Atome</th>
                          <th className="py-1.5 pr-3 text-right">Distance</th>
                          <th className="py-1.5 text-right">3D</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)]/60">
                        {allCoordBonds.map((b, i) => (
                          <tr
                            key={`${b.chain}-${b.resseq}-${b.atomName}-${i}`}
                            onClick={() => setHighlightedResidue(b.resseq)}
                            className="cursor-pointer transition-colors hover:bg-[var(--bg-hover)]/60"
                          >
                            <td className="font-mono-num py-1.5 pr-3 font-medium text-[var(--text-primary)]">
                              {b.resname} {b.chain}:{b.resseq}
                            </td>
                            <td className="font-mono-num py-1.5 pr-3 text-[var(--text-secondary)]">
                              {b.atomName}
                            </td>
                            <td className="font-mono-num py-1.5 pr-3 text-right">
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
                      <span>Aucun gap Cα (&gt; 4.4 Å) — squelette continu.</span>
                    </div>
                  ) : (
                    <table className="w-full border-collapse text-left">
                      <thead>
                        <tr className="border-b border-[var(--border)] text-[11px] font-medium text-[var(--text-muted)]">
                          <th className="py-1.5 pr-3">Segment</th>
                          <th className="py-1.5 pr-3 text-right">Distance Cα</th>
                          <th className="py-1.5">Recommandation</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)]/60">
                        {gapRows.map((g, i) => (
                          <tr
                            key={`${g.from}-${g.to}-${i}`}
                            onClick={() => g.fromResseq > 0 && setHighlightedResidue(g.fromResseq)}
                            className="cursor-pointer hover:bg-[var(--bg-hover)]/60"
                          >
                            <td className="font-mono-num py-1.5 pr-3 font-medium text-[var(--text-primary)]">
                              {g.from} → {g.to}
                            </td>
                            <td className="font-mono-num py-1.5 pr-3 text-right font-semibold text-[var(--status-warn)]">
                              {g.distanceA.toFixed(1)} Å
                            </td>
                            <td className="py-1.5 text-[var(--text-secondary)]">{g.note}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ))}

                {geomTab === "summary" && (
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    <div className="rounded-[9px] bg-[var(--bg-subtle)] px-3 py-2">
                      <div className="text-[11px] text-[var(--text-muted)]">Résidus</div>
                      <div className="font-display-num text-[16px] font-bold text-[var(--text-primary)]">
                        {geomReport.nResidues} AA
                      </div>
                    </div>
                    <div className="rounded-[9px] bg-[var(--bg-subtle)] px-3 py-2">
                      <div className="text-[11px] text-[var(--text-muted)]">Ions</div>
                      <div className="font-display-num text-[16px] font-bold text-[var(--accent)]">
                        {geomReport.metals.length}
                      </div>
                    </div>
                    <div className="rounded-[9px] bg-[var(--bg-subtle)] px-3 py-2">
                      <div className="text-[11px] text-[var(--text-muted)]">Ligands</div>
                      <div className="font-display-num text-[16px] font-bold text-[var(--text-primary)]">
                        {geomReport.ligands.length}
                      </div>
                    </div>
                    <div className="rounded-[9px] bg-[var(--bg-subtle)] px-3 py-2">
                      <div className="text-[11px] text-[var(--text-muted)]">Gaps Cα</div>
                      <div className="font-display-num text-[16px] font-bold text-[var(--text-primary)]">
                        {gapRows.length}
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
