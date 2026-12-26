"""
optobind_ai.utils.config
========================
Chargement, validation et gestion de la configuration YAML du pipeline.
"""

from __future__ import annotations

import copy
from pathlib import Path
from typing import Any

import yaml


# ──────────────────────────────────────────────────────────────────────────────
# Valeurs par défaut
# ──────────────────────────────────────────────────────────────────────────────

DEFAULT_CONFIG: dict[str, Any] = {
    "design": {
        "n_variants"  : 5,
        "min_length"  : 70,
        "max_length"  : 100,
        "pH"          : 7.4,
    },
    "rfdiffusion": {
        "backend"             : "boltzgen",  # "boltzgen" (défaut) | "auto" | "rfdiffusion" | "bindcraft"
        "fallback_to_rfdiffusion": True,     # Repli transparent sur RFdiffusion si BoltzGen/BindCraft absent
        "boltzgen_steps"      : ["design", "inverse_folding"],
        "boltzgen_3d_motif"   : True,
        "boltzgen_lock_fluorophore": True,
        "boltzgen_allosteric_distance": 6.8,
        "boltzgen_oversample_factor": 2.0,
        "boltzgen_max_r_over_rg": 0.88,
        "boltzgen_min_solid_angle_pct": 82.0,
        "boltzgen_workers"    : 0,           # 0 = auto-scaling VRAM (T4:1, L4:2, A100-40:4, A100-80/H100:4–6)
        "boltzgen_diffusion_batch_size": 0,  # 0 = auto-scaling VRAM & longueur AA (2–4, repli anti-OOM à 1)
        "model_weights"       : "weights/RFDiffusionAA_paper_weights.pt",
        "num_steps"           : 200,
        "noise_scale_ca"      : 1.0,
        "noise_scale_frame"   : 1.0,
        "contigs"             : "auto",
        "hotspot_residues"    : [],
        "auto_hotspots"       : True,
        "num_workers"         : 0,           # 0 = auto (6 workers sur A100-80GB, 3 sur A100-40GB, 2 sur L4/T4)
        "use_cuda"            : True,
        "seed"                : 42,
    },
    "proteinmpnn": {
        "model"               : "auto",      # "auto" | "ligandmpnn" | "proteinmpnn"
        "model_weights"       : "weights/ProteinMPNN_v_48_020.pt",
        "ligandmpnn_weights"  : "weights/ligandmpnn_v_32_010_25.pt",
        "solublempnn_weights" : "weights/solublempnn_v_48_020.pt",
        "sampling_temp"       : 0.1,
        "num_seq_per_target"  : 8,
        "backbone_noise"      : 0.00,
        "use_cuda"            : True,
        "seed"                : 42,
        "fix_motif"           : True,
        "ligand_cutoff"       : 8.0,
        "omit_aa"             : "C",
    },
    "alphafold": {
        "backend"             : "chai-1",   # "alphafold3" | "chai-1" | "esmfold"
        "model_dir"           : "weights/chai-1/",
        "num_trunk_recycles"  : 1,
        "num_diffn_samples"   : 3,
        "num_diffn_timesteps" : 200,
        "express_funnel"      : True,    # Entonnoir 2 vitesses : Passe 1 Express (1 sample, 60 pas) -> Passe 2 HQ Top-K
        "express_top_k"       : 8,       # Nombre de survivants promus en Haute Précision (3 samples, 200 pas)
        "express_diffn_samples": 1,
        "express_diffn_timesteps": 60,
        "express_min_plddt"   : 75.0,
        "use_esm_embeddings"  : True,
        "filter_native"       : True,
        "top_k_per_scaffold"  : 0,
        "use_cuda"            : True,
    },
    "pre_filter": {
        "enabled"             : True,    # Pré-filtrage CPU ultra-rapide avant envoi GPU
        "max_liabilities"     : 1,       # Tolérance 1 motif chimique fort (NG, DG, DP, poly>=5)
        "check_n_glyco"       : False,   # N-glycosylation N-X-S/T (True uniquement pour protéines sécrétées eucaryotes)
        "filter_cysteines"    : True,    # Règle universelle de consistance des Cys
        "min_net_charge"      : 0.8,     # Charge nette min à pH 7.4 (|q| >= 0.8)
        "avoid_neutral_pi"    : True,    # Évite pI neutre (7.1 - 7.7)
        "max_mpnn_score"      : 1.40,    # Score MPNN max toléré
        "top_k_per_scaffold"  : 3,       # Nombre max de séquences d'élite qualifiées par squelette
        "filter_native"       : True,    # Exclut seq_00 non optimisée
    },
    "validation": {
        "rmsd_threshold"            : 2.0,   # Å (RMSD Cα global)
        "motif_rmsd_threshold"      : 1.5,   # Å (RMSD Cα sur les résidus du motif fonctionnel)
        "plddt_threshold"           : 85.0,  # score AlphaFold (standard de novo petite molécule + ion)
        "clash_vdw_cutoff"          : 0.6,   # fraction de rayon de Van der Waals
        "max_clashes"               : 1,     # Seuil max de clashs stériques pour PASS (1 toléré avant relaxation, 0 = strict)
        "max_unpaired_cys"              : 0,     # Nombre maximal de cystéines orphelines (0 = tolérance zéro)
        "max_hydrophobic_sasa_pct"      : 35.0,  # Seuil max de surface hydrophobe (V, L, I, F, W, M en % de SASA)
        "max_sap_score"                 : 0.70,  # Score 3D SAP max (Spatial Aggregation Propensity — anti-patch hydrophobe)
        "max_coil_pct"                  : 45.0,  # Seuil max de boucles/régions non structurées (% Coil)
        "max_ramachandran_outliers_pct" : 2.0,   # Seuil max d'angles dièdres interdits (% Ramachandran outliers)
        "min_hbond_density"             : 0.15,  # Densité min de liaisons H (H-bonds / 100 Å² de ΔSASA)
        "max_liabilities"               : 1,     # Nombre max de pièges chimiques tolérés (NG, DG, DP...)
        "max_target_reporter_dist_a"    : 10.5,  # Distance max cible↔fluorophore (Å) pour un couplage allostérique réel
        "min_holo_photophysics"         : 35.0,  # Photophysique Holo min (0–100, bloque les fluorophores tordus/éteints)
        "min_ligand_burial_pct"         : 85.0,  # Enfouissement SASA Holo min (%, élimine les gouttières de surface)
        "min_allosteric_switch_for_pass": 20.0,  # Score Switch ON/OFF min (0–100) pour conserver PASS en mode biosenseur
        "require_boltz2_for_pass"       : True,  # Exige une validation Boltz-2 effective dès que Boltz-2 tourne dans le run
        "require_allostery_for_pass"    : True,  # Exige une validation ON/OFF effective en mode biosenseur dès que 3bis tourne
        "unconstrained_verify_top_k"    : 3,     # Vérification Chai-1 sans contraintes sur Top-3 finalistes
    },
    "refinement": {
        "enabled"              : True,   # Boucle itérative d'affinement ciblé (Auto-Refine)
        "cycles"               : 1,      # Nombre de cycles LigandMPNN (T=0.06) -> Chai-1
        "top_k"                : 3,      # Top-K champions quasi-PASS affinés par cycle
        "target_min_pass"      : 2,      # Déclenche si nb de PASS < target_min_pass
        "always_run"           : False,  # True = affiner même si target_min_pass déjà atteint
        "min_parent_plddt"     : 60.0,   # pLDDT min d'un parent éligible à l'affinement
        "lock_plddt_threshold" : 85.0,   # Verrouille les résidus propres avec pLDDT >= seuil
        "min_redesign_frac"    : 0.20,   # Fraction min de résidus non-motif ré-échantillonnés
        "max_redesign_frac"    : 0.55,   # Fraction max de résidus non-motif ré-échantillonnés
        "sampling_temp"        : 0.06,   # Température basse pour consolidation locale de la poche
        "num_seq_per_parent"   : 8,      # Séquences LigandMPNN générées par parent affiné
        "top_k_per_scaffold"   : 2,      # Séquences d'élite validées par Chai-1 par parent
        "unlock_weak_pocket"   : True,   # Libère la coquille fluorophore (≤ 6 Å) si Photo < 65 ou Burial < 75%
        "multistate_switch"    : True,   # Active le cycle multi-états ON/OFF (Holo/Apo) si Switch < target_min_switch
        "target_min_switch"    : 35.0,   # Score allostérique min (0–100) avant déclenchement multi-états
        "switch_top_k"         : 2,      # Top-K champions ré-optimisés pour le contraste ON/OFF
        "switch_sampling_temp" : 0.08,   # Température LigandMPNN pour le pont allostérique ON/OFF
        "switch_top_k_per_scaffold": 2,  # Séquences ON/OFF validées par Chai-1 (Holo + Apo)
        "differential_negative_design": True,  # Biais logits différentiel Holo − α·Apo − β·OffTarget via LigandMPNN/score.py
        "negative_design_alpha_apo": 0.50,     # Poids de contre-sélection sur l'état Apo (OFF)
        "negative_design_beta_offtarget": 0.30,# Poids de contre-sélection sur le compétiteur (ex. Mg2+)
        "photophysics_pocket_bias": True,      # Biais géométrique universel (étau π-π + pont H phénolate)
        "boltz2_maturation"    : True,   # Module 3quater : évolution dirigée locale poche (Top-2 consensus -> Boltz-2 batch)
        "maturation_cycles"    : 1,      # Cycles de maturation Boltz-2 (2 sur A100 si 0 élite après cycle 1)
        "maturation_top_k"     : 2,      # Champions consensus matures par run
        "maturation_sampling_temp": 0.25,# Température LigandMPNN pour la coquille fluo (évite doublons sur 4–12 AA)
        "maturation_num_seq_per_parent": 12, # Mutants générés par parent
        "maturation_batch_per_parent": 6,    # Mutants uniques criblés par parent en Boltz-2 batch
        "maturation_promote_top_k": 2,       # Meilleurs mutants promus en validation complète Chai-1 + Allostérie
        "maturation_target_bind_prob": 0.55, # Seuil P(bind) déjà atteint pour sauter 3quater
        "maturation_target_photo": 50.0,     # Seuil photophysique Holo déjà atteint pour sauter 3quater
        "surface_soluble_polish": True,      # Polissage ciblé SolubleMPNN des patchs hydrophobes SAP >= 0.45
        "surface_polish_sap_threshold": 0.45,
    },
    "allostery": {
        "enabled"          : True,   # Validation différentielle Apo vs Holo (ON/OFF) & sélectivité
        "top_k"            : 3,      # Nombre minimal de meilleurs candidats évalués en session batch GPU unique
        "include_all_passed": True,  # Inclut automatiquement tous les PASS géométriquement couplés (jusqu'à max_passed_eval)
        "max_passed_eval"  : 8,      # Plafond GPU max si un run génère de nombreux PASS couplés
        "check_apo"        : True,   # État OFF : replier sans la cible (vérifier fermeture dépendante de la cible)
        "check_competitor" : True,   # Contre-sélection : replier avec un compétiteur physiologique / leurre
        "competitor"       : "auto", # "auto" (ex: Zn2+->Mg2+, Ca2+->Mg2+), symbole métal ("MG","CA"), SMILES ou .sdf
    },
    "boltz2": {
        "enabled"          : True,   # Validation orthogonale & affinité quantitative ΔG / Kd (Boltz-2 MIT)
        "check_apo"        : True,   # Affinité différentielle Boltz-2 Apo (OFF) -> ΔP(bind), ΔΔG, Kd(Apo)/Kd(Holo)
        "top_k"            : 5,      # Top-K minimal candidats Chai-1 évalués en une session batch GPU unique
        "include_all_passed": True,  # Inclut automatiquement tous les PASS géométriquement couplés (jusqu'à max_passed_eval)
        "max_passed_eval"  : 12,     # Plafond GPU max si un run génère de nombreux PASS couplés
        "workers"          : 0,      # 0 = auto-scaling VRAM (T4:1, L4:2, A100-40:3, A100-80/H100:4 + anti-OOM auto)
        "recycling_steps"  : 3,      # Recycles PairFormer Boltz-2
        "sampling_steps"   : 100,    # Pas de diffusion Boltz-2 (100 = rapide & précis, 200 = production max)
        "diffusion_samples": 1,      # Échantillons par candidat
        "use_msa_server"   : False,  # False (msa: empty) optimal et 10x plus rapide pour les protéines de novo
        "boltz_bin"        : "",     # Chemin explicite vers CLI `boltz` (auto-détecté si vide)
        "cache_dir"        : "",     # Répertoire cache poids Boltz-2 (auto Drive sur Colab si vide)
    },
    "md": {
        "enabled"          : True,   # Module 4 : Relaxation OpenMM L-BFGS + Mini-MD 310 K (Holo vs Apo)
        "top_k"            : 4,      # Top-4 meilleurs candidats évalués (évite de rater un champion #3–#4)
        "include_all_passed": True,  # Couvre automatiquement tous les candidats PASS jusqu'à max_eval
        "max_eval"         : 6,      # Plafond GPU max (~4–6 min total sur A100)
        "workers"          : 0,      # 0 = auto-scaling VRAM × longueur AA (1–4 workers CUDA + anti-OOM séquentiel)
        "md_ns"            : 1.0,    # Durée de production MD par état (ns, solvant implicite GBn2 à 310 K)
        "temperature_k"    : 310.0,  # Température physiologique (37 °C)
        "n_frames"         : 20,     # Nombre de snapshots analysés sur la trajectoire
        "check_apo"        : True,   # Simule aussi l'état OFF (Apo) en mode biosenseur (ΔLig_RMSD & ΔPhoto)
        "deprotonate_fluorophore_phenolate": True,  # Ionise DFHBI/DFHBI-1T/DFHO en phénolate (-O⁻, -1) à pH >= 6.8
        "ecc_charge_scale" : 0.75,   # Correction ECC (0.75× sur ions divalents +2→+1.5 et anions -1→-0.75)
        "explicit_solvent_enabled": False,          # Validation finale en eau explicite TIP3P + NaCl (OFF par défaut)
        "explicit_solvent_top_k"  : 2,              # Top-K finalistes validés en eau explicite après screening GBn2
        "explicit_solvent_md_ns"  : 1.0,            # Durée de production NPT en eau explicite (ns)
        "explicit_solvent_ionic_strength_m": 0.15,  # Force ionique NaCl physiologique (0.15 M = 150 mM)
        "explicit_solvent_padding_nm": 1.0,         # Marge de boîte d'eau périodique autour du complexe (nm)
    },
}


# ──────────────────────────────────────────────────────────────────────────────
# API publique
# ──────────────────────────────────────────────────────────────────────────────

def load_config(config_path: Path) -> dict[str, Any]:
    """
    Charge le fichier YAML et le fusionne avec la configuration par défaut.

    Les valeurs présentes dans le YAML ont la priorité sur les valeurs par
    défaut, permettant de ne surcharger que les paramètres souhaités.

    Parameters
    ----------
    config_path : Path
        Chemin vers le fichier ``default.yaml`` (ou tout autre fichier YAML).

    Returns
    -------
    dict[str, Any]
        Configuration complète et fusionnée.
    """
    cfg = copy.deepcopy(DEFAULT_CONFIG)

    if not config_path.exists():
        raise FileNotFoundError(
            f"[CONFIG] Fichier de configuration introuvable : {config_path}\n"
            "Créez le fichier ou copiez 'inputs/configs/default.yaml'."
        )

    with config_path.open("r", encoding="utf-8") as fh:
        user_cfg = yaml.safe_load(fh) or {}

    _deep_merge(cfg, user_cfg)
    return cfg


def validate_config(cfg: dict[str, Any]) -> None:
    """
    Valide les contraintes critiques de la configuration.

    Raises
    ------
    ValueError
        Si une valeur obligatoire est manquante ou hors plage.
    """
    design = cfg.get("design", {})

    n = design.get("n_variants", 0)
    if not (1 <= n <= 50):
        raise ValueError(f"[CONFIG] n_variants={n} doit être compris entre 1 et 50.")

    lo, hi = design.get("min_length", 0), design.get("max_length", 0)
    if lo >= hi:
        raise ValueError(
            f"[CONFIG] min_length ({lo}) doit être strictement inférieur à max_length ({hi})."
        )
    if lo < 30 or hi > 500:
        raise ValueError(
            f"[CONFIG] Longueur protéique ({lo}–{hi} AA) hors de la plage raisonnable [30–500]."
        )

    ph = design.get("pH", 7.0)
    if not (4.0 <= ph <= 10.0):
        raise ValueError(f"[CONFIG] pH={ph} hors de la plage physio-chimique acceptable [4.0–10.0].")

    val = cfg.get("validation", {})
    if val.get("rmsd_threshold", 0) <= 0:
        raise ValueError("[CONFIG] rmsd_threshold doit être un nombre positif (en Å).")
    if not (0 < val.get("plddt_threshold", 0) <= 100):
        raise ValueError("[CONFIG] plddt_threshold doit être dans l'intervalle (0, 100].")


# ──────────────────────────────────────────────────────────────────────────────
# Interne
# ──────────────────────────────────────────────────────────────────────────────

def _deep_merge(base: dict, override: dict) -> None:
    """Fusionne ``override`` dans ``base`` en profondeur (in-place)."""
    for key, value in override.items():
        if key in base and isinstance(base[key], dict) and isinstance(value, dict):
            _deep_merge(base[key], value)
        else:
            base[key] = value
