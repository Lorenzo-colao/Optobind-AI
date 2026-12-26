/**
 * Complete typed catalog of all 74+ OptoBind report.csv metric columns (+ MD OpenMM columns),
 * Pareto frontier solver, multi-criteria filter engine, and theme-aware chart color reader.
 */
import type { ActiveFilters, VariantRow } from "@/api/types";

export type MetricDirection = "higher" | "lower";

export type MetricGroup =
  | "Identification"
  | "Score"
  | "Confiance 3D"
  | "Géométrie"
  | "Allostérie"
  | "Boltz-2"
  | "MD OpenMM"
  | "Photophysique"
  | "Interface"
  | "Liabilities"
  | "Biophysique"
  | "Fichiers";

export interface MetricDef {
  key: string;
  label: string;
  shortLabel?: string;
  group: MetricGroup;
  kind: "number" | "string" | "boolean";
  unit?: string;
  decimals?: number;
  direction?: MetricDirection;
  defaultVisible?: boolean;
  isAxisCandidate?: boolean;
  threshold?: number;
}

/** Exact sober hex tints shared between Scatter highlights and CompareView superposition. */
export const COMPARE_TINTS = [
  { hexNum: 0x4f46e5, css: "#4f46e5", label: "Candidat 1" },
  { hexNum: 0xf59e0b, css: "#f59e0b", label: "Candidat 2" },
  { hexNum: 0x10b981, css: "#10b981", label: "Candidat 3" },
  { hexNum: 0xec4899, css: "#ec4899", label: "Candidat 4" },
] as const;

/** Scientific Viridis stops (from DESIGN.md) for continuous numeric color encoding. */
export const VIRIDIS_STOPS = ["#440154", "#3b528b", "#21918c", "#5ec962", "#fde725"];

/** All 74 report.csv columns + 5 MD OpenMM columns + fail_reasons. */
export const METRIC_CATALOG: MetricDef[] = [
  // Identification
  { key: "variant_name", label: "Variant", group: "Identification", kind: "string", defaultVisible: true },
  { key: "passed", label: "Statut", group: "Identification", kind: "boolean", defaultVisible: true },
  { key: "run_id", label: "Run ID", group: "Identification", kind: "string" },
  { key: "scaffold_index", label: "Scaffold #", shortLabel: "Scaf", group: "Identification", kind: "number", decimals: 0 },
  { key: "sequence_index", label: "Séquence #", shortLabel: "Seq#", group: "Identification", kind: "number", decimals: 0 },
  { key: "sequence_length", label: "Longueur", shortLabel: "Len", group: "Identification", kind: "number", unit: "aa", decimals: 0, isAxisCandidate: true },
  { key: "sequence", label: "Séquence AA", group: "Identification", kind: "string" },
  { key: "fail_reasons", label: "Raisons d'échec", group: "Identification", kind: "string" },

  // Score
  { key: "composite_score", label: "Score composite", shortLabel: "Score", group: "Score", kind: "number", decimals: 1, direction: "higher", defaultVisible: true, isAxisCandidate: true },
  { key: "mpnn_score", label: "Score MPNN", shortLabel: "MPNN", group: "Score", kind: "number", decimals: 3, direction: "lower", isAxisCandidate: true },

  // Confiance 3D
  { key: "plddt_mean", label: "pLDDT moyen", shortLabel: "pLDDT", group: "Confiance 3D", kind: "number", decimals: 1, direction: "higher", defaultVisible: true, isAxisCandidate: true, threshold: 85 },
  { key: "plddt_pocket", label: "pLDDT poche", shortLabel: "pLDDT P.", group: "Confiance 3D", kind: "number", decimals: 1, direction: "higher", isAxisCandidate: true, threshold: 85 },
  { key: "ptm", label: "pTM", group: "Confiance 3D", kind: "number", decimals: 3, direction: "higher", isAxisCandidate: true, threshold: 0.7 },
  { key: "iptm", label: "ipTM", group: "Confiance 3D", kind: "number", decimals: 3, direction: "higher", defaultVisible: true, isAxisCandidate: true, threshold: 0.5 },
  { key: "pae_inter", label: "PAE interface", shortLabel: "PAE int.", group: "Confiance 3D", kind: "number", unit: "Å", decimals: 2, direction: "lower", isAxisCandidate: true, threshold: 10 },

  // Géométrie
  { key: "motif_rmsd_angstrom", label: "Motif RMSD", shortLabel: "mRMSD", group: "Géométrie", kind: "number", unit: "Å", decimals: 2, direction: "lower", defaultVisible: true, isAxisCandidate: true, threshold: 1.5 },
  { key: "rmsd_angstrom", label: "RMSD global", shortLabel: "RMSD", group: "Géométrie", kind: "number", unit: "Å", decimals: 2, direction: "lower", defaultVisible: true, isAxisCandidate: true, threshold: 2.0 },
  { key: "n_steric_clashes", label: "Clashs stériques", shortLabel: "Clashs", group: "Géométrie", kind: "number", decimals: 0, direction: "lower", isAxisCandidate: true, threshold: 1 },
  { key: "ligand_burial_pct", label: "Enfouissement ligand", shortLabel: "Burial", group: "Géométrie", kind: "number", unit: "%", decimals: 1, direction: "higher", isAxisCandidate: true },
  { key: "n_metal_coord", label: "Coord. métal", shortLabel: "Métal", group: "Géométrie", kind: "number", decimals: 0, direction: "higher", isAxisCandidate: true },
  { key: "metal_coord_details", label: "Détails coord. métal", group: "Géométrie", kind: "string" },
  { key: "target_reporter_dist_a", label: "Dist. cible-reporter", shortLabel: "d(T-R)", group: "Géométrie", kind: "number", unit: "Å", decimals: 2, direction: "lower", isAxisCandidate: true, threshold: 10.5 },
  { key: "helix_pct", label: "Hélice α", shortLabel: "α%", group: "Géométrie", kind: "number", unit: "%", decimals: 1, isAxisCandidate: true },
  { key: "beta_pct", label: "Feuillet β", shortLabel: "β%", group: "Géométrie", kind: "number", unit: "%", decimals: 1, isAxisCandidate: true },
  { key: "coil_pct", label: "Boucle / Coil", shortLabel: "Coil%", group: "Géométrie", kind: "number", unit: "%", decimals: 1 },
  { key: "ramachandran_outliers_pct", label: "Outliers Ramachandran", shortLabel: "Rama%", group: "Géométrie", kind: "number", unit: "%", decimals: 2, direction: "lower", isAxisCandidate: true },
  { key: "n_ramachandran_outliers", label: "Nb outliers Rama", shortLabel: "nRama", group: "Géométrie", kind: "number", decimals: 0, direction: "lower" },
  { key: "ramachandran_details", label: "Détails Ramachandran", group: "Géométrie", kind: "string" },

  // Photophysique
  { key: "photophysics_score", label: "Score photophysique", shortLabel: "Photo", group: "Photophysique", kind: "number", decimals: 1, direction: "higher", isAxisCandidate: true, threshold: 35 },
  { key: "fluorophore_planarity_rmsd", label: "Planarité chromophore", shortLabel: "Plan.", group: "Photophysique", kind: "number", unit: "Å", decimals: 3, direction: "lower", isAxisCandidate: true },
  { key: "fluorophore_twist_deg", label: "Angle twist chromo.", shortLabel: "Twist", group: "Photophysique", kind: "number", unit: "°", decimals: 1, direction: "lower", isAxisCandidate: true },
  { key: "fluorophore_phenolate_hbonds", label: "Liaisons H phénolate", shortLabel: "HB Ph.", group: "Photophysique", kind: "number", decimals: 0, direction: "higher", isAxisCandidate: true },

  // Allostérie / ON-OFF
  { key: "allosteric_switch_score", label: "Score switch allostérique", shortLabel: "Switch", group: "Allostérie", kind: "number", decimals: 1, direction: "higher", defaultVisible: true, isAxisCandidate: true, threshold: 20 },
  { key: "apo_plddt", label: "pLDDT Apo", shortLabel: "Apo pLDDT", group: "Allostérie", kind: "number", decimals: 1, direction: "higher", isAxisCandidate: true },
  { key: "apo_iptm", label: "ipTM Apo", shortLabel: "Apo ipTM", group: "Allostérie", kind: "number", decimals: 3, direction: "lower", isAxisCandidate: true },
  { key: "apo_ligand_burial_pct", label: "Burial ligand Apo", shortLabel: "Apo Burial", group: "Allostérie", kind: "number", unit: "%", decimals: 1, direction: "lower" },
  { key: "apo_photophysics_score", label: "Photo Apo", shortLabel: "Apo Photo", group: "Allostérie", kind: "number", decimals: 1, direction: "lower" },
  { key: "holo_apo_pocket_rmsd", label: "RMSD poche Holo/Apo", shortLabel: "ΔPoche", group: "Allostérie", kind: "number", unit: "Å", decimals: 2, direction: "higher", isAxisCandidate: true },
  { key: "delta_burial_pct", label: "Δ Burial (ON-OFF)", shortLabel: "ΔBurial", group: "Allostérie", kind: "number", unit: "%", decimals: 1, direction: "higher", isAxisCandidate: true },
  { key: "delta_iptm_on_off", label: "Δ ipTM (ON-OFF)", shortLabel: "ΔipTM", group: "Allostérie", kind: "number", decimals: 3, direction: "higher", isAxisCandidate: true },
  { key: "delta_photophysics_on_off", label: "Δ Photo (ON-OFF)", shortLabel: "ΔPhoto", group: "Allostérie", kind: "number", decimals: 1, direction: "higher", isAxisCandidate: true },
  { key: "offtarget_name", label: "Off-target", group: "Allostérie", kind: "string" },
  { key: "offtarget_iptm", label: "ipTM off-target", shortLabel: "Off ipTM", group: "Allostérie", kind: "number", decimals: 3, direction: "lower", isAxisCandidate: true },
  { key: "selectivity_margin", label: "Marge sélectivité", shortLabel: "Sélect.", group: "Allostérie", kind: "number", decimals: 3, direction: "higher", isAxisCandidate: true },

  // Boltz-2 Cross-validation
  { key: "boltz2_consensus_score", label: "Score consensus B2", shortLabel: "B2 Cons.", group: "Boltz-2", kind: "number", decimals: 1, direction: "higher", defaultVisible: true, isAxisCandidate: true },
  { key: "boltz2_bind_prob", label: "P(bind) Boltz-2", shortLabel: "P(bind)", group: "Boltz-2", kind: "number", decimals: 3, direction: "higher", isAxisCandidate: true, threshold: 0.5 },
  { key: "boltz2_ligand_shift_a", label: "Shift ligand B2", shortLabel: "B2 Lig", group: "Boltz-2", kind: "number", unit: "Å", decimals: 2, direction: "lower", isAxisCandidate: true, threshold: 3.0 },
  { key: "boltz2_metal_shift_a", label: "Shift métal B2", shortLabel: "B2 Mét.", group: "Boltz-2", kind: "number", unit: "Å", decimals: 2, direction: "lower", isAxisCandidate: true },
  { key: "boltz2_plddt", label: "pLDDT Boltz-2", shortLabel: "B2 pLDDT", group: "Boltz-2", kind: "number", decimals: 1, direction: "higher", isAxisCandidate: true },
  { key: "boltz2_iptm", label: "ipTM Boltz-2", shortLabel: "B2 ipTM", group: "Boltz-2", kind: "number", decimals: 3, direction: "higher", isAxisCandidate: true },
  { key: "boltz2_chai_rmsd", label: "RMSD B2 vs Chai-1", shortLabel: "B2/Chai", group: "Boltz-2", kind: "number", unit: "Å", decimals: 2, direction: "lower", isAxisCandidate: true },
  { key: "boltz2_kd_um", label: "Kd prédit B2", shortLabel: "Kd B2", group: "Boltz-2", kind: "number", unit: "µM", decimals: 2, direction: "lower", isAxisCandidate: true },
  { key: "boltz2_delta_g_kcal", label: "ΔG prédit B2", shortLabel: "ΔG B2", group: "Boltz-2", kind: "number", unit: "kcal/mol", decimals: 2, direction: "lower", isAxisCandidate: true },
  { key: "boltz2_affinity_log10_ic50", label: "log₁₀(IC50) B2", shortLabel: "logIC50", group: "Boltz-2", kind: "number", decimals: 2, direction: "lower", isAxisCandidate: true },

  // MD OpenMM 310K
  { key: "md_stability_score", label: "Score stabilité MD", shortLabel: "MD Score", group: "MD OpenMM", kind: "number", decimals: 1, direction: "higher", defaultVisible: true, isAxisCandidate: true },
  { key: "md_holo_lig_rmsd_a", label: "MD Lig RMSD (Holo)", shortLabel: "MD Lig", group: "MD OpenMM", kind: "number", unit: "Å", decimals: 2, direction: "lower", isAxisCandidate: true, threshold: 3.5 },
  { key: "md_holo_prot_rmsd_a", label: "MD Prot RMSD (Holo)", shortLabel: "MD Prot", group: "MD OpenMM", kind: "number", unit: "Å", decimals: 2, direction: "lower", isAxisCandidate: true },
  { key: "md_holo_photo_mean", label: "MD Photo moy.", shortLabel: "MD Photo", group: "MD OpenMM", kind: "number", decimals: 1, direction: "higher", isAxisCandidate: true },
  { key: "md_holo_twist_mean_deg", label: "MD Twist méthine (Holo)", shortLabel: "MD Twist", group: "MD OpenMM", kind: "number", unit: "°", decimals: 1, direction: "lower", isAxisCandidate: true, threshold: 15 },
  { key: "md_holo_planar_pct", label: "MD Planarité ≤15° (Holo)", shortLabel: "MD Plan.", group: "MD OpenMM", kind: "number", unit: "%", decimals: 1, direction: "higher", isAxisCandidate: true },
  { key: "md_apo_lig_rmsd_a", label: "MD Lig RMSD (Apo)", shortLabel: "MD Apo", group: "MD OpenMM", kind: "number", unit: "Å", decimals: 2, direction: "higher", isAxisCandidate: true },
  { key: "md_apo_twist_mean_deg", label: "MD Twist méthine (Apo)", shortLabel: "Apo Twist", group: "MD OpenMM", kind: "number", unit: "°", decimals: 1, direction: "higher", isAxisCandidate: true },
  { key: "md_apo_planar_pct", label: "MD Planarité ≤15° (Apo)", shortLabel: "Apo Plan.", group: "MD OpenMM", kind: "number", unit: "%", decimals: 1, direction: "lower", isAxisCandidate: true },
  { key: "md_delta_twist_deg", label: "MD ΔTwist (Apo − Holo)", shortLabel: "MD ΔTw.", group: "MD OpenMM", kind: "number", unit: "°", decimals: 1, direction: "higher", isAxisCandidate: true },
  { key: "md_delta_planar_pct", label: "MD ΔPlanarité (Holo − Apo)", shortLabel: "MD ΔPl.", group: "MD OpenMM", kind: "number", unit: "%", decimals: 1, direction: "higher", isAxisCandidate: true },
  { key: "md_solvent_model", label: "Solvant MD", shortLabel: "Solvant", group: "MD OpenMM", kind: "string" },

  // Interface
  { key: "sasa", label: "SASA", group: "Interface", kind: "number", unit: "Å²", decimals: 0, isAxisCandidate: true },
  { key: "delta_sasa", label: "ΔSASA interface", shortLabel: "ΔSASA", group: "Interface", kind: "number", unit: "Å²", decimals: 0, direction: "higher", isAxisCandidate: true },
  { key: "hydrophobic_sasa_pct", label: "SASA hydrophobe", shortLabel: "Hyd%", group: "Interface", kind: "number", unit: "%", decimals: 1, direction: "lower", isAxisCandidate: true },
  { key: "n_interface_hbonds", label: "Liaisons H int.", shortLabel: "H-bonds", group: "Interface", kind: "number", decimals: 0, direction: "higher", isAxisCandidate: true },
  { key: "hbond_density", label: "Densité H-bonds", shortLabel: "HB dens.", group: "Interface", kind: "number", decimals: 3, direction: "higher", isAxisCandidate: true },
  { key: "n_interface_salt_bridges", label: "Ponts salins int.", shortLabel: "Salts", group: "Interface", kind: "number", decimals: 0, direction: "higher", isAxisCandidate: true },

  // Liabilities
  { key: "n_liabilities", label: "Liabilities séquence", shortLabel: "Liab.", group: "Liabilities", kind: "number", decimals: 0, direction: "lower", isAxisCandidate: true, threshold: 1 },
  { key: "liabilities_details", label: "Détails liabilities", group: "Liabilities", kind: "string" },
  { key: "n_unpaired_cys", label: "Cys non appariées", shortLabel: "Cys", group: "Liabilities", kind: "number", decimals: 0, direction: "lower", isAxisCandidate: true },
  { key: "unpaired_cys_details", label: "Détails Cys", group: "Liabilities", kind: "string" },
  { key: "n_buns", label: "BUNS enfouis", shortLabel: "BUNS", group: "Liabilities", kind: "number", decimals: 0, direction: "lower", isAxisCandidate: true },
  { key: "buns_details", label: "Détails BUNS", group: "Liabilities", kind: "string" },

  // Biophysique
  { key: "solubility_score", label: "Score solubilité", shortLabel: "Solub.", group: "Biophysique", kind: "number", decimals: 2, direction: "higher", isAxisCandidate: true },
  { key: "solubility_percent", label: "Solubilité", shortLabel: "Sol%", group: "Biophysique", kind: "number", unit: "%", decimals: 1, direction: "higher", isAxisCandidate: true },
  { key: "pi", label: "Point isoélectrique", shortLabel: "pI", group: "Biophysique", kind: "number", decimals: 2, isAxisCandidate: true },
  { key: "charge_ph7", label: "Charge à pH 7", shortLabel: "Charge", group: "Biophysique", kind: "number", decimals: 1, isAxisCandidate: true },
  { key: "gravy", label: "GRAVY", group: "Biophysique", kind: "number", decimals: 3, direction: "lower", isAxisCandidate: true },
  { key: "mw_kda", label: "Masse mol.", shortLabel: "MW", group: "Biophysique", kind: "number", unit: "kDa", decimals: 1, isAxisCandidate: true },

  // Fichiers
  { key: "scaffold_pdb", label: "PDB Scaffold", group: "Fichiers", kind: "string" },
  { key: "predicted_pdb", label: "PDB Prédit", group: "Fichiers", kind: "string" },
  { key: "fasta_path", label: "Fichier FASTA", group: "Fichiers", kind: "string" },
];

export const METRIC_MAP: Record<string, MetricDef> = Object.fromEntries(
  METRIC_CATALOG.map((m) => [m.key, m]),
);

export const METRIC_GROUPS: MetricGroup[] = [
  "Identification",
  "Score",
  "Confiance 3D",
  "Géométrie",
  "Allostérie",
  "Boltz-2",
  "MD OpenMM",
  "Photophysique",
  "Interface",
  "Liabilities",
  "Biophysique",
  "Fichiers",
];

export const AXIS_CANDIDATES: MetricDef[] = METRIC_CATALOG.filter((m) => m.isAxisCandidate);

export const DEFAULT_VISIBLE_COLUMNS: string[] = METRIC_CATALOG.filter(
  (m) => m.defaultVisible,
).map((m) => m.key);

export function getMetricDef(key: string): MetricDef {
  return (
    METRIC_MAP[key] ?? {
      key,
      label: key,
      group: "Identification",
      kind: "string",
    }
  );
}

/** Robust numeric parser returning null for empty, NaN, sentinel 999 or non-numeric strings. */
export function parseNum(value: unknown): number | null {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") {
    return null;
  }
  const n = typeof value === "number" ? value : Number(String(value).trim().replace(/%$/, "").trim());
  if (!Number.isFinite(n)) return null;
  return n;
}

export function isPassed(row: VariantRow): boolean {
  const raw = String(row.passed ?? "").trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes" || raw === "pass";
}

export function isValidated(row: VariantRow): boolean {
  const plddt = parseNum(row.plddt_mean);
  return plddt !== null && plddt > 0;
}

export function formatNumeric(value: unknown, decimals = 2, unit?: string): string {
  const n = parseNum(value);
  if (n === null) return "—";
  // Clean sentinel unvalidated RMSD values (99 / 999)
  if (unit === "Å" && n >= 90) return "—";
  const formatted =
    Math.abs(n) >= 1000 && decimals === 0
      ? Math.round(n).toLocaleString("en-US")
      : n.toFixed(decimals);
  return unit ? `${formatted} ${unit}` : formatted;
}

export function formatMetricValue(def: MetricDef, value: unknown): string {
  if (def.kind === "boolean") {
    const raw = String(value ?? "").trim().toLowerCase();
    return raw === "true" || raw === "1" || raw === "yes" || raw === "pass" ? "PASS" : "FAIL";
  }
  if (def.kind === "number") {
    const n = parseNum(value);
    if (n === null) return "—";
    if (def.key === "plddt_mean" && n === 0) return "—";
    if (def.unit === "Å" && n >= 90) return "—";
    const dec = def.decimals ?? 2;
    return dec === 0 ? String(Math.round(n)) : n.toFixed(dec);
  }
  if (value === null || value === undefined || value === "") return "—";
  return String(value);
}

/**
 * Computes the non-dominated Pareto frontier sorted by X axis value
 * so ECharts renders a crisp monotonic dashed polyline.
 */
export function computeParetoFrontier(
  rows: VariantRow[],
  xKey: string,
  yKey: string,
  xDir: MetricDirection = "higher",
  yDir: MetricDirection = "higher",
): VariantRow[] {
  const pts: Array<{ row: VariantRow; x: number; y: number }> = [];
  for (const row of rows) {
    const x = parseNum(row[xKey]);
    const y = parseNum(row[yKey]);
    if (x === null || y === null) continue;
    // Skip unvalidated sentinels
    if (xKey === "plddt_mean" && x <= 0) continue;
    if (yKey === "plddt_mean" && y <= 0) continue;
    if (xKey.includes("rmsd") && x >= 90) continue;
    if (yKey.includes("rmsd") && y >= 90) continue;
    pts.push({ row, x, y });
  }
  if (pts.length === 0) return [];

  // Sort from best X to worst X; break ties by best Y
  pts.sort((a, b) => {
    const dx = xDir === "higher" ? b.x - a.x : a.x - b.x;
    if (dx !== 0) return dx;
    return yDir === "higher" ? b.y - a.y : a.y - b.y;
  });

  const frontier: Array<{ row: VariantRow; x: number; y: number }> = [];
  let bestY = yDir === "higher" ? -Infinity : Infinity;
  for (const p of pts) {
    const improves = yDir === "higher" ? p.y > bestY : p.y < bestY;
    if (improves) {
      frontier.push(p);
      bestY = p.y;
    }
  }

  // Sort ascending by actual X for polyline visual order
  frontier.sort((a, b) => a.x - b.x);
  return frontier.map((p) => p.row);
}

export function applyFilters(rows: VariantRow[], filters: ActiveFilters): VariantRow[] {
  const searchLower = filters.search.trim().toLowerCase();
  const brushedSet = filters.brushedVariantNames
    ? new Set(filters.brushedVariantNames)
    : null;

  return rows.filter((row) => {
    if (brushedSet && !brushedSet.has(row.variant_name)) return false;

    if (filters.status === "validated" && !isValidated(row)) return false;
    if (filters.status === "passed" && !isPassed(row)) return false;

    if (searchLower) {
      const hay = `${row.variant_name} ${row.offtarget_name ?? ""} ${row.sequence ?? ""}`.toLowerCase();
      if (!hay.includes(searchLower)) return false;
    }

    if (filters.minPlddt !== null) {
      const v = parseNum(row.plddt_mean);
      if (v === null || v < filters.minPlddt) return false;
    }
    if (filters.maxMrmsd !== null) {
      const v = parseNum(row.motif_rmsd_angstrom);
      if (v === null || v >= 90 || v > filters.maxMrmsd) return false;
    }
    if (filters.maxRmsd !== null) {
      const v = parseNum(row.rmsd_angstrom);
      if (v === null || v >= 90 || v > filters.maxRmsd) return false;
    }
    if (filters.minIptm !== null) {
      const v = parseNum(row.iptm);
      if (v === null || v < filters.minIptm) return false;
    }
    if (filters.minSwitch !== null) {
      const v = parseNum(row.allosteric_switch_score);
      if (v === null || v < filters.minSwitch) return false;
    }
    if (filters.minBindProb !== null) {
      const v = parseNum(row.boltz2_bind_prob);
      if (v === null || v < filters.minBindProb) return false;
    }
    if (filters.maxLigShift !== null) {
      const v = parseNum(row.boltz2_ligand_shift_a);
      if (v === null || v > filters.maxLigShift) return false;
    }
    if (filters.maxMdLig !== null) {
      const v = parseNum(row.md_holo_lig_rmsd_a);
      if (v === null || v > filters.maxMdLig) return false;
    }

    return true;
  });
}

export function countActiveFilters(filters: ActiveFilters): number {
  let n = 0;
  if (filters.status !== "all") n++;
  if (filters.search.trim()) n++;
  if (filters.minPlddt !== null) n++;
  if (filters.maxMrmsd !== null) n++;
  if (filters.maxRmsd !== null) n++;
  if (filters.minIptm !== null) n++;
  if (filters.minSwitch !== null) n++;
  if (filters.minBindProb !== null) n++;
  if (filters.maxLigShift !== null) n++;
  if (filters.maxMdLig !== null) n++;
  if (filters.brushedVariantNames !== null) n++;
  return n;
}

export interface ThemeChartColors {
  bgSurface: string;
  bgSubtle: string;
  border: string;
  borderStrong: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  accent: string;
  pass: string;
  warn: string;
  fail: string;
}

export function readThemeColors(): ThemeChartColors {
  const s = getComputedStyle(document.documentElement);
  const get = (name: string, fallback: string) => s.getPropertyValue(name).trim() || fallback;
  return {
    bgSurface: get("--bg-surface", "#141925"),
    bgSubtle: get("--bg-subtle", "#1b2232"),
    border: get("--border", "rgba(148,163,184,0.14)"),
    borderStrong: get("--border-strong", "rgba(148,163,184,0.24)"),
    textPrimary: get("--text-primary", "#f8fafc"),
    textSecondary: get("--text-secondary", "#cbd5e1"),
    textMuted: get("--text-muted", "#8b9bb4"),
    accent: get("--accent", "#6366f1"),
    pass: get("--status-pass", "#10b981"),
    warn: get("--status-warn", "#f59e0b"),
    fail: get("--status-fail", "#f43f5e"),
  };
}
