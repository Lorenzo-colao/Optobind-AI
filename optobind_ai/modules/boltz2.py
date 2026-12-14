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


def compute_boltz2_consensus_score(
    chai_rmsd: float | None = None,
    boltz2_plddt: float | None = None,
    boltz2_iptm: float | None = None,
    bind_prob: float | None = None,
    delta_g_kcal: float | None = None,
) -> float:
    """
    Calcule le score calibré **Boltz-2 Orthogonal Consensus & Affinity (0–100)** :
      - Accord structural Chai-1 ↔ Boltz-2 (``chai_rmsd`` : 0 Å → 100%, ≥ 3.5 Å → 0%) : **35 pts**
      - Confiance Boltz-2 (``iptm`` & ``plddt``) : **25 pts**
      - Probabilité de liaison Boltz-2 (``affinity_probability_binary``) : **20 pts**
      - Affinité thermodynamique (``ΔG`` de -5.0 à -11.0 kcal/mol) : **20 pts**
    Les poids sont automatiquement renormalisés sur 100 si aucune petite molécule organique
    n'est présente (ex. ``protein_binder`` pur sans fluorophore).
    """
    def _cl(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
        return max(lo, min(hi, v))

    acc = 0.0
    total_w = 0.0

    if chai_rmsd is not None and math.isfinite(chai_rmsd):
        acc += 35.0 * _cl(1.0 - chai_rmsd / 3.5)
        total_w += 35.0

    if boltz2_iptm is not None or boltz2_plddt is not None:
        s_iptm = _cl(boltz2_iptm) if (boltz2_iptm is not None and boltz2_iptm > 0) else None
        s_plddt = _cl((boltz2_plddt - 50.0) / 45.0) if boltz2_plddt is not None else None
        if s_iptm is not None and s_plddt is not None:
            conf_part = 0.6 * s_iptm + 0.4 * s_plddt
        else:
            conf_part = s_iptm if s_iptm is not None else (s_plddt or 0.0)
        acc += 25.0 * conf_part
        total_w += 25.0

    if bind_prob is not None:
        acc += 20.0 * _cl(bind_prob)
        total_w += 20.0

    if delta_g_kcal is not None:
        # -5.0 kcal/mol (~215 µM) -> 0.0 ; -11.0 kcal/mol (~8.6 nM) -> 1.0
        s_dg = _cl((-delta_g_kcal - 5.0) / 6.0)
        acc += 20.0 * s_dg
        total_w += 20.0

    if total_w <= 0.0:
        return 0.0
    return round(_cl(100.0 * acc / total_w, 0.0, 100.0), 1)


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

    if mode == "protein_binder" and target_prot_seq:
        sequences.append(_protein_entry(target_prot_seq, allow_msa=True))
        sequences.append(_protein_entry(protein_seq, allow_msa=False))
        if is_biosensor is True:
            rep_smi = (
                _sdf_to_smiles(reporter_sdf, _log)
                if (reporter_sdf and reporter_sdf.is_file())
                else default_smiles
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
            _sdf_to_smiles(reporter_sdf, _log)
            if (reporter_sdf and reporter_sdf.is_file())
            else default_smiles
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

    if target_pdb is not None:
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
    env.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
    env.setdefault("OMP_NUM_THREADS", str(max(1, min(8, os.cpu_count() or 4))))
    return env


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
    b2_cfg = cfg.get("boltz2", {})
    if not b2_cfg.get("enabled", True) or not validation_results:
        return validation_results

    top_k = max(1, int(b2_cfg.get("top_k", 5)))
    ranked = sorted(
        validation_results,
        key=lambda v: (1 if v.passed else 0, v.composite_score, v.plddt_mean),
        reverse=True,
    )
    top_candidates = ranked[:top_k]

    logger.info(
        "  ▸ Validation Orthogonale & Affinité Boltz-2 (Top %d candidats)",
        len(top_candidates),
    )

    # ── Mode dry_run : simulation thermodynamique & consensus instantanée ────
    if dry_run:
        import random
        for cand in top_candidates:
            b_plddt = round(max(65.0, min(98.5, cand.plddt_mean + random.uniform(-2.5, 2.0))), 2)
            b_iptm = round(max(0.40, min(0.97, (cand.iptm or 0.80) + random.uniform(-0.06, 0.06))), 4)
            b_rmsd = round(random.uniform(0.55, 1.65), 3)
            b_prob = round(random.uniform(0.68, 0.96), 4)
            y_val = round(random.uniform(-2.4, -0.3), 4)  # ~4 nM à 500 nM
            conv = convert_boltz2_affinity(y_val)

            cand.boltz2_plddt = b_plddt
            cand.boltz2_iptm = b_iptm
            cand.boltz2_chai_rmsd = b_rmsd
            cand.boltz2_bind_prob = b_prob
            cand.boltz2_affinity_log10_ic50 = conv["affinity_log10_ic50"]
            cand.boltz2_delta_g_kcal = conv["delta_g_kcal"]
            cand.boltz2_kd_um = conv["kd_um"]
            cand.boltz2_consensus_score = compute_boltz2_consensus_score(
                chai_rmsd=b_rmsd,
                boltz2_plddt=b_plddt,
                boltz2_iptm=b_iptm,
                bind_prob=b_prob,
                delta_g_kcal=conv["delta_g_kcal"],
            )
            logger.info(
                "    ✓ [DRY-RUN] %s | Consensus=%.1f/100 | RMSD(Chai↔B2)=%.2f Å | ipTM=%.3f | P(bind)=%.2f | ΔG=%.2f kcal/mol (Kd=%.3f µM)",
                cand.sequence.name,
                cand.boltz2_consensus_score,
                b_rmsd,
                b_iptm,
                b_prob,
                conv["delta_g_kcal"],
                conv["kd_um"],
            )
        return validation_results

    boltz_bin = find_boltz_bin(b2_cfg)
    if not boltz_bin:
        logger.warning(
            "  ⚠️ [BOLTZ-2] Exécutable 'boltz' introuvable — Module 3ter ignoré en toute sécurité.\n"
            "     ↳ Installation isolée (Python >= 3.11) : bash scripts/install_nextgen_generators.sh --boltz2"
        )
        return validation_results

    # ── Préparation du répertoire batch YAML (poids chargés 1 seule fois) ────
    batch_in_dir = output_dir / "_boltz2_inputs"
    batch_out_dir = output_dir / "_boltz2_outputs"
    if batch_in_dir.exists():
        shutil.rmtree(batch_in_dir, ignore_errors=True)
    batch_in_dir.mkdir(parents=True, exist_ok=True)
    batch_out_dir.mkdir(parents=True, exist_ok=True)

    use_msa = bool(b2_cfg.get("use_msa_server", False))
    cand_by_job: dict[str, ValidationResult] = {}

    for cand in top_candidates:
        job_name = cand.sequence.name
        yaml_p = batch_in_dir / f"{job_name}.yaml"
        build_boltz2_yaml(
            protein_seq=cand.sequence.sequence,
            target_pdb=target_pdb,
            ligand_file=ligand_file,
            output_yaml=yaml_p,
            use_msa_server=use_msa,
            logger=logger,
        )
        cand_by_job[job_name] = cand

    recycles = max(1, int(b2_cfg.get("recycling_steps", 3)))
    sampling_steps = max(25, int(b2_cfg.get("sampling_steps", 100)))
    diff_samples = max(1, int(b2_cfg.get("diffusion_samples", 1)))

    # Détection accélérateur (gpu si CUDA disponible, sinon cpu)
    accelerator = "gpu"
    try:
        import torch
        if not torch.cuda.is_available():
            accelerator = "cpu"
    except Exception:
        if not shutil.which("nvidia-smi"):
            accelerator = "cpu"

    cmd = [
        boltz_bin, "predict", str(batch_in_dir.resolve()),
        "--out_dir", str(batch_out_dir.resolve()),
        "--model", "boltz2",
        "--recycling_steps", str(recycles),
        "--sampling_steps", str(sampling_steps),
        "--diffusion_samples", str(diff_samples),
        "--accelerator", accelerator,
        "--devices", "1",
        "--num_workers", "2",
        "--output_format", "mmcif",
        "--override",
    ]
    if use_msa:
        cmd.append("--use_msa_server")

    cache_dir = b2_cfg.get("cache_dir") or os.environ.get("BOLTZ_CACHE")
    if not cache_dir:
        drive_cache = Path("/content/drive/MyDrive/optobind_weights_cache/boltz2")
        if drive_cache.parent.exists():
            drive_cache.mkdir(parents=True, exist_ok=True)
            cache_dir = str(drive_cache)
    if cache_dir:
        cmd += ["--cache", str(cache_dir)]

    logger.info(
        "  ⚡ [BOLTZ-2 BATCH] Session GPU unique (%d candidats | recycles=%d | steps=%d | msa=%s)...",
        len(cand_by_job),
        recycles,
        sampling_steps,
        "server" if use_msa else "empty (de novo)",
    )
    logger.debug("  [BOLTZ-2 CMD] %s", " ".join(cmd))

    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
        env=_build_boltz2_env(),
    )
    tail_lines: list[str] = []
    if proc.stdout:
        for raw_line in iter(proc.stdout.readline, ""):
            clean = raw_line.strip()
            if not clean:
                continue
            tail_lines.append(clean)
            if len(tail_lines) > 20:
                tail_lines.pop(0)
            low = clean.lower()
            if any(k in low for k in ("predict", "affinity", "saving", "processing", "error", "warning", "100%")):
                logger.info("     [Boltz-2] %s", clean[:140])
        proc.stdout.close()

    ret = proc.wait()
    if ret != 0:
        logger.warning(
            "  ⚠️ [BOLTZ-2] Session terminée avec code=%d : %s",
            ret,
            " | ".join(tail_lines[-3:])[:260],
        )

    # ── Collecte, conversion CIF→PDB parallèle et calcul du consensus RMSD ───
    from optobind_ai.modules.validation import _compute_rmsd

    def _eval_candidate(item: tuple[str, ValidationResult]) -> None:
        job_name, cand = item
        parsed = parse_boltz2_outputs(batch_out_dir, job_name)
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
        if b2_pdb_out is not None and cand.pdb_path is not None and cand.pdb_path.is_file():
            r_val = _compute_rmsd(
                reference_pdb=cand.pdb_path,
                predicted_pdb=b2_pdb_out,
                logger=logger,
            )
            if math.isfinite(r_val):
                chai_rmsd = round(r_val, 3)

        cand.boltz2_plddt = parsed["boltz2_plddt"]
        cand.boltz2_iptm = parsed["boltz2_iptm"]
        cand.boltz2_chai_rmsd = chai_rmsd
        cand.boltz2_bind_prob = parsed["boltz2_bind_prob"]
        cand.boltz2_affinity_log10_ic50 = parsed["boltz2_affinity_log10_ic50"]
        cand.boltz2_delta_g_kcal = parsed["boltz2_delta_g_kcal"]
        cand.boltz2_kd_um = parsed["boltz2_kd_um"]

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
            )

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
        logger.info(
            "    ✓ %s | Consensus=%.1f/100 | RMSD(Chai↔B2)=%s | B2_ipTM=%s | P(bind)=%s | ΔG=%s (Kd=%s)",
            cand.sequence.name,
            cand.boltz2_consensus_score,
            rmsd_str,
            f"{cand.boltz2_iptm:.3f}" if cand.boltz2_iptm is not None else "N/A",
            pb_str,
            dg_str,
            kd_str,
        )

    return validation_results
