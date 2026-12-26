"""
optobind_ai.modules.md_relax
============================
Module 4 — Wet-Lab Readiness : Relaxation OpenMM & Mini-Dynamique Moléculaire
(310 K, Holo vs Apo).

Objectif scientifique :
  Chai-1 et Boltz-2 sont des modèles de diffusion statiques (0 K, sans solvant).
  Un complexe peut sembler bien posé sur un snapshot statique et expulser son
  fluorophore en 500 ps à 310 K — ou à l'inverse présenter 1 clash stérique isolé
  qui disparaît instantanément en 50 pas de minimisation d'énergie.

Architecture universelle (zéro dépendance Conda/AmberTools requise) :
  1. **Sélection adaptative** : ``top_k = 4`` par défaut + ``include_all_passed = True``
     (plafond ``max_eval = 6``) afin de ne jamais rater un bon candidat classé #3–#6.
  2. **Paramétrisation universelle de tout ligand/fluorophore** :
     - Utilise ``openmmforcefields`` (OpenFF / GAFF2) si présent,
     - Sinon génère dynamiquement un template OpenMM XML valide à partir de **RDKit**
       (charges Gasteiger normalisées, géométrie d'équilibre 3D, Lennard-Jones UFF,
       dièdres aromatiques rigides + pont méthine souple pour capturer le TICT) et
       couple en natif avec ``amber14-all.xml`` + solvant implicite ``implicit/gbn2.xml``.
  3. **Protocole en 2 temps (Holo + Apo)** :
     - **4A — Minimisation L-BFGS** : supprime les clashs de diffusion et exporte
       ``pred_minimized.pdb``.
     - **4B — Mini-MD à 310 K** (``md_ns = 1.0`` ns par défaut, ``dt = 2 fs``,
       solvant implicite GBn2, ressorts harmoniques doux sur les liaisons métal) :
       mesure ``md_holo_lig_rmsd_a``, ``md_holo_prot_rmsd_a``, ``md_holo_photo_mean``,
       le contraste dynamique ON/OFF (``md_apo_lig_rmsd_a``, ``md_delta_lig_rmsd_a``,
       ``md_delta_photo``) et le score synthétique ``md_stability_score`` (0–100).
"""

from __future__ import annotations

import csv
import json
import logging
import math
import re
import shutil
import time
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

import numpy as np

from optobind_ai.modules.biophysics import (
    ALL_METAL_SYMBOLS,
    analyze_fluorophore_photophysics,
    analyze_metal_coordination,
    detect_target_metals,
)
from optobind_ai.modules.pdb_builder import extract_biosensor_metadata
from optobind_ai.utils.io_helpers import ValidationResult


# Paramètres Lennard-Jones UFF (sigma en nm, epsilon en kJ/mol) + rayons GBSA (nm) par élément
_UFF_LJ_PARAMS: dict[str, tuple[float, float, float, float]] = {
    # elem: (sigma_nm, epsilon_kj_mol, gbsa_radius_nm, gbsa_scale)
    "H":  (0.2571, 0.184, 0.120, 0.85),
    "C":  (0.3431, 0.439, 0.170, 0.72),
    "N":  (0.3261, 0.289, 0.155, 0.79),
    "O":  (0.3118, 0.251, 0.150, 0.85),
    "F":  (0.2997, 0.209, 0.147, 0.88),
    "P":  (0.3695, 1.276, 0.185, 0.86),
    "S":  (0.3595, 1.146, 0.180, 0.96),
    "CL": (0.3516, 0.950, 0.175, 0.80),
    "BR": (0.3732, 1.050, 0.185, 0.80),
    "I":  (0.4009, 1.418, 0.198, 0.80),
    "B":  (0.3638, 0.753, 0.180, 0.72),
    "SI": (0.3826, 1.682, 0.210, 0.80),
}

_MASS_BY_ELEM: dict[str, float] = {
    "H": 1.008, "C": 12.011, "N": 14.007, "O": 15.999, "F": 18.998,
    "P": 30.974, "S": 32.060, "CL": 35.450, "BR": 79.904, "I": 126.904,
    "B": 10.811, "SI": 28.085,
}

# Mapping résidus métalliques reconnus nativement par amber14-all.xml / implicit/gbn2.xml
_AMBER_METAL_RESNAMES: dict[str, tuple[str, float, float, float]] = {
    # elem: (resname_amber, charge, sigma_nm, epsilon_kj)
    "ZN": ("ZN", 2.0, 0.1960, 0.0523),
    "CA": ("CA", 2.0, 0.2640, 1.8828),
    "MG": ("MG", 2.0, 0.1412, 3.7438),
    "FE": ("FE", 2.0, 0.2138, 0.0544),
    "MN": ("MN", 2.0, 0.2350, 0.0544),
    "CU": ("CU", 2.0, 0.2050, 0.0544),
    "CO": ("CO", 2.0, 0.2050, 0.0544),
    "NI": ("NI", 2.0, 0.2050, 0.0544),
}

_METAL_MASS_BY_ELEM: dict[str, float] = {
    "ZN": 65.380,
    "CA": 40.078,
    "MG": 24.305,
    "FE": 55.845,
    "MN": 54.938,
    "CU": 63.546,
    "CO": 58.933,
    "NI": 58.693,
}

# Facteur ECC (Electronic Continuum Correction : 1 / sqrt(eps_el ≈ 1.78) ≈ 0.75)
# Atténue la sur-liaison électrostatique des ions divalents (+2 -> +1.5) et anions (-1 -> -0.75)
# en champ de force non-polarisable (Amber14 + solvant implicite GBn2).
DEFAULT_ECC_CHARGE_SCALE: float = 0.75


def is_openmm_available() -> bool:
    """Retourne True si OpenMM est importable dans l'environnement Python actif."""
    try:
        import openmm  # noqa: F401
        import openmm.app  # noqa: F401
        return True
    except Exception:
        return False


def detect_optimal_md_parallelism(
    n_tasks                : int,
    max_seq_len            : int,
    *,
    use_cuda               : bool = True,
    cfg                    : dict[str, Any] | None = None,
    free_vram_gb_override  : float | None = None,
    total_vram_gb_override : float | None = None,
) -> int:
    """
    Calcule le nombre optimal de simulations **OpenMM GBn2** concurrentes en croisant
    **VRAM libre GPU** et **longueur de protéine (AA)** (car GBn2 croît quadratiquement
    avec le nombre d'atomes ~ 16 × L_AA) :

      - ``<= 200 AA`` : A100-40/80/H100 → `4w` | L4 → `2w` | T4 → `1w`
      - ``201–400 AA`` : A100-80/H100 → `3w` | A100-40 → `2w` | L4/T4 → `1w`
      - ``401–700 AA`` : A100-80/H100 → `2w` | A100-40/L4/T4 → `1w`
      - ``> 700 AA`` ou CPU : `1w` (OpenMM CPU utilise déjà tous les cœurs OpenMP)
    """
    if n_tasks <= 1 or not use_cuda:
        return 1

    cfg_d = cfg or {}
    exp_w = cfg_d.get("workers", cfg_d.get("md_workers"))
    if exp_w is not None and str(exp_w).strip().lower() not in ("", "0", "auto", "none"):
        try:
            iv = int(exp_w)
            if iv > 0:
                return max(1, min(iv, n_tasks))
        except (TypeError, ValueError):
            pass

    if free_vram_gb_override is not None or total_vram_gb_override is not None:
        free_gb = float(free_vram_gb_override or 0.0)
        total_gb = float(total_vram_gb_override or free_gb)
    else:
        from optobind_ai.modules.generators import detect_gpu_vram_gb
        free_gb, total_gb, _ = detect_gpu_vram_gb()

    avail_gb = free_gb if free_gb > 0.0 else total_gb
    if avail_gb <= 0.0:
        return 1

    if max_seq_len <= 200:
        if avail_gb >= 72.0 and n_tasks >= 8:
            workers = 8  # A100-80 Go / H100 : 1 vague CUDA unique pour 8 sims Holo+Apo (~8 Go / 80 Go)
        elif avail_gb >= 65.0:
            workers = 6
        elif avail_gb >= 34.0:
            workers = 4  # A100-40 Go : 4 sims GBn2 sans contention CUDA (~300s vs 622s à 8w)
        elif avail_gb >= 19.0:
            workers = 2
        else:
            workers = 1
    elif max_seq_len <= 400:
        if avail_gb >= 65.0:
            workers = 3
        elif avail_gb >= 34.0:
            workers = 2
        else:
            workers = 1
    elif max_seq_len <= 700:
        workers = 2 if avail_gb >= 65.0 else 1
    else:
        workers = 1

    return max(1, min(workers, n_tasks))


# ──────────────────────────────────────────────────────────────────────────────
# 1. Scoring synthétique & Sélection adaptative des candidats (Top-4 / tous PASS)
# ──────────────────────────────────────────────────────────────────────────────

def compute_md_dynamic_photo_score(
    photo_scores: list[float],
    twist_angles: list[float] | None = None,
) -> dict[str, float | None]:
    """
    Agrège la photophysique dynamique sur la trajectoire MD thermalisée à 310 K :
      - ``photo_raw_mean`` : moyenne des scores photophysiques par frame,
      - ``twist_mean_deg`` : angle moyen de torsion du pont méthine (°, 0° = parfaitement plan),
      - ``twist_std_deg`` : écart-type temporel de l'angle de torsion méthine (rigidité TICT),
      - ``planar_15_frac`` / ``planar_15_pct`` : fraction (%) de frames dans la fenêtre radiative
        stricte du DFHBI (``|twist| <= 15°``),
      - ``planar_frame_frac`` : fraction de frames quasi-planes (``|twist| <= 25°``),
      - ``photo_mean`` : score dynamique effectif modulé par la rigidité angulaire
        (un chromophore oscillant librement ``σ > 10°`` est pénalisé jusqu'à ``×0.55``).
    """
    if not photo_scores and not twist_angles:
        return {
            "photo_mean": None,
            "photo_raw_mean": None,
            "twist_mean_deg": None,
            "twist_std_deg": None,
            "planar_15_frac": None,
            "planar_15_pct": None,
            "planar_frame_frac": None,
        }
    twist_mean: float | None = None
    twist_std: float | None = None
    planar_15_frac: float | None = None
    planar_15_pct: float | None = None
    planar_frac: float | None = None
    rigidity_factor = 1.0
    if twist_angles:
        vals_t = [abs(float(t)) for t in twist_angles]
        twist_mean = round(float(np.mean(vals_t)), 1)
        planar_15_frac = round(sum(1 for t in vals_t if t <= 15.0) / len(vals_t), 3)
        planar_15_pct = round(100.0 * planar_15_frac, 1)
        planar_frac = round(sum(1 for t in vals_t if t <= 25.0) / len(vals_t), 2)
        if len(vals_t) >= 2:
            twist_std = round(float(np.std(vals_t)), 1)
            rigidity_factor = max(0.55, min(1.0, 1.0 - max(0.0, twist_std - 10.0) / 35.0))
    if not photo_scores:
        return {
            "photo_mean": None,
            "photo_raw_mean": None,
            "twist_mean_deg": twist_mean,
            "twist_std_deg": twist_std,
            "planar_15_frac": planar_15_frac,
            "planar_15_pct": planar_15_pct,
            "planar_frame_frac": planar_frac,
        }
    raw_mean = float(np.mean(photo_scores))
    eff_mean = round(max(0.0, min(100.0, raw_mean * rigidity_factor)), 1)
    return {
        "photo_mean": eff_mean,
        "photo_raw_mean": round(raw_mean, 1),
        "twist_mean_deg": twist_mean,
        "twist_std_deg": twist_std,
        "planar_15_frac": planar_15_frac,
        "planar_15_pct": planar_15_pct,
        "planar_frame_frac": planar_frac,
    }


def compute_md_stability_score(
    *,
    holo_prot_rmsd_a    : float | None,
    holo_lig_rmsd_a     : float | None,
    holo_photo_mean     : float | None = None,
    apo_lig_rmsd_a      : float | None = None,
    apo_photo_mean      : float | None = None,
    holo_twist_mean_deg : float | None = None,
    apo_twist_mean_deg  : float | None = None,
    holo_clashes        : int = 0,
    scoring_weights     : dict[str, float] | None = None,
) -> float:
    """
    Calcule le score **Wet-Lab Readiness MD (0–100)** à partir de la trajectoire
    à 310 K :
      - **35 pts** : rétention du fluorophore en Holo (``lig_rmsd <= 1.5 Å`` = 100%, ``>= 5.0 Å`` = 0%)
      - **25 pts** : stabilité du squelette protéique en Holo (``prot_rmsd <= 1.5 Å`` = 100%, ``>= 4.5 Å`` = 0%)
      - **20 pts** : photophysique dynamique moyenne en Holo (``photo_mean / 75``)
      - **20 pts** : contraste dynamique ON/OFF Holo vs Apo (``Δlig_rmsd``, ``Δphoto``, et ``Δtwist`` méthine)
      - Malus ``-8 pts`` par clash résiduel post-relaxation OpenMM.
    """
    def _cl(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
        return max(lo, min(hi, v))

    w = scoring_weights or {}
    w_lig = float(w.get("holo_lig_rmsd", 35.0))
    w_prot = float(w.get("holo_prot_rmsd", 25.0))
    w_photo = float(w.get("holo_photo_mean", 20.0))
    w_on_off = float(w.get("on_off_contrast", 20.0))
    p_clash = float(w.get("penalty_clash", 8.0))

    total_w = 0.0
    acc = 0.0

    if holo_lig_rmsd_a is not None and math.isfinite(holo_lig_rmsd_a):
        acc += w_lig * _cl(1.0 - max(0.0, holo_lig_rmsd_a - 1.5) / 3.5)
        total_w += w_lig
    if holo_prot_rmsd_a is not None and math.isfinite(holo_prot_rmsd_a):
        acc += w_prot * _cl(1.0 - max(0.0, holo_prot_rmsd_a - 1.5) / 3.0)
        total_w += w_prot
    if holo_photo_mean is not None and math.isfinite(holo_photo_mean):
        acc += w_photo * _cl(holo_photo_mean / 75.0)
        total_w += w_photo

    # Contraste dynamique ON/OFF (si état Apo simulé)
    dyn_parts: list[float] = []
    if (
        apo_lig_rmsd_a is not None
        and holo_lig_rmsd_a is not None
        and math.isfinite(apo_lig_rmsd_a)
        and math.isfinite(holo_lig_rmsd_a)
    ):
        delta_lig = apo_lig_rmsd_a - holo_lig_rmsd_a
        dyn_parts.append(_cl(delta_lig / 2.5))
    if (
        apo_photo_mean is not None
        and holo_photo_mean is not None
        and math.isfinite(apo_photo_mean)
        and math.isfinite(holo_photo_mean)
    ):
        delta_p = holo_photo_mean - apo_photo_mean
        dyn_parts.append(_cl(delta_p / 25.0))
    if (
        apo_twist_mean_deg is not None
        and holo_twist_mean_deg is not None
        and math.isfinite(apo_twist_mean_deg)
        and math.isfinite(holo_twist_mean_deg)
    ):
        # Verrouillage planaire ON/OFF : Apo tordu (> Holo plan) => ΔTwist > 0
        delta_tw = apo_twist_mean_deg - holo_twist_mean_deg
        dyn_parts.append(_cl(delta_tw / 20.0))
    if dyn_parts:
        acc += w_on_off * (sum(dyn_parts) / len(dyn_parts))
        total_w += w_on_off

    if total_w <= 0.0:
        return 0.0

    raw = 100.0 * (acc / total_w) - p_clash * max(0, int(holo_clashes))
    return round(_cl(raw, 0.0, 100.0), 1)


def select_md_candidates(
    validation_results : list[ValidationResult],
    cfg                : dict[str, Any] | None = None,
    target_pdb         : Path | None = None,
) -> list[ValidationResult]:
    """
    Sélectionne de manière adaptative les candidats envoyés en **Module 4 (OpenMM + Mini-MD)** :
      - ``top_k = 4`` par défaut (suffisamment large pour ne pas rater un champion classé #3–#4),
      - ``include_all_passed = True`` : inclut automatiquement **tous** les candidats ``PASS``
        jusqu'à ``max_eval`` (défaut `6`),
      - Priorise les candidats ``PASS``, puis les candidats géométriquement couplés
        (métal intact + ``Met–Lig <= 10.5 Å``) classés par consensus Boltz-2 et score composite.
    """
    from optobind_ai.modules.validation import is_geometrically_viable_biosensor
    from optobind_ai.utils.io_helpers import select_diverse_top_k

    eligible = [v for v in validation_results if v.pdb_path and Path(v.pdb_path).is_file()]
    if not eligible:
        return []

    cfg_d = cfg or {}
    md_cfg = cfg_d.get("md", {}) or {}
    val_cfg = cfg_d.get("validation", {}) or {}
    top_k = max(1, int(md_cfg.get("top_k", 4)))
    include_all_passed = bool(md_cfg.get("include_all_passed", True))
    max_eval = max(top_k, int(md_cfg.get("max_eval", 6)))

    has_metal = bool(target_pdb and Path(target_pdb).is_file() and detect_target_metals(Path(target_pdb)))
    min_metal = int(val_cfg.get("min_metal_coord", 2))
    max_dist = float(val_cfg.get("max_target_reporter_dist_a", 10.5))

    def _viable(v: ValidationResult) -> bool:
        return is_geometrically_viable_biosensor(
            v,
            has_metal_target=has_metal,
            min_metal_bonds=min_metal,
            max_target_reporter_dist_a=max_dist,
        )

    def _near_viable(v: ValidationResult) -> bool:
        return is_geometrically_viable_biosensor(
            v,
            has_metal_target=has_metal,
            min_metal_bonds=min_metal,
            max_target_reporter_dist_a=max_dist + 2.5,
        )

    any_b2 = any(
        v.boltz2_consensus_score is not None
        or v.boltz2_ligand_shift_a is not None
        or v.boltz2_bind_prob is not None
        for v in eligible
    )
    any_allo = any(
        v.allosteric_switch_score is not None or v.delta_photophysics_on_off is not None
        for v in eligible
    )

    def _b2_validated(v: ValidationResult) -> int:
        if not any_b2:
            return 1
        return 1 if (
            v.boltz2_consensus_score is not None
            or v.boltz2_ligand_shift_a is not None
            or v.boltz2_bind_prob is not None
        ) else 0

    def _allo_validated(v: ValidationResult) -> int:
        if not any_allo:
            return 1
        return 1 if (
            v.allosteric_switch_score is not None
            or v.delta_photophysics_on_off is not None
        ) else 0

    def _clashes_ok(v: ValidationResult) -> int:
        return 1 if int(v.n_clashes or 0) <= 1 else 0

    def _burial_ok(v: ValidationResult) -> int:
        if v.ligand_burial_pct is None:
            return 1
        return 1 if float(v.ligand_burial_pct) >= 85.0 else 0

    def _fold_consensus_ok(v: ValidationResult) -> int:
        if v.boltz2_chai_rmsd is not None and float(v.boltz2_chai_rmsd) > 3.0:
            return 0
        if v.rmsd is not None and math.isfinite(float(v.rmsd)) and float(v.rmsd) > 2.5:
            return 0
        return 1

    def _pose_tight_ok(v: ValidationResult) -> int:
        if v.boltz2_ligand_shift_a is None:
            return 0
        return 1 if float(v.boltz2_ligand_shift_a) <= 2.5 else 0

    def _pose_ok(v: ValidationResult) -> int:
        # Exclut les désaccords majeurs de poche Boltz-2 vs Chai-1 (ex. LigΔ = 6.9 Å ou 20.6 Å)
        # ET évite qu'un candidat jamais passé dans Boltz-2 (None) passe devant un candidat validé.
        if v.boltz2_ligand_shift_a is None:
            return 0 if any_b2 else 1
        return 1 if float(v.boltz2_ligand_shift_a) <= 4.5 else 0

    def _positive_switch_ok(v: ValidationResult) -> int:
        # Évite d'envoyer en MD un biosenseur inversé (ΔPhoto < 0) ou non testé en Allostérie
        # quand d'autres candidats ont un vrai switch positif vérifié.
        if v.delta_photophysics_on_off is None:
            return 0 if any_allo else 1
        return 1 if float(v.delta_photophysics_on_off) > 0.0 else 0

    def _md_blend_score(v: ValidationResult) -> float:
        b2 = float(v.boltz2_consensus_score or 0.0)
        comp = float(v.composite_score or 0.0)
        sw = float(v.allosteric_switch_score or 0.0)
        photo = float(v.photophysics_score or 0.0)
        prob_bonus = 15.0 * float(v.boltz2_bind_prob or 0.0)
        return round(0.40 * b2 + 0.30 * comp + 0.18 * sw + 0.12 * photo + prob_bonus, 2)

    ranked = sorted(
        eligible,
        key=lambda v: (
            1 if v.passed else 0,
            1 if (
                _viable(v)
                and _b2_validated(v)
                and _allo_validated(v)
                and _clashes_ok(v)
                and _burial_ok(v)
                and _fold_consensus_ok(v)
                and _pose_ok(v)
                and _positive_switch_ok(v)
            ) else 0,
            1 if (
                _viable(v)
                and _b2_validated(v)
                and _clashes_ok(v)
                and _fold_consensus_ok(v)
                and _pose_ok(v)
                and _positive_switch_ok(v)
            ) else 0,
            1 if (
                _near_viable(v)
                and _b2_validated(v)
                and _fold_consensus_ok(v)
                and _pose_tight_ok(v)
                and _positive_switch_ok(v)
            ) else 0,
            1 if (_b2_validated(v) and _pose_ok(v) and _positive_switch_ok(v) and _fold_consensus_ok(v)) else 0,
            _b2_validated(v),
            _allo_validated(v),
            1 if _viable(v) else 0,
            _clashes_ok(v),
            _burial_ok(v),
            _fold_consensus_ok(v),
            _pose_ok(v),
            _positive_switch_ok(v),
            _md_blend_score(v),
            float(v.plddt_mean or 0.0),
        ),
        reverse=True,
    )
    must_include: list[ValidationResult] = []
    sw_viable = [
        v for v in eligible
        if _viable(v)
        and _b2_validated(v) == 1
        and _clashes_ok(v) == 1
        and _fold_consensus_ok(v) == 1
        and _pose_ok(v) == 1
        and _positive_switch_ok(v) == 1
        and v.allosteric_switch_score is not None
        and float(v.allosteric_switch_score) >= 20.0
    ]
    if sw_viable:
        # 1. Meilleur champion combiné Boltz-2 + Switch positif (pose <= 4.5 Å, ΔPhoto > 0)
        b2_sw = [v for v in sw_viable if v.boltz2_consensus_score is not None]
        if b2_sw:
            best_combo = max(
                b2_sw,
                key=lambda v: (
                    _pose_tight_ok(v),
                    1 if (v.boltz2_bind_prob is not None and float(v.boltz2_bind_prob) >= 0.45) else 0,
                    float(v.boltz2_consensus_score or 0.0) + 0.5 * float(v.allosteric_switch_score or 0.0),
                    float(v.composite_score or 0.0),
                ),
            )
            must_include.append(best_combo)
            # 1b. Meilleur couple Affinité Boltz-2 + Photophysique (ex. Kd bas + Photo élevée + ΔPhoto > 0)
            best_aff_photo = max(
                b2_sw,
                key=lambda v: (
                    _burial_ok(v),
                    40.0 * float(v.boltz2_bind_prob or 0.0)
                    + 0.45 * float(v.photophysics_score or 0.0)
                    + 0.35 * float(v.delta_photophysics_on_off or 0.0)
                    + 0.25 * float(v.boltz2_consensus_score or 0.0),
                    float(v.composite_score or 0.0),
                ),
            )
            if best_aff_photo not in must_include:
                must_include.append(best_aff_photo)
        # 2. Meilleur Switch pur positif (pose cohérente)
        best_sw = max(
            sw_viable,
            key=lambda v: (
                float(v.allosteric_switch_score or 0.0),
                float(v.boltz2_consensus_score or 0.0),
                float(v.composite_score or 0.0),
            ),
        )
        if best_sw not in must_include:
            must_include.append(best_sw)

    # 3. Garantir aussi le meilleur variant consensus serré (LigΔ <= 2.5 Å, ΔPhoto > 0, ex. Maturation 3xx)
    tight_consensus_pool = [
        v for v in eligible
        if _near_viable(v)
        and _b2_validated(v) == 1
        and _clashes_ok(v) == 1
        and _fold_consensus_ok(v) == 1
        and _pose_tight_ok(v) == 1
        and _positive_switch_ok(v) == 1
    ]
    if tight_consensus_pool:
        best_tight = max(
            tight_consensus_pool,
            key=lambda v: (
                1 if _viable(v) else 0,
                1 if (v.boltz2_bind_prob is not None and float(v.boltz2_bind_prob) >= 0.45) else 0,
                _md_blend_score(v),
                float(v.composite_score or 0.0),
            ),
        )
        if best_tight not in must_include:
            must_include.append(best_tight)

    # Éviter que la diversité de lignée envoie des rejets non validés (Boltz2=N/A, clashes>1,
    # LigΔ>4.5 Å, ΔPhoto<=0) en MD alors que des finalistes cohérents existent déjà.
    coherent_tier = [
        v for v in ranked
        if v.passed or (
            _b2_validated(v) == 1
            and _clashes_ok(v) == 1
            and _fold_consensus_ok(v) == 1
            and _pose_ok(v) == 1
            and _positive_switch_ok(v) == 1
        )
    ]
    validated_tier = [v for v in ranked if v.passed or _b2_validated(v) == 1]

    if len(coherent_tier) >= top_k:
        primary_pool = coherent_tier
    elif len(validated_tier) >= top_k:
        primary_pool = validated_tier
    else:
        primary_pool = ranked

    selected = select_diverse_top_k(
        primary_pool,
        top_k=top_k,
        must_include=must_include,
        include_all_passed=include_all_passed,
        viable_fn=None,
        max_total=max_eval,
    )
    if len(selected) < top_k:
        for cand in ranked:
            if cand not in selected:
                selected.append(cand)
                if len(selected) >= top_k:
                    break
    return selected


# ──────────────────────────────────────────────────────────────────────────────
# 2. Générateur Universel de Template OpenMM XML depuis RDKit (tout fluorophore)
# ──────────────────────────────────────────────────────────────────────────────

def deprotonate_fluorogenic_phenolate(
    mol: Any,
    *,
    ph: float = 7.4,
) -> tuple[Any, bool]:
    """
    Ionise chimiquement le phénol acide des fluorophores fluorogéniques de type
    **DFHBI / DFHBI-1T / DFHO / HBI / coumarine** (pKa ≈ 5.4–6.5) en **anion phénolate
    (``-O⁻``, charge formelle ``-1``)** à pH physiologique (``pH >= 6.8``).

    Préserve exactement le conformère 3D de tous les atomes conservés (l'atome H
    phénolique est retiré proprement) afin que le champ de force OpenMM GBn2 modélise
    l'attraction électrostatique réelle avec les donneurs polaires/basiques (Lys/Arg/His)
    et l'ion métallique voisin (Ca²⁺/Zn²⁺).
    """
    from rdkit import Chem

    if mol is None or float(ph) < 6.8:
        return mol, False
    try:
        if Chem.GetFormalCharge(mol) != 0:
            return mol, False
    except Exception:
        return mol, False

    # Motifs SMARTS ciblant strictement les phénols acides fluorogéniques (pKa <= 6.8) :
    #   1. Phénol ortho-halogéné (DFHBI / DFHBI-1T / DFHO : 2,6-difluoro-4-hydroxybenzylidène, pKa ~5.4)
    #   2. Phénol conjugué push-pull para-méthine-carbonyle / imidazolinone (HBI / HBC / GFP-like)
    acidic_phenol_smarts = (
        "[OX2H1]c1c([F,Cl,Br])cccc1",
        "[OX2H1]c1c([F,Cl,Br])cc(*)cc1[F,Cl,Br]",
        "[OX2H1]c1ccc(C=C2C(=O)N=CN2)cc1",
        "[OX2H1]c1ccc(C=CC(=O))cc1",
    )
    target_o_idx: int | None = None
    for sma in acidic_phenol_smarts:
        pat = Chem.MolFromSmarts(sma)
        if pat is None:
            continue
        match = mol.GetSubstructMatch(pat)
        if match:
            target_o_idx = int(match[0])
            break
    if target_o_idx is None:
        return mol, False

    try:
        rw = Chem.RWMol(mol)
        o_atom = rw.GetAtomWithIdx(target_o_idx)
        # Identifier l'hydrogène explicite éventuellement lié à cet oxygène phénolique
        h_indices = [nb.GetIdx() for nb in o_atom.GetNeighbors() if nb.GetAtomicNum() == 1]
        o_atom.SetFormalCharge(-1)
        o_atom.SetNumExplicitHs(0)
        o_atom.SetNoImplicit(True)
        for h_idx in sorted(h_indices, reverse=True):
            rw.RemoveAtom(h_idx)
        out_mol = rw.GetMol()
        Chem.SanitizeMol(out_mol)
        return out_mol, True
    except Exception:
        return mol, False


def build_rdkit_ligand_openmm_xml(
    mol              : Any,
    resname          : str = "LIG",
    type_prefix      : str = "L",
    ecc_charge_scale : float = DEFAULT_ECC_CHARGE_SCALE,
) -> tuple[str, list[str]]:
    """
    Construit un fichier XML de champ de force **OpenMM** complet et autonome pour
    **n'importe quelle petite molécule / fluorophore** à partir d'un ``rdkit.Chem.Mol`` 3D
    hydrogéné :
      - Charges partielles Gasteiger normalisées sur la charge formelle exacte
        (avec correction ECC ``ecc_charge_scale=0.75`` pour les ligands ionisés
        tels que le phénolate anionique ``-O⁻`` : charge nette ``-0.75e``),
      - Paramètres Lennard-Jones UFF + rayons GBSA (compatibles ``implicit/gbn2`` & ``obc2``),
      - Liaisons harmoniques, angles de valence et dièdres (cycles aromatiques rigides,
        liaisons exocycliques conjuguées réalistes permettant la dynamique TICT).

    Returns
    -------
    tuple[str, list[str]]
        ``(xml_string, atom_names)`` dans l'ordre exact des atomes de ``mol``.
    """
    from rdkit import Chem
    from rdkit.Chem import AllChem, rdMolTransforms

    if mol.GetNumConformers() == 0:
        AllChem.EmbedMolecule(mol, randomSeed=42)
    conf = mol.GetConformer()

    # Charges Gasteiger robustes normalisées sur la charge formelle totale
    formal_total = float(Chem.GetFormalCharge(mol))
    ecc_scale = max(0.5, min(1.0, float(ecc_charge_scale)))
    apply_ecc = abs(formal_total) >= 0.5 and ecc_scale < 0.999
    target_total = round(formal_total * ecc_scale, 5) if apply_ecc else formal_total
    try:
        AllChem.ComputeGasteigerCharges(mol)
        charges: list[float] = []
        for a in mol.GetAtoms():
            q = float(a.GetProp("_GasteigerCharge")) if a.HasProp("_GasteigerCharge") else 0.0
            charges.append(q if math.isfinite(q) else 0.0)
    except Exception:
        charges = [0.0] * mol.GetNumAtoms()

    if charges:
        corr = (formal_total - sum(charges)) / float(len(charges))
        charges = [q + corr for q in charges]
        if apply_ecc:
            charges = [q * ecc_scale for q in charges]
        charges = [round(q, 5) for q in charges]
        # Ajuster le dernier atome pour que la somme soit exacte à 1e-5 près
        charges[-1] = round(charges[-1] + (target_total - sum(charges)), 5)

    # Noms d'atomes uniques <= 4 caractères (strict PDB)
    elem_counts: dict[str, int] = {}
    atom_names: list[str] = []
    atom_types: list[str] = []
    for idx, atom in enumerate(mol.GetAtoms()):
        el = atom.GetSymbol().upper()
        elem_counts[el] = elem_counts.get(el, 0) + 1
        aname = f"{el[:2]}{elem_counts[el]}"[:4]
        if aname in atom_names:
            aname = f"{el[:1]}{idx + 1}"[:4]
        atom_names.append(aname)
        atom_types.append(f"{type_prefix}_{resname}_{idx}")

    root = ET.Element("ForceField")

    # 1. AtomTypes
    at_el = ET.SubElement(root, "AtomTypes")
    for idx, atom in enumerate(mol.GetAtoms()):
        el = atom.GetSymbol().upper()
        mass = _MASS_BY_ELEM.get(el, float(atom.GetMass()) or 12.011)
        ET.SubElement(
            at_el, "Type",
            name=atom_types[idx],
            **{"class": atom_types[idx]},
            element=atom.GetSymbol(),
            mass=f"{mass:.4f}",
        )

    # 2. Residues (topologie + connectivité)
    res_parent = ET.SubElement(root, "Residues")
    res_el = ET.SubElement(res_parent, "Residue", name=resname)
    for idx, aname in enumerate(atom_names):
        ET.SubElement(
            res_el, "Atom",
            name=aname,
            type=atom_types[idx],
            charge=f"{charges[idx]:.5f}",
        )
    for bond in mol.GetBonds():
        i = bond.GetBeginAtomIdx()
        j = bond.GetEndAtomIdx()
        ET.SubElement(res_el, "Bond", atomName1=atom_names[i], atomName2=atom_names[j])

    # 3. HarmonicBondForce
    hb_el = ET.SubElement(root, "HarmonicBondForce")
    for bond in mol.GetBonds():
        i = bond.GetBeginAtomIdx()
        j = bond.GetEndAtomIdx()
        dist_nm = max(0.09, float(rdMolTransforms.GetBondLength(conf, i, j)) / 10.0)
        is_h = (mol.GetAtomWithIdx(i).GetAtomicNum() == 1 or mol.GetAtomWithIdx(j).GetAtomicNum() == 1)
        k_val = 300000.0 if is_h else (360000.0 if bond.GetIsAromatic() or bond.GetBondTypeAsDouble() >= 1.5 else 260000.0)
        ET.SubElement(
            hb_el, "Bond",
            type1=atom_types[i], type2=atom_types[j],
            length=f"{dist_nm:.5f}", k=f"{k_val:.1f}",
        )

    # 4. HarmonicAngleForce
    ha_el = ET.SubElement(root, "HarmonicAngleForce")
    seen_angles: set[tuple[int, int, int]] = set()
    for center in mol.GetAtoms():
        j = center.GetIdx()
        nbrs = [n.GetIdx() for n in center.GetNeighbors()]
        for a_i in range(len(nbrs)):
            for b_i in range(a_i + 1, len(nbrs)):
                i, k = nbrs[a_i], nbrs[b_i]
                key = (min(i, k), j, max(i, k))
                if key in seen_angles:
                    continue
                seen_angles.add(key)
                ang_rad = float(rdMolTransforms.GetAngleRad(conf, i, j, k))
                if not math.isfinite(ang_rad) or ang_rad < 0.5 or ang_rad > 3.12:
                    ang_rad = math.radians(120.0 if center.GetHybridization() == Chem.rdchem.HybridizationType.SP2 else 109.5)
                k_ang = 520.0 if center.IsInRing() else 420.0
                ET.SubElement(
                    ha_el, "Angle",
                    type1=atom_types[i], type2=atom_types[j], type3=atom_types[k],
                    angle=f"{ang_rad:.5f}", k=f"{k_ang:.1f}",
                )

    # 5. PeriodicTorsionForce (paramètres calibrés GAFF2 S0 : cycles aromatiques rigides,
    #    doubles liaisons exocycliques conjuguées réalistes, simple conjuguée permettant le TICT en Apo,
    #    + dièdres impropres sp2 pour préserver la géométrie trigonale plane sans pyramidalisation)
    pt_el = ET.SubElement(root, "PeriodicTorsionForce")
    seen_tors: set[tuple[int, int, int, int]] = set()
    for bond in mol.GetBonds():
        j = bond.GetBeginAtomIdx()
        k = bond.GetEndAtomIdx()
        aj = mol.GetAtomWithIdx(j)
        ak = mol.GetAtomWithIdx(k)
        if aj.GetAtomicNum() == 1 or ak.GetAtomicNum() == 1:
            continue
        nbrs_j = [n.GetIdx() for n in aj.GetNeighbors() if n.GetIdx() != k and n.GetAtomicNum() != 1]
        nbrs_k = [n.GetIdx() for n in ak.GetNeighbors() if n.GetIdx() != j and n.GetAtomicNum() != 1]
        if not nbrs_j or not nbrs_k:
            continue
        is_arom_or_double = bond.GetIsAromatic() or bond.GetBondTypeAsDouble() >= 1.5
        is_conj_planar = is_arom_or_double or bond.GetIsConjugated()
        if bond.IsInRing() and is_arom_or_double:
            k_tor = 18.0   # Anneau aromatique/hétérocycle plan (GAFF2 ca-ca)
        elif is_arom_or_double:
            k_tor = 26.0   # Double liaison exocyclique conjuguée (GAFF2 c2=c2, barrière S0 ~25 kcal/mol)
        elif bond.GetIsConjugated():
            k_tor = 8.5    # Simple liaison conjuguée sp2-sp2 (GAFF2 ca-ce, barrière S0 ~8 kcal/mol : autorise TICT en Apo)
        else:
            k_tor = 1.5    # Liaison simple libre sp3

        for i in nbrs_j[:2]:
            for l_idx in nbrs_k[:2]:
                if i == l_idx:
                    continue
                tkey = (i, j, k, l_idx) if (j < k) else (l_idx, k, j, i)
                if tkey in seen_tors:
                    continue
                seen_tors.add(tkey)
                if is_conj_planar:
                    # Conjugaison π : puits symétrique à 0° et 180° (phase = π pour périodicité 2),
                    # sans jamais verrouiller la molécule dans un twist artificiel de la pose d'entrée.
                    per = 2
                    phase = math.pi
                else:
                    dih = float(rdMolTransforms.GetDihedralRad(conf, i, j, k, l_idx))
                    if not math.isfinite(dih):
                        dih = 0.0
                    per = 3
                    phase = (math.pi - per * dih) % (2.0 * math.pi)
                ET.SubElement(
                    pt_el, "Proper",
                    type1=atom_types[i], type2=atom_types[j],
                    type3=atom_types[k], type4=atom_types[l_idx],
                    periodicity1=str(per),
                    phase1=f"{phase:.5f}",
                    k1=f"{k_tor:.3f}",
                )

    # Dièdres impropres sp2 (maintien de la planarité trigonale des centres sp2 à 3 voisins : =CH-, C=O, jonctions de cycles)
    for center in mol.GetAtoms():
        if center.GetAtomicNum() == 1:
            continue
        if center.GetHybridization() != Chem.rdchem.HybridizationType.SP2:
            continue
        nbrs = [n.GetIdx() for n in center.GetNeighbors()]
        if len(nbrs) != 3:
            continue
        c_idx = center.GetIdx()
        ET.SubElement(
            pt_el, "Improper",
            type1=atom_types[c_idx],
            type2=atom_types[nbrs[0]],
            type3=atom_types[nbrs[1]],
            type4=atom_types[nbrs[2]],
            periodicity1="2",
            phase1=f"{math.pi:.5f}",
            k1="20.000",
        )

    # 6. NonbondedForce (Lennard-Jones UFF — implicit/gbn2.xml dérive automatiquement les rayons GB par élément)
    nb_el = ET.SubElement(root, "NonbondedForce", coulomb14scale="0.833333", lj14scale="0.5")
    for idx, atom in enumerate(mol.GetAtoms()):
        el = atom.GetSymbol().upper()
        sigma, eps, _, _ = _UFF_LJ_PARAMS.get(el, (0.340, 0.350, 0.170, 0.72))
        ET.SubElement(
            nb_el, "Atom",
            type=atom_types[idx],
            charge=f"{charges[idx]:.5f}",
            sigma=f"{sigma:.5f}",
            epsilon=f"{eps:.5f}",
        )

    xml_str = ET.tostring(root, encoding="unicode")
    return xml_str, atom_names


def _kabsch_align(P: np.ndarray, Q: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Aligne P sur Q (moindres carrés SVD) et retourne (R, p_mean, q_mean)."""
    p_mean = np.mean(P, axis=0)
    q_mean = np.mean(Q, axis=0)
    H = (P - p_mean).T @ (Q - q_mean)
    U, _, Vt = np.linalg.svd(H)
    d = float(np.sign(np.linalg.det(Vt.T @ U.T)))
    R = Vt.T @ np.diag([1.0, 1.0, d]) @ U.T
    return R, p_mean, q_mean


def _build_aligned_rdkit_ligand_from_pdb(
    pdb_path    : Path,
    ligand_sdf  : Path | None,
    target_pdb  : Path | None = None,
) -> tuple[Any | None, str]:
    """
    Extrait le fluorophore organique depuis ``pdb_path``, reconstruit ses liaisons/hydrogènes
    explicites via RDKit (en utilisant ``ligand_sdf`` comme gabarit de connectivité), et
    préserve les coordonnées 3D exactes du PDB prédit par Chai-1 / Boltz-2.
    """
    from rdkit import Chem
    from rdkit.Chem import AllChem

    metal_elems = {k.upper() for k in ALL_METAL_SYMBOLS} | {
        "ZN", "MG", "CA", "FE", "MN", "CU", "CO", "NI", "NA", "K", "CD",
    }
    water_res = {"HOH", "WAT", "TIP", "DOD"}
    org_groups: dict[tuple[str, str, int], list[str]] = {}
    for ln in pdb_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        if not ln.startswith("HETATM"):
            continue
        rname = ln[17:20].strip().upper()
        if rname in water_res:
            continue
        aname = ln[12:16].strip()
        elem = (ln[76:78].strip() if len(ln) >= 78 else "").upper()
        if not elem:
            elem = re.sub(r"[^A-Za-z]", "", aname).upper()[:2]
        if elem == "H" or elem in metal_elems or rname in metal_elems:
            continue
        ch = ln[21]
        try:
            rseq = int(ln[22:26].strip())
        except ValueError:
            rseq = 1
        org_groups.setdefault((ch, rname, rseq), []).append(ln)

    if not org_groups:
        return None, "LIG"

    # Charger le gabarit chimique depuis ligand_sdf (pour un ordre de liaison 100% exact)
    template_mol = None
    if ligand_sdf and Path(ligand_sdf).is_file():
        try:
            sup = Chem.SDMolSupplier(str(ligand_sdf), removeHs=False)
            if len(sup) > 0 and sup[0] is not None:
                template_mol = Chem.RemoveHs(sup[0])
        except Exception:
            template_mol = None

    items = list(org_groups.items())
    if template_mol is not None and len(items) > 1:
        n_tgt = template_mol.GetNumAtoms()
        items.sort(key=lambda kv: abs(len(kv[1]) - n_tgt))
    (_, raw_rname, _), het_lines = items[0]
    resname = "LIG"

    pdb_block = "\n".join(het_lines) + "\nEND\n"
    pdb_mol = Chem.MolFromPDBBlock(pdb_block, sanitize=False, removeHs=True)
    if pdb_mol is None:
        return None, resname

    mol_ready = None
    if template_mol is not None and pdb_mol.GetNumAtoms() == template_mol.GetNumAtoms():
        try:
            mol_assigned = AllChem.AssignBondOrdersFromTemplate(template_mol, pdb_mol)
            Chem.SanitizeMol(mol_assigned)
            mol_ready = Chem.AddHs(mol_assigned, addCoords=True)
        except Exception:
            mol_ready = None

    if mol_ready is None:
        try:
            Chem.SanitizeMol(pdb_mol)
            mol_ready = Chem.AddHs(pdb_mol, addCoords=True)
        except Exception:
            # Ultime secours : aligner la conformation 3D du SDF sur le barycentre du PDB
            if template_mol is not None:
                try:
                    m3 = Chem.AddHs(template_mol, addCoords=True)
                    if m3.GetNumConformers() == 0:
                        AllChem.EmbedMolecule(m3, randomSeed=42)
                    pdb_xyz = np.array(
                        [[float(l[30:38]), float(l[38:46]), float(l[46:54])] for l in het_lines],
                        dtype=np.float64,
                    )
                    c3 = m3.GetConformer()
                    m_xyz = np.array([list(c3.GetAtomPosition(i)) for i in range(m3.GetNumAtoms())])
                    shift = np.mean(pdb_xyz, axis=0) - np.mean(m_xyz[: template_mol.GetNumAtoms()], axis=0)
                    for i in range(m3.GetNumAtoms()):
                        p = m_xyz[i] + shift
                        c3.SetAtomPosition(i, (float(p[0]), float(p[1]), float(p[2])))
                    mol_ready = m3
                except Exception:
                    return None, resname
            else:
                return None, resname

    return mol_ready, resname


def _write_clean_complex_pdb_for_openmm(
    src_pdb       : Path,
    out_pdb       : Path,
    lig_mol       : Any | None,
    lig_resname   : str,
    lig_atom_names: list[str],
    *,
    strip_metals  : bool = False,
) -> tuple[Path, list[tuple[str, str, int, tuple[float, float, float]]]]:
    """
    Écrit un PDB ultra-propre pour OpenMM :
      - Chaîne protéique standard (ATOM lourds uniquement — OpenMM ajoutera les H à pH 7.4),
      - Ions métalliques normalisés au nom Amber (``ZN``, ``CA``, ``MG``, ...),
      - Ligand organique avec les noms d'atomes exacts du template XML RDKit.
    """
    metal_elems = {k.upper() for k in ALL_METAL_SYMBOLS} | set(_AMBER_METAL_RESNAMES.keys())
    prot_lines: list[str] = []
    metals_found: list[tuple[str, str, int, tuple[float, float, float]]] = []
    serial = 0

    for ln in src_pdb.read_text(encoding="utf-8", errors="ignore").splitlines():
        if ln.startswith("ATOM  "):
            aname = ln[12:16].strip()
            elem = (ln[76:78].strip() if len(ln) >= 78 else "").upper()
            if elem == "H" or aname.startswith("H"):
                continue
            serial += 1
            prot_lines.append(f"ATOM  {serial:5d}{ln[11:]}\n")
        elif ln.startswith("HETATM") and not strip_metals:
            rname = ln[17:20].strip().upper()
            aname = ln[12:16].strip().upper()
            elem = (ln[76:78].strip() if len(ln) >= 78 else "").upper()
            if not elem:
                elem = re.sub(r"[^A-Za-z]", "", aname).upper()[:2]
            if elem in _AMBER_METAL_RESNAMES or rname in _AMBER_METAL_RESNAMES:
                m_el = elem if elem in _AMBER_METAL_RESNAMES else rname
                try:
                    xyz = (float(ln[30:38]), float(ln[38:46]), float(ln[46:54]))
                except ValueError:
                    continue
                metals_found.append((m_el, _AMBER_METAL_RESNAMES[m_el][0], len(metals_found) + 1, xyz))

    # Garantir la présence d'un atome OXT C-terminal sur chaque chaîne protéique (requis par Amber14)
    if prot_lines:
        by_chain: dict[str, list[str]] = {}
        chain_order: list[str] = []
        for pl in prot_lines:
            ch = pl[21]
            if ch not in by_chain:
                chain_order.append(ch)
                by_chain[ch] = []
            by_chain[ch].append(pl)

        rebuilt_prot: list[str] = []
        serial = 0
        for ch in chain_order:
            clines = by_chain[ch]
            last_res_id = clines[-1][22:26]
            last_res_name = clines[-1][17:20]
            last_atoms: dict[str, np.ndarray] = {}
            for l in clines:
                if l[22:26] == last_res_id:
                    an = l[12:16].strip()
                    try:
                        last_atoms[an] = np.array([float(l[30:38]), float(l[38:46]), float(l[46:54])], dtype=np.float64)
                    except ValueError:
                        pass
            for l in clines:
                serial += 1
                rebuilt_prot.append(f"ATOM  {serial:5d}{l[11:]}")
            if "OXT" not in last_atoms and all(k in last_atoms for k in ("CA", "C", "O")):
                v_cac = last_atoms["C"] - last_atoms["CA"]
                v_co = last_atoms["O"] - last_atoms["C"]
                v_cac_u = v_cac / max(float(np.linalg.norm(v_cac)), 1e-6)
                # Réflexion de v_co autour de l'axe CA->C (carboxylate plan symétrique à 1.25 Å)
                v_oxt = 2.0 * float(np.dot(v_co, v_cac_u)) * v_cac_u - v_co
                v_oxt = v_oxt / max(float(np.linalg.norm(v_oxt)), 1e-6) * 1.25
                p_oxt = last_atoms["C"] + v_oxt
                serial += 1
                rebuilt_prot.append(
                    f"ATOM  {serial:5d}  OXT {last_res_name} {ch}{last_res_id}    "
                    f"{p_oxt[0]:8.3f}{p_oxt[1]:8.3f}{p_oxt[2]:8.3f}  1.00 20.00           O\n"
                )
            rebuilt_prot.append("TER\n")
        out_lines = rebuilt_prot
    else:
        out_lines = []

    # Ajouter les ions métalliques sur la chaîne M (noms Amber natifs)
    for m_el, m_res, m_seq, (mx, my, mz) in metals_found:
        serial += 1
        out_lines.append(
            f"HETATM{serial:5d} {m_res:<4s} {m_res:>3s} M{m_seq:4d}    "
            f"{mx:8.3f}{my:8.3f}{mz:8.3f}  1.00 20.00          {m_el:>2s}\n"
        )
        out_lines.append("TER\n")

    # Ajouter le fluorophore avec les atomes exacts du template XML + CONECT (requis par OpenMM)
    conect_lines: list[str] = []
    if lig_mol is not None and lig_atom_names:
        conf = lig_mol.GetConformer()
        lig_serial_by_idx: dict[int, int] = {}
        for idx, (atom, aname) in enumerate(zip(lig_mol.GetAtoms(), lig_atom_names)):
            pos = conf.GetAtomPosition(idx)
            el = atom.GetSymbol().upper()
            serial += 1
            lig_serial_by_idx[idx] = serial
            an_fmt = f"{aname[:4]:<4s}" if len(aname) >= 4 else f" {aname:<3s}"
            out_lines.append(
                f"HETATM{serial:5d} {an_fmt} {lig_resname:>3s} L   1    "
                f"{float(pos.x):8.3f}{float(pos.y):8.3f}{float(pos.z):8.3f}  1.00 20.00          {el:>2s}\n"
            )
        out_lines.append("TER\n")
        for bond in lig_mol.GetBonds():
            s1 = lig_serial_by_idx[bond.GetBeginAtomIdx()]
            s2 = lig_serial_by_idx[bond.GetEndAtomIdx()]
            conect_lines.append(f"CONECT{s1:5d}{s2:5d}\n")

    out_lines.extend(conect_lines)
    out_lines.append("END\n")
    out_pdb.parent.mkdir(parents=True, exist_ok=True)
    out_pdb.write_text("".join(out_lines), encoding="utf-8")
    return out_pdb, metals_found


# ──────────────────────────────────────────────────────────────────────────────
# 3. Exécution OpenMM (Minimisation L-BFGS + Mini-MD 310 K en solvant implicite)
# ──────────────────────────────────────────────────────────────────────────────

def _build_metal_ion_xml(
    metal_elems: set[str],
    *,
    ecc_charge_scale: float = DEFAULT_ECC_CHARGE_SCALE,
) -> str:
    """
    XML complémentaire léger pour garantir la compatibilité des ions métalliques avec
    amber14 + gbn2, avec correction ECC (``ecc_charge_scale=0.75`` → ``+1.50e`` pour les
    cations divalents) et masses atomiques exactes par élément.
    """
    scale = max(0.5, min(1.0, float(ecc_charge_scale)))
    root = ET.Element("ForceField")
    at_el = ET.SubElement(root, "AtomTypes")
    res_p = ET.SubElement(root, "Residues")
    nb_el = ET.SubElement(root, "NonbondedForce", coulomb14scale="0.833333", lj14scale="0.5")
    for m_el in sorted(metal_elems):
        if m_el not in _AMBER_METAL_RESNAMES:
            continue
        rname, chg, sig, eps = _AMBER_METAL_RESNAMES[m_el]
        eff_chg = chg * scale
        mass = _METAL_MASS_BY_ELEM.get(m_el, 65.380)
        tname = f"OPTOMET_{rname}"
        ET.SubElement(at_el, "Type", name=tname, **{"class": tname}, element=m_el.capitalize(), mass=f"{mass:.3f}")
        re_el = ET.SubElement(res_p, "Residue", name=rname, override="1")
        ET.SubElement(re_el, "Atom", name=rname, type=tname, charge=f"{eff_chg:.4f}")
        ET.SubElement(nb_el, "Atom", type=tname, charge=f"{eff_chg:.4f}", sigma=f"{sig:.4f}", epsilon=f"{eps:.4f}")
    return ET.tostring(root, encoding="unicode")


def run_openmm_state_md(
    src_pdb              : Path,
    out_dir              : Path,
    ligand_sdf           : Path | None,
    *,
    md_ns                : float = 1.0,
    temperature_k        : float = 310.0,
    n_frames             : int = 20,
    strip_metals         : bool = False,
    expected_heavy       : int | None = None,
    ph                   : float = 7.4,
    deprotonate_phenolate: bool = True,
    ecc_charge_scale     : float = DEFAULT_ECC_CHARGE_SCALE,
    solvent_model        : str = "implicit_gbn2",
    ionic_strength_m     : float = 0.15,
    box_padding_nm       : float = 1.0,
    logger               : logging.Logger | None = None,
) -> dict[str, Any]:
    """
    Exécute la **minimisation d'énergie OpenMM** puis la **Mini-MD à 310 K** sur un état
    (Holo ou Apo) en solvant implicite (**GBn2**) ou en **eau explicite TIP3P + NaCl (NPT, PME)**,
    avec correction de charges ECC (``0.75×`` par défaut sur ions divalents et fluorophore phénolate)
    et suivi dynamique complet de la planarité du pont méthine (``methine_twist_deg``).
    """
    import copy
    import io
    import openmm as mm
    import openmm.app as app
    import openmm.unit as unit
    from optobind_ai.modules.validation import _count_clashes

    t_sim_start = time.time()

    _log = logger or logging.getLogger("optobind")
    out_dir.mkdir(parents=True, exist_ok=True)
    eff_ecc = max(0.5, min(1.0, float(ecc_charge_scale)))
    is_explicit = str(solvent_model).strip().lower() in ("explicit", "explicit_tip3p", "tip3p")
    eff_ionic_m = max(0.0, min(0.5, float(ionic_strength_m)))
    eff_padding_nm = max(0.7, min(1.5, float(box_padding_nm)))
    solvent_label = (
        f"TIP3P+{int(round(eff_ionic_m * 1000))}mM" if is_explicit else "GBn2"
    )

    # 1. Préparer le ligand RDKit + ionisation phénolate (-O⁻ à pH 7.4) + ECC + XML dynamique
    lig_mol, lig_resname = _build_aligned_rdkit_ligand_from_pdb(src_pdb, ligand_sdf)
    phenolate_ionized = False
    if lig_mol is not None and deprotonate_phenolate:
        lig_mol, phenolate_ionized = deprotonate_fluorogenic_phenolate(lig_mol, ph=ph)
        if phenolate_ionized:
            eff_lig_q = -1.0 * eff_ecc
            _log.info(
                "     ↳ [OpenMM Chimie] Fluorophore %s ionisé en phénolate anionique (-O⁻, charge=%.2fe à pH %.1f | ECC %.2f× | %s)",
                lig_resname,
                eff_lig_q,
                ph,
                eff_ecc,
                solvent_label,
            )
    lig_xml_str = ""
    lig_xml_neutral = ""
    lig_atom_names: list[str] = []
    if lig_mol is not None:
        lig_xml_str, lig_atom_names = build_rdkit_ligand_openmm_xml(
            lig_mol,
            resname=lig_resname,
            ecc_charge_scale=eff_ecc,
        )
        if is_explicit:
            lig_xml_neutral, _ = build_rdkit_ligand_openmm_xml(
                lig_mol,
                resname=lig_resname,
                ecc_charge_scale=1.0,
            )

    clean_pdb, metals_found = _write_clean_complex_pdb_for_openmm(
        src_pdb=src_pdb,
        out_pdb=out_dir / "input_clean.pdb",
        lig_mol=lig_mol,
        lig_resname=lig_resname,
        lig_atom_names=lig_atom_names,
        strip_metals=strip_metals,
    )
    if metals_found and eff_ecc < 0.999:
        metal_lbls = ",".join(sorted({m[0] for m in metals_found}))
        _log.info(
            "     ↳ [OpenMM ECC] Correction électronique %.2f× sur %s (+%.2fe effectif en %s)",
            eff_ecc,
            metal_lbls,
            2.0 * eff_ecc,
            solvent_label,
        )

    # 2. Charger le champ de force Amber14 + solvant (GBn2 implicite ou TIP3P explicite)
    pdb_obj = app.PDBFile(str(clean_pdb))
    modeller = app.Modeller(pdb_obj.topology, pdb_obj.positions)

    def _make_ff(
        include_custom_metals: bool = True,
        solvent_xml: str = "implicit/gbn2.xml",
        ecc_override: float | None = None,
        use_neutral_lig: bool = False,
    ) -> app.ForceField:
        srcs: list[Any] = ["amber14-all.xml"]
        if solvent_xml:
            srcs.append(solvent_xml)
        lxml = lig_xml_neutral if (use_neutral_lig and lig_xml_neutral) else lig_xml_str
        if lxml:
            srcs.append(io.StringIO(lxml))
        if include_custom_metals and metals_found:
            srcs.append(
                io.StringIO(
                    _build_metal_ion_xml(
                        {m[0] for m in metals_found},
                        ecc_charge_scale=eff_ecc if ecc_override is None else ecc_override,
                    )
                )
            )
        return app.ForceField(*srcs)

    n_waters = 0
    n_na_ions = 0
    n_cl_ions = 0
    if is_explicit:
        ff_neutral = _make_ff(
            include_custom_metals=True,
            solvent_xml="amber14/tip3p.xml",
            ecc_override=1.0,
            use_neutral_lig=True,
        )
        ff = _make_ff(
            include_custom_metals=True,
            solvent_xml="amber14/tip3p.xml",
            ecc_override=eff_ecc,
            use_neutral_lig=False,
        )
        modeller.addHydrogens(ff_neutral, pH=ph)
        # Sauvegarder la topologie soluté exacte avant ajout de la boîte d'eau + NaCl
        solute_topology = copy.deepcopy(modeller.topology)
        n_solute_atoms = modeller.topology.getNumAtoms()
        modeller.addSolvent(
            ff_neutral,
            model="tip3p",
            padding=eff_padding_nm * unit.nanometer,
            ionicStrength=eff_ionic_m * unit.molar,
            neutralize=True,
        )
        for res in modeller.topology.residues():
            if res.name == "HOH":
                n_waters += 1
            elif res.name == "NA":
                n_na_ions += 1
            elif res.name == "CL":
                n_cl_ions += 1
        _log.info(
            "     ↳ [OpenMM TIP3P] Boîte périodique : %d HOH, %d Na⁺, %d Cl⁻ (%.0f mM NaCl | marge %.1f nm | %d atomes)",
            n_waters,
            n_na_ions,
            n_cl_ions,
            eff_ionic_m * 1000.0,
            eff_padding_nm,
            modeller.topology.getNumAtoms(),
        )
        system = ff.createSystem(
            modeller.topology,
            nonbondedMethod=app.PME,
            nonbondedCutoff=1.0 * unit.nanometer,
            constraints=app.HBonds,
        )
        system.addForce(
            mm.MonteCarloBarostat(1.0 * unit.bar, float(temperature_k) * unit.kelvin, 25)
        )
    else:
        ff = _make_ff(include_custom_metals=True, solvent_xml="implicit/gbn2.xml")
        try:
            modeller.addHydrogens(ff, pH=ph)
            system = ff.createSystem(
                modeller.topology,
                nonbondedMethod=app.CutoffNonPeriodic,
                nonbondedCutoff=1.4 * unit.nanometer,
                constraints=app.HBonds,
            )
        except Exception:
            # Fallback propre : GBn2 sans ions métalliques si un métal rare bloque le rayon GB
            clean_pdb_nom, _ = _write_clean_complex_pdb_for_openmm(
                src_pdb=src_pdb,
                out_pdb=out_dir / "input_clean_nom.pdb",
                lig_mol=lig_mol,
                lig_resname=lig_resname,
                lig_atom_names=lig_atom_names,
                strip_metals=True,
            )
            pdb_obj = app.PDBFile(str(clean_pdb_nom))
            modeller = app.Modeller(pdb_obj.topology, pdb_obj.positions)
            ff = _make_ff(include_custom_metals=False, solvent_xml="implicit/gbn2.xml")
            modeller.addHydrogens(ff, pH=ph)
            system = ff.createSystem(
                modeller.topology,
                nonbondedMethod=app.CutoffNonPeriodic,
                nonbondedCutoff=1.4 * unit.nanometer,
                constraints=app.HBonds,
            )
        solute_topology = modeller.topology
        n_solute_atoms = modeller.topology.getNumAtoms()

    # 3. Ressorts harmoniques doux sur les liaisons métal-donneur (<= 2.85 Å) pour préserver la sphère de coordination
    atoms_list = list(modeller.topology.atoms())
    solute_atoms = atoms_list[:n_solute_atoms]
    init_pos_nm = np.array(
        [[p.x, p.y, p.z] for p in modeller.positions[:n_solute_atoms].value_in_unit(unit.nanometer)],
        dtype=np.float64,
    )
    ca_indices = [
        a.index for a in solute_atoms
        if a.name == "CA" and a.residue.name not in (lig_resname, *list(_AMBER_METAL_RESNAMES.keys()))
    ]
    lig_heavy_indices = [
        a.index for a in solute_atoms
        if a.residue.name == lig_resname and a.element is not None and a.element.symbol != "H"
    ]
    metal_indices = [
        a.index for a in solute_atoms
        if a.residue.name in _AMBER_METAL_RESNAMES
    ]
    if metal_indices:
        donor_indices = [
            a.index for a in solute_atoms
            if a.residue.name not in (lig_resname, *list(_AMBER_METAL_RESNAMES.keys()))
            and a.element is not None and a.element.symbol in ("N", "O", "S")
            and a.name not in ("N", "C")
        ]
        coord_force = mm.HarmonicBondForce()
        n_restraints = 0
        for m_idx in metal_indices:
            m_pos = init_pos_nm[m_idx]
            for d_idx in donor_indices:
                d_nm = float(np.linalg.norm(init_pos_nm[d_idx] - m_pos))
                if 0.14 <= d_nm <= 0.285:
                    coord_force.addBond(m_idx, d_idx, d_nm * unit.nanometer, 12000.0 * unit.kilojoule_per_mole / (unit.nanometer ** 2))
                    n_restraints += 1
        if n_restraints > 0:
            system.addForce(coord_force)

    # Retenue douce soluté pour équilibrage NPT du solvant explicite (relâchée avant production)
    pos_restraint_added = False
    if is_explicit:
        restraint_force = mm.CustomExternalForce(
            "0.5 * k_restraint * periodicdistance(x, y, z, x0, y0, z0)^2"
        )
        restraint_force.addGlobalParameter("k_restraint", 500.0)
        restraint_force.addPerParticleParameter("x0")
        restraint_force.addPerParticleParameter("y0")
        restraint_force.addPerParticleParameter("z0")
        for idx_r in ca_indices + lig_heavy_indices + metal_indices:
            p0 = init_pos_nm[idx_r]
            restraint_force.addParticle(idx_r, [float(p0[0]), float(p0[1]), float(p0[2])])
        system.addForce(restraint_force)
        pos_restraint_added = True

    # 4. Sélection automatique de plateforme (CUDA > OpenCL > CPU) — dt=2 fs inconditionnellement stable
    dt_fs = 2.0
    integrator = mm.LangevinMiddleIntegrator(
        float(temperature_k) * unit.kelvin,
        1.0 / unit.picosecond,
        (dt_fs / 1000.0) * unit.picosecond,
    )
    platform = None
    plat_props: dict[str, str] = {}
    for pname in ("CUDA", "OpenCL", "CPU"):
        try:
            platform = mm.Platform.getPlatformByName(pname)
            if pname == "CUDA":
                plat_props = {"Precision": "mixed"}
            break
        except Exception:
            continue
    sim = (
        app.Simulation(modeller.topology, system, integrator, platform, plat_props)
        if platform is not None
        else app.Simulation(modeller.topology, system, integrator)
    )
    plat_name = sim.context.getPlatform().getName()
    sim.context.setPositions(modeller.positions)

    # 5. Étape 4A : Minimisation d'énergie L-BFGS
    sim.minimizeEnergy(maxIterations=500)
    min_state = sim.context.getState(getPositions=True, getEnergy=True)
    min_energy_kj = round(float(min_state.getPotentialEnergy().value_in_unit(unit.kilojoule_per_mole)), 1)
    min_pos_solute = min_state.getPositions()[:n_solute_atoms]
    min_pos_a = np.array(
        [[p.x, p.y, p.z] for p in min_pos_solute.value_in_unit(unit.angstrom)],
        dtype=np.float64,
    )
    min_pdb = out_dir / "pred_minimized.pdb"
    with min_pdb.open("w", encoding="utf-8") as fh:
        app.PDBFile.writeFile(solute_topology, min_pos_solute, fh, keepIds=True)
    clashes_post_min = _count_clashes(min_pdb, vdw_cutoff=0.6, logger=_log)

    # 6. Étape 4B : Thermalisation + Production MD à 310 K
    sim.context.setVelocitiesToTemperature(float(temperature_k) * unit.kelvin)
    eff_md_ns = float(md_ns)
    if plat_name not in ("CUDA", "OpenCL"):
        cpu_cap = 0.002 if is_explicit else 0.005
        if eff_md_ns > cpu_cap:
            _log.info(
                "    ▸ [OPENMM CPU | %s] Pas de GPU CUDA détecté → durée MD plafonnée à %.0f ps (au lieu de %.2f ns) pour éviter un blocage CPU.",
                solvent_label,
                cpu_cap * 1000.0,
                eff_md_ns,
            )
            eff_md_ns = cpu_cap

    # Équilibrage court NPT de l'eau explicite avant de libérer les retenues soluté
    if is_explicit and pos_restraint_added:
        eq_steps = 5000 if plat_name in ("CUDA", "OpenCL") else 100  # 10 ps GPU / 0.2 ps CPU
        sim.step(eq_steps)
        sim.context.setParameter("k_restraint", 0.0)
        # Re-référencer les coordonnées post-équilibrage pour la production
        eq_state = sim.context.getState(getPositions=True)
        min_pos_solute = eq_state.getPositions()[:n_solute_atoms]
        min_pos_a = np.array(
            [[p.x, p.y, p.z] for p in min_pos_solute.value_in_unit(unit.angstrom)],
            dtype=np.float64,
        )

    steps_per_ns = int(round(1_000_000.0 / dt_fs))  # 500 000 pas/ns à dt=2 fs
    total_steps = max(200, int(round(eff_md_ns * steps_per_ns)))
    eff_frames = max(2, min(int(n_frames), max(2, total_steps // 100)))
    steps_per_frame = max(50, total_steps // eff_frames)

    ref_ca = min_pos_a[ca_indices] if ca_indices else None
    ref_lig = min_pos_a[lig_heavy_indices] if lig_heavy_indices else None

    prot_rmsds: list[float] = []
    lig_rmsds: list[float] = []
    all_photo_scores: list[float | None] = []
    all_twist_angles: list[float | None] = []
    trajectory_frames: list[dict[str, Any]] = []
    snap_pdb = out_dir / "_snap_tmp.pdb"
    dt_frame_ns = (steps_per_frame * dt_fs) / 1_000_000.0

    for f_i in range(eff_frames):
        sim.step(steps_per_frame)
        # enforcePeriodicBox=False (défaut OpenMM) : trajectoire continue sans saut périodique ligand↔protéine
        st_f = sim.context.getState(getPositions=True)
        pos_solute = st_f.getPositions()[:n_solute_atoms]
        pos_a = np.array(
            [[p.x, p.y, p.z] for p in pos_solute.value_in_unit(unit.angstrom)],
            dtype=np.float64,
        )
        cur_prot_rmsd: float | None = None
        cur_lig_rmsd: float | None = None
        if ref_ca is not None and len(ca_indices) >= 3:
            cur_ca = pos_a[ca_indices]
            R, p_m, q_m = _kabsch_align(cur_ca, ref_ca)
            aligned_ca = (cur_ca - p_m) @ R.T + q_m
            cur_prot_rmsd = float(np.sqrt(np.mean(np.sum((aligned_ca - ref_ca) ** 2, axis=1))))
            prot_rmsds.append(cur_prot_rmsd)
            if ref_lig is not None and len(lig_heavy_indices) >= 3:
                aligned_lig = (pos_a[lig_heavy_indices] - p_m) @ R.T + q_m
                cur_lig_rmsd = float(np.sqrt(np.mean(np.sum((aligned_lig - ref_lig) ** 2, axis=1))))
                lig_rmsds.append(cur_lig_rmsd)

        # Suivi complet photophysique & planarité du pont méthine sur toute la trajectoire
        cur_photo: float | None = None
        cur_twist: float | None = None
        if lig_heavy_indices:
            with snap_pdb.open("w", encoding="utf-8") as fh:
                app.PDBFile.writeFile(solute_topology, pos_solute, fh, keepIds=True)
            p_inf = analyze_fluorophore_photophysics(snap_pdb, expected_heavy_atoms=expected_heavy, logger=_log)
            if p_inf.get("has_fluorophore"):
                if p_inf.get("photophysics_score") is not None:
                    cur_photo = float(p_inf["photophysics_score"])
                if p_inf.get("methine_twist_deg") is not None:
                    cur_twist = float(p_inf["methine_twist_deg"])
        all_photo_scores.append(cur_photo)
        all_twist_angles.append(cur_twist)

        trajectory_frames.append({
            "frame": f_i + 1,
            "time_ns": round((f_i + 1) * dt_frame_ns, 4),
            "prot_rmsd_a": round(cur_prot_rmsd, 2) if cur_prot_rmsd is not None else None,
            "lig_rmsd_a": round(cur_lig_rmsd, 2) if cur_lig_rmsd is not None else None,
            "methine_twist_deg": round(cur_twist, 1) if cur_twist is not None else None,
            "photo_score": round(cur_photo, 1) if cur_photo is not None else None,
        })

    final_state = sim.context.getState(getPositions=True)
    final_pdb = out_dir / "pred_md_final.pdb"
    with final_pdb.open("w", encoding="utf-8") as fh:
        app.PDBFile.writeFile(solute_topology, final_state.getPositions()[:n_solute_atoms], fh, keepIds=True)
    snap_pdb.unlink(missing_ok=True)

    # Moyennes sur la 2e moitié de la trajectoire (régime stationnaire thermalisé à 310 K)
    half = max(1, eff_frames // 2)
    prot_mean = round(float(np.mean(prot_rmsds[half:])), 2) if prot_rmsds else None
    lig_mean = round(float(np.mean(lig_rmsds[half:])), 2) if lig_rmsds else None
    ss_photo = [v for v in all_photo_scores[half:] if v is not None]
    ss_twist = [v for v in all_twist_angles[half:] if v is not None]
    dyn_photo = compute_md_dynamic_photo_score(ss_photo, ss_twist)
    photo_mean = dyn_photo["photo_mean"]

    traj_json_path = out_dir / "md_trajectory.json"
    try:
        traj_payload = {
            "solvent_model": solvent_label,
            "temperature_k": float(temperature_k),
            "md_ns": round(eff_md_ns, 4),
            "n_waters": n_waters,
            "n_na_ions": n_na_ions,
            "n_cl_ions": n_cl_ions,
            "summary": {
                "prot_rmsd_a": prot_mean,
                "lig_rmsd_a": lig_mean,
                "photo_mean": photo_mean,
                "twist_mean_deg": dyn_photo["twist_mean_deg"],
                "twist_std_deg": dyn_photo["twist_std_deg"],
                "planar_15_pct": dyn_photo["planar_15_pct"],
                "planar_frame_frac": dyn_photo["planar_frame_frac"],
            },
            "frames": trajectory_frames,
        }
        traj_json_path.write_text(json.dumps(traj_payload, indent=2), encoding="utf-8")
    except Exception:
        pass

    return {
        "minimized_pdb": min_pdb,
        "final_pdb": final_pdb,
        "trajectory_json": traj_json_path,
        "minimized_energy_kj": min_energy_kj,
        "prot_rmsd_a": prot_mean,
        "lig_rmsd_a": lig_mean,
        "photo_mean": photo_mean,
        "photo_twist_mean_deg": dyn_photo["twist_mean_deg"],
        "photo_twist_std_deg": dyn_photo["twist_std_deg"],
        "photo_planar_15_frac": dyn_photo["planar_15_frac"],
        "photo_planar_15_pct": dyn_photo["planar_15_pct"],
        "photo_planar_frac": dyn_photo["planar_frame_frac"],
        "clashes_post_min": clashes_post_min,
        "platform": plat_name,
        "solvent_model": solvent_label,
        "n_waters": n_waters,
        "elapsed_sec": round(time.time() - t_sim_start, 1),
    }


# ──────────────────────────────────────────────────────────────────────────────
# 4. Point d'entrée public Module 4 (Relaxation OpenMM + Mini-MD Holo vs Apo)
# ──────────────────────────────────────────────────────────────────────────────

def _apply_md_results_to_candidate(
    cand: ValidationResult,
    holo_res: dict[str, Any],
    apo_res: dict[str, Any] | None,
    *,
    solvent_label: str,
) -> tuple[float, float | None]:
    """Applique les métriques MD (Holo + Apo) sur un ``ValidationResult`` et retourne ``(md_score, a_photo)``."""
    h_prot = holo_res.get("prot_rmsd_a")
    h_lig = holo_res.get("lig_rmsd_a")
    h_photo = holo_res.get("photo_mean")
    h_twist = holo_res.get("photo_twist_mean_deg")
    h_twist_std = holo_res.get("photo_twist_std_deg")
    h_planar_pct = holo_res.get("photo_planar_15_pct")
    h_clashes = int(holo_res.get("clashes_post_min", 0))

    a_lig = apo_res.get("lig_rmsd_a") if apo_res else None
    a_photo = apo_res.get("photo_mean") if apo_res else None
    a_twist = apo_res.get("photo_twist_mean_deg") if apo_res else None
    a_planar_pct = apo_res.get("photo_planar_15_pct") if apo_res else None

    md_score = compute_md_stability_score(
        holo_prot_rmsd_a=h_prot,
        holo_lig_rmsd_a=h_lig,
        holo_photo_mean=h_photo,
        apo_lig_rmsd_a=a_lig,
        apo_photo_mean=a_photo,
        holo_twist_mean_deg=h_twist,
        apo_twist_mean_deg=a_twist,
        holo_clashes=h_clashes,
    )

    cand.md_holo_prot_rmsd_a = h_prot
    cand.md_holo_lig_rmsd_a = h_lig
    cand.md_holo_photo_mean = h_photo
    cand.md_holo_twist_mean_deg = h_twist
    cand.md_holo_planar_pct = h_planar_pct
    cand.md_apo_lig_rmsd_a = a_lig
    cand.md_apo_twist_mean_deg = a_twist
    cand.md_apo_planar_pct = a_planar_pct
    cand.md_solvent_model = solvent_label
    cand.md_stability_score = md_score

    if h_twist_std is not None:
        cand.metadata["md_holo_twist_std_deg"] = h_twist_std
    if holo_res.get("photo_planar_frac") is not None:
        cand.metadata["md_holo_planar_frac"] = holo_res["photo_planar_frac"]
    if h_planar_pct is not None:
        cand.metadata["md_holo_planar_15_pct"] = h_planar_pct
    if a_planar_pct is not None:
        cand.metadata["md_apo_planar_15_pct"] = a_planar_pct
    cand.refresh_composite_score()
    cand.metadata["md_clashes_post_min"] = h_clashes
    cand.metadata["md_minimized_pdb"] = str(holo_res["minimized_pdb"])
    cand.metadata["md_final_pdb"] = str(holo_res["final_pdb"])
    cand.metadata["md_platform"] = holo_res.get("platform", "")
    cand.metadata["md_solvent_model"] = solvent_label
    return md_score, a_photo


def run_openmm_md_validation(
    validation_results : list[ValidationResult],
    ligand_file        : Path,
    target_pdb         : Path,
    output_dir         : Path,
    reports_dir        : Path,
    dry_run            : bool,
    cfg                : dict[str, Any],
    logger             : logging.Logger,
) -> list[ValidationResult]:
    """
    Exécute **Module 4 (Wet-Lab Readiness : OpenMM Relaxation + Mini-MD 310 K Holo vs Apo)**
    sur les **Top-4 candidats (et tous les ``PASS`` jusqu'à 6)** en solvant implicite **GBn2 + ECC**,
    suivi optionnellement (si ``md.explicit_solvent_enabled = True``, OFF par défaut) d'une
    validation finale en **eau explicite TIP3P + NaCl 150 mM (NPT, PME)** sur le Top-K finalistes.
    """
    md_cfg = cfg.get("md", {}) or {}
    if not md_cfg.get("enabled", True) or not validation_results:
        return validation_results

    selected = select_md_candidates(validation_results, cfg=cfg, target_pdb=target_pdb)
    if not selected:
        return validation_results

    md_ns = max(0.001, float(md_cfg.get("md_ns", 1.0)))
    temp_k = float(md_cfg.get("temperature_k", 310.0))
    run_apo = bool(md_cfg.get("check_apo", True))
    n_frames = max(4, int(md_cfg.get("n_frames", 20)))
    design_ph = float((cfg.get("design") or {}).get("pH", 7.4))
    deprot_phenolate = bool(md_cfg.get("deprotonate_fluorophore_phenolate", True))
    ecc_scale = max(0.5, min(1.0, float(md_cfg.get("ecc_charge_scale", DEFAULT_ECC_CHARGE_SCALE))))

    explicit_enabled = bool(md_cfg.get("explicit_solvent_enabled", False))
    explicit_top_k = max(1, min(6, int(md_cfg.get("explicit_solvent_top_k", 2))))
    explicit_md_ns = max(0.001, float(md_cfg.get("explicit_solvent_md_ns", 1.0)))
    explicit_ionic_m = max(0.0, min(0.5, float(md_cfg.get("explicit_solvent_ionic_strength_m", 0.15))))
    explicit_padding_nm = max(0.7, min(1.5, float(md_cfg.get("explicit_solvent_padding_nm", 1.0))))
    explicit_label = f"TIP3P+{int(round(explicit_ionic_m * 1000))}mM"

    meta = extract_biosensor_metadata(target_pdb) if (target_pdb and Path(target_pdb).is_file()) else {}
    is_biosensor = (meta.get("biosensor") is True) or (
        meta.get("biosensor") is None
        and any(r.photophysics_score is not None for r in validation_results)
    )
    do_apo = run_apo and is_biosensor

    logger.info(
        "  ▸ OpenMM Relaxation + Mini-MD %.2f ns @ %.0f K (%d candidat(s) | GBn2 ECC %.2f× | Holo%s%s)",
        md_ns,
        temp_k,
        len(selected),
        ecc_scale,
        " + Apo" if do_apo else "",
        f" → + {explicit_label} Top-{explicit_top_k} ({explicit_md_ns:.2f} ns)" if explicit_enabled else "",
    )

    if dry_run:
        import random
        rows_dry: list[dict[str, Any]] = []
        for idx_c, cand in enumerate(selected, 1):
            h_prot = round(random.uniform(0.8, 1.8), 2)
            h_lig = round(random.uniform(0.9, 2.1), 2)
            h_photo = round(random.uniform(62.0, 88.0), 1)
            h_twist = round(random.uniform(5.0, 14.0), 1)
            h_planar = round(random.uniform(75.0, 98.0), 1)
            a_lig = round(h_lig + random.uniform(1.4, 3.8), 2) if do_apo else None
            a_photo = round(max(10.0, h_photo - random.uniform(15.0, 35.0)), 1) if do_apo else None
            a_twist = round(random.uniform(22.0, 48.0), 1) if do_apo else None
            a_planar = round(random.uniform(5.0, 35.0), 1) if do_apo else None
            solv_lbl = explicit_label if (explicit_enabled and idx_c <= explicit_top_k) else "GBn2"
            score = compute_md_stability_score(
                holo_prot_rmsd_a=h_prot,
                holo_lig_rmsd_a=h_lig,
                holo_photo_mean=h_photo,
                apo_lig_rmsd_a=a_lig,
                apo_photo_mean=a_photo,
                holo_twist_mean_deg=h_twist,
                apo_twist_mean_deg=a_twist,
                holo_clashes=0,
            )
            cand.md_holo_prot_rmsd_a = h_prot
            cand.md_holo_lig_rmsd_a = h_lig
            cand.md_holo_photo_mean = h_photo
            cand.md_holo_twist_mean_deg = h_twist
            cand.md_holo_planar_pct = h_planar
            cand.md_apo_lig_rmsd_a = a_lig
            cand.md_apo_twist_mean_deg = a_twist
            cand.md_apo_planar_pct = a_planar
            cand.md_solvent_model = solv_lbl
            cand.md_stability_score = score
            cand.refresh_composite_score()
            cand.metadata["md_clashes_post_min"] = 0
            cand.metadata["md_platform"] = "DRY-RUN"
            cand.metadata["md_solvent_model"] = solv_lbl
            cand.metadata["md_holo_twist_std_deg"] = 3.2
            logger.info(
                "    ✓ [DRY-RUN MD | %s] %s | MD_Score=%.1f/100 | Holo(Prot=%.2f Å, Lig=%.2f Å, Photo=%.1f, Twist=%.1f° [%.0f%% plan])%s",
                solv_lbl,
                cand.sequence.name,
                score,
                h_prot,
                h_lig,
                h_photo,
                h_twist,
                h_planar,
                f" | Apo(Lig={a_lig:.2f} Å, ΔLig={a_lig - h_lig:+.2f} Å, Twist={a_twist:.1f}° [Δ{a_twist - h_twist:+.1f}°])" if (a_lig is not None and a_twist is not None) else "",
            )
            rows_dry.append(_md_row(cand, a_photo=a_photo, energy_kj=-4200.0, clashes=0, plat="DRY-RUN"))
        _write_md_report(reports_dir / "md_validation.csv", rows_dry)
        return validation_results

    if not is_openmm_available():
        logger.warning(
            "  ⚠️ [OPENMM MD] Package 'openmm' non installé — Module 4 ignoré en toute sécurité.\n"
            "     ↳ Installation rapide : pip install openmm"
        )
        return validation_results

    from concurrent.futures import ThreadPoolExecutor, as_completed
    from optobind_ai.modules.generators import detect_gpu_vram_gb

    expected_heavy: int | None = None
    if ligand_file and Path(ligand_file).is_file():
        try:
            from rdkit import Chem
            sup = Chem.SDMolSupplier(str(ligand_file), removeHs=False)
            if len(sup) > 0 and sup[0] is not None:
                expected_heavy = int(Chem.RemoveHs(sup[0]).GetNumAtoms())
        except Exception:
            expected_heavy = None

    # Construire toutes les tâches MD GBn2 (Holo + Apo) et auto-scaler les workers sur (VRAM × longueur AA)
    md_jobs: list[tuple[int, ValidationResult, str, Path, bool]] = []
    for idx_c, cand in enumerate(selected, 1):
        md_jobs.append((idx_c, cand, "holo", Path(cand.pdb_path), False))
        if do_apo:
            apo_pdb = output_dir / f"{cand.sequence.name}__apo" / "pred.pdb"
            apo_src = apo_pdb if apo_pdb.is_file() else Path(cand.pdb_path)
            md_jobs.append((idx_c, cand, "apo", apo_src, True))

    free_vram, total_vram, gpu_name = detect_gpu_vram_gb()
    has_cuda_omm = False
    try:
        import openmm as _mm
        _mm.Platform.getPlatformByName("CUDA")
        has_cuda_omm = total_vram > 0.0
    except Exception:
        has_cuda_omm = False

    max_seq_len = max((len(c.sequence.sequence) for c in selected), default=140)
    n_md_workers = detect_optimal_md_parallelism(
        n_tasks=len(md_jobs),
        max_seq_len=max_seq_len,
        use_cuda=has_cuda_omm,
        cfg=md_cfg,
        free_vram_gb_override=free_vram if has_cuda_omm else 0.0,
        total_vram_gb_override=total_vram if has_cuda_omm else 0.0,
    )
    if n_md_workers > 1:
        logger.info(
            "  ⚡ [OPENMM MD BATCH] %d workers CUDA concurrents pour %d simulations GBn2 (len_max=%d AA | %s %.1f/%.1f Go)",
            n_md_workers, len(md_jobs), max_seq_len, gpu_name, free_vram, total_vram,
        )

    results_by_key: dict[tuple[str, str], dict[str, Any]] = {}
    retry_jobs: list[tuple[int, ValidationResult, str, Path, bool]] = []
    t_all = time.time()

    def _run_one_job(
        job: tuple[int, ValidationResult, str, Path, bool],
        *,
        solv_mode: str = "implicit_gbn2",
        dur_ns: float = md_ns,
        subdir_suffix: str = "",
    ) -> tuple[tuple[str, str], dict[str, Any] | None, str | None]:
        _, cand, state_name, src_p, strip_m = job
        out_sub = output_dir / cand.sequence.name / "_openmm_md" / f"{state_name}{subdir_suffix}"
        try:
            res = run_openmm_state_md(
                src_pdb=src_p,
                out_dir=out_sub,
                ligand_sdf=ligand_file,
                md_ns=dur_ns,
                temperature_k=temp_k,
                n_frames=n_frames,
                strip_metals=strip_m,
                expected_heavy=expected_heavy,
                ph=design_ph,
                deprotonate_phenolate=deprot_phenolate,
                ecc_charge_scale=ecc_scale,
                solvent_model=solv_mode,
                ionic_strength_m=explicit_ionic_m,
                box_padding_nm=explicit_padding_nm,
                logger=logger,
            )
            return (cand.sequence.name, state_name), res, None
        except Exception as exc:
            return (cand.sequence.name, state_name), None, str(exc)

    def _fmt_twist_log(res: dict[str, Any]) -> str:
        tw = res.get("photo_twist_mean_deg")
        pl = res.get("photo_planar_15_pct")
        if tw is None:
            return ""
        if pl is not None:
            return f" | Twist={tw:.1f}° ({pl:.0f}% ≤15°)"
        return f" | Twist={tw:.1f}°"

    if n_md_workers > 1:
        done_cnt = 0
        with ThreadPoolExecutor(max_workers=n_md_workers) as pool:
            fut_to_job = {pool.submit(_run_one_job, job): job for job in md_jobs}
            for fut in as_completed(fut_to_job):
                job = fut_to_job[fut]
                key, res, err = fut.result()
                done_cnt += 1
                if res is not None:
                    results_by_key[key] = res
                    logger.info(
                        "    ▸ [MD %d/%d | %s | %.1fs] %s (%s) | Prot=%s Å | Lig=%s Å | Photo=%s%s | Clash=%d",
                        done_cnt, len(md_jobs), res.get("platform", "CPU"), float(res.get("elapsed_sec", 0.0)),
                        key[0], key[1],
                        f"{res['prot_rmsd_a']:.2f}" if res.get("prot_rmsd_a") is not None else "N/A",
                        f"{res['lig_rmsd_a']:.2f}" if res.get("lig_rmsd_a") is not None else "N/A",
                        f"{res['photo_mean']:.1f}" if res.get("photo_mean") is not None else "N/A",
                        _fmt_twist_log(res),
                        int(res.get("clashes_post_min", 0)),
                    )
                elif err and any(tok in err.lower() for tok in ("cuda", "memory", "oom", "context")):
                    retry_jobs.append(job)
                else:
                    logger.warning("    ✗ [MD %d/%d] %s (%s) échoué : %s", done_cnt, len(md_jobs), key[0], key[1], err)
        if retry_jobs:
            logger.warning(
                "  ⚠ [OPENMM ANTI-OOM] %d simulation(s) basculée(s) en mode séquentiel sûr (1 worker)...",
                len(retry_jobs),
            )
            for job in retry_jobs:
                key, res, err = _run_one_job(job)
                if res is not None:
                    results_by_key[key] = res
                else:
                    logger.warning("    ✗ [MD] %s (%s) échoué en séquentiel : %s", key[0], key[1], err)
    else:
        for idx_j, job in enumerate(md_jobs, 1):
            key, res, err = _run_one_job(job)
            if res is not None:
                results_by_key[key] = res
                logger.info(
                    "    ▸ [MD %d/%d | %s | %.1fs] %s (%s) | Prot=%s Å | Lig=%s Å | Photo=%s%s | Clash=%d",
                    idx_j, len(md_jobs), res.get("platform", "CPU"), float(res.get("elapsed_sec", 0.0)),
                    key[0], key[1],
                    f"{res['prot_rmsd_a']:.2f}" if res.get("prot_rmsd_a") is not None else "N/A",
                    f"{res['lig_rmsd_a']:.2f}" if res.get("lig_rmsd_a") is not None else "N/A",
                    f"{res['photo_mean']:.1f}" if res.get("photo_mean") is not None else "N/A",
                    _fmt_twist_log(res),
                    int(res.get("clashes_post_min", 0)),
                )
            else:
                logger.warning("    ✗ [MD %d/%d] %s (%s) échoué : %s", idx_j, len(md_jobs), key[0], key[1], err)

    # Agréger les résultats GBn2 sur chaque candidat
    cand_holo_res: dict[str, dict[str, Any]] = {}
    cand_apo_res: dict[str, dict[str, Any] | None] = {}
    cand_a_photo: dict[str, float | None] = {}
    dt_total = time.time() - t_all
    for cand in selected:
        holo_res = results_by_key.get((cand.sequence.name, "holo"))
        if not holo_res:
            continue
        apo_res = results_by_key.get((cand.sequence.name, "apo"))
        _, a_photo = _apply_md_results_to_candidate(
            cand, holo_res, apo_res, solvent_label="GBn2",
        )
        cand_holo_res[cand.sequence.name] = holo_res
        cand_apo_res[cand.sequence.name] = apo_res
        cand_a_photo[cand.sequence.name] = a_photo

    # Phase 4C optionnelle : Validation finale en eau explicite TIP3P + NaCl 150 mM (Top-K finalistes)
    if explicit_enabled and cand_holo_res:
        ranked_for_explicit = sorted(
            [c for c in selected if c.sequence.name in cand_holo_res],
            key=lambda c: (
                float(c.md_stability_score if c.md_stability_score is not None else -1.0),
                float(c.composite_score or 0.0),
            ),
            reverse=True,
        )[:explicit_top_k]

        exp_jobs: list[tuple[int, ValidationResult, str, Path, bool]] = []
        for idx_e, cand in enumerate(ranked_for_explicit, 1):
            exp_jobs.append((idx_e, cand, "holo", Path(cand.pdb_path), False))
            if do_apo:
                apo_pdb = output_dir / f"{cand.sequence.name}__apo" / "pred.pdb"
                apo_src = apo_pdb if apo_pdb.is_file() else Path(cand.pdb_path)
                exp_jobs.append((idx_e, cand, "apo", apo_src, True))

        exp_workers = 2 if (has_cuda_omm and total_vram >= 34.0 and len(exp_jobs) >= 2) else 1
        logger.info(
            "  💧 [OPENMM EAU EXPLICITE %s] Validation NPT %.2f ns sur Top-%d finaliste(s) (%d sim., %d worker(s))",
            explicit_label,
            explicit_md_ns,
            len(ranked_for_explicit),
            len(exp_jobs),
            exp_workers,
        )

        exp_results: dict[tuple[str, str], dict[str, Any]] = {}
        if exp_workers > 1:
            with ThreadPoolExecutor(max_workers=exp_workers) as pool:
                fut_map = {
                    pool.submit(
                        _run_one_job,
                        job,
                        solv_mode="explicit_tip3p",
                        dur_ns=explicit_md_ns,
                        subdir_suffix="_explicit",
                    ): job
                    for job in exp_jobs
                }
                for fut in as_completed(fut_map):
                    key, res, err = fut.result()
                    if res is not None:
                        exp_results[key] = res
                        logger.info(
                            "    💧 [TIP3P | %s | %.1fs] %s (%s) | Prot=%s Å | Lig=%s Å | Photo=%s%s | HOH=%d",
                            res.get("platform", "CPU"),
                            float(res.get("elapsed_sec", 0.0)),
                            key[0],
                            key[1],
                            f"{res['prot_rmsd_a']:.2f}" if res.get("prot_rmsd_a") is not None else "N/A",
                            f"{res['lig_rmsd_a']:.2f}" if res.get("lig_rmsd_a") is not None else "N/A",
                            f"{res['photo_mean']:.1f}" if res.get("photo_mean") is not None else "N/A",
                            _fmt_twist_log(res),
                            int(res.get("n_waters", 0)),
                        )
                    else:
                        logger.warning("    ✗ [TIP3P] %s (%s) échoué : %s", key[0], key[1], err)
        else:
            for job in exp_jobs:
                key, res, err = _run_one_job(
                    job,
                    solv_mode="explicit_tip3p",
                    dur_ns=explicit_md_ns,
                    subdir_suffix="_explicit",
                )
                if res is not None:
                    exp_results[key] = res
                    logger.info(
                        "    💧 [TIP3P | %s | %.1fs] %s (%s) | Prot=%s Å | Lig=%s Å | Photo=%s%s | HOH=%d",
                        res.get("platform", "CPU"),
                        float(res.get("elapsed_sec", 0.0)),
                        key[0],
                        key[1],
                        f"{res['prot_rmsd_a']:.2f}" if res.get("prot_rmsd_a") is not None else "N/A",
                        f"{res['lig_rmsd_a']:.2f}" if res.get("lig_rmsd_a") is not None else "N/A",
                        f"{res['photo_mean']:.1f}" if res.get("photo_mean") is not None else "N/A",
                        _fmt_twist_log(res),
                        int(res.get("n_waters", 0)),
                    )
                else:
                    logger.warning("    ✗ [TIP3P] %s (%s) échoué : %s", key[0], key[1], err)

        for cand in ranked_for_explicit:
            exp_holo = exp_results.get((cand.sequence.name, "holo"))
            if not exp_holo:
                continue
            exp_apo = exp_results.get((cand.sequence.name, "apo"))
            # Archiver les métriques GBn2 avant promotion des métriques autoritaires TIP3P
            gbn2_score = cand.md_stability_score
            gbn2_lig = cand.md_holo_lig_rmsd_a
            cand.metadata["md_gbn2_stability_score"] = gbn2_score
            cand.metadata["md_gbn2_holo_lig_rmsd_a"] = gbn2_lig
            new_score, new_a_photo = _apply_md_results_to_candidate(
                cand, exp_holo, exp_apo, solvent_label=explicit_label,
            )
            cand_holo_res[cand.sequence.name] = exp_holo
            cand_apo_res[cand.sequence.name] = exp_apo
            cand_a_photo[cand.sequence.name] = new_a_photo
            # Copier les PDB finaux soluté-only + trajectoire vers _openmm_md/<state>/ pour le viewer 3D
            for st_lbl, st_res in (("holo", exp_holo), ("apo", exp_apo)):
                if not st_res:
                    continue
                dst_dir = output_dir / cand.sequence.name / "_openmm_md" / st_lbl
                dst_dir.mkdir(parents=True, exist_ok=True)
                for fname in ("pred_md_final.pdb", "pred_minimized.pdb", "md_trajectory.json"):
                    src_f = Path(st_res["final_pdb"]).parent / fname
                    if src_f.is_file():
                        try:
                            shutil.copy2(src_f, dst_dir / fname)
                        except Exception:
                            pass
            logger.info(
                "    ✓ [PROMU %s] %s | GBn2(Score=%s, Lig=%s Å) → %s(Score=%.1f, Lig=%s Å)",
                explicit_label,
                cand.sequence.name,
                f"{gbn2_score:.1f}" if gbn2_score is not None else "N/A",
                f"{gbn2_lig:.2f}" if gbn2_lig is not None else "N/A",
                explicit_label,
                new_score,
                f"{cand.md_holo_lig_rmsd_a:.2f}" if cand.md_holo_lig_rmsd_a is not None else "N/A",
            )

    md_rows: list[dict[str, Any]] = []
    for idx_c, cand in enumerate(selected, 1):
        holo_res = cand_holo_res.get(cand.sequence.name)
        if not holo_res:
            continue
        apo_res = cand_apo_res.get(cand.sequence.name)
        a_photo = cand_a_photo.get(cand.sequence.name)

        h_prot = cand.md_holo_prot_rmsd_a
        h_lig = cand.md_holo_lig_rmsd_a
        h_photo = cand.md_holo_photo_mean
        h_twist = cand.md_holo_twist_mean_deg
        h_planar = cand.md_holo_planar_pct
        h_clashes = int(holo_res.get("clashes_post_min", 0))
        a_lig = cand.md_apo_lig_rmsd_a
        a_twist = cand.md_apo_twist_mean_deg
        md_score = float(cand.md_stability_score or 0.0)
        solv_lbl = cand.md_solvent_model or "GBn2"

        twist_holo_str = (
            f", Twist={h_twist:.1f}° [{h_planar:.0f}% plan]"
            if (h_twist is not None and h_planar is not None)
            else (f", Twist={h_twist:.1f}°" if h_twist is not None else "")
        )
        delta_parts: list[str] = []
        if a_lig is not None and h_lig is not None:
            delta_parts.append(f"Lig={a_lig:.2f} Å, ΔLig={a_lig - h_lig:+.2f} Å")
        if a_twist is not None and h_twist is not None:
            delta_parts.append(f"Twist={a_twist:.1f}° (Δ{a_twist - h_twist:+.1f}°)")
        delta_str = f" | Apo({', '.join(delta_parts)})" if delta_parts else ""

        cand_elapsed = float(holo_res.get("elapsed_sec") or 0.0) + float((apo_res or {}).get("elapsed_sec") or 0.0)
        if cand_elapsed <= 0.0:
            cand_elapsed = dt_total / max(1, len(selected))
        logger.info(
            "    ✓ [MD %d/%d | %s | %s | %.1fs] %s | MD_Score=%.1f/100 | Holo(Prot=%s Å, Lig=%s Å, Photo=%s%s, Clash=%d)%s",
            idx_c, len(selected), solv_lbl, holo_res.get("platform", "CPU"), cand_elapsed,
            cand.sequence.name, md_score,
            f"{h_prot:.2f}" if h_prot is not None else "N/A",
            f"{h_lig:.2f}" if h_lig is not None else "N/A",
            f"{h_photo:.1f}" if h_photo is not None else "N/A",
            twist_holo_str,
            h_clashes,
            delta_str,
        )
        md_rows.append(
            _md_row(
                cand,
                a_photo=a_photo,
                energy_kj=holo_res.get("minimized_energy_kj"),
                clashes=h_clashes,
                plat=str(holo_res.get("platform", "")),
            )
        )

    if md_rows:
        _write_md_report(reports_dir / "md_validation.csv", md_rows)
    return validation_results


def _md_row(
    cand      : ValidationResult,
    *,
    a_photo   : float | None,
    energy_kj : float | None,
    clashes   : int,
    plat      : str,
) -> dict[str, Any]:
    d_lig = (
        round(cand.md_apo_lig_rmsd_a - cand.md_holo_lig_rmsd_a, 2)
        if (cand.md_apo_lig_rmsd_a is not None and cand.md_holo_lig_rmsd_a is not None)
        else "N/A"
    )
    d_photo = (
        round(cand.md_holo_photo_mean - a_photo, 1)
        if (cand.md_holo_photo_mean is not None and a_photo is not None)
        else "N/A"
    )
    d_twist = (
        round(cand.md_apo_twist_mean_deg - cand.md_holo_twist_mean_deg, 1)
        if (cand.md_apo_twist_mean_deg is not None and cand.md_holo_twist_mean_deg is not None)
        else "N/A"
    )
    d_planar = (
        round(cand.md_holo_planar_pct - cand.md_apo_planar_pct, 1)
        if (cand.md_holo_planar_pct is not None and cand.md_apo_planar_pct is not None)
        else "N/A"
    )
    h_twist_std = cand.metadata.get("md_holo_twist_std_deg")
    return {
        "variant_name": cand.sequence.name,
        "passed": str(cand.passed),
        "md_stability_score": cand.md_stability_score if cand.md_stability_score is not None else "N/A",
        "md_holo_prot_rmsd_a": cand.md_holo_prot_rmsd_a if cand.md_holo_prot_rmsd_a is not None else "N/A",
        "md_holo_lig_rmsd_a": cand.md_holo_lig_rmsd_a if cand.md_holo_lig_rmsd_a is not None else "N/A",
        "md_holo_photo_mean": cand.md_holo_photo_mean if cand.md_holo_photo_mean is not None else "N/A",
        "md_holo_twist_mean_deg": cand.md_holo_twist_mean_deg if cand.md_holo_twist_mean_deg is not None else "N/A",
        "md_holo_twist_std_deg": h_twist_std if h_twist_std is not None else "N/A",
        "md_holo_planar_pct": cand.md_holo_planar_pct if cand.md_holo_planar_pct is not None else "N/A",
        "md_apo_lig_rmsd_a": cand.md_apo_lig_rmsd_a if cand.md_apo_lig_rmsd_a is not None else "N/A",
        "md_apo_twist_mean_deg": cand.md_apo_twist_mean_deg if cand.md_apo_twist_mean_deg is not None else "N/A",
        "md_apo_planar_pct": cand.md_apo_planar_pct if cand.md_apo_planar_pct is not None else "N/A",
        "md_delta_lig_rmsd_a": d_lig,
        "md_delta_photo": d_photo,
        "md_delta_twist_deg": d_twist,
        "md_delta_planar_pct": d_planar,
        "md_solvent_model": cand.md_solvent_model or "GBn2",
        "md_clashes_post_min": clashes,
        "md_minimized_energy_kj": energy_kj if energy_kj is not None else "N/A",
        "md_platform": plat,
    }


def _write_md_report(path: Path, rows: list[dict[str, Any]]) -> None:
    if not rows:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    headers = list(rows[0].keys())
    with path.open("w", newline="", encoding="utf-8-sig") as fh:
        w = csv.DictWriter(fh, fieldnames=headers)
        w.writeheader()
        w.writerows(rows)
