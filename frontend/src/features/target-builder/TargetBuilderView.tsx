import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import {
  AlertCircle,
  ArrowRight,
  Box,
  CheckCircle2,
  FlaskConical,
  Hammer,
  Loader2,
  Search,
  Sparkles,
  Upload,
} from "lucide-react";
import { api } from "@/api/client";
import { ApiError, type PdbBuildResult, type PdbInspectResult } from "@/api/types";
import { parseContigs, validateContigsAgainstLength } from "@/schemas/pipelineConfig";
import { useStudioStore } from "@/store/useStudioStore";
import { Badge, Button, InfoTooltip, PanelHeader, Slider, Switch, cn } from "@/ui/design-system";
import { ContigEditor } from "./ContigEditor";

export interface TargetViewerSlotProps {
  pdbText: string | null;
  format: "pdb" | "cif";
  filename: string;
}

export interface TargetBuilderViewProps {
  viewerSlot?: (props: TargetViewerSlotProps) => React.ReactNode;
}

type ExtractionMode = "metal_site" | "ligand_pocket" | "domain";

interface GapRow {
  from: string;
  to: string;
  distanceA: number;
  status: "ok" | "warn" | "gap";
  note: string;
}

const MODES: Array<{ id: ExtractionMode; label: string }> = [
  { id: "metal_site", label: "Site Métallique" },
  { id: "ligand_pocket", label: "Poche Ligand" },
  { id: "domain", label: "Domaine Cible" },
];

const SPRING = { type: "spring" as const, stiffness: 420, damping: 34, mass: 0.9 };

function computeCaDistances(pdbText: string | null): GapRow[] {
  if (!pdbText) return [];
  interface CaAtom {
    chain: string;
    resname: string;
    resseq: number;
    x: number;
    y: number;
    z: number;
  }
  const atoms: CaAtom[] = [];
  for (const line of pdbText.split(/\r?\n/)) {
    if (!line.startsWith("ATOM  ")) continue;
    const atomName = line.slice(12, 16).trim();
    if (atomName !== "CA") continue;
    const resname = line.slice(17, 20).trim();
    const chain = line.slice(21, 22).trim() || "A";
    const resseq = parseInt(line.slice(22, 26).trim(), 10);
    const x = parseFloat(line.slice(30, 38));
    const y = parseFloat(line.slice(38, 46));
    const z = parseFloat(line.slice(46, 54));
    if (Number.isFinite(resseq) && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      atoms.push({ chain, resname, resseq, x, y, z });
    }
  }
  const rows: GapRow[] = [];
  for (let i = 1; i < atoms.length; i++) {
    const a = atoms[i - 1];
    const b = atoms[i];
    if (a.chain !== b.chain) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const seqDelta = b.resseq - a.resseq;
    if (seqDelta > 1 || dist > 4.5) {
      rows.push({
        from: `${a.chain}:${a.resname}${a.resseq}`,
        to: `${b.chain}:${b.resname}${b.resseq}`,
        distanceA: dist,
        status: dist > 12 ? "gap" : dist > 4.5 ? "warn" : "ok",
        note: seqDelta > 1 ? `Saut de ${seqDelta - 1} rés.` : "Liaison étirée",
      });
    }
  }
  if (rows.length === 0 && atoms.length > 1) {
    // Show first few consecutive Cα bonds so scientists can verify backbone geometry
    for (let i = 1; i < Math.min(atoms.length, 7); i++) {
      const a = atoms[i - 1];
      const b = atoms[i];
      if (a.chain !== b.chain) continue;
      const dist = Math.sqrt((b.x - a.x) ** 2 + (b.y - a.y) ** 2 + (b.z - a.z) ** 2);
      rows.push({
        from: `${a.chain}:${a.resname}${a.resseq}`,
        to: `${b.chain}:${b.resname}${b.resseq}`,
        distanceA: dist,
        status: dist > 4.5 ? "warn" : "ok",
        note: "Squelette continu",
      });
    }
  }
  return rows;
}

function normalizeServerGaps(raw: Array<Record<string, unknown>> | undefined): GapRow[] {
  if (!raw || raw.length === 0) return [];
  return raw.map((g) => {
    const dist = Number(g.distance_a ?? g.ca_distance ?? g.distance ?? 0);
    const from = String(g.from ?? g.start ?? g.res_a ?? g.prev ?? "—");
    const to = String(g.to ?? g.end ?? g.res_b ?? g.next ?? "—");
    const note = String(g.note ?? g.recommended ?? (g.min_aa ? `Linker ≈ ${g.min_aa}–${g.max_aa ?? g.min_aa} AA` : "Gap détecté"));
    return {
      from,
      to,
      distanceA: Number.isFinite(dist) ? dist : 0,
      status: dist > 12 ? "gap" : dist > 4.5 ? "warn" : "ok",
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

  const [source, setSource] = useState(draftConfig.inputs.target || "1A1L");
  const [mode, setMode] = useState<ExtractionMode>("metal_site");
  const [selectedEntity, setSelectedEntity] = useState<string>("");
  const [residueRange, setResidueRange] = useState("");
  const [maxAnchorResidues, setMaxAnchorResidues] = useState(4);
  const [pocketCutoff, setPocketCutoff] = useState(4.5);

  const [biosensorMode, setBiosensorMode] = useState(true);
  const [ligandPath, setLigandPath] = useState(draftConfig.inputs.ligand || "inputs/ligands/DFHBI-1T.sdf");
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
          if (parsed.ok && !parsed.isAuto && (parsed.totalMax < lengthRange[0] || parsed.totalMin > lengthRange[1])) {
            setLengthRange([Math.max(30, parsed.totalMin), Math.min(500, Math.max(parsed.totalMin + 1, parsed.totalMax))]);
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
      // Pre-select first entity matching active mode
      if (mode === "metal_site" && res.metals?.length) {
        setSelectedEntity(res.metals[0].id);
      } else if (mode === "ligand_pocket" && res.ligands?.length) {
        setSelectedEntity(res.ligands[0].id);
      } else if (mode === "domain" && res.chains?.length) {
        setSelectedEntity(res.chains[0].id);
      } else {
        setSelectedEntity("");
      }
      setSuccessMsg(`Structure inspectée : ${res.chains?.length ?? 0} chaîne(s), ${res.metals?.length ?? 0} ion(s), ${res.ligands?.length ?? 0} ligand(s).`);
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
    const resolvedLigand = biosensorMode ? buildResult?.ligand_sdf || ligandPath.trim() : cur.inputs.ligand;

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

  const gapRows = useMemo(() => {
    const server = normalizeServerGaps(buildResult?.gaps);
    if (server.length > 0) return server;
    return computeCaDistances(previewText);
  }, [buildResult, previewText]);

  const defaultChain = useMemo(() => {
    if (mode === "domain" && selectedEntity && /^[A-Za-z]$/.test(selectedEntity)) {
      return selectedEntity.toUpperCase();
    }
    return inspectResult?.chains?.[0]?.id?.toUpperCase().slice(0, 1) || "A";
  }, [mode, selectedEntity, inspectResult]);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <PanelHeader
        title="Cible & Contigs"
        subtitle="Extraction PDB/AFDB/PubChem, éditeur bidirectionnel de contigs et géométrie Cα–Cα"
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={handleBuild}
              disabled={building || mockMode}
              title={mockMode ? "Construction PDB disponible hors mode Démo" : undefined}
            >
              {building ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Hammer className="h-3.5 w-3.5" />}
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

      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[440px_1fr]">
        {/* Left Form Pane */}
        <aside className="flex min-h-0 flex-col overflow-y-auto border-b border-[var(--border)] bg-[var(--bg-surface)] lg:border-b-0 lg:border-r">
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
                            {showErrorDetail ? "Masquer les détails techniques" : "Voir les détails techniques"}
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
                <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">Source structurale</h2>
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
                    {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                    Importer
                  </Button>
                </div>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                  placeholder="RCSB (ex. 1A1L), UniProt (AFDB) ou chemin"
                  className="font-mono-num h-[var(--control-height)] flex-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleInspect}
                  disabled={inspecting || mockMode}
                  className="h-[var(--control-height)]"
                >
                  {inspecting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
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
              <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">Mode d'extraction</h2>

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
                        active ? "text-[var(--text-primary)]" : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]",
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

              {/* Entity selector list */}
              {entities.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-[var(--text-muted)]">
                    {mode === "metal_site"
                      ? "Ions métalliques détectés"
                      : mode === "ligand_pocket"
                        ? "Ligands détectés"
                        : "Chaînes détectées"}
                  </div>
                  <div className="max-h-36 overflow-y-auto rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] divide-y divide-[var(--border)]">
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
                          <span className="font-mono-num text-[11px] text-[var(--text-muted)]">{ent.meta}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Pocket / Domain params */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                    <span>Résidus d'ancrage</span>
                    <InfoTooltip content="Nombre maximal de résidus coordinateurs verrouillés autour du site (0–12).">
                      <span className="cursor-help underline decoration-dotted">?</span>
                    </InfoTooltip>
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={12}
                    value={maxAnchorResidues}
                    onChange={(e) => setMaxAnchorResidues(Math.max(0, Math.min(12, Number(e.target.value) || 0)))}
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
                    onChange={(e) => setPocketCutoff(Math.max(2.5, Math.min(8.0, Number(e.target.value) || 4.5)))}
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
                  <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">Mode Biosenseur</h2>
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
                        {fetchingLig ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Récupérer"}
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
                  placeholder="ex. zn2_biosensor_v1.pdb"
                  className="font-mono-num h-[var(--control-height)] w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)]"
                />
              </div>
            </section>

            {/* Dual-thumb AA Length slider & Contigs */}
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
                defaultChain={defaultChain}
              />
            </section>
          </div>
        </aside>

        {/* Right Pane: 3D Viewer Slot + Cα–Cα distance/gap table */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
          <div className="relative min-h-[280px] flex-1 overflow-hidden border-b border-[var(--border)]">
            {viewerSlot ? (
              viewerSlot({
                pdbText: previewText,
                format: previewFormat,
                filename: previewFilename,
              })
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                <Box className="h-8 w-8 text-[var(--text-muted)]" />
                <div className="text-[13px] font-medium text-[var(--text-primary)]">
                  {previewText ? previewFilename : "Aperçu 3D Mol*"}
                </div>
                <p className="max-w-sm text-[12px] text-[var(--text-muted)]">
                  {previewText
                    ? `Structure chargée (${previewFormat.toUpperCase()}, ${(previewText.length / 1024).toFixed(1)} Ko). Connectez le slot Mol* pour l'inspection interactive.`
                    : "Inspectez une structure PDB/AFDB ou sélectionnez une cible existante pour prévisualiser sa géométrie."}
                </p>
              </div>
            )}
          </div>

          {/* Compact Cα–Cα distance/gap table */}
          <div className="flex h-[220px] shrink-0 flex-col bg-[var(--bg-surface)]">
            <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-2">
              <div className="flex items-center gap-2">
                <h3 className="text-[12px] font-semibold text-[var(--text-primary)]">
                  Distances Cα–Cα & Continuité de chaîne
                </h3>
                <Badge mono>{gapRows.length}</Badge>
              </div>
              <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                {previewFilename}
              </span>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto">
              {gapRows.length === 0 ? (
                <div className="flex h-full items-center justify-center text-[12px] text-[var(--text-muted)]">
                  Aucune coordonnée Cα disponible pour l'analyse de continuité.
                </div>
              ) : (
                <table className="w-full border-collapse text-left text-[12px]">
                  <thead className="sticky top-0 bg-[var(--bg-subtle)] text-[11px] font-medium text-[var(--text-muted)]">
                    <tr className="border-b border-[var(--border)]">
                      <th className="px-4 py-1.5">Résidu A</th>
                      <th className="px-3 py-1.5">Résidu B</th>
                      <th className="px-3 py-1.5 text-right">Distance Cα–Cα</th>
                      <th className="px-3 py-1.5">Statut</th>
                      <th className="px-4 py-1.5">Observation</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {gapRows.map((row, idx) => (
                      <tr key={`${row.from}-${row.to}-${idx}`} className="h-[var(--row-height)] hover:bg-[var(--bg-hover)]">
                        <td className="font-mono-num px-4 text-[var(--text-primary)]">{row.from}</td>
                        <td className="font-mono-num px-3 text-[var(--text-primary)]">{row.to}</td>
                        <td className="font-mono-num px-3 text-right text-[var(--text-secondary)]">
                          {row.distanceA.toFixed(2)} Å
                        </td>
                        <td className="px-3">
                          <Badge tone={row.status === "gap" ? "fail" : row.status === "warn" ? "warn" : "pass"}>
                            {row.status === "gap" ? "GAP" : row.status === "warn" ? "WARN" : "OK"}
                          </Badge>
                        </td>
                        <td className="px-4 text-[var(--text-muted)]">{row.note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
