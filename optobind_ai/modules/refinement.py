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
    get_root_scaffold_id,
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

    # 5. Patchs hydrophobes locaux de surface (SAP 3D hotspots, ex: LEU14(0.52), ILE18(0.41))
    sap_str = str(getattr(result, "sap_hotspots", "") or "")
    for tok in re.split(r"[,;\s]+", sap_str):
        m = re.match(r"[A-Z]{3}(\d+)\(", tok.upper())
        if m:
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

    # Fermeture ciblée de la poche fluorophore si photophysique < 65 ou enfouissement < 85%
    pocket_shell: set[int] = set()
    weak_photo = result.photophysics_score is not None and float(result.photophysics_score) < 65.0
    weak_burial = 0.0 < float(result.ligand_burial_pct or 0.0) < 85.0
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
# 1bis. Design Négatif Multi-États (Holo − α·Apo − β·OffTarget) & Biais Photophysique
# ──────────────────────────────────────────────────────────────────────────────

_CANONICAL_AAS = "ACDEFGHIKLMNPQRSTVWY"


def compute_negative_design_bias_from_logprobs(
    apo_score_data       : dict[str, Any] | None,
    offtarget_score_data : dict[str, Any] | None,
    redesign_positions   : list[int],
    *,
    alpha_apo            : float = 0.50,
    beta_offtarget       : float = 0.30,
    max_abs_bias         : float = 2.0,
    chain_id             : str = "A",
    omit_aa              : str = "C",
) -> dict[str, dict[str, float]]:
    """
    Calcule le biais de logits par résidu pour un **design négatif multi-états**
    (``logits_eff = logits(Holo) − α·logP_centered(Apo) − β·logP_centered(OffTarget)``).

    Seules les positions mutables (``redesign_positions``) sont biaisées ; chaque
    profil ``log_probs`` est centré par résidu sur les 20 AA canoniques pour préserver
    l'échelle thermique de LigandMPNN et borné dans ``[-max_abs_bias, +max_abs_bias]``.
    """
    if not redesign_positions or (not apo_score_data and not offtarget_score_data):
        return {}

    import numpy as np

    omit_set = set(str(omit_aa or "").upper())
    pos_set = {int(p) for p in redesign_positions if int(p) > 0}

    def _extract_centered_by_pos(score_data: dict[str, Any] | None) -> dict[int, dict[str, float]]:
        if not score_data:
            return {}
        lp = np.asarray(score_data.get("log_probs"), dtype=np.float64)
        if lp.ndim == 3:
            lp = lp.mean(axis=0)
        if lp.ndim != 2 or lp.shape[0] == 0:
            return {}
        alphabet = str(score_data.get("alphabet") or "ACDEFGHIKLMNPQRSTVWYX")
        res_names = score_data.get("residue_names") or {}
        aa_cols = [(idx, ch) for idx, ch in enumerate(alphabet) if ch in _CANONICAL_AAS and idx < lp.shape[1]]
        if not aa_cols:
            return {}
        col_indices = [idx for idx, _ in aa_cols]

        out: dict[int, dict[str, float]] = {}
        for row_i in range(lp.shape[0]):
            rname = str(res_names.get(row_i, res_names.get(str(row_i), "")))
            m_pos = re.search(r"(\d+)$", rname)
            pos_1 = int(m_pos.group(1)) if m_pos else (row_i + 1)
            if pos_1 not in pos_set:
                continue
            vals = lp[row_i, col_indices]
            if not np.all(np.isfinite(vals)):
                continue
            centered = vals - float(np.mean(vals))
            out[pos_1] = {aa: float(centered[k]) for k, (_, aa) in enumerate(aa_cols)}
        return out

    apo_map = _extract_centered_by_pos(apo_score_data)
    off_map = _extract_centered_by_pos(offtarget_score_data)
    if not apo_map and not off_map:
        return {}

    bias_out: dict[str, dict[str, float]] = {}
    lim = max(0.25, float(max_abs_bias))
    for pos in sorted(pos_set):
        a_prof = apo_map.get(pos)
        o_prof = off_map.get(pos)
        if not a_prof and not o_prof:
            continue
        res_bias: dict[str, float] = {}
        for aa in _CANONICAL_AAS:
            if aa in omit_set:
                continue
            val = 0.0
            if a_prof and aa in a_prof:
                val -= float(alpha_apo) * a_prof[aa]
            if o_prof and aa in o_prof:
                val -= float(beta_offtarget) * o_prof[aa]
            val = max(-lim, min(lim, val))
            if abs(val) >= 0.05:
                res_bias[aa] = round(val, 3)
        if res_bias:
            bias_out[f"{chain_id}{pos}"] = res_bias
    return bias_out


def build_photophysics_pocket_bias(
    pdb_path             : Path | None,
    redesign_positions   : list[int],
    *,
    shell_cutoff         : float = 5.5,
    hbond_polar_cutoff   : float = 4.8,
    max_hbond_positions  : int = 3,
    strength             : float = 1.0,
    chain_id             : str = "A",
    omit_aa              : str = "C",
) -> tuple[dict[str, dict[str, float]], dict[str, list[int]]]:
    """
    Construit un biais LigandMPNN géométrique **universel** pour tout fluorophore
    organique conjugué (DFHO, DFHBI-1T, HBR/FAST, GFP-like, etc.) afin de bloquer
    la rotation TICT et renforcer la liaison spécifique sans sur-polariser la poche :
      - **Positions face-à-face au plan π** (``|cos θ| >= 0.55`` par rapport à la
        normale SVD du chromophore) → **étau aromatique plan** (``W, Y, F, H``).
      - **Au plus ``max_hbond_positions`` (défaut 3) positions les plus proches des
        atomes O/N du fluorophore** → liaisons H ciblées (``R, H, Q, N, T, Y, S``),
        limitant l'entrée d'eau et les BUNS.
      - **Reste de la coquille** → **cage hydrophobe/aromatique rigide**
        (``L, I, V, F, W, Y, M``) qui exclut le solvant autour du pont méthine.
    """
    stats: dict[str, list[int]] = {
        "pi_stack_positions": [],
        "hbond_positions": [],
        "hydrophobic_cage_positions": [],
    }
    if pdb_path is None or not Path(pdb_path).is_file() or not redesign_positions:
        return {}, stats

    try:
        import numpy as np
        from optobind_ai.modules.biophysics import ALL_METAL_SYMBOLS
    except Exception:
        return {}, stats

    metal_elems = {k.upper() for k in ALL_METAL_SYMBOLS} | {
        "ZN", "MG", "CA", "FE", "MN", "CU", "CO", "NI", "NA", "K", "CD",
    }
    water_res = {"HOH", "WAT", "TIP", "DOD"}
    omit_set = set(str(omit_aa or "").upper())
    pos_set = {int(p) for p in redesign_positions if int(p) > 0}

    # Parser les atomes protéiques par résidu (1-indexé) et les groupes ligands organiques
    res_order: dict[tuple[str, int], int] = {}
    prot_res_atoms: dict[int, list[list[float]]] = {}
    prot_res_anchor: dict[int, list[float]] = {}
    org_groups: dict[tuple[str, str, int], list[tuple[str, list[float]]]] = {}

    try:
        with Path(pdb_path).open("r", encoding="utf-8", errors="ignore") as fh:
            for line in fh:
                if line.startswith("ATOM  "):
                    ch = line[21]
                    aname = line[12:16].strip()
                    elem = (line[76:78].strip() if len(line) >= 78 else "").upper()
                    if elem == "H":
                        continue
                    try:
                        rseq = int(line[22:26].strip())
                        xyz = [float(line[30:38]), float(line[38:46]), float(line[46:54])]
                    except ValueError:
                        continue
                    key = (ch, rseq)
                    if key not in res_order:
                        res_order[key] = len(res_order) + 1
                    idx1 = res_order[key]
                    prot_res_atoms.setdefault(idx1, []).append(xyz)
                    if aname == "CB" or (aname == "CA" and idx1 not in prot_res_anchor):
                        prot_res_anchor[idx1] = xyz
                elif line.startswith("HETATM"):
                    rname = line[17:20].strip().upper()
                    if rname in water_res:
                        continue
                    aname = line[12:16].strip()
                    elem = (line[76:78].strip() if len(line) >= 78 else "").upper()
                    if not elem:
                        elem = re.sub(r"[^A-Za-z]", "", aname).upper()[:2]
                    if elem == "H" or elem in metal_elems or rname in metal_elems:
                        continue
                    ch = line[21]
                    try:
                        rseq = int(line[22:26].strip())
                        xyz = [float(line[30:38]), float(line[38:46]), float(line[46:54])]
                    except ValueError:
                        continue
                    org_groups.setdefault((ch, rname, rseq), []).append((elem, xyz))
    except Exception:
        return {}, stats

    if not org_groups or not prot_res_atoms:
        return {}, stats

    # Sélectionner le fluorophore (priorité FLR / LIG2 si double ligand, sinon le groupe organique)
    items = list(org_groups.items())
    flr_idx = len(items) - 1
    for i, ((_, rn, _), _) in enumerate(items):
        if rn in ("FLR", "LIG2"):
            flr_idx = i
            break
    lig_entries = items[flr_idx][1]
    if len(lig_entries) < 4:
        return {}, stats

    lig_xyz = np.asarray([xyz for _, xyz in lig_entries], dtype=np.float64)
    lig_com = np.mean(lig_xyz, axis=0)
    polar_xyz = np.asarray([xyz for el, xyz in lig_entries if el in ("O", "N")], dtype=np.float64)

    # Plan principal moyen du chromophore via SVD
    centered = lig_xyz - lig_com
    _, _, vt = np.linalg.svd(centered, full_matrices=False)
    plane_normal = vt[2]
    norm_len = float(np.linalg.norm(plane_normal))
    if norm_len < 1e-8:
        return {}, stats
    plane_normal = plane_normal / norm_len

    s_mult = max(0.2, min(1.8, float(strength)))
    # Face-à-face π-stacking : privilégier Phe / Tyr décalé / Arg cation-π / His (zéro quenching PET)
    # et dissuader Trp face-à-face (fort donneur d'électron PET sur DFHBI/DFHO fluorés).
    # Trp reste autorisé en orientation liaison H / bord-à-face dans hb_template (comme W27 dans 6CZI).
    pi_template = {"F": 0.95, "Y": 0.75, "R": 0.65, "H": 0.55, "W": -0.35, "G": -0.60, "A": -0.30}
    hb_template = {"R": 0.80, "H": 0.70, "Q": 0.65, "N": 0.65, "T": 0.55, "Y": 0.55, "S": 0.50, "W": 0.45, "K": 0.40}
    cage_template = {"F": 0.70, "L": 0.60, "I": 0.60, "Y": 0.55, "V": 0.50, "M": 0.45, "W": 0.35, "G": -0.45, "D": -0.35, "E": -0.35}

    bias_out: dict[str, dict[str, float]] = {}
    hbond_candidates: list[tuple[float, int]] = []
    cage_candidates: list[int] = []
    for pos in sorted(pos_set):
        r_atoms = prot_res_atoms.get(pos)
        if not r_atoms:
            continue
        r_arr = np.asarray(r_atoms, dtype=np.float64)
        min_d_lig = float(np.min(np.linalg.norm(r_arr[:, None, :] - lig_xyz[None, :, :], axis=-1)))
        if min_d_lig > shell_cutoff:
            continue

        anchor = np.asarray(prot_res_anchor.get(pos, np.mean(r_arr, axis=0)), dtype=np.float64)
        rel_v = anchor - lig_com
        rel_n = float(np.linalg.norm(rel_v))
        cos_theta = abs(float(np.dot(rel_v / rel_n, plane_normal))) if rel_n > 1e-6 else 0.0

        min_d_polar = (
            float(np.min(np.linalg.norm(r_arr[:, None, :] - polar_xyz[None, :, :], axis=-1)))
            if len(polar_xyz) > 0
            else 99.0
        )

        if cos_theta >= 0.55:
            stats["pi_stack_positions"].append(pos)
            res_bias = {aa: round(w * s_mult, 3) for aa, w in pi_template.items() if aa not in omit_set}
            if res_bias:
                bias_out[f"{chain_id}{pos}"] = res_bias
        elif min_d_polar <= hbond_polar_cutoff:
            hbond_candidates.append((min_d_polar, pos))
        else:
            cage_candidates.append(pos)

    # Plafonner les ancres polaires aux max_hbond_positions plus proches des atomes O/N du fluo ;
    # convertir le surplus en cage hydrophobe/aromatique rigide (exclut l'eau, évite les BUNS).
    hbond_candidates.sort(key=lambda t: t[0])
    hb_cap = max(1, int(max_hbond_positions))
    for _, pos in hbond_candidates[:hb_cap]:
        stats["hbond_positions"].append(pos)
        res_bias = {aa: round(w * s_mult, 3) for aa, w in hb_template.items() if aa not in omit_set}
        if res_bias:
            bias_out[f"{chain_id}{pos}"] = res_bias
    for _, pos in hbond_candidates[hb_cap:]:
        cage_candidates.append(pos)
    for pos in sorted(set(cage_candidates)):
        stats["hydrophobic_cage_positions"].append(pos)
        res_bias = {aa: round(w * s_mult, 3) for aa, w in cage_template.items() if aa not in omit_set}
        if res_bias:
            bias_out[f"{chain_id}{pos}"] = res_bias

    return bias_out, stats


def merge_aa_biases(
    *bias_dicts  : dict[str, dict[str, float]] | None,
    max_abs_bias : float = 2.5,
) -> dict[str, dict[str, float]]:
    """Fusionne additivement plusieurs cartes de biais AA par résidu en bornant à ±max_abs_bias."""
    merged: dict[str, dict[str, float]] = {}
    lim = max(0.25, float(max_abs_bias))
    for bd in bias_dicts:
        if not bd:
            continue
        for rk, aa_map in bd.items():
            target = merged.setdefault(str(rk), {})
            for aa, val in aa_map.items():
                target[aa] = target.get(aa, 0.0) + float(val)
    clean: dict[str, dict[str, float]] = {}
    for rk, aa_map in merged.items():
        clipped = {
            aa: round(max(-lim, min(lim, v)), 3)
            for aa, v in aa_map.items()
            if abs(v) >= 0.05
        }
        if clipped:
            clean[rk] = clipped
    return clean


def build_pocket_maturation_fixed_positions(
    pdb_path            : Path | None,
    n_res               : int,
    motif_positions     : list[int],
    *,
    shell_cutoff        : float = 5.5,
    min_open            : int = 4,
    max_open            : int = 12,
    extra_defects       : set[int] | None = None,
    protected_positions : set[int] | None = None,
) -> tuple[list[int], list[int]]:
    """
    Construit un masque ultra-chirurgical pour la **maturation d'affinité & photophysique
    guidée par Boltz-2 (Module 3quater)** : verrouille ~90–94 % de la protéine (motif + cœur
    structural validé + ancres photophysiques actives ``protected_positions``) et n'ouvre que
    les 4–12 résidus directement en contact avec le fluorophore (≤ ``shell_cutoff`` Å, hors
    motif et hors ancres protégées), triés du plus proche au plus éloigné.
    """
    if n_res <= 0:
        return [], []
    valid_range = set(range(1, n_res + 1))
    motif_set = {int(p) for p in motif_positions if 1 <= int(p) <= n_res}
    defect_set = {int(p) for p in (extra_defects or set()) if 1 <= int(p) <= n_res}
    # Les défauts explicites (BUNS / clash) restent toujours éditables même s'ils étaient protégés
    protected_set = {
        int(p) for p in (protected_positions or set())
        if 1 <= int(p) <= n_res
    } - motif_set - defect_set

    # Trier les résidus de la coquille par distance minimale croissante au fluorophore
    dist_by_pos: dict[int, float] = {}
    if pdb_path and Path(pdb_path).is_file():
        try:
            import numpy as np
            from optobind_ai.modules.biophysics import ALL_METAL_SYMBOLS
            metal_elems = {k.upper() for k in ALL_METAL_SYMBOLS} | {
                "ZN", "MG", "CA", "FE", "MN", "CU", "CO", "NI", "NA", "K", "CD",
            }
            water_res = {"HOH", "WAT", "TIP", "DOD"}
            res_order: dict[tuple[str, int], int] = {}
            prot_atoms: dict[int, list[list[float]]] = {}
            org_groups: dict[tuple[str, str, int], list[list[float]]] = {}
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
                        prot_atoms.setdefault(res_order[key], []).append(xyz)
                    elif line.startswith("HETATM"):
                        rname = line[17:20].strip().upper()
                        if rname in water_res:
                            continue
                        aname = line[12:16].strip()
                        elem = (line[76:78].strip() if len(line) >= 78 else "").upper()
                        if not elem:
                            elem = re.sub(r"[^A-Za-z]", "", aname).upper()[:2]
                        if elem == "H" or elem in metal_elems or rname in metal_elems:
                            continue
                        ch = line[21]
                        try:
                            rseq = int(line[22:26].strip())
                            xyz = [float(line[30:38]), float(line[38:46]), float(line[46:54])]
                        except ValueError:
                            continue
                        org_groups.setdefault((ch, rname, rseq), []).append(xyz)
            if org_groups and prot_atoms:
                items = list(org_groups.items())
                flr_idx = len(items) - 1
                for i, ((_, rn, _), _) in enumerate(items):
                    if rn in ("FLR", "LIG2"):
                        flr_idx = i
                        break
                lig_arr = np.asarray(items[flr_idx][1], dtype=np.float64)
                for idx1, pts in prot_atoms.items():
                    if idx1 in motif_set or idx1 > n_res:
                        continue
                    d = float(np.min(np.linalg.norm(np.asarray(pts, dtype=np.float64)[:, None, :] - lig_arr[None, :, :], axis=-1)))
                    dist_by_pos[idx1] = d
        except Exception:
            dist_by_pos = {}

    all_sorted = [p for p, _ in sorted(dist_by_pos.items(), key=lambda kv: (kv[1], kv[0]))]
    shell_sorted = [
        p for p, d in sorted(dist_by_pos.items(), key=lambda kv: (kv[1], kv[0]))
        if d <= shell_cutoff and p not in protected_set
    ]
    if len(shell_sorted) < min_open and dist_by_pos:
        # Compléter d'abord avec la 2e couronne non protégée (jusqu'à 7.5 Å) avant de toucher aux ancres
        ext_unprot = [
            p for p in all_sorted
            if p not in protected_set and p not in shell_sorted and dist_by_pos[p] <= max(shell_cutoff + 2.0, 7.5)
        ]
        shell_sorted.extend(ext_unprot[: max(0, min_open - len(shell_sorted))])
    if len(shell_sorted) < min_open and dist_by_pos:
        # Dernier recours si la poche entière est verrouillée : libérer les ancres les plus éloignées
        fallback_prot = [p for p in reversed(all_sorted) if p not in shell_sorted]
        shell_sorted.extend(fallback_prot[: max(0, min_open - len(shell_sorted))])

    open_list: list[int] = list(shell_sorted[:max_open])
    if defect_set:
        # Toujours ouvrir jusqu'à 2 défauts majeurs (BUNS poche / DP liability hors motif)
        # même si la coquille atteint déjà max_open (évite de garder ARG116:NE / DP108 figés).
        added_def = 0
        for d_pos in sorted(defect_set):
            if d_pos in valid_range and d_pos not in motif_set and d_pos not in open_list:
                if len(open_list) < max_open or added_def < 2:
                    open_list.append(d_pos)
                    added_def += 1

    if not open_list:
        fallback = [p for p in range(1, n_res + 1) if p not in motif_set and p not in protected_set][:min_open]
        if not fallback:
            fallback = [p for p in range(1, n_res + 1) if p not in motif_set][:min_open]
        open_list = fallback

    open_set = set(open_list)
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
        # Privilégier la diversité de lignée racine (root_scaffold_id) avant de prendre 2 variants de la même lignée
        parents: list[ValidationResult] = []
        seen_roots: set[int] = set()
        for cand in ranked:
            rid = get_root_scaffold_id(cand)
            if rid not in seen_roots:
                parents.append(cand)
                seen_roots.add(rid)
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
            # Biais photophysique ciblé (étau π–π + pont H phénolate) si la photophysique est encore faible
            photo_bias: dict[str, dict[str, float]] = {}
            photo_tag = ""
            use_photo_bias = bool(ref_cfg.get("photophysics_pocket_bias", True))
            if use_photo_bias and (
                (parent.photophysics_score is not None and float(parent.photophysics_score) < 65.0)
                or int(parent.n_interface_hbonds or 0) < 2
            ):
                omit_aa_cfg = str(cfg.get("proteinmpnn", {}).get("omit_aa", "C"))
                photo_bias, p_stats = build_photophysics_pocket_bias(
                    ref_pdb,
                    redesign_pos,
                    strength=float(ref_cfg.get("photophysics_bias_strength", 0.85)),
                    omit_aa=omit_aa_cfg,
                )
                if photo_bias:
                    photo_tag = (
                        f" | biais fluo: {len(p_stats['pi_stack_positions'])} π-π, "
                        f"{len(p_stats['hbond_positions'])} H-bond"
                    )
            logger.info(
                "    • Parent #%d : %s (Score=%.1f, pLDDT=%.1f, RMSD=%.2f Å, BUNS=%d) → %d/%d AA ré-échantillonnés (%d motif verrouillés%s)",
                rank_i,
                parent.sequence.name,
                parent.composite_score,
                parent.plddt_mean,
                parent.rmsd,
                parent.n_buns,
                len(redesign_pos),
                n_res,
                len(motif_pos),
                photo_tag,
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
                        "root_scaffold_id": get_root_scaffold_id(parent),
                        "motif_reference_pdb": orig_motif_ref,
                        "custom_fixed_positions": fixed_pos,
                        "redesign_positions": redesign_pos,
                        "motif_positions": motif_pos,
                        "custom_aa_bias": photo_bias,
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
                from optobind_ai.modules.biophysics import _effective_nll_score
                pool.sort(key=_effective_nll_score)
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
    seen_roots: set[int] = set()
    for cand in ranked:
        rid = get_root_scaffold_id(cand)
        if rid not in seen_roots:
            parents.append(cand)
            seen_roots.add(rid)
            if len(parents) >= top_k:
                break
    if len(parents) < top_k:
        for cand in ranked:
            if cand not in parents:
                parents.append(cand)
                if len(parents) >= top_k:
                    break

    pdbs_dir.mkdir(parents=True, exist_ok=True)
    fasta_dir.mkdir(parents=True, exist_ok=True)

    trigger_note = (
        f"meilleur Switch={best_switch:.1f} < {target_min_switch:.1f}"
        if best_switch < target_min_switch
        else f"meilleur Switch={best_switch:.1f} ≥ {target_min_switch:.1f} mais aucun candidat ne cumule pLDDT≥{switch_skip_min_plddt:.0f} + Photo≥{min_holo_photo:.0f} + ΔPhoto≥0"
    )
    logger.info(
        "  ▸ [MULTI-STATE SWITCH] Design ON/OFF ciblé sur Top-%d parent(s) (%s, T=%.2f) :",
        len(parents), trigger_note, switch_temp,
    )

    # Scoring différentiel multi-états en 1 seule session GPU LigandMPNN/score.py
    # sur tous les états négatifs (Apo + Off-Target) disponibles pour calculer
    # logits_eff = logits(Holo) − α·logP_centered(Apo) − β·logP_centered(OffTarget).
    use_neg_design = bool(ref_cfg.get("differential_negative_design", True))
    alpha_apo = float(ref_cfg.get("negative_design_alpha_apo", 0.50))
    beta_off = float(ref_cfg.get("negative_design_beta_offtarget", 0.30))
    max_neg_bias = float(ref_cfg.get("negative_design_max_bias", 2.0))
    omit_aa_sw = str(cfg.get("proteinmpnn", {}).get("omit_aa", "C"))
    neg_scores_by_pdb: dict[Path, dict[str, Any]] = {}
    if use_neg_design and not dry_run:
        neg_pdbs: list[Path] = []
        for parent in parents:
            apo_p = pdbs_dir / f"{parent.sequence.name}__apo" / "pred.pdb"
            off_p = pdbs_dir / f"{parent.sequence.name}__offtarget" / "pred.pdb"
            if apo_p.is_file():
                neg_pdbs.append(apo_p)
            if off_p.is_file():
                neg_pdbs.append(off_p)
        if neg_pdbs:
            from optobind_ai.modules.sequencing import score_ligandmpnn_logprobs_batch
            mpnn_cfg_d = cfg.get("proteinmpnn", {}) or {}
            neg_scores_by_pdb = score_ligandmpnn_logprobs_batch(
                pdb_paths=neg_pdbs,
                output_dir=fasta_dir,
                model_weights=str(mpnn_cfg_d.get("ligandmpnn_weights", "weights/ligandmpnn_v_32_010_25.pt")),
                logger=logger,
                ligand_cutoff=float(mpnn_cfg_d.get("ligand_cutoff", 8.0)),
                seed=int(mpnn_cfg_d.get("seed", 42)) + 200,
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
        off_pdb = pdbs_dir / f"{parent.sequence.name}__offtarget" / "pred.pdb"
        fixed_pos, redesign_pos = build_multistate_switch_fixed_positions(
            parent,
            motif_pos,
            apo_pdb=apo_pdb if apo_pdb.is_file() else None,
            logger=logger,
        )
        # Nettoyer aussi automatiquement toute liability/défaut hors motif pendant Switch
        sw_defects = _parse_defect_residue_indices(parent, n_res) - set(motif_pos)
        if sw_defects:
            redesign_pos = sorted(set(redesign_pos) | sw_defects)
            fixed_pos = sorted(set(fixed_pos) - sw_defects)

        # Combiner biais différentiel négatif (Holo − α·Apo − β·OffTarget) + biais photophysique (π-π / H-bond)
        neg_bias = compute_negative_design_bias_from_logprobs(
            apo_score_data=neg_scores_by_pdb.get(apo_pdb),
            offtarget_score_data=neg_scores_by_pdb.get(off_pdb),
            redesign_positions=redesign_pos,
            alpha_apo=alpha_apo,
            beta_offtarget=beta_off,
            max_abs_bias=max_neg_bias,
            omit_aa=omit_aa_sw,
        )
        photo_bias: dict[str, dict[str, float]] = {}
        p_stats = {"pi_stack_positions": [], "hbond_positions": []}
        if bool(ref_cfg.get("photophysics_pocket_bias", True)):
            photo_bias, p_stats = build_photophysics_pocket_bias(
                sw_pdb,
                redesign_pos,
                strength=float(ref_cfg.get("photophysics_bias_strength", 0.90)),
                omit_aa=omit_aa_sw,
            )
        merged_bias = merge_aa_biases(neg_bias, photo_bias, max_abs_bias=2.5)

        bias_notes: list[str] = []
        if neg_bias:
            bias_notes.append(f"NegDesign Holo−{alpha_apo:.1f}Apo−{beta_off:.1f}Off ({len(neg_bias)} pos)")
        if photo_bias:
            bias_notes.append(f"Fluo π-π:{len(p_stats['pi_stack_positions'])}/HB:{len(p_stats['hbond_positions'])}")
        bias_suffix = f" | {' + '.join(bias_notes)}" if bias_notes else ""

        logger.info(
            "    • Switch Parent #%d : %s (Switch=%.1f, Photo=%s, ΔPhoto=%s) → %d/%d AA pont allostérique/Apo ouverts%s",
            rank_i,
            parent.sequence.name,
            float(parent.allosteric_switch_score or 0.0),
            f"{parent.photophysics_score:.1f}" if parent.photophysics_score is not None else "N/A",
            f"{parent.delta_photophysics_on_off:+.1f}" if parent.delta_photophysics_on_off is not None else "N/A",
            len(redesign_pos),
            n_res,
            bias_suffix,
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
                    "root_scaffold_id": get_root_scaffold_id(parent),
                    "motif_reference_pdb": orig_motif_ref_str,
                    "custom_fixed_positions": fixed_pos,
                    "redesign_positions": redesign_pos,
                    "motif_positions": motif_pos,
                    "custom_aa_bias": merged_bias,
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
            from optobind_ai.modules.biophysics import _effective_nll_score
            pool.sort(key=_effective_nll_score)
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


# ──────────────────────────────────────────────────────────────────────────────
# 4. Module 3quater — Maturation d'Affinité & Photophysique guidée par Boltz-2
# ──────────────────────────────────────────────────────────────────────────────

def score_maturation_mutant(st: ValidationResult) -> float:
    """
    Score équilibré de promotion des mutants locaux Boltz-2 (Module 3quater) :
      - Priorise le consensus géométrique (`boltz2_consensus_score` + `LigΔ` continu sub-Å)
        et l'affinité thermodynamique (`P(bind)`, `ΔG / Kd`),
      - Plafonne `Photo(B2)` statique afin qu'une frame unique ne puisse jamais écarter
        un hit sub-µM à pose sub-Å (`LigΔ <= 0.5 Å`).
    """
    prob = float(st.boltz2_bind_prob or 0.0)
    cons = float(st.boltz2_consensus_score or 0.0)
    photo = float(st.photophysics_score or 0.0)
    twist = float(st.fluorophore_twist_deg) if st.fluorophore_twist_deg is not None else 45.0
    ph_hb = int(st.fluorophore_phenolate_hbonds or 0)
    lig_d = float(st.boltz2_ligand_shift_a) if st.boltz2_ligand_shift_a is not None else 9.9
    prot_d = float(st.boltz2_chai_rmsd) if st.boltz2_chai_rmsd is not None else 0.0
    dg_bonus = max(0.0, min(18.0, (-(float(st.boltz2_delta_g_kcal or -6.0)) - 6.0) * 4.5))
    pose_bonus = 20.0 * max(0.0, 1.0 - lig_d / 3.0)
    if lig_d > 4.5:
        pose_bonus -= 15.0
    if prot_d > 2.5:
        pose_bonus -= 15.0
    bind_bonus = 35.0 * prob + (5.0 if prob >= 0.45 else 0.0)
    photo_bonus = (
        0.22 * min(100.0, max(0.0, photo))
        + (6.0 if (st.photophysics_score is not None and photo >= 40.0) else 0.0)
        + (4.0 if (st.photophysics_score is not None and photo >= 45.0 and twist <= 25.0) else 0.0)
        + (3.0 if ph_hb >= 1 else 0.0)
    )
    if st.photophysics_score is not None:
        if photo < 30.0:
            photo_bonus -= 8.0
        elif photo < 38.0:
            photo_bonus -= 4.0
    return round(0.55 * cons + pose_bonus + bind_bonus + dg_bonus + photo_bonus, 2)


def run_boltz2_pocket_maturation(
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
    **Module 3quater — Maturation d'affinité & photophysique guidée par Boltz-2**
    (supporte ``maturation_cycles >= 1`` avec arrêt précoce dès que ``target_min_pass``
    champions élites sont atteints).
    """
    ref_cfg = cfg.get("refinement", {}) or {}
    n_cycles = max(1, int(ref_cfg.get("maturation_cycles", 1)))
    cur_scaf, cur_seq, cur_val = scaffolds, sequences, validation_results
    used_parent_names: set[str] = set()
    for cyc in range(1, n_cycles + 1):
        prev_n = len(cur_val)
        cur_scaf, cur_seq, cur_val = _run_boltz2_pocket_maturation_round(
            validation_results=cur_val,
            scaffolds=cur_scaf,
            sequences=cur_seq,
            target_pdb=target_pdb,
            ligand_file=ligand_file,
            pdbs_dir=pdbs_dir,
            fasta_dir=fasta_dir,
            resolved_contigs=resolved_contigs,
            run_id=run_id,
            dry_run=dry_run,
            cfg=cfg,
            logger=logger,
            cycle_num=cyc,
            total_cycles=n_cycles,
            used_parent_names=used_parent_names,
        )
        if len(cur_val) <= prev_n:
            break  # Déjà assez d'élites validés ou aucun parent éligible → arrêt précoce
    return cur_scaf, cur_seq, cur_val


def _run_boltz2_pocket_maturation_round(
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
    *,
    cycle_num          : int = 1,
    total_cycles       : int = 1,
    used_parent_names  : set[str] | None = None,
) -> tuple[list[Scaffold], list[DesignedSequence], list[ValidationResult]]:
    """
    **Module 3quater — Maturation d'affinité & photophysique guidée par Boltz-2** :

    Exécuté juste après **Module 3ter (Boltz-2)** et avant le **Gate Anti-Illusion**
    lorsque les candidats ont un bon consensus structural mais manquent encore de
    ``P(bind)`` (ex. `0.40–0.50`), d'affinité ``Kd`` ou de planéité photophysique :
      1. Sélectionne les **Top-K** (défaut `2`) meilleurs champions évalués par Boltz-2
         possédant un repliement solide et une poche reconnue (`LigΔ <= 6.0 Å`).
      2. Verrouille **~90–94 %** de la protéine et n'ouvre que la coquille immédiate
         du fluorophore (`≤ 5.5 Å`, 4–12 résidus), guidée par le **biais photophysique
         étau π–π + pont H phénolate** (+ biais négatif Apo si disponible) et le contexte
         des chaînes latérales figées (`--ligand_mpnn_use_side_chain_context 1`).
      3. Crible rapidement **6 mutants locaux par parent** en **une seule session batch
         Boltz-2** (~1–2 min sur A100) et mesure simultanément `P(bind)`, `ΔG/Kd` et
         la photophysique sur chaque `boltz2_pred.pdb`.
      4. Promeut les **Top-2 meilleurs mutants matures** en validation complète
         **Chai-1 Holo + Allostérie ON/OFF** et recalcule le consensus orthogonal exact
         `(Chai-1 ↔ Boltz-2)` avant le Gate Anti-Illusion final.
    """
    import math as _math
    from optobind_ai.modules.biophysics import analyze_fluorophore_photophysics
    from optobind_ai.modules.boltz2 import (
        compute_boltz2_consensus_score,
        compute_cross_model_ligand_metal_shifts,
        find_boltz_bin,
        run_boltz2_orthogonal_validation,
    )
    from optobind_ai.modules.pdb_builder import extract_biosensor_metadata
    from optobind_ai.modules.validation import (
        detect_target_metals,
        is_geometrically_viable_biosensor,
        run_differential_allostery_validation,
    )

    ref_cfg = cfg.get("refinement", {}) or {}
    b2_cfg = cfg.get("boltz2", {}) or {}
    if (
        not ref_cfg.get("enabled", True)
        or not ref_cfg.get("boltz2_maturation", True)
        or not b2_cfg.get("enabled", True)
        or not validation_results
    ):
        return scaffolds, sequences, validation_results

    if not dry_run and not find_boltz_bin(b2_cfg):
        return scaffolds, sequences, validation_results

    b2_tested = [
        v for v in validation_results
        if (v.boltz2_consensus_score is not None or v.boltz2_bind_prob is not None)
        and v.pdb_path and v.pdb_path.is_file()
    ]
    if not b2_tested:
        return scaffolds, sequences, validation_results

    val_cfg_d = cfg.get("validation", {}) or {}
    has_metal_target = bool(target_pdb and Path(target_pdb).is_file() and detect_target_metals(Path(target_pdb)))
    min_metal_bonds = int(val_cfg_d.get("min_metal_coord", 2))
    max_tgt_rep_dist = float(val_cfg_d.get("max_target_reporter_dist_a", 10.5))
    min_b2_prob_goal = float(ref_cfg.get("maturation_target_bind_prob", 0.55))
    min_photo_goal = float(ref_cfg.get("maturation_target_photo", 50.0))
    target_min_pass = int(ref_cfg.get("target_min_pass", 2))

    meta = extract_biosensor_metadata(Path(target_pdb)) if (target_pdb and Path(target_pdb).is_file()) else {}
    is_biosensor_run = (meta.get("biosensor") is True) or (
        meta.get("biosensor") is None
        and any(r.photophysics_score is not None for r in validation_results)
    )

    # Ne sauter la maturation que si target_min_pass champions sont DÉJÀ solidement validés Boltz-2 + Photo
    elite_ready = [
        v for v in b2_tested
        if v.passed
        and is_geometrically_viable_biosensor(
            v,
            has_metal_target=has_metal_target,
            min_metal_bonds=min_metal_bonds,
            max_target_reporter_dist_a=max_tgt_rep_dist,
        )
        and (v.boltz2_bind_prob is None or float(v.boltz2_bind_prob) >= min_b2_prob_goal)
        and (v.boltz2_ligand_shift_a is None or float(v.boltz2_ligand_shift_a) <= 3.5)
        and (v.boltz2_metal_shift_a is None or float(v.boltz2_metal_shift_a) <= 3.0)
        and (not is_biosensor_run or v.photophysics_score is None or float(v.photophysics_score) >= min_photo_goal)
    ]
    if len(elite_ready) >= target_min_pass and not bool(ref_cfg.get("always_run_maturation", False)):
        logger.info(
            "  ✓ [BOLTZ-2 MATURATION] Déjà %d champion(s) élites validés (P(bind)>=%.2f, LigΔ<=3.5 Å, Photo>=%.0f) — maturation non requise.",
            len(elite_ready), min_b2_prob_goal, min_photo_goal,
        )
        return scaffolds, sequences, validation_results

    top_k = max(1, int(ref_cfg.get("maturation_top_k", 2)))
    base_mat_temp = float(ref_cfg.get("maturation_sampling_temp", 0.35))
    mat_temp = round(max(0.18, base_mat_temp - 0.07 * (cycle_num - 1)), 2)
    mat_num_seq = max(4, int(ref_cfg.get("maturation_num_seq_per_parent", 12)))
    mat_batch_per_parent = max(2, int(ref_cfg.get("maturation_batch_per_parent", 6)))
    mat_promote_top_k = max(1, int(ref_cfg.get("maturation_promote_top_k", 2)))
    mat_min_plddt = float(ref_cfg.get("maturation_min_parent_plddt", 75.0))
    mat_max_chai_b2_rmsd = float(ref_cfg.get("maturation_max_chai_b2_rmsd", 2.5))
    mat_max_lig_shift_a = float(ref_cfg.get("maturation_max_lig_shift_a", 6.0))

    # Porte dure de consensus structural + poche avant Maturation : ne jamais maturer un parent
    # dont le repliement diverge (RMSD(Chai↔B2) > 2.5 Å) OU dont la poche ligand est totalement
    # désaccordée (LigΔ > 6.0 Å, ex. 16–29 Å où Chai-1 et Boltz-2 ne placent pas le fluo au même site).
    pose_consensus_ok = [
        v for v in b2_tested
        if (v.boltz2_chai_rmsd is None or float(v.boltz2_chai_rmsd) <= mat_max_chai_b2_rmsd)
        and (v.boltz2_ligand_shift_a is None or float(v.boltz2_ligand_shift_a) <= mat_max_lig_shift_a)
    ]
    if not pose_consensus_ok:
        logger.warning(
            "  ⚠️ [BOLTZ-2 MATURATION] Aucun parent ne passe la porte de consensus poche/fold "
            "(RMSD(Chai↔B2) <= %.1f Å et LigΔ <= %.1f Å) — maturation ignorée.",
            mat_max_chai_b2_rmsd,
            mat_max_lig_shift_a,
        )
        return scaffolds, sequences, validation_results

    eligible = [
        v for v in pose_consensus_ok
        if float(v.plddt_mean or 0.0) >= mat_min_plddt
        and (not has_metal_target or int(v.n_metal_coord or 0) >= min_metal_bonds)
    ]
    if not eligible:
        eligible = list(pose_consensus_ok)

    used_names = used_parent_names if used_parent_names is not None else set()

    def _has_real_switch(v: ValidationResult) -> bool:
        return (
            v.allosteric_switch_score is not None
            and float(v.allosteric_switch_score) >= 20.0
            and (v.delta_photophysics_on_off is None or float(v.delta_photophysics_on_off) >= -5.0)
        )

    def _mat_parent_rank(v: ValidationResult) -> tuple[int, int, int, int, float, float]:
        # Chaînage progressif Cycle 1 → Cycle 2 : privilégie les mutants matures frais
        # (non encore maturés au cycle précédent) qui cumulent couplage <= 10.5 Å, pose
        # cohérente (LigΔ <= 3.5 Å sans falaise brutale à 2.5 Å), Switch ON/OFF non inversé,
        # affinité Boltz-2 P(bind), photophysique et consensus structural.
        fresh = 1 if (v.sequence.name not in used_names) else 0
        dist_ok = 1 if (v.target_reporter_dist_a is None or float(v.target_reporter_dist_a) <= 10.5) else 0
        lig_shift = float(v.boltz2_ligand_shift_a) if v.boltz2_ligand_shift_a is not None else 3.5
        lig_good = 1 if lig_shift <= 3.5 else 0
        sw_ok = 1 if _has_real_switch(v) else 0
        cons = float(v.boltz2_consensus_score or 0.0)
        prob = float(v.boltz2_bind_prob or 0.0)
        photo = float(v.photophysics_score or 0.0)
        sw = float(v.allosteric_switch_score or 0.0)
        dphoto = float(v.delta_photophysics_on_off or 0.0)
        lig_bonus = max(0.0, 3.5 - lig_shift) * 3.0
        sw_pen = 0.0
        if is_biosensor_run and v.allosteric_switch_score is not None:
            if sw < 20.0:
                sw_pen -= 15.0
            if v.delta_photophysics_on_off is not None and dphoto < -5.0:
                sw_pen -= 20.0
        score = round(
            cons
            + 35.0 * prob
            + 0.25 * photo
            + 0.35 * sw
            + 0.25 * max(0.0, dphoto)
            + lig_bonus
            + sw_pen,
            2,
        )
        return (dist_ok, lig_good, sw_ok, fresh, score, float(v.plddt_mean or 0.0))

    ranked = sorted(eligible, key=_mat_parent_rank, reverse=True)
    parents: list[ValidationResult] = []
    seen_roots: set[int] = set()
    # Garantir qu'au moins 1 parent sur top_k possède un vrai Switch ON/OFF (Switch >= 20, ΔPhoto >= -5)
    # quand un candidat éligible existe, afin d'éviter la dérive constitutive en Maturation.
    if is_biosensor_run:
        sw_pool = [c for c in ranked if _has_real_switch(c)]
        if sw_pool:
            best_sw_p = sw_pool[0]
            parents.append(best_sw_p)
            seen_roots.add(get_root_scaffold_id(best_sw_p))
    for cand in ranked:
        if len(parents) >= top_k:
            break
        rid = get_root_scaffold_id(cand)
        if rid not in seen_roots:
            parents.append(cand)
            seen_roots.add(rid)
    if len(parents) < top_k:
        for cand in ranked:
            if cand not in parents:
                parents.append(cand)
                if len(parents) >= top_k:
                    break

    for p in parents:
        used_names.add(p.sequence.name)

    pdbs_dir.mkdir(parents=True, exist_ok=True)
    fasta_dir.mkdir(parents=True, exist_ok=True)

    cyc_tag = f" Cycle {cycle_num}/{total_cycles}" if total_cycles > 1 else ""
    logger.info(
        "  ▸ [BOLTZ-2 MATURATION%s] Évolution dirigée locale de poche sur Top-%d champion(s) consensus (T=%.2f, %d générés/parent → Top-%d → Boltz-2 batch) :",
        cyc_tag, len(parents), mat_temp, mat_num_seq, mat_batch_per_parent,
    )

    omit_aa_mat = str(cfg.get("proteinmpnn", {}).get("omit_aa", "C"))
    use_neg_design = bool(ref_cfg.get("differential_negative_design", True))
    alpha_apo = float(ref_cfg.get("negative_design_alpha_apo", 0.40))
    neg_scores_by_pdb: dict[Path, dict[str, Any]] = {}
    if use_neg_design and not dry_run:
        neg_pdbs = [
            pdbs_dir / f"{p.sequence.name}__apo" / "pred.pdb"
            for p in parents
            if (pdbs_dir / f"{p.sequence.name}__apo" / "pred.pdb").is_file()
        ]
        if neg_pdbs:
            from optobind_ai.modules.sequencing import score_ligandmpnn_logprobs_batch
            mpnn_cfg_d = cfg.get("proteinmpnn", {}) or {}
            neg_scores_by_pdb = score_ligandmpnn_logprobs_batch(
                pdb_paths=neg_pdbs,
                output_dir=fasta_dir,
                model_weights=str(mpnn_cfg_d.get("ligandmpnn_weights", "weights/ligandmpnn_v_32_010_25.pt")),
                logger=logger,
                ligand_cutoff=float(mpnn_cfg_d.get("ligand_cutoff", 8.0)),
                seed=int(mpnn_cfg_d.get("seed", 42)) + 300,
            )

    mat_scaffolds: list[Scaffold] = []
    parent_by_scaf_idx: dict[int, ValidationResult] = {}
    for rank_i, parent in enumerate(parents, 1):
        mat_idx = 300 + 20 * (cycle_num - 1) + rank_i
        mat_pdb = pdbs_dir / f"{run_id}_scaffold_{mat_idx:03d}.pdb"
        b2_pdb = pdbs_dir / parent.sequence.name / "boltz2_pred.pdb"
        use_b2_geom = (
            b2_pdb.is_file()
            and (parent.boltz2_ligand_shift_a is None or float(parent.boltz2_ligand_shift_a) <= 4.5)
        )
        src_pdb = b2_pdb if use_b2_geom else parent.pdb_path
        shutil.copy2(src_pdb, mat_pdb)

        orig_motif_ref_str = str(
            parent.sequence.scaffold.metadata.get("motif_reference_pdb")
            or parent.sequence.scaffold.pdb_path
        )
        orig_trb = Path(orig_motif_ref_str).with_suffix(".trb")
        if orig_trb.is_file():
            try:
                shutil.copy2(orig_trb, mat_pdb.with_suffix(".trb"))
            except Exception:
                pass

        n_res = count_pdb_residues(mat_pdb) or len(parent.sequence.sequence)
        motif_pos = motif_positions_from_contigs(
            resolved_contigs,
            n_res,
            logger,
            scaffold_pdb=Path(orig_motif_ref_str),
            target_pdb=target_pdb,
        )
        defects = _parse_defect_residue_indices(parent, n_res)
        # Verrouillage automatique des ancres photophysiques actives du parent lorsque Photo >= 45 :
        # évite que la maturation casse les ponts H phénolate / l'étau π–π qui allumaient déjà le fluo.
        photo_lock_pos: set[int] = set()
        if (
            is_biosensor_run
            and parent.photophysics_score is not None
            and float(parent.photophysics_score) >= 45.0
            and parent.pdb_path
            and Path(parent.pdb_path).is_file()
        ):
            p_info = analyze_fluorophore_photophysics(parent.pdb_path)
            hb_anchors = [int(x) for x in (p_info.get("hbond_anchor_positions") or []) if 1 <= int(x) <= n_res]
            pi_anchors = [int(x) for x in (p_info.get("pi_anchor_positions") or []) if 1 <= int(x) <= n_res]
            # Priorité aux ponts H phénolate puis au stacking sûr (plafonné à 5 AA pour garder la poche plastique)
            ordered_anchors: list[int] = []
            for pos in hb_anchors + pi_anchors:
                if pos not in ordered_anchors and pos not in motif_pos and pos not in defects:
                    ordered_anchors.append(pos)
            photo_lock_pos = set(ordered_anchors[:5])

        fixed_pos, redesign_pos = build_pocket_maturation_fixed_positions(
            mat_pdb,
            n_res,
            motif_pos,
            shell_cutoff=float(ref_cfg.get("maturation_shell_cutoff", 5.5)),
            min_open=4,
            max_open=int(ref_cfg.get("maturation_max_open", 12)),
            extra_defects=defects,
            protected_positions=photo_lock_pos,
        )

        # Biais photophysique renforcé (étau π-π + pont H phénolate) + biais négatif Apo éventuel
        photo_bias, p_stats = build_photophysics_pocket_bias(
            mat_pdb,
            redesign_pos,
            strength=float(ref_cfg.get("maturation_photo_bias_strength", 1.45)),
            omit_aa=omit_aa_mat,
        )
        apo_p = pdbs_dir / f"{parent.sequence.name}__apo" / "pred.pdb"
        neg_bias = compute_negative_design_bias_from_logprobs(
            apo_score_data=neg_scores_by_pdb.get(apo_p),
            offtarget_score_data=None,
            redesign_positions=redesign_pos,
            alpha_apo=alpha_apo,
            beta_offtarget=0.0,
            max_abs_bias=1.5,
            omit_aa=omit_aa_mat,
        )
        merged_bias = merge_aa_biases(photo_bias, neg_bias, max_abs_bias=2.5)

        logger.info(
            "    • Maturation Parent #%d : %s (B2_Cons=%s, P(bind)=%s, LigΔ=%s Å, Switch=%s, Photo=%s) → %d/%d AA coquille fluo ouverts (π-π:%d, H-bond:%d, cage:%d, photoLock:%d, negApo:%d, src=%s)",
            rank_i,
            parent.sequence.name,
            f"{parent.boltz2_consensus_score:.1f}" if parent.boltz2_consensus_score is not None else "N/A",
            f"{parent.boltz2_bind_prob:.2f}" if parent.boltz2_bind_prob is not None else "N/A",
            f"{parent.boltz2_ligand_shift_a:.2f}" if parent.boltz2_ligand_shift_a is not None else "N/A",
            f"{parent.allosteric_switch_score:.1f}" if parent.allosteric_switch_score is not None else "N/A",
            f"{parent.photophysics_score:.1f}" if parent.photophysics_score is not None else "N/A",
            len(redesign_pos),
            n_res,
            len(p_stats["pi_stack_positions"]),
            len(p_stats["hbond_positions"]),
            len(p_stats.get("hydrophobic_cage_positions", [])),
            len(photo_lock_pos),
            len(neg_bias),
            "Boltz-2" if use_b2_geom else "Chai-1",
        )
        mat_scaffolds.append(
            Scaffold(
                index=mat_idx,
                pdb_path=mat_pdb,
                run_id=run_id,
                n_residues=n_res,
                metadata={
                    "refinement_cycle": 3,
                    "refinement_mode": "boltz2_maturation",
                    "refined_from": parent.sequence.name,
                    "root_scaffold_id": get_root_scaffold_id(parent),
                    "motif_reference_pdb": orig_motif_ref_str,
                    "custom_fixed_positions": fixed_pos,
                    "redesign_positions": redesign_pos,
                    "motif_positions": motif_pos,
                    "custom_aa_bias": merged_bias,
                    "use_side_chain_context": True,
                },
            )
        )
        parent_by_scaf_idx[mat_idx] = parent

    mpnn_mat_cfg = {
        **cfg.get("proteinmpnn", {}),
        "sampling_temp": mat_temp,
        "num_seq_per_target": mat_num_seq,
        "contigs": resolved_contigs,
        "target_pdb": target_pdb,
        "ligand_file": ligand_file,
        "seed": int(cfg.get("proteinmpnn", {}).get("seed", 42)) + 300 + 50 * (cycle_num - 1),
        "use_side_chain_context": True,
    }
    mat_seqs = run_proteinmpnn(
        scaffolds=mat_scaffolds,
        output_dir=fasta_dir,
        ph=cfg.get("design", {}).get("pH", 7.4),
        dry_run=dry_run,
        cfg=mpnn_mat_cfg,
        logger=logger,
    )
    for ms in mat_seqs:
        ms.metadata["refinement_cycle"] = 3
        ms.metadata["refinement_mode"] = "boltz2_maturation"

    existing_val_seqs = {
        str(v.sequence.sequence).strip().upper()
        for v in validation_results
        if getattr(v, "sequence", None) and getattr(v.sequence, "sequence", "")
    }
    mat_pf_cfg = {
        **cfg,
        "pre_filter": {
            **cfg.get("pre_filter", {}),
            "top_k_per_scaffold": mat_batch_per_parent,
            "existing_sequences": existing_val_seqs,
            "target_stage": "Boltz-2",
        },
    }
    mat_qualified, mat_rejected = smart_pre_filter_sequences(
        sequences=mat_seqs,
        target_pdb=target_pdb,
        cfg=mat_pf_cfg,
        logger=logger,
    )
    for rej_s, reason in mat_rejected:
        rej_s.metadata["rejection_reason"] = f"[Maturation C3] {reason}"

    # Fallback gracieux par squelette si le pré-filtre strict rejette tout
    kept_ids = {s.scaffold.index for s in mat_qualified}
    kept_raw = set(existing_val_seqs) | {
        str(s.sequence).strip().upper() for s in mat_qualified if getattr(s, "sequence", "")
    }
    for sc in mat_scaffolds:
        if sc.index not in kept_ids:
            pool = [
                s for s in mat_seqs
                if s.scaffold.index == sc.index
                and s.index > 0
                and str(s.sequence).strip().upper() not in kept_raw
            ]
            from optobind_ai.modules.biophysics import _effective_nll_score
            pool.sort(key=_effective_nll_score)
            if pool:
                pool[0].metadata.pop("rejection_reason", None)
                mat_qualified.append(pool[0])
                kept_raw.add(str(pool[0].sequence).strip().upper())

    all_scaffolds = list(scaffolds) + mat_scaffolds
    all_sequences = list(sequences) + mat_seqs
    all_val_results = list(validation_results)

    if not mat_qualified:
        return all_scaffolds, all_sequences, all_val_results

    # Criblage rapide en 1 seule session batch Boltz-2 sur tous les mutants locaux
    expected_fluo_heavy: int | None = None
    if ligand_file is not None and Path(ligand_file).is_file():
        try:
            from rdkit import Chem
            _sup = Chem.SDMolSupplier(str(ligand_file), removeHs=False)
            if len(_sup) > 0 and _sup[0] is not None:
                expected_fluo_heavy = int(Chem.RemoveHs(_sup[0]).GetNumAtoms())
        except Exception:
            expected_fluo_heavy = None

    b2_stubs: list[ValidationResult] = []
    for ms in mat_qualified:
        parent_v = parent_by_scaf_idx.get(ms.scaffold.index)
        stub = ValidationResult(
            sequence=ms,
            pdb_path=ms.scaffold.pdb_path,  # référence parent pour mesurer la stabilité locale de poche
            plddt_mean=float(parent_v.plddt_mean if parent_v else 90.0),
            iptm=float(parent_v.iptm if parent_v else 0.5),
            n_metal_coord=int(parent_v.n_metal_coord if parent_v else 0),
            passed=True,
            metadata={"refinement_cycle": 3, "refinement_mode": "boltz2_maturation"},
        )
        b2_stubs.append(stub)

    b2_screen_cfg = {
        **cfg,
        "boltz2": {
            **b2_cfg,
            "top_k": len(b2_stubs),
            "include_all_passed": True,
            "max_passed_eval": len(b2_stubs),
            "recycling_steps": min(2, int(b2_cfg.get("recycling_steps", 3))),
            "sampling_steps": min(75, int(b2_cfg.get("sampling_steps", 100))),
        },
    }
    logger.info(
        "  ⚡ [BOLTZ-2 MATURATION] Criblage batch Boltz-2 sur %d mutant(s) locaux de poche...",
        len(b2_stubs),
    )
    run_boltz2_orthogonal_validation(
        validation_results=b2_stubs,
        ligand_file=ligand_file,
        target_pdb=target_pdb,
        output_dir=pdbs_dir,
        dry_run=dry_run,
        cfg=b2_screen_cfg,
        logger=logger,
    )

    # Évaluer la photophysique directe (score, torsion TICT, ponts H phénolate) sur chaque boltz2_pred.pdb
    for stub in b2_stubs:
        b2_pred_p = pdbs_dir / stub.sequence.name / "boltz2_pred.pdb"
        if b2_pred_p.is_file():
            p_info = analyze_fluorophore_photophysics(
                b2_pred_p, expected_heavy_atoms=expected_fluo_heavy, logger=logger
            )
            if p_info.get("has_fluorophore") and p_info.get("photophysics_score") is not None:
                stub.photophysics_score = float(p_info["photophysics_score"])
                if p_info.get("twist_angle_deg") is not None:
                    stub.fluorophore_twist_deg = float(p_info["twist_angle_deg"])
                stub.fluorophore_phenolate_hbonds = int(p_info.get("phenolate_hbonds", 0))
        elif dry_run:
            stub.photophysics_score = 72.0
            stub.fluorophore_twist_deg = 12.0
            stub.fluorophore_phenolate_hbonds = 1

    b2_stubs.sort(key=score_maturation_mutant, reverse=True)
    # Promouvoir avec diversité de lignée parentale d'abord (si plusieurs parents distincts),
    # puis compléter par meilleur score global jusqu'à mat_promote_top_k.
    promoted_stubs: list[ValidationResult] = []
    seen_promo_roots: set[int] = set()
    for st in b2_stubs:
        rid = get_root_scaffold_id(st)
        lig_ok = st.boltz2_ligand_shift_a is None or float(st.boltz2_ligand_shift_a) <= 4.5
        if rid not in seen_promo_roots and lig_ok:
            promoted_stubs.append(st)
            seen_promo_roots.add(rid)
            if len(promoted_stubs) >= mat_promote_top_k:
                break
    if len(promoted_stubs) < mat_promote_top_k:
        for st in b2_stubs:
            if st not in promoted_stubs:
                promoted_stubs.append(st)
                if len(promoted_stubs) >= mat_promote_top_k:
                    break
    promoted_seqs = [st.sequence for st in promoted_stubs]
    b2_cache_by_name = {st.sequence.name: st for st in promoted_stubs}

    for rank_m, st in enumerate(promoted_stubs, 1):
        logger.info(
            "    ★ Mutant promu #%d : %s | P(bind)=%s | ΔG=%s | Kd=%s µM | Photo(B2)=%s | B2_Cons=%s",
            rank_m,
            st.sequence.name,
            f"{st.boltz2_bind_prob:.3f}" if st.boltz2_bind_prob is not None else "N/A",
            f"{st.boltz2_delta_g_kcal:.2f}" if st.boltz2_delta_g_kcal is not None else "N/A",
            f"{st.boltz2_kd_um:.3f}" if st.boltz2_kd_um is not None else "N/A",
            f"{st.photophysics_score:.1f}" if st.photophysics_score is not None else "N/A",
            f"{st.boltz2_consensus_score:.1f}" if st.boltz2_consensus_score is not None else "N/A",
        )

    # Promotion complète : validation Chai-1 Holo + Allostérie ON/OFF + transfert/recalcul exact Boltz-2
    val_cfg = {
        **cfg.get("validation", {}),
        **cfg.get("alphafold", {}),
        "contigs": resolved_contigs,
    }
    logger.info(
        "  ⚡ [BOLTZ-2 MATURATION] Validation complète Chai-1 + Allostérie ON/OFF sur Top-%d mutant(s) promu(s)...",
        len(promoted_seqs),
    )
    mat_val = run_alphafold(
        sequences=promoted_seqs,
        ligand_file=ligand_file,
        target_pdb=target_pdb,
        output_dir=pdbs_dir,
        dry_run=dry_run,
        cfg=val_cfg,
        logger=logger,
    )
    for rv in mat_val:
        rv.metadata["refinement_cycle"] = 3
        rv.metadata["refinement_mode"] = "boltz2_maturation"
        cached = b2_cache_by_name.get(rv.sequence.name)
        if cached is not None:
            rv.boltz2_plddt = cached.boltz2_plddt
            rv.boltz2_iptm = cached.boltz2_iptm
            rv.boltz2_bind_prob = cached.boltz2_bind_prob
            rv.boltz2_affinity_log10_ic50 = cached.boltz2_affinity_log10_ic50
            rv.boltz2_delta_g_kcal = cached.boltz2_delta_g_kcal
            rv.boltz2_kd_um = cached.boltz2_kd_um
            rv.boltz2_chai_rmsd = cached.boltz2_chai_rmsd
            rv.boltz2_ligand_shift_a = cached.boltz2_ligand_shift_a
            rv.boltz2_metal_shift_a = cached.boltz2_metal_shift_a
            rv.boltz2_consensus_score = cached.boltz2_consensus_score
            rv.boltz2_apo_bind_prob = cached.boltz2_apo_bind_prob
            rv.boltz2_apo_delta_g_kcal = cached.boltz2_apo_delta_g_kcal
            rv.boltz2_apo_kd_um = cached.boltz2_apo_kd_um
            rv.boltz2_delta_bind_prob = cached.boltz2_delta_bind_prob
            rv.boltz2_delta_delta_g_kcal = cached.boltz2_delta_delta_g_kcal
            rv.boltz2_kd_ratio_apo_holo = cached.boltz2_kd_ratio_apo_holo
            if cached.photophysics_score is not None:
                rv.metadata["boltz2_photophysics_score"] = round(float(cached.photophysics_score), 1)

            # Recalcul exact du consensus orthogonal sur le vrai couple (Chai-1 pred.pdb ↔ Boltz-2 pred.pdb)
            b2_pred_p = pdbs_dir / rv.sequence.name / "boltz2_pred.pdb"
            if not dry_run and b2_pred_p.is_file() and rv.pdb_path and rv.pdb_path.is_file():
                p_rmsd, lig_s, met_s = compute_cross_model_ligand_metal_shifts(rv.pdb_path, b2_pred_p)
                if p_rmsd is not None and _math.isfinite(p_rmsd):
                    rv.boltz2_chai_rmsd = p_rmsd
                rv.boltz2_ligand_shift_a = lig_s
                rv.boltz2_metal_shift_a = met_s
                rv.boltz2_consensus_score = compute_boltz2_consensus_score(
                    chai_rmsd=rv.boltz2_chai_rmsd,
                    boltz2_plddt=rv.boltz2_plddt,
                    boltz2_iptm=rv.boltz2_iptm,
                    bind_prob=rv.boltz2_bind_prob,
                    delta_g_kcal=rv.boltz2_delta_g_kcal,
                    ligand_shift_a=rv.boltz2_ligand_shift_a,
                    metal_shift_a=rv.boltz2_metal_shift_a,
                )
            rv.refresh_composite_score()

    if mat_val and cfg.get("allostery", {}).get("enabled", True):
        mat_allo_cfg = {
            **cfg,
            "allostery": {
                **cfg.get("allostery", {}),
                "top_k": len(mat_val),
                "include_all_passed": True,
                "max_passed_eval": len(mat_val),
            },
        }
        run_differential_allostery_validation(
            validation_results=mat_val,
            ligand_file=ligand_file,
            target_pdb=target_pdb,
            output_dir=pdbs_dir,
            dry_run=dry_run,
            cfg=mat_allo_cfg,
            logger=logger,
        )

    if mat_val:
        best_m = max(mat_val, key=lambda v: float(v.boltz2_consensus_score or 0.0))
        logger.info(
            "  ✓ [BOLTZ-2 MATURATION] Terminé : meilleur mutant = %s (B2_Cons=%s, P(bind)=%s, Photo=%s, Switch=%s, pLDDT=%.1f)",
            best_m.sequence.name,
            f"{best_m.boltz2_consensus_score:.1f}" if best_m.boltz2_consensus_score is not None else "N/A",
            f"{best_m.boltz2_bind_prob:.3f}" if best_m.boltz2_bind_prob is not None else "N/A",
            f"{best_m.photophysics_score:.1f}" if best_m.photophysics_score is not None else "N/A",
            f"{best_m.allosteric_switch_score:.1f}" if best_m.allosteric_switch_score is not None else "N/A",
            best_m.plddt_mean,
        )
        all_val_results.extend(mat_val)

    return all_scaffolds, all_sequences, all_val_results


# ──────────────────────────────────────────────────────────────────────────────
# 5. Polissage de Surface Anti-Agrégation (SAP 3D + SolubleMPNN)
# ──────────────────────────────────────────────────────────────────────────────

def build_surface_polish_fixed_positions(
    result             : ValidationResult,
    motif_positions    : list[int],
    *,
    pocket_guard_dist  : float = 7.5,
    sap_threshold      : float = 0.35,
    max_polish_res     : int = 10,
    logger             : logging.Logger | None = None,
) -> tuple[list[int], list[int]]:
    """
    Construit le masque ultra-conservateur de **polissage de surface SolubleMPNN** :
      - Verrouille strictement le motif, toute la **poche fluorophore (≤ 7.5 Å)**
        et tout le cœur enfoui ;
      - N'ouvre **QUE** les résidus de surface exposés identifiés comme points chauds
        d'agrégation 3D (``SAP >= sap_threshold``), plafonné à ``max_polish_res``.
    """
    from optobind_ai.modules.biophysics import analyze_spatial_aggregation_propensity

    n_res = len(result.sequence.sequence)
    if n_res <= 0:
        return [], []
    valid_range = set(range(1, n_res + 1))
    motif_set = {int(p) for p in motif_positions if 1 <= int(p) <= n_res}
    pocket_guard = _find_fluorophore_shell_residues(result.pdb_path, max_dist=pocket_guard_dist) & valid_range
    protected = motif_set | pocket_guard

    sap_info = analyze_spatial_aggregation_propensity(
        result.pdb_path,
        hotspot_threshold=sap_threshold,
        logger=logger,
    )
    hotspots = [p for p in sap_info.get("hotspot_residues", []) if p in valid_range and p not in protected]
    open_list = hotspots[:max(1, int(max_polish_res))]
    open_set = set(open_list)
    return sorted(valid_range - open_set), sorted(open_set)


def run_surface_soluble_polish(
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
    Polit la surface exposée au solvant des candidats ``PASS`` (ou Top-1) présentant un
    patch hydrophobe SAP élevé (``sap_max >= surface_polish_sap_threshold``, défaut `0.45`)
    à l'aide de **SolubleMPNN**, en gardant 100 % du motif, du cœur et de la poche verrouillés.
    Non-bloquant : ne fait rien si aucun candidat ne présente de patch hydrophobe ou si
    SolubleMPNN est désactivé/absent.
    """
    from optobind_ai.modules.sequencing import run_solublempnn_surface_polish

    ref_cfg = cfg.get("refinement", {}) or {}
    if not ref_cfg.get("surface_soluble_polish", True) or not validation_results:
        return scaffolds, sequences, validation_results

    sap_trigger = float(ref_cfg.get("surface_polish_sap_threshold", 0.45))
    candidates = [
        v for v in validation_results
        if v.pdb_path and v.pdb_path.is_file()
        and float(v.sap_max or 0.0) >= sap_trigger
        and float(v.plddt_mean or 0.0) >= 85.0
    ]
    if not candidates:
        return scaffolds, sequences, validation_results

    candidates.sort(key=lambda v: (1 if v.passed else 0, float(v.composite_score or 0.0)), reverse=True)
    parent = candidates[0]
    n_res = count_pdb_residues(parent.pdb_path) or len(parent.sequence.sequence)
    orig_motif_ref = str(
        parent.sequence.scaffold.metadata.get("motif_reference_pdb")
        or parent.sequence.scaffold.pdb_path
    )
    motif_pos = motif_positions_from_contigs(
        resolved_contigs, n_res, logger,
        scaffold_pdb=Path(orig_motif_ref), target_pdb=target_pdb,
    )
    fixed_pos, open_pos = build_surface_polish_fixed_positions(
        parent, motif_pos, logger=logger
    )
    if not open_pos:
        return scaffolds, sequences, validation_results

    pdbs_dir.mkdir(parents=True, exist_ok=True)
    fasta_dir.mkdir(parents=True, exist_ok=True)
    pol_idx = 401
    pol_pdb = pdbs_dir / f"{run_id}_scaffold_{pol_idx:03d}.pdb"
    shutil.copy2(parent.pdb_path, pol_pdb)
    pol_scaf = Scaffold(
        index=pol_idx,
        pdb_path=pol_pdb,
        run_id=run_id,
        n_residues=n_res,
        metadata={
            "refinement_cycle": 4,
            "refinement_mode": "soluble_surface_polish",
            "refined_from": parent.sequence.name,
            "root_scaffold_id": get_root_scaffold_id(parent),
            "motif_reference_pdb": orig_motif_ref,
            "custom_fixed_positions": fixed_pos,
            "redesign_positions": open_pos,
        },
    )
    logger.info(
        "  🧴 [SOLUBLE-MPNN POLISH] Patch hydrophobe détecté sur %s (SAP_max=%.2f >= %.2f) → polissage de %d résidu(s) de surface...",
        parent.sequence.name, float(parent.sap_max or 0.0), sap_trigger, len(open_pos),
    )
    pol_seqs = run_solublempnn_surface_polish(
        scaffold=pol_scaf,
        output_dir=fasta_dir,
        fixed_positions=fixed_pos,
        num_seq=4,
        sampling_temp=0.08,
        model_weights=str(cfg.get("proteinmpnn", {}).get("solublempnn_weights", "weights/solublempnn_v_48_020.pt")),
        omit_aa=str(cfg.get("proteinmpnn", {}).get("omit_aa", "C")),
        seed=int(cfg.get("proteinmpnn", {}).get("seed", 42)) + 400,
        dry_run=dry_run,
        logger=logger,
    )
    if not pol_seqs:
        return scaffolds, sequences, validation_results

    existing_seqs = {str(v.sequence.sequence).strip().upper() for v in validation_results}
    pf_cfg = {
        **cfg,
        "pre_filter": {
            **cfg.get("pre_filter", {}),
            "top_k_per_scaffold": 1,
            "existing_sequences": existing_seqs,
        },
    }
    pol_qual, _ = smart_pre_filter_sequences(pol_seqs, target_pdb, pf_cfg, logger=logger)
    if not pol_qual:
        return list(scaffolds) + [pol_scaf], list(sequences) + pol_seqs, validation_results

    val_cfg = {
        **cfg.get("validation", {}),
        **cfg.get("alphafold", {}),
        "contigs": resolved_contigs,
    }
    pol_val = run_alphafold(
        sequences=pol_qual,
        ligand_file=ligand_file,
        target_pdb=target_pdb,
        output_dir=pdbs_dir,
        dry_run=dry_run,
        cfg=val_cfg,
        logger=logger,
    )
    for rv in pol_val:
        rv.metadata["refinement_cycle"] = 4
        rv.metadata["refinement_mode"] = "soluble_surface_polish"
    return list(scaffolds) + [pol_scaf], list(sequences) + pol_seqs, list(validation_results) + pol_val
