/**
 * Decoupled realistic mock adapter enabling full UI, analytics, 3D Mol*,
 * PAE/pLDDT diagnostics, and 11-stage SSE job simulation without a GPU.
 */
import {
  DEFAULT_PIPELINE_CONFIG,
  PIPELINE_STAGES,
  type PipelineConfig,
} from "@/schemas/pipelineConfig";
import type {
  DnaOptimizeResult,
  JobStatus,
  PresetItem,
  RunDetail,
  RunSummary,
  StructureKind,
  StructurePayload,
  VariantDiagnostics,
  VariantRow,
  WorkspaceInfo,
} from "./types";

// Deterministic PRNG for stable mock campaigns
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const AA_POOL = "ADEFGHIKLMNPQRSTVWY";

function genHelixPdb(seed: number, length = 137): string {
  const rng = mulberry32(seed);
  const lines: string[] = ["HEADER    OPTOBIND STUDIO MOCK COMPLEX"];
  let serial = 1;
  const motifStart = 44;
  for (let i = 1; i <= length; i++) {
    const helix = Math.floor((i - 1) / 34);
    const local = (i - 1) % 34;
    const angle = local * 1.7453; // ~100 deg per residue
    const cx = helix % 2 === 0 ? 0 : 11.5;
    const cy = helix < 2 ? 0 : 11.5;
    const dir = helix % 2 === 0 ? 1 : -1;
    const zBase = helix % 2 === 0 ? 0 : 34 * 1.5;
    const x = cx + 2.3 * Math.cos(angle);
    const y = cy + 2.3 * Math.sin(angle);
    const z = zBase + dir * local * 1.5;
    const bfac = i >= motifStart && i < motifStart + 12 ? 93.5 + rng() * 4.5 : Math.max(52, Math.min(97, 86 + (rng() - 0.35) * 18));
    const res3 = ["ALA", "LEU", "GLU", "ASP", "VAL", "SER", "ARG", "TYR", "PHE", "GLY"][Math.floor(rng() * 10)];
    lines.push(
      `ATOM  ${String(serial++).padStart(5)}  CA  ${res3} A${String(i).padStart(4)}    ${x.toFixed(3).padStart(8)}${y.toFixed(3).padStart(8)}${z.toFixed(3).padStart(8)}  1.00${bfac.toFixed(2).padStart(6)}           C`,
    );
  }
  // Ca2+ ion near motif
  lines.push(`HETATM${String(serial++).padStart(5)} CA    CA M   1       5.500   4.200  16.500  1.00 96.00          CA`);
  // Fluorophore DFHO-like planar ring cluster
  const ligCoords: Array<[string, string, number, number, number]> = [
    ["C1", "C", 8.2, 6.1, 18.0], ["C2", "C", 9.6, 6.1, 18.1], ["C3", "C", 10.2, 7.3, 18.2],
    ["N1", "N", 9.1, 8.2, 18.1], ["C4", "C", 7.9, 7.4, 18.0], ["O1", "O", 11.4, 7.6, 18.3],
    ["C5", "C", 6.6, 7.8, 17.9], ["C6", "C", 5.5, 7.0, 17.8], ["C7", "C", 4.2, 7.5, 17.7],
    ["O2", "O", 3.1, 6.7, 17.6], ["F1", "F", 4.1, 8.9, 17.7],
  ];
  for (const [an, el, lx, ly, lz] of ligCoords) {
    lines.push(
      `HETATM${String(serial++).padStart(5)}  ${an.padEnd(3)} LIG L   1    ${lx.toFixed(3).padStart(8)}${ly.toFixed(3).padStart(8)}${lz.toFixed(3).padStart(8)}  1.00 91.50          ${el}`,
    );
  }
  lines.push("END");
  return lines.join("\n");
}

function buildMockVariants(runId: string, count = 520): VariantRow[] {
  const rng = mulberry32(202809);
  const rows: VariantRow[] = [];
  const baseSeq =
    "DALAAFGEAVVAVAEAALARGRTTVTRQELLDALRAAGATALLDKDGDGTITTKELADALLPAGLSPAQRARGTAVLTALVDMVDSNEEVDLIALLEAVIAALAVVADALPADAPAAQTARELRARLEALLAQLRAL";

  for (let i = 0; i < count; i++) {
    const scafIdx = i < 40 ? 301 + (i % 4) : 1 + Math.floor(i / 8);
    const seqIdx = (i % 24) + 1;
    const isValidated = i < 160;
    const quality = isValidated ? Math.pow(rng(), 0.55) : rng() * 0.45;
    const plddt = isValidated ? 62 + quality * 34.5 : 0;
    const pocketPlddt = isValidated ? Math.min(98, plddt + (rng() - 0.35) * 6) : 0;
    const rmsd = isValidated ? Math.max(0.28, (1 - quality) * 5.2 + rng() * 0.8) : 99;
    const mrmsd = isValidated ? Math.max(0.18, (1 - quality) * 2.2 + rng() * 0.35) : 99;
    const iptm = isValidated ? Math.max(0.1, Math.min(0.82, 0.14 + quality * 0.58 + (rng() - 0.5) * 0.1)) : 0;
    const sw = isValidated && i < 65 ? Math.max(4, Math.min(62, 8 + quality * 44 + (rng() - 0.5) * 18)) : null;
    const photo = isValidated ? Math.max(10, Math.min(92, 18 + quality * 66 + (rng() - 0.5) * 14)) : null;
    const dPhoto = sw !== null ? Math.round((sw - 18) * 1.15 * 10) / 10 : null;
    const b2Prob = isValidated && i < 85 ? Math.max(0.15, Math.min(0.86, 0.2 + quality * 0.55)) : null;
    const b2LigShift = isValidated && i < 85 ? Math.max(0.25, (1 - quality) * 7.5 + rng() * 0.8) : null;
    const b2Dg = b2Prob !== null ? -5.8 - b2Prob * 3.2 : null;
    const b2Kd = b2Dg !== null ? Math.exp(b2Dg / 0.592) * 1e6 : null;
    const b2Cons = b2Prob !== null && b2LigShift !== null ? Math.max(12, Math.min(94, 85 - b2LigShift * 7 + b2Prob * 20)) : null;
    const mdLig = isValidated && i < 24 ? Math.max(1.2, (1 - quality) * 6.5 + rng() * 0.9) : null;
    const mdProt = isValidated && i < 24 ? Math.max(1.1, (1 - quality) * 3.1 + rng() * 0.5) : null;
    const mdPhoto = isValidated && i < 24 ? Math.max(12, Math.min(72, 22 + quality * 42)) : null;
    const mdApoLig = mdLig !== null ? Math.max(mdLig - 0.8, mdLig + 1.8 + (rng() - 0.3) * 4.5) : null;
    const mdScore = mdLig !== null ? Math.max(18, Math.min(92, 84 - mdLig * 9 + (mdPhoto ?? 0) * 0.25)) : null;
    const clashes = isValidated ? (quality > 0.7 ? 0 : rng() > 0.65 ? 2 : 1) : 0;
    const liab = rng() > 0.55 ? 0 : rng() > 0.85 ? 2 : 1;
    const metalCoord = isValidated ? (quality > 0.45 ? 6 : 4) : 0;
    const dist = isValidated ? 6.2 + (1 - quality) * 6.5 + rng() * 1.4 : null;
    const composite = isValidated ? Math.max(18, Math.min(96.4, 34 + quality * 61 + (rng() - 0.5) * 6)) : 0;
    const passed =
      isValidated &&
      plddt >= 85 &&
      rmsd < 2.0 &&
      mrmsd < 1.5 &&
      clashes <= 1 &&
      liab <= 1 &&
      (dist ?? 99) <= 10.5 &&
      (photo ?? 0) >= 35 &&
      (sw === null || sw >= 20) &&
      (b2Prob === null || b2Prob >= 0.45) &&
      (mdLig === null || mdLig <= 4.0);

    // Introduce 2-6 realistic point mutations relative to baseSeq
    const chars = baseSeq.split("");
    const nMut = 1 + (i % 7);
    for (let m = 0; m < nMut; m++) {
      const pos = Math.floor(rng() * chars.length);
      if (pos < 43 || pos > 54) {
        chars[pos] = AA_POOL[Math.floor(rng() * AA_POOL.length)];
      }
    }

    const vName = `${runId}_scaffold_${String(scafIdx).padStart(3, "0")}_seq_${String(seqIdx).padStart(2, "0")}`;
    const failReasons: string[] = [];
    if (isValidated && !passed) {
      if (plddt < 85) failReasons.push(`pLDDT=${plddt.toFixed(1)}<85.0`);
      if (rmsd >= 2.0) failReasons.push(`RMSD=${rmsd.toFixed(2)}>=2.0`);
      if (mrmsd >= 1.5) failReasons.push(`mRMSD=${mrmsd.toFixed(2)}>=1.5`);
      if (clashes > 1) failReasons.push(`Clash=${clashes}>1`);
      if (b2Prob !== null && b2Prob < 0.45) failReasons.push(`Boltz2 P(bind)=${b2Prob.toFixed(2)} (<0.45)`);
      if (sw !== null && sw < 20) failReasons.push(`Switch=${sw.toFixed(1)} (<20)`);
      if (mdLig !== null && mdLig > 4.0) failReasons.push(`MD_Holo_Lig=${mdLig.toFixed(2)}Å (>4.0Å)`);
    }

    rows.push({
      run_id: runId,
      variant_name: vName,
      scaffold_index: scafIdx,
      sequence_index: seqIdx,
      sequence_length: chars.length,
      mpnn_score: (0.42 + (1 - quality) * 0.36).toFixed(4),
      pi: (4.4 + rng() * 1.4).toFixed(2),
      charge_ph7: (-9.2 + rng() * 5.0).toFixed(2),
      gravy: (-0.15 + rng() * 0.6).toFixed(3),
      mw_kda: (13.6 + rng() * 0.9).toFixed(1),
      solubility_score: i < 12 ? (0.58 + rng() * 0.22).toFixed(3) : "",
      solubility_percent: i < 12 ? `${(68 + rng() * 20).toFixed(1)}%` : "",
      plddt_mean: isValidated ? plddt.toFixed(2) : "",
      plddt_pocket: isValidated ? pocketPlddt.toFixed(2) : "",
      ptm: isValidated ? Math.min(0.96, 0.45 + quality * 0.49).toFixed(4) : "",
      iptm: isValidated ? iptm.toFixed(4) : "",
      pae_inter: isValidated ? (16.5 - quality * 11.2).toFixed(2) : "",
      sasa: isValidated ? (6100 + rng() * 900).toFixed(1) : "",
      delta_sasa: isValidated ? (520 + quality * 440).toFixed(1) : "",
      hydrophobic_sasa_pct: isValidated ? `${(7.5 + (1 - quality) * 14).toFixed(1)}%` : "",
      n_interface_hbonds: isValidated ? String(Math.floor(1 + quality * 6)) : "",
      hbond_density: isValidated ? (0.14 + quality * 0.58).toFixed(2) : "",
      n_interface_salt_bridges: isValidated ? String(rng() > 0.7 ? 1 : 0) : "",
      n_unpaired_cys: "0",
      unpaired_cys_details: "-",
      n_liabilities: String(liab),
      liabilities_details: liab === 0 ? "-" : liab === 1 ? "M(pos:83:oxidation)" : "DG(18),DP(104)",
      n_buns: isValidated ? String(rng() > 0.6 ? 0 : 1) : "",
      buns_details: "-",
      fluorophore_planarity_rmsd: photo !== null ? (0.12 + (1 - quality) * 0.55).toFixed(3) : "",
      fluorophore_twist_deg: photo !== null ? (4.5 + (1 - quality) * 38).toFixed(1) : "",
      fluorophore_phenolate_hbonds: photo !== null ? String(quality > 0.55 ? 2 : 1) : "",
      photophysics_score: photo !== null ? photo.toFixed(1) : "",
      helix_pct: `${(62 + rng() * 14).toFixed(1)}%`,
      beta_pct: `${(6 + rng() * 10).toFixed(1)}%`,
      coil_pct: `${(14 + rng() * 10).toFixed(1)}%`,
      ramachandran_outliers_pct: isValidated ? `${(rng() * 1.1).toFixed(1)}%` : "",
      n_ramachandran_outliers: "0",
      ramachandran_details: "-",
      rmsd_angstrom: isValidated ? rmsd.toFixed(4) : "",
      motif_rmsd_angstrom: isValidated ? mrmsd.toFixed(4) : "",
      n_steric_clashes: isValidated ? String(clashes) : "",
      ligand_burial_pct: isValidated ? `${(62 + quality * 34).toFixed(1)}%` : "",
      n_metal_coord: isValidated ? String(metalCoord) : "",
      metal_coord_details: isValidated ? "ASP44(OD1):2.34Å, ASP46(OD1):2.41Å, ASP48(OD1):2.51Å, THR50(O):2.12Å, GLU55(OE1):2.36Å, GLU55(OE2):2.55Å" : "-",
      target_reporter_dist_a: dist !== null ? dist.toFixed(2) : "",
      apo_plddt: sw !== null ? (plddt - 1.4).toFixed(2) : "",
      apo_iptm: sw !== null ? Math.max(0.05, iptm - 0.14).toFixed(4) : "",
      apo_ligand_burial_pct: sw !== null ? `${Math.max(40, 62 + quality * 34 - sw * 0.45).toFixed(1)}%` : "",
      apo_photophysics_score: sw !== null && photo !== null ? Math.max(8, photo - (dPhoto ?? 0)).toFixed(1) : "",
      holo_apo_pocket_rmsd: sw !== null ? (0.35 + sw * 0.04).toFixed(3) : "",
      delta_burial_pct: sw !== null ? `+${(sw * 0.45).toFixed(1)}%` : "",
      delta_iptm_on_off: sw !== null ? `+${(0.05 + sw * 0.004).toFixed(4)}` : "",
      delta_photophysics_on_off: dPhoto !== null ? `${dPhoto >= 0 ? "+" : ""}${dPhoto.toFixed(1)}` : "",
      offtarget_name: sw !== null ? "Mg2+" : "",
      offtarget_iptm: sw !== null ? Math.max(0.08, iptm - 0.18).toFixed(4) : "",
      selectivity_margin: sw !== null ? `+${(0.04 + quality * 0.15).toFixed(4)}` : "",
      allosteric_switch_score: sw !== null ? sw.toFixed(1) : "",
      boltz2_plddt: b2Cons !== null ? (plddt - 2.2).toFixed(2) : "",
      boltz2_iptm: b2Cons !== null ? Math.min(0.95, 0.55 + quality * 0.37).toFixed(4) : "",
      boltz2_chai_rmsd: b2Cons !== null ? (0.32 + (1 - quality) * 1.9).toFixed(3) : "",
      boltz2_ligand_shift_a: b2LigShift !== null ? b2LigShift.toFixed(2) : "",
      boltz2_metal_shift_a: b2Cons !== null ? (0.2 + (1 - quality) * 1.6).toFixed(2) : "",
      boltz2_bind_prob: b2Prob !== null ? b2Prob.toFixed(4) : "",
      boltz2_affinity_log10_ic50: b2Dg !== null ? (b2Dg / -8).toFixed(4) : "",
      boltz2_delta_g_kcal: b2Dg !== null ? b2Dg.toFixed(2) : "",
      boltz2_kd_um: b2Kd !== null ? Math.min(99, b2Kd).toFixed(4) : "",
      boltz2_consensus_score: b2Cons !== null ? b2Cons.toFixed(1) : "",
      md_holo_prot_rmsd_a: mdProt !== null ? mdProt.toFixed(2) : "",
      md_holo_lig_rmsd_a: mdLig !== null ? mdLig.toFixed(2) : "",
      md_holo_photo_mean: mdPhoto !== null ? mdPhoto.toFixed(1) : "",
      md_apo_lig_rmsd_a: mdApoLig !== null ? mdApoLig.toFixed(2) : "",
      md_stability_score: mdScore !== null ? mdScore.toFixed(1) : "",
      composite_score: isValidated ? composite.toFixed(1) : "0.0",
      passed: passed ? "True" : "False",
      fail_reasons: failReasons.join("; "),
      sequence: chars.join(""),
      scaffold_pdb: `mock/${vName}_scaffold.pdb`,
      predicted_pdb: isValidated ? `mock/${vName}_pred.pdb` : "",
      fasta_path: `mock/${vName}.fasta`,
      has_predicted_pdb: isValidated,
      has_scaffold_pdb: true,
    });
  }

  rows.sort((a, b) => {
    const pa = a.passed === "True" ? 1 : 0;
    const pb = b.passed === "True" ? 1 : 0;
    if (pa !== pb) return pb - pa;
    return Number(b.composite_score || 0) - Number(a.composite_score || 0);
  });
  return rows;
}

const MOCK_RUN_ID = "demo_a100_1cll_ca_dfho_520";
const MOCK_VARIANTS = buildMockVariants(MOCK_RUN_ID, 520);

const MOCK_PRESETS: PresetItem[] = [
  {
    id: "builtin_default",
    name: "Équilibré (Défaut)",
    description: "4 squelettes · 50 steps · Entonnoir Express + Boltz-2 + MD 0.4 ns",
    source: "builtin",
    config: structuredClone(DEFAULT_PIPELINE_CONFIG),
  },
  {
    id: "builtin_a100_biosensor",
    name: "A100 Biosenseur 1CLL / DFHO",
    description: "12 squelettes (60 diffusés) · 2 cycles Maturation Switch-couplée · MD 0.4 ns",
    source: "builtin",
    config: {
      ...structuredClone(DEFAULT_PIPELINE_CONFIG),
      inputs: {
        target: "inputs/targets/1cll_ca_efhand_dfho_120_150.pdb",
        ligand: "inputs/ligands/DFHO_fluorogen.sdf",
      },
      design: { n_variants: 12, min_length: 120, max_length: 150, pH: 7.4 },
      rfdiffusion: { ...DEFAULT_PIPELINE_CONFIG.rfdiffusion, boltzgen_oversample_factor: 5.0, seed: 2028 },
      refinement: { ...DEFAULT_PIPELINE_CONFIG.refinement, always_run: true, maturation_cycles: 2, maturation_sampling_temp: 0.35, maturation_num_seq_per_parent: 24, maturation_batch_per_parent: 16 },
    },
  },
  {
    id: "builtin_fast_debug",
    name: "Rapide CPU / Dry-Run",
    description: "2 squelettes · 25 steps · sans MD lourde pour test fonctionnel",
    source: "builtin",
    config: {
      ...structuredClone(DEFAULT_PIPELINE_CONFIG),
      design: { n_variants: 2, min_length: 90, max_length: 120, pH: 7.4 },
      rfdiffusion: { ...DEFAULT_PIPELINE_CONFIG.rfdiffusion, num_steps: 25, boltzgen_oversample_factor: 1.0 },
      md: { ...DEFAULT_PIPELINE_CONFIG.md, enabled: false },
    },
  },
];

// Active simulated jobs map
const MOCK_JOBS = new Map<string, { startedAt: number; cancelled: boolean; config: PipelineConfig }>();

export const mockAdapter = {
  async getWorkspace(): Promise<WorkspaceInfo> {
    return {
      targets: [
        { name: "1cll_ca_efhand_dfho_120_150.pdb", path: "inputs/targets/1cll_ca_efhand_dfho_120_150.pdb", n_residues: 12, embedded_contigs: "38-48,A1-12,70-90", size_kb: 24.1 },
        { name: "zn2+_1a1l_auto.pdb", path: "inputs/targets/zn2+_1a1l_auto.pdb", n_residues: 4, embedded_contigs: "20-27,A1,3-5,A2,4-10,A3,3-8,A4,36-50", size_kb: 18.4 },
      ],
      ligands: [
        { name: "DFHO_fluorogen.sdf", path: "inputs/ligands/DFHO_fluorogen.sdf", size_kb: 2.3 },
        { name: "DFHBI-1T.sdf", path: "inputs/ligands/DFHBI-1T.sdf", size_kb: 2.1 },
      ],
      default_config: DEFAULT_PIPELINE_CONFIG as unknown as Record<string, unknown>,
      colab: {
        connected: true,
        url: "https://mock-a100-worker.local",
        latency_ms: 42,
        gpu_available: true,
        gpu_name: "NVIDIA A100-SXM4-40GB (Démo)",
        vram_total_mb: 40960,
        vram_free_mb: 39120,
        driver: "580.82.07",
        git_commit: "demo-v2",
        weights: { boltzgen: true, ligandmpnn: true, proteinmpnn: true, boltz2: true, rfdiffusion: true },
      },
      platform: "mock-demo",
    };
  },

  async listRuns(): Promise<RunSummary[]> {
    const validated = MOCK_VARIANTS.filter((v) => v.plddt_mean !== "");
    const passed = MOCK_VARIANTS.filter((v) => v.passed === "True");
    return [
      {
        run_id: MOCK_RUN_ID,
        origin: "Démo locale",
        timestamp: Math.floor(Date.now() / 1000) - 1800,
        n_total: MOCK_VARIANTS.length,
        n_validated: validated.length,
        n_passed: passed.length,
        best_plddt: Math.max(...validated.map((v) => Number(v.plddt_mean || 0))),
        best_score: Math.max(...validated.map((v) => Number(v.composite_score || 0))),
      },
    ];
  },

  async getRunDetail(runId: string): Promise<RunDetail> {
    const runs = await this.listRuns();
    return {
      summary: runs[0]?.run_id === runId ? runs[0] : { ...runs[0], run_id: runId },
      variants: MOCK_VARIANTS,
      config: MOCK_PRESETS[1].config as unknown as Record<string, unknown>,
    };
  },

  async getStructure(
    runId: string,
    variantName: string,
    kind: StructureKind,
    alignTo?: StructureKind,
    alignToVariant?: { variantName: string; kind?: StructureKind },
  ): Promise<StructurePayload> {
    const seed = Array.from(variantName + kind).reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 7);
    const isApoLike = kind === "apo" || kind === "md_apo";
    const alignedLabel = alignToVariant
      ? `${alignToVariant.variantName}:${alignToVariant.kind ?? kind}`
      : (alignTo ?? null);
    const mockRmsd = alignToVariant
      ? Number((0.42 + (Math.abs(seed) % 19) * 0.11).toFixed(2))
      : alignTo
        ? (isApoLike ? 1.42 : 0.68)
        : null;
    return {
      variant_name: `${runId}:${variantName}`,
      kind,
      filename: `${variantName}_${kind}.pdb`,
      format: "pdb",
      pdb_text: genHelixPdb(seed, 137),
      aligned_to: alignedLabel,
      ca_rmsd_a: mockRmsd,
      metal_coordination: isApoLike
        ? { coordination_number: 0, ion: "Apo", bonds: [] }
        : { coordination_number: 6, ion: "Ca2+", bonds: ["ASP44:OD1 2.34Å", "ASP46:OD1 2.41Å", "ASP48:OD1 2.51Å", "THR50:O 2.12Å", "GLU55:OE1 2.36Å", "GLU55:OE2 2.55Å"] },
      cysteines: { n_unpaired: 0 },
    };
  },

  async getDiagnostics(_runId: string, variantName: string): Promise<VariantDiagnostics> {
    const v = MOCK_VARIANTS.find((r) => r.variant_name === variantName) ?? MOCK_VARIANTS[0];
    const len = Number(v.sequence_length) || v.sequence.length || 137;
    const rng = mulberry32(Array.from(variantName).reduce((a, c) => a + c.charCodeAt(0), 19));
    const perResiduePlddt = Array.from({ length: len }, (_, i) => {
      if (i >= 43 && i <= 54) return Number((94.0 + rng() * 3.8).toFixed(1));
      const loopDip = i % 34 > 29 ? -14 * rng() : 0;
      const base = Number(v.plddt_mean || 88);
      return Number(Math.max(46, Math.min(98.5, base + loopDip + (rng() - 0.35) * 8)).toFixed(1));
    });

    // Realistic compact 46×46 downsampled PAE matrix (stride 3 over 137 residues)
    const stride = 3;
    const n = Math.ceil(len / stride);
    const paeMatrix: number[][] = [];
    for (let i = 0; i < n; i++) {
      const row: number[] = [];
      for (let j = 0; j < n; j++) {
        const d = Math.abs(i - j);
        const sameDomain = (i < n / 2 && j < n / 2) || (i >= n / 2 && j >= n / 2);
        const base = d === 0 ? 0.6 : d < 4 ? 1.8 + rng() * 1.1 : sameDomain ? 3.8 + rng() * 3.4 : 7.5 + rng() * 9.5;
        row.push(Number(Math.min(28, base).toFixed(1)));
      }
      paeMatrix.push(row);
    }

    return {
      variant_name: v.variant_name,
      sequence: v.sequence,
      sequence_length: len,
      per_residue_plddt: perResiduePlddt,
      pae_matrix: paeMatrix,
      pae_stride: stride,
      available_structures: v.has_predicted_pdb
        ? ["predicted", "boltz2", "apo", "md_holo", "md_apo", "scaffold"]
        : ["scaffold"],
      motif_positions: [44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55],
      pocket_positions: [18, 22, 43, 56, 61, 83, 87, 108, 112],
      liability_positions: v.n_liabilities !== "0" ? [83] : [],
      md_metrics: v.md_stability_score
        ? {
            holo_prot_rmsd_a: Number(v.md_holo_prot_rmsd_a),
            holo_lig_rmsd_a: Number(v.md_holo_lig_rmsd_a),
            holo_photo_mean: Number(v.md_holo_photo_mean),
            apo_lig_rmsd_a: Number(v.md_apo_lig_rmsd_a),
            stability_score: Number(v.md_stability_score),
          }
        : undefined,
    };
  },

  async listPresets(): Promise<PresetItem[]> {
    return MOCK_PRESETS;
  },

  async optimizeDna(seq: string, host: string, addHisTev: boolean, variantName: string): Promise<DnaOptimizeResult> {
    const map: Record<string, string> = { A: "GCG", D: "GAT", E: "GAA", F: "TTT", G: "GGC", H: "CAT", I: "ATC", K: "AAA", L: "CTG", M: "ATG", N: "AAC", P: "CCG", Q: "CAG", R: "CGT", S: "AGC", T: "ACC", V: "GTG", W: "TGG", Y: "TAT", C: "TGC" };
    const full = (addHisTev ? "MHHHHHHENLYFQG" : "M") + seq;
    const dna = full.split("").map((aa) => map[aa] || "GCG").join("");
    const gc = ((dna.match(/[GC]/g)?.length ?? 0) / Math.max(1, dna.length)) * 100;
    return {
      host,
      dna_sequence: dna,
      dna_length_bp: dna.length,
      gc_percent: Number(gc.toFixed(1)),
      cai: host === "ecoli" ? 0.91 : 0.87,
      removed_sites: ["BsaI", "BbsI"],
      fasta: `>${variantName}_${host}_demo (${dna.length}bp, GC=${gc.toFixed(1)}%)\n${dna}\n`,
    };
  },

  async startJob(runId: string, config: PipelineConfig): Promise<JobStatus> {
    MOCK_JOBS.set(runId, { startedAt: Date.now(), cancelled: false, config });
    return {
      run_id: runId,
      mode: "mock",
      status: "running",
      stage: "boltzgen",
      progress_pct: 4,
      elapsed_sec: 0,
      eta_sec: 30,
      logs: [
        `[INFO] ═══ MODULE 1 : Génération de squelettes BoltzGen (${runId}) ═══`,
        `[INFO] [BoltzGen] Cible=${config.inputs.target} | Ligand=${config.inputs.ligand} | ${config.design.min_length}-${config.design.max_length} AA`,
      ],
      next_offset: 2,
      gpu_name: "NVIDIA A100-SXM4-40GB (Démo)",
      vram_used_mb: 16400,
      vram_total_mb: 40960,
    };
  },

  pollJob(runId: string): JobStatus | null {
    const rec = MOCK_JOBS.get(runId);
    if (!rec) return null;
    const totalSec = 30;
    const elapsed = (Date.now() - rec.startedAt) / 1000;
    if (rec.cancelled) {
      return {
        run_id: runId,
        mode: "mock",
        status: "cancelled",
        stage: "cancelled",
        progress_pct: Math.min(99, Math.round((elapsed / totalSec) * 100)),
        elapsed_sec: Number(elapsed.toFixed(1)),
        eta_sec: 0,
        logs: ["[WARN] Simulation interrompue par l'utilisateur."],
        next_offset: 999,
      };
    }

    const scriptedSteps: Array<{ t: number; stage: JobStatus["stage"]; lines: string[] }> = [
      {
        t: 0,
        stage: "boltzgen",
        lines: [
          `[INFO] ═══ MODULE 1 : Génération de squelettes BoltzGen (${runId}) ═══`,
          `[INFO] [BoltzGen] 4 workers × batch=3 — diffusion en cours (48 designs cibles)…`,
        ],
      },
      {
        t: 2.5,
        stage: "boltzgen",
        lines: [
          `[INFO]   ✓ [BOLTZGEN] scaffold_001.pdb prêt (134 AA, 19 atomes HETATM conservés, burial=71%)`,
          `[INFO]   ✓ [BOLTZGEN] scaffold_004.pdb prêt (137 AA, 19 atomes HETATM conservés, burial=79%)`,
          `[INFO]   ✓ [BOLTZGEN] scaffold_007.pdb prêt (132 AA, 19 atomes HETATM conservés, burial=74%)`,
          `[INFO] [BoltzGen] 48 squelettes générés en 118.4 s → 12 retenus après filtrage géométrique & diversité.`,
        ],
      },
      {
        t: 5.0,
        stage: "ligandmpnn",
        lines: [
          `[INFO] ═══ MODULE 2 : Design de séquences LigandMPNN ═══`,
          `[INFO] [LigandMPNN] 12 squelettes × 8 séquences = 96 séquences générées (T=0.15, biais poche π-stack Phe/Tyr/Arg).`,
        ],
      },
      {
        t: 7.5,
        stage: "prefilter",
        lines: [
          `[INFO] ═══ MODULE 2bis : Smart Pre-Filter CPU (Protein-Sol & Liabilités) ═══`,
          `[INFO] [Pre-Filter] 74 / 96 séquences retenues (14 solubilité, 6 liabilités, 2 Cys impaires) → Top 24 envoyées à Chai-1.`,
        ],
      },
      {
        t: 9.5,
        stage: "chai_express",
        lines: [
          `[INFO] ═══ MODULE 3 : Chai-1 Express (criblage rapide 1 sample) ═══`,
          `[INFO] [Express] scaffold_004_seq_01 pLDDT=92.1 → promu`,
          `[INFO] [Express] scaffold_007_seq_03 pLDDT=90.4 → promu`,
          `[INFO] [Express] scaffold_001_seq_02 pLDDT=89.6 → promu`,
          `[INFO] [Express] scaffold_011_seq_04 pLDDT=71.2 → écarté`,
          `[INFO] [Express] 24 candidats criblés en 22 s → Top 12 promus en Chai-1 Haute Précision.`,
        ],
      },
      {
        t: 11.5,
        stage: "chai_hq",
        lines: [
          `[INFO] ═══ MODULE 3 : Validation structurale 3D Chai-1 (3 workers GPU) ═══`,
          `[INFO] [Chai-1] scaffold_001_seq_02 | pLDDT=91.4 | ipTM=0.584 | mRMSD=0.41 Å | Photo=62.5 | Met-Lig=7.8 Å → ✓ PASS`,
          `[INFO] [Chai-1] scaffold_002_seq_05 | pLDDT=88.9 | ipTM=0.462 | mRMSD=0.68 Å | Photo=48.1 | Met-Lig=8.4 Å → ✗ FAIL [Burial=58%]`,
        ],
      },
      {
        t: 13.5,
        stage: "chai_hq",
        lines: [
          `[INFO] [Chai-1] scaffold_004_seq_01 | pLDDT=94.6 | ipTM=0.668 | mRMSD=0.28 Å | Photo=74.2 | Met-Lig=7.3 Å → ✓ PASS`,
          `[INFO] [Chai-1] scaffold_007_seq_03 | pLDDT=93.1 | ipTM=0.619 | mRMSD=0.35 Å | Photo=68.8 | Met-Lig=7.6 Å → ✓ PASS`,
          `[INFO] [Chai-1] scaffold_009_seq_06 | pLDDT=83.2 | ipTM=0.391 | mRMSD=1.64 Å | Photo=31.0 | Met-Lig=9.8 Å → ✗ FAIL [pLDDT<85, mRMSD>1.5]`,
        ],
      },
      {
        t: 16.0,
        stage: "auto_refine",
        lines: [
          `[INFO] ═══ MODULE 3bis : Auto-Refine & SolubleMPNN ═══`,
          `[WARN] [Refine] 1 liability M(83) hors masque détectée sur scaffold_001_seq_02 — conservée.`,
          `[INFO] [Chai-1] scaffold_004_seq_01_r1 | pLDDT=95.2 | ipTM=0.695 | mRMSD=0.24 Å | Photo=78.4 | Met-Lig=7.2 Å → ✓ PASS`,
        ],
      },
      {
        t: 18.5,
        stage: "allostery",
        lines: [
          `[INFO] ═══ MODULE 3 : Allostérie différentielle Holo (ON) vs Apo (OFF) ═══`,
          `[INFO]     ✓ scaffold_004_seq_01_r1 | Switch=44.6/100 | ΔBurial=+24.2% | ΔipTM(ON/OFF)=+0.21 | ΔPhoto=+28.4 | PocketΔRMSD=1.65 Å`,
          `[INFO]     ✓ scaffold_007_seq_03 | Switch=33.5/100 | ΔBurial=+18.6% | ΔipTM(ON/OFF)=+0.16 | ΔPhoto=+19.2 | PocketΔRMSD=1.28 Å`,
          `[INFO]     ✓ scaffold_001_seq_02 | Switch=24.1/100 | ΔBurial=+12.0% | ΔipTM(ON/OFF)=+0.11 | ΔPhoto=+10.5 | PocketΔRMSD=0.94 Å`,
        ],
      },
      {
        t: 20.5,
        stage: "switch_design",
        lines: [
          `[INFO] ═══ MODULE 3bis-Switch : Switch multi-états (Holo − α·Apo) ═══`,
          `[INFO]     ✓ scaffold_004_seq_01_r1 | Switch=46.2/100 | ΔPhoto=+31.1 → ✓ PASS`,
        ],
      },
      {
        t: 22.5,
        stage: "boltz2",
        lines: [
          `[INFO] ═══ MODULE 3ter : Affinité & Consensus Boltz-2 ═══`,
          `[INFO] [Boltz-2] scaffold_004_seq_01_r1 | P(bind)=0.64 | Kd=0.38 µM | ΔG=-8.74 kcal/mol | LigΔ=0.82 Å | Consensus=86.4 → ✓ PASS`,
          `[INFO] [Boltz-2] scaffold_007_seq_03 | P(bind)=0.53 | Kd=0.91 µM | ΔG=-8.22 kcal/mol | LigΔ=1.14 Å | Consensus=78.2 → ✓ PASS`,
        ],
      },
      {
        t: 25.0,
        stage: "maturation",
        lines: [
          `[INFO] ═══ MODULE 3quater : Maturation de poche guidée par Boltz-2 ═══`,
          `[INFO] [Maturation] Cycle 1 : scaffold_004_seq_01_m2 | pLDDT=95.4 | mRMSD=0.22 Å | P(bind)=0.71 | Kd=0.22 µM | LigΔ=0.69 Å | Switch=43.9 | Photo=81.2 → ✓ PASS`,
        ],
      },
      {
        t: 27.5,
        stage: "md_reporting",
        lines: [
          `[INFO] ═══ MODULE 4 : Dynamique Moléculaire OpenMM 310 K (Holo vs Apo) ═══`,
          `[INFO] [OpenMM MD] scaffold_004_seq_01_m2 | MD Holo Lig=1.18 Å | MD Apo Lig=4.62 Å | MD Score=88.5 → ✓ PASS`,
          `[INFO] [OpenMM MD] scaffold_007_seq_03 | MD Holo Lig=1.64 Å | MD Apo Lig=3.85 Å | MD Score=79.4 → ✓ PASS`,
        ],
      },
      {
        t: 30.0,
        stage: "completed",
        lines: [
          `[INFO] ═══ MODULE 5 : Rapport final & export ═══`,
          `[INFO] Pipeline terminé avec succès : ${runId} — 5 PASS élites sur 96 candidats (Meilleur pLDDT=95.4, Switch=46.2, P(bind)=0.71, MD=1.18 Å).`,
        ],
      },
    ];

    const done = elapsed >= totalSec;
    const logs: string[] = [];
    let currentStage: JobStatus["stage"] = "boltzgen";
    for (const step of scriptedSteps) {
      if (elapsed >= step.t) {
        logs.push(...step.lines);
        currentStage = step.stage;
      }
    }

    const stageIdx = Math.max(
      0,
      PIPELINE_STAGES.findIndex((s) => s.id === currentStage),
    );

    return {
      run_id: runId,
      mode: "mock",
      status: done ? "completed" : "running",
      stage: done ? "completed" : currentStage,
      progress_pct: done ? 100 : Math.min(98, Math.round((elapsed / totalSec) * 100)),
      elapsed_sec: Number(elapsed.toFixed(1)),
      eta_sec: done ? 0 : Math.max(1, Math.round(totalSec - elapsed)),
      logs,
      next_offset: logs.length,
      gpu_name: "NVIDIA A100-SXM4-40GB (Démo)",
      vram_used_mb: done ? 1200 : 18500 + (stageIdx % 3) * 4200,
      vram_total_mb: 40960,
    };
  },

  cancelJob(runId: string): void {
    const rec = MOCK_JOBS.get(runId);
    if (rec) rec.cancelled = true;
  },
};
