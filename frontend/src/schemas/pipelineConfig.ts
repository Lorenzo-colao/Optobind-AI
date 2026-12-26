/**
 * Single Source of Truth TypeScript / Zod schema aligned 1:1 with
 * `optobind_ai/web/schemas.py` (Pydantic v2).
 */
import { z } from "zod";

export const STAGE_IDS = [
  "boltzgen",
  "ligandmpnn",
  "prefilter",
  "chai_express",
  "chai_hq",
  "auto_refine",
  "allostery",
  "switch_design",
  "boltz2",
  "maturation",
  "md_reporting",
] as const;

export type StageId = (typeof STAGE_IDS)[number];

export interface StageDefinition {
  id: StageId;
  label: string;
  shortLabel: string;
  description: string;
  optional: boolean;
  configPath?: string;
}

export const PIPELINE_STAGES: StageDefinition[] = [
  { id: "boltzgen", label: "BoltzGen / RFdiffusion", shortLabel: "BoltzGen", description: "Génération 3D tout-atome & filtrage de cavités enfouies", optional: false },
  { id: "ligandmpnn", label: "LigandMPNN", shortLabel: "MPNN", description: "Inverse folding sensible au ligand et au métal", optional: false },
  { id: "prefilter", label: "Smart Pre-Filter", shortLabel: "Pre-Filter", description: "Criblage CPU instantané (liabilities, Cys, pI, charge)", optional: true, configPath: "pre_filter.enabled" },
  { id: "chai_express", label: "Chai-1 Express", shortLabel: "Express", description: "Passe rapide 1 sample / 60 steps → Top-K", optional: true, configPath: "alphafold.express_funnel" },
  { id: "chai_hq", label: "Chai-1 Haute Précision", shortLabel: "Chai-1 HQ", description: "Validation 3D complète (3 samples, 200 steps, ESM-2)", optional: false },
  { id: "auto_refine", label: "Auto-Refine & SolubleMPNN", shortLabel: "Refine", description: "Consolidation poche faible et polissage SAP de surface", optional: true, configPath: "refinement.enabled" },
  { id: "allostery", label: "Allostérie ON/OFF (3bis)", shortLabel: "Allostérie", description: "États différentiels Apo & compétiteur (Mg²⁺)", optional: true, configPath: "allostery.enabled" },
  { id: "switch_design", label: "Switch Multi-États", shortLabel: "Switch", description: "Design négatif Holo − α·Apo − β·OffTarget", optional: true, configPath: "refinement.multistate_switch" },
  { id: "boltz2", label: "Boltz-2 Orthogonal (3ter)", shortLabel: "Boltz-2", description: "Consensus structural Chai-1 ↔ Boltz-2 & ΔG/Kd", optional: true, configPath: "boltz2.enabled" },
  { id: "maturation", label: "Maturation Poche (3quater)", shortLabel: "Maturation", description: "Évolution dirigée locale couplée au Switch ON/OFF", optional: true, configPath: "refinement.boltz2_maturation" },
  { id: "md_reporting", label: "OpenMM MD 310 K & Rapport", shortLabel: "MD & Rapport", description: "Relaxation L-BFGS, dynamique GBn2 Holo/Apo & gates finaux", optional: true, configPath: "md.enabled" },
];

// ── Contig parser / validator ────────────────────────────────────────────────

export type ContigSegment =
  | { id: string; kind: "variable"; min: number; max: number }
  | { id: string; kind: "fixed"; chain: string; start: number; end: number };

const CONTIG_VAR_RE = /^(\d+)(?:-(\d+))?$/;
const CONTIG_CHAIN_RE = /^([A-Za-z])(\d+)(?:-(\d+))?$/;

export interface ContigValidationResult {
  ok: boolean;
  isAuto: boolean;
  totalMin: number;
  totalMax: number;
  segments: ContigSegment[];
  error?: string;
}

export function parseContigs(raw: string): ContigValidationResult {
  const trimmed = (raw || "").trim();
  if (!trimmed || trimmed.toLowerCase() === "auto") {
    return { ok: true, isAuto: true, totalMin: 0, totalMax: 0, segments: [] };
  }
  const chains = trimmed.split("/").map((c) => c.trim()).filter(Boolean);
  if (chains.length === 0) {
    return { ok: false, isAuto: false, totalMin: 0, totalMax: 0, segments: [], error: "Chaîne de contigs vide. Utilisez 'auto' ou par ex. '38-48,A1-12,70-90'." };
  }
  const segments: ContigSegment[] = [];
  const seenRanges: Array<{ chain: string; start: number; end: number; tok: string }> = [];
  let totalMin = 0;
  let totalMax = 0;
  let segIdx = 0;

  for (const chStr of chains) {
    const tokens = chStr.split(",").map((t) => t.trim()).filter(Boolean);
    if (tokens.length === 0) {
      return { ok: false, isAuto: false, totalMin: 0, totalMax: 0, segments: [], error: `Segment de chaîne vide dans '${trimmed}'.` };
    }
    for (const tok of tokens) {
      const mVar = CONTIG_VAR_RE.exec(tok);
      if (mVar) {
        const lo = Number(mVar[1]);
        const hi = mVar[2] !== undefined ? Number(mVar[2]) : lo;
        if (lo <= 0 || hi <= 0) {
          return { ok: false, isAuto: false, totalMin, totalMax, segments, error: `Segment '${tok}' invalide : longueurs >= 1 AA requises.` };
        }
        if (lo > hi) {
          return { ok: false, isAuto: false, totalMin, totalMax, segments, error: `Bornes inversées dans '${tok}' (${lo} > ${hi}).` };
        }
        totalMin += lo;
        totalMax += hi;
        segments.push({ id: `seg-${segIdx++}`, kind: "variable", min: lo, max: hi });
        continue;
      }

      const mCh = CONTIG_CHAIN_RE.exec(tok);
      if (mCh) {
        const chain = mCh[1].toUpperCase();
        const start = Number(mCh[2]);
        const end = mCh[3] !== undefined ? Number(mCh[3]) : start;
        if (start <= 0 || end <= 0) {
          return { ok: false, isAuto: false, totalMin, totalMax, segments, error: `Résidu hors plage dans '${tok}' (numérotation PDB >= 1).` };
        }
        if (start > end) {
          return { ok: false, isAuto: false, totalMin, totalMax, segments, error: `Plage inversée dans '${tok}' (${start} > ${end}).` };
        }
        const clash = seenRanges.find((r) => r.chain === chain && !(end < r.start || start > r.end));
        if (clash) {
          return { ok: false, isAuto: false, totalMin, totalMax, segments, error: `Chevauchement sur chaîne ${chain} entre ${clash.tok} et ${tok}.` };
        }
        seenRanges.push({ chain, start, end, tok });
        const len = end - start + 1;
        totalMin += len;
        totalMax += len;
        segments.push({ id: `seg-${segIdx++}`, kind: "fixed", chain, start, end });
        continue;
      }

      return {
        ok: false,
        isAuto: false,
        totalMin,
        totalMax,
        segments,
        error: `Jeton invalide '${tok}'. Format attendu : '38-48' (variable) ou 'A1-12' (verrouillé).`,
      };
    }
  }

  return { ok: true, isAuto: false, totalMin, totalMax, segments };
}

export function validateContigsAgainstLength(raw: string, minLength: number, maxLength: number): ContigValidationResult {
  const parsed = parseContigs(raw);
  if (!parsed.ok || parsed.isAuto) return parsed;
  if (parsed.totalMax < minLength || parsed.totalMin > maxLength) {
    return {
      ...parsed,
      ok: false,
      error: `Longueur totale du contig [${parsed.totalMin}–${parsed.totalMax} AA] incompatible avec l'intervalle cible [${minLength}–${maxLength} AA].`,
    };
  }
  return parsed;
}

export function serializeContigs(segments: ContigSegment[]): string {
  if (segments.length === 0) return "auto";
  return segments
    .map((s) =>
      s.kind === "variable"
        ? s.min === s.max
          ? `${s.min}`
          : `${s.min}-${s.max}`
        : s.start === s.end
          ? `${s.chain}${s.start}`
          : `${s.chain}${s.start}-${s.end}`,
    )
    .join(",");
}

// ── Zod Schemas (1:1 with Pydantic PipelineConfig) ───────────────────────────

export const inputsConfigSchema = z.object({
  target: z.string().min(1, "Cible PDB requise"),
  ligand: z.string(),
});

export const designConfigSchema = z
  .object({
    n_variants: z.number().int().min(1, "Min 1").max(50, "Max 50"),
    min_length: z.number().int().min(30, "Min 30 AA").max(499, "Max 499 AA"),
    max_length: z.number().int().min(31, "Min 31 AA").max(500, "Max 500 AA"),
    pH: z.number().min(4.0, "pH >= 4.0").max(10.0, "pH <= 10.0"),
  })
  .refine((d) => d.min_length < d.max_length, {
    message: "min_length doit être strictement inférieur à max_length",
    path: ["min_length"],
  });

export const rfdiffusionConfigSchema = z.object({
  backend: z.enum(["boltzgen", "auto", "rfdiffusion", "bindcraft"]),
  fallback_to_rfdiffusion: z.boolean(),
  boltzgen_steps: z.array(z.string()).min(1),
  boltzgen_3d_motif: z.boolean(),
  boltzgen_lock_fluorophore: z.boolean(),
  boltzgen_allosteric_distance: z.number().min(4.0).max(18.0),
  boltzgen_oversample_factor: z.number().min(1.0).max(12.0),
  boltzgen_max_designs: z.number().int().min(1).max(500),
  boltzgen_max_r_over_rg: z.number().min(0.3).max(2.0),
  boltzgen_min_solid_angle_pct: z.number().min(0.0).max(100.0),
  boltzgen_min_metal_coord: z.number().int().min(0).max(8),
  boltzgen_workers: z.number().int().min(0).max(16),
  boltzgen_diffusion_batch_size: z.number().int().min(0).max(16),
  model_weights: z.string(),
  num_steps: z.number().int().min(10).max(400),
  noise_scale_ca: z.number().min(0.0).max(2.0),
  noise_scale_frame: z.number().min(0.0).max(2.0),
  contigs: z.string().superRefine((val, ctx) => {
    const res = parseContigs(val);
    if (!res.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: res.error });
  }),
  hotspot_residues: z.array(z.string()),
  auto_hotspots: z.boolean(),
  bindcraft_chains: z.string(),
  num_workers: z.number().int().min(0).max(16),
  use_cuda: z.boolean(),
  seed: z.number().int().min(0).max(2_147_483_647),
});

export const proteinmpnnConfigSchema = z.object({
  model: z.enum(["auto", "ligandmpnn", "proteinmpnn"]),
  model_weights: z.string(),
  ligandmpnn_weights: z.string(),
  solublempnn_weights: z.string(),
  sampling_temp: z.number().min(0.01).max(1.5),
  num_seq_per_target: z.number().int().min(1).max(128),
  backbone_noise: z.number().min(0.0).max(1.0),
  use_cuda: z.boolean(),
  seed: z.number().int().min(0).max(2_147_483_647),
  fix_motif: z.boolean(),
  ligand_cutoff: z.number().min(3.0).max(15.0),
  omit_aa: z
    .string()
    .transform((s) => s.toUpperCase().replace(/[\s,]/g, ""))
    .refine((s) => /^[ACDEFGHIKLMNPQRSTVWY]*$/.test(s), "Codes AA standards uniquement (ACDEFGHIKLMNPQRSTVWY)"),
  use_side_chain_context: z.boolean(),
  pack_side_chains: z.boolean(),
});

export const preFilterConfigSchema = z.object({
  enabled: z.boolean(),
  max_liabilities: z.number().int().min(0).max(10),
  check_n_glyco: z.boolean(),
  filter_cysteines: z.boolean(),
  min_net_charge: z.number().min(0.0).max(20.0),
  avoid_neutral_pi: z.boolean(),
  max_mpnn_score: z.number().min(0.1).max(5.0),
  top_k_per_scaffold: z.number().int().min(0).max(32),
  filter_native: z.boolean(),
});

export const alphafoldConfigSchema = z.object({
  backend: z.enum(["chai-1", "esmfold", "alphafold3"]),
  model_dir: z.string(),
  num_trunk_recycles: z.number().int().min(1).max(10),
  num_diffn_samples: z.number().int().min(1).max(10),
  num_diffn_timesteps: z.number().int().min(25).max(400),
  express_funnel: z.boolean(),
  express_top_k: z.number().int().min(2).max(64),
  express_diffn_samples: z.number().int().min(1).max(5),
  express_diffn_timesteps: z.number().int().min(20).max(200),
  express_min_plddt: z.number().min(30.0).max(99.0),
  express_max_rmsd: z.number().min(1.0).max(30.0),
  use_esm_embeddings: z.boolean(),
  filter_native: z.boolean(),
  top_k_per_scaffold: z.number().int().min(0).max(32),
  use_cuda: z.boolean(),
});

export const validationConfigSchema = z.object({
  rmsd_threshold: z.number().gt(0.1).max(10.0),
  motif_rmsd_threshold: z.number().gt(0.1).max(8.0),
  plddt_threshold: z.number().gt(0.0).max(100.0),
  clash_vdw_cutoff: z.number().min(0.3).max(0.95),
  max_clashes: z.number().int().min(0).max(20),
  max_unpaired_cys: z.number().int().min(0).max(10),
  max_hydrophobic_sasa_pct: z.number().min(5.0).max(80.0),
  max_sap_score: z.number().min(0.1).max(2.0),
  max_coil_pct: z.number().min(5.0).max(95.0),
  max_ramachandran_outliers_pct: z.number().min(0.0).max(20.0),
  min_hbond_density: z.number().min(0.0).max(3.0),
  max_liabilities: z.number().int().min(0).max(10),
  min_metal_coord: z.number().int().min(0).max(8),
  max_target_reporter_dist_a: z.number().min(3.0).max(25.0),
  min_holo_photophysics: z.number().min(0.0).max(100.0),
  min_ligand_burial_pct: z.number().min(0.0).max(100.0),
  min_allosteric_switch_for_pass: z.number().min(0.0).max(100.0),
  min_delta_photophysics_for_pass: z.number().min(-100.0).max(100.0),
  biosensor_integrity_gate: z.boolean(),
  require_boltz2_for_pass: z.boolean(),
  require_allostery_for_pass: z.boolean(),
  max_boltz2_metal_shift_a: z.number().min(0.5).max(15.0),
  max_boltz2_ligand_shift_a: z.number().min(0.5).max(20.0),
  min_boltz2_bind_prob: z.number().min(0.0).max(1.0),
  max_md_holo_lig_rmsd_a: z.number().min(0.5).max(15.0),
  max_md_holo_prot_rmsd_a: z.number().min(0.5).max(12.0),
  min_md_stability_score_for_pass: z.number().min(0.0).max(100.0),
  min_md_holo_photophysics: z.number().min(0.0).max(100.0),
  unconstrained_verify_top_k: z.number().int().min(0).max(10),
  top_solubility_api: z.number().int().min(0).max(10),
});

export const refinementConfigSchema = z
  .object({
    enabled: z.boolean(),
    cycles: z.number().int().min(1).max(5),
    top_k: z.number().int().min(1).max(10),
    target_min_pass: z.number().int().min(1).max(20),
    always_run: z.boolean(),
    min_parent_plddt: z.number().min(30.0).max(99.0),
    lock_plddt_threshold: z.number().min(50.0).max(99.0),
    min_redesign_frac: z.number().min(0.05).max(0.9),
    max_redesign_frac: z.number().min(0.1).max(1.0),
    sampling_temp: z.number().min(0.01).max(1.0),
    num_seq_per_parent: z.number().int().min(2).max(64),
    top_k_per_scaffold: z.number().int().min(1).max(16),
    unlock_weak_pocket: z.boolean(),
    photophysics_pocket_bias: z.boolean(),
    multistate_switch: z.boolean(),
    target_min_switch: z.number().min(0.0).max(100.0),
    switch_top_k: z.number().int().min(1).max(8),
    switch_sampling_temp: z.number().min(0.01).max(1.0),
    switch_top_k_per_scaffold: z.number().int().min(1).max(16),
    differential_negative_design: z.boolean(),
    negative_design_alpha_apo: z.number().min(0.0).max(2.0),
    negative_design_beta_offtarget: z.number().min(0.0).max(2.0),
    boltz2_maturation: z.boolean(),
    maturation_cycles: z.number().int().min(1).max(5),
    maturation_top_k: z.number().int().min(1).max(6),
    maturation_sampling_temp: z.number().min(0.05).max(1.2),
    maturation_num_seq_per_parent: z.number().int().min(4).max(128),
    maturation_batch_per_parent: z.number().int().min(2).max(64),
    maturation_promote_top_k: z.number().int().min(1).max(10),
    maturation_photo_bias_strength: z.number().min(0.0).max(3.0),
    maturation_target_bind_prob: z.number().min(0.0).max(1.0),
    maturation_target_photo: z.number().min(0.0).max(100.0),
    surface_soluble_polish: z.boolean(),
    surface_polish_sap_threshold: z.number().min(0.1).max(1.5),
  })
  .refine((r) => r.min_redesign_frac <= r.max_redesign_frac, {
    message: "min_redesign_frac doit être <= max_redesign_frac",
    path: ["min_redesign_frac"],
  });

export const allosteryConfigSchema = z.object({
  enabled: z.boolean(),
  top_k: z.number().int().min(1).max(20),
  include_all_passed: z.boolean(),
  max_passed_eval: z.number().int().min(1).max(32),
  check_apo: z.boolean(),
  check_competitor: z.boolean(),
  competitor: z.string().min(1),
  num_diffn_timesteps: z.number().int().min(50).max(400),
});

export const boltz2ConfigSchema = z.object({
  enabled: z.boolean(),
  check_apo: z.boolean(),
  top_k: z.number().int().min(1).max(30),
  include_all_passed: z.boolean(),
  max_passed_eval: z.number().int().min(1).max(40),
  workers: z.number().int().min(0).max(12),
  recycling_steps: z.number().int().min(1).max(10),
  sampling_steps: z.number().int().min(25).max(400),
  diffusion_samples: z.number().int().min(1).max(5),
  use_msa_server: z.boolean(),
  boltz2_denovo_gray_zone: z.boolean(),
  boltz_bin: z.string(),
  cache_dir: z.string(),
});

export const mdConfigSchema = z.object({
  enabled: z.boolean(),
  top_k: z.number().int().min(1).max(16),
  include_all_passed: z.boolean(),
  max_eval: z.number().int().min(1).max(20),
  workers: z.number().int().min(0).max(12),
  md_ns: z.number().min(0.01).max(20.0),
  temperature_k: z.number().min(250.0).max(400.0),
  n_frames: z.number().int().min(4).max(200),
  check_apo: z.boolean(),
  deprotonate_fluorophore_phenolate: z.boolean(),
  ecc_charge_scale: z.number().min(0.5).max(1.0),
  explicit_solvent_enabled: z.boolean(),
  explicit_solvent_top_k: z.number().int().min(1).max(6),
  explicit_solvent_md_ns: z.number().min(0.05).max(10.0),
  explicit_solvent_ionic_strength_m: z.number().min(0.0).max(0.5),
  explicit_solvent_padding_nm: z.number().min(0.7).max(1.5),
});

export const compositeScoringWeightsSchema = z.object({
  plddt: z.number().min(0).max(100),
  pocket_plddt: z.number().min(0).max(100),
  iptm: z.number().min(0).max(100),
  motif_rmsd: z.number().min(0).max(100),
  rmsd: z.number().min(0).max(100),
  hbond_density: z.number().min(0).max(100),
  burial_or_dsasa: z.number().min(0).max(100),
  hydrophobic_sasa: z.number().min(0).max(100),
  ramachandran: z.number().min(0).max(100),
  coil: z.number().min(0).max(100),
  penalty_clash: z.number().min(0).max(50),
  penalty_unpaired_cys: z.number().min(0).max(50),
  penalty_liability: z.number().min(0).max(50),
  penalty_buns: z.number().min(0).max(20),
});

export const mdScoringWeightsSchema = z.object({
  holo_lig_rmsd: z.number().min(0).max(100),
  holo_prot_rmsd: z.number().min(0).max(100),
  holo_photo_mean: z.number().min(0).max(100),
  on_off_contrast: z.number().min(0).max(100),
  penalty_clash: z.number().min(0).max(50),
});

export const scoringWeightsConfigSchema = z
  .object({
    composite: compositeScoringWeightsSchema.nullable().optional(),
    md: mdScoringWeightsSchema.nullable().optional(),
  })
  .nullable()
  .optional();

export const pipelineConfigSchema = z
  .object({
    inputs: inputsConfigSchema,
    design: designConfigSchema,
    rfdiffusion: rfdiffusionConfigSchema,
    proteinmpnn: proteinmpnnConfigSchema,
    alphafold: alphafoldConfigSchema,
    pre_filter: preFilterConfigSchema,
    validation: validationConfigSchema,
    refinement: refinementConfigSchema,
    allostery: allosteryConfigSchema,
    boltz2: boltz2ConfigSchema,
    md: mdConfigSchema,
    scoring_weights: scoringWeightsConfigSchema,
  })
  .superRefine((cfg, ctx) => {
    const res = validateContigsAgainstLength(
      cfg.rfdiffusion.contigs,
      cfg.design.min_length,
      cfg.design.max_length,
    );
    if (!res.ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: res.error,
        path: ["rfdiffusion", "contigs"],
      });
    }
  });

export type PipelineConfig = z.infer<typeof pipelineConfigSchema>;
export type CompositeScoringWeights = z.infer<typeof compositeScoringWeightsSchema>;
export type MDScoringWeights = z.infer<typeof mdScoringWeightsSchema>;

export const DEFAULT_COMPOSITE_WEIGHTS: CompositeScoringWeights = {
  plddt: 25.0,
  pocket_plddt: 15.0,
  iptm: 10.0,
  motif_rmsd: 12.0,
  rmsd: 8.0,
  hbond_density: 8.0,
  burial_or_dsasa: 7.0,
  hydrophobic_sasa: 5.0,
  ramachandran: 5.0,
  coil: 5.0,
  penalty_clash: 5.0,
  penalty_unpaired_cys: 10.0,
  penalty_liability: 5.0,
  penalty_buns: 2.0,
};

export const DEFAULT_MD_WEIGHTS: MDScoringWeights = {
  holo_lig_rmsd: 35.0,
  holo_prot_rmsd: 25.0,
  holo_photo_mean: 20.0,
  on_off_contrast: 20.0,
  penalty_clash: 8.0,
};

export const DEFAULT_PIPELINE_CONFIG: PipelineConfig = {
  inputs: {
    target: "inputs/targets/zn2+_1a1l_auto.pdb",
    ligand: "inputs/ligands/DFHBI-1T.sdf",
  },
  design: {
    n_variants: 4,
    min_length: 155,
    max_length: 190,
    pH: 7.4,
  },
  rfdiffusion: {
    backend: "boltzgen",
    fallback_to_rfdiffusion: true,
    boltzgen_steps: ["design", "inverse_folding"],
    boltzgen_3d_motif: true,
    boltzgen_lock_fluorophore: true,
    boltzgen_allosteric_distance: 6.8,
    boltzgen_oversample_factor: 2.0,
    boltzgen_max_designs: 96,
    boltzgen_max_r_over_rg: 0.85,
    boltzgen_min_solid_angle_pct: 88.0,
    boltzgen_min_metal_coord: 4,
    boltzgen_workers: 0,
    boltzgen_diffusion_batch_size: 0,
    model_weights: "weights/RFDiffusionAA_paper_weights.pt",
    num_steps: 50,
    noise_scale_ca: 1.0,
    noise_scale_frame: 1.0,
    contigs: "auto",
    hotspot_residues: [],
    auto_hotspots: true,
    bindcraft_chains: "A",
    num_workers: 0,
    use_cuda: true,
    seed: 42,
  },
  proteinmpnn: {
    model: "auto",
    model_weights: "weights/ProteinMPNN_v_48_020.pt",
    ligandmpnn_weights: "weights/ligandmpnn_v_32_010_25.pt",
    solublempnn_weights: "weights/solublempnn_v_48_020.pt",
    sampling_temp: 0.1,
    num_seq_per_target: 8,
    backbone_noise: 0.0,
    use_cuda: true,
    seed: 42,
    fix_motif: true,
    ligand_cutoff: 8.0,
    omit_aa: "C",
    use_side_chain_context: false,
    pack_side_chains: false,
  },
  alphafold: {
    backend: "chai-1",
    model_dir: "weights/chai-1/",
    num_trunk_recycles: 1,
    num_diffn_samples: 3,
    num_diffn_timesteps: 200,
    express_funnel: true,
    express_top_k: 8,
    express_diffn_samples: 1,
    express_diffn_timesteps: 60,
    express_min_plddt: 75.0,
    express_max_rmsd: 5.0,
    use_esm_embeddings: true,
    filter_native: true,
    top_k_per_scaffold: 0,
    use_cuda: true,
  },
  pre_filter: {
    enabled: true,
    max_liabilities: 1,
    check_n_glyco: false,
    filter_cysteines: true,
    min_net_charge: 0.8,
    avoid_neutral_pi: true,
    max_mpnn_score: 1.4,
    top_k_per_scaffold: 2,
    filter_native: true,
  },
  validation: {
    rmsd_threshold: 2.0,
    motif_rmsd_threshold: 1.5,
    plddt_threshold: 85.0,
    clash_vdw_cutoff: 0.6,
    max_clashes: 1,
    max_unpaired_cys: 0,
    max_hydrophobic_sasa_pct: 35.0,
    max_sap_score: 0.7,
    max_coil_pct: 45.0,
    max_ramachandran_outliers_pct: 2.0,
    min_hbond_density: 0.15,
    max_liabilities: 1,
    min_metal_coord: 2,
    max_target_reporter_dist_a: 10.5,
    min_holo_photophysics: 35.0,
    min_ligand_burial_pct: 85.0,
    min_allosteric_switch_for_pass: 20.0,
    min_delta_photophysics_for_pass: -5.0,
    biosensor_integrity_gate: true,
    require_boltz2_for_pass: true,
    require_allostery_for_pass: true,
    max_boltz2_metal_shift_a: 3.0,
    max_boltz2_ligand_shift_a: 4.0,
    min_boltz2_bind_prob: 0.45,
    max_md_holo_lig_rmsd_a: 4.0,
    max_md_holo_prot_rmsd_a: 3.5,
    min_md_stability_score_for_pass: 35.0,
    min_md_holo_photophysics: 30.0,
    unconstrained_verify_top_k: 3,
    top_solubility_api: 3,
  },
  refinement: {
    enabled: true,
    cycles: 1,
    top_k: 3,
    target_min_pass: 2,
    always_run: false,
    min_parent_plddt: 60.0,
    lock_plddt_threshold: 85.0,
    min_redesign_frac: 0.2,
    max_redesign_frac: 0.55,
    sampling_temp: 0.06,
    num_seq_per_parent: 8,
    top_k_per_scaffold: 2,
    unlock_weak_pocket: true,
    photophysics_pocket_bias: true,
    multistate_switch: true,
    target_min_switch: 35.0,
    switch_top_k: 2,
    switch_sampling_temp: 0.08,
    switch_top_k_per_scaffold: 2,
    differential_negative_design: true,
    negative_design_alpha_apo: 0.5,
    negative_design_beta_offtarget: 0.3,
    boltz2_maturation: true,
    maturation_cycles: 1,
    maturation_top_k: 2,
    maturation_sampling_temp: 0.35,
    maturation_num_seq_per_parent: 16,
    maturation_batch_per_parent: 10,
    maturation_promote_top_k: 3,
    maturation_photo_bias_strength: 0.9,
    maturation_target_bind_prob: 0.55,
    maturation_target_photo: 50.0,
    surface_soluble_polish: true,
    surface_polish_sap_threshold: 0.45,
  },
  allostery: {
    enabled: true,
    top_k: 3,
    include_all_passed: true,
    max_passed_eval: 8,
    check_apo: true,
    check_competitor: true,
    competitor: "auto",
    num_diffn_timesteps: 200,
  },
  boltz2: {
    enabled: true,
    check_apo: true,
    top_k: 5,
    include_all_passed: true,
    max_passed_eval: 12,
    workers: 0,
    recycling_steps: 3,
    sampling_steps: 100,
    diffusion_samples: 1,
    use_msa_server: false,
    boltz2_denovo_gray_zone: true,
    boltz_bin: "",
    cache_dir: "",
  },
  md: {
    enabled: true,
    top_k: 4,
    include_all_passed: true,
    max_eval: 6,
    workers: 0,
    md_ns: 0.4,
    temperature_k: 310.0,
    n_frames: 20,
    check_apo: true,
    deprotonate_fluorophore_phenolate: true,
    ecc_charge_scale: 0.75,
    explicit_solvent_enabled: false,
    explicit_solvent_top_k: 2,
    explicit_solvent_md_ns: 1.0,
    explicit_solvent_ionic_strength_m: 0.15,
    explicit_solvent_padding_nm: 1.0,
  },
  scoring_weights: null,
};

/** Merge partial config from backend YAML safely onto DEFAULT_PIPELINE_CONFIG. */
export function mergePipelineConfig(partial: Record<string, unknown> | undefined | null): PipelineConfig {
  const out = structuredClone(DEFAULT_PIPELINE_CONFIG) as Record<string, unknown>;
  if (!partial || typeof partial !== "object") return out as PipelineConfig;
  for (const [k, v] of Object.entries(partial)) {
    if (k === "scoring_weights") {
      out[k] = v ?? null;
      continue;
    }
    if (v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object") {
      out[k] = { ...(out[k] as Record<string, unknown>), ...(v as Record<string, unknown>) };
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out as PipelineConfig;
}
