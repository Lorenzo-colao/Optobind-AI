"""
optobind_ai.modules.refinement
==============================
Module 3-Refine — Boucle Itérative d'Affinement Ciblé (*Auto-Refine*).

Principe scientifique (standard 2025–2026 *Design → Fold → Fix*) :
  Un design *de novo* prometteur (« quasi-PASS », ex. `pLDDT 86–88`, `RMSD 1.8–3.3 Å`,
  1–3 défauts locaux `BUNS` / `Ramachandran` / `Liabilities`) est souvent à un seul cycle
  d'optimisation d'un véritable candidat **`PASS`**.

  À partir des **Top-K** meilleurs candidats Chai-1 du cycle initial, ce module :
    1. Extrait le profil par résidu de `pred.pdb` (`pLDDT` par résidu, résidus `BUNS`,
       outliers Ramachandran, motifs de vulnérabilité de séquence).
    2. Construit un masque de verrouillage intelligent (**Smart Lock Mask**) :
       - **Verrouille strictement** le motif fonctionnel (coordination métal / ancres poche)
         ainsi que les résidus déjà rigides (`pLDDT >= lock_plddt_threshold`) et propres.
       - **Libère pour ré-échantillonnage** tous les résidus défectueux (`BUNS`, `Rama`,
         `Liabilities`, boucles souples `pLDDT < lock_plddt_threshold`), en garantissant une
         fenêtre bornée (`[min_redesign_frac, max_redesign_frac]`, défaut `20 % – 55 %`).
    3. Ré-optimise les résidus ouverts sur le squelette Chai-1 relaxé via **LigandMPNN** en
       batch GPU basse température (`T = 0.06`, `omit_aa = "C"`).
    4. Applique le **Smart Pre-Filter CPU** puis valide les meilleures séquences affinées en
       parallèle via **Chai-1 multi-workers** (en réutilisant l'infrastructure VRAM existante).
"""

from __future__ import annotations

import logging
import re
import shutil
from pathlib import Path
from typing import Any

from optobind_ai.modules.biophysics import smart_pre_filter_sequences
from optobind_ai.modules.sequencing import motif_positions_from_contigs, run_proteinmpnn
from optobind_ai.modules.validation import _parse_plddt_from_pdb, run_alphafold
from optobind_ai.utils.io_helpers import (
    DesignedSequence,
    Scaffold,
    ValidationResult,
    count_pdb_residues,
)


# ──────────────────────────────────────────────────────────────────────────────
# 1. Extraction des résidus défectueux & construction du Smart Lock Mask
# ──────────────────────────────────────────────────────────────────────────────

def _parse_defect_residue_indices(result: ValidationResult, n_res: int) -> set[int]:
    """
    Extrait les indices 1-based des résidus protéiques présentant un défaut structural
    ou chimique à corriger en priorité :
      - Atomes polaires enfouis non satisfaits (`buns_details`, ex. ``HIS35:ND1, ARG69:NE``)
      - Outliers Ramachandran (`ramachandran_details`, ex. ``GLY28, ALA51``)
      - Pièges chimiques de séquence (`liabilities_details`, ex. ``DP(pos:42:acid_cleavage)``)
    """
    defects: set[int] = set()

    # 1. BUNS protéiques (ignorer les atomes de ligands LIG/FLR)
    buns_str = str(getattr(result, "buns_details", "") or "")
    for tok in re.split(r"[,;\s]+", buns_str):
        if not tok or tok.startswith(("LIG", "FLR", "-")):
            continue
        m = re.match(r"[A-Z]{3}(\d+):", tok.upper())
        if m:
            idx = int(m.group(1))
            if 1 <= idx <= n_res:
                defects.add(idx)

    # 2. Outliers Ramachandran
    rama_str = str(getattr(result, "ramachandran_details", "") or "")
    for tok in re.split(r"[,;\s]+", rama_str):
        m = re.match(r"[A-Z]{3}(\d+)", tok.upper())
        if m:
            idx = int(m.group(1))
            if 1 <= idx <= n_res:
                defects.add(idx)

    # 3. Sequence liabilities (ex: NG(pos:14:deamidation) -> ouvre pos et pos+1)
    liab_str = str(getattr(result, "liabilities_details", "") or "")
    for m in re.finditer(r"pos:(\d+)", liab_str):
        idx = int(m.group(1))
        for offset in (0, 1):
            if 1 <= idx + offset <= n_res:
                defects.add(idx + offset)

    # 4. Cystéines orphelines (ex: C11(bur:4Å²), C68(bur:3Å²)) — critique sur BoltzGen/BoltzIF
    cys_str = str(getattr(result, "unpaired_details", "") or "")
    for m in re.finditer(r"\bC(\d+)\b", cys_str.upper()):
        idx = int(m.group(1))
        if 1 <= idx <= n_res:
            defects.add(idx)

    return defects


def _find_fluorophore_shell_residues(
    pdb_path: Path | None,
    max_dist: float = 6.0,
) -> set[int]:
    """
    Identifie les indices 1-based des résidus protéiques situés à ≤ ``max_dist`` Å
    du fluorophore / ligand organique (HETATM non-eau, non-métal).
    """
    if pdb_path is None or not Path(pdb_path).is_file():
        return set()
    try:
        import numpy as np
        from optobind_ai.modules.biophysics import ALL_METAL_SYMBOLS
    except Exception:
        return set()

    metal_elems = {k.upper() for k in ALL_METAL_SYMBOLS} | {
        "ZN", "MG", "CA", "FE", "MN", "CU", "CO", "NI", "NA", "K", "CD",
    }
    water_res = {"HOH", "WAT", "TIP", "DOD"}
    lig_xyz: list[list[float]] = []
    prot_atoms: list[tuple[int, list[float]]] = []
    res_order: dict[tuple[str, int], int] = {}

    try:
        with Path(pdb_path).open("r", encoding="utf-8", errors="ignore") as fh:
            for line in fh:
                if line.startswith("ATOM  "):
                    ch = line[21]
                    try:
                        rseq = int(line[22:26].strip())
                        xyz = [float(line[30:38]), float(line[38:46]), float(line[46:54])]
                    except ValueError:
                        continue
                    key = (ch, rseq)
                    if key not in res_order:
                        res_order[key] = len(res_order) + 1
                    prot_atoms.append((res_order[key], xyz))
                elif line.startswith("HETATM"):
                    rn = line[17:20].strip().upper()
                    if rn in water_res:
                        continue
                    elem = line[76:78].strip().upper() if len(line) >= 78 else ""
                    if not elem:
                        elem = re.sub(r"[^A-Z]", "", line[12:16].strip().upper())[:2]
                    if elem == "H" or elem in metal_elems or rn in metal_elems:
                        continue
                    try:
                        lig_xyz.append([float(line[30:38]), float(line[38:46]), float(line[46:54])])
                    except ValueError:
                        continue
    except Exception:
        return set()

    if not lig_xyz or not prot_atoms:
        return set()

    lig_arr = np.asarray(lig_xyz, dtype=float)
    prot_arr = np.asarray([p[1] for p in prot_atoms], dtype=float)
    # Distances euclidiennes vectorisées (N_prot, N_lig)
    diff = prot_arr[:, None, :] - lig_arr[None, :, :]
    min_d2 = np.min(np.sum(diff * diff, axis=2), axis=1)
    cutoff2 = float(max_dist) ** 2
    return {prot_atoms[i][0] for i in np.where(min_d2 <= cutoff2)[0]}


def _find_allosteric_bridge_residues(
    holo_pdb: Path | None,
    motif_positions: list[int],
    *,
    motif_cutoff: float = 9.0,
    ligand_cutoff: float = 7.0,
) -> set[int]:
    """
    Identifie les résidus situés dans la zone de couplage allostérique entre le motif
    cible/métal (≤ ``motif_cutoff`` Å) et la poche fluorophore (≤ ``ligand_cutoff`` Å).
    """
    if holo_pdb is None or not Path(holo_pdb).is_file() or not motif_positions:
        return set()
    try:
        import numpy as np
    except Exception:
        return set()

    lig_shell = _find_fluorophore_shell_residues(holo_pdb, max_dist=ligand_cutoff)
    if not lig_shell:
        return set()

    ca_by_idx: dict[int, np.ndarray] = {}
    res_order: dict[tuple[str, int], int] = {}
    try:
        with Path(holo_pdb).open("r", encoding="utf-8", errors="ignore") as fh:
            for line in fh:
                if line.startswith("ATOM  ") and line[12:16].strip() == "CA":
                    ch = line[21]
                    try:
                        rseq = int(line[22:26].strip())
                        xyz = np.array([float(line[30:38]), float(line[38:46]), float(line[46:54])], dtype=float)
                    except ValueError:
                        continue
                    key = (ch, rseq)
                    if key not in res_order:
                        res_order[key] = len(res_order) + 1
                    ca_by_idx[res_order[key]] = xyz
    except Exception:
        return set()

    motif_pts = [ca_by_idx[m] for m in motif_positions if m in ca_by_idx]
    if not motif_pts:
        return set()
    m_arr = np.vstack(motif_pts)
    bridge: set[int] = set()
    for idx in lig_shell:
        pt = ca_by_idx.get(idx)
        if pt is None:
            continue
        if float(np.min(np.linalg.norm(m_arr - pt, axis=1))) <= motif_cutoff:
            bridge.add(idx)
    return bridge


def build_refinement_fixed_positions(
    result: ValidationResult,
    motif_positions: list[int],
    *,
    lock_plddt_threshold: float = 85.0,
    min_redesign_frac: float = 0.20,
    max_redesign_frac: float = 0.55,
    unlock_weak_pocket: bool = True,
    logger: logging.Logger | None = None,
) -> tuple[list[int], list[int]]:
    """
    Calcule ``(fixed_positions, redesign_positions)`` (indices 1-based) pour un cycle
    d'affinement LigandMPNN sur un candidat Chai-1 :
      - Le motif fonctionnel (``motif_positions``) est TOUJOURS verrouillé.
      - Tous les résidus défectueux (BUNS, Ramachandran, Liabilities) hors motif sont ouverts.
      - Si ``unlock_weak_pocket=True`` et que la poche fluorophore est encore trop ouverte
        (`photophysics_score < 65` ou `ligand_burial_pct < 75%`), les résidus de la coquille
        fluorophore (≤ 6.0 Å, hors motif) sont aussi libérés pour fermer la cavité et
        améliorer le verrouillage π-π / phénolate.
      - Les résidus de faible confiance (`pLDDT < lock_plddt_threshold`) sont ouverts.
      - La fraction ré-échantillonnée est encadrée dans ``[min_redesign_frac, max_redesign_frac]``
        en triant les résidus non-motif par priorité (défauts > poche faible > pLDDT croissant).
    """
    _log = logger or logging.getLogger("optobind")
    n_res = len(result.sequence.sequence)
    if n_res <= 0:
        return [], []

    motif_set = {p for p in motif_positions if 1 <= p <= n_res}
    defects = _parse_defect_residue_indices(result, n_res) - motif_set

    # Fermeture ciblée de la poche fluorophore si photophysique < 65 ou enfouissement < 75%
    pocket_shell: set[int] = set()
    weak_photo = result.photophysics_score is not None and float(result.photophysics_score) < 65.0
    weak_burial = 0.0 < float(result.ligand_burial_pct or 0.0) < 75.0
    if unlock_weak_pocket and (weak_photo or weak_burial) and result.pdb_path and result.pdb_path.is_file():
        pocket_shell = (_find_fluorophore_shell_residues(result.pdb_path, max_dist=6.0) & set(range(1, n_res + 1))) - motif_set

    # Lecture pLDDT par résidu depuis les B-factors de pred.pdb
    per_res_plddt: list[float] = []
    if result.pdb_path and result.pdb_path.is_file():
        per_res_plddt = _parse_plddt_from_pdb(result.pdb_path, _log)
    if len(per_res_plddt) < n_res:
        # Compléter ou normaliser si B-factors absents/incomplets
        fallback_val = float(result.plddt_mean or 75.0)
        per_res_plddt = (per_res_plddt + [fallback_val] * n_res)[:n_res]
    if per_res_plddt and max(per_res_plddt) <= 1.0:
        per_res_plddt = [v * 100.0 for v in per_res_plddt]

    mutable_pool = [i for i in range(1, n_res + 1) if i not in motif_set]
    if not mutable_pool:
        return sorted(motif_set), []

    # Résidus à ouvrir en priorité : défauts + poche fluorophore faible + pLDDT sous seuil
    open_set: set[int] = set(defects) | set(pocket_shell)
    for i in mutable_pool:
        if per_res_plddt[i - 1] < lock_plddt_threshold:
            open_set.add(i)

    min_open = max(1, int(round(len(mutable_pool) * min_redesign_frac)))
    max_open = max(min_open, int(round(len(mutable_pool) * max_redesign_frac)))

    # Trier le pool mutable par priorité de ré-design (défauts > poche faible > pLDDT croissant)
    ranked_mutable = sorted(
        mutable_pool,
        key=lambda i: (
            0 if i in defects else (1 if i in pocket_shell else 2),
            per_res_plddt[i - 1],
            i,
        ),
    )

    if len(open_set) < min_open:
        for i in ranked_mutable:
            open_set.add(i)
            if len(open_set) >= min_open:
                break
    elif len(open_set) > max_open:
        # Garder en priorité tous les défauts + poche faible (jusqu'à max_open) + pLDDT les plus bas
        open_set = set(ranked_mutable[:max_open])

    fixed_positions = sorted(set(range(1, n_res + 1)) - open_set)
    redesign_positions = sorted(open_set)
    return fixed_positions, redesign_positions


def build_multistate_switch_fixed_positions(
    result: ValidationResult,
    motif_positions: list[int],
    apo_pdb: Path | None,
    *,
    min_redesign_frac: float = 0.15,
    max_redesign_frac: float = 0.45,
    logger: logging.Logger | None = None,
) -> tuple[list[int], list[int]]:
    """
    Construit le masque de design multi-états **ON/OFF (Holo vs Apo)** :
      - Verrouille strictement le motif cible/métal et le cœur structural rigide.
      - Libère prioritairement :
          1. Les résidus stabilisant indûment le fluorophore à l'état **Apo (OFF)** (≤ 4.5 Å) ;
          2. Les résidus du **pont allostérique** entre le motif (≤ 9.0 Å) et le fluorophore (≤ 7.0 Å) ;
          3. Les résidus de la poche fluorophore Holo (≤ 6.0 Å) si photophysique < 65.
    """
    _log = logger or logging.getLogger("optobind")
    n_res = len(result.sequence.sequence)
    if n_res <= 0:
        return [], []

    motif_set = {p for p in motif_positions if 1 <= p <= n_res}
    valid_range = set(range(1, n_res + 1))
    apo_contacts = (_find_fluorophore_shell_residues(apo_pdb, max_dist=4.5) & valid_range) - motif_set
    bridge = (_find_allosteric_bridge_residues(result.pdb_path, motif_positions) & valid_range) - motif_set
    holo_shell = (_find_fluorophore_shell_residues(result.pdb_path, max_dist=6.0) & valid_range) - motif_set
    defects = _parse_defect_residue_indices(result, n_res) - motif_set

    per_res_plddt: list[float] = []
    if result.pdb_path and result.pdb_path.is_file():
        per_res_plddt = _parse_plddt_from_pdb(result.pdb_path, _log)
    if len(per_res_plddt) < n_res:
        fallback_val = float(result.plddt_mean or 80.0)
        per_res_plddt = (per_res_plddt + [fallback_val] * n_res)[:n_res]
    if per_res_plddt and max(per_res_plddt) <= 1.0:
        per_res_plddt = [v * 100.0 for v in per_res_plddt]

    mutable_pool = [i for i in range(1, n_res + 1) if i not in motif_set]
    if not mutable_pool:
        return sorted(motif_set), []

    priority_set = apo_contacts | bridge | defects
    # Ouvrir la poche Holo universellement si la photophysique est insuffisante (< 65)
    # OU si la poche manque de liaisons H spécifiques (< 2 H-bonds -> risque poche trop apolaire / faible P(bind))
    if (
        result.photophysics_score is None
        or float(result.photophysics_score) < 65.0
        or int(result.n_interface_hbonds or 0) < 2
    ):
        priority_set |= holo_shell

    # Adapter la fraction ouverte à la robustesse du parent pour ne jamais effondrer un fold fragile
    parent_plddt = float(result.plddt_mean or 0.0)
    if parent_plddt < 75.0:
        eff_max_frac = min(max_redesign_frac, 0.15)
        eff_min_frac = min(min_redesign_frac, 0.08)
    elif parent_plddt < 85.0:
        eff_max_frac = min(max_redesign_frac, 0.25)
        eff_min_frac = min(min_redesign_frac, 0.12)
    else:
        eff_max_frac = max_redesign_frac
        eff_min_frac = min_redesign_frac

    min_open = max(1, int(round(len(mutable_pool) * eff_min_frac)))
    max_open = max(min_open, int(round(len(mutable_pool) * eff_max_frac)))

    def _prio(idx: int) -> tuple[int, float, int]:
        if idx in apo_contacts and idx in bridge:
            tier = 0
        elif idx in apo_contacts:
            tier = 1
        elif idx in bridge:
            tier = 2
        elif idx in holo_shell or idx in defects:
            tier = 3
        else:
            tier = 4
        return (tier, per_res_plddt[idx - 1], idx)

    ranked = sorted(mutable_pool, key=_prio)
    open_set = set(priority_set)
    if len(open_set) < min_open:
        for i in ranked:
            open_set.add(i)
            if len(open_set) >= min_open:
                break
    elif len(open_set) > max_open:
        open_set = set(ranked[:max_open])

    return sorted(valid_range - open_set), sorted(open_set)


# ──────────────────────────────────────────────────────────────────────────────
# 2. Exécution de la Boucle Itérative d'Affinement (Module 3-Refine)
# ──────────────────────────────────────────────────────────────────────────────

def run_iterative_refinement(
    validation_results : list[ValidationResult],
    scaffolds          : list[Scaffold],
    sequences          : list[DesignedSequence],
    target_pdb         : Path,
    ligand_file        : Path,
    pdbs_dir           : Path,
    fasta_dir          : Path,
    resolved_contigs   : str,
    run_id             : str,
    dry_run            : bool,
    cfg                : dict[str, Any],
    logger             : logging.Logger,
) -> tuple[list[Scaffold], list[DesignedSequence], list[ValidationResult]]:
    """
    Exécute 1 ou plusieurs cycles d'affinement itératif (**Auto-Refine**) sur les
    Top-K meilleurs candidats Chai-1 lorsque le nombre de ``PASS`` est inférieur à
    ``refinement.target_min_pass``.

    Retourne les listes enrichies ``(scaffolds, sequences, validation_results)``
    afin que les Modules 3bis (Allostérie), 3ter (Boltz-2), Protein-Sol et le rapport
    69 colonnes bénéficient automatiquement des variants affinés.
    """
    ref_cfg = cfg.get("refinement", {})
    if not ref_cfg.get("enabled", True) or not validation_results:
        return scaffolds, sequences, validation_results

    n_cycles = max(1, int(ref_cfg.get("cycles", 1)))
    top_k = max(1, int(ref_cfg.get("top_k", 3)))
    target_min_pass = int(ref_cfg.get("target_min_pass", 2))
    always_run = bool(ref_cfg.get("always_run", False))
    min_parent_plddt = float(ref_cfg.get("min_parent_plddt", 60.0))
    lock_plddt = float(ref_cfg.get("lock_plddt_threshold", 85.0))
    min_frac = float(ref_cfg.get("min_redesign_frac", 0.20))
    max_frac = float(ref_cfg.get("max_redesign_frac", 0.55))
    ref_temp = float(ref_cfg.get("sampling_temp", 0.06))
    ref_num_seq = max(2, int(ref_cfg.get("num_seq_per_parent", 8)))
    ref_top_k_per_scaf = max(1, int(ref_cfg.get("top_k_per_scaffold", 2)))

    all_scaffolds = list(scaffolds)
    all_sequences = list(sequences)
    all_val_results = list(validation_results)

    pdbs_dir.mkdir(parents=True, exist_ok=True)
    fasta_dir.mkdir(parents=True, exist_ok=True)

    from optobind_ai.modules.validation import detect_target_metals, is_geometrically_viable_biosensor
    _val_cfg_ref = cfg.get("validation", {}) or {}
    _has_metal_ref = bool(target_pdb and Path(target_pdb).is_file() and detect_target_metals(Path(target_pdb)))
    _min_met_ref = int(_val_cfg_ref.get("min_metal_coord", 2))
    _max_dist_ref = float(_val_cfg_ref.get("max_target_reporter_dist_a", 10.5))

    for cycle in range(1, n_cycles + 1):
        # Ne sauter Auto-Refine que si l'objectif PASS est déjà atteint AVEC une interface
        # réelle (ipTM >= 0.45 sur GPU, ou 0.0 en dry-run) ET un couplage géométrique valide
        # (métal intact + cible↔fluo <= 10.5 Å) afin d'affiner aussi les poches faibles ou découplées.
        n_strong_pass = sum(
            1 for v in all_val_results
            if v.passed
            and (v.iptm is None or float(v.iptm) == 0.0 or float(v.iptm) >= 0.45)
            and is_geometrically_viable_biosensor(
                v,
                has_metal_target=_has_metal_ref,
                min_metal_bonds=_min_met_ref,
                max_target_reporter_dist_a=_max_dist_ref,
            )
        )
        if not always_run and n_strong_pass >= target_min_pass:
            logger.info(
                "  ✓ [AUTO-REFINE] Déjà %d candidat(s) PASS couplés à forte interface (objectif >= %d) — affinement non requis.",
                n_strong_pass, target_min_pass,
            )
            break

        # Sélectionner les Top-K meilleurs parents (diversifiés par squelette si possible)
        eligible = [
            v for v in all_val_results
            if v.pdb_path and v.pdb_path.is_file() and v.plddt_mean >= min_parent_plddt
        ]
        if not eligible:
            eligible = [v for v in all_val_results if v.pdb_path and v.pdb_path.is_file()]
        if not eligible:
            logger.info("  [AUTO-REFINE] Aucun squelette prédit exploitable pour l'affinement.")
            break

        # Privilégier les parents géométriquement couplés (métal intact + cible↔fluo <= 10.5 Å)
        # et fidèles au motif cristallin (< 2.0 Å) afin de ne pas affiner un leurre découplé.
        ranked = sorted(
            eligible,
            key=lambda v: (
                1 if is_geometrically_viable_biosensor(
                    v,
                    has_metal_target=_has_metal_ref,
                    min_metal_bonds=_min_met_ref,
                    max_target_reporter_dist_a=_max_dist_ref,
                ) else 0,
                1 if v.passed else 0,
                1 if (v.motif_rmsd != float("inf") and v.motif_rmsd <= 2.0) else 0,
                v.composite_score,
                v.plddt_mean,
            ),
            reverse=True,
        )
        # Privilégier la diversité de scaffolds avant de prendre 2 variants du même scaffold
        parents: list[ValidationResult] = []
        seen_scaf: set[int] = set()
        for cand in ranked:
            if cand.sequence.scaffold.index not in seen_scaf:
                parents.append(cand)
                seen_scaf.add(cand.sequence.scaffold.index)
                if len(parents) >= top_k:
                    break
        if len(parents) < top_k:
            for cand in ranked:
                if cand not in parents:
                    parents.append(cand)
                    if len(parents) >= top_k:
                        break

        logger.info(
            "  ▸ [AUTO-REFINE Cycle %d/%d] Affinement ciblé des Top-%d champions (T=%.2f, lock pLDDT>=%.0f) :",
            cycle, n_cycles, len(parents), ref_temp, lock_plddt,
        )

        # Préparer les nouveaux objets Scaffold à partir des pred.pdb Chai-1 des champions
        refined_scaffolds: list[Scaffold] = []
        for rank_i, parent in enumerate(parents, 1):
            ref_idx = 100 * cycle + rank_i
            ref_pdb = pdbs_dir / f"{run_id}_scaffold_{ref_idx:03d}.pdb"
            shutil.copy2(parent.pdb_path, ref_pdb)

            # Copier le .trb du parent si présent pour préserver le mapping exact du motif dans mRMSD
            parent_trb = parent.sequence.scaffold.pdb_path.with_suffix(".trb")
            if parent_trb.is_file():
                try:
                    shutil.copy2(parent_trb, ref_pdb.with_suffix(".trb"))
                except Exception:
                    pass

            n_res = count_pdb_residues(ref_pdb) or len(parent.sequence.sequence)
            motif_pos = motif_positions_from_contigs(
                resolved_contigs,
                n_res,
                logger,
                scaffold_pdb=parent.sequence.scaffold.pdb_path,
                target_pdb=target_pdb,
            )
            unlock_weak_pocket = bool(ref_cfg.get("unlock_weak_pocket", True))
            fixed_pos, redesign_pos = build_refinement_fixed_positions(
                parent,
                motif_pos,
                lock_plddt_threshold=lock_plddt,
                min_redesign_frac=min_frac,
                max_redesign_frac=max_frac,
                unlock_weak_pocket=unlock_weak_pocket,
                logger=logger,
            )
            logger.info(
                "    • Parent #%d : %s (Score=%.1f, pLDDT=%.1f, RMSD=%.2f Å, BUNS=%d) → %d/%d AA ré-échantillonnés (%d motif verrouillés)",
                rank_i,
                parent.sequence.name,
                parent.composite_score,
                parent.plddt_mean,
                parent.rmsd,
                parent.n_buns,
                len(redesign_pos),
                n_res,
                len(motif_pos),
            )
            orig_motif_ref = str(
                parent.sequence.scaffold.metadata.get("motif_reference_pdb")
                or parent.sequence.scaffold.pdb_path
            )
            refined_scaffolds.append(
                Scaffold(
                    index=ref_idx,
                    pdb_path=ref_pdb,
                    run_id=run_id,
                    n_residues=n_res,
                    metadata={
                        "refinement_cycle": cycle,
                        "refined_from": parent.sequence.name,
                        "motif_reference_pdb": orig_motif_ref,
                        "custom_fixed_positions": fixed_pos,
                        "redesign_positions": redesign_pos,
                        "motif_positions": motif_pos,
                    },
                )
            )

        # Étape A : Ré-échantillonnage LigandMPNN basse température sur les squelettes Chai-1
        mpnn_ref_cfg = {
            **cfg.get("proteinmpnn", {}),
            "sampling_temp": ref_temp,
            "num_seq_per_target": ref_num_seq,
            "contigs": resolved_contigs,
            "target_pdb": target_pdb,
            "ligand_file": ligand_file,
            "seed": int(cfg.get("proteinmpnn", {}).get("seed", 42)) + 100 * cycle,
        }
        ref_seqs = run_proteinmpnn(
            scaffolds=refined_scaffolds,
            output_dir=fasta_dir,
            ph=cfg.get("design", {}).get("pH", 7.4),
            dry_run=dry_run,
            cfg=mpnn_ref_cfg,
            logger=logger,
        )
        for rs in ref_seqs:
            rs.metadata["refinement_cycle"] = cycle

        # Étape B : Smart Pre-Filter CPU (sélectionne les Top-K séquences affinées les plus propres)
        existing_val_seqs = {
            str(v.sequence.sequence).strip().upper()
            for v in all_val_results
            if getattr(v, "sequence", None) and getattr(v.sequence, "sequence", "")
        }
        ref_pf_cfg = {
            **cfg,
            "pre_filter": {
                **cfg.get("pre_filter", {}),
                "top_k_per_scaffold": ref_top_k_per_scaf,
                "existing_sequences": existing_val_seqs,
            },
        }
        ref_qualified, ref_rejected = smart_pre_filter_sequences(
            sequences=ref_seqs,
            target_pdb=target_pdb,
            cfg=ref_pf_cfg,
            logger=logger,
        )
        for rej_s, reason in ref_rejected:
            rej_s.metadata["rejection_reason"] = f"[Refine C{cycle}] {reason}"

        all_scaffolds.extend(refined_scaffolds)
        all_sequences.extend(ref_seqs)

        # Fallback gracieux par squelette : garantir qu'aucun parent champion (ex. Parent #1)
        # ne soit totalement écarté si le pré-filtre strict rejette toutes ses séquences,
        # sans jamais ré-injecter une séquence déjà validée ou déjà retenue.
        kept_scaf_ids = {s.scaffold.index for s in ref_qualified}
        kept_raw_seqs = set(existing_val_seqs) | {
            str(s.sequence).strip().upper() for s in ref_qualified if getattr(s, "sequence", "")
        }
        missing_scafs = [sc.index for sc in refined_scaffolds if sc.index not in kept_scaf_ids]
        if missing_scafs:
            by_scaf: dict[int, list[DesignedSequence]] = {}
            for s in ref_seqs:
                if (
                    s.scaffold.index in missing_scafs
                    and s.index > 0
                    and str(s.sequence).strip().upper() not in kept_raw_seqs
                ):
                    by_scaf.setdefault(s.scaffold.index, []).append(s)
            rescued = 0
            for sc_idx in missing_scafs:
                pool = by_scaf.get(sc_idx) or []
                pool.sort(key=lambda s: float(getattr(s, "mpnn_score", 9.9) or 9.9))
                if pool:
                    picked = pool[0]
                    picked.metadata.pop("rejection_reason", None)
                    ref_qualified.append(picked)
                    kept_raw_seqs.add(str(picked.sequence).strip().upper())
                    rescued += 1
            if rescued:
                logger.info(
                    "  ⚠ [AUTO-REFINE Cycle %d] Fallback par squelette : +%d meilleure(s) séquence(s) MPNN retenue(s) pour parent(s) filtré(s).",
                    cycle, rescued,
                )

        if not ref_qualified:
            logger.info("  [AUTO-REFINE Cycle %d] Aucune séquence affinée générée.", cycle)
            continue

        # Étape C : Validation structurale Chai-1 multi-workers sur les séquences affinées
        val_cfg = {
            **cfg.get("validation", {}),
            **cfg.get("alphafold", {}),
            "contigs": resolved_contigs,
        }
        logger.info(
            "  ⚡ [AUTO-REFINE Cycle %d] Validation Chai-1 sur %d séquences affinées...",
            cycle, len(ref_qualified),
        )
        ref_val_results = run_alphafold(
            sequences=ref_qualified,
            ligand_file=ligand_file,
            target_pdb=target_pdb,
            output_dir=pdbs_dir,
            dry_run=dry_run,
            cfg=val_cfg,
            logger=logger,
        )
        for rv in ref_val_results:
            rv.metadata["refinement_cycle"] = cycle

        new_pass = sum(1 for v in ref_val_results if v.passed)
        best_ref = max(ref_val_results, key=lambda v: v.composite_score) if ref_val_results else None
        if best_ref:
            logger.info(
                "  ✓ [AUTO-REFINE Cycle %d] Terminé : %d nouveau(x) PASS | Meilleur affiné : %s (Score=%.1f, pLDDT=%.1f, RMSD=%.2f Å, mRMSD=%.2f Å)",
                cycle,
                new_pass,
                best_ref.sequence.name,
                best_ref.composite_score,
                best_ref.plddt_mean,
                best_ref.rmsd,
                best_ref.motif_rmsd,
            )
        all_val_results.extend(ref_val_results)

    return all_scaffolds, all_sequences, all_val_results


# ──────────────────────────────────────────────────────────────────────────────
# 3. Affinement Multi-États ON/OFF (Contre-sélection Holo vs Apo)
# ──────────────────────────────────────────────────────────────────────────────

def run_multistate_switch_refinement(
    validation_results : list[ValidationResult],
    scaffolds          : list[Scaffold],
    sequences          : list[DesignedSequence],
    target_pdb         : Path,
    ligand_file        : Path,
    pdbs_dir           : Path,
    fasta_dir          : Path,
    resolved_contigs   : str,
    run_id             : str,
    dry_run            : bool,
    cfg                : dict[str, Any],
    logger             : logging.Logger,
) -> tuple[list[Scaffold], list[DesignedSequence], list[ValidationResult]]:
    """
    Exécute un cycle ciblé de **design multi-états ON/OFF (Holo vs Apo)** après
    le Module 3bis lorsque le meilleur score allostérique reste sous
    ``refinement.target_min_switch`` (défaut `35.0/100`).

    Pour les Top-K meilleurs parents ayant déjà un repliement solide (`pLDDT >= 80`,
    `mRMSD <= 2.0 Å`) et un état Apo disponible :
      1. Identifie les résidus stabilisant indûment le fluorophore à l'état **Apo (OFF)**
         et la **zone de couplage allostérique** entre motif cible/métal et fluorophore.
      2. Ré-échantillonne uniquement cette zone via **LigandMPNN** conditionné sur l'état
         **Holo** (`T = 0.08`, motif cristallin et cœur structural strictement verrouillés).
      3. Re-valide en **Chai-1 Holo** puis en **Allostérie différentielle (Apo + Compétiteur)**
         afin d'injecter de nouveaux candidats à fort contraste ON/OFF avant **Boltz-2**.
    """
    from optobind_ai.modules.validation import (
        detect_target_metals,
        is_geometrically_viable_biosensor,
        run_differential_allostery_validation,
    )

    ref_cfg = cfg.get("refinement", {})
    if (
        not ref_cfg.get("enabled", True)
        or not ref_cfg.get("multistate_switch", True)
        or not cfg.get("allostery", {}).get("enabled", True)
        or not validation_results
    ):
        return scaffolds, sequences, validation_results

    val_cfg_sw = cfg.get("validation", {}) or {}
    has_metal_target = bool(target_pdb and Path(target_pdb).is_file() and detect_target_metals(Path(target_pdb)))
    min_metal_bonds = int(val_cfg_sw.get("min_metal_coord", 2))
    max_tgt_rep_dist = float(val_cfg_sw.get("max_target_reporter_dist_a", 10.5))
    min_holo_photo = float(val_cfg_sw.get("min_holo_photophysics", 35.0))

    target_min_switch = float(ref_cfg.get("target_min_switch", 35.0))
    switch_skip_min_plddt = float(ref_cfg.get("switch_skip_min_plddt", 88.0))
    tested_allo = [v for v in validation_results if v.allosteric_switch_score is not None]
    if not tested_allo:
        return scaffolds, sequences, validation_results

    def _viable_sw(v: ValidationResult) -> bool:
        return is_geometrically_viable_biosensor(
            v,
            has_metal_target=has_metal_target,
            min_metal_bonds=min_metal_bonds,
            max_target_reporter_dist_a=max_tgt_rep_dist,
        )

    # Ne sauter le cycle ON/OFF que si un candidat DÉJÀ :
    #   - bien replié (pLDDT >= 88, fidèle au motif),
    #   - géométriquement couplé (métal intact + cible↔fluo <= 10.5 Å — évite qu'un leurre à 27 Å saute Switch !),
    #   - lumineux en Holo (Photo >= 35) et de bon signe photophysique (ΔPhoto >= 0, jamais inversé !),
    #   - et commutant (Switch >= target_min_switch).
    qualified_switch = [
        v for v in tested_allo
        if float(v.allosteric_switch_score or 0.0) >= target_min_switch
        and float(v.plddt_mean or 0.0) >= switch_skip_min_plddt
        and (v.motif_rmsd <= 1.5 or v.rmsd <= 2.0)
        and _viable_sw(v)
        and (v.photophysics_score is None or float(v.photophysics_score) >= min_holo_photo)
        and (v.delta_photophysics_on_off is None or float(v.delta_photophysics_on_off) >= 0.0)
    ]
    best_switch = max(float(v.allosteric_switch_score or 0.0) for v in tested_allo)
    if qualified_switch and not bool(ref_cfg.get("always_run_switch", False)):
        best_q = max(qualified_switch, key=lambda v: float(v.allosteric_switch_score or 0.0))
        logger.info(
            "  ✓ [MULTI-STATE SWITCH] Candidat robuste et couplé déjà commutant (%s : Switch=%.1f/100 >= %.1f, pLDDT=%.1f, Dist=%s Å) — cycle ON/OFF non requis.",
            best_q.sequence.name,
            float(best_q.allosteric_switch_score or 0.0),
            target_min_switch,
            best_q.plddt_mean,
            f"{best_q.target_reporter_dist_a:.1f}" if best_q.target_reporter_dist_a is not None else "N/A",
        )
        return scaffolds, sequences, validation_results

    top_k = max(1, int(ref_cfg.get("switch_top_k", 2)))
    switch_temp = float(ref_cfg.get("switch_sampling_temp", 0.08))
    switch_num_seq = max(2, int(ref_cfg.get("num_seq_per_parent", 8)))
    switch_top_k_per_scaf = max(1, int(ref_cfg.get("switch_top_k_per_scaffold", 2)))

    # Sélectionner les meilleurs parents robustes (pLDDT >= 75) et fidèles au motif cristallin
    switch_min_plddt = float(ref_cfg.get("switch_min_parent_plddt", 75.0))
    eligible = [
        v for v in tested_allo
        if v.pdb_path and v.pdb_path.is_file() and v.plddt_mean >= switch_min_plddt
    ]
    if not eligible:
        eligible = [
            v for v in tested_allo
            if v.pdb_path and v.pdb_path.is_file() and v.plddt_mean >= float(ref_cfg.get("min_parent_plddt", 60.0))
        ]
    if not eligible:
        eligible = [v for v in tested_allo if v.pdb_path and v.pdb_path.is_file()]
    if not eligible:
        return scaffolds, sequences, validation_results

    ranked = sorted(
        eligible,
        key=lambda v: (
            1 if _viable_sw(v) else 0,
            1 if v.passed else 0,
            1 if v.plddt_mean >= switch_min_plddt else 0,
            1 if (v.motif_rmsd != float("inf") and v.motif_rmsd <= 2.0) else 0,
            round(
                float(v.composite_score or 0.0)
                + 0.5 * float(v.allosteric_switch_score or 0.0)
                + 0.2 * max(0.0, float(v.delta_photophysics_on_off or 0.0)),
                2,
            ),
        ),
        reverse=True,
    )
    parents: list[ValidationResult] = []
    seen_scaf: set[int] = set()
    for cand in ranked:
        if cand.sequence.scaffold.index not in seen_scaf:
            parents.append(cand)
            seen_scaf.add(cand.sequence.scaffold.index)
            if len(parents) >= top_k:
                break

    pdbs_dir.mkdir(parents=True, exist_ok=True)
    fasta_dir.mkdir(parents=True, exist_ok=True)

    logger.info(
        "  ▸ [MULTI-STATE SWITCH] Design ON/OFF ciblé sur Top-%d parent(s) (meilleur Switch=%.1f < %.1f, T=%.2f) :",
        len(parents), best_switch, target_min_switch, switch_temp,
    )

    sw_scaffolds: list[Scaffold] = []
    for rank_i, parent in enumerate(parents, 1):
        sw_idx = 200 + rank_i
        sw_pdb = pdbs_dir / f"{run_id}_scaffold_{sw_idx:03d}.pdb"
        shutil.copy2(parent.pdb_path, sw_pdb)

        orig_motif_ref_str = str(
            parent.sequence.scaffold.metadata.get("motif_reference_pdb")
            or parent.sequence.scaffold.pdb_path
        )
        orig_trb = Path(orig_motif_ref_str).with_suffix(".trb")
        if orig_trb.is_file():
            try:
                shutil.copy2(orig_trb, sw_pdb.with_suffix(".trb"))
            except Exception:
                pass

        n_res = count_pdb_residues(sw_pdb) or len(parent.sequence.sequence)
        motif_pos = motif_positions_from_contigs(
            resolved_contigs,
            n_res,
            logger,
            scaffold_pdb=Path(orig_motif_ref_str),
            target_pdb=target_pdb,
        )
        apo_pdb = pdbs_dir / f"{parent.sequence.name}__apo" / "pred.pdb"
        fixed_pos, redesign_pos = build_multistate_switch_fixed_positions(
            parent,
            motif_pos,
            apo_pdb=apo_pdb if apo_pdb.is_file() else None,
            logger=logger,
        )
        logger.info(
            "    • Switch Parent #%d : %s (Switch=%.1f, Photo=%s, ΔPhoto=%s) → %d/%d AA pont allostérique/Apo ouverts",
            rank_i,
            parent.sequence.name,
            float(parent.allosteric_switch_score or 0.0),
            f"{parent.photophysics_score:.1f}" if parent.photophysics_score is not None else "N/A",
            f"{parent.delta_photophysics_on_off:+.1f}" if parent.delta_photophysics_on_off is not None else "N/A",
            len(redesign_pos),
            n_res,
        )
        sw_scaffolds.append(
            Scaffold(
                index=sw_idx,
                pdb_path=sw_pdb,
                run_id=run_id,
                n_residues=n_res,
                metadata={
                    "refinement_cycle": 2,
                    "refinement_mode": "multistate_switch",
                    "refined_from": parent.sequence.name,
                    "motif_reference_pdb": orig_motif_ref_str,
                    "custom_fixed_positions": fixed_pos,
                    "redesign_positions": redesign_pos,
                    "motif_positions": motif_pos,
                },
            )
        )

    # Si tous les parents retenus ont déjà un cœur ultra-rigide (pLDDT >= 90) et un Switch faible (< 25),
    # relever légèrement la température (0.12) pour explorer des mutations polaires/allostériques sans stagnation.
    eff_switch_temp = switch_temp
    if (
        parents
        and all(float(p.plddt_mean or 0.0) >= 90.0 for p in parents)
        and all(float(p.allosteric_switch_score or 0.0) < 25.0 for p in parents)
    ):
        eff_switch_temp = max(switch_temp, 0.12)

    mpnn_sw_cfg = {
        **cfg.get("proteinmpnn", {}),
        "sampling_temp": eff_switch_temp,
        "num_seq_per_target": switch_num_seq,
        "contigs": resolved_contigs,
        "target_pdb": target_pdb,
        "ligand_file": ligand_file,
        "seed": int(cfg.get("proteinmpnn", {}).get("seed", 42)) + 200,
    }
    sw_seqs = run_proteinmpnn(
        scaffolds=sw_scaffolds,
        output_dir=fasta_dir,
        ph=cfg.get("design", {}).get("pH", 7.4),
        dry_run=dry_run,
        cfg=mpnn_sw_cfg,
        logger=logger,
    )
    for ss in sw_seqs:
        ss.metadata["refinement_cycle"] = 2
        ss.metadata["refinement_mode"] = "multistate_switch"

    existing_val_seqs = {
        str(v.sequence.sequence).strip().upper()
        for v in validation_results
        if getattr(v, "sequence", None) and getattr(v.sequence, "sequence", "")
    }
    sw_pf_cfg = {
        **cfg,
        "pre_filter": {
            **cfg.get("pre_filter", {}),
            "top_k_per_scaffold": switch_top_k_per_scaf,
            "existing_sequences": existing_val_seqs,
        },
    }
    sw_qualified, sw_rejected = smart_pre_filter_sequences(
        sequences=sw_seqs,
        target_pdb=target_pdb,
        cfg=sw_pf_cfg,
        logger=logger,
    )
    for rej_s, reason in sw_rejected:
        rej_s.metadata["rejection_reason"] = f"[Switch C2] {reason}"

    # Fallback gracieux par squelette (sans ré-injecter une séquence déjà validée ou déjà retenue)
    kept_ids = {s.scaffold.index for s in sw_qualified}
    kept_raw_seqs = set(existing_val_seqs) | {
        str(s.sequence).strip().upper() for s in sw_qualified if getattr(s, "sequence", "")
    }
    for sc in sw_scaffolds:
        if sc.index not in kept_ids:
            pool = [
                s for s in sw_seqs
                if s.scaffold.index == sc.index
                and s.index > 0
                and str(s.sequence).strip().upper() not in kept_raw_seqs
            ]
            pool.sort(key=lambda s: float(getattr(s, "mpnn_score", 9.9) or 9.9))
            if pool:
                pool[0].metadata.pop("rejection_reason", None)
                sw_qualified.append(pool[0])
                kept_raw_seqs.add(str(pool[0].sequence).strip().upper())

    all_scaffolds = list(scaffolds) + sw_scaffolds
    all_sequences = list(sequences) + sw_seqs
    all_val_results = list(validation_results)

    if not sw_qualified:
        return all_scaffolds, all_sequences, all_val_results

    val_cfg = {
        **cfg.get("validation", {}),
        **cfg.get("alphafold", {}),
        "contigs": resolved_contigs,
    }
    logger.info("  ⚡ [MULTI-STATE SWITCH] Validation Chai-1 Holo sur %d séquences ON/OFF...", len(sw_qualified))
    sw_val = run_alphafold(
        sequences=sw_qualified,
        ligand_file=ligand_file,
        target_pdb=target_pdb,
        output_dir=pdbs_dir,
        dry_run=dry_run,
        cfg=val_cfg,
        logger=logger,
    )
    for rv in sw_val:
        rv.metadata["refinement_cycle"] = 2
        rv.metadata["refinement_mode"] = "multistate_switch"

    if sw_val:
        sw_allo_cfg = {
            **cfg,
            "allostery": {
                **cfg.get("allostery", {}),
                "top_k": min(len(sw_val), max(2, top_k)),
            },
        }
        run_differential_allostery_validation(
            validation_results=sw_val,
            ligand_file=ligand_file,
            target_pdb=target_pdb,
            output_dir=pdbs_dir,
            dry_run=dry_run,
            cfg=sw_allo_cfg,
            logger=logger,
        )
        best_sw = max(sw_val, key=lambda v: float(v.allosteric_switch_score or 0.0))
        logger.info(
            "  ✓ [MULTI-STATE SWITCH] Terminé : meilleur candidat ON/OFF = %s (Switch=%.1f/100, ΔPhoto=%s, pLDDT=%.1f, mRMSD=%.2f Å)",
            best_sw.sequence.name,
            float(best_sw.allosteric_switch_score or 0.0),
            f"{best_sw.delta_photophysics_on_off:+.1f}" if best_sw.delta_photophysics_on_off is not None else "N/A",
            best_sw.plddt_mean,
            best_sw.motif_rmsd,
        )
        all_val_results.extend(sw_val)

    return all_scaffolds, all_sequences, all_val_results
