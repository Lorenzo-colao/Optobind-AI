import type { FieldPath } from "react-hook-form";
import type {
  CompositeScoringWeights,
  MDScoringWeights,
  PipelineConfig,
  StageId,
} from "@/schemas/pipelineConfig";

export type FieldControlKind =
  | "number"
  | "integer"
  | "boolean"
  | "select"
  | "text"
  | "tags"
  | "targetSelect"
  | "ligandSelect";

export interface SelectOption {
  value: string;
  label: string;
}

export interface ParameterFieldDef {
  path: FieldPath<PipelineConfig>;
  stage: StageId;
  group: string;
  label: string;
  description: string;
  kind: FieldControlKind;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  options?: SelectOption[];
  placeholder?: string;
  advanced?: boolean;
}

export interface WeightFieldDef<K extends string> {
  key: K;
  label: string;
  description: string;
  max: number;
  step: number;
  penalty?: boolean;
}

export const COMPOSITE_WEIGHT_FIELDS: Array<WeightFieldDef<keyof CompositeScoringWeights>> = [
  { key: "plddt", label: "pLDDT global", description: "Poids de la confiance structurale globale Chai-1.", max: 100, step: 0.5 },
  { key: "pocket_plddt", label: "pLDDT poche", description: "Poids de la confiance locale autour du ligand et du métal.", max: 100, step: 0.5 },
  { key: "iptm", label: "ipTM interface", description: "Poids de la qualité d'interface protéine–ligand.", max: 100, step: 0.5 },
  { key: "motif_rmsd", label: "RMSD motif", description: "Poids de la fidélité géométrique des résidus verrouillés.", max: 100, step: 0.5 },
  { key: "rmsd", label: "RMSD global", description: "Poids de la fidélité squelette Cα globale.", max: 100, step: 0.5 },
  { key: "hbond_density", label: "Densité liaisons H", description: "Poids des liaisons hydrogène normalisées à ΔSASA.", max: 100, step: 0.5 },
  { key: "burial_or_dsasa", label: "Enfouissement / ΔSASA", description: "Poids de la séquestration du ligand dans la cavité.", max: 100, step: 0.5 },
  { key: "hydrophobic_sasa", label: "SASA hydrophobe", description: "Poids de la solubilité de surface (faible patch apolaire).", max: 100, step: 0.5 },
  { key: "ramachandran", label: "Ramachandran", description: "Poids de la qualité des angles dièdres φ/ψ.", max: 100, step: 0.5 },
  { key: "coil", label: "Fraction boucles (coil)", description: "Poids pénalisant le désordre structural excessif.", max: 100, step: 0.5 },
  { key: "penalty_clash", label: "Pénalité clash", description: "Points retirés par clash stérique sévère.", max: 50, step: 0.5, penalty: true },
  { key: "penalty_unpaired_cys", label: "Pénalité Cys orpheline", description: "Points retirés par cystéine non appariée.", max: 50, step: 0.5, penalty: true },
  { key: "penalty_liability", label: "Pénalité liability", description: "Points retirés par motif chimique instable (NG/DG/DP).", max: 50, step: 0.5, penalty: true },
  { key: "penalty_buns", label: "Pénalité BUNS", description: "Points retirés par liaison polaire enfouie non satisfaite.", max: 20, step: 0.5, penalty: true },
];

export const MD_WEIGHT_FIELDS: Array<WeightFieldDef<keyof MDScoringWeights>> = [
  { key: "holo_lig_rmsd", label: "RMSD ligand Holo", description: "Stabilité positionnelle du fluorophore en MD Holo 310 K.", max: 100, step: 0.5 },
  { key: "holo_prot_rmsd", label: "RMSD protéine Holo", description: "Stabilité globale Cα du complexe Holo en dynamique.", max: 100, step: 0.5 },
  { key: "holo_photo_mean", label: "Photophysique Holo moyenne", description: "Maintien de la planarité/étau stérique du chromophore.", max: 100, step: 0.5 },
  { key: "on_off_contrast", label: "Contraste ON/OFF dynamique", description: "Écart de stabilité Holo vs Apo mesuré par OpenMM.", max: 100, step: 0.5 },
  { key: "penalty_clash", label: "Pénalité clash MD", description: "Points retirés en cas de clash résiduel après relaxation.", max: 50, step: 0.5, penalty: true },
];

/** Exact toggle mapping for optional stages in the 11-stage DAG. */
export const STAGE_TOGGLE_PATHS: Partial<Record<StageId, FieldPath<PipelineConfig>>> = {
  prefilter: "pre_filter.enabled",
  chai_express: "alphafold.express_funnel",
  auto_refine: "refinement.enabled",
  allostery: "allostery.enabled",
  switch_design: "refinement.multistate_switch",
  boltz2: "boltz2.enabled",
  maturation: "refinement.boltz2_maturation",
  md_reporting: "md.enabled",
};

/**
 * Complete field catalog aligned 1:1 with `optobind_ai/web/schemas.py`
 * and `frontend/src/schemas/pipelineConfig.ts`.
 * Note: `design.min_length` and `design.max_length` are rendered together as a dual-thumb slider
 * in `ParameterPanel.tsx`.
 */
export const PARAMETER_FIELDS: ParameterFieldDef[] = [
  // ── 1. boltzgen (inputs + design + rfdiffusion) ────────────────────────────
  { path: "inputs.target", stage: "boltzgen", group: "Entrées", label: "Cible PDB", description: "Chemin relatif du fichier PDB cible (site métallique, poche ligand ou domaine).", kind: "targetSelect" },
  { path: "inputs.ligand", stage: "boltzgen", group: "Entrées", label: "Ligand / Fluorophore SDF", description: "Chemin relatif du fichier SDF/MOL du fluorophore ou ligand rapporteur.", kind: "ligandSelect" },
  { path: "design.n_variants", stage: "boltzgen", group: "Design", label: "Nombre de squelettes", description: "Nombre de squelettes 3D retenus après génération & filtrage de poche (1–50).", kind: "integer", min: 1, max: 50, step: 1, unit: "scaf" },
  { path: "design.pH", stage: "boltzgen", group: "Design", label: "pH cible", description: "pH physiologique cible (impacte protonation des His, charges nettes et OpenMM).", kind: "number", min: 4.0, max: 10.0, step: 0.1, unit: "pH" },
  { path: "rfdiffusion.backend", stage: "boltzgen", group: "Générateur 3D", label: "Moteur 3D", description: "Moteur de génération 3D tout-atome (BoltzGen par défaut, secours RFdiffusion).", kind: "select", options: [{ value: "boltzgen", label: "BoltzGen (défaut)" }, { value: "auto", label: "Auto" }, { value: "rfdiffusion", label: "RFdiffusion-AA" }, { value: "bindcraft", label: "BindCraft" }] },
  { path: "rfdiffusion.num_steps", stage: "boltzgen", group: "Générateur 3D", label: "Pas de diffusion", description: "Pas de diffusion (25 rapide, 50–100 équilibré, 200 production).", kind: "integer", min: 10, max: 400, step: 5, unit: "steps" },
  { path: "rfdiffusion.fallback_to_rfdiffusion", stage: "boltzgen", group: "Générateur 3D", label: "Repli RFdiffusion", description: "Repli automatique sur RFdiffusion si BoltzGen/BindCraft est indisponible.", kind: "boolean", advanced: true },
  { path: "rfdiffusion.boltzgen_3d_motif", stage: "boltzgen", group: "BoltzGen", label: "Verrouillage motif 3D", description: "Verrouillage 3D natif des atomes du motif catalytique/de coordination.", kind: "boolean" },
  { path: "rfdiffusion.boltzgen_lock_fluorophore", stage: "boltzgen", group: "BoltzGen", label: "Verrouiller fluorophore", description: "Verrouille le fluorophore en 3D face au site cible pour créer une paroi partagée.", kind: "boolean" },
  { path: "rfdiffusion.boltzgen_allosteric_distance", stage: "boltzgen", group: "BoltzGen", label: "Distance allostérique", description: "Distance cible centroïde cible↔fluorophore (Å) pour le couplage allostérique.", kind: "number", min: 4.0, max: 18.0, step: 0.1, unit: "Å" },
  { path: "rfdiffusion.boltzgen_oversample_factor", stage: "boltzgen", group: "BoltzGen", label: "Sur-échantillonnage", description: "Facteur de sur-échantillonnage avant filtrage CPU des cavités enfouies.", kind: "number", min: 1.0, max: 12.0, step: 0.5, unit: "×" },
  { path: "rfdiffusion.boltzgen_steps", stage: "boltzgen", group: "BoltzGen", label: "Étapes BoltzGen", description: "Étapes internes exécutées par BoltzGen (séparées par virgule : design, inverse_folding).", kind: "tags", placeholder: "design, inverse_folding", advanced: true },
  { path: "rfdiffusion.boltzgen_max_designs", stage: "boltzgen", group: "BoltzGen", label: "Plafond de designs", description: "Plafond absolu de designs diffusés par BoltzGen avant sélection Top-N.", kind: "integer", min: 1, max: 500, step: 1, unit: "designs", advanced: true },
  { path: "rfdiffusion.boltzgen_max_r_over_rg", stage: "boltzgen", group: "BoltzGen", label: "Max r/Rg ligand", description: "Borne dure d'enfouissement radial r/Rg du ligand dans la protéine (≤ 0.85).", kind: "number", min: 0.3, max: 2.0, step: 0.05, advanced: true },
  { path: "rfdiffusion.boltzgen_min_solid_angle_pct", stage: "boltzgen", group: "BoltzGen", label: "Angle solide min", description: "Couverture sphérique 3D minimale autour du fluorophore dès le tri BoltzGen (anti-gouttière).", kind: "number", min: 0, max: 100, step: 1, unit: "%", advanced: true },
  { path: "rfdiffusion.boltzgen_min_metal_coord", stage: "boltzgen", group: "BoltzGen", label: "Coord. métal min", description: "Nombre minimal de liaisons de coordination métal requises dès le Module 1.", kind: "integer", min: 0, max: 8, step: 1, unit: "liaisons", advanced: true },
  { path: "rfdiffusion.contigs", stage: "boltzgen", group: "Contigs", label: "Contigs", description: "Spécification des contigs ('auto' ou ex. '38-48,A1-12,70-90').", kind: "text", placeholder: "auto" },
  { path: "rfdiffusion.hotspot_residues", stage: "boltzgen", group: "Contigs", label: "Résidus hotspots", description: "Résidus chauds (ex. A12, A34) forçant l'interface cible.", kind: "tags", placeholder: "A12, A34", advanced: true },
  { path: "rfdiffusion.auto_hotspots", stage: "boltzgen", group: "Contigs", label: "Hotspots automatiques", description: "Détection automatique des hotspots si la liste est vide.", kind: "boolean", advanced: true },
  { path: "rfdiffusion.bindcraft_chains", stage: "boltzgen", group: "BindCraft", label: "Chaînes BindCraft", description: "Chaîne(s) cible(s) pour le backend BindCraft.", kind: "text", placeholder: "A", advanced: true },
  { path: "rfdiffusion.noise_scale_ca", stage: "boltzgen", group: "RFdiffusion", label: "Bruit Cα", description: "Échelle de bruit Cα RFdiffusion (1.0 standard, 0.5 plus conservateur).", kind: "number", min: 0.0, max: 2.0, step: 0.05, advanced: true },
  { path: "rfdiffusion.noise_scale_frame", stage: "boltzgen", group: "RFdiffusion", label: "Bruit frames", description: "Échelle de bruit rotationnel des frames résidus RFdiffusion.", kind: "number", min: 0.0, max: 2.0, step: 0.05, advanced: true },
  { path: "rfdiffusion.model_weights", stage: "boltzgen", group: "Checkpoints", label: "Poids RFdiffusion-AA", description: "Chemin du checkpoint RFdiffusion All-Atom.", kind: "text", advanced: true },
  { path: "rfdiffusion.boltzgen_workers", stage: "boltzgen", group: "Matériel", label: "Workers BoltzGen", description: "Workers BoltzGen parallèles (0 = auto-scaling VRAM).", kind: "integer", min: 0, max: 16, step: 1, advanced: true },
  { path: "rfdiffusion.boltzgen_diffusion_batch_size", stage: "boltzgen", group: "Matériel", label: "Batch size diffusion", description: "Taille de batch diffusion BoltzGen (0 = auto-scaling VRAM).", kind: "integer", min: 0, max: 16, step: 1, advanced: true },
  { path: "rfdiffusion.num_workers", stage: "boltzgen", group: "Matériel", label: "Workers RFdiffusion", description: "Workers RFdiffusion parallèles (0 = auto-scaling VRAM).", kind: "integer", min: 0, max: 16, step: 1, advanced: true },
  { path: "rfdiffusion.use_cuda", stage: "boltzgen", group: "Matériel", label: "Utiliser CUDA", description: "Active l'accélération GPU CUDA.", kind: "boolean", advanced: true },
  { path: "rfdiffusion.seed", stage: "boltzgen", group: "Reproductibilité", label: "Graine aléatoire (seed)", description: "Graine aléatoire pour reproductibilité de la génération 3D.", kind: "integer", min: 0, max: 2_147_483_647, step: 1 },

  // ── 2. ligandmpnn ──────────────────────────────────────────────────────────
  { path: "proteinmpnn.model", stage: "ligandmpnn", group: "Modèle", label: "Modèle MPNN", description: "Modèle d'inverse folding (Auto bascule sur LigandMPNN dès qu'un ligand/métal est présent).", kind: "select", options: [{ value: "auto", label: "Auto (LigandMPNN)" }, { value: "ligandmpnn", label: "LigandMPNN" }, { value: "proteinmpnn", label: "ProteinMPNN" }] },
  { path: "proteinmpnn.sampling_temp", stage: "ligandmpnn", group: "Échantillonnage", label: "Température", description: "Température d'échantillonnage (0.1 conservateur → 0.5 diversité élevée).", kind: "number", min: 0.01, max: 1.5, step: 0.01 },
  { path: "proteinmpnn.num_seq_per_target", stage: "ligandmpnn", group: "Échantillonnage", label: "Séquences / squelette", description: "Nombre de séquences générées par squelette 3D.", kind: "integer", min: 1, max: 128, step: 1, unit: "seq" },
  { path: "proteinmpnn.backbone_noise", stage: "ligandmpnn", group: "Échantillonnage", label: "Bruit squelette", description: "Bruit gaussien appliqué aux coordonnées squelette (Å).", kind: "number", min: 0.0, max: 1.0, step: 0.02, unit: "Å", advanced: true },
  { path: "proteinmpnn.fix_motif", stage: "ligandmpnn", group: "Contraintes", label: "Verrouiller motif", description: "Verrouille les résidus du motif fonctionnel contre toute mutation.", kind: "boolean" },
  { path: "proteinmpnn.omit_aa", stage: "ligandmpnn", group: "Contraintes", label: "AA interdits", description: "Acides aminés interdits hors motif verrouillé (ex. 'C' pour éviter les Cys orphelines).", kind: "text", placeholder: "C" },
  { path: "proteinmpnn.ligand_cutoff", stage: "ligandmpnn", group: "Contraintes", label: "Cutoff ligand", description: "Rayon (Å) pour le calcul du score ligand_confidence.", kind: "number", min: 3.0, max: 15.0, step: 0.5, unit: "Å", advanced: true },
  { path: "proteinmpnn.use_side_chain_context", stage: "ligandmpnn", group: "Contraintes", label: "Contexte chaînes lat.", description: "Conditionne LigandMPNN sur le contexte atomique des chaînes latérales figées.", kind: "boolean", advanced: true },
  { path: "proteinmpnn.pack_side_chains", stage: "ligandmpnn", group: "Contraintes", label: "Packing chaînes lat.", description: "Active le packing de chaînes latérales LigandMPNN.", kind: "boolean", advanced: true },
  { path: "proteinmpnn.model_weights", stage: "ligandmpnn", group: "Checkpoints", label: "Poids ProteinMPNN", description: "Checkpoint ProteinMPNN standard.", kind: "text", advanced: true },
  { path: "proteinmpnn.ligandmpnn_weights", stage: "ligandmpnn", group: "Checkpoints", label: "Poids LigandMPNN", description: "Checkpoint LigandMPNN sensible aux atomes ligands et ions.", kind: "text", advanced: true },
  { path: "proteinmpnn.solublempnn_weights", stage: "ligandmpnn", group: "Checkpoints", label: "Poids SolubleMPNN", description: "Checkpoint SolubleMPNN pour polissage hydrophile de surface.", kind: "text", advanced: true },
  { path: "proteinmpnn.use_cuda", stage: "ligandmpnn", group: "Matériel", label: "Utiliser CUDA", description: "Exécute l'inverse folding sur GPU CUDA.", kind: "boolean", advanced: true },
  { path: "proteinmpnn.seed", stage: "ligandmpnn", group: "Reproductibilité", label: "Graine MPNN", description: "Graine aléatoire pour reproductibilité MPNN.", kind: "integer", min: 0, max: 2_147_483_647, step: 1, advanced: true },

  // ── 3. prefilter ───────────────────────────────────────────────────────────
  { path: "pre_filter.enabled", stage: "prefilter", group: "Smart Pre-Filter", label: "Activer Pre-Filter", description: "Active le pré-filtrage CPU analytique avant Chai-1 GPU.", kind: "boolean" },
  { path: "pre_filter.max_liabilities", stage: "prefilter", group: "Stabilité", label: "Liabilities max", description: "Nombre maximal de motifs chimiques forts tolérés (NG, DG, DP, poly>=5).", kind: "integer", min: 0, max: 10, step: 1 },
  { path: "pre_filter.check_n_glyco", stage: "prefilter", group: "Stabilité", label: "Vérifier N-glyco", description: "Détecte les sites de N-glycosylation N-X-S/T (pour protéines sécrétées eucaryotes).", kind: "boolean", advanced: true },
  { path: "pre_filter.filter_cysteines", stage: "prefilter", group: "Stabilité", label: "Filtrer cystéines", description: "Filtre les séquences à parité de cystéines incompatible.", kind: "boolean", advanced: true },
  { path: "pre_filter.min_net_charge", stage: "prefilter", group: "Solubilité", label: "Charge nette min", description: "Charge nette absolue minimale à pH cible (anti-agrégation).", kind: "number", min: 0.0, max: 20.0, step: 0.1, advanced: true },
  { path: "pre_filter.avoid_neutral_pi", stage: "prefilter", group: "Solubilité", label: "Éviter pI neutre", description: "Rejette les séquences avec un pI proche du pH neutre (7.1–7.7).", kind: "boolean", advanced: true },
  { path: "pre_filter.max_mpnn_score", stage: "prefilter", group: "Sélection", label: "Score MPNN max", description: "Score NLL effectif maximal toléré pour passer en inférence 3D.", kind: "number", min: 0.1, max: 5.0, step: 0.05, advanced: true },
  { path: "pre_filter.top_k_per_scaffold", stage: "prefilter", group: "Sélection", label: "Top-K / squelette", description: "Quota max de séquences d'élite qualifiées par squelette (0 = illimité).", kind: "integer", min: 0, max: 32, step: 1 },
  { path: "pre_filter.filter_native", stage: "prefilter", group: "Sélection", label: "Exclure seq_00 native", description: "Exclut automatiquement seq_00 (séquence native non optimisée).", kind: "boolean", advanced: true },

  // ── 4. chai_express ────────────────────────────────────────────────────────
  { path: "alphafold.express_funnel", stage: "chai_express", group: "Entonnoir Express", label: "Activer entonnoir Express", description: "Active l'entonnoir 2 vitesses : Passe 1 Express → Top-K Haute Précision.", kind: "boolean" },
  { path: "alphafold.express_top_k", stage: "chai_express", group: "Entonnoir Express", label: "Top-K promu en HQ", description: "Nombre de survivants Express promus en Haute Précision.", kind: "integer", min: 2, max: 64, step: 1 },
  { path: "alphafold.express_diffn_samples", stage: "chai_express", group: "Entonnoir Express", label: "Samples Express", description: "Échantillons diffusés en Passe 1 Express.", kind: "integer", min: 1, max: 5, step: 1, advanced: true },
  { path: "alphafold.express_diffn_timesteps", stage: "chai_express", group: "Entonnoir Express", label: "Steps Express", description: "Pas de diffusion en Passe 1 Express (~4× plus rapide).", kind: "integer", min: 20, max: 200, step: 5, unit: "steps", advanced: true },
  { path: "alphafold.express_min_plddt", stage: "chai_express", group: "Entonnoir Express", label: "pLDDT min Express", description: "Plancher pLDDT minimal en Express pour être éligible à la passe HQ.", kind: "number", min: 30.0, max: 99.0, step: 1, advanced: true },
  { path: "alphafold.express_max_rmsd", stage: "chai_express", group: "Entonnoir Express", label: "RMSD max Express", description: "Plafond RMSD Cα en Express pour éviter de promouvoir des squelettes effondrés.", kind: "number", min: 1.0, max: 30.0, step: 0.5, unit: "Å", advanced: true },
  { path: "alphafold.filter_native", stage: "chai_express", group: "Entonnoir Express", label: "Ignorer seq_00", description: "Ignore seq_00 durant la validation 3D.", kind: "boolean", advanced: true },
  { path: "alphafold.top_k_per_scaffold", stage: "chai_express", group: "Entonnoir Express", label: "Limite / squelette", description: "Limite secondaire par squelette (0 = désactivée).", kind: "integer", min: 0, max: 32, step: 1, advanced: true },

  // ── 5. chai_hq (+ validation thresholds) ──────────────────────────────────
  { path: "alphafold.backend", stage: "chai_hq", group: "Modèle", label: "Moteur de repliement", description: "Moteur de prédiction structurale (Chai-1 open-source Apache 2.0 par défaut).", kind: "select", options: [{ value: "chai-1", label: "Chai-1" }, { value: "esmfold", label: "ESMFold" }, { value: "alphafold3", label: "AlphaFold 3" }] },
  { path: "alphafold.num_trunk_recycles", stage: "chai_hq", group: "Inférence HQ", label: "Recycles PairFormer", description: "Nombre de recycles PairFormer / Trunk.", kind: "integer", min: 1, max: 10, step: 1 },
  { path: "alphafold.num_diffn_samples", stage: "chai_hq", group: "Inférence HQ", label: "Samples HQ", description: "Nombre de structures diffusées par séquence en passe Haute Précision.", kind: "integer", min: 1, max: 10, step: 1 },
  { path: "alphafold.num_diffn_timesteps", stage: "chai_hq", group: "Inférence HQ", label: "Steps HQ", description: "Pas de diffusion en passe Haute Précision.", kind: "integer", min: 25, max: 400, step: 5, unit: "steps", advanced: true },
  { path: "alphafold.use_esm_embeddings", stage: "chai_hq", group: "Inférence HQ", label: "Embeddings ESM-2", description: "Active les embeddings de langage protéique ESM-2 dans Chai-1.", kind: "boolean" },
  { path: "alphafold.model_dir", stage: "chai_hq", group: "Checkpoints", label: "Répertoire modèle", description: "Répertoire local des poids du modèle de repliement.", kind: "text", advanced: true },
  { path: "alphafold.use_cuda", stage: "chai_hq", group: "Matériel", label: "Utiliser CUDA", description: "Exécute Chai-1 sur GPU CUDA.", kind: "boolean", advanced: true },
  { path: "validation.rmsd_threshold", stage: "chai_hq", group: "Seuils structuraux", label: "Seuil RMSD global", description: "Seuil maximal RMSD Cα global (squelette généré ↔ prédiction).", kind: "number", min: 0.2, max: 10.0, step: 0.1, unit: "Å" },
  { path: "validation.motif_rmsd_threshold", stage: "chai_hq", group: "Seuils structuraux", label: "Seuil RMSD motif", description: "Seuil maximal RMSD Cα sur les résidus du motif fonctionnel verrouillé.", kind: "number", min: 0.2, max: 8.0, step: 0.1, unit: "Å" },
  { path: "validation.plddt_threshold", stage: "chai_hq", group: "Seuils structuraux", label: "Seuil pLDDT min", description: "Seuil minimal pLDDT moyen requis pour le statut PASS.", kind: "number", min: 10.0, max: 100.0, step: 1 },
  { path: "validation.max_clashes", stage: "chai_hq", group: "Qualité stéréochimique", label: "Clashs max", description: "Nombre maximal de clashs stériques tolérés (1 avant relaxation, 0 strict).", kind: "integer", min: 0, max: 20, step: 1 },
  { path: "validation.max_liabilities", stage: "chai_hq", group: "Qualité stéréochimique", label: "Liabilities max", description: "Nombre maximal de vulnérabilités chimiques tolérées pour PASS.", kind: "integer", min: 0, max: 10, step: 1 },
  { path: "validation.clash_vdw_cutoff", stage: "chai_hq", group: "Qualité stéréochimique", label: "Cutoff VdW clash", description: "Fraction de somme des rayons VdW définissant un clash stérique.", kind: "number", min: 0.3, max: 0.95, step: 0.05, advanced: true },
  { path: "validation.max_unpaired_cys", stage: "chai_hq", group: "Qualité stéréochimique", label: "Cys orphelines max", description: "Tolérance de cystéines orphelines (0 recommandé).", kind: "integer", min: 0, max: 10, step: 1, advanced: true },
  { path: "validation.max_ramachandran_outliers_pct", stage: "chai_hq", group: "Qualité stéréochimique", label: "Outliers Ramachandran", description: "Pourcentage maximal d'angles dièdres hors zones Ramachandran.", kind: "number", min: 0.0, max: 20.0, step: 0.5, unit: "%", advanced: true },
  { path: "validation.max_hydrophobic_sasa_pct", stage: "chai_hq", group: "Solubilité & Structure", label: "SASA hydrophobe max", description: "Part maximale de surface SASA hydrophobe (V, L, I, F, W, M).", kind: "number", min: 5.0, max: 80.0, step: 1, unit: "%", advanced: true },
  { path: "validation.max_sap_score", stage: "chai_hq", group: "Solubilité & Structure", label: "Score SAP 3D max", description: "Score 3D SAP maximal (Spatial Aggregation Propensity).", kind: "number", min: 0.1, max: 2.0, step: 0.05, advanced: true },
  { path: "validation.max_coil_pct", stage: "chai_hq", group: "Solubilité & Structure", label: "Fraction boucles max", description: "Fraction maximale de régions en boucle/désordonnées (anti-molten globule).", kind: "number", min: 5.0, max: 95.0, step: 1, unit: "%", advanced: true },
  { path: "validation.min_hbond_density", stage: "chai_hq", group: "Interface", label: "Densité liaisons H min", description: "Densité minimale de liaisons H à l'interface (par 100 Å² de ΔSASA).", kind: "number", min: 0.0, max: 3.0, step: 0.05, advanced: true },
  { path: "validation.max_target_reporter_dist_a", stage: "chai_hq", group: "Gates Biosenseur", label: "Dist. cible↔rapporteur max", description: "Distance max cible↔fluorophore (Å) garantissant le couplage allostérique.", kind: "number", min: 3.0, max: 25.0, step: 0.5, unit: "Å" },
  { path: "validation.min_holo_photophysics", stage: "chai_hq", group: "Gates Biosenseur", label: "Photophysique Holo min", description: "Score photophysique Holo minimal (0–100, planarité + étau stérique).", kind: "number", min: 0.0, max: 100.0, step: 1 },
  { path: "validation.min_ligand_burial_pct", stage: "chai_hq", group: "Gates Biosenseur", label: "Enfouissement SASA min", description: "Enfouissement SASA Holo minimal du fluorophore (%, bloque les poches de surface).", kind: "number", min: 0.0, max: 100.0, step: 1, unit: "%" },
  { path: "validation.min_metal_coord", stage: "chai_hq", group: "Gates Biosenseur", label: "Coord. métal min", description: "Nombre minimal de liaisons de coordination métal en validation.", kind: "integer", min: 0, max: 8, step: 1, advanced: true },

  // ── 6. auto_refine ─────────────────────────────────────────────────────────
  { path: "refinement.enabled", stage: "auto_refine", group: "Auto-Refine", label: "Activer Auto-Refine", description: "Active la boucle Auto-Refine et les sous-modules d'affinement.", kind: "boolean" },
  { path: "refinement.cycles", stage: "auto_refine", group: "Auto-Refine", label: "Cycles", description: "Nombre de cycles LigandMPNN → Chai-1.", kind: "integer", min: 1, max: 5, step: 1 },
  { path: "refinement.top_k", stage: "auto_refine", group: "Auto-Refine", label: "Top-K parents", description: "Top-K champions quasi-PASS affinés par cycle.", kind: "integer", min: 1, max: 10, step: 1, advanced: true },
  { path: "refinement.target_min_pass", stage: "auto_refine", group: "Auto-Refine", label: "Cible PASS min", description: "Seuil de PASS en dessous duquel Auto-Refine / Maturation s'exécute.", kind: "integer", min: 1, max: 20, step: 1, advanced: true },
  { path: "refinement.always_run", stage: "auto_refine", group: "Auto-Refine", label: "Forcer l'exécution", description: "Force l'exécution d'Auto-Refine même si target_min_pass est atteint.", kind: "boolean", advanced: true },
  { path: "refinement.min_parent_plddt", stage: "auto_refine", group: "Auto-Refine", label: "pLDDT parent min", description: "pLDDT minimal d'un parent éligible à l'affinement.", kind: "number", min: 30.0, max: 99.0, step: 1, advanced: true },
  { path: "refinement.lock_plddt_threshold", stage: "auto_refine", group: "Auto-Refine", label: "Seuil verrouillage pLDDT", description: "Verrouille les résidus propres ayant pLDDT >= seuil.", kind: "number", min: 50.0, max: 99.0, step: 1, advanced: true },
  { path: "refinement.min_redesign_frac", stage: "auto_refine", group: "Auto-Refine", label: "Frac. redesign min", description: "Fraction minimale de résidus non-motif ré-échantillonnés.", kind: "number", min: 0.05, max: 0.9, step: 0.05, advanced: true },
  { path: "refinement.max_redesign_frac", stage: "auto_refine", group: "Auto-Refine", label: "Frac. redesign max", description: "Fraction maximale de résidus non-motif ré-échantillonnés.", kind: "number", min: 0.1, max: 1.0, step: 0.05, advanced: true },
  { path: "refinement.sampling_temp", stage: "auto_refine", group: "Auto-Refine", label: "Température MPNN", description: "Température LigandMPNN basse pour consolidation fine.", kind: "number", min: 0.01, max: 1.0, step: 0.01, advanced: true },
  { path: "refinement.num_seq_per_parent", stage: "auto_refine", group: "Auto-Refine", label: "Séquences / parent", description: "Séquences générées par parent affiné.", kind: "integer", min: 2, max: 64, step: 1, advanced: true },
  { path: "refinement.top_k_per_scaffold", stage: "auto_refine", group: "Auto-Refine", label: "Top-K → Chai-1", description: "Séquences affinées envoyées à Chai-1 par parent.", kind: "integer", min: 1, max: 16, step: 1, advanced: true },
  { path: "refinement.unlock_weak_pocket", stage: "auto_refine", group: "Auto-Refine", label: "Déverrouiller poche faible", description: "Libère la coquille fluorophore (≤ 6 Å) si Photo < 65 ou Burial < 85%.", kind: "boolean", advanced: true },
  { path: "refinement.photophysics_pocket_bias", stage: "auto_refine", group: "Biais Poche", label: "Biais photophysique", description: "Active le biais géométrique étau π–π + pont H phénolate.", kind: "boolean", advanced: true },
  { path: "refinement.surface_soluble_polish", stage: "auto_refine", group: "SolubleMPNN", label: "Polissage SolubleMPNN", description: "Polissage ciblé SolubleMPNN des patchs hydrophobes SAP >= seuil.", kind: "boolean", advanced: true },
  { path: "refinement.surface_polish_sap_threshold", stage: "auto_refine", group: "SolubleMPNN", label: "Seuil SAP polissage", description: "Seuil SAP déclenchant le polissage de surface SolubleMPNN.", kind: "number", min: 0.1, max: 1.5, step: 0.05, advanced: true },

  // ── 7. allostery ───────────────────────────────────────────────────────────
  { path: "allostery.enabled", stage: "allostery", group: "Allostérie 3bis", label: "Activer Allostérie ON/OFF", description: "Active la validation différentielle Holo/Apo & sélectivité.", kind: "boolean" },
  { path: "allostery.top_k", stage: "allostery", group: "Allostérie 3bis", label: "Top-K évalué", description: "Nombre minimal de meilleurs candidats évalués en état Apo/Compétiteur.", kind: "integer", min: 1, max: 20, step: 1 },
  { path: "allostery.check_apo", stage: "allostery", group: "Allostérie 3bis", label: "Évaluer état Apo (OFF)", description: "Replie l'état OFF sans la cible pour mesurer ΔBurial et ΔPhoto.", kind: "boolean" },
  { path: "allostery.check_competitor", stage: "allostery", group: "Allostérie 3bis", label: "Évaluer compétiteur", description: "Contre-sélection sur un compétiteur physiologique (ex. Mg²⁺).", kind: "boolean" },
  { path: "allostery.competitor", stage: "allostery", group: "Allostérie 3bis", label: "Compétiteur", description: "'auto', symbole métal (MG/CA/ZN), SMILES ou chemin .sdf.", kind: "text", placeholder: "auto" },
  { path: "allostery.include_all_passed", stage: "allostery", group: "Allostérie 3bis", label: "Inclure tous les PASS", description: "Inclut automatiquement tous les PASS géométriquement couplés.", kind: "boolean", advanced: true },
  { path: "allostery.max_passed_eval", stage: "allostery", group: "Allostérie 3bis", label: "Plafond GPU", description: "Plafond GPU maximal de candidats évalués en Allostérie.", kind: "integer", min: 1, max: 32, step: 1, advanced: true },
  { path: "allostery.num_diffn_timesteps", stage: "allostery", group: "Allostérie 3bis", label: "Steps diffusion", description: "Pas de diffusion (200 = symétrique avec Holo).", kind: "integer", min: 50, max: 400, step: 10, unit: "steps", advanced: true },
  { path: "validation.min_allosteric_switch_for_pass", stage: "allostery", group: "Gates Biosenseur", label: "Switch ON/OFF min", description: "Score Switch ON/OFF minimal (0–100) pour conserver PASS.", kind: "number", min: 0.0, max: 100.0, step: 1 },
  { path: "validation.min_delta_photophysics_for_pass", stage: "allostery", group: "Gates Biosenseur", label: "ΔPhoto min (Holo − Apo)", description: "Contraste ΔPhoto (Holo − Apo) minimal autorisé.", kind: "number", min: -100.0, max: 100.0, step: 1, advanced: true },
  { path: "validation.require_allostery_for_pass", stage: "allostery", group: "Gates Biosenseur", label: "Exiger ON/OFF pour PASS", description: "Exige une validation ON/OFF effective en mode biosenseur.", kind: "boolean", advanced: true },

  // ── 8. switch_design ───────────────────────────────────────────────────────
  { path: "refinement.multistate_switch", stage: "switch_design", group: "Multi-State Switch", label: "Activer Switch Multi-États", description: "Active le design multi-états ON/OFF (Holo/Apo).", kind: "boolean" },
  { path: "refinement.target_min_switch", stage: "switch_design", group: "Multi-State Switch", label: "Seuil Switch cible", description: "Seuil Switch ON/OFF avant déclenchement du design négatif.", kind: "number", min: 0.0, max: 100.0, step: 1 },
  { path: "refinement.switch_top_k", stage: "switch_design", group: "Multi-State Switch", label: "Top-K champions", description: "Nombre de champions ré-optimisés pour le contraste ON/OFF.", kind: "integer", min: 1, max: 8, step: 1, advanced: true },
  { path: "refinement.switch_sampling_temp", stage: "switch_design", group: "Multi-State Switch", label: "Température Switch", description: "Température LigandMPNN pour le pont allostérique ON/OFF.", kind: "number", min: 0.01, max: 1.0, step: 0.01, advanced: true },
  { path: "refinement.switch_top_k_per_scaffold", stage: "switch_design", group: "Multi-State Switch", label: "Top-K / squelette", description: "Séquences ON/OFF re-validées (Holo + Apo).", kind: "integer", min: 1, max: 16, step: 1, advanced: true },
  { path: "refinement.differential_negative_design", stage: "switch_design", group: "Design Négatif", label: "Design négatif différentiel", description: "Biais logits différentiel Holo − α·Apo − β·OffTarget.", kind: "boolean", advanced: true },
  { path: "refinement.negative_design_alpha_apo", stage: "switch_design", group: "Design Négatif", label: "Poids α (Apo OFF)", description: "Poids α de contre-sélection sur l'état Apo (OFF).", kind: "number", min: 0.0, max: 2.0, step: 0.05, advanced: true },
  { path: "refinement.negative_design_beta_offtarget", stage: "switch_design", group: "Design Négatif", label: "Poids β (Off-target)", description: "Poids β de contre-sélection sur le compétiteur (ex. Mg²⁺).", kind: "number", min: 0.0, max: 2.0, step: 0.05, advanced: true },

  // ── 9. boltz2 ──────────────────────────────────────────────────────────────
  { path: "boltz2.enabled", stage: "boltz2", group: "Boltz-2 3ter", label: "Activer Boltz-2", description: "Active la validation orthogonale et l'affinité ΔG/Kd Boltz-2.", kind: "boolean" },
  { path: "boltz2.top_k", stage: "boltz2", group: "Boltz-2 3ter", label: "Top-K évalué", description: "Top-K minimal évalué par Boltz-2.", kind: "integer", min: 1, max: 30, step: 1 },
  { path: "boltz2.include_all_passed", stage: "boltz2", group: "Boltz-2 3ter", label: "Inclure tous les PASS", description: "Inclut automatiquement tous les candidats PASS couplés.", kind: "boolean", advanced: true },
  { path: "boltz2.max_passed_eval", stage: "boltz2", group: "Boltz-2 3ter", label: "Plafond GPU", description: "Plafond GPU maximal de candidats évalués par Boltz-2.", kind: "integer", min: 1, max: 40, step: 1, advanced: true },
  { path: "boltz2.check_apo", stage: "boltz2", group: "Boltz-2 3ter", label: "Affinité Apo (ΔΔG)", description: "Évalue aussi l'état OFF (Apo) en Boltz-2 pour mesurer ΔP(bind), ΔΔG et Kd(Apo)/Kd(Holo).", kind: "boolean" },
  { path: "boltz2.recycling_steps", stage: "boltz2", group: "Inférence", label: "Recycles PairFormer", description: "Recycles PairFormer Boltz-2.", kind: "integer", min: 1, max: 10, step: 1, advanced: true },
  { path: "boltz2.sampling_steps", stage: "boltz2", group: "Inférence", label: "Pas de diffusion", description: "Pas de diffusion Boltz-2 (100 rapide/précis, 200 max).", kind: "integer", min: 25, max: 400, step: 5, unit: "steps", advanced: true },
  { path: "boltz2.diffusion_samples", stage: "boltz2", group: "Inférence", label: "Poses diffusées", description: "Nombre de poses diffusées par candidat.", kind: "integer", min: 1, max: 5, step: 1, advanced: true },
  { path: "boltz2.use_msa_server", stage: "boltz2", group: "Inférence", label: "Serveur MSA", description: "False optimal (single-sequence) pour protéines de novo.", kind: "boolean", advanced: true },
  { path: "boltz2.boltz2_denovo_gray_zone", stage: "boltz2", group: "Inférence", label: "Zone grise de novo", description: "Autorise l'arbitrage MD des candidats de novo en zone grise Boltz-2.", kind: "boolean", advanced: true },
  { path: "boltz2.workers", stage: "boltz2", group: "Matériel", label: "Workers Boltz-2", description: "Workers Boltz-2 parallèles (0 = auto-scaling VRAM).", kind: "integer", min: 0, max: 12, step: 1, advanced: true },
  { path: "boltz2.boltz_bin", stage: "boltz2", group: "Checkpoints", label: "Binaire Boltz", description: "Chemin optionnel vers le binaire boltz.", kind: "text", placeholder: "auto", advanced: true },
  { path: "boltz2.cache_dir", stage: "boltz2", group: "Checkpoints", label: "Dossier cache Boltz", description: "Répertoire de cache des poids Boltz-2.", kind: "text", placeholder: "auto", advanced: true },
  { path: "validation.min_boltz2_bind_prob", stage: "boltz2", group: "Gates Boltz-2", label: "P(bind) min", description: "Probabilité de liaison binaire Boltz-2 minimale (hors zone grise MD).", kind: "number", min: 0.0, max: 1.0, step: 0.05 },
  { path: "validation.require_boltz2_for_pass", stage: "boltz2", group: "Gates Boltz-2", label: "Exiger Boltz-2 pour PASS", description: "Exige une validation Boltz-2 effective dès que Boltz-2 tourne dans le run.", kind: "boolean", advanced: true },
  { path: "validation.max_boltz2_metal_shift_a", stage: "boltz2", group: "Gates Boltz-2", label: "Shift métal max", description: "Décalage maximal ion métallique entre Chai-1 et Boltz-2 (Å).", kind: "number", min: 0.5, max: 15.0, step: 0.5, unit: "Å", advanced: true },
  { path: "validation.max_boltz2_ligand_shift_a", stage: "boltz2", group: "Gates Boltz-2", label: "Shift ligand max", description: "Décalage maximal centroïde ligand entre Chai-1 et Boltz-2 (Å).", kind: "number", min: 0.5, max: 20.0, step: 0.5, unit: "Å", advanced: true },

  // ── 10. maturation ─────────────────────────────────────────────────────────
  { path: "refinement.boltz2_maturation", stage: "maturation", group: "Maturation Boltz-2", label: "Activer Maturation", description: "Active la maturation locale de poche guidée par Boltz-2 (Module 3quater).", kind: "boolean" },
  { path: "refinement.maturation_cycles", stage: "maturation", group: "Maturation Boltz-2", label: "Cycles maturation", description: "Nombre de cycles successifs de maturation poche.", kind: "integer", min: 1, max: 5, step: 1 },
  { path: "refinement.maturation_sampling_temp", stage: "maturation", group: "Maturation Boltz-2", label: "Température MPNN", description: "Température LigandMPNN en maturation (évite les doublons locaux).", kind: "number", min: 0.05, max: 1.2, step: 0.05 },
  { path: "refinement.maturation_top_k", stage: "maturation", group: "Maturation Boltz-2", label: "Champions maturés", description: "Champions consensus maturés par cycle.", kind: "integer", min: 1, max: 6, step: 1, advanced: true },
  { path: "refinement.maturation_num_seq_per_parent", stage: "maturation", group: "Maturation Boltz-2", label: "Mutants / parent", description: "Mutants générés par parent avant déduplication CPU.", kind: "integer", min: 4, max: 128, step: 1, advanced: true },
  { path: "refinement.maturation_batch_per_parent", stage: "maturation", group: "Maturation Boltz-2", label: "Batch Boltz-2 / parent", description: "Mutants uniques criblés en batch Boltz-2 par parent.", kind: "integer", min: 2, max: 64, step: 1, advanced: true },
  { path: "refinement.maturation_promote_top_k", stage: "maturation", group: "Maturation Boltz-2", label: "Mutants promus", description: "Meilleurs mutants promus en validation complète Chai-1 + Allostérie.", kind: "integer", min: 1, max: 10, step: 1, advanced: true },
  { path: "refinement.maturation_photo_bias_strength", stage: "maturation", group: "Maturation Boltz-2", label: "Force biais photo", description: "Intensité du biais photophysique en maturation locale.", kind: "number", min: 0.0, max: 3.0, step: 0.1, advanced: true },
  { path: "refinement.maturation_target_bind_prob", stage: "maturation", group: "Maturation Boltz-2", label: "Arrêt précoce P(bind)", description: "Seuil P(bind) déjà atteint permettant l'arrêt précoce de 3quater.", kind: "number", min: 0.0, max: 1.0, step: 0.05, advanced: true },
  { path: "refinement.maturation_target_photo", stage: "maturation", group: "Maturation Boltz-2", label: "Arrêt précoce Photo", description: "Seuil photophysique Holo permettant l'arrêt précoce de 3quater.", kind: "number", min: 0.0, max: 100.0, step: 1, advanced: true },

  // ── 11. md_reporting ───────────────────────────────────────────────────────
  { path: "md.enabled", stage: "md_reporting", group: "OpenMM MD", label: "Activer OpenMM MD", description: "Active la relaxation L-BFGS et la dynamique moléculaire GBn2 310 K.", kind: "boolean" },
  { path: "md.top_k", stage: "md_reporting", group: "OpenMM MD", label: "Top-K simulé", description: "Nombre minimal de finalistes simulés en dynamique OpenMM.", kind: "integer", min: 1, max: 16, step: 1 },
  { path: "md.md_ns", stage: "md_reporting", group: "OpenMM MD", label: "Durée MD", description: "Durée de la trajectoire de production (ns).", kind: "number", min: 0.01, max: 20.0, step: 0.05, unit: "ns" },
  { path: "md.temperature_k", stage: "md_reporting", group: "OpenMM MD", label: "Température", description: "Température du thermostat Langevin (310 K physiologique).", kind: "number", min: 250.0, max: 400.0, step: 1, unit: "K" },
  { path: "md.check_apo", stage: "md_reporting", group: "OpenMM MD", label: "Simuler état Apo", description: "Simule également l'état Apo pour le contraste ON/OFF dynamique.", kind: "boolean" },
  { path: "md.deprotonate_fluorophore_phenolate", stage: "md_reporting", group: "OpenMM MD", label: "Phénolate anionique (-O⁻)", description: "Ionise automatiquement DFHBI/DFHBI-1T/DFHO en anion phénolate (-1) à pH ≥ 6.8 en OpenMM MD.", kind: "boolean", advanced: true },
  { path: "md.ecc_charge_scale", stage: "md_reporting", group: "OpenMM MD", label: "Correction ECC (charges)", description: "Facteur Electronic Continuum Correction sur ions divalents (+2→+1.5) et phénolate (-1→-0.75). 0.75 recommandé, 1.0 = désactivé.", kind: "number", min: 0.5, max: 1.0, step: 0.05, unit: "×", advanced: true },
  { path: "md.n_frames", stage: "md_reporting", group: "OpenMM MD", label: "Frames enregistrées", description: "Nombre de frames analysées sur la trajectoire (RMSD + planarité méthine).", kind: "integer", min: 4, max: 200, step: 2, advanced: true },
  { path: "md.include_all_passed", stage: "md_reporting", group: "OpenMM MD", label: "Inclure tous les PASS", description: "Inclut automatiquement tous les candidats PASS.", kind: "boolean", advanced: true },
  { path: "md.max_eval", stage: "md_reporting", group: "OpenMM MD", label: "Plafond GPU MD", description: "Nombre maximal de complexes simulés en MD.", kind: "integer", min: 1, max: 20, step: 1, advanced: true },
  { path: "md.workers", stage: "md_reporting", group: "OpenMM MD", label: "Workers MD", description: "Workers OpenMM parallèles (0 = auto-scaling VRAM).", kind: "integer", min: 0, max: 12, step: 1, advanced: true },
  { path: "md.explicit_solvent_enabled", stage: "md_reporting", group: "Eau explicite (TIP3P)", label: "Validation eau explicite TIP3P + NaCl", description: "Passe les meilleurs finalistes GBn2 en eau explicite TIP3P + NaCl 150 mM (NPT 310 K, PME). Désactivé par défaut.", kind: "boolean" },
  { path: "md.explicit_solvent_top_k", stage: "md_reporting", group: "Eau explicite (TIP3P)", label: "Top-K en eau explicite", description: "Nombre de meilleurs candidats (issus de GBn2) validés en eau explicite TIP3P.", kind: "integer", min: 1, max: 6, step: 1 },
  { path: "md.explicit_solvent_md_ns", stage: "md_reporting", group: "Eau explicite (TIP3P)", label: "Durée TIP3P NPT", description: "Durée de production NPT par état en eau explicite TIP3P (ns).", kind: "number", min: 0.05, max: 10.0, step: 0.1, unit: "ns" },
  { path: "md.explicit_solvent_ionic_strength_m", stage: "md_reporting", group: "Eau explicite (TIP3P)", label: "Force ionique NaCl", description: "Concentration NaCl physiologique (0.15 M = 150 mM).", kind: "number", min: 0.0, max: 0.5, step: 0.05, unit: "M", advanced: true },
  { path: "md.explicit_solvent_padding_nm", stage: "md_reporting", group: "Eau explicite (TIP3P)", label: "Marge boîte d'eau", description: "Épaisseur de solvant TIP3P autour du complexe (nm).", kind: "number", min: 0.7, max: 1.5, step: 0.1, unit: "nm", advanced: true },
  { path: "validation.max_md_holo_lig_rmsd_a", stage: "md_reporting", group: "Gates Post-MD", label: "RMSD ligand Holo max", description: "RMSD ligand maximal en OpenMM MD Holo 310 K (Å).", kind: "number", min: 0.5, max: 15.0, step: 0.5, unit: "Å", advanced: true },
  { path: "validation.max_md_holo_prot_rmsd_a", stage: "md_reporting", group: "Gates Post-MD", label: "RMSD protéine Holo max", description: "RMSD protéine Cα maximal en OpenMM MD Holo 310 K (Å).", kind: "number", min: 0.5, max: 12.0, step: 0.5, unit: "Å", advanced: true },
  { path: "validation.min_md_stability_score_for_pass", stage: "md_reporting", group: "Gates Post-MD", label: "Score stabilité MD min", description: "Score de stabilité Wet-Lab Readiness MD minimal (0–100).", kind: "number", min: 0.0, max: 100.0, step: 1, advanced: true },
  { path: "validation.min_md_holo_photophysics", stage: "md_reporting", group: "Gates Post-MD", label: "Photo MD Holo min", description: "Score photophysique dynamique moyen minimal en MD Holo.", kind: "number", min: 0.0, max: 100.0, step: 1, advanced: true },
  { path: "validation.biosensor_integrity_gate", stage: "md_reporting", group: "Gates Finaux", label: "Gate intégrité biosenseur", description: "Active les gates finaux Anti-Illusion et Post-MD.", kind: "boolean", advanced: true },
  { path: "validation.unconstrained_verify_top_k", stage: "md_reporting", group: "Gates Finaux", label: "Vérif. sans contrainte", description: "Nombre de finalistes re-repliés sans aucune contrainte métal (0 = désactivé).", kind: "integer", min: 0, max: 10, step: 1, advanced: true },
  { path: "validation.top_solubility_api", stage: "md_reporting", group: "Solubilité Externe", label: "Top-K Protein-Sol API", description: "Nombre de candidats annotés via l'API externe Protein-Sol (0 sous NDA).", kind: "integer", min: 0, max: 10, step: 1, advanced: true },
];
