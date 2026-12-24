"""
optobind_ai.modules.boltz2
==========================
Module 3ter — Validation Orthogonale & Prédiction d'Affinité Quantitative via **Boltz-2** (MIT).

Pourquoi Boltz-2 en aval de Chai-1 sur le Top-K (défaut Top-5) ?
  1. **Consensus structural orthogonal (Chai-1 ↔ Boltz-2)** : élimine les hallucinations
     d'un modèle unique en mesurant le RMSD Cα entre la prédiction Chai-1 et la prédiction
     Boltz-2 (`boltz2_chai_rmsd ≤ 1.5 Å` = consensus haute confiance).
  2. **Affinité thermodynamique quantitative (ΔG / Kd / P_bind)** : Boltz-2 prédit directement
     la probabilité de liaison (`affinity_probability_binary` ∈ [0, 1]) et la puissance
     (`affinity_pred_value` ≈ log10(IC50 en µM)), convertie en :
       - ``pIC50 = 6.0 - y``
       - ``ΔG_bind ≈ -1.364 × (6.0 - y)`` kcal/mol (à 298.15 K, 2.303 RT = 1.364 kcal/mol)
       - ``Kd / IC50 (µM) = 10^y``
  3. **Exécution batch VRAM unique** : tous les fichiers YAML du Top-K sont placés dans un
     répertoire unique passé à ``boltz predict <yaml_dir>``, ce qui charge les poids Boltz-2
     **UNE SEULE FOIS** en mémoire GPU (et utilise ``msa: empty`` pour les protéines *de novo*).
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import logging
import math
import os
from pathlib import Path
import shutil
import subprocess
import textwrap
from typing import Any

import yaml

from optobind_ai.modules.biophysics import (
    detect_target_metals,
    ensure_metal_coordination_conect,
)
from optobind_ai.modules.pdb_builder import extract_biosensor_metadata
from optobind_ai.utils.io_helpers import ValidationResult


# ──────────────────────────────────────────────────────────────────────────────
# 1. Localisation du binaire Boltz-2 & Conversions Thermodynamiques
# ──────────────────────────────────────────────────────────────────────────────

def find_boltz_bin(cfg: dict[str, Any] | None = None) -> str | None:
    """Localise l'exécutable CLI ``boltz`` (env isolé Python >= 3.11, boltz2/boltzgen, ou PATH)."""
    c = cfg or {}
    explicit = str(c.get("boltz_bin", "") or os.environ.get("OPTOBIND_BOLTZ_BIN", "")).strip()
    if explicit and Path(explicit).is_file():
        return str(Path(explicit).resolve())

    home = Path.home()
    candidates = [
        shutil.which("boltz"),
        str(home / "miniconda3" / "envs" / "boltz2" / "bin" / "boltz"),
        str(home / "miniforge3" / "envs" / "boltz2" / "bin" / "boltz"),
        str(home / "miniconda3" / "envs" / "boltz" / "bin" / "boltz"),
        str(home / "miniconda3" / "envs" / "boltzgen" / "bin" / "boltz"),
        "/content/boltz2_env/bin/boltz",
        "/content/boltzgen_env/bin/boltz",
        "/opt/conda/envs/boltz2/bin/boltz",
    ]
    for cand in candidates:
        if cand and Path(cand).is_file():
            return str(Path(cand).resolve())
    return None


def convert_boltz2_affinity(affinity_pred_value: float) -> dict[str, float]:
    """
    Convertit ``affinity_pred_value`` (``y ≈ log10(IC50 en µM)``) produit par Boltz-2
    en grandeurs thermodynamiques standard à 298.15 K (RT ln 10 = 1.364 kcal/mol) :
      - ``pic50``        : ``6.0 - y`` (ex: y=0 -> pIC50=6 [1 µM], y=-3 -> pIC50=9 [1 nM])
      - ``delta_g_kcal`` : ``-1.364 * (6.0 - y)`` kcal/mol (convention ΔG < 0 = favorable)
      - ``kd_um``        : ``10**y`` µM (borné sur y ∈ [-6, 6] pour stabilité numérique)
    """
    y = float(affinity_pred_value)
    y_clamped = max(-6.0, min(6.0, y))
    pic50 = 6.0 - y
    delta_g = -1.364 * pic50
    kd_um = 10.0 ** y_clamped
    return {
        "affinity_log10_ic50": round(y, 4),
        "pic50": round(pic50, 3),
        "delta_g_kcal": round(delta_g, 2),
        "kd_um": round(kd_um, 4) if kd_um < 10.0 else round(kd_um, 2),
    }


def compute_cross_model_ligand_metal_shifts(
    chai_pdb: Path,
    boltz2_pdb: Path,
) -> tuple[float | None, float | None, float | None]:
    """
    Superpose la chaîne protéique A de Boltz-2 sur celle de Chai-1 (Cα Kabsch SVD),
    puis mesure dans le même repère 3D :
      1. ``protein_ca_rmsd`` : RMSD Cα global protéine (Å)
      2. ``ligand_shift_a``  : décalage du centroïde du ligand organique (Å, idéal < 2.0 Å)
      3. ``metal_shift_a``   : décalage de l'ion métallique (Å, idéal < 1.5 Å)
    """
    try:
        import numpy as np
        from Bio.PDB import PDBParser, Superimposer
        from optobind_ai.modules.biophysics import ALL_METAL_SYMBOLS
    except Exception:
        return None, None, None

    metal_elems = {k.upper() for k in ALL_METAL_SYMBOLS} | {
        "ZN", "MG", "CA", "FE", "MN", "CU", "CO", "NI", "NA", "K", "CD", "HG", "PB",
    }
    water_res = {"HOH", "WAT", "TIP", "DOD"}

    try:
        parser = PDBParser(QUIET=True)
        s1 = parser.get_structure("chai", str(chai_pdb))
        s2 = parser.get_structure("b2", str(boltz2_pdb))
        m1 = next(s1.get_models())
        m2 = next(s2.get_models())

        def _prot_ca(model):
            if "A" in model:
                cas = [r["CA"] for r in model["A"] if r.id[0] == " " and "CA" in r]
                if cas:
                    return cas
            for ch in model:
                cas = [r["CA"] for r in ch if r.id[0] == " " and "CA" in r]
                if cas:
                    return cas
            return []

        ca1 = _prot_ca(m1)
        ca2 = _prot_ca(m2)
        n = min(len(ca1), len(ca2))
        if n < 5:
            return None, None, None

        sup = Superimposer()
        sup.set_atoms(ca1[:n], ca2[:n])
        rot, tran = sup.rotran
        prot_rmsd = round(float(sup.rms), 3)

        def _extract_het(model, transform: bool = False):
            lig_pts: list[np.ndarray] = []
            met_pts: list[np.ndarray] = []
            for ch in model:
                for res in ch:
                    if res.id[0] == " ":
                        continue
                    rn = res.get_resname().strip().upper()
                    if rn in water_res:
                        continue
                    for atom in res:
                        elem = (atom.element or "").strip().upper()
                        if not elem:
                            elem = "".join(c for c in atom.get_name().strip().upper() if c.isalpha())[:2]
                        if elem == "H":
                            continue
                        xyz = np.asarray(atom.get_coord(), dtype=float)
                        if transform:
                            xyz = xyz @ rot + tran
                        if elem in metal_elems or rn in metal_elems:
                            met_pts.append(xyz)
                        else:
                            lig_pts.append(xyz)
            return lig_pts, met_pts

        lig1, met1 = _extract_het(m1, transform=False)
        lig2, met2 = _extract_het(m2, transform=True)

        lig_shift: float | None = None
        if lig1 and lig2:
            c1 = np.mean(np.vstack(lig1), axis=0)
            c2 = np.mean(np.vstack(lig2), axis=0)
            lig_shift = round(float(np.linalg.norm(c1 - c2)), 2)

        met_shift: float | None = None
        if met1 and met2:
            d_min = min(float(np.linalg.norm(a - b)) for a in met1 for b in met2)
            met_shift = round(d_min, 2)

        return prot_rmsd, lig_shift, met_shift
    except Exception:
        return None, None, None


def compute_boltz2_consensus_score(
    chai_rmsd: float | None = None,
    boltz2_plddt: float | None = None,
    boltz2_iptm: float | None = None,
    bind_prob: float | None = None,
    delta_g_kcal: float | None = None,
    ligand_shift_a: float | None = None,
    metal_shift_a: float | None = None,
) -> float:
    """
    Calcule le score calibré **Boltz-2 Orthogonal Consensus & Affinity (0–100)** :
      - Accord squelette Chai-1 ↔ Boltz-2 (``chai_rmsd`` : 0 Å → 100%, ≥ 3.5 Å → 0%) : **25 pts** (35 pts sans shifts)
      - Accord pose ligand Chai-1 ↔ Boltz-2 (``ligand_shift_a`` : 0 Å → 100%, ≥ 4.5 Å → 0%) : **20 pts**
      - Accord site métal Chai-1 ↔ Boltz-2 (``metal_shift_a`` : 0 Å → 100%, ≥ 3.5 Å → 0%) : **15 pts**
      - Confiance Boltz-2 (``iptm`` & ``plddt``) : **20 pts**
      - Probabilité de liaison Boltz-2 (``affinity_probability_binary``) : **10 pts**
      - Affinité thermodynamique (``ΔG`` de -5.0 à -11.0 kcal/mol) : **10 pts**
    Les poids sont automatiquement renormalisés sur 100 selon les métriques disponibles.
    Une divergence sévère de pose ligand (> 4.0 Å) ou métal (> 3.0 Å) applique un malus anti-faux-positif.
    """
    def _cl(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
        return max(lo, min(hi, v))

    has_shifts = (ligand_shift_a is not None) or (metal_shift_a is not None)
    acc = 0.0
    total_w = 0.0

    if chai_rmsd is not None and math.isfinite(chai_rmsd):
        w_rmsd = 25.0 if has_shifts else 35.0
        acc += w_rmsd * _cl(1.0 - chai_rmsd / 3.5)
        total_w += w_rmsd

    if ligand_shift_a is not None and math.isfinite(ligand_shift_a):
        acc += 20.0 * _cl(1.0 - ligand_shift_a / 4.5)
        total_w += 20.0

    if metal_shift_a is not None and math.isfinite(metal_shift_a):
        acc += 15.0 * _cl(1.0 - metal_shift_a / 3.5)
        total_w += 15.0

    if boltz2_iptm is not None or boltz2_plddt is not None:
        w_conf = 20.0 if has_shifts else 25.0
        s_iptm = _cl(boltz2_iptm) if (boltz2_iptm is not None and boltz2_iptm > 0) else None
        s_plddt = _cl((boltz2_plddt - 50.0) / 45.0) if boltz2_plddt is not None else None
        if s_iptm is not None and s_plddt is not None:
            conf_part = 0.6 * s_iptm + 0.4 * s_plddt
        else:
            conf_part = s_iptm if s_iptm is not None else (s_plddt or 0.0)
        acc += w_conf * conf_part
        total_w += w_conf

    if bind_prob is not None:
        w_prob = 10.0 if has_shifts else 20.0
        acc += w_prob * _cl(bind_prob)
        total_w += w_prob

    if delta_g_kcal is not None:
        w_dg = 10.0 if has_shifts else 20.0
        # -5.0 kcal/mol (~215 µM) -> 0.0 ; -11.0 kcal/mol (~8.6 nM) -> 1.0
        s_dg = _cl((-delta_g_kcal - 5.0) / 6.0)
        acc += w_dg * s_dg
        total_w += w_dg

    if total_w <= 0.0:
        return 0.0
    score = 100.0 * acc / total_w
    # Garde-fou anti-faux-positif : si le ligand/métal diverge entre Chai-1 et Boltz-2
    # OU si la tête dédiée d'affinité Boltz-2 juge la liaison faible (P(bind) < 0.50)
    if ligand_shift_a is not None and math.isfinite(ligand_shift_a) and ligand_shift_a > 4.0:
        score *= _cl(1.0 - 0.08 * (ligand_shift_a - 4.0), 0.45, 1.0)
    if metal_shift_a is not None and math.isfinite(metal_shift_a) and metal_shift_a > 3.0:
        score *= _cl(1.0 - 0.08 * (metal_shift_a - 3.0), 0.50, 1.0)
    if bind_prob is not None and math.isfinite(bind_prob) and bind_prob < 0.50:
        score *= _cl(0.55 + 0.90 * bind_prob, 0.55, 1.0)
    return round(_cl(score, 0.0, 100.0), 1)


# ──────────────────────────────────────────────────────────────────────────────
# 2. Génération YAML Boltz-2 Officiel (Multi-Modes + Biosenseur + 27 Métaux)
# ──────────────────────────────────────────────────────────────────────────────

def build_boltz2_yaml(
    protein_seq: str,
    target_pdb: Path | str | None,
    ligand_file: Path | str | None,
    output_yaml: Path,
    *,
    use_msa_server: bool = False,
    state: str = "holo",
    logger: logging.Logger | None = None,
) -> tuple[Path, str | None]:
    """
    Construit un fichier YAML officiel **Boltz-2 (`version: 1`)** cohérent avec tous les
    modes OptoBind (``metal_site``, ``ligand_pocket``, ``protein_binder`` + Mode Biosenseur).

    - Ajoute ``msa: empty`` sur la protéine *de novo* (aucun homologue naturel → inférence
      ultra-rapide hors-ligne sans saturation du serveur MSA).
    - Ajoute automatiquement ``properties: [{affinity: {binder: <chain_id>}}]`` sur le
      ligand organique prioritaire (cible en mode ``ligand_pocket``, fluorophore sinon).

    Returns
    -------
    tuple[Path, str | None]
        ``(yaml_path, affinity_binder_chain_id)``
    """
    from optobind_ai.modules.validation import _sdf_to_smiles

    _log = logger or logging.getLogger("optobind")
    meta = extract_biosensor_metadata(target_pdb) if target_pdb is not None else {}
    mode = meta.get("mode")
    is_biosensor = meta.get("biosensor")
    target_lig_sdf = meta.get("target_ligand_sdf")
    reporter_sdf = meta.get("reporter_sdf")
    target_prot_seq = meta.get("target_protein_sequence") or ""

    lig_path = Path(ligand_file) if ligand_file else None
    default_smiles = _sdf_to_smiles(lig_path, _log) if (lig_path and lig_path.is_file()) else ""

    sequences: list[dict[str, Any]] = []
    next_ord = ord("A")

    def _next_id() -> str:
        nonlocal next_ord
        ch = chr(next_ord)
        next_ord += 1
        return ch

    def _protein_entry(seq: str, *, allow_msa: bool = False) -> dict[str, Any]:
        entry: dict[str, Any] = {"id": _next_id(), "sequence": seq}
        if not (use_msa_server and allow_msa):
            entry["msa"] = "empty"
        return {"protein": entry}

    binder_chain_id: str | None = None
    is_apo_state = str(state or "holo").strip().lower() == "apo"

    if is_apo_state:
        # État OFF (Apo) : protéine + fluorophore rapporteur SEUL (sans ion métallique ni cible)
        sequences.append(_protein_entry(protein_seq, allow_msa=False))
        rep_smi = (
            default_smiles
            or (_sdf_to_smiles(reporter_sdf, _log) if (reporter_sdf and reporter_sdf.is_file()) else "")
        )
        if rep_smi:
            cid = _next_id()
            sequences.append({"ligand": {"id": cid, "smiles": rep_smi}})
            binder_chain_id = cid
    elif mode == "protein_binder" and target_prot_seq:
        sequences.append(_protein_entry(target_prot_seq, allow_msa=True))
        sequences.append(_protein_entry(protein_seq, allow_msa=False))
        if is_biosensor is True:
            rep_smi = (
                default_smiles
                or (_sdf_to_smiles(reporter_sdf, _log) if (reporter_sdf and reporter_sdf.is_file()) else "")
            )
            if rep_smi:
                cid = _next_id()
                sequences.append({"ligand": {"id": cid, "smiles": rep_smi}})
                binder_chain_id = cid
    elif mode == "ligand_pocket" and is_biosensor is True:
        sequences.append(_protein_entry(protein_seq, allow_msa=False))
        tgt_smi = (
            meta.get("target_ligand_smiles")
            or (_sdf_to_smiles(target_lig_sdf, _log) if (target_lig_sdf and target_lig_sdf.is_file()) else "")
        )
        rep_smi = (
            default_smiles
            if (default_smiles and (not tgt_smi or default_smiles != tgt_smi))
            else (_sdf_to_smiles(reporter_sdf, _log) if (reporter_sdf and reporter_sdf.is_file()) else default_smiles)
        )
        if tgt_smi:
            cid = _next_id()
            sequences.append({"ligand": {"id": cid, "smiles": tgt_smi}})
            binder_chain_id = cid  # Priorité affinité sur le ligand cible
        if rep_smi:
            cid = _next_id()
            sequences.append({"ligand": {"id": cid, "smiles": rep_smi}})
            if binder_chain_id is None:
                binder_chain_id = cid
    else:
        sequences.append(_protein_entry(protein_seq, allow_msa=False))
        if default_smiles and not (mode == "metal_site" and is_biosensor is False):
            cid = _next_id()
            sequences.append({"ligand": {"id": cid, "smiles": default_smiles}})
            binder_chain_id = cid

    if target_pdb is not None and not is_apo_state:
        metals = detect_target_metals(target_pdb)
        for m in metals:
            sequences.append({"ligand": {"id": _next_id(), "ccd": m["element"][:3]}})

    spec: dict[str, Any] = {
        "version": 1,
        "sequences": sequences,
    }
    if binder_chain_id is not None:
        spec["properties"] = [{"affinity": {"binder": binder_chain_id}}]

    output_yaml.parent.mkdir(parents=True, exist_ok=True)
    output_yaml.write_text(
        yaml.safe_dump(spec, sort_keys=False, allow_unicode=True),
        encoding="utf-8",
    )
    return output_yaml, binder_chain_id


# ──────────────────────────────────────────────────────────────────────────────
# 3. Parsing Robuste des Sorties Boltz-2 (Confidence + Affinity + Structure)
# ──────────────────────────────────────────────────────────────────────────────

def parse_boltz2_outputs(search_root: Path, job_name: str) -> dict[str, Any]:
    """
    Localise et parse les fichiers de sortie Boltz-2 pour un variant donné :
      - ``confidence_<job_name>_model_0.json`` → ``boltz2_plddt``, ``boltz2_iptm``, ``boltz2_ptm``
      - ``affinity_<job_name>.json`` → ``affinity_probability_binary``, ``affinity_pred_value``,
        ``delta_g_kcal``, ``kd_um``
      - ``<job_name>_model_0.cif`` (ou ``.pdb``) → ``structure_path``
    """
    res: dict[str, Any] = {
        "structure_path": None,
        "boltz2_plddt": None,
        "boltz2_iptm": None,
        "boltz2_ptm": None,
        "boltz2_bind_prob": None,
        "boltz2_affinity_log10_ic50": None,
        "boltz2_delta_g_kcal": None,
        "boltz2_kd_um": None,
    }
    if not search_root.is_dir():
        return res

    # Boltz-2 place les prédictions dans <out_dir>/boltz_results_<in_dir>/predictions/<job_name>/
    pred_dir: Path | None = None
    for cand in [
        search_root / job_name,
        *sorted(search_root.glob(f"boltz_results_*/predictions/{job_name}")),
        *sorted(search_root.rglob(job_name)),
    ]:
        if cand.is_dir():
            pred_dir = cand
            break
    if pred_dir is None:
        return res

    # 1. Structure 3D rank-0
    for pat in (f"{job_name}_model_0.cif", f"{job_name}_model_0.pdb", "*.cif", "*.pdb"):
        matches = sorted(pred_dir.glob(pat))
        if matches:
            res["structure_path"] = matches[0]
            break

    # 2. Métriques de confiance structurale
    for conf_name in (f"confidence_{job_name}_model_0.json", "confidence_model_0.json"):
        conf_path = pred_dir / conf_name
        if not conf_path.is_file():
            matches = sorted(pred_dir.glob("confidence_*_model_0.json"))
            conf_path = matches[0] if matches else conf_path
        if conf_path.is_file():
            try:
                cdata = json.loads(conf_path.read_text(encoding="utf-8"))
                raw_plddt = cdata.get("complex_plddt", cdata.get("complex_iplddt"))
                if raw_plddt is not None:
                    p_val = float(raw_plddt)
                    if p_val <= 1.0:
                        p_val *= 100.0
                    res["boltz2_plddt"] = round(p_val, 2)
                raw_iptm = cdata.get("ligand_iptm")
                if raw_iptm is None or float(raw_iptm) <= 0.0:
                    raw_iptm = cdata.get("iptm")
                if raw_iptm is not None:
                    res["boltz2_iptm"] = round(float(raw_iptm), 4)
                if cdata.get("ptm") is not None:
                    res["boltz2_ptm"] = round(float(cdata["ptm"]), 4)
            except Exception:
                pass
            break

    # 3. Métriques quantitatives d'affinité
    aff_path = pred_dir / f"affinity_{job_name}.json"
    if not aff_path.is_file():
        matches = sorted(pred_dir.glob("affinity_*.json"))
        aff_path = matches[0] if matches else aff_path
    if aff_path.is_file():
        try:
            adata = json.loads(aff_path.read_text(encoding="utf-8"))
            if adata.get("affinity_probability_binary") is not None:
                res["boltz2_bind_prob"] = round(float(adata["affinity_probability_binary"]), 4)
            if adata.get("affinity_pred_value") is not None:
                conv = convert_boltz2_affinity(float(adata["affinity_pred_value"]))
                res["boltz2_affinity_log10_ic50"] = conv["affinity_log10_ic50"]
                res["boltz2_delta_g_kcal"] = conv["delta_g_kcal"]
                res["boltz2_kd_um"] = conv["kd_um"]
        except Exception:
            pass

    return res


# ──────────────────────────────────────────────────────────────────────────────
# 4. Exécution Batch VRAM Unique (Top-K Orthogonal Cross-Validation + Affinité)
# ──────────────────────────────────────────────────────────────────────────────

def _build_boltz2_env() -> dict[str, str]:
    """Environnement GPU optimisé pour Boltz-2 (TF32 + Triton FP Fusion + allocateur CUDA)."""
    env = os.environ.copy()
    env["MPLBACKEND"] = "Agg"
    env["TORCH_ALLOW_TF32_CUBLAS_OVERRIDE"] = "1"
    env["NVIDIA_TF32_OVERRIDE"] = "1"
    env.setdefault("TRITON_DEFAULT_FP_FUSION", "1")
    env.setdefault("PYTORCH_ALLOC_CONF", "expandable_segments:True")
    env.setdefault("OMP_NUM_THREADS", str(max(1, min(8, os.cpu_count() or 4))))
    return env


def _resolve_safe_boltz2_cache(b2_cfg: dict[str, Any], logger: logging.Logger) -> str | None:
    """
    Résout un répertoire de cache **POSIX SSD local** pour Boltz-2 sur Colab.

    Google Drive FUSE (`/content/drive/...`) lève `OSError: [Errno 5] Input/output error`
    lorsque Boltz-2 accède aux ~40 000 petits fichiers `mols/*.pkl`. On stocke donc les
    gros checkpoints (`.ckpt`, `.tar`, `ccd.pkl`) sur Drive mais on exécute toujours
    `boltz predict --cache` sur `/content/boltz2_cache` (SSD local ext4).
    """
    raw_cache = str(b2_cfg.get("cache_dir") or os.environ.get("BOLTZ_CACHE") or "").strip()
    is_colab = Path("/content").is_dir()
    drive_dir = Path("/content/drive/MyDrive/optobind_weights_cache/boltz2")

    if raw_cache and "/content/drive" in raw_cache.replace("\\", "/"):
        drive_dir = Path(raw_cache)
        raw_cache = "/content/boltz2_cache"
    elif not raw_cache and is_colab:
        raw_cache = "/content/boltz2_cache"

    if not raw_cache:
        return None

    ssd_dir = Path(raw_cache)
    ssd_dir.mkdir(parents=True, exist_ok=True)

    # Copier uniquement les gros fichiers modèles (.ckpt / .tar) depuis Drive si présents (jamais mols/)
    if is_colab and drive_dir.is_dir() and ssd_dir.resolve() != drive_dir.resolve():
        copied = 0
        for pat in ("*.ckpt", "*.tar", "ccd.pkl"):
            for src in drive_dir.glob(pat):
                dst = ssd_dir / src.name
                if src.is_file() and (not dst.is_file() or dst.stat().st_size != src.stat().st_size):
                    try:
                        shutil.copy2(src, dst)
                        copied += 1
                    except Exception:
                        pass
        if copied:
            logger.info("  ▸ [BOLTZ-2 CACHE] %d checkpoint(s) restauré(s) Drive → SSD POSIX (%s)", copied, ssd_dir)

    # Pré-extraire mols.tar UNE seule fois avant de spawner plusieurs workers Boltz-2 parallèles :
    # évite la race condition `ValueError: CCD component ALA not found!` lorsque W1/W2/W3
    # décompressent simultanément le dictionnaire CCD dans le même dossier.
    mols_tar = ssd_dir / "mols.tar"
    ala_pkl = ssd_dir / "mols" / "ALA.pkl"
    if mols_tar.is_file() and not ala_pkl.is_file():
        try:
            import tarfile
            with tarfile.open(str(mols_tar), "r:*") as tf:
                tf.extractall(path=str(ssd_dir))
            if ala_pkl.is_file():
                logger.info("  ▸ [BOLTZ-2 CACHE] Dictionnaire CCD pré-extrait (%s/mols) — 0 race condition multi-workers", ssd_dir)
        except Exception as exc:
            logger.debug("  [BOLTZ-2 CACHE] Pré-extraction mols.tar ignorée : %s", exc)

    return str(ssd_dir)


def detect_optimal_boltz2_parallelism(
    n_jobs                 : int,
    max_seq_len            : int,
    *,
    use_cuda               : bool = True,
    cfg                    : dict[str, Any] | None = None,
    free_vram_gb_override  : float | None = None,
    total_vram_gb_override : float | None = None,
) -> int:
    """
    Détermine automatiquement le nombre optimal de workers **Boltz-2** concurrents
    selon la VRAM GPU disponible et la longueur de protéine (T4 / L4 / A100-40 / A100-80 / H100) :
      - **A100 80 Go / H100 (≥ 65 Go)** : jusqu'à 4 workers (~24 Go / 80 Go, ×3,5–4)
      - **A100 40 Go (≥ 34 Go)**        : jusqu'à 3 workers (~16–20 Go / 40 Go, ×2,5–3)
      - **L4 (≥ 19 Go)**                : jusqu'à 2 workers (~10–12 Go / 22,5 Go, ×1,8–2)
      - **T4 (< 19 Go) ou CPU**         : 1 worker (sûr, 0 OOM)
    """
    if n_jobs <= 1 or not use_cuda:
        return 1

    cfg_d = cfg or {}
    exp_w = cfg_d.get("workers", cfg_d.get("boltz2_workers"))
    if exp_w is not None and str(exp_w).strip().lower() not in ("", "0", "auto", "none"):
        try:
            iv = int(exp_w)
            if iv > 0:
                return max(1, min(iv, n_jobs))
        except (TypeError, ValueError):
            pass

    if free_vram_gb_override is not None or total_vram_gb_override is not None:
        free_gb = float(free_vram_gb_override or 0.0)
        total_gb = float(total_vram_gb_override or free_gb)
    else:
        from optobind_ai.modules.generators import detect_gpu_vram_gb
        free_gb, total_gb, _ = detect_gpu_vram_gb()

    avail_gb = free_gb if free_gb > 0.0 else total_gb
    if avail_gb >= 72.0 and max_seq_len <= 220 and n_jobs >= 16:
        workers = 8  # A100-80 Go / H100 sur gros batch Holo+Apo / Maturation (~48 Go / 80 Go)
    elif avail_gb >= 65.0:
        workers = 6
    elif avail_gb >= 34.0:
        workers = 4
    elif avail_gb >= 19.0:
        workers = 2
    else:
        workers = 1

    # Garde-fou longueur protéine
    if max_seq_len > 400:
        workers = 1
    elif max_seq_len > 250:
        workers = max(1, workers // 2)

    # Sur A100-80 Go (<= 8 jobs), 1 job/worker en 1 seule vague bat 2 vagues séquentielles (~35 % plus rapide)
    if avail_gb >= 72.0 and n_jobs <= 8 and max_seq_len <= 250:
        max_useful = n_jobs
    else:
        max_useful = max(1, n_jobs // 2) if n_jobs >= 2 else 1
    return max(1, min(workers, max_useful))


def run_boltz2_orthogonal_validation(
    validation_results: list[ValidationResult],
    ligand_file       : Path,
    target_pdb        : Path,
    output_dir        : Path,
    dry_run           : bool,
    cfg               : dict[str, Any],
    logger            : logging.Logger,
) -> list[ValidationResult]:
    """
    Exécute **Boltz-2** en une seule session batch GPU sur les **Top-K** meilleurs candidats
    Chai-1 afin de fournir :
      1. Un **consensus structural orthogonal** (`boltz2_chai_rmsd`, `boltz2_plddt`, `boltz2_iptm`).
      2. Une **prédiction d'affinité quantitative** (`boltz2_bind_prob`, `ΔG` kcal/mol, `Kd` µM).
      3. Un **score synthétique** `boltz2_consensus_score` (0–100).

    Garanti non-bloquant : si le binaire ``boltz`` n'est pas encore installé sur la machine,
    journalise la commande d'installation et laisse le pipeline se poursuivre normalement.
    """
    from optobind_ai.modules.validation import is_geometrically_viable_biosensor
    from optobind_ai.utils.io_helpers import select_diverse_top_k

    b2_cfg = cfg.get("boltz2", {})
    if not b2_cfg.get("enabled", True) or not validation_results:
        return validation_results

    top_k = max(1, int(b2_cfg.get("top_k", 5)))
    include_all_passed = bool(b2_cfg.get("include_all_passed", True))
    max_passed_eval = max(top_k, int(b2_cfg.get("max_passed_eval", 12)))

    val_cfg = cfg.get("validation", {}) or {}
    has_metal_target = bool(target_pdb and Path(target_pdb).is_file() and detect_target_metals(Path(target_pdb)))
    min_metal_bonds = int(val_cfg.get("min_metal_coord", 2))
    max_tgt_rep_dist = float(val_cfg.get("max_target_reporter_dist_a", 10.5))

    def _viable(v: ValidationResult) -> bool:
        return is_geometrically_viable_biosensor(
            v,
            has_metal_target=has_metal_target,
            min_metal_bonds=min_metal_bonds,
            max_target_reporter_dist_a=max_tgt_rep_dist,
        )

    # Prioriser les candidats PASS géométriquement couplés (métal intact + cible↔fluo <= 10.5 Å),
    # imposer la diversité de lignée (root_scaffold_id), et garantir que le meilleur candidat
    # allostérique (Module 3bis / 3bis-Switch) viable entre bien dans Boltz-2.
    ranked = sorted(
        validation_results,
        key=lambda v: (
            1 if (v.passed and _viable(v)) else 0,
            1 if _viable(v) else 0,
            1 if v.passed else 0,
            v.composite_score,
            v.plddt_mean,
        ),
        reverse=True,
    )
    must_include: list[ValidationResult] = []
    switch_viable = [
        v for v in validation_results
        if _viable(v)
        and v.allosteric_switch_score is not None
        and float(v.allosteric_switch_score) > 0.0
    ]
    if switch_viable:
        best_sw = max(
            switch_viable,
            key=lambda v: (
                float(v.allosteric_switch_score or 0.0),
                float(v.composite_score or 0.0),
                float(v.plddt_mean or 0.0),
            ),
        )
        must_include.append(best_sw)

    top_candidates = select_diverse_top_k(
        ranked,
        top_k=top_k,
        must_include=must_include,
        include_all_passed=include_all_passed,
        viable_fn=_viable,
        max_total=max_passed_eval,
    )

    # Détection affinité différentielle Boltz-2 Holo vs Apo (uniquement si cible déclencheuse + rapporteur)
    b2_meta = extract_biosensor_metadata(target_pdb) if (target_pdb and Path(target_pdb).is_file()) else {}
    b2_mode = b2_meta.get("mode")
    b2_is_bio = b2_meta.get("biosensor")
    has_reporter_for_apo = bool(
        (ligand_file and Path(ligand_file).is_file())
        or (b2_meta.get("reporter_sdf") and Path(b2_meta["reporter_sdf"]).is_file())
    )
    has_target_trigger = bool(
        (target_pdb and Path(target_pdb).is_file() and detect_target_metals(target_pdb))
        or (b2_mode == "protein_binder" and b2_is_bio is True)
        or (b2_mode == "ligand_pocket" and b2_is_bio is True)
    )
    run_apo_diff = bool(b2_cfg.get("check_apo", True)) and has_target_trigger and has_reporter_for_apo and (b2_is_bio is not False)

    extra_note = f" (dont +{len(top_candidates) - min(top_k, len(ranked))} PASS couplé(s))" if len(top_candidates) > top_k else ""
    apo_note = " + Apo ΔΔG" if run_apo_diff else ""
    logger.info(
        "  ▸ Validation Orthogonale & Affinité Boltz-2 (%d candidat(s)%s%s)",
        len(top_candidates),
        extra_note,
        apo_note,
    )

    # ── Mode dry_run : simulation thermodynamique & consensus instantanée ────
    if dry_run:
        import random
        for cand in top_candidates:
            b_plddt = round(max(65.0, min(98.5, cand.plddt_mean + random.uniform(-2.5, 2.0))), 2)
            b_iptm = round(max(0.40, min(0.97, (cand.iptm or 0.80) + random.uniform(-0.06, 0.06))), 4)
            b_rmsd = round(random.uniform(0.55, 1.65), 3)
            b_lig_shift = round(random.uniform(0.45, 1.85), 2)
            b_met_shift = round(random.uniform(0.30, 1.20), 2) if cand.n_metal_coord > 0 else None
            b_prob = round(random.uniform(0.68, 0.96), 4)
            y_val = round(random.uniform(-2.4, -0.3), 4)  # ~4 nM à 500 nM
            conv = convert_boltz2_affinity(y_val)

            cand.boltz2_plddt = b_plddt
            cand.boltz2_iptm = b_iptm
            cand.boltz2_chai_rmsd = b_rmsd
            cand.boltz2_ligand_shift_a = b_lig_shift
            cand.boltz2_metal_shift_a = b_met_shift
            cand.boltz2_bind_prob = b_prob
            cand.boltz2_affinity_log10_ic50 = conv["affinity_log10_ic50"]
            cand.boltz2_delta_g_kcal = conv["delta_g_kcal"]
            cand.boltz2_kd_um = conv["kd_um"]
            if run_apo_diff:
                apo_prob = round(max(0.05, b_prob - random.uniform(0.18, 0.42)), 4)
                apo_y = round(y_val + random.uniform(0.7, 1.8), 4)
                apo_conv = convert_boltz2_affinity(apo_y)
                cand.boltz2_apo_bind_prob = apo_prob
                cand.boltz2_apo_delta_g_kcal = apo_conv["delta_g_kcal"]
                cand.boltz2_apo_kd_um = apo_conv["kd_um"]
                cand.boltz2_delta_bind_prob = round(b_prob - apo_prob, 3)
                cand.boltz2_delta_delta_g_kcal = round(conv["delta_g_kcal"] - apo_conv["delta_g_kcal"], 2)
                cand.boltz2_kd_ratio_apo_holo = round(apo_conv["kd_um"] / max(conv["kd_um"], 1e-4), 2)
            cand.boltz2_consensus_score = compute_boltz2_consensus_score(
                chai_rmsd=b_rmsd,
                boltz2_plddt=b_plddt,
                boltz2_iptm=b_iptm,
                bind_prob=b_prob,
                delta_g_kcal=conv["delta_g_kcal"],
                ligand_shift_a=b_lig_shift,
                metal_shift_a=b_met_shift,
            )
            cand.refresh_composite_score()
            apo_log = (
                f" | ΔΔG={cand.boltz2_delta_delta_g_kcal:+.2f} kcal/mol (Kd_Apo/Holo={cand.boltz2_kd_ratio_apo_holo:.1f}×)"
                if cand.boltz2_delta_delta_g_kcal is not None
                else ""
            )
            logger.info(
                "    ✓ [DRY-RUN] %s | Consensus=%.1f/100 | RMSD(Chai↔B2)=%.2f Å | LigΔ=%.2f Å | ipTM=%.3f | P(bind)=%.2f | ΔG=%.2f kcal/mol (Kd=%.3f µM)%s",
                cand.sequence.name,
                cand.boltz2_consensus_score,
                b_rmsd,
                b_lig_shift,
                b_iptm,
                b_prob,
                conv["delta_g_kcal"],
                conv["kd_um"],
                apo_log,
            )
        return validation_results

    boltz_bin = find_boltz_bin(b2_cfg)
    if not boltz_bin:
        logger.warning(
            "  ⚠️ [BOLTZ-2] Exécutable 'boltz' introuvable — Module 3ter ignoré en toute sécurité.\n"
            "     ↳ Installation isolée (Python >= 3.11) : bash scripts/install_nextgen_generators.sh --boltz2"
        )
        return validation_results

    # ── Préparation des répertoires batch YAML (sharding multi-workers auto-VRAM) ──
    import queue as _queue
    import threading as _threading
    import time as _time
    from optobind_ai.modules.generators import detect_gpu_vram_gb

    batch_in_dir = output_dir / "_boltz2_inputs"
    batch_out_dir = output_dir / "_boltz2_outputs"
    if batch_in_dir.exists():
        shutil.rmtree(batch_in_dir, ignore_errors=True)
    if batch_out_dir.exists():
        shutil.rmtree(batch_out_dir, ignore_errors=True)
    batch_in_dir.mkdir(parents=True, exist_ok=True)
    batch_out_dir.mkdir(parents=True, exist_ok=True)

    use_msa = bool(b2_cfg.get("use_msa_server", False))
    cand_by_job: dict[str, ValidationResult] = {}
    yaml_by_job: dict[str, Path] = {}
    apo_job_by_holo: dict[str, str] = {}

    for cand in top_candidates:
        job_name = cand.sequence.name
        yaml_p = batch_in_dir / f"{job_name}.yaml"
        build_boltz2_yaml(
            protein_seq=cand.sequence.sequence,
            target_pdb=target_pdb,
            ligand_file=ligand_file,
            output_yaml=yaml_p,
            use_msa_server=use_msa,
            state="holo",
            logger=logger,
        )
        cand_by_job[job_name] = cand
        yaml_by_job[job_name] = yaml_p

        if run_apo_diff:
            apo_job = f"{job_name}__apo"
            apo_yaml = batch_in_dir / f"{apo_job}.yaml"
            _, apo_binder = build_boltz2_yaml(
                protein_seq=cand.sequence.sequence,
                target_pdb=target_pdb,
                ligand_file=ligand_file,
                output_yaml=apo_yaml,
                use_msa_server=use_msa,
                state="apo",
                logger=logger,
            )
            if apo_binder is not None:
                yaml_by_job[apo_job] = apo_yaml
                apo_job_by_holo[job_name] = apo_job

    recycles = max(1, int(b2_cfg.get("recycling_steps", 3)))
    sampling_steps = max(25, int(b2_cfg.get("sampling_steps", 100)))
    diff_samples = max(1, int(b2_cfg.get("diffusion_samples", 1)))

    # Détection accélérateur + auto-scaling multi-workers VRAM
    free_vram, total_vram, gpu_name = detect_gpu_vram_gb()
    has_gpu = total_vram > 0.0
    if not has_gpu:
        try:
            import torch
            has_gpu = bool(torch.cuda.is_available())
        except Exception:
            has_gpu = bool(shutil.which("nvidia-smi"))
    accelerator = "gpu" if has_gpu else "cpu"

    max_seq_len = max((len(c.sequence.sequence) for c in top_candidates), default=120)
    n_b2_workers = detect_optimal_boltz2_parallelism(
        n_jobs=len(yaml_by_job),
        max_seq_len=max_seq_len,
        use_cuda=has_gpu,
        cfg=b2_cfg,
        free_vram_gb_override=free_vram if has_gpu else 0.0,
        total_vram_gb_override=total_vram if has_gpu else 0.0,
    )

    cache_dir = _resolve_safe_boltz2_cache(b2_cfg, logger)
    base_env = _build_boltz2_env()
    base_env["PYTHONWARNINGS"] = "ignore"
    threads_per_w = max(1, min(8, (os.cpu_count() or 4) // max(1, n_b2_workers)))
    base_env["OMP_NUM_THREADS"] = str(threads_per_w)
    base_env["MKL_NUM_THREADS"] = str(threads_per_w)

    def _build_b2_cmd(in_dir: Path, out_dir: Path) -> list[str]:
        c = [
            boltz_bin, "predict", str(in_dir.resolve()),
            "--out_dir", str(out_dir.resolve()),
            "--model", "boltz2",
            "--recycling_steps", str(recycles),
            "--sampling_steps", str(sampling_steps),
            "--diffusion_samples", str(diff_samples),
            "--accelerator", accelerator,
            "--devices", "1",
            "--num_workers", str(1 if n_b2_workers > 1 else 2),
            "--output_format", "mmcif",
            "--override",
        ]
        if use_msa:
            c.append("--use_msa_server")
        if cache_dir:
            c += ["--cache", str(cache_dir)]
        return c

    def _is_b2_oom(lines: list[str], rc: int) -> bool:
        if rc in (-9, 137):
            return True
        joined = "\n".join(lines[-40:]).lower()
        return any(
            tok in joined
            for tok in ("out of memory", "cuda out of memory", "cublas_status_alloc_failed", "cannot allocate memory")
        )

    def _run_b2_shards(shards: list[list[str]], prefix: str) -> tuple[dict[str, Path], bool]:
        k = len(shards)
        procs: list[subprocess.Popen] = []
        w_out_dirs: list[Path] = []
        log_q: _queue.Queue = _queue.Queue()
        w_lines: dict[int, list[str]] = {i: [] for i in range(k)}
        job_out_map: dict[str, Path] = {}

        def _reader(w_i: int, p_obj: subprocess.Popen) -> None:
            if p_obj.stdout:
                for ln in iter(p_obj.stdout.readline, ""):
                    log_q.put((w_i, ln))
                p_obj.stdout.close()
            log_q.put((w_i, None))

        for i, job_names in enumerate(shards):
            if k == 1 and prefix == "single":
                in_i = batch_in_dir
                out_i = batch_out_dir
            else:
                in_i = batch_in_dir / f"{prefix}_w{i:02d}"
                out_i = batch_out_dir / f"{prefix}_w{i:02d}"
                if in_i.exists():
                    shutil.rmtree(in_i, ignore_errors=True)
                in_i.mkdir(parents=True, exist_ok=True)
                out_i.mkdir(parents=True, exist_ok=True)
                for jn in job_names:
                    shutil.copy2(yaml_by_job[jn], in_i / f"{jn}.yaml")
            w_out_dirs.append(out_i)
            for jn in job_names:
                job_out_map[jn] = out_i
            cmd_i = _build_b2_cmd(in_i, out_i)
            logger.debug("  [BOLTZ-2 CMD W%d/%d] %s", i + 1, k, " ".join(cmd_i))
            p_i = subprocess.Popen(
                cmd_i,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
                env=base_env,
            )
            procs.append(p_i)
            _threading.Thread(target=_reader, args=(i, p_i), daemon=True).start()
            if k > 1 and i + 1 < k:
                _time.sleep(0.4)

        alive = k
        while alive > 0:
            w_i, raw_ln = log_q.get()
            if raw_ln is None:
                alive -= 1
                continue
            clean = raw_ln.strip()
            if not clean:
                continue
            w_lines[w_i].append(clean)
            if len(w_lines[w_i]) > 40:
                w_lines[w_i].pop(0)
            low = clean.lower()
            if any(tok in low for tok in ("predict", "affinity", "saving", "processing", "error", "warning", "100%", "memory")):
                tag = f"Boltz-2 W{w_i + 1}/{k}" if k > 1 else "Boltz-2"
                logger.info("     [%s] %s", tag, clean[:140])

        rets = [p.wait() for p in procs]
        any_oom = False
        for i, rc in enumerate(rets):
            if rc != 0:
                if _is_b2_oom(w_lines[i], rc):
                    any_oom = True
                logger.warning(
                    "  ⚠️ [BOLTZ-2 W%d/%d] Terminé avec code=%d : %s",
                    i + 1, k, rc, " | ".join(w_lines[i][-3:])[:220],
                )
        return job_out_map, any_oom

    # Répartir tous les jobs (Holo + Apo ΔΔG) équilibrés sur n_b2_workers en un seul chargement VRAM
    all_job_names = list(yaml_by_job.keys())
    shards: list[list[str]] = [[] for _ in range(n_b2_workers)]
    for idx_j, jn in enumerate(all_job_names):
        shards[idx_j % n_b2_workers].append(jn)
    shards = [sh for sh in shards if sh]

    gpu_tag = f"{gpu_name} ({free_vram:.1f}/{total_vram:.1f} Go)" if total_vram > 0 else accelerator.upper()
    apo_batch_tag = f" + {len(apo_job_by_holo)} Apo ΔΔG" if apo_job_by_holo else ""
    logger.info(
        "  ⚡ [BOLTZ-2 BATCH] %d worker(s) GPU (%d candidats%s | recycles=%d | steps=%d | msa=%s | %s)...",
        len(shards),
        len(cand_by_job),
        apo_batch_tag,
        recycles,
        sampling_steps,
        "server" if use_msa else "empty (de novo)",
        gpu_tag,
    )
    out_root_by_job, any_oom = _run_b2_shards(shards, prefix="single" if len(shards) == 1 else "par")

    # Garde-fou anti-OOM automatique : si des jobs n'ont pas produit de sortie en parallèle,
    # relancer uniquement les manquants en 1 seul worker séquentiel sûr.
    if len(shards) > 1:
        missing_jobs = [
            jn for jn in all_job_names
            if parse_boltz2_outputs(out_root_by_job[jn], jn)["structure_path"] is None
            and parse_boltz2_outputs(out_root_by_job[jn], jn)["boltz2_bind_prob"] is None
        ]
        if missing_jobs and (any_oom or len(missing_jobs) > 0):
            logger.warning(
                "  ⚠ [BOLTZ-2 ANTI-OOM] %d/%d candidat(s) manquant(s) (%s) → repli séquentiel sûr (1 worker)...",
                len(missing_jobs),
                len(all_job_names),
                "OOM détecté" if any_oom else "worker incomplet",
            )
            fb_map, _ = _run_b2_shards([missing_jobs], prefix="oom_fallback")
            out_root_by_job.update(fb_map)

    # ── Collecte, conversion CIF→PDB parallèle et calcul du consensus RMSD ───
    from optobind_ai.modules.validation import _compute_rmsd

    def _eval_candidate(item: tuple[str, ValidationResult]) -> None:
        job_name, cand = item
        parsed = parse_boltz2_outputs(out_root_by_job.get(job_name, batch_out_dir), job_name)
        struct_p = parsed["structure_path"]

        b2_pdb_out: Path | None = None
        if struct_p is not None and struct_p.is_file():
            cand_dir = output_dir / job_name
            cand_dir.mkdir(parents=True, exist_ok=True)
            b2_pdb_out = cand_dir / "boltz2_pred.pdb"
            if struct_p.suffix.lower() in (".cif", ".mmcif"):
                try:
                    import gemmi
                    doc = gemmi.cif.read_file(str(struct_p))
                    st = gemmi.make_structure_from_block(doc.sole_block())
                    st.write_minimal_pdb(str(b2_pdb_out))
                    ensure_metal_coordination_conect(b2_pdb_out, target_pdb=target_pdb)
                except Exception:
                    b2_pdb_out = struct_p
            else:
                shutil.copy2(struct_p, b2_pdb_out)
                ensure_metal_coordination_conect(b2_pdb_out, target_pdb=target_pdb)

        chai_rmsd: float | None = None
        lig_shift: float | None = None
        met_shift: float | None = None
        if b2_pdb_out is not None and cand.pdb_path is not None and cand.pdb_path.is_file():
            p_rmsd, lig_shift, met_shift = compute_cross_model_ligand_metal_shifts(cand.pdb_path, b2_pdb_out)
            if p_rmsd is not None and math.isfinite(p_rmsd):
                chai_rmsd = p_rmsd
            else:
                r_val = _compute_rmsd(
                    reference_pdb=cand.pdb_path,
                    predicted_pdb=b2_pdb_out,
                    logger=logger,
                )
                if math.isfinite(r_val):
                    chai_rmsd = round(r_val, 3)

        if b2_pdb_out is not None and b2_pdb_out.is_file():
            try:
                from optobind_ai.modules.biophysics import analyze_fluorophore_photophysics
                p_b2 = analyze_fluorophore_photophysics(b2_pdb_out, logger=logger)
                if p_b2.get("has_fluorophore") and p_b2.get("photophysics_score") is not None:
                    cand.metadata["boltz2_photophysics_score"] = round(float(p_b2["photophysics_score"]), 1)
            except Exception:
                pass

        cand.boltz2_plddt = parsed["boltz2_plddt"]
        cand.boltz2_iptm = parsed["boltz2_iptm"]
        cand.boltz2_chai_rmsd = chai_rmsd
        cand.boltz2_ligand_shift_a = lig_shift
        cand.boltz2_metal_shift_a = met_shift
        cand.boltz2_bind_prob = parsed["boltz2_bind_prob"]
        cand.boltz2_affinity_log10_ic50 = parsed["boltz2_affinity_log10_ic50"]
        cand.boltz2_delta_g_kcal = parsed["boltz2_delta_g_kcal"]
        cand.boltz2_kd_um = parsed["boltz2_kd_um"]

        # Affinité différentielle Boltz-2 Apo (OFF) → ΔP(bind), ΔΔG, Kd(Apo)/Kd(Holo)
        apo_jn = apo_job_by_holo.get(job_name)
        if apo_jn:
            parsed_apo = parse_boltz2_outputs(out_root_by_job.get(apo_jn, batch_out_dir), apo_jn)
            cand.boltz2_apo_bind_prob = parsed_apo["boltz2_bind_prob"]
            cand.boltz2_apo_delta_g_kcal = parsed_apo["boltz2_delta_g_kcal"]
            cand.boltz2_apo_kd_um = parsed_apo["boltz2_kd_um"]
            if cand.boltz2_bind_prob is not None and cand.boltz2_apo_bind_prob is not None:
                cand.boltz2_delta_bind_prob = round(float(cand.boltz2_bind_prob) - float(cand.boltz2_apo_bind_prob), 3)
            if cand.boltz2_delta_g_kcal is not None and cand.boltz2_apo_delta_g_kcal is not None:
                cand.boltz2_delta_delta_g_kcal = round(float(cand.boltz2_delta_g_kcal) - float(cand.boltz2_apo_delta_g_kcal), 2)
            if cand.boltz2_kd_um is not None and cand.boltz2_apo_kd_um is not None and float(cand.boltz2_kd_um) > 0:
                cand.boltz2_kd_ratio_apo_holo = round(float(cand.boltz2_apo_kd_um) / max(float(cand.boltz2_kd_um), 1e-4), 2)
            apo_struct = parsed_apo["structure_path"]
            if apo_struct is not None and apo_struct.is_file():
                cand_dir = output_dir / job_name
                cand_dir.mkdir(parents=True, exist_ok=True)
                apo_pdb_out = cand_dir / "boltz2_apo_pred.pdb"
                try:
                    if apo_struct.suffix.lower() in (".cif", ".mmcif"):
                        import gemmi
                        doc_a = gemmi.cif.read_file(str(apo_struct))
                        gemmi.make_structure_from_block(doc_a.sole_block()).write_minimal_pdb(str(apo_pdb_out))
                    else:
                        shutil.copy2(apo_struct, apo_pdb_out)
                except Exception:
                    pass

        if any(
            v is not None
            for v in (chai_rmsd, cand.boltz2_plddt, cand.boltz2_iptm, cand.boltz2_bind_prob, cand.boltz2_delta_g_kcal)
        ):
            cand.boltz2_consensus_score = compute_boltz2_consensus_score(
                chai_rmsd=chai_rmsd,
                boltz2_plddt=cand.boltz2_plddt,
                boltz2_iptm=cand.boltz2_iptm,
                bind_prob=cand.boltz2_bind_prob,
                delta_g_kcal=cand.boltz2_delta_g_kcal,
                ligand_shift_a=lig_shift,
                metal_shift_a=met_shift,
            )
            cand.refresh_composite_score()

    items = list(cand_by_job.items())
    if len(items) > 1:
        with ThreadPoolExecutor(max_workers=min(len(items), 4)) as pool:
            list(pool.map(_eval_candidate, items))
    else:
        for it in items:
            _eval_candidate(it)

    for cand in top_candidates:
        if cand.boltz2_consensus_score is None:
            continue
        dg_str = f"{cand.boltz2_delta_g_kcal:.2f} kcal/mol" if cand.boltz2_delta_g_kcal is not None else "N/A"
        kd_str = f"{cand.boltz2_kd_um:.3f} µM" if cand.boltz2_kd_um is not None else "N/A"
        pb_str = f"{cand.boltz2_bind_prob:.2f}" if cand.boltz2_bind_prob is not None else "N/A"
        rmsd_str = f"{cand.boltz2_chai_rmsd:.2f} Å" if cand.boltz2_chai_rmsd is not None else "N/A"
        lig_s = f"{cand.boltz2_ligand_shift_a:.2f} Å" if cand.boltz2_ligand_shift_a is not None else "N/A"
        met_s = f"{cand.boltz2_metal_shift_a:.2f} Å" if cand.boltz2_metal_shift_a is not None else "N/A"
        apo_s = ""
        if cand.boltz2_delta_delta_g_kcal is not None or cand.boltz2_delta_bind_prob is not None:
            ddg_s = f"{cand.boltz2_delta_delta_g_kcal:+.2f} kcal/mol" if cand.boltz2_delta_delta_g_kcal is not None else "N/A"
            dpb_s = f"{cand.boltz2_delta_bind_prob:+.2f}" if cand.boltz2_delta_bind_prob is not None else "N/A"
            kdr_s = f"{cand.boltz2_kd_ratio_apo_holo:.1f}×" if cand.boltz2_kd_ratio_apo_holo is not None else "N/A"
            apo_s = f" | ΔP(bind)={dpb_s} | ΔΔG={ddg_s} | Kd_Apo/Holo={kdr_s}"
        logger.info(
            "    ✓ %s | Consensus=%.1f/100 | RMSD(Chai↔B2)=%s | LigΔ=%s | MetΔ=%s | B2_ipTM=%s | P(bind)=%s | ΔG=%s (Kd=%s)%s",
            cand.sequence.name,
            cand.boltz2_consensus_score,
            rmsd_str,
            lig_s,
            met_s,
            f"{cand.boltz2_iptm:.3f}" if cand.boltz2_iptm is not None else "N/A",
            pb_str,
            dg_str,
            kd_str,
            apo_s,
        )

    return validation_results
