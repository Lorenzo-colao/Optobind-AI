import type { PipelineConfig, StageId } from "@/schemas/pipelineConfig";

export type AppView = "overview" | "builder" | "pipeline" | "live-run" | "analytics" | "compare";
export type ThemeMode = "dark" | "light";
export type DensityMode = "comfort" | "compact";
export type ExecMode = "colab" | "local_wsl" | "dry_run";
export type StructureKind = "predicted" | "boltz2" | "apo" | "md_holo" | "md_apo" | "scaffold";
export type LogLevel = "INFO" | "WARN" | "ERROR" | "DEBUG";

export interface TargetFileInfo {
  name: string;
  path: string;
  n_residues: number;
  embedded_contigs?: string | null;
  size_kb: number;
  mtime?: number;
}

export interface RecentSourceInfo {
  code: string;
  name: string;
  path: string;
  source_kind: "rcsb" | "uniprot";
  size_kb: number;
  mtime?: number;
}

export interface LigandFileInfo {
  name: string;
  path: string;
  size_kb: number;
  kind?: "sdf" | "motif_pdb";
  mtime?: number;
}

export interface ColabHealth {
  connected: boolean;
  url: string;
  latency_ms?: number;
  status?: string;
  gpu_available?: boolean;
  gpu_name?: string;
  vram_total_mb?: number;
  vram_free_mb?: number;
  driver?: string;
  git_commit?: string;
  active_job_id?: string | null;
  weights?: Record<string, boolean>;
  error?: string;
}

export interface WorkspaceInfo {
  targets: TargetFileInfo[];
  recent_sources?: RecentSourceInfo[];
  ligands: LigandFileInfo[];
  default_config: Record<string, unknown>;
  colab: ColabHealth;
  platform: string;
}

export interface RunSummary {
  run_id: string;
  origin: string;
  timestamp: number;
  n_total: number;
  n_validated: number;
  n_passed: number;
  best_plddt: number;
  best_score: number;
  target_name?: string | null;
  ligand_name?: string | null;
  run_kind?: "de_novo" | "lead_opt";
}

/** Exact 74-column report.csv representation (+ backend convenience flags). */
export interface VariantRow {
  run_id: string;
  variant_name: string;
  scaffold_index: string | number;
  sequence_index: string | number;
  sequence_length: string | number;
  mpnn_score: string | number;
  pi: string | number;
  charge_ph7: string | number;
  gravy: string | number;
  mw_kda: string | number;
  solubility_score: string;
  solubility_percent: string;
  plddt_mean: string;
  plddt_pocket: string;
  ptm: string;
  iptm: string;
  pae_inter: string;
  sasa: string;
  delta_sasa: string;
  hydrophobic_sasa_pct: string;
  n_interface_hbonds: string;
  hbond_density: string;
  n_interface_salt_bridges: string;
  n_unpaired_cys: string;
  unpaired_cys_details: string;
  n_liabilities: string;
  liabilities_details: string;
  n_buns: string;
  buns_details: string;
  fluorophore_planarity_rmsd: string;
  fluorophore_twist_deg: string;
  fluorophore_phenolate_hbonds: string;
  photophysics_score: string;
  helix_pct: string;
  beta_pct: string;
  coil_pct: string;
  ramachandran_outliers_pct: string;
  n_ramachandran_outliers: string;
  ramachandran_details: string;
  rmsd_angstrom: string;
  motif_rmsd_angstrom: string;
  n_steric_clashes: string;
  ligand_burial_pct: string;
  n_metal_coord: string;
  metal_coord_details: string;
  target_reporter_dist_a: string;
  apo_plddt: string;
  apo_iptm: string;
  apo_ligand_burial_pct: string;
  apo_photophysics_score: string;
  holo_apo_pocket_rmsd: string;
  delta_burial_pct: string;
  delta_iptm_on_off: string;
  delta_photophysics_on_off: string;
  offtarget_name: string;
  offtarget_iptm: string;
  selectivity_margin: string;
  allosteric_switch_score: string;
  boltz2_plddt: string;
  boltz2_iptm: string;
  boltz2_chai_rmsd: string;
  boltz2_ligand_shift_a: string;
  boltz2_metal_shift_a: string;
  boltz2_bind_prob: string;
  boltz2_affinity_log10_ic50: string;
  boltz2_delta_g_kcal: string;
  boltz2_kd_um: string;
  boltz2_consensus_score: string;
  boltz2_apo_bind_prob?: string;
  boltz2_apo_delta_g_kcal?: string;
  boltz2_apo_kd_um?: string;
  boltz2_delta_bind_prob?: string;
  boltz2_delta_delta_g_kcal?: string;
  boltz2_kd_ratio_apo_holo?: string;
  composite_score: string;
  passed: string;
  sequence: string;
  scaffold_pdb: string;
  predicted_pdb: string;
  fasta_path: string;
  // Optional MD fields (may come from md_validation.csv / backend enrichment)
  md_holo_prot_rmsd_a?: string;
  md_holo_lig_rmsd_a?: string;
  md_holo_photo_mean?: string;
  md_holo_twist_mean_deg?: string;
  md_holo_twist_std_deg?: string;
  md_holo_planar_pct?: string;
  md_apo_lig_rmsd_a?: string;
  md_apo_twist_mean_deg?: string;
  md_apo_planar_pct?: string;
  md_delta_twist_deg?: string;
  md_delta_planar_pct?: string;
  md_solvent_model?: string;
  md_stability_score?: string;
  fail_reasons?: string;
  has_predicted_pdb?: boolean;
  has_scaffold_pdb?: boolean;
  [key: string]: string | number | boolean | undefined;
}

export interface RunDetail {
  summary: RunSummary;
  variants: VariantRow[];
  config: Record<string, unknown>;
}

export interface StructurePayload {
  variant_name: string;
  kind: StructureKind;
  filename: string;
  format: "pdb" | "cif";
  pdb_text: string;
  aligned_to?: string | null;
  ca_rmsd_a?: number | null;
  metal_coordination?: Record<string, unknown>;
  cysteines?: Record<string, unknown>;
}

export interface VariantDiagnostics {
  variant_name: string;
  sequence: string;
  sequence_length: number;
  per_residue_plddt: number[];
  pae_matrix: number[][] | null;
  pae_stride?: number;
  available_structures: StructureKind[];
  motif_positions: number[];
  pocket_positions: number[];
  liability_positions: number[];
  md_metrics?: {
    holo_prot_rmsd_a: number | null;
    holo_lig_rmsd_a: number | null;
    holo_photo_mean: number | null;
    apo_lig_rmsd_a: number | null;
    stability_score: number | null;
    md_holo_twist_mean_deg?: string | number | null;
    md_holo_planar_pct?: string | number | null;
    md_apo_twist_mean_deg?: string | number | null;
    md_apo_planar_pct?: string | number | null;
    md_delta_twist_deg?: string | number | null;
    md_delta_planar_pct?: string | number | null;
    md_solvent_model?: string | null;
  };
  md_trajectory?: {
    holo?: {
      solvent_model?: string;
      md_ns?: number;
      frames?: Array<{
        frame: number;
        time_ns: number;
        prot_rmsd_a: number | null;
        lig_rmsd_a: number | null;
        methine_twist_deg: number | null;
        photo_score: number | null;
      }>;
    } | null;
    apo?: {
      solvent_model?: string;
      md_ns?: number;
      frames?: Array<{
        frame: number;
        time_ns: number;
        prot_rmsd_a: number | null;
        lig_rmsd_a: number | null;
        methine_twist_deg: number | null;
        photo_score: number | null;
      }>;
    } | null;
  } | null;
}

export interface LogEntry {
  index: number;
  timestamp: string;
  level: LogLevel;
  message: string;
}

export interface JobStatus {
  run_id: string;
  mode: ExecMode | "mock";
  status: "queued" | "starting" | "running" | "completed" | "failed" | "cancelled";
  stage: StageId | "initializing" | "completed" | "failed" | "cancelled";
  progress_pct: number;
  elapsed_sec: number;
  eta_sec?: number | null;
  logs: string[];
  next_offset: number;
  gpu_name?: string;
  vram_used_mb?: number;
  vram_total_mb?: number;
  target?: string | null;
  ligand?: string | null;
  config?: Record<string, unknown> | null;
  is_reconstructed?: boolean;
  run_kind?: "de_novo" | "lead_opt" | "skip_validation";
  lead_opt_parent?: string | null;
  skip_validation?: boolean;
}

export interface PresetItem {
  id: string;
  name: string;
  description: string;
  source: "builtin" | "user";
  updated_at?: string;
  config: PipelineConfig;
}

export interface ActiveFilters {
  status: "all" | "validated" | "passed";
  search: string;
  minPlddt: number | null;
  maxMrmsd: number | null;
  maxRmsd: number | null;
  minIptm: number | null;
  minSwitch: number | null;
  minBindProb: number | null;
  maxLigShift: number | null;
  maxMdLig: number | null;
  brushedVariantNames: string[] | null;
}

export interface DnaOptimizeResult {
  host: string;
  dna_sequence: string;
  dna_length_bp: number;
  gc_percent: number;
  cai?: number;
  fasta: string;
  removed_sites?: string[];
}

export interface PdbInspectCoordResidue {
  chain: string;
  res_seq: number;
  res_name: string;
  donor_atom: string;
  distance_angstrom: number;
}

export interface PdbInspectMetal {
  id: string;
  element: string;
  res_name?: string;
  chain: string;
  res_seq?: number;
  resseq?: number;
  n_coordinating?: number;
  count?: number;
  geometry?: string;
  mean_angle_deg?: number;
  coordinating_residues?: PdbInspectCoordResidue[];
}

export interface PdbInspectLigand {
  id: string;
  res_name?: string;
  resname?: string;
  chain: string;
  res_seq?: number;
  resseq?: number;
  n_heavy_atoms?: number;
  n_atoms?: number;
  n_pocket_residues?: number;
  pocket_residues?: string[];
}

export interface PdbInspectChain {
  id?: string;
  chain?: string;
  n_residues: number;
  residue_range?: string;
  range?: string;
  sequence_preview?: string;
}

export interface PdbInspectResult {
  resolved_pdb: string;
  pdb_text: string;
  chains?: PdbInspectChain[];
  metals?: PdbInspectMetal[];
  ligands?: PdbInspectLigand[];
  [key: string]: unknown;
}

export interface PdbBuildResult {
  output_pdb: string;
  ligand_sdf: string | null;
  pdb_text: string;
  contigs: string;
  gaps?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

export class ApiError extends Error {
  status: number;
  technicalDetail: string;

  constructor(message: string, status = 500, technicalDetail = "") {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.technicalDetail = technicalDetail;
  }
}

export type ExportFormat = "fasta" | "csv" | "json" | "pdb_zip";

export interface Benchmark6cziResponse {
  pdb_id: string;
  name: string;
  source_file: string;
  citation: string;
  measured: {
    ligand_burial_pct: number;
    solid_angle_pct: number;
    pocket_contacts: number;
    photophysics_score: number | null;
    planarity_rmsd: number | null;
    methine_twist_deg: number | null;
    n_phenolate_hbonds: number;
    n_safe_pi_stack: number;
    two_sided_clamp: boolean;
    cage_density: number | null;
  };
  experimental: {
    kd_um: number;
    quantum_yield: number;
    fold_activation: number;
    ligand: string;
  };
}

export interface OptimizeCandidateOptions {
  cycles: number;
  num_seq_per_parent: number;
  sampling_temp: number;
  run_md: boolean;
  check_boltz2_apo: boolean;
  exec_mode?: ExecMode;
}
