import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import {
  AlertCircle,
  ArrowRight,
  Atom,
  Box,
  CheckCircle2,
  Crosshair,
  Download,
  FileCode2,
  FlaskConical,
  Hammer,
  Link2,
  Loader2,
  Maximize2,
  Minimize2,
  Search,
  Sparkles,
  Upload,
} from "lucide-react";
import {
  Panel,
  PanelGroup,
  PanelResizeHandle,
  type ImperativePanelGroupHandle,
} from "react-resizable-panels";
import { api } from "@/api/client";
import { ApiError, type PdbBuildResult, type PdbInspectResult } from "@/api/types";
import { parseContigs, validateContigsAgainstLength } from "@/schemas/pipelineConfig";
import { useStudioStore } from "@/store/useStudioStore";
import { Badge, Button, InfoTooltip, PanelHeader, Slider, Switch, cn } from "@/ui/design-system";
import { ContigEditor } from "./ContigEditor";
import {
  analyzePdbGeometry,
  BIOSENSOR_TEMPLATES,
  type BiosensorTemplate,
  type GapRow,
} from "./pdbGeometry";

export interface TargetViewerSlotProps {
  pdbText: string | null;
  format: "pdb" | "cif";
  filename: string;
  highlightedResidue: number | null;
}

export interface TargetBuilderViewProps {
  viewerSlot?: (props: TargetViewerSlotProps) => React.ReactNode;
}

type ExtractionMode = "metal_site" | "ligand_pocket" | "domain";
type GeometryTab = "coordination" | "gaps" | "summary";

const MODES: Array<{ id: ExtractionMode; label: string }> = [
  { id: "metal_site", label: "Site Métallique" },
  { id: "ligand_pocket", label: "Poche Ligand" },
  { id: "domain", label: "Domaine Cible" },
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
  const hGroupRef = useRef<ImperativePanelGroupHandle | null>(null);

  const [source, setSource] = useState(draftConfig.inputs.target || "1A1L");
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
  const [geomTab, setGeomTab] = useState<GeometryTab>("coordination");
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
        if (prev.embedded_contigs) setContigs(prev.embedded_contigs);
        else setContigs(tpl.contigsHint);
        setSuccessMsg(`Template « ${tpl.name} » chargé depuis ${matchingTarget.name}.`);
      } catch {
        setContigs(tpl.contigsHint);
        setSuccessMsg(`Template « ${tpl.name} » appliqué.`);
      }
    } else {
      setSource(tpl.sourceCode);
      setContigs(tpl.contigsHint);
      setSuccessMsg(
        `Template « ${tpl.name} » configuré (${tpl.sourceCode}). Cliquez sur « Inspecter » ou « Construire PDB ».`,
      );
    }
  };

  const handleInspect = async () => {
    clearFeedback();
    if (!source.trim()) {
      setErrorMsg("Saisissez un code PDB, un ID UniProt ou un chemin cible.");
      return;
    }
    setInspecting(true);
    try {
      const res = await api.inspectPdb(source.trim());
      setInspectResult(res);
      setPreviewText(res.pdb_text);
      setPreviewFormat("pdb");
      setPreviewFilename(res.resolved_pdb.split(/[\\/]/).pop() || `${source.trim()}.pdb`);
      setHighlightedResidue(null);
      if (mode === "metal_site" && res.metals?.length) {
        setSelectedEntity(res.metals[0].id);
      } else if (mode === "ligand_pocket" && res.ligands?.length) {
        setSelectedEntity(res.ligands[0].id);
      } else if (mode === "domain" && res.chains?.length) {
        setSelectedEntity(res.chains[0].id);
      } else {
        setSelectedEntity("");
      }
      setSuccessMsg(
        `Structure inspectée : ${res.chains?.length ?? 0} chaîne(s), ${res.metals?.length ?? 0} ion(s), ${res.ligands?.length ?? 0} ligand(s).`,
      );
    } catch (err) {
      setErr(err);
    } finally {
      setInspecting(false);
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
      const preview = await api.previewPdb(uploaded.path);
      setPreviewText(preview.pdb_text);
      setPreviewFormat(preview.format);
      setPreviewFilename(preview.filename);
      setHighlightedResidue(null);
      if (preview.embedded_contigs) setContigs(preview.embedded_contigs);
      setSuccessMsg(`Fichier importé : ${uploaded.name}`);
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
      setErrorMsg("Saisissez un nom chimique, un CID PubChem ou un SMILES.");
      return;
    }
    setFetchingLig(true);
    try {
      const res = await api.fetchPubchem(pubchemQuery.trim());
      setLigandPath(res.path);
      setPubchemQuery("");
      workspaceQuery.refetch();
      setSuccessMsg(`Ligand 3D récupéré : ${res.name} (${res.n_heavy_atoms} atomes lourds).`);
    } catch (err) {
      setErr(err);
    } finally {
      setFetchingLig(false);
    }
  };

  const handleBuild = async () => {
    clearFeedback();
    if (!source.trim()) {
      setErrorMsg("Source structurale requise.");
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
      setSuccessMsg(`PDB cible construit : ${res.output_pdb}`);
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

  const toggleFocus3D = () => {
    const next = !focus3D;
    setFocus3D(next);
    window.requestAnimationFrame(() => {
      try {
        hGroupRef.current?.setLayout(next ? [26, 74] : [38, 62]);
      } catch {
        /* ignore */
      }
    });
  };

  const contigValidation = useMemo(
    () => validateContigsAgainstLength(contigs, lengthRange[0], lengthRange[1]),
    [contigs, lengthRange],
  );

  const handleApplyToPipeline = () => {
    clearFeedback();
    if (!contigValidation.ok) {
      setErrorMsg(contigValidation.error || "Contigs invalides.");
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

  const entities = useMemo(() => {
    if (!inspectResult) return [];
    if (mode === "metal_site") {
      return (inspectResult.metals ?? []).map((m) => ({
        id: m.id,
        label: `${m.element} · ${m.chain}:${m.resseq}`,
        meta: m.count ? `${m.count} coord.` : "ion",
      }));
    }
    if (mode === "ligand_pocket") {
      return (inspectResult.ligands ?? []).map((l) => ({
        id: l.id,
        label: `${l.resname} · ${l.chain}:${l.resseq}`,
        meta: l.n_atoms ? `${l.n_atoms} atomes` : "ligand",
      }));
    }
    return (inspectResult.chains ?? []).map((c) => ({
      id: c.id,
      label: `Chaîne ${c.id}`,
      meta: c.range ? `${c.range} (${c.n_residues} AA)` : `${c.n_residues} AA`,
    }));
  }, [inspectResult, mode]);

  const geomReport = useMemo(() => analyzePdbGeometry(previewText), [previewText]);

  const gapRows = useMemo(() => {
    const server = normalizeServerGaps(buildResult?.gaps);
    if (server.length > 0) return server;
    return geomReport.gaps;
  }, [buildResult, geomReport.gaps]);

  const allCoordBonds = useMemo(
    () => geomReport.metals.flatMap((m) => m.bonds),
    [geomReport.metals],
  );

  const defaultChain = useMemo(() => {
    if (mode === "domain" && selectedEntity && /^[A-Za-z]$/.test(selectedEntity)) {
      return selectedEntity.toUpperCase();
    }
    return inspectResult?.chains?.[0]?.id?.toUpperCase().slice(0, 1) || "A";
  }, [mode, selectedEntity, inspectResult]);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <PanelHeader
        title="Cible & Contigs"
        subtitle="Templates biosenseurs 1-clic, architecture N→C proportionnelle & audit 3D coordination/gaps"
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={handleBuild}
              disabled={building || mockMode}
              title={mockMode ? "Construction PDB disponible hors mode Démo" : undefined}
            >
              {building ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Hammer className="h-3.5 w-3.5" />
              )}
              Construire PDB
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleApplyToPipeline}
              disabled={!contigValidation.ok}
            >
              Appliquer au Pipeline Studio
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </>
        }
      />

      {/* Quick 1-Click Biosensor Templates Ribbon */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-rail)] px-4 py-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-medium text-[var(--text-muted)]">Templates rapides</span>
          {BIOSENSOR_TEMPLATES.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              onClick={() => applyTemplate(tpl)}
              title={tpl.subtitle}
              className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)]/50 hover:text-[var(--text-primary)]"
            >
              <Sparkles className="h-3 w-3 text-[var(--accent)]" />
              <span>{tpl.name}</span>
            </button>
          ))}
        </div>

        <span className="font-mono-num hidden text-[11px] text-[var(--text-muted)] xl:inline">
          {targets.length} cibles · {ligands.length} ligands
        </span>
      </div>

      {/* Main Resizable Split Workspace */}
      <div className="min-h-0 flex-1 overflow-hidden">
        <PanelGroup ref={hGroupRef} direction="horizontal" autoSaveId="optobind-builder-h-v2">
          {/* Left Form Pane */}
          <Panel defaultSize={38} minSize={24}>
            <aside className="flex h-full min-h-0 flex-col overflow-y-auto border-r border-[var(--border)] bg-[var(--bg-surface)]">
              <div className="divide-y divide-[var(--border)]">
                {/* Feedback banner */}
                {(errorMsg || successMsg) && (
                  <div className="px-[var(--panel-pad)] py-2.5">
                    {errorMsg && (
                      <div className="rounded-[var(--radius-sm)] border border-[var(--status-fail)]/30 bg-[var(--status-fail-soft)] px-3 py-2 text-[12px] text-[var(--status-fail)]">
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
                                {showErrorDetail
                                  ? "Masquer les détails techniques"
                                  : "Voir les détails techniques"}
                              </button>
                            )}
                            {showErrorDetail && errorDetail && (
                              <pre className="font-mono-num mt-1.5 max-h-28 overflow-auto rounded bg-[var(--bg-surface)] p-2 text-[10.5px] text-[var(--text-secondary)]">
                                {errorDetail}
                              </pre>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                    {successMsg && !errorMsg && (
                      <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--status-pass)]/30 bg-[var(--status-pass-soft)] px-3 py-2 text-[12px] text-[var(--status-pass)]">
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>{successMsg}</span>
                      </div>
                    )}
                  </div>
                )}

                {/* Source section */}
                <section className="space-y-2.5 p-[var(--panel-pad)]">
                  <div className="flex items-center justify-between">
                    <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
                      Source structurale
                    </h2>
                    <div className="flex items-center gap-1.5">
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".pdb,.cif,.mmcif"
                        onChange={handleUploadPdb}
                        className="hidden"
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={uploading || mockMode}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        {uploading ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Upload className="h-3.5 w-3.5" />
                        )}
                        Importer
                      </Button>
                    </div>
                  </div>

                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={source}
                      onChange={(e) => setSource(e.target.value)}
                      placeholder="RCSB (ex. 1CLL), UniProt (AFDB) ou chemin"
                      className="font-mono-num h-[var(--control-height)] flex-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={handleInspect}
                      disabled={inspecting || mockMode}
                      className="h-[var(--control-height)]"
                    >
                      {inspecting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Search className="h-3.5 w-3.5" />
                      )}
                      Inspecter
                    </Button>
                  </div>

                  {targets.length > 0 && (
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                        Ou sélectionner une cible existante
                      </label>
                      <select
                        value={targets.some((t) => t.path === source) ? source : ""}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (!val) return;
                          setSource(val);
                          setHighlightedResidue(null);
                          api
                            .previewPdb(val)
                            .then((p) => {
                              setPreviewText(p.pdb_text);
                              setPreviewFormat(p.format);
                              setPreviewFilename(p.filename);
                              if (p.embedded_contigs) setContigs(p.embedded_contigs);
                            })
                            .catch(() => {});
                        }}
                        className="h-[var(--control-height)] w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      >
                        <option value="">— Choisir dans inputs/targets/ —</option>
                        {targets.map((t) => (
                          <option key={t.path} value={t.path}>
                            {t.name} ({t.n_residues} AA)
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </section>

                {/* Extraction mode & entities */}
                <section className="space-y-3 p-[var(--panel-pad)]">
                  <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
                    Mode d&apos;extraction
                  </h2>

                  <div className="grid grid-cols-3 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5">
                    {MODES.map((m) => {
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
                            "relative cursor-pointer rounded-[5px] px-2 py-1.5 text-[11.5px] font-medium transition-colors",
                            active
                              ? "text-[var(--text-primary)]"
                              : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]",
                          )}
                        >
                          {active && (
                            <motion.span
                              layoutId="builder-mode-pill"
                              transition={SPRING}
                              className="absolute inset-0 rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-surface)]"
                            />
                          )}
                          <span className="relative z-10">{m.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {entities.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-medium text-[var(--text-muted)]">
                        {mode === "metal_site"
                          ? "Ions métalliques détectés"
                          : mode === "ligand_pocket"
                            ? "Ligands détectés"
                            : "Chaînes détectées"}
                      </div>
                      <div className="max-h-36 divide-y divide-[var(--border)] overflow-y-auto rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)]">
                        {entities.map((ent) => {
                          const active = selectedEntity === ent.id;
                          return (
                            <button
                              key={ent.id}
                              type="button"
                              onClick={() => setSelectedEntity(ent.id)}
                              className={cn(
                                "flex w-full cursor-pointer items-center justify-between px-2.5 py-1.5 text-left text-[12px] transition-colors",
                                active
                                  ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]",
                              )}
                            >
                              <span className="font-mono-num font-medium">{ent.label}</span>
                              <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                                {ent.meta}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1 flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                        <span>Résidus d&apos;ancrage</span>
                        <InfoTooltip content="Nombre maximal de résidus coordinateurs verrouillés autour du site (0–12).">
                          <span className="cursor-help underline decoration-dotted">?</span>
                        </InfoTooltip>
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={12}
                        value={maxAnchorResidues}
                        onChange={(e) =>
                          setMaxAnchorResidues(Math.max(0, Math.min(12, Number(e.target.value) || 0)))
                        }
                        className="font-mono-num h-[var(--control-height)] w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                        <span>Cutoff poche (Å)</span>
                        <InfoTooltip content="Rayon d'extraction des résidus autour du site actif ou ligand (2.5–8.0 Å).">
                          <span className="cursor-help underline decoration-dotted">?</span>
                        </InfoTooltip>
                      </label>
                      <input
                        type="number"
                        min={2.5}
                        max={8.0}
                        step={0.1}
                        value={pocketCutoff}
                        onChange={(e) =>
                          setPocketCutoff(Math.max(2.5, Math.min(8.0, Number(e.target.value) || 4.5)))
                        }
                        className="font-mono-num h-[var(--control-height)] w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)]"
                      />
                    </div>
                  </div>

                  {mode === "domain" && (
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                        Plage de résidus optionnelle (ex. 15-110)
                      </label>
                      <input
                        type="text"
                        value={residueRange}
                        onChange={(e) => setResidueRange(e.target.value)}
                        placeholder="Laisser vide pour la chaîne entière"
                        className="font-mono-num h-[var(--control-height)] w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)]"
                      />
                    </div>
                  )}
                </section>

                {/* Biosensor & Ligand */}
                <section className="space-y-3 p-[var(--panel-pad)]">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <FlaskConical className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                      <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
                        Mode Biosenseur
                      </h2>
                    </div>
                    <Switch
                      checked={biosensorMode}
                      onCheckedChange={setBiosensorMode}
                      aria-label="Activer le mode biosenseur"
                    />
                  </div>

                  {biosensorMode && (
                    <div className="space-y-2.5">
                      <div>
                        <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                          Ligand / fluorophore rapporteur
                        </label>
                        <select
                          value={ligands.some((l) => l.path === ligandPath) ? ligandPath : ""}
                          onChange={(e) => {
                            if (e.target.value) setLigandPath(e.target.value);
                          }}
                          className="h-[var(--control-height)] w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)]"
                        >
                          {!ligands.some((l) => l.path === ligandPath) && (
                            <option value="">{ligandPath || "— Choisir un ligand —"}</option>
                          )}
                          {ligands.map((l) => (
                            <option key={l.path} value={l.path}>
                              {l.name} ({l.size_kb.toFixed(1)} Ko)
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                          Importer depuis PubChem (nom, CID ou SMILES)
                        </label>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={pubchemQuery}
                            onChange={(e) => setPubchemQuery(e.target.value)}
                            placeholder="ex. DFHBI-1T, DFHO ou CID"
                            className="h-[var(--control-height)] flex-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                          />
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={handleFetchPubchem}
                            disabled={fetchingLig || mockMode}
                            className="h-[var(--control-height)]"
                          >
                            {fetchingLig ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              "Récupérer"
                            )}
                          </Button>
                        </div>
                      </div>

                      <div>
                        <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                          <span>Distance allostérique cible↔rapporteur</span>
                          <span className="font-mono-num text-[var(--text-primary)]">
                            {reporterDistance.toFixed(1)} Å
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Slider
                            value={[reporterDistance]}
                            min={4.0}
                            max={18.0}
                            step={0.1}
                            onValueChange={([v]) => setReporterDistance(v)}
                            aria-label="Distance allostérique"
                            className="flex-1"
                          />
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setReporterDistance(6.8)}
                            title="Réinitialiser à 6.8 Å"
                          >
                            <Sparkles className="h-3 w-3" />
                            Auto
                          </Button>
                        </div>
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                      Nom du fichier PDB généré (optionnel)
                    </label>
                    <input
                      type="text"
                      value={outputName}
                      onChange={(e) => setOutputName(e.target.value)}
                      placeholder="ex. 1cll_ca_dfho_biosensor.pdb"
                      className="font-mono-num h-[var(--control-height)] w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)]"
                    />
                  </div>
                </section>

                {/* Dual-thumb AA Length slider & Proportional Contig Editor */}
                <section className="space-y-4 p-[var(--panel-pad)]">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                        Longueur cible du squelette
                      </span>
                      <Badge mono tone="accent">
                        {lengthRange[0]}–{lengthRange[1]} AA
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

                  <ContigEditor
                    value={contigs}
                    onChange={setContigs}
                    minLength={lengthRange[0]}
                    maxLength={lengthRange[1]}
                    onSyncLengthRange={setLengthRange}
                    onFocusResidue={(res) => setHighlightedResidue(res)}
                    defaultChain={defaultChain}
                  />
                </section>
              </div>
            </aside>
          </Panel>

          <PanelResizeHandle />

          {/* Right Pane: Vertical Resizable 3D Viewport + 3-Tab Geometry Inspector */}
          <Panel defaultSize={62} minSize={35}>
            <PanelGroup direction="vertical" autoSaveId="optobind-builder-v-v2">
              <Panel defaultSize={64} minSize={30}>
                <div className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]">
                  {/* Live Target Structural Telemetry Bar */}
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px]">
                    <div className="font-mono-num flex flex-wrap items-center gap-2">
                      <span className="max-w-[200px] truncate font-semibold text-[var(--text-primary)]" title={previewFilename}>
                        {previewFilename}
                      </span>
                      {geomReport.nResidues > 0 && (
                        <Badge mono>{geomReport.nResidues} AA</Badge>
                      )}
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
                          title="Distance centre métal ↔ centre fluorophore (optimal : 5.0–10.5 Å)"
                        >
                          d(M↔L) {geomReport.metalToLigandCenterA.toFixed(1)} Å
                        </Badge>
                      )}
                    </div>

                    <div className="flex items-center gap-1">
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-6 w-6"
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
                        className="h-6 w-6"
                        onClick={toggleFocus3D}
                        title={focus3D ? "Rétablir le panneau formulaire" : "Agrandir la vue 3D"}
                        aria-label={focus3D ? "Réduire 3D" : "Agrandir 3D"}
                      >
                        {focus3D ? (
                          <Minimize2 className="h-3.5 w-3.5" />
                        ) : (
                          <Maximize2 className="h-3.5 w-3.5" />
                        )}
                      </Button>
                    </div>
                  </div>

                  {/* Mol* 3D Viewport */}
                  <div className="relative min-h-[220px] flex-1 overflow-hidden p-2">
                    {viewerSlot ? (
                      viewerSlot({
                        pdbText: previewText,
                        format: previewFormat,
                        filename: previewFilename,
                        highlightedResidue,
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
                </div>
              </Panel>

              <PanelResizeHandle />

              {/* 3-Tab Geometry & Coordination Inspector */}
              <Panel defaultSize={36} minSize={20}>
                <div className="flex h-full min-h-0 flex-col border-t border-[var(--border)] bg-[var(--bg-surface)]">
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-1.5">
                    <div className="flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5">
                      {(
                        [
                          {
                            id: "coordination",
                            label: `Coordination (${allCoordBonds.length})`,
                            icon: Atom,
                          },
                          {
                            id: "gaps",
                            label: `Continuité Cα (${gapRows.length})`,
                            icon: Link2,
                          },
                          {
                            id: "summary",
                            label: "Résumé PDB",
                            icon: FileCode2,
                          },
                        ] as const
                      ).map((t) => {
                        const Icon = t.icon;
                        const active = geomTab === t.id;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => setGeomTab(t.id)}
                            className={cn(
                              "relative inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-[4px] px-2.5 text-[11px] font-medium transition-colors",
                              active
                                ? "text-[var(--text-primary)]"
                                : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]",
                            )}
                          >
                            {active && (
                              <motion.span
                                layoutId="builder-geom-tab"
                                transition={SPRING}
                                className="absolute inset-0 rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg-surface)]"
                              />
                            )}
                            <Icon
                              className={cn(
                                "relative z-10 h-3 w-3",
                                active && "text-[var(--accent)]",
                              )}
                            />
                            <span className="relative z-10">{t.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    <span className="hidden text-[10.5px] text-[var(--text-muted)] sm:inline">
                      Cliquez sur une ligne pour zoomer en 3D
                    </span>
                  </div>

                  <div className="min-h-0 flex-1 overflow-y-auto">
                    {geomTab === "coordination" && (
                      allCoordBonds.length === 0 ? (
                        <div className="flex h-full flex-col items-center justify-center gap-1 p-4 text-center text-[12px] text-[var(--text-muted)]">
                          <span>
                            {geomReport.metals.length === 0
                              ? "Aucun ion métallique (Ca²⁺, Zn²⁺, Mg²⁺, Fe…) détecté dans ce PDB."
                              : "Aucun atome donneur O/N/S détecté à ≤ 3.1 Å du métal."}
                          </span>
                        </div>
                      ) : (
                        <table className="w-full border-collapse text-left text-[12px]">
                          <thead className="sticky top-0 bg-[var(--bg-subtle)] text-[11px] font-medium text-[var(--text-muted)]">
                            <tr className="border-b border-[var(--border)]">
                              <th className="px-4 py-1.5">Ion</th>
                              <th className="px-3 py-1.5">Résidu donneur</th>
                              <th className="px-3 py-1.5">Atome</th>
                              <th className="px-3 py-1.5 text-right">Distance</th>
                              <th className="px-4 py-1.5">Géométrie</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border)]">
                            {allCoordBonds.map((b, idx) => (
                              <tr
                                key={`${b.metalLabel}-${b.resseq}-${b.atomName}-${idx}`}
                                onClick={() => setHighlightedResidue(b.resseq)}
                                className={cn(
                                  "h-[var(--row-height)] cursor-pointer transition-colors hover:bg-[var(--bg-hover)]",
                                  highlightedResidue === b.resseq && "bg-[var(--accent-soft)]",
                                )}
                              >
                                <td className="font-mono-num px-4 text-[var(--accent)] font-medium">
                                  {b.metalLabel}
                                </td>
                                <td className="font-mono-num px-3 text-[var(--text-primary)]">
                                  <span className="inline-flex items-center gap-1.5">
                                    <Crosshair className="h-3 w-3 text-[var(--text-muted)]" />
                                    {b.chain}:{b.resname}
                                    {b.resseq}
                                  </span>
                                </td>
                                <td className="font-mono-num px-3 text-[var(--text-secondary)]">
                                  {b.atomName}
                                </td>
                                <td className="font-mono-num px-3 text-right font-medium text-[var(--text-primary)]">
                                  {b.distanceA.toFixed(2)} Å
                                </td>
                                <td className="px-4">
                                  <Badge tone={b.status === "ideal" ? "pass" : "warn"}>
                                    {b.status === "ideal" ? "Idéal" : "Long"}
                                  </Badge>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )
                    )}

                    {geomTab === "gaps" && (
                      gapRows.length === 0 ? (
                        <div className="flex h-full items-center justify-center text-[12px] text-[var(--text-muted)]">
                          Aucune coordonnée Cα disponible pour l&apos;analyse de continuité.
                        </div>
                      ) : (
                        <table className="w-full border-collapse text-left text-[12px]">
                          <thead className="sticky top-0 bg-[var(--bg-subtle)] text-[11px] font-medium text-[var(--text-muted)]">
                            <tr className="border-b border-[var(--border)]">
                              <th className="px-4 py-1.5">Résidu A</th>
                              <th className="px-3 py-1.5">Résidu B</th>
                              <th className="px-3 py-1.5 text-right">Distance Cα–Cα</th>
                              <th className="px-3 py-1.5">Statut</th>
                              <th className="px-4 py-1.5">Recommandation</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border)]">
                            {gapRows.map((row, idx) => (
                              <tr
                                key={`${row.from}-${row.to}-${idx}`}
                                onClick={() =>
                                  row.fromResseq > 0 && setHighlightedResidue(row.fromResseq)
                                }
                                className={cn(
                                  "h-[var(--row-height)] cursor-pointer transition-colors hover:bg-[var(--bg-hover)]",
                                  highlightedResidue === row.fromResseq && "bg-[var(--accent-soft)]",
                                )}
                              >
                                <td className="font-mono-num px-4 text-[var(--text-primary)]">
                                  {row.from}
                                </td>
                                <td className="font-mono-num px-3 text-[var(--text-primary)]">
                                  {row.to}
                                </td>
                                <td className="font-mono-num px-3 text-right text-[var(--text-secondary)]">
                                  {row.distanceA.toFixed(2)} Å
                                </td>
                                <td className="px-3">
                                  <Badge
                                    tone={
                                      row.status === "gap"
                                        ? "fail"
                                        : row.status === "warn"
                                          ? "warn"
                                          : "pass"
                                    }
                                  >
                                    {row.status === "gap"
                                      ? "GAP"
                                      : row.status === "warn"
                                        ? "WARN"
                                        : "OK"}
                                  </Badge>
                                </td>
                                <td className="px-4 text-[var(--text-muted)]">{row.note}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )
                    )}

                    {geomTab === "summary" && (
                      <div className="grid grid-cols-1 gap-2.5 p-3 sm:grid-cols-2 lg:grid-cols-3">
                        <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)]/55 p-2.5">
                          <div className="text-[10.5px] text-[var(--text-muted)]">Chaînes polymères</div>
                          <div className="font-mono-num mt-1 space-y-0.5 text-[11.5px] text-[var(--text-primary)]">
                            {geomReport.chains.length === 0
                              ? "—"
                              : geomReport.chains.map((c) => (
                                  <div key={c.id}>
                                    Chaîne {c.id} : {c.minRes}–{c.maxRes} ({c.nResidues} AA)
                                  </div>
                                ))}
                          </div>
                        </div>

                        <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)]/55 p-2.5">
                          <div className="text-[10.5px] text-[var(--text-muted)]">Sites métalliques</div>
                          <div className="font-mono-num mt-1 space-y-0.5 text-[11.5px] text-[var(--text-primary)]">
                            {geomReport.metals.length === 0
                              ? "Aucun"
                              : geomReport.metals.map((m) => (
                                  <div key={m.id}>
                                    {m.element} ({m.chain}:{m.resseq}) — CN={m.bonds.length} (idéal{" "}
                                    {m.idealCn})
                                  </div>
                                ))}
                          </div>
                        </div>

                        <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)]/55 p-2.5">
                          <div className="text-[10.5px] text-[var(--text-muted)]">
                            Couplage Cible ↔ Fluorophore
                          </div>
                          <div className="font-mono-num mt-1 space-y-0.5 text-[11.5px] text-[var(--text-primary)]">
                            {geomReport.metalToLigandCenterA !== null ? (
                              <>
                                <div>Centre–Centre : {geomReport.metalToLigandCenterA.toFixed(2)} Å</div>
                                {geomReport.metalToLigandMinA !== null && (
                                  <div className="text-[var(--text-secondary)]">
                                    Min atome–métal : {geomReport.metalToLigandMinA.toFixed(2)} Å
                                  </div>
                                )}
                              </>
                            ) : (
                              <div className="text-[var(--text-muted)]">
                                {geomReport.ligands.length > 0
                                  ? `${geomReport.ligands.map((l) => `${l.resname} (${l.nAtoms} at.)`).join(", ")}`
                                  : "Aucun ligand organique détecté"}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </Panel>
            </PanelGroup>
          </Panel>
        </PanelGroup>
      </div>
    </div>
  );
}
