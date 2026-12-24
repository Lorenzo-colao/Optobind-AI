"""
optobind_ai.modules.validation
================================
Module 3 — Validation structurale via AlphaFold 3 / Chai-1 / ESMFold.

Ce module prédit la structure repliée du complexe ternaire
(Protéine + Zn²⁺ + DFHBI-1T) à partir de la séquence optimisée
par ProteinMPNN, puis évalue :

  1. **pLDDT** (global + poche de liaison) : confiance par résidu
     d'AlphaFold. Seuil requis : pLDDT > 90.
  2. **RMSD** (squelette RFdiffusion ↔ prédiction AlphaFold) :
     alignement Cα via Biopython. Seuil : RMSD < 2.0 Å.
  3. **Clashes stériques** : détection des paires d'atomes non liés
     à distance < 0.6 × somme des rayons de Van der Waals.

Backend supporté via la clé ``alphafold.backend`` du fichier YAML :
  - ``"chai-1"``    (défaut, mode local, open-source)
  - ``"esmfold"``   (ESMFold via la bibliothèque ``esm``)
  - ``"alphafold3"`` (AlphaFold 3 via interface officielle)
"""

from __future__ import annotations

import logging
import math
import os
import subprocess
import sys
import textwrap
from pathlib import Path
from typing import Any

from optobind_ai.modules.biophysics import (
    ALL_METAL_SYMBOLS,
    METAL_ION_SPECS,
    analyze_buns,
    analyze_cysteines,
    analyze_fluorophore_photophysics,
    analyze_interface_interactions,
    analyze_metal_coordination,
    analyze_secondary_structure_and_ramachandran,
    analyze_sequence_liabilities,
    analyze_spatial_aggregation_propensity,
    detect_target_metals,
    ensure_atom_and_residue_sasa,
    ensure_metal_coordination_conect,
    measure_target_reporter_distance,
)
from optobind_ai.utils.io_helpers import DesignedSequence, ValidationResult


# ──────────────────────────────────────────────────────────────────────────────
# Point d'entrée public
# ──────────────────────────────────────────────────────────────────────────────

def run_alphafold(
    sequences   : list[DesignedSequence],
    ligand_file : Path,
    target_pdb  : Path,
    output_dir  : Path,
    dry_run     : bool,
    cfg         : dict[str, Any],
    logger      : logging.Logger,
) -> list[ValidationResult]:
    """
    Prédit la structure des complexes ternaires et calcule les métriques
    de validation.

    Parameters
    ----------
    sequences   : Séquences issues de ProteinMPNN.
    ligand_file : Fichier SDF/PDB du fluorophore.
    target_pdb  : PDB de la cible (Zn²⁺).
    output_dir  : Répertoire de sortie pour les PDB prédits.
    dry_run     : Si True, génère des métriques fictives.
    cfg         : Sous-configuration ``alphafold`` du YAML.
    logger      : Logger partagé du pipeline.

    Returns
    -------
    list[ValidationResult]
    """
    backend   = cfg.get("backend",   "chai-1")
    model_dir = cfg.get("model_dir", "")
    use_cuda  = cfg.get("use_cuda",  True)

    logger.info("  ▸ Backend     : %s", backend)
    logger.info("  ▸ Model dir   : %s", model_dir or "(défaut)")
    logger.info("  ▸ CUDA        : %s", use_cuda)
    logger.info("  ▸ Sequences   : %d", len(sequences))

    results: list[ValidationResult] = []

    # ── Optimisation VRAM Chai-1 : Entonnoir 2 vitesses (Express → Haute Précision) ──
    if backend == "chai-1" and not dry_run and sequences:
        use_funnel = bool(cfg.get("express_funnel", True))
        express_top_k = max(2, int(cfg.get("express_top_k", 8)))
        express_samples = max(1, int(cfg.get("express_diffn_samples", 1)))
        express_steps = max(30, int(cfg.get("express_diffn_timesteps", 60)))
        hq_samples = max(1, int(cfg.get("num_diffn_samples", 3)))
        hq_steps = max(50, int(cfg.get("num_diffn_timesteps", 200)))

        if use_funnel and len(sequences) > express_top_k and (hq_samples > express_samples or hq_steps > express_steps):
            logger.info(
                "  🚀 [CHAI-1 FUNNEL] Passe 1 Express (%d séq | %d sample, %d pas) → Passe 2 Haute Précision (Top-%d | %d samples, %d pas)",
                len(sequences), express_samples, express_steps, express_top_k, hq_samples, hq_steps,
            )
            express_cfg = {
                **cfg,
                "num_diffn_samples": express_samples,
                "num_diffn_timesteps": express_steps,
            }
            express_map = _run_chai1_batch(
                sequences   = sequences,
                ligand_file = ligand_file,
                target_pdb  = target_pdb,
                output_dir  = output_dir / "_chai_express",
                model_dir   = model_dir,
                use_cuda    = use_cuda,
                cfg         = express_cfg,
                logger      = logger,
                stage_label = "Chai-1 Express",
            )
            express_list = [express_map[s.name] for s in sequences if s.name in express_map]
            survivors = select_chai_funnel_survivors(
                express_list,
                top_k=express_top_k,
                target_pdb=target_pdb,
                cfg=cfg,
            )
            survivor_seqs = [v.sequence for v in survivors]
            logger.info(
                "  🎯 [CHAI-1 FUNNEL] %d/%d survivant(s) promu(s) en Haute Précision (%d samples, %d pas) : %s",
                len(survivor_seqs),
                len(sequences),
                hq_samples,
                hq_steps,
                ", ".join(s.name for s in survivor_seqs[:4]) + ("..." if len(survivor_seqs) > 4 else ""),
            )
            hq_map = _run_chai1_batch(
                sequences   = survivor_seqs,
                ligand_file = ligand_file,
                target_pdb  = target_pdb,
                output_dir  = output_dir,
                model_dir   = model_dir,
                use_cuda    = use_cuda,
                cfg         = cfg,
                logger      = logger,
                stage_label = "Chai-1 HQ",
            )
            for seq in sequences:
                if seq.name in hq_map:
                    res = hq_map[seq.name]
                    res.metadata["chai_stage"] = "hq"
                    results.append(res)
                elif seq.name in express_map:
                    res = express_map[seq.name]
                    # Jamais de PASS issu d'un criblage Express non re-validé en Haute Précision
                    res.passed = False
                    res.metadata["chai_stage"] = "express_filtered"
                    results.append(res)
            return results

        batch_results = _run_chai1_batch(
            sequences   = sequences,
            ligand_file = ligand_file,
            target_pdb  = target_pdb,
            output_dir  = output_dir,
            model_dir   = model_dir,
            use_cuda    = use_cuda,
            cfg         = cfg,
            logger      = logger,
        )
        for seq in sequences:
            if seq.name in batch_results:
                results.append(batch_results[seq.name])
            else:
                res = _predict_and_validate(
                    seq         = seq,
                    ligand_file = ligand_file,
                    target_pdb  = target_pdb,
                    output_dir  = output_dir,
                    backend     = backend,
                    model_dir   = model_dir,
                    use_cuda    = use_cuda,
                    cfg         = cfg,
                    logger      = logger,
                )
                results.append(res)
        return results

    try:
        from tqdm import tqdm
        seq_iter = tqdm(sequences, desc=f"  [3/3] Validation {backend.upper()}", unit="seq", dynamic_ncols=True)
    except ImportError:
        seq_iter = sequences

    for seq in seq_iter:
        logger.info("  ── %s  (len=%d AA)", seq.name, len(seq.sequence))

        if dry_run:
            res = _dry_run_validation(seq, output_dir, target_pdb=target_pdb, cfg=cfg)
        else:
            res = _predict_and_validate(
                seq         = seq,
                ligand_file = ligand_file,
                target_pdb  = target_pdb,
                output_dir  = output_dir,
                backend     = backend,
                model_dir   = model_dir,
                use_cuda    = use_cuda,
                cfg         = cfg,
                logger      = logger,
            )

        results.append(res)
        status = "✓ PASS" if res.passed else "✗ FAIL"
        if hasattr(seq_iter, "set_postfix_str"):
            seq_iter.set_postfix_str(f"{seq.name.split('_')[-2]}_{seq.name.split('_')[-1]} {status} (pLDDT={res.plddt_mean:.1f})")
        m_rmsd_str = f"mRMSD={res.motif_rmsd:.2f} Å" if res.motif_rmsd != float("inf") else "mRMSD=-"
        photo_str = f"{res.photophysics_score:.0f}/100" if res.photophysics_score is not None else "-"
        logger.info(
            "       %s  pLDDT=%.1f  pTM=%.3f  ipTM=%.3f  PAE=%.1f Å  ΔSASA=%.0f Å²  hydro=%.1f%%  hbonds=%d (%.2f/100Å²)  BUNS=%d  Photo=%s  liab=%d  SS(H/E/C)=%.0f/%.0f/%.0f%%  rama=%.1f%%  RMSD=%.2f Å (%s)  clashes=%d  cys_free=%d",
            status, res.plddt_mean, res.ptm, res.iptm, res.pae_inter, res.delta_sasa, res.hydrophobic_sasa_pct, res.n_interface_hbonds, res.hbond_density, res.n_buns, photo_str, res.n_liabilities, res.helix_pct, res.beta_pct, res.coil_pct, res.ramachandran_outliers_pct, res.rmsd, m_rmsd_str, res.n_clashes, res.n_unpaired_cys,
        )

    return results


# ──────────────────────────────────────────────────────────────────────────────
# Dispatcher de backend
# ──────────────────────────────────────────────────────────────────────────────

def _score_and_build_validation_result(
    seq           : DesignedSequence,
    predicted_pdb : Path | None,
    plddt_scores  : list[float],
    out_dir       : Path,
    target_pdb    : Path,
    cfg           : dict[str, Any],
    logger        : logging.Logger,
    ligand_file   : Path | None = None,
) -> ValidationResult:
    """Calcule l'ensemble des métriques biophysiques en passe unique et construit ValidationResult."""
    plddt_mean = sum(plddt_scores) / len(plddt_scores) if plddt_scores else 0.0

    rmsd = _compute_rmsd(
        reference_pdb  = seq.scaffold.pdb_path,
        predicted_pdb  = predicted_pdb,
        logger         = logger,
    ) if predicted_pdb else float("inf")

    n_clashes = _count_clashes(
        pdb_path       = predicted_pdb,
        vdw_cutoff     = cfg.get("clash_vdw_cutoff", 0.6),
        logger         = logger,
    ) if predicted_pdb else 0

    from optobind_ai.utils.config import DEFAULT_CONFIG
    rmsd_thresh  = cfg.get("rmsd_threshold", DEFAULT_CONFIG["validation"]["rmsd_threshold"])
    motif_thresh = cfg.get("motif_rmsd_threshold", DEFAULT_CONFIG["validation"].get("motif_rmsd_threshold", 1.5))
    plddt_thresh = cfg.get("plddt_threshold", DEFAULT_CONFIG["validation"]["plddt_threshold"])
    max_cys      = cfg.get("max_unpaired_cys", DEFAULT_CONFIG["validation"].get("max_unpaired_cys", 0))
    max_hydro    = cfg.get("max_hydrophobic_sasa_pct", DEFAULT_CONFIG["validation"].get("max_hydrophobic_sasa_pct", 35.0))
    max_coil     = cfg.get("max_coil_pct", DEFAULT_CONFIG["validation"].get("max_coil_pct", 45.0))
    max_rama     = cfg.get("max_ramachandran_outliers_pct", DEFAULT_CONFIG["validation"].get("max_ramachandran_outliers_pct", 2.0))
    min_hbd      = cfg.get("min_hbond_density", DEFAULT_CONFIG["validation"].get("min_hbond_density", 0.15))
    max_liab     = cfg.get("max_liabilities", DEFAULT_CONFIG["validation"].get("max_liabilities", 1))
    max_clashes  = cfg.get("max_clashes", DEFAULT_CONFIG["validation"].get("max_clashes", 1))
    max_sap      = cfg.get("max_sap_score", DEFAULT_CONFIG["validation"].get("max_sap_score", 0.70))

    from optobind_ai.modules.sequencing import motif_positions_from_contigs
    contigs = cfg.get("contigs", DEFAULT_CONFIG["rfdiffusion"].get("contigs", ""))
    motif_positions = motif_positions_from_contigs(
        contigs,
        seq.scaffold.n_residues,
        logger,
        scaffold_pdb=seq.scaffold.pdb_path,
        target_pdb=target_pdb,
    )

    # pLDDT sur la poche de liaison (voisinage 3D 6.0 Å ligand/métal + résidus motif)
    pocket_indices = _find_3d_pocket_residue_indices(predicted_pdb, motif_positions)
    if pocket_indices and plddt_scores:
        m_scores = [plddt_scores[p - 1] for p in pocket_indices if 0 <= p - 1 < len(plddt_scores)]
        plddt_pocket = sum(m_scores) / len(m_scores) if m_scores else (sum(plddt_scores) / len(plddt_scores))
    elif len(plddt_scores) > 50:
        pocket_slice = plddt_scores[30:51]
        plddt_pocket = sum(pocket_slice) / len(pocket_slice) if pocket_slice else 0.0
    else:
        plddt_pocket = sum(plddt_scores) / len(plddt_scores) if plddt_scores else 0.0

    if predicted_pdb and motif_positions:
        # Toujours ancrer mRMSD sur le squelette d'origine Cycle 0 (motif cristallin)
        # même lors d'un cycle Auto-Refine, afin d'empêcher toute dérive de référence.
        motif_ref_raw = seq.scaffold.metadata.get("motif_reference_pdb")
        motif_ref_pdb = Path(motif_ref_raw) if motif_ref_raw and Path(motif_ref_raw).is_file() else seq.scaffold.pdb_path
        motif_rmsd = _compute_rmsd(
            reference_pdb   = motif_ref_pdb,
            predicted_pdb   = predicted_pdb,
            logger          = logger,
            residue_indices = motif_positions,
        )
    else:
        motif_rmsd = rmsd

    ptm, iptm = _parse_chai_tm_scores(out_dir, logger)
    pae_mean, pae_inter = _parse_chai_pae(out_dir, len(seq.sequence), logger)
    struct = _load_structure(predicted_pdb)
    sasa, delta_sasa, hydro_pct, lig_burial = _compute_sasa_and_burial(predicted_pdb, logger, structure=struct)
    expected_fluo_heavy: int | None = None
    if ligand_file is not None and Path(ligand_file).is_file():
        try:
            from rdkit import Chem
            _sup = Chem.SDMolSupplier(str(ligand_file), removeHs=False)
            if len(_sup) > 0 and _sup[0] is not None:
                expected_fluo_heavy = int(Chem.RemoveHs(_sup[0]).GetNumAtoms())
        except Exception:
            expected_fluo_heavy = None

    cys_info = analyze_cysteines(predicted_pdb, logger=logger, structure=struct)
    buns_info = analyze_buns(predicted_pdb, structure=struct, logger=logger)
    sap_info = analyze_spatial_aggregation_propensity(predicted_pdb, structure=struct, logger=logger)
    photo_info = analyze_fluorophore_photophysics(
        predicted_pdb, structure=struct, expected_heavy_atoms=expected_fluo_heavy, logger=logger
    )
    tgt_rep_dist = measure_target_reporter_distance(
        predicted_pdb, structure=struct, expected_reporter_heavy=expected_fluo_heavy
    )
    inter_info = analyze_interface_interactions(predicted_pdb, logger=logger, structure=struct)
    metal_info = analyze_metal_coordination(predicted_pdb, logger=logger)
    ss_info = analyze_secondary_structure_and_ramachandran(predicted_pdb, logger=logger, structure=struct)
    res_sasa_map: dict[int, float] | None = None
    if struct is not None:
        from optobind_ai.modules.biophysics import ensure_atom_and_residue_sasa
        if ensure_atom_and_residue_sasa(struct):
            sasa_tmp: dict[int, float] = {}
            idx_aa = 0
            for ch in next(iter(struct.get_models())):
                for res in ch:
                    if res.id[0] == " ":
                        idx_aa += 1
                        sasa_tmp[idx_aa] = float(getattr(res, "sasa", 0.0) or 0.0)
            if sasa_tmp:
                res_sasa_map = sasa_tmp
    from optobind_ai.modules.biophysics import find_target_motif_positions_in_sequence
    exempt_motif_pos = set(motif_positions) | find_target_motif_positions_in_sequence(
        seq.sequence, target_pdb
    )
    liab_info = analyze_sequence_liabilities(
        seq.sequence,
        exempt_positions=exempt_motif_pos,
        check_n_glyco=bool(cfg.get("check_n_glyco", False)),
        include_weak_motifs=True,
        helix_positions=ss_info.get("helix_positions"),
        residue_sasa=res_sasa_map,
    )
    hbond_density = round(100.0 * inter_info["n_hbonds"] / delta_sasa, 2) if delta_sasa > 0 else 0.0

    result = ValidationResult(
        sequence                  = seq,
        pdb_path                  = predicted_pdb,
        plddt_mean                = plddt_mean,
        plddt_pocket              = plddt_pocket,
        rmsd                      = rmsd,
        motif_rmsd                = motif_rmsd,
        n_clashes                 = n_clashes,
        ptm                       = ptm,
        iptm                      = iptm,
        pae_mean                  = pae_mean,
        pae_inter                 = pae_inter,
        sasa                      = sasa,
        delta_sasa                = delta_sasa,
        hydrophobic_sasa_pct      = hydro_pct,
        n_interface_hbonds        = inter_info["n_hbonds"],
        n_interface_salt_bridges  = inter_info["n_salt_bridges"],
        hbond_density             = hbond_density,
        ligand_burial_pct         = lig_burial,
        n_metal_coord             = metal_info["coordination_number"],
        metal_coord_details       = metal_info["coordination_details"],
        target_reporter_dist_a    = tgt_rep_dist,
        n_unpaired_cys            = cys_info["n_unpaired"],
        unpaired_details          = cys_info["details"],
        helix_pct                 = ss_info["helix_pct"],
        beta_pct                  = ss_info["beta_pct"],
        coil_pct                  = ss_info["coil_pct"],
        ramachandran_outliers_pct = ss_info["ramachandran_outliers_pct"],
        n_ramachandran_outliers   = ss_info["n_ramachandran_outliers"],
        ramachandran_details      = ss_info["ramachandran_details"],
        n_liabilities             = liab_info["n_liabilities"],
        liabilities_details       = liab_info["details"],
        n_buns                    = buns_info["n_buns"],
        buns_details              = buns_info["buns_details"],
        sap_max                   = sap_info["sap_max"],
        sap_hotspots              = sap_info["hotspot_details"],
        fluorophore_planarity_rmsd   = photo_info["planarity_rmsd"],
        fluorophore_twist_deg        = photo_info["methine_twist_deg"],
        fluorophore_phenolate_hbonds = photo_info["n_phenolate_hbonds"],
        photophysics_score           = photo_info["photophysics_score"],
    )
    result.validate(
        rmsd_thresh,
        plddt_thresh,
        motif_rmsd_threshold=motif_thresh,
        max_unpaired_cys=max_cys,
        max_hydrophobic_sasa_pct=max_hydro,
        max_coil_pct=max_coil,
        max_ramachandran_outliers_pct=max_rama,
        min_hbond_density=min_hbd,
        max_liabilities=max_liab,
        max_clashes=max_clashes,
        max_sap_score=max_sap,
    )
    return result


def _predict_and_validate(
    seq         : DesignedSequence,
    ligand_file : Path,
    target_pdb  : Path,
    output_dir  : Path,
    backend     : str,
    model_dir   : str,
    use_cuda    : bool,
    cfg         : dict[str, Any],
    logger      : logging.Logger,
) -> ValidationResult:
    """Dispatche vers le backend de prédiction approprié."""

    if backend == "chai-1":
        predicted_pdb, plddt_scores = _run_chai1(
            seq, ligand_file, target_pdb, output_dir, model_dir, use_cuda, cfg, logger
        )
    elif backend == "esmfold":
        predicted_pdb, plddt_scores = _run_esmfold(
            seq, output_dir, use_cuda, logger
        )
    elif backend == "alphafold3":
        predicted_pdb, plddt_scores = _run_alphafold3(
            seq, ligand_file, target_pdb, output_dir, model_dir, use_cuda, cfg, logger
        )
    else:
        raise ValueError(
            f"Backend inconnu : '{backend}'. "
            "Valeurs acceptées : 'chai-1', 'esmfold', 'alphafold3'."
        )

    return _score_and_build_validation_result(
        seq=seq,
        predicted_pdb=predicted_pdb,
        plddt_scores=plddt_scores,
        out_dir=output_dir / seq.name,
        target_pdb=target_pdb,
        cfg=cfg,
        logger=logger,
    )


def _evaluate_single_prediction(
    seq         : DesignedSequence,
    out_dir     : Path,
    target_pdb  : Path,
    ligand_file : Path,
    cfg         : dict[str, Any],
    logger      : logging.Logger,
) -> ValidationResult:
    """Évalue immédiatement une structure prédite par Chai-1 dès sa sortie."""
    best_idx = _select_best_chai_model_idx(out_dir)
    cif_file = _find_prediction_file(out_dir, [f"pred.model_idx_{best_idx}.cif", "*.cif"])
    if cif_file:
        try:
            import gemmi
            doc = gemmi.cif.read_file(str(cif_file))
            st = gemmi.make_structure_from_block(doc.sole_block())
            pdb_out = out_dir / "pred.pdb"
            st.write_minimal_pdb(str(pdb_out))
            ensure_metal_coordination_conect(pdb_out, target_pdb=target_pdb)
        except Exception as exc:
            logger.debug("[GEMMI] Conversion CIF vers PDB : %s", exc)

    pred_pdb = _find_prediction_file(out_dir, ["pred.pdb", "*.pdb", f"pred.model_idx_{best_idx}.cif", "*.cif"])
    if pred_pdb and pred_pdb.suffix.lower() == ".pdb":
        ensure_metal_coordination_conect(pred_pdb, target_pdb=target_pdb)
    plddt_scores = _parse_chai_plddt(out_dir, logger)

    return _score_and_build_validation_result(
        seq=seq,
        predicted_pdb=pred_pdb,
        plddt_scores=plddt_scores,
        out_dir=out_dir,
        target_pdb=target_pdb,
        cfg=cfg,
        logger=logger,
    )


# ──────────────────────────────────────────────────────────────────────────────
# Backend Chai-1
# ──────────────────────────────────────────────────────────────────────────────

def _resolve_chai_env() -> dict[str, str]:
    """Construit l'environnement Chai-1 optimisé avec résolution du cache local/SSD/Drive."""
    env = os.environ.copy()
    env["MPLBACKEND"] = "Agg"
    env["DISABLE_PANDERA_IMPORT_WARNING"] = "True"
    env.setdefault("PYTORCH_ALLOC_CONF", "expandable_segments:True")
    for cand_dir in (
        "/content/chai_ssd",
        os.environ.get("CHAI_DOWNLOADS_DIR", ""),
        "/content/drive/MyDrive/optobind_weights_cache/chai",
        str(Path.home() / ".cache" / "chai"),
    ):
        if cand_dir:
            p = Path(cand_dir)
            if p.exists() and any(p.iterdir()):
                env["CHAI_DOWNLOADS_DIR"] = str(p)
                break
    return env


def _detect_optimal_chai_workers(
    n_tasks: int,
    max_seq_len: int,
    use_cuda: bool = True,
    cfg: dict[str, Any] | None = None,
    vram_gb_override: float | None = None,
) -> int:
    """
    Détermine le nombre optimal de workers GPU Chai-1 concurrents selon la VRAM disponible.
    Chaque worker résident (6 modèles Chai-1 + ESM-2 3B + activations <= 350 AA) consomme
    ~10–12 Go de VRAM :
      - GPU >= 60 Go (A100-80GB / H100 / G4) : jusqu'à 3 workers concurrents (~32 Go / 80 Go)
      - GPU >= 36 Go (A100-40GB)             : jusqu'à 2 workers concurrents (~22 Go / 40 Go)
      - GPU <  36 Go (L4 / T4) ou CPU        : 1 worker
    """
    if n_tasks <= 1 or not use_cuda:
        return 1
    explicit = (cfg or {}).get("chai_workers")
    if explicit is not None and str(explicit).strip().lower() not in ("", "0", "auto", "none"):
        try:
            return max(1, min(int(explicit), n_tasks))
        except ValueError:
            pass

    vram_gb = vram_gb_override
    if vram_gb is None:
        vram_gb = 0.0
        try:
            import torch
            if torch.cuda.is_available():
                vram_gb = torch.cuda.get_device_properties(0).total_memory / (1024**3)
        except Exception:
            pass

    if max_seq_len <= 220:
        if vram_gb >= 72.0:
            # A100-80 Go / H100 : 6w sur gros lots Express/Allostérie (>=12 tâches, ~62 Go/80 Go, +45 %),
            # 4w sur petits lots (<=9 tâches) pour éviter tout surcoût de démarrage inutile.
            return min(6, n_tasks) if n_tasks >= 12 else min(4, n_tasks)
        if vram_gb >= 60.0:
            return min(4, n_tasks) if n_tasks >= 12 else min(3, n_tasks)
        if vram_gb >= 36.0:
            return min(2, n_tasks)
    elif max_seq_len <= 250:
        if vram_gb >= 72.0:
            return min(5, n_tasks) if n_tasks >= 10 else min(4, n_tasks)
        if vram_gb >= 60.0:
            return min(3, n_tasks)
        if vram_gb >= 36.0:
            return min(2, n_tasks)
    elif max_seq_len <= 350:
        if vram_gb >= 72.0 and n_tasks >= 12:
            return min(4, n_tasks)
        if vram_gb >= 60.0:
            return min(3, n_tasks)
        if vram_gb >= 36.0:
            return min(2, n_tasks)
    elif max_seq_len <= 600 and vram_gb >= 60.0:
        return min(2, n_tasks)
    return 1


def _shard_tasks_for_workers(
    tasks: list[dict[str, Any]],
    n_workers: int,
    group_key: str | None = None,
) -> list[list[dict[str, Any]]]:
    """
    Répartit ``tasks`` sur ``n_workers`` shards équilibrés.
    Si ``group_key`` est fourni (ex: ``"group"`` en Allostérie), toutes les tâches partageant
    la même séquence protéique restent sur le même worker (100 % de hit sur ``_ESM_SEQ_CACHE``).
    """
    k = max(1, min(n_workers, len(tasks)))
    shards: list[list[dict[str, Any]]] = [[] for _ in range(k)]
    if group_key:
        groups: dict[str, list[dict[str, Any]]] = {}
        for t in tasks:
            g = str(t.get(group_key, t.get("name", "")))
            groups.setdefault(g, []).append(t)
        for g_tasks in groups.values():
            target_idx = min(range(k), key=lambda idx: len(shards[idx]))
            shards[target_idx].extend(g_tasks)
    else:
        for idx, t in enumerate(tasks):
            shards[idx % k].append(t)
    return [s for s in shards if s]


def _chai_vram_cache_prelude(max_seq_len: int) -> str:
    """
    Génère le préambule Python exécuté dans les sous-processus batch Chai-1 :
      1. Active TF32 + ``torch.device("cuda:0")`` (évite le piège interne ``chai_lab`` où
         ``torch.device("cuda") != torch.device("cuda:0")`` forçait un chargement CPU RAM).
      2. Met réellement en cache les 6 composants TorchScript de Chai-1 en VRAM sur GPU
         >= 20 Go (``chai_lab.chai1.load_exported`` n'ayant aucun cache natif, il rechargeait
         5,6 Go depuis le disque à CHAQUE séquence !).
      3. Mémoïse les embeddings ESM-2 par séquence et garde ESM-2 résident en VRAM sur GPU
         >= 30 Go (évite l'offload 6 Go GPU → CPU → GPU à chaque séquence).
    """
    return f"""
import gc, os, sys, json, time, pathlib, shutil
from contextlib import contextmanager

os.environ["MPLBACKEND"] = "Agg"
os.environ["DISABLE_PANDERA_IMPORT_WARNING"] = "True"
os.environ.setdefault("PYTORCH_ALLOC_CONF", "expandable_segments:True")
os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
try:
    import matplotlib
    matplotlib.use("Agg")
except Exception:
    pass

import torch
if torch.cuda.is_available():
    torch.backends.cuda.matmul.allow_tf32 = True
    torch.backends.cudnn.allow_tf32 = True
    torch.backends.cudnn.benchmark = True
    try:
        torch.set_float32_matmul_precision("high")
    except Exception:
        pass

total_vram_gb = 0.0
is_high_vram = False
if torch.cuda.is_available():
    total_vram_gb = torch.cuda.get_device_properties(0).total_memory / (1024**3)
    if total_vram_gb >= 30 or (total_vram_gb >= 20 and {max_seq_len} <= 350):
        is_high_vram = True

chai_device = torch.device("cuda:0") if torch.cuda.is_available() else torch.device("cpu")

import chai_lab.chai1 as _chai1_mod
from chai_lab.chai1 import run_inference

# Cache VRAM persistant des 6 sous-modèles TorchScript Chai-1 (~5,6 Go)
if is_high_vram and hasattr(_chai1_mod, "load_exported"):
    _ORIG_LOAD_EXPORTED = _chai1_mod.load_exported
    _VRAM_COMP_CACHE = {{}}
    def _cached_load_exported(comp_key, device):
        dev = torch.device("cuda:0") if (isinstance(device, torch.device) and device.type == "cuda" and device.index is None) else device
        key = (comp_key, str(dev))
        if key not in _VRAM_COMP_CACHE:
            _VRAM_COMP_CACHE[key] = _ORIG_LOAD_EXPORTED(comp_key, dev)
        return _VRAM_COMP_CACHE[key]
    _chai1_mod.load_exported = _cached_load_exported

# Mémoïsation par séquence + résidence VRAM d'ESM-2 3B (sur GPU >= 30 Go type A100 40/80 Go)
try:
    from chai_lab.data.dataset.embeddings import esm as _esm_mod
    if total_vram_gb >= 30.0 and hasattr(_esm_mod, "esm_model"):
        @contextmanager
        def _resident_esm_model(device):
            dev = torch.device("cuda:0") if (isinstance(device, torch.device) and device.type == "cuda" and device.index is None) else device
            local_esm_path = _esm_mod.downloads_path.joinpath("esm/traced_sdpa_esm2_t36_3B_UR50D_fp16.pt")
            _esm_mod.download_if_not_exists(_esm_mod.ESM_URL, local_esm_path)
            if len(_esm_mod._esm_model) == 0:
                m = torch.jit.load(local_esm_path).to(dev) if dev == torch.device("cuda:0") else torch.jit.load(local_esm_path, map_location="cpu").to(dev)
                m.eval()
                _esm_mod._esm_model.append(m)
            [m] = _esm_mod._esm_model
            yield m  # Reste en VRAM sans offload CPU inutile sur A100 !
        _esm_mod.esm_model = _resident_esm_model

    if hasattr(_esm_mod, "_get_esm_contexts_for_sequences"):
        _ORIG_GET_ESM = _esm_mod._get_esm_contexts_for_sequences
        _ESM_SEQ_CACHE = {{}}
        def _cached_get_esm(prot_sequences, device):
            missing = {{s for s in prot_sequences if s not in _ESM_SEQ_CACHE}}
            if missing:
                _ESM_SEQ_CACHE.update(_ORIG_GET_ESM(missing, device))
            return {{s: _ESM_SEQ_CACHE[s] for s in prot_sequences}}
        _esm_mod._get_esm_contexts_for_sequences = _cached_get_esm
except Exception:
    pass
"""


def select_chai_funnel_survivors(
    express_results : list[ValidationResult],
    top_k           : int = 8,
    *,
    target_pdb      : Path | None = None,
    cfg             : dict[str, Any] | None = None,
) -> list[ValidationResult]:
    """
    Sélectionne les Top-K survivants issus de la passe **Chai-1 Express** (1 sample, 60 pas)
    à promouvoir en **Chai-1 Haute Précision** (3 samples, 200 pas) :
      - Priorise les candidats géométriquement viables (métal intact + distance cible↔fluo
        avec marge souple ``+2.0 Å`` en Express) et ``pLDDT >= express_min_plddt`` (75.0),
      - Garantit la **diversité topologique** en prenant d'abord le meilleur variant de chaque
        squelette avant d'ajouter un 2e variant du même squelette.
    """
    if not express_results:
        return []
    k = max(1, min(int(top_k), len(express_results)))
    cfg_d = cfg or {}
    val_d = cfg_d.get("validation", cfg_d) or {}
    has_metal = bool(target_pdb and Path(target_pdb).is_file() and detect_target_metals(Path(target_pdb)))
    min_metal = int(val_d.get("min_metal_coord", 2))
    max_dist_express = float(val_d.get("max_target_reporter_dist_a", 10.5)) + 2.0
    min_plddt = float(cfg_d.get("express_min_plddt", 75.0))
    max_rmsd = float(cfg_d.get("express_max_rmsd", 5.0))

    def _rmsd_ok(v: ValidationResult) -> bool:
        try:
            r = float(v.rmsd)
            return math.isfinite(r) and r <= max_rmsd
        except (TypeError, ValueError):
            return False

    def _rank_key(v: ValidationResult) -> tuple[int, int, int, float, float]:
        viable = 1 if is_geometrically_viable_biosensor(
            v,
            has_metal_target=has_metal,
            min_metal_bonds=min_metal,
            max_target_reporter_dist_a=max_dist_express,
        ) else 0
        plddt_ok = 1 if float(v.plddt_mean or 0.0) >= min_plddt else 0
        rmsd_ok = 1 if _rmsd_ok(v) else 0
        return (viable, plddt_ok, rmsd_ok, float(v.composite_score or 0.0), float(v.plddt_mean or 0.0))

    # Filtrer les squelettes effondrés (pLDDT < express_min_plddt ou RMSD > express_max_rmsd)
    # avant promotion HQ, avec repli sûr uniquement si 0 candidat n'atteint ces bornes.
    solid_pool = [
        v for v in express_results
        if float(v.plddt_mean or 0.0) >= min_plddt and _rmsd_ok(v)
    ]
    if not solid_pool:
        solid_pool = [v for v in express_results if float(v.plddt_mean or 0.0) >= min_plddt]
    pool = solid_pool if solid_pool else list(express_results)
    k = max(1, min(int(top_k), len(pool)))

    ranked = sorted(pool, key=_rank_key, reverse=True)
    chosen: list[ValidationResult] = []
    seen_scaf: set[int] = set()
    # Passe 1 : 1 champion par squelette (diversité 3D maximale)
    for cand in ranked:
        sc_idx = cand.sequence.scaffold.index
        if sc_idx not in seen_scaf:
            chosen.append(cand)
            seen_scaf.add(sc_idx)
            if len(chosen) >= k:
                return chosen
    # Passe 2 : compléter jusqu'à top_k si moins de k squelettes distincts
    for cand in ranked:
        if cand not in chosen:
            chosen.append(cand)
            if len(chosen) >= k:
                break
    return chosen


def _run_chai1_batch(
    sequences   : list[DesignedSequence],
    ligand_file : Path,
    target_pdb  : Path,
    output_dir  : Path,
    model_dir   : str,
    use_cuda    : bool,
    cfg         : dict[str, Any],
    logger      : logging.Logger,
    stage_label : str = "Chai-1",
) -> dict[str, ValidationResult]:
    """
    Exécute l'inférence Chai-1 en une seule session persistante pour toutes
    les séquences. Le modèle (~5.6 Go) est chargé UNE SEULE FOIS en VRAM
    au lieu d'être rechargé pour chaque séquence.
    """
    fasta_dir = output_dir / "_chai_fastas"
    fasta_dir.mkdir(parents=True, exist_ok=True)
    ligand_smiles = _sdf_to_smiles(ligand_file, logger)

    from optobind_ai.modules.sequencing import motif_positions_from_contigs
    from optobind_ai.utils.config import DEFAULT_CONFIG

    contigs = cfg.get("contigs", DEFAULT_CONFIG["rfdiffusion"].get("contigs", ""))
    restraints_by_scaffold: dict[str, Path | None] = {}
    any_restraints = False

    target_metals = detect_target_metals(target_pdb)
    if target_metals:
        metal_names = ", ".join(f"{m['label']} ({m['smiles']})" for m in target_metals)
        logger.info("  ▸ Ions métalliques détectés pour Chai-1 : %s", metal_names)
    else:
        logger.info("  ▸ Aucun ion métallique dans la cible (repliement protéine + ligand seul)")

    tasks = []
    for seq in sequences:
        sc_name = seq.scaffold.name
        if sc_name not in restraints_by_scaffold:
            motif_pos = motif_positions_from_contigs(
                contigs,
                seq.scaffold.n_residues,
                logger,
                scaffold_pdb=seq.scaffold.pdb_path,
                target_pdb=target_pdb,
            )
            sc_restraints_path = fasta_dir / f"restraints_{sc_name}.csv"
            ok_r = _write_chai_restraints(
                sc_restraints_path,
                target_pdb,
                motif_positions=motif_pos,
                protein_seq=seq.sequence,
                has_organic_ligand=bool(ligand_smiles),
                ligand_smiles=ligand_smiles,
            )
            restraints_by_scaffold[sc_name] = sc_restraints_path if ok_r else None
            if ok_r:
                any_restraints = True

        restraint_p = restraints_by_scaffold[sc_name]
        fpath = fasta_dir / f"{seq.name}.fasta"
        _write_chai_fasta(fpath, seq.sequence, ligand_smiles, target_pdb=target_pdb)
        out_p = output_dir / seq.name
        tasks.append({
            "name": seq.name,
            "fasta": str(fpath.resolve()),
            "out": str(out_p.resolve()),
            "constraint": str(restraint_p.resolve()) if restraint_p else None,
        })

    if any_restraints:
        logger.info("  🔒 Contraintes de coordination métallique Chai-1 activées par squelette")

    import json as _json
    import queue as _queue
    import threading as _threading

    python_env_path = sys.executable
    max_seq_len = max((len(s.sequence) for s in sequences), default=100)
    recycles = int(cfg.get("num_trunk_recycles", 1))
    samples  = int(cfg.get("num_diffn_samples", 1))
    diffn_steps = max(30, int(cfg.get("num_diffn_timesteps", 200)))
    use_esm  = bool(cfg.get("use_esm_embeddings", True))

    n_workers = _detect_optimal_chai_workers(len(tasks), max_seq_len, use_cuda=use_cuda, cfg=cfg)
    shards = _shard_tasks_for_workers(tasks, n_workers)
    n_active = len(shards)

    prelude = _chai_vram_cache_prelude(max_seq_len)
    base_env = _resolve_chai_env()
    threads_per_w = max(1, (os.cpu_count() or 4) // max(1, n_active))
    base_env["OMP_NUM_THREADS"] = str(threads_per_w)
    base_env["MKL_NUM_THREADS"] = str(threads_per_w)

    def _build_worker_py(shard_tasks_file: Path, worker_tag: str) -> str:
        return f"""
try:
{textwrap.indent(prelude, "    ")}
except Exception as exc:
    print(f"CHAI1_INIT_FAIL: {worker_tag} {{exc}}", file=sys.stderr, flush=True)
    sys.exit(1)

with open('{shard_tasks_file.as_posix()}', 'r', encoding='utf-8') as f:
    task_list = json.load(f)

vram_mode = f"Direct VRAM + Cache Persistant ({{total_vram_gb:.0f}} Go)" if is_high_vram else "Low-Memory (<20 Go)"
print(f"CHAI1_SESSION_START: {worker_tag} — {{len(task_list)}} séquences [{{vram_mode}}]", flush=True)

for i, t in enumerate(task_list, 1):
    out_p = pathlib.Path(t['out'])
    fasta_p = pathlib.Path(t['fasta'])
    name = t['name']

    if out_p.exists():
        for item in out_p.iterdir():
            if item.is_dir():
                shutil.rmtree(item, ignore_errors=True)
            else:
                item.unlink(missing_ok=True)
    out_p.mkdir(parents=True, exist_ok=True)

    max_retries = 3
    for attempt in range(1, max_retries + 1):
        try:
            t0 = time.time()
            print(f"CHAI1_ITEM_START: {worker_tag} {{i}}/{{len(task_list)}}:{{name}}", flush=True)
            constraint_p = pathlib.Path(t['constraint']) if t.get('constraint') else None
            cands = run_inference(
                fasta_file=fasta_p,
                output_dir=out_p,
                device=chai_device,
                constraint_path=constraint_p if (constraint_p and constraint_p.exists()) else None,
                num_trunk_recycles={recycles},
                num_diffn_timesteps={diffn_steps},
                num_diffn_samples=min({samples}, int(t.get('samples', {samples}))),
                use_esm_embeddings={use_esm},
                low_memory=not is_high_vram,
            )
            try:
                if hasattr(cands, "pae") and cands.pae is not None:
                    import numpy as _np
                    pae_tensor = cands.pae.detach().cpu().numpy()
                    _np.save(out_p / "pae.npy", pae_tensor.astype(_np.float32))
            except Exception:
                pass
            try:
                del cands
                if not is_high_vram and torch.cuda.is_available():
                    torch.cuda.empty_cache()
            except Exception:
                pass
            elapsed = time.time() - t0
            print(f"CHAI1_ITEM_DONE: {worker_tag} {{i}}/{{len(task_list)}}:{{name}}:{{elapsed:.1f}}", flush=True)
            break
        except Exception as exc:
            err_str = str(exc)
            is_net_err = any(k in err_str.lower() for k in ("incompleteread", "connection", "timeout", "broken", "download", "http"))
            if attempt < max_retries and is_net_err:
                print(f"Tentative {{attempt}} interrompue (réseau). Reprise dans 5s...", file=sys.stderr, flush=True)
                time.sleep(5)
                continue
            print(f"CHAI1_ITEM_FAIL: {{name}} - {{exc}}", file=sys.stderr, flush=True)
            break

print("CHAI1_SESSION_DONE", flush=True)
sys.exit(0)
"""

    if n_active > 1:
        logger.info("  ⚡ [%s BATCH] Parallélisme GPU actif : %d workers VRAM persistants pour %d séquences (%d sample(s), %d pas)...", stage_label.upper(), n_active, len(tasks), samples, diffn_steps)
    else:
        logger.info("  [%s BATCH] Lancement de la session d'inférence persistante (%d sample(s), %d pas)...", stage_label.upper(), samples, diffn_steps)

    procs: list[subprocess.Popen] = []
    worker_logs: list[list[str]] = [[] for _ in range(n_active)]
    log_q: _queue.Queue = _queue.Queue()

    def _reader(w_i: int, p_obj: subprocess.Popen) -> None:
        if p_obj.stdout:
            for ln in iter(p_obj.stdout.readline, ""):
                worker_logs[w_i].append(ln)
                log_q.put((w_i, ln))
            p_obj.stdout.close()
        log_q.put((w_i, None))

    for w_i, shard in enumerate(shards):
        sf = fasta_dir / f"batch_tasks_w{w_i}.json"
        sf.write_text(_json.dumps(shard), encoding="utf-8")
        w_tag = f"W{w_i + 1}/{n_active}" if n_active > 1 else "W1"
        w_py = _build_worker_py(sf, w_tag)
        p = subprocess.Popen(
            [python_env_path, "-u", "-c", w_py],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
            env=base_env,
        )
        procs.append(p)
        _threading.Thread(target=_reader, args=(w_i, p), daemon=True).start()

    evaluated_results: dict[str, ValidationResult] = {}
    seq_map = {s.name: s for s in sequences}
    done_count = 0
    alive = n_active

    while alive > 0:
        _, line = log_q.get()
        if line is None:
            alive -= 1
            continue
        line_str = line.strip()

        if line_str.startswith("CHAI1_SESSION_START:"):
            total_s = line_str.split(":", 1)[1].strip()
            logger.info("  ⏳ Modèle Chai-1 prêt en VRAM — %s", total_s)

        elif line_str.startswith("CHAI1_ITEM_START:"):
            parts = line_str.split(":", 2)
            progress = parts[1].strip()
            item_name = parts[2].strip() if len(parts) > 2 else ""
            logger.info("     ▸ [Chai-1 %s] Repliement en cours de %s...", progress, item_name)

        elif line_str.startswith("CHAI1_ITEM_DONE:"):
            parts = line_str.split(":", 3)
            progress = parts[1].strip()
            item_name = parts[2].strip() if len(parts) > 2 else ""
            dur = parts[3].strip() if len(parts) > 3 else ""
            dur_str = f" ({dur}s)" if dur else ""
            done_count += 1

            seq_obj = seq_map.get(item_name)
            if seq_obj:
                res = _evaluate_single_prediction(
                    seq         = seq_obj,
                    out_dir     = output_dir / item_name,
                    target_pdb  = target_pdb,
                    ligand_file = ligand_file,
                    cfg         = cfg,
                    logger      = logger,
                )
                evaluated_results[item_name] = res
                status = "✓ PASS" if res.passed else "✗ FAIL"
                extra_diag = ""
                if not res.passed:
                    m_str = f"mRMSD={res.motif_rmsd:.2f} Å" if math.isfinite(float(res.motif_rmsd)) else ""
                    ml_str = f"Met-Lig={res.target_reporter_dist_a:.1f} Å" if res.target_reporter_dist_a is not None else ""
                    reasons_str = "; ".join(res.fail_reasons[:4]) if getattr(res, "fail_reasons", None) else ""
                    diag_parts = [p for p in (m_str, ml_str, reasons_str) if p]
                    if diag_parts:
                        extra_diag = f"  |  [{' | '.join(diag_parts)}]"
                logger.info(
                    "     ✓ [Chai-1 %d/%d | %s] %s replié%s → %s  |  pLDDT=%.1f  |  pTM=%.3f  |  ipTM=%.3f  |  PAE=%.1f Å  |  ΔSASA=%.0f Å²  |  RMSD=%.2f Å  |  clashes=%d%s",
                    done_count, len(tasks), progress, item_name, dur_str, status, res.plddt_mean, res.ptm, res.iptm, res.pae_inter, res.delta_sasa, res.rmsd, res.n_clashes, extra_diag,
                )
            else:
                logger.info("     ✓ [Chai-1 %d/%d | %s] %s replié%s !", done_count, len(tasks), progress, item_name, dur_str)

        elif "CHAI1_ITEM_FAIL:" in line_str or "CHAI1_INIT_FAIL:" in line_str:
            logger.warning("     ✗ %s", line_str)

        elif "Tentative" in line_str and "interrompue" in line_str:
            logger.warning("     ⚠️ %s", line_str)

    ret_codes = [p.wait() for p in procs]
    if any(rc != 0 for rc in ret_codes):
        tail_err = "".join(ln for wl in worker_logs for ln in wl[-15:])
        logger.warning("  [CHAI-1 BATCH] Un worker a rencontré une anomalie :\n%s", textwrap.indent(tail_err, "    "))
    else:
        logger.info("  ✓ [CHAI-1 BATCH] Repliement de toutes les structures terminé avec succès.")

    return evaluated_results


def _run_chai1(
    seq         : DesignedSequence,
    ligand_file : Path,
    target_pdb  : Path,
    output_dir  : Path,
    model_dir   : str,
    use_cuda    : bool,
    cfg         : dict[str, Any],
    logger      : logging.Logger,
) -> tuple[Path | None, list[float]]:
    """
    Lance Chai-1 via son API Python native run_inference() pour prédire
    le complexe ternaire (Protéine + DFHBI-1T + Zn²⁺).
    """
    # Chai-1 exige un répertoire de sortie STRICTEMENT vide.
    # On isole les fichiers FASTA d'entrée dans un sous-répertoire séparé.
    fasta_dir = output_dir / "_chai_fastas"
    fasta_dir.mkdir(parents=True, exist_ok=True)
    fasta_path = fasta_dir / f"{seq.name}.fasta"

    ligand_smiles = _sdf_to_smiles(ligand_file, logger)
    _write_chai_fasta(fasta_path, seq.sequence, ligand_smiles, target_pdb=target_pdb)

    from optobind_ai.modules.sequencing import motif_positions_from_contigs
    from optobind_ai.utils.config import DEFAULT_CONFIG
    contigs = cfg.get("contigs", DEFAULT_CONFIG["rfdiffusion"].get("contigs", ""))
    motif_pos = motif_positions_from_contigs(
        contigs,
        seq.scaffold.n_residues,
        logger,
        scaffold_pdb=seq.scaffold.pdb_path,
        target_pdb=target_pdb,
    )
    restraints_path = fasta_dir / f"restraints_{seq.scaffold.name}.csv"
    has_restraints = _write_chai_restraints(
        restraints_path,
        target_pdb,
        motif_positions=motif_pos,
        protein_seq=seq.sequence,
        has_organic_ligand=bool(ligand_smiles),
        ligand_smiles=ligand_smiles,
    )
    constraint_path_str = restraints_path.as_posix() if has_restraints else ""

    # Répertoire de sortie dédié et garanti vide pour Chai-1
    out_dir = output_dir / seq.name
    if out_dir.exists():
        import shutil
        shutil.rmtree(out_dir, ignore_errors=True)
    out_dir.mkdir(parents=True, exist_ok=True)

    python_env_path = sys.executable
    recycles = int(cfg.get("num_trunk_recycles", 1))
    samples  = int(cfg.get("num_diffn_samples", 1))
    use_esm  = bool(cfg.get("use_esm_embeddings", True))

    runner_py = f"""
import os
import sys
import time
import pathlib
import shutil

# Forcer le backend non interactif pour éviter le conflit matplotlib_inline sous Jupyter/Colab
os.environ["MPLBACKEND"] = "Agg"
os.environ["DISABLE_PANDERA_IMPORT_WARNING"] = "True"
os.environ.setdefault("PYTORCH_ALLOC_CONF", "expandable_segments:True")
os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
try:
    import matplotlib
    matplotlib.use("Agg")
except Exception:
    pass

try:
    import torch
    # Activer TensorFloat-32 et semi-précision pour une inférence VRAM ultra-rapide
    if torch.cuda.is_available():
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
        torch.backends.cudnn.benchmark = True
        try:
            torch.set_float32_matmul_precision("high")
        except Exception:
            pass
    is_high_vram = False
    if torch.cuda.is_available():
        vram_gb = torch.cuda.get_device_properties(0).total_memory / (1024**3)
        if vram_gb >= 30 or (vram_gb >= 20 and {len(seq.sequence)} <= 350):
            is_high_vram = True
    from chai_lab.chai1 import run_inference
except Exception as exc:
    print(f"CHAI1_FAIL: {{exc}}", file=sys.stderr)
    sys.exit(1)

out_p = pathlib.Path('{out_dir.as_posix()}')
fasta_p = pathlib.Path('{fasta_path.as_posix()}')
constraint_p = pathlib.Path('{constraint_path_str}') if '{constraint_path_str}' else None

max_retries = 3
for attempt in range(1, max_retries + 1):
    try:
        # Chai-1 exige un répertoire strictement vide à chaque tentative
        if out_p.exists():
            for item in out_p.iterdir():
                if item.is_dir():
                    shutil.rmtree(item, ignore_errors=True)
                else:
                    item.unlink(missing_ok=True)

        cands = run_inference(
            fasta_file=fasta_p,
            output_dir=out_p,
            device=torch.device("cuda:0") if torch.cuda.is_available() else torch.device("cpu"),
            constraint_path=constraint_p if (constraint_p and constraint_p.exists()) else None,
            num_trunk_recycles={recycles},
            num_diffn_samples={samples},
            use_esm_embeddings={use_esm},
            low_memory=not is_high_vram,
        )
        try:
            if hasattr(cands, "pae") and cands.pae is not None:
                import numpy as _np
                pae_tensor = cands.pae.detach().cpu().numpy()
                _np.save(out_p / "pae.npy", pae_tensor.astype(_np.float32))
        except Exception:
            pass
        print("CHAI1_DONE")
        sys.exit(0)
    except Exception as exc:
        err_str = str(exc)
        is_net_err = any(k in err_str.lower() for k in ("incompleteread", "connection", "timeout", "broken", "download", "http"))
        if attempt < max_retries and is_net_err:
            print(f"Tentative {{attempt}} interrompue (réseau : {{exc}}). Reprise dans 5s...", file=sys.stderr)
            time.sleep(5)
            continue
        print(f"CHAI1_FAIL: {{exc}}", file=sys.stderr)
        sys.exit(1)
"""

    env = _resolve_chai_env()

    cmd = [python_env_path, "-u", "-c", runner_py]

    # Si la prédiction existe déjà (générée par _run_chai1_batch), on évite de réexécuter
    cif_file = _find_prediction_file(out_dir, ["*.cif"])
    pdb_file = _find_prediction_file(out_dir, ["pred.pdb", "*.pdb"])
    if not cif_file and not pdb_file:
        logger.debug("  [CHAI-1] Inférence unitaire pour %s...", seq.name)
        result = subprocess.run(cmd, capture_output=True, text=True, check=False, env=env)
        if result.returncode != 0:
            logger.warning("[CHAI-1] Non disponible ou a échoué :\n%s", textwrap.indent(result.stderr, "    "))
            return None, []
    else:
        logger.debug("  [CHAI-1] Prédiction déjà disponible via la session batch pour %s", seq.name)

    # ── Sélection du meilleur modèle Chai-1 et conversion mmCIF → PDB ─────────
    best_idx = _select_best_chai_model_idx(out_dir)
    cif_file = _find_prediction_file(out_dir, [f"pred.model_idx_{best_idx}.cif", "*.cif"])
    if cif_file:
        try:
            import gemmi
            doc = gemmi.cif.read_file(str(cif_file))
            st = gemmi.make_structure_from_block(doc.sole_block())
            pdb_out = out_dir / "pred.pdb"
            st.write_minimal_pdb(str(pdb_out))
            ensure_metal_coordination_conect(pdb_out, target_pdb=target_pdb)
        except Exception as exc:
            logger.debug("[GEMMI] Conversion CIF vers PDB : %s", exc)

    pred_pdb = _find_prediction_file(out_dir, ["pred.pdb", "*.pdb", f"pred.model_idx_{best_idx}.cif", "*.cif"])
    if pred_pdb and pred_pdb.suffix.lower() == ".pdb":
        ensure_metal_coordination_conect(pred_pdb, target_pdb=target_pdb)
    plddt    = _parse_chai_plddt(out_dir, logger)
    return pred_pdb, plddt


# ──────────────────────────────────────────────────────────────────────────────
# Backend ESMFold
# ──────────────────────────────────────────────────────────────────────────────

def _run_esmfold(
    seq      : DesignedSequence,
    output_dir: Path,
    use_cuda  : bool,
    logger    : logging.Logger,
) -> tuple[Path | None, list[float]]:
    """Replie la séquence avec ESMFold (Meta, 2022). Ligand non inclus."""
    out_dir = output_dir / seq.name
    out_dir.mkdir(parents=True, exist_ok=True)
    predicted_pdb = out_dir / "esmfold_pred.pdb"

    cmd = [
        sys.executable, "-c",
        f"""
import esm, torch
model = esm.pretrained.esmfold_v1()
model = model.eval()
{'model = model.cuda()' if use_cuda else ''}
with torch.no_grad():
    output = model.infer_pdb('{seq.sequence}')
with open('{predicted_pdb}', 'w') as f:
    f.write(output)
print('ESMFold done.')
""",
    ]
    logger.debug("  [ESMFold] inférence pour %s", seq.name)
    result = subprocess.run(cmd, capture_output=True, text=True, check=False)

    if result.returncode != 0:
        logger.error("[ESMFold] Erreur :\n%s", textwrap.indent(result.stderr, "    "))
        return None, []

    plddt = _parse_plddt_from_pdb(predicted_pdb, logger)
    return predicted_pdb, plddt


# ──────────────────────────────────────────────────────────────────────────────
# Backend AlphaFold 3
# ──────────────────────────────────────────────────────────────────────────────

def _run_alphafold3(
    seq         : DesignedSequence,
    ligand_file : Path,
    target_pdb  : Path,
    output_dir  : Path,
    model_dir   : str,
    use_cuda    : bool,
    cfg         : dict[str, Any],
    logger      : logging.Logger,
) -> tuple[Path | None, list[float]]:
    """
    Interface AlphaFold 3 via son script d'inférence officiel.

    AlphaFold 3 accepte un JSON de description du complexe (chaînes protéiques,
    ligands SMILES/CCD, ions métalliques).

    Ref : Abramson et al., Nature 2024, https://github.com/google-deepmind/alphafold3
    """
    import json as _json

    out_dir = output_dir / seq.name
    out_dir.mkdir(parents=True, exist_ok=True)

    ligand_smiles = _sdf_to_smiles(ligand_file, logger)

    # JSON d'entrée AlphaFold 3 (ions métalliques détectés dynamiquement)
    af3_sequences: list[dict[str, Any]] = [
        {"protein": {"id": "A", "sequence": seq.sequence}},
    ]
    next_chain_ord = ord("B")
    if ligand_smiles:
        af3_sequences.append({"ligand": {"id": chr(next_chain_ord), "smiles": ligand_smiles}})
        next_chain_ord += 1
    for m in detect_target_metals(target_pdb):
        af3_sequences.append({"ion": {"id": chr(next_chain_ord), "ion": m["element"]}})
        next_chain_ord += 1

    af3_input = {
        "name"     : seq.name,
        "sequences": af3_sequences,
        "modelSeeds": [42],
    }
    input_json = out_dir / "af3_input.json"
    input_json.write_text(_json.dumps(af3_input, indent=2), encoding="utf-8")

    cmd = [
        sys.executable, "alphafold3/run_alphafold.py",
        "--input_json",  str(input_json),
        "--output_dir",  str(out_dir),
        "--model_dir",   model_dir or "weights/alphafold3/",
    ]
    logger.debug("  [AF3] %s", " ".join(cmd))
    result = subprocess.run(cmd, capture_output=True, text=True, check=False)

    if result.returncode != 0:
        logger.error("[AF3] Erreur :\n%s", textwrap.indent(result.stderr, "    "))
        return None, []

    pred_pdb = _find_prediction_file(out_dir, ["*_model.cif", "*_model.pdb"])
    plddt    = _parse_plddt_from_pdb(pred_pdb, logger) if pred_pdb else []
    return pred_pdb, plddt


# ──────────────────────────────────────────────────────────────────────────────
# Métriques de validation
# ──────────────────────────────────────────────────────────────────────────────

def _compute_rmsd(
    reference_pdb  : Path,
    predicted_pdb  : Path | None,
    logger         : logging.Logger,
    residue_indices: list[int] | None = None,
) -> float:
    """
    Calcule le RMSD Cα entre le squelette de référence (RFdiffusion)
    et la structure prédite (AlphaFold / Chai-1).

    Si ``residue_indices`` est spécifié, calcule le RMSD exclusivement sur
    les résidus du motif fonctionnel (Motif RMSD).
    """
    if predicted_pdb is None or not predicted_pdb.exists():
        return float("inf")

    try:
        import numpy as np

        # Si le fichier prédit est un mmCIF (.cif), s'assurer d'avoir sa version PDB convertie
        if predicted_pdb.suffix.lower() in (".cif", ".mmcif"):
            pdb_conv = predicted_pdb.parent / "pred.pdb"
            if not pdb_conv.exists():
                try:
                    import gemmi
                    doc = gemmi.cif.read_file(str(predicted_pdb))
                    st = gemmi.make_structure_from_block(doc.sole_block())
                    st.write_minimal_pdb(str(pdb_conv))
                    predicted_pdb = pdb_conv
                except Exception:
                    pass
            else:
                predicted_pdb = pdb_conv

        target_res = set(residue_indices) if residue_indices else None

        def _get_ca(p: Path) -> np.ndarray:
            coords = []
            with p.open("r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    if line.startswith("ATOM") and line[12:16].strip() == "CA":
                        try:
                            if target_res is not None:
                                r_id = int(line[22:26].strip())
                                if r_id not in target_res:
                                    continue
                            coords.append([float(line[30:38]), float(line[38:46]), float(line[46:54])])
                        except (ValueError, IndexError):
                            pass
            return np.array(coords, dtype=np.float64)

        ref_coords = _get_ca(reference_pdb)
        pred_coords = _get_ca(predicted_pdb)

        n = min(len(ref_coords), len(pred_coords))
        if n == 0:
            return 0.0 if target_res is not None else float("inf")

        P = ref_coords[:n]
        Q = pred_coords[:n]

        # Centrage
        P_cent = P - P.mean(axis=0)
        Q_cent = Q - Q.mean(axis=0)

        # Matrice de covariance & SVD
        H = P_cent.T @ Q_cent
        U, S, Vt = np.linalg.svd(H)
        d = np.sign(np.linalg.det(Vt.T @ U.T))
        R = Vt.T @ np.diag([1.0, 1.0, d]) @ U.T

        # Superposition et RMSD
        diff = (P_cent @ R.T) - Q_cent
        rms = np.sqrt(np.mean(np.sum(diff**2, axis=-1)))
        return round(float(rms), 4)

    except Exception as exc:
        logger.warning("[RMSD] Erreur de calcul : %s", exc)
        return float("inf")


def _load_structure(pdb_path: Path | str | None) -> Any:
    """Charge et retourne l'objet Structure Biopython d'un fichier PDB/CIF en mémoire unique."""
    if pdb_path is None:
        return None
    p = Path(pdb_path)
    if not p.is_file():
        return None
    try:
        from Bio.PDB import PDBParser, MMCIFParser
        is_cif = p.suffix.lower() in [".cif", ".mmcif"]
        parser = MMCIFParser(QUIET=True) if is_cif else PDBParser(QUIET=True)
        return parser.get_structure("complex", str(p))
    except Exception:
        return None


def _count_clashes(
    pdb_path   : Path | None,
    vdw_cutoff : float,
    logger     : logging.Logger,
) -> int:
    """
    Détecte les clashes stériques entre atomes non liés via cKDTree O(N log N).
    Tolérant aux formats de colonnes PDB non standards (ligands, ions).
    """
    if pdb_path is None or not pdb_path.exists():
        return 0

    VDW_RADII: dict[str, float] = {
        "H": 1.20, "C": 1.70, "N": 1.55, "O": 1.52,
        "S": 1.80, "P": 1.80, "F": 1.47,
        **{sym: float(spec["vdw"]) for sym, spec in METAL_ION_SPECS.items()},
    }
    DEFAULT_RADIUS = 1.70

    try:
        import numpy as np

        coords = []
        radii = []
        residues = []
        chains = []
        atom_names = []
        res_names = []
        elements = []

        with pdb_path.open("r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                if line.startswith(("ATOM", "HETATM")):
                    try:
                        x = float(line[30:38])
                        y = float(line[38:46])
                        z = float(line[46:54])
                        elem = line[76:78].strip().upper() if len(line) >= 78 and line[76:78].strip() else line[12:14].strip().upper()
                        elem = "".join(c for c in elem if c.isalpha())
                        ch = line[21]
                        r_seq = line[22:26].strip()
                        aname = line[12:16].strip().upper()
                        rname = line[17:20].strip().upper()

                        coords.append([x, y, z])
                        radii.append(VDW_RADII.get(elem, DEFAULT_RADIUS))
                        chains.append(ch)
                        residues.append(r_seq)
                        atom_names.append(aname)
                        res_names.append(rname)
                        elements.append(elem)
                    except (ValueError, IndexError):
                        pass

        if len(coords) < 2:
            return 0

        coords_arr = np.array(coords, dtype=np.float32)
        radii_arr  = np.array(radii, dtype=np.float32)

        metals = ALL_METAL_SYMBOLS
        clash_count = 0

        # Optimisation haute performance O(N log N) via SciPy cKDTree
        try:
            from scipy.spatial import cKDTree
            tree = cKDTree(coords_arr)
            max_search_r = float(vdw_cutoff * 2.0 * float(np.max(radii_arr)))
            candidate_pairs = tree.query_pairs(r=max_search_r, output_type="ndarray")

            for i, j in candidate_pairs:
                ch_i, ch_j = chains[i], chains[j]
                res_i, res_j = residues[i], residues[j]
                try:
                    if ch_i == ch_j and abs(int(res_i) - int(res_j)) <= 1:
                        continue
                except ValueError:
                    if ch_i == ch_j and res_i == res_j:
                        continue

                d = float(np.linalg.norm(coords_arr[i] - coords_arr[j]))
                thresh = float(vdw_cutoff * (radii_arr[i] + radii_arr[j]))
                if d >= thresh:
                    continue

                # Exclure les ponts disulfures légitimes (CYS SG - CYS SG entre 1.8 et 2.5 Å)
                if (atom_names[i] == "SG" and atom_names[j] == "SG"
                        and res_names[i] == "CYS" and res_names[j] == "CYS"
                        and 1.8 <= d <= 2.5):
                    continue

                # Exclure la coordination métallique légitime (tout métal - S/N/O jusqu'à son rayon de coordination)
                elem_i, elem_j = elements[i], elements[j]
                if elem_i in metals or elem_j in metals:
                    m_sym = elem_i if elem_i in metals else elem_j
                    coord_elem = elem_j if elem_i in metals else elem_i
                    max_coord = float(METAL_ION_SPECS.get(m_sym, {}).get("cutoff", 2.95))
                    if coord_elem in {"S", "N", "O"} and 1.7 <= d <= max_coord:
                        continue

                clash_count += 1

            return clash_count

        except Exception:
            # Fallback boucle vectorisée si cKDTree échoue
            n = len(coords_arr)
            for i in range(n):
                ch_i = chains[i]
                res_i = residues[i]
                dists = np.linalg.norm(coords_arr[i+1:] - coords_arr[i], axis=1)
                thresholds = vdw_cutoff * (radii_arr[i] + radii_arr[i+1:])
                clash_indices = np.where(dists < thresholds)[0]
                for idx in clash_indices:
                    j = i + 1 + idx
                    ch_j = chains[j]
                    res_j = residues[j]
                    try:
                        if ch_i == ch_j and abs(int(res_i) - int(res_j)) <= 1:
                            continue
                    except ValueError:
                        if ch_i == ch_j and res_i == res_j:
                            continue

                    d = float(dists[idx])
                    if (atom_names[i] == "SG" and atom_names[j] == "SG"
                            and res_names[i] == "CYS" and res_names[j] == "CYS"
                            and 1.8 <= d <= 2.5):
                        continue

                    elem_i, elem_j = elements[i], elements[j]
                    if elem_i in metals or elem_j in metals:
                        m_sym = elem_i if elem_i in metals else elem_j
                        coord_elem = elem_j if elem_i in metals else elem_i
                        max_coord = float(METAL_ION_SPECS.get(m_sym, {}).get("cutoff", 2.95))
                        if coord_elem in {"S", "N", "O"} and 1.7 <= d <= max_coord:
                            continue

                    clash_count += 1

            return clash_count

    except Exception as exc:
        logger.warning("[CLASH] Erreur de calcul : %s", exc)
        return 0


def _find_3d_pocket_residue_indices(
    pdb_path: Path | None,
    motif_positions: list[int] | None = None,
    cutoff: float = 6.0,
) -> list[int]:
    """
    Identifie les indices 1-based des résidus protéiques formant la poche 3D réelle
    (à moins de ``cutoff`` Å d'un atome ligand/métal), combinés aux résidus du motif.
    """
    base = set(motif_positions or [])
    if pdb_path is None or not pdb_path.exists():
        return sorted(base)

    try:
        import numpy as np
        std_aa = {
            "ALA", "ARG", "ASN", "ASP", "CYS", "GLN", "GLU", "GLY", "HIS", "ILE",
            "LEU", "LYS", "MET", "PHE", "PRO", "SER", "THR", "TRP", "TYR", "VAL",
        }
        prot_res_idx: dict[tuple[str, int], int] = {}
        prot_atoms: list[tuple[int, list[float]]] = []
        het_coords: list[list[float]] = []

        with pdb_path.open("r", encoding="utf-8", errors="ignore") as fh:
            for line in fh:
                if not line.startswith(("ATOM  ", "HETATM")):
                    continue
                if len(line) < 54:
                    continue
                rname = line[17:20].strip().upper()
                ch = line[21]
                try:
                    rseq = int(line[22:26].strip())
                    xyz = [float(line[30:38]), float(line[38:46]), float(line[46:54])]
                except ValueError:
                    continue
                if rname in std_aa:
                    key = (ch, rseq)
                    idx_1 = prot_res_idx.get(key)
                    if idx_1 is None:
                        idx_1 = len(prot_res_idx) + 1
                        prot_res_idx[key] = idx_1
                    prot_atoms.append((idx_1, xyz))
                elif rname not in {"HOH", "WAT"}:
                    het_coords.append(xyz)

        if prot_atoms and het_coords:
            from scipy.spatial import cKDTree
            p_arr = np.array([x[1] for x in prot_atoms], dtype=np.float32)
            h_arr = np.array(het_coords, dtype=np.float32)
            hits = cKDTree(p_arr).query_ball_tree(cKDTree(h_arr), r=cutoff)
            for a_i, h_list in enumerate(hits):
                if h_list:
                    base.add(prot_atoms[a_i][0])
    except Exception:
        pass
    return sorted(base)


def _compute_sasa(
    pdb_path: Path | None = None,
    logger: logging.Logger | None = None,
    structure: Any = None,
) -> tuple[float, float, float]:
    """Wrapper rétrocompatible retournant (sasa_totale, delta_sasa, hydrophobic_sasa_pct)."""
    sasa, dsasa, hydro, _ = _compute_sasa_and_burial(pdb_path, logger, structure=structure)
    return sasa, dsasa, hydro


def _compute_sasa_and_burial(
    pdb_path: Path | None = None,
    logger: logging.Logger | None = None,
    structure: Any = None,
) -> tuple[float, float, float, float]:
    """
    Calcule en passe unique :
      1. SASA totale du complexe (Å²).
      2. ΔSASA d'interface (Å²), y compris pour les monomères liés à un HETATM.
      3. % de surface protéique hydrophobe (V, L, I, F, W, M).
      4. % d'enfouissement du ligand dans la poche (ligand_burial_pct, 0–100%).
    """
    if structure is None:
        if pdb_path is None or not pdb_path.exists():
            return 0.0, 0.0, 0.0, 0.0

        try:
            from Bio.PDB import PDBParser, MMCIFParser
            if pdb_path.suffix.lower() in (".cif", ".mmcif"):
                parser = MMCIFParser(QUIET=True)
            else:
                parser = PDBParser(QUIET=True)
            structure = parser.get_structure("complex", str(pdb_path))
        except Exception as exc:
            if logger:
                logger.debug("[SASA] Erreur parsing structure : %s", exc)
            return 0.0, 0.0, 0.0, 0.0

    if structure is None or len(structure) == 0:
        return 0.0, 0.0, 0.0, 0.0

    try:
        from Bio.PDB import Chain, Model, ShrakeRupley, Structure

        model = structure[0]
        # Passe unique niveau atome + agrégation résidu : alimente SASA, burial, CYS et BUNS en 1 seul appel
        ensure_atom_and_residue_sasa(structure)
        sr = ShrakeRupley()
        total_sasa = round(float(sum(r.sasa for r in structure.get_residues() if hasattr(r, "sasa"))), 1)

        std_aa = {
            "ALA", "ARG", "ASN", "ASP", "CYS", "GLN", "GLU", "GLY", "HIS", "ILE",
            "LEU", "LYS", "MET", "PHE", "PRO", "SER", "THR", "TRP", "TYR", "VAL",
        }
        hydro_aa = {"VAL", "LEU", "ILE", "PHE", "TRP", "MET"}
        prot_res = [r for r in model.get_residues() if r.resname.upper() in std_aa]
        het_res = [r for r in model.get_residues() if r.resname.upper() not in std_aa and r.resname.upper() not in {"HOH", "WAT"}]

        prot_sasa = sum(r.sasa for r in prot_res if hasattr(r, "sasa"))
        hydro_sasa = sum(r.sasa for r in prot_res if r.resname.upper() in hydro_aa and hasattr(r, "sasa"))
        hydro_pct = round(float(hydro_sasa / prot_sasa * 100.0), 1) if prot_sasa > 0 else 0.0

        # Calcul de l'enfouissement du ligand (SASA ligand lié vs ligand isolé)
        ligand_burial_pct = 0.0
        if het_res:
            bound_lig_sasa = float(sum(r.sasa for r in het_res if hasattr(r, "sasa")))
            s_lig = Structure.Structure("lig_iso")
            m_lig = Model.Model(0)
            c_lig = Chain.Chain("L")
            s_lig.add(m_lig)
            m_lig.add(c_lig)
            for idx_r, hr in enumerate(het_res, 1):
                rc = hr.copy()
                rc.id = (hr.id[0], idx_r, " ")
                c_lig.add(rc)
            sr.compute(s_lig, level="R")
            iso_lig_sasa = float(sum(r.sasa for r in s_lig.get_residues() if hasattr(r, "sasa")))
            if iso_lig_sasa > 1e-3:
                ligand_burial_pct = round(max(0.0, min(100.0, (1.0 - bound_lig_sasa / iso_lig_sasa) * 100.0)), 1)

        chains = list(model.get_chains())
        if len(chains) <= 1:
            if not het_res or not prot_res:
                return total_sasa, 0.0, hydro_pct, ligand_burial_pct
            # Monomère avec ligand(s) HETATM dans la même chaîne : séparer protéine et ligand
            s_p = Structure.Structure("prot_iso")
            m_p = Model.Model(0)
            c_p = Chain.Chain("P")
            s_p.add(m_p)
            m_p.add(c_p)
            for idx_r, pr in enumerate(prot_res, 1):
                rc = pr.copy()
                rc.id = (" ", idx_r, " ")
                c_p.add(rc)
            sr.compute(s_p, level="R")
            iso_prot_sasa = float(sum(r.sasa for r in s_p.get_residues() if hasattr(r, "sasa")))
            delta_sasa = max(0.0, round(float(iso_prot_sasa + iso_lig_sasa - total_sasa), 1))
            return total_sasa, delta_sasa, hydro_pct, ligand_burial_pct

        # Multi-chaînes : ΔSASA = Σ SASA(chaîne) - SASA(complexe)
        sum_isolated = 0.0
        for ch in chains:
            s_isolated = Structure.Structure(ch.id)
            m_isolated = Model.Model(0)
            s_isolated.add(m_isolated)
            m_isolated.add(ch.copy())
            sr.compute(s_isolated, level="R")
            sum_isolated += sum(r.sasa for r in s_isolated.get_residues() if hasattr(r, "sasa"))

        delta_sasa = max(0.0, round(float(sum_isolated - total_sasa), 1))
        return total_sasa, delta_sasa, hydro_pct, ligand_burial_pct

    except ImportError:
        if logger:
            logger.debug("[SASA] Biopython non disponible pour le calcul de SASA.")
        return 0.0, 0.0, 0.0, 0.0
    except Exception as exc:
        if logger:
            logger.debug("[SASA] Erreur calcul SASA : %s", exc)
        return 0.0, 0.0, 0.0, 0.0


# ──────────────────────────────────────────────────────────────────────────────
# Parsers auxiliaires
# ──────────────────────────────────────────────────────────────────────────────

def _parse_plddt_from_pdb(pdb_path: Path | None, logger: logging.Logger) -> list[float]:
    """
    Lit les scores pLDDT depuis le champ B-factor d'un PDB AlphaFold.
    Un résidu = moyenne des B-factors de ses atomes.
    """
    if pdb_path is None or not pdb_path.exists():
        return []
    try:
        residues: dict[tuple, list[float]] = {}
        with pdb_path.open("r", encoding="utf-8") as fh:
            for line in fh:
                if not line.startswith("ATOM"):
                    continue
                chain   = line[21]
                try:
                    res_seq = int(line[22:26].strip())
                except ValueError:
                    res_seq = line[22:26].strip()
                bfactor = float(line[60:66].strip())
                key = (chain, res_seq)
                residues.setdefault(key, []).append(bfactor)
        return [sum(v) / len(v) for v in residues.values()]
    except Exception as exc:
        logger.warning("[pLDDT] Erreur de parsing : %s", exc)
        return []


def _select_best_chai_model_idx(out_dir: Path) -> int:
    """
    Sélectionne l'indice de modèle Chai-1 (`model_idx_X`) maximisant `aggregate_score`
    (ou `0.8 * iptm + 0.2 * ptm` en repli). Retourne 0 si indisponible.
    """
    import re as _re
    best_idx = 0
    best_val = -1.0
    for npz_path in sorted(out_dir.glob("scores.model_idx_*.npz")):
        m = _re.search(r"model_idx_(\d+)", npz_path.name)
        if not m:
            continue
        idx = int(m.group(1))
        try:
            import numpy as _np
            npz_data = _np.load(npz_path)
            if "aggregate_score" in npz_data:
                val = float(npz_data["aggregate_score"].flatten()[0])
            else:
                ptm = float(npz_data["ptm"].flatten()[0]) if "ptm" in npz_data else 0.0
                iptm = float(npz_data["iptm"].flatten()[0]) if "iptm" in npz_data else 0.0
                val = 0.8 * iptm + 0.2 * ptm
            if val > best_val:
                best_val = val
                best_idx = idx
        except Exception:
            continue
    return best_idx


def _parse_chai_plddt(out_dir: Path, logger: logging.Logger) -> list[float]:
    """Lit les scores pLDDT depuis les fichiers JSON, NPZ ou PDB/CIF de Chai-1."""
    import json as _json
    best_idx = _select_best_chai_model_idx(out_dir)

    # 1. Vérifier si scores.json existe (généré par notre runner Chai-1)
    for fname in [f"scores.model_idx_{best_idx}.json", "scores.json", "scores.model_idx_0.json"]:
        score_file = out_dir / fname
        if score_file.exists():
            try:
                data = _json.loads(score_file.read_text(encoding="utf-8"))
                vals = [float(v) for v in data.get("per_residue_plddt", [])]
                if vals:
                    return vals
            except Exception as exc:
                logger.warning("[CHAI pLDDT JSON] %s", exc)

    # 2. Vérifier les fichiers NPZ de Chai-1 (priorité au meilleur model_idx)
    npz_candidates = [out_dir / f"scores.model_idx_{best_idx}.npz"] + sorted(out_dir.glob("scores*.npz"))
    seen_npz: set[Path] = set()
    for npz_path in npz_candidates:
        if not npz_path.exists() or npz_path in seen_npz:
            continue
        seen_npz.add(npz_path)
        try:
            import numpy as _np
            npz_data = _np.load(npz_path)
            for k in ("per_residue_plddt", "plddt", "lddt"):
                if k in npz_data:
                    arr = npz_data[k].flatten()
                    if arr.max() <= 1.0:
                        arr = arr * 100.0
                    return [round(float(x), 2) for x in arr]
        except Exception as exc:
            logger.warning("[CHAI pLDDT NPZ] %s", exc)

    # 3. Fallback : lire depuis le PDB (déjà converti depuis le meilleur CIF)
    pred_pdb = _find_prediction_file(out_dir, ["pred.pdb", f"pred.model_idx_{best_idx}.pdb", "*.pdb"])
    if pred_pdb:
        vals = _parse_plddt_from_pdb(pred_pdb, logger)
        if vals:
            return vals

    # 4. Si seul le CIF est présent, le convertir via gemmi puis lire les B-factors
    cif_file = _find_prediction_file(out_dir, [f"pred.model_idx_{best_idx}.cif", "*.cif"])
    if cif_file:
        try:
            import gemmi
            doc = gemmi.cif.read_file(str(cif_file))
            st = gemmi.make_structure_from_block(doc.sole_block())
            pdb_out = out_dir / "pred.pdb"
            st.write_minimal_pdb(str(pdb_out))
            return _parse_plddt_from_pdb(pdb_out, logger)
        except Exception:
            pass

    return []


def _parse_chai_tm_scores(out_dir: Path, logger: logging.Logger) -> tuple[float, float]:
    """Lit les métriques pTM et ipTM générées par Chai-1 (fichiers NPZ ou JSON)."""
    best_idx = _select_best_chai_model_idx(out_dir)
    ptm, iptm = 0.0, 0.0
    npz_candidates = [out_dir / f"scores.model_idx_{best_idx}.npz"] + sorted(out_dir.glob("scores*.npz"))
    seen: set[Path] = set()
    for npz_path in npz_candidates:
        if not npz_path.exists() or npz_path in seen:
            continue
        seen.add(npz_path)
        try:
            import numpy as _np
            npz_data = _np.load(npz_path)
            if "ptm" in npz_data:
                arr = npz_data["ptm"].flatten()
                if len(arr) > 0:
                    ptm = round(float(arr[0]), 4)
            if "iptm" in npz_data:
                arr = npz_data["iptm"].flatten()
                if len(arr) > 0:
                    iptm = round(float(arr[0]), 4)
            if ptm > 0 or iptm > 0:
                return ptm, iptm
        except Exception as exc:
            logger.debug("[CHAI TM NPZ] %s: %s", npz_path.name, exc)
    return ptm, iptm


def _parse_chai_pae(
    out_dir: Path,
    prot_len: int,
    logger: logging.Logger | None = None,
) -> tuple[float, float]:
    """
    Extrait les métriques PAE (Predicted Aligned Error) depuis pae.npy.

    Returns
    -------
    tuple[float, float]
        (pae_global_moyen_Å, pae_inter_domaines_ou_inter_chaines_Å)
    """
    best_idx = _select_best_chai_model_idx(out_dir)
    pae_file = out_dir / "pae.npy"
    if not pae_file.exists():
        candidates = list(out_dir.glob("pae*.npy"))
        if candidates:
            pae_file = candidates[0]

    if pae_file.exists():
        try:
            import numpy as _np
            pae_mat = _np.load(pae_file)
            if pae_mat.ndim == 3:
                sel = best_idx if best_idx < pae_mat.shape[0] else 0
                pae_mat = pae_mat[sel]

            pae_mean = round(float(pae_mat.mean()), 2)
            n_tokens = pae_mat.shape[0]

            # Si le complexe comporte un ligand ou un partenaire (N > prot_len)
            if 0 < prot_len < n_tokens:
                block_a = pae_mat[:prot_len, prot_len:]
                block_b = pae_mat[prot_len:, :prot_len]
                pae_inter = round(float((block_a.mean() + block_b.mean()) / 2.0), 2)
            elif n_tokens > 10:
                # Monomère pur : évaluer l'orientation relative entre la moitié N-ter et C-ter
                half = n_tokens // 2
                block_a = pae_mat[:half, half:]
                block_b = pae_mat[half:, :half]
                pae_inter = round(float((block_a.mean() + block_b.mean()) / 2.0), 2)
            else:
                pae_inter = pae_mean

            return pae_mean, pae_inter
        except Exception as exc:
            if logger:
                logger.debug("[PAE] Erreur lecture matrice PAE : %s", exc)

    return 0.0, 0.0


def _sdf_to_smiles(ligand_file: Path, logger: logging.Logger) -> str:
    """
    Convertit un SDF en SMILES via RDKit (si disponible),
    ou retourne le SMILES hardcodé du DFHBI-1T comme fallback.
    """
    # SMILES exact du DFHBI-1T (PubChem CID 101889712)
    DFHBI1T_SMILES = "CC1=N/C(=C\\C2=CC(=C(C(=C2)F)O)F)/C(=O)N1CC(F)(F)F"

    if ligand_file.suffix.lower() == ".sdf":
        try:
            from rdkit import Chem
            mol = Chem.MolFromMolFile(str(ligand_file))
            if mol:
                return Chem.MolToSmiles(mol)
        except ImportError:
            logger.warning("[SDF→SMILES] RDKit non disponible. Utilisation du SMILES DFHBI-1T.")
        except Exception as exc:
            logger.warning("[SDF→SMILES] Erreur : %s", exc)

    return DFHBI1T_SMILES


def _resolve_active_reporter_smiles(
    mode: str | None,
    ligand_smiles: str,
    reporter_sdf: Path | None,
    target_lig_smiles: str = "",
    logger: logging.Logger | None = None,
) -> str:
    """
    Résout le SMILES du fluorophore rapporteur actif en respectant toujours
    le ``ligand_file`` choisi par l'utilisateur pour le run courant (prioritaire
    sur un ``REMARK OPTOBIND REPORTER_SDF`` potentiellement obsolète gravé dans
    l'en-tête du PDB cible).

    En mode ``ligand_pocket``, si ``ligand_smiles`` est identique au ligand cible
    (ex. config pointant vers le SDF cible), on se replie sur ``reporter_sdf``.
    """
    _log = logger or logging.getLogger("optobind")
    active = (ligand_smiles or "").strip()
    tgt = (target_lig_smiles or "").strip()
    if active:
        if mode != "ligand_pocket" or not tgt or active != tgt:
            return active
    if reporter_sdf and reporter_sdf.is_file():
        return _sdf_to_smiles(reporter_sdf, _log)
    return active


def _write_chai_fasta(
    fasta_path: Path,
    protein_seq: str,
    ligand_smiles: str,
    target_pdb: Path | str | None = None,
) -> None:
    """
    Écrit le fichier FASTA multi-entité au format Chai-1 en gérant dynamiquement :
      - Tout ion métallique présent dans ``target_pdb`` (Ca2+, Mg2+, Zn2+, Fe2+, ...).
      - Le mode **Biosenseur** sur ``ligand_pocket`` (complexe ternaire Protéine +
        Ligand cible + Fluorophore rapporteur) et sur ``protein_binder`` (complexe
        ternaire Protéine cible + Binder conçu + Fluorophore rapporteur).
      - Le mode **non-biosenseur** (``OPTOBIND BIOSENSOR: false``) sans injecter
        de fluorophore fantôme.
    """
    from optobind_ai.modules.pdb_builder import extract_biosensor_metadata

    meta = extract_biosensor_metadata(target_pdb) if target_pdb is not None else {}
    mode = meta.get("mode")
    is_biosensor = meta.get("biosensor")
    target_lig_sdf = meta.get("target_ligand_sdf")
    reporter_sdf = meta.get("reporter_sdf")
    target_prot_seq = meta.get("target_protein_sequence") or ""

    lines: list[str] = []

    if mode == "protein_binder" and target_prot_seq:
        lines.append(f">protein|name=target_protein\n{target_prot_seq}\n")
        lines.append(f">protein|name=designed_binder\n{protein_seq}\n")
        if is_biosensor:
            rep_smi = _resolve_active_reporter_smiles(mode, ligand_smiles, reporter_sdf)
            if rep_smi:
                lines.append(f">ligand|name=fluorophore_reporter\n{rep_smi}\n")
    elif mode == "ligand_pocket" and is_biosensor:
        lines.append(f">protein|name=designed_protein\n{protein_seq}\n")
        tgt_smi = (
            meta.get("target_ligand_smiles")
            or (_sdf_to_smiles(target_lig_sdf, logging.getLogger("optobind")) if (target_lig_sdf and target_lig_sdf.is_file()) else "")
        )
        rep_smi = _resolve_active_reporter_smiles(mode, ligand_smiles, reporter_sdf, target_lig_smiles=tgt_smi)
        if tgt_smi:
            lines.append(f">ligand|name=target_ligand\n{tgt_smi}\n")
        if rep_smi:
            lines.append(f">ligand|name=fluorophore_reporter\n{rep_smi}\n")
    else:
        lines.append(f">protein|name=designed_protein\n{protein_seq}\n")
        # En mode metal_site non-biosenseur explicite, ne pas injecter de fluorophore fantôme
        if ligand_smiles and not (mode == "metal_site" and is_biosensor is False):
            lines.append(f">ligand|name=DFHBI-1T\n{ligand_smiles}\n")

    if target_pdb is not None:
        metals = detect_target_metals(target_pdb)
        for idx, m in enumerate(metals, 1):
            suffix = f"_{idx}" if len(metals) > 1 else ""
            lines.append(f">ligand|name={m['label']}{suffix}\n{m['smiles']}\n")
    else:
        # Compatibilité ascendante si appelée sans target_pdb
        lines.append(">ligand|name=Zn2+\n[Zn+2]\n")

    fasta_path.write_text("".join(lines), encoding="utf-8")


def _compute_chai_chain_layout(
    ligand_smiles: str,
    target_pdb: Path | str | None = None,
) -> tuple[str, str]:
    """
    Détermine exactement les lettres de chaînes Chai-1 ``(protein_chain, metal_chain)``
    en miroir strict de ``_write_chai_fasta()`` afin que les contraintes CSV
    ne puissent jamais se décaler en mode Biosenseur (2 ligands + métal, etc.).
    """
    from optobind_ai.modules.pdb_builder import extract_biosensor_metadata

    meta = extract_biosensor_metadata(target_pdb) if target_pdb is not None else {}
    mode = meta.get("mode")
    is_biosensor = meta.get("biosensor")
    target_lig_sdf = meta.get("target_ligand_sdf")
    reporter_sdf = meta.get("reporter_sdf")
    target_prot_seq = meta.get("target_protein_sequence") or ""

    n_entities_before_metal = 0
    protein_chain = "A"
    if mode == "protein_binder" and target_prot_seq:
        protein_chain = "B"
        n_entities_before_metal = 2  # A=target_protein, B=designed_binder
        if is_biosensor:
            rep_smi = _resolve_active_reporter_smiles(mode, ligand_smiles, reporter_sdf)
            if rep_smi:
                n_entities_before_metal += 1
    elif mode == "ligand_pocket" and is_biosensor:
        n_entities_before_metal = 1  # A=designed_protein
        tgt_smi = (
            meta.get("target_ligand_smiles")
            or (_sdf_to_smiles(target_lig_sdf, logging.getLogger("optobind")) if (target_lig_sdf and target_lig_sdf.is_file()) else "")
        )
        rep_smi = _resolve_active_reporter_smiles(mode, ligand_smiles, reporter_sdf, target_lig_smiles=tgt_smi)
        if tgt_smi:
            n_entities_before_metal += 1
        if rep_smi:
            n_entities_before_metal += 1
    else:
        n_entities_before_metal = 1  # A=designed_protein
        if ligand_smiles and not (mode == "metal_site" and is_biosensor is False):
            n_entities_before_metal += 1

    metal_chain = chr(ord("A") + n_entities_before_metal)
    return protein_chain, metal_chain


def _write_chai_restraints(
    restraints_path: Path,
    target_pdb: Path,
    motif_positions: list[int] | None = None,
    protein_seq: str | None = None,
    has_organic_ligand: bool = True,
    ligand_smiles: str | None = None,
) -> bool:
    """
    Génère un fichier de contraintes CSV pour Chai-1 afin de verrouiller
    la coordination métallique pour n'importe quel ion métallique (Zn2+, Ca2+,
    Mg2+, Fe2+, Cu2+, Mn2+, etc.) et n'importe quel acide aminé coordinant
    (chaîne latérale ou oxygène carbonyle du squelette).

    Lorsque ``motif_positions`` est fourni (ex: ``[22, 30, 41, 45]`` sur le
    squelette généré par RFdiffusion), les indices réels de la séquence designée
    sont utilisés au lieu des indices d'origine du ``target_pdb`` (ex: ``1..6``).
    """
    if not target_pdb or not target_pdb.exists():
        return False

    metals = detect_target_metals(target_pdb)
    if not metals:
        return False

    metal_info = analyze_metal_coordination(target_pdb)
    coord_residues = metal_info.get("coordination_residues") or []
    if metal_info.get("metals_count", 0) == 0 or not coord_residues:
        return False

    primary_metal = metals[0]
    metal_label = primary_metal["label"]
    metal_elem = primary_metal["element"]
    metal_cutoff = float(primary_metal["cutoff"])
    # Ordre exact des chaînes dans le FASTA Chai-1 (supporte 0, 1 ou 2 ligands + protein_binder)
    eff_smiles = ligand_smiles if ligand_smiles is not None else ("C" if has_organic_ligand else "")
    protein_chain, metal_chain = _compute_chai_chain_layout(eff_smiles, target_pdb=target_pdb)

    import re as _re
    rows = [
        "restraint_id,chainA,res_idxA,chainB,res_idxB,connection_type,confidence,min_distance_angstrom,max_distance_angstrom,comment"
    ]
    aa_map = {
        "ALA": "A", "ARG": "R", "ASN": "N", "ASP": "D", "CYS": "C",
        "GLN": "Q", "GLU": "E", "GLY": "G", "HIS": "H", "ILE": "I",
        "LEU": "L", "LYS": "K", "MET": "M", "PHE": "F", "PRO": "P",
        "SER": "S", "THR": "T", "TRP": "W", "TYR": "Y", "VAL": "V",
    }

    # Dédupliquer les résidus bidentates (ex: ASP OD1+OD2) en conservant l'ordre
    unique_coord: list[tuple[str, str, int]] = []
    seen_orig: set[int] = set()
    for r_str in coord_residues:
        m = _re.match(r"([A-Z]{3})(\d+)", r_str)
        if not m:
            continue
        aa_3 = m.group(1)
        orig_idx = int(m.group(2))
        if orig_idx in seen_orig:
            continue
        seen_orig.add(orig_idx)
        unique_coord.append((r_str, aa_3, orig_idx))

    use_mapped = bool(motif_positions) and len(motif_positions) == len(unique_coord)

    seen_tokens: set[str] = set()
    for idx, (r_str, aa_3, orig_idx) in enumerate(unique_coord, 1):
        aa_1_expected = aa_map.get(aa_3)
        if not aa_1_expected:
            continue

        if use_mapped:
            pos_int = int(motif_positions[idx - 1])
            if protein_seq and 1 <= pos_int <= len(protein_seq):
                aa_1 = protein_seq[pos_int - 1]
            else:
                aa_1 = aa_1_expected
        else:
            pos_int = orig_idx
            if protein_seq:
                if not (1 <= pos_int <= len(protein_seq)) or protein_seq[pos_int - 1] != aa_1_expected:
                    continue
            aa_1 = aa_1_expected

        res_token = f"{aa_1}{pos_int}"
        if res_token in seen_tokens:
            continue
        seen_tokens.add(res_token)

        # Distance maximale adaptée au métal et à l'atome donneur
        if metal_elem == "ZN":
            max_d = 2.6 if aa_3 == "CYS" else 2.5
        else:
            max_d = round(metal_cutoff, 2)

        tag = metal_elem.lower()
        rows.append(
            f"restraint_{tag}_{idx},{metal_chain},,{protein_chain},{res_token},pocket,1.0,0.0,{max_d},Coordination {r_str} ({res_token}) - {metal_label}"
        )

    if len(rows) > 1:
        restraints_path.write_text("\n".join(rows) + "\n", encoding="utf-8")
        return True
    return False


def _find_prediction_file(directory: Path, patterns: list[str]) -> Path | None:
    """Cherche le premier fichier correspondant à l'un des patterns glob (tri déterministe)."""
    for pattern in patterns:
        matches = sorted(directory.glob(pattern))
        if matches:
            return matches[0]
    return None


# ──────────────────────────────────────────────────────────────────────────────
# Mode dry_run
# ──────────────────────────────────────────────────────────────────────────────

def _dry_run_validation(
    seq        : DesignedSequence,
    output_dir : Path,
    target_pdb : Path | None = None,
    cfg        : dict[str, Any] | None = None,
) -> ValidationResult:
    """Génère des métriques et un PDB prédit réalistes pour les tests sans GPU."""
    import random
    from optobind_ai.modules.scaffolding import _write_dummy_pdb

    plddt_mean   = round(random.uniform(86.0, 97.5), 2)
    plddt_pocket = round(random.uniform(88.0, 98.5), 2)
    ptm          = round(random.uniform(0.78, 0.95), 3)
    iptm         = round(random.uniform(0.72, 0.92), 3)
    pae_mean     = round(random.uniform(2.2, 5.0), 2)
    pae_inter    = round(random.uniform(2.8, 6.2), 2)
    sasa         = round(random.uniform(4500.0, 6500.0), 1)
    delta_sasa   = round(random.uniform(520.0, 950.0), 1)
    lig_burial   = round(random.uniform(74.0, 92.0), 1)
    rmsd         = round(random.uniform(0.45, 2.2), 3)
    motif_rmsd   = round(random.uniform(0.28, 1.35), 3)
    n_clashes    = random.choice([0, 0, 0, 1])

    hydro_pct    = round(random.uniform(8.0, 24.0), 1)
    helix_pct    = round(random.uniform(52.0, 74.0), 1)
    beta_pct     = round(random.uniform(0.0, 14.0), 1)
    coil_pct     = round(100.0 - helix_pct - beta_pct, 1)
    rama_out     = round(random.uniform(0.0, 1.1), 1)

    n_hb = random.randint(2, 5)
    hb_dens = round(100.0 * n_hb / delta_sasa, 2) if delta_sasa > 0 else 0.0

    pred_dir = output_dir / seq.name
    pred_dir.mkdir(parents=True, exist_ok=True)
    pred_pdb = pred_dir / "pred.pdb"
    _write_dummy_pdb(pred_pdb, len(seq.sequence), bfactor=plddt_mean)

    tgt_metal = analyze_metal_coordination(target_pdb) if target_pdb else {}
    dry_n_coord = int(tgt_metal.get("coordination_number", 0)) if tgt_metal.get("metals_count", 0) > 0 else 0
    dry_coord_details = (
        f"[DRY-RUN {tgt_metal.get('metal_label', 'Metal')}] {tgt_metal.get('coordination_details', '-')}"
        if dry_n_coord > 0 else "-"
    )

    result = ValidationResult(
        sequence                  = seq,
        pdb_path                  = pred_pdb,
        plddt_mean                = plddt_mean,
        plddt_pocket              = plddt_pocket,
        rmsd                      = rmsd,
        motif_rmsd                = motif_rmsd,
        n_clashes                 = n_clashes,
        ptm                       = ptm,
        iptm                      = iptm,
        pae_mean                  = pae_mean,
        pae_inter                 = pae_inter,
        sasa                      = sasa,
        delta_sasa                = delta_sasa,
        hydrophobic_sasa_pct      = hydro_pct,
        n_interface_hbonds        = n_hb,
        n_interface_salt_bridges  = random.randint(0, 1),
        hbond_density             = hb_dens,
        ligand_burial_pct         = lig_burial,
        n_metal_coord             = dry_n_coord,
        metal_coord_details       = dry_coord_details,
        n_unpaired_cys            = 0,
        unpaired_details          = "-",
        helix_pct                 = helix_pct,
        beta_pct                  = beta_pct,
        coil_pct                  = coil_pct,
        ramachandran_outliers_pct = rama_out,
        n_ramachandran_outliers   = 1 if rama_out > 0.8 else 0,
        ramachandran_details      = "-" if rama_out <= 0.8 else "GLY28",
        n_liabilities             = 0,
        liabilities_details       = "-",
        n_buns                    = random.choice([0, 0, 1]),
        buns_details              = "-",
        fluorophore_planarity_rmsd   = round(random.uniform(0.04, 0.14), 3),
        fluorophore_twist_deg        = round(random.uniform(2.5, 14.0), 1),
        fluorophore_phenolate_hbonds = random.randint(1, 2),
        photophysics_score           = round(random.uniform(76.0, 95.0), 1),
        metadata                  = {"dry_run": True},
    )
    from optobind_ai.utils.config import DEFAULT_CONFIG
    vcfg = cfg or {}
    val_def = DEFAULT_CONFIG["validation"]
    result.validate(
        rmsd_threshold=vcfg.get("rmsd_threshold", val_def["rmsd_threshold"]),
        plddt_threshold=vcfg.get("plddt_threshold", val_def["plddt_threshold"]),
        motif_rmsd_threshold=vcfg.get("motif_rmsd_threshold", val_def["motif_rmsd_threshold"]),
        max_unpaired_cys=vcfg.get("max_unpaired_cys", val_def["max_unpaired_cys"]),
        max_hydrophobic_sasa_pct=vcfg.get("max_hydrophobic_sasa_pct", val_def["max_hydrophobic_sasa_pct"]),
        max_coil_pct=vcfg.get("max_coil_pct", val_def["max_coil_pct"]),
        max_ramachandran_outliers_pct=vcfg.get("max_ramachandran_outliers_pct", val_def["max_ramachandran_outliers_pct"]),
        min_hbond_density=vcfg.get("min_hbond_density", val_def["min_hbond_density"]),
        max_liabilities=vcfg.get("max_liabilities", val_def["max_liabilities"]),
        max_clashes=vcfg.get("max_clashes", val_def.get("max_clashes", 1)),
    )
    return result


# ──────────────────────────────────────────────────────────────────────────────
# Validation Différentielle Allostérique (Apo vs Holo ON/OFF & Sélectivité)
# ──────────────────────────────────────────────────────────────────────────────

# Compétiteurs physiologiques majeurs par ion cible (série d'Irving–Williams & abondance cellulaire)
_PHYSIOLOGICAL_METAL_COMPETITORS: dict[str, str] = {
    "ZN": "MG",
    "CA": "MG",
    "MG": "CA",
    "FE": "ZN", "FE2": "ZN", "FE3": "ZN",
    "CU": "ZN", "CU1": "ZN",
    "MN": "MG",
    "NI": "ZN",
    "CO": "ZN",
    "CD": "ZN",
    "NA": "K",
    "K":  "NA",
    "SR": "CA",
    "BA": "CA",
    "LA": "CA", "GD": "CA", "EU": "CA", "TB": "CA",
    "HG": "ZN", "PB": "ZN", "PT": "ZN", "AU": "ZN",
    "MO": "MG", "V": "MG", "W": "MG",
}


def resolve_competitor_spec(
    competitor_cfg: str | None,
    target_pdb: Path | str | None,
    logger: logging.Logger | None = None,
) -> dict[str, str] | None:
    """
    Résout le compétiteur (leurre / off-target) à évaluer pour la contre-sélection :
      - ``"auto"`` : choisit automatiquement l'interférent physiologique majeur si un ion
        métallique est détecté (ex: ``Zn2+ -> Mg2+``, ``Ca2+ -> Mg2+``, ``Mg2+ -> Ca2+``).
      - Symbole métallique explicite (ex: ``"MG"``, ``"CA"``, ``"ZN"``).
      - Chemin ``.sdf`` local (converti en SMILES via RDKit).
      - Chaîne SMILES directe (ex: ``"Nc1ncnc2c1ncn2..."`` pour ADP face à ATP).
      - ``"none"`` / vide : désactive la contre-sélection.
    """
    raw = str(competitor_cfg or "auto").strip()
    if not raw or raw.lower() in ("none", "off", "false", "0"):
        return None

    if raw.lower() == "auto":
        metals = detect_target_metals(target_pdb)
        if not metals:
            return None
        primary_sym = metals[0]["element"].upper()
        comp_sym = _PHYSIOLOGICAL_METAL_COMPETITORS.get(primary_sym, "MG")
        if comp_sym == primary_sym:
            comp_sym = "CA" if primary_sym != "CA" else "MG"
        spec = METAL_ION_SPECS[comp_sym]
        return {"kind": "metal", "name": spec["label"], "smiles": spec["smiles"], "element": spec["element"]}

    # Symbole métallique explicite (ex: "MG", "Ca2+", "CA")
    norm_sym = raw.upper().replace("2+", "").replace("3+", "").replace("+", "").strip()
    if norm_sym in METAL_ION_SPECS:
        spec = METAL_ION_SPECS[norm_sym]
        return {"kind": "metal", "name": spec["label"], "smiles": spec["smiles"], "element": spec["element"]}

    # Fichier SDF local
    cand_path = Path(raw)
    if cand_path.is_file() and cand_path.suffix.lower() == ".sdf":
        smi = _sdf_to_smiles(cand_path, logger or logging.getLogger("optobind"))
        return {"kind": "ligand", "name": cand_path.stem[:18], "smiles": smi, "element": ""}

    # Chaîne SMILES directe
    label = raw[:18] + ("…" if len(raw) > 18 else "")
    return {"kind": "ligand", "name": f"SMILES:{label}", "smiles": raw, "element": ""}


def _write_apo_chai_fasta(
    fasta_path: Path,
    protein_seq: str,
    ligand_smiles: str,
    target_pdb: Path | str | None = None,
) -> bool:
    """
    Écrit le FASTA Chai-1 de l'état **OFF (Apo)** : retire la cible (métal, ligand cible
    ou protéine cible) tout en conservant le fluorophore rapporteur en mode Biosenseur,
    afin de mesurer si le fluorophore reste bien éteint/non-enfoui sans la cible.

    Returns ``True`` si un fluorophore rapporteur est présent dans le FASTA Apo.
    """
    from optobind_ai.modules.pdb_builder import extract_biosensor_metadata

    meta = extract_biosensor_metadata(target_pdb) if target_pdb is not None else {}
    mode = meta.get("mode")
    is_biosensor = meta.get("biosensor")
    reporter_sdf = meta.get("reporter_sdf")

    lines = [f">protein|name=designed_protein\n{protein_seq}\n"]
    has_reporter = False

    if is_biosensor is True:
        tgt_smi = (
            meta.get("target_ligand_smiles")
            or (_sdf_to_smiles(meta.get("target_ligand_sdf"), logging.getLogger("optobind")) if (meta.get("target_ligand_sdf") and meta.get("target_ligand_sdf").is_file()) else "")
        )
        rep_smi = _resolve_active_reporter_smiles(
            mode, ligand_smiles, reporter_sdf, target_lig_smiles=tgt_smi
        )
        if rep_smi:
            lines.append(f">ligand|name=fluorophore_reporter\n{rep_smi}\n")
            has_reporter = True
    elif mode != "protein_binder" and mode != "ligand_pocket" and is_biosensor is not False and ligand_smiles:
        # Compatibilité ascendante avec les sites métal+DFHBI sans REMARK OPTOBIND BIOSENSOR explicite
        if detect_target_metals(target_pdb):
            lines.append(f">ligand|name=fluorophore_reporter\n{ligand_smiles}\n")
            has_reporter = True

    fasta_path.write_text("".join(lines), encoding="utf-8")
    return has_reporter


def _write_competitor_chai_fasta(
    fasta_path: Path,
    protein_seq: str,
    ligand_smiles: str,
    target_pdb: Path | str | None,
    competitor_spec: dict[str, str],
) -> None:
    """
    Écrit le FASTA Chai-1 de **contre-sélection (Off-Target)** : remplace la cible
    par le compétiteur physiologique ou leurre (sans contrainte de coordination, pour
    mesurer l'affinité spontanée non-désirée).
    """
    from optobind_ai.modules.pdb_builder import extract_biosensor_metadata

    meta = extract_biosensor_metadata(target_pdb) if target_pdb is not None else {}
    mode = meta.get("mode")
    is_biosensor = meta.get("biosensor")
    reporter_sdf = meta.get("reporter_sdf")

    lines = [f">protein|name=designed_protein\n{protein_seq}\n"]

    # En mode Biosenseur, garder le fluorophore rapporteur pour tester l'activation parasite
    include_reporter = (is_biosensor is True) or (
        is_biosensor is not False and mode not in ("ligand_pocket", "protein_binder") and bool(detect_target_metals(target_pdb))
    )
    if include_reporter:
        tgt_smi = (
            meta.get("target_ligand_smiles")
            or (_sdf_to_smiles(meta.get("target_ligand_sdf"), logging.getLogger("optobind")) if (meta.get("target_ligand_sdf") and meta.get("target_ligand_sdf").is_file()) else "")
        )
        rep_smi = _resolve_active_reporter_smiles(
            mode, ligand_smiles, reporter_sdf, target_lig_smiles=tgt_smi
        )
        if rep_smi:
            lines.append(f">ligand|name=fluorophore_reporter\n{rep_smi}\n")

    comp_label = competitor_spec["name"].replace(" ", "_").replace("|", "_")
    lines.append(f">ligand|name=competitor_{comp_label}\n{competitor_spec['smiles']}\n")
    fasta_path.write_text("".join(lines), encoding="utf-8")


def compute_allosteric_switch_score(
    delta_burial_pct: float | None = None,
    delta_iptm_on_off: float | None = None,
    holo_apo_pocket_rmsd: float | None = None,
    selectivity_margin: float | None = None,
    apo_plddt: float | None = None,
    delta_photophysics: float | None = None,
) -> float:
    """
    Calcule le score calibré **Allosteric Switch & Selectivity (0–100)** :
      - Contraste de fermeture de poche (ΔBurial = Holo - Apo)
      - Contraste d'affinité ON/OFF (ΔipTM = Holo - Apo)
      - Contraste photophysique TICT (ΔPhoto = Photo_Holo - Photo_Apo, planarité ON vs torsion OFF)
      - Amplitude du réarrangement conformationnel de la poche (RMSD Holo ↔ Apo)
      - Marge de sélectivité contre le compétiteur (ipTM_Holo - ipTM_OffTarget)
    """
    def _cl(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
        return max(lo, min(hi, v))

    total_w = 0.0
    acc = 0.0

    if delta_burial_pct is not None:
        acc += 28.0 * _cl(delta_burial_pct / 30.0)
        total_w += 28.0
    if delta_iptm_on_off is not None:
        acc += 28.0 * _cl(delta_iptm_on_off / 0.35)
        total_w += 28.0
    if delta_photophysics is not None:
        # Contraste TICT : +35 pts (ex: plan 55 en Holo -> tordu 20 en Apo) = 100%
        acc += 28.0 * _cl(delta_photophysics / 35.0)
        total_w += 28.0
    if holo_apo_pocket_rmsd is not None:
        # Réarrangement idéal ~1.0–2.5 Å sans effondrement total du repliement Apo
        fold_factor = _cl(((apo_plddt if apo_plddt is not None else 80.0) - 45.0) / 30.0, 0.3, 1.0)
        acc += 16.0 * _cl(holo_apo_pocket_rmsd / 2.5) * fold_factor
        total_w += 16.0
    if selectivity_margin is not None:
        # Poids modéré (8 vs 20) car Sel(Mg2+) Chai-1 est proche du bruit ; la sélectivité
        # physique fine est évaluée en Module 4 OpenMM MD.
        acc += 8.0 * _cl(selectivity_margin / 0.30)
        total_w += 8.0

    if total_w <= 0.0:
        return 0.0
    return round(_cl(100.0 * acc / total_w, 0.0, 100.0), 1)


def is_geometrically_viable_biosensor(
    res: ValidationResult,
    *,
    has_metal_target: bool = False,
    min_metal_bonds: int = 2,
    max_target_reporter_dist_a: float = 10.5,
) -> bool:
    """
    Vérifie les invariants géométriques 3D connus dès Chai-1 Holo (universel :
    site métallique, poche ligand, domaine cible + tout fluorophore) :
      - Coordination métallique intacte si la cible contient un métal,
      - Couplage allostérique 3D cible↔fluorophore <= ``max_target_reporter_dist_a``.
    """
    if has_metal_target and int(res.n_metal_coord or 0) < min_metal_bonds:
        return False
    if res.target_reporter_dist_a is not None and float(res.target_reporter_dist_a) > max_target_reporter_dist_a:
        return False
    return True


def run_differential_allostery_validation(
    validation_results: list[ValidationResult],
    ligand_file       : Path,
    target_pdb        : Path,
    output_dir        : Path,
    dry_run           : bool,
    cfg               : dict[str, Any],
    logger            : logging.Logger,
) -> list[ValidationResult]:
    """
    Exécute en **une seule session GPU batch VRAM persistante** la validation différentielle
    des Top-K meilleurs candidats (en priorisant les candidats ``PASS`` géométriquement
    couplés et en couvrant par défaut tous les ``PASS`` viables) :
      1. **État OFF (Apo)** : repliement sans cible pour quantifier le contraste ON/OFF
         (``delta_burial_pct``, ``delta_iptm_on_off``, ``holo_apo_pocket_rmsd``).
      2. **Contre-sélection (Off-Target)** : repliement avec le compétiteur physiologique
         (ex: ``Mg2+`` face à ``Zn2+`` / ``Ca2+``) ou un leurre utilisateur pour mesurer
         ``selectivity_margin = ipTM(Holo) - ipTM(OffTarget)``.
    """
    allo_cfg = cfg.get("allostery", {})
    if not allo_cfg.get("enabled", True) or not validation_results:
        return validation_results

    top_k = max(1, int(allo_cfg.get("top_k", 3)))
    include_all_passed = bool(allo_cfg.get("include_all_passed", True))
    max_passed_eval = max(top_k, int(allo_cfg.get("max_passed_eval", 8)))
    check_apo = bool(allo_cfg.get("check_apo", True))
    check_comp = bool(allo_cfg.get("check_competitor", True))
    if not check_apo and not check_comp:
        return validation_results

    comp_spec = resolve_competitor_spec(allo_cfg.get("competitor", "auto"), target_pdb, logger) if check_comp else None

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

    from optobind_ai.utils.io_helpers import select_diverse_top_k

    # Prioriser les candidats PASS géométriquement couplés (métal intact + cible↔fluo <= 10.5 Å)
    # et imposer la diversité de lignée (root_scaffold_id) afin de ne pas gaspiller l'allostérie
    # sur plusieurs dérivés du même squelette initial.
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
    top_candidates = select_diverse_top_k(
        ranked,
        top_k=top_k,
        include_all_passed=include_all_passed,
        viable_fn=_viable,
        max_total=max_passed_eval,
    )

    comp_desc = comp_spec["name"] if comp_spec else "aucun (non-métal / auto)"
    extra_note = f" (dont +{len(top_candidates) - min(top_k, len(ranked))} PASS couplé(s))" if len(top_candidates) > top_k else ""
    logger.info(
        "  ▸ Validation Allostérique ON/OFF (%d candidat(s)%s) | Apo_check=%s | Compétiteur=%s",
        len(top_candidates),
        extra_note,
        "ON" if check_apo else "OFF",
        comp_desc,
    )

    # ── Mode dry_run : simulation analytique instantanée (< 1 ms) ─────────────
    if dry_run:
        import random
        for cand in top_candidates:
            if check_apo:
                apo_plddt = round(max(55.0, min(95.0, cand.plddt_mean - random.uniform(2.0, 9.0))), 2)
                apo_iptm = round(max(0.05, cand.iptm - random.uniform(0.18, 0.42)), 4)
                apo_burial = round(max(10.0, cand.ligand_burial_pct - random.uniform(18.0, 42.0)), 1)
                pocket_rmsd = round(random.uniform(0.9, 2.8), 3)
                cand.apo_plddt = apo_plddt
                cand.apo_iptm = apo_iptm
                cand.apo_ligand_burial_pct = apo_burial
                cand.holo_apo_pocket_rmsd = pocket_rmsd
                cand.delta_burial_pct = round(cand.ligand_burial_pct - apo_burial, 1)
                cand.delta_iptm_on_off = round(cand.iptm - apo_iptm, 4)
                if cand.photophysics_score is not None:
                    apo_photo = round(max(5.0, cand.photophysics_score - random.uniform(12.0, 38.0)), 1)
                    cand.apo_photophysics_score = apo_photo
                    cand.delta_photophysics_on_off = round(cand.photophysics_score - apo_photo, 1)
            if comp_spec:
                off_iptm = round(max(0.05, cand.iptm - random.uniform(0.12, 0.38)), 4)
                cand.offtarget_name = comp_spec["name"]
                cand.offtarget_iptm = off_iptm
                cand.selectivity_margin = round(cand.iptm - off_iptm, 4)
            cand.allosteric_switch_score = compute_allosteric_switch_score(
                delta_burial_pct=cand.delta_burial_pct,
                delta_iptm_on_off=cand.delta_iptm_on_off,
                holo_apo_pocket_rmsd=cand.holo_apo_pocket_rmsd,
                selectivity_margin=cand.selectivity_margin,
                apo_plddt=cand.apo_plddt,
                delta_photophysics=cand.delta_photophysics_on_off,
            )
            logger.info(
                "    ✓ [DRY-RUN] %s | Switch=%.1f/100 | ΔBurial=%s%% | ΔipTM(ON/OFF)=%s | ΔPhoto=%s | Sel(%s)=%s",
                cand.sequence.name,
                cand.allosteric_switch_score or 0.0,
                f"{cand.delta_burial_pct:+.1f}" if cand.delta_burial_pct is not None else "N/A",
                f"{cand.delta_iptm_on_off:+.2f}" if cand.delta_iptm_on_off is not None else "N/A",
                f"{cand.delta_photophysics_on_off:+.1f}" if cand.delta_photophysics_on_off is not None else "N/A",
                cand.offtarget_name or "-",
                f"{cand.selectivity_margin:+.2f}" if cand.selectivity_margin is not None else "N/A",
            )
        return validation_results


    af_cfg = cfg.get("alphafold", {})
    if af_cfg.get("backend", "chai-1") != "chai-1":
        logger.info("  [ALLOSTERY] Validation différentielle GPU réservée au backend chai-1 — ignorée.")
        return validation_results


    # ── Préparation des tâches batch Chai-1 (Apo + Compétiteur en 1 seule session VRAM) ──
    fasta_dir = output_dir / "_chai_fastas"
    fasta_dir.mkdir(parents=True, exist_ok=True)
    ligand_smiles = _sdf_to_smiles(ligand_file, logger)

    tasks: list[dict[str, Any]] = []
    task_meta: dict[str, tuple[ValidationResult, str, bool]] = {}

    for cand in top_candidates:
        seq = cand.sequence
        if check_apo:
            apo_key = f"{seq.name}__apo"
            apo_fa = fasta_dir / f"{apo_key}.fasta"
            has_rep = _write_apo_chai_fasta(apo_fa, seq.sequence, ligand_smiles, target_pdb=target_pdb)
            apo_out = output_dir / apo_key
            tasks.append({
                "name": apo_key,
                "group": seq.name,
                "fasta": str(apo_fa.resolve()),
                "out": str(apo_out.resolve()),
                "constraint": None,  # État OFF strictement non contraint
                "samples": 2,
            })
            task_meta[apo_key] = (cand, "apo", has_rep)

        if comp_spec:
            comp_key = f"{seq.name}__offtarget"
            comp_fa = fasta_dir / f"{comp_key}.fasta"
            _write_competitor_chai_fasta(comp_fa, seq.sequence, ligand_smiles, target_pdb, comp_spec)
            comp_out = output_dir / comp_key
            tasks.append({
                "name": comp_key,
                "group": seq.name,
                "fasta": str(comp_fa.resolve()),
                "out": str(comp_out.resolve()),
                "constraint": None,  # Compétiteur strictement non contraint
                "samples": 1,        # 1 sample suffit pour Sel(Mg2+) (poids 8/108 ; économise ~35 % sur Allostérie)
            })
            task_meta[comp_key] = (cand, "offtarget", True)

    if not tasks:
        return validation_results


    import json as _json
    import queue as _queue
    import threading as _threading

    max_seq_len = max((len(c.sequence.sequence) for c in top_candidates), default=100)
    recycles = int(af_cfg.get("num_trunk_recycles", 1))
    samples = max(1, min(2, int(af_cfg.get("num_diffn_samples", 3))))  # 2 samples max pour vitesse 1.5x sur Apo/OffTarget
    diffn_steps = max(50, int(allo_cfg.get("num_diffn_timesteps", 200)))  # Symétrique avec Holo (200 pas par défaut)
    use_esm = bool(af_cfg.get("use_esm_embeddings", True))

    n_workers = _detect_optimal_chai_workers(
        len(tasks), max_seq_len, use_cuda=bool(af_cfg.get("use_cuda", True)), cfg=af_cfg
    )
    # Équilibrage par tâche indépendante (7/7 au lieu de 8/6, 3/3 au lieu de 4/2) : ~2-3 min économisées
    shards = _shard_tasks_for_workers(tasks, n_workers, group_key=None)
    n_active = len(shards)

    allo_prelude = _chai_vram_cache_prelude(max_seq_len)
    base_env = _resolve_chai_env()
    threads_per_w = max(1, (os.cpu_count() or 4) // max(1, n_active))
    base_env["OMP_NUM_THREADS"] = str(threads_per_w)
    base_env["MKL_NUM_THREADS"] = str(threads_per_w)

    def _build_allo_py(shard_file: Path, w_tag: str) -> str:
        return f"""
try:
{textwrap.indent(allo_prelude, "    ")}
except Exception as exc:
    print(f"ALLO_INIT_FAIL: {w_tag} {{exc}}", file=sys.stderr, flush=True)
    sys.exit(1)

with open('{shard_file.as_posix()}', 'r', encoding='utf-8') as f:
    task_list = json.load(f)

for i, t in enumerate(task_list, 1):
    out_p = pathlib.Path(t['out'])
    fasta_p = pathlib.Path(t['fasta'])
    name = t['name']
    if out_p.exists():
        shutil.rmtree(out_p, ignore_errors=True)
    out_p.mkdir(parents=True, exist_ok=True)
    print(f"ALLO_START:{w_tag} {{i}}/{{len(task_list)}}:{{name}}", flush=True)
    for attempt in range(1, 4):
        try:
            t0 = time.time()
            cands = run_inference(
                fasta_file=fasta_p,
                output_dir=out_p,
                device=chai_device,
                constraint_path=None,
                num_trunk_recycles={recycles},
                num_diffn_timesteps={diffn_steps},
                num_diffn_samples=min({samples}, int(t.get('samples', {samples}))),
                use_esm_embeddings={use_esm},
                low_memory=not is_high_vram,
            )
            del cands
            if not is_high_vram:
                gc.collect()
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
            print(f"ALLO_DONE:{w_tag} {{i}}/{{len(task_list)}}:{{name}}:{{time.time()-t0:.1f}}", flush=True)
            break
        except Exception as exc:
            is_net = any(k in str(exc).lower() for k in ("incompleteread", "connection", "timeout", "download", "http"))
            if attempt < 3 and is_net:
                time.sleep(5)
                continue
            print(f"ALLO_FAIL:{{name}}:{{exc}}", file=sys.stderr, flush=True)
            break
"""

    logger.info(
        "  ⚡ [ALLOSTERY BATCH] %d worker(s) Chai-1 VRAM persistant(s) pour %d états différentiels (diffn_steps=%d)...",
        n_active, len(tasks), diffn_steps,
    )

    procs: list[subprocess.Popen] = []
    tail_lines: list[str] = []
    log_q: _queue.Queue = _queue.Queue()

    def _allo_reader(w_i: int, p_obj: subprocess.Popen) -> None:
        if p_obj.stdout:
            for ln in iter(p_obj.stdout.readline, ""):
                log_q.put((w_i, ln))
            p_obj.stdout.close()
        log_q.put((w_i, None))

    for w_i, shard in enumerate(shards):
        sf = fasta_dir / f"allostery_tasks_w{w_i}.json"
        sf.write_text(_json.dumps(shard), encoding="utf-8")
        w_tag = f"W{w_i + 1}/{n_active}" if n_active > 1 else "W1"
        p = subprocess.Popen(
            [sys.executable, "-u", "-c", _build_allo_py(sf, w_tag)],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
            env=base_env,
        )
        procs.append(p)
        _threading.Thread(target=_allo_reader, args=(w_i, p), daemon=True).start()

    done_allo = 0
    alive = n_active
    while alive > 0:
        _, raw_line = log_q.get()
        if raw_line is None:
            alive -= 1
            continue
        line_s = raw_line.strip()
        if not line_s:
            continue
        tail_lines.append(line_s)
        if len(tail_lines) > 20:
            tail_lines.pop(0)
        if line_s.startswith("ALLO_START:"):
            parts = line_s.split(":", 2)
            logger.info("     ▸ [Allostery %s] Repliement %s...", parts[1], parts[2] if len(parts) > 2 else "")
        elif line_s.startswith("ALLO_DONE:"):
            done_allo += 1
            parts = line_s.split(":", 3)
            dur = f" ({parts[3]}s)" if len(parts) > 3 else ""
            logger.info("     ✓ [Allostery %d/%d | %s] %s terminé%s", done_allo, len(tasks), parts[1], parts[2] if len(parts) > 2 else "", dur)
        elif line_s.startswith(("ALLO_FAIL:", "ALLO_INIT_FAIL:")):
            logger.warning("     ✗ %s", line_s)

    if any(p.wait() != 0 for p in procs):
        logger.warning("  [ALLOSTERY] Session GPU partiellement échouée : %s", " | ".join(tail_lines[-3:])[:240])

    # ── Évaluation single-pass des états Apo & Off-Target ────────────────────
    for t_key, (cand, kind, has_rep) in task_meta.items():
        t_dir = output_dir / t_key
        if not t_dir.is_dir():
            continue
        best_idx = _select_best_chai_model_idx(t_dir)
        cif_file = _find_prediction_file(t_dir, [f"pred.model_idx_{best_idx}.cif", "*.cif"])
        pred_pdb = t_dir / "pred.pdb"
        if cif_file and not pred_pdb.exists():
            try:
                import gemmi
                doc = gemmi.cif.read_file(str(cif_file))
                st = gemmi.make_structure_from_block(doc.sole_block())
                st.write_minimal_pdb(str(pred_pdb))
            except Exception:
                pred_pdb = cif_file
        if not pred_pdb.exists():
            pred_pdb = _find_prediction_file(t_dir, ["*.pdb", "*.cif"])

        _, t_iptm = _parse_chai_tm_scores(t_dir, logger)
        t_plddts = _parse_chai_plddt(t_dir, logger)
        t_plddt_mean = round(sum(t_plddts) / len(t_plddts), 2) if t_plddts else 0.0

        if kind == "apo":
            cand.apo_plddt = t_plddt_mean
            cand.apo_iptm = t_iptm
            if pred_pdb and has_rep:
                struct_apo = _load_structure(pred_pdb)
                _, _, _, apo_burial = _compute_sasa_and_burial(pred_pdb, logger, structure=struct_apo)
                cand.apo_ligand_burial_pct = apo_burial
                cand.delta_burial_pct = round(cand.ligand_burial_pct - apo_burial, 1)
                apo_photo_info = analyze_fluorophore_photophysics(pred_pdb, structure=struct_apo, logger=logger)
                if apo_photo_info.get("has_fluorophore") and apo_photo_info.get("photophysics_score") is not None:
                    cand.apo_photophysics_score = float(apo_photo_info["photophysics_score"])
                    if cand.photophysics_score is not None:
                        cand.delta_photophysics_on_off = round(
                            cand.photophysics_score - cand.apo_photophysics_score, 1
                        )
            cand.delta_iptm_on_off = round(cand.iptm - t_iptm, 4)

            if pred_pdb and cand.pdb_path and cand.pdb_path.exists():
                pocket_idx = _find_3d_pocket_residue_indices(cand.pdb_path, cutoff=6.0)
                cand.holo_apo_pocket_rmsd = _compute_rmsd(
                    reference_pdb=cand.pdb_path,
                    predicted_pdb=pred_pdb,
                    logger=logger,
                    residue_indices=pocket_idx or None,
                )
        elif kind == "offtarget" and comp_spec:
            cand.offtarget_name = comp_spec["name"]
            cand.offtarget_iptm = t_iptm
            cand.selectivity_margin = round(cand.iptm - t_iptm, 4)

    for cand in top_candidates:
        cand.allosteric_switch_score = compute_allosteric_switch_score(
            delta_burial_pct=cand.delta_burial_pct,
            delta_iptm_on_off=cand.delta_iptm_on_off,
            holo_apo_pocket_rmsd=cand.holo_apo_pocket_rmsd,
            selectivity_margin=cand.selectivity_margin,
            apo_plddt=cand.apo_plddt,
            delta_photophysics=cand.delta_photophysics_on_off,
        )
        logger.info(
            "    ✓ %s | Switch=%.1f/100 | ΔBurial=%s%% | ΔipTM(ON/OFF)=%s | ΔPhoto=%s | PocketΔRMSD=%s Å | Sel(%s)=%s",
            cand.sequence.name,
            cand.allosteric_switch_score or 0.0,
            f"{cand.delta_burial_pct:+.1f}" if cand.delta_burial_pct is not None else "N/A",
            f"{cand.delta_iptm_on_off:+.2f}" if cand.delta_iptm_on_off is not None else "N/A",
            f"{cand.delta_photophysics_on_off:+.1f}" if cand.delta_photophysics_on_off is not None else "N/A",
            f"{cand.holo_apo_pocket_rmsd:.2f}" if cand.holo_apo_pocket_rmsd is not None else "N/A",
            cand.offtarget_name or "-",
            f"{cand.selectivity_margin:+.2f}" if cand.selectivity_margin is not None else "N/A",
        )

    return validation_results


def compute_effective_photophysics_score(res: ValidationResult) -> tuple[float | None, str]:
    """
    Hiérarchie physique de la métrique photophysique (du plus fiable au plus approximatif) :
      1. **MD 310 K (juge de paix)** : ``md_holo_photo_mean`` (moyenne temporelle modulée par la
         rigidité angulaire ``σ_twist`` et l'étau 2 faces).
      2. **Consensus statique pondéré** : ``0.40 × Photo(Chai-1) + 0.60 × Photo(Boltz-2)``
         (évite le biais optimiste d'un ``max`` tout en lissant le bruit d'une pose unique).
      3. **Repli mono-modèle** : ``Photo(Chai-1)`` ou ``Photo(Boltz-2)`` si un seul disponible.
    """
    if res.md_holo_photo_mean is not None:
        return round(float(res.md_holo_photo_mean), 1), "MD-310K"
    chai_p = float(res.photophysics_score) if res.photophysics_score is not None else None
    b2_raw = res.metadata.get("boltz2_photophysics_score")
    b2_p = float(b2_raw) if b2_raw is not None else None
    if chai_p is not None and b2_p is not None:
        return round(0.40 * chai_p + 0.60 * b2_p, 1), "0.4·Chai+0.6·B2"
    if b2_p is not None:
        return round(b2_p, 1), "Boltz-2"
    if chai_p is not None:
        return round(chai_p, 1), "Chai-1"
    return None, "N/A"


def apply_post_validation_biosensor_gate(
    validation_results: list[ValidationResult],
    target_pdb: Path | None,
    cfg: dict[str, Any],
    logger: logging.Logger,
) -> int:
    """
    Garde-fou final anti-illusion exécuté APRÈS les Modules 3bis (Apo/Off-Target)
    et 3ter (Boltz-2 ΔG/Kd & décalages orthogonaux) afin qu'aucun faux positif
    ni aucun candidat non testé ne conserve le badge ``PASS`` :
      1. Cible métallique : ``n_metal_coord >= min_metal_coord``
      2. Couplage allostérique 3D : ``target_reporter_dist_a <= 10.5 Å`` (pas de boucle pendante)
      3. Consensus orthogonal Boltz-2 : obligatoire dès que Boltz-2 a tourné dans le run,
         avec ``MetΔ <= 3.0 Å``, ``LigΔ <= 4.0 Å``, ``P(bind) >= 0.45``
      4. Mode biosenseur (toute cible + tout fluorophore) :
         - Photophysique Holo minimale ``photophysics_score >= 35.0`` (anti-TICT / fluo tordu)
         - Validation Allostérie ON/OFF obligatoire dès que l'allostérie a tourné dans le run,
           avec ``allosteric_switch_score >= 20.0`` et ``delta_photophysics_on_off >= -5.0``
           (bloque les switchs inversés ON→OFF).

    Returns
    -------
    int
        Nombre de candidats rétrogradés de ``PASS`` → ``FAIL``.
    """
    val_cfg = cfg.get("validation", {}) or {}
    if not bool(val_cfg.get("biosensor_integrity_gate", True)):
        return 0

    from optobind_ai.modules.pdb_builder import extract_biosensor_metadata

    meta = extract_biosensor_metadata(Path(target_pdb)) if (target_pdb and Path(target_pdb).is_file()) else {}
    explicit_biosensor = meta.get("biosensor")
    if explicit_biosensor is False:
        is_biosensor_run = False
    elif explicit_biosensor is True:
        is_biosensor_run = True
    else:
        is_biosensor_run = any(
            (r.photophysics_score is not None or r.target_reporter_dist_a is not None)
            for r in validation_results
        )

    has_metal_target = bool(target_pdb and Path(target_pdb).is_file() and detect_target_metals(Path(target_pdb)))
    min_metal_bonds = int(val_cfg.get("min_metal_coord", 2))
    max_b2_met_shift = float(val_cfg.get("max_boltz2_metal_shift_a", 3.0))
    max_b2_lig_shift = float(val_cfg.get("max_boltz2_ligand_shift_a", 4.0))
    min_b2_bind_prob = float(val_cfg.get("min_boltz2_bind_prob", 0.45))
    max_tgt_rep_dist = float(val_cfg.get("max_target_reporter_dist_a", 10.5))
    min_holo_photo = float(val_cfg.get("min_holo_photophysics", 35.0))
    min_ligand_burial = float(val_cfg.get("min_ligand_burial_pct", 85.0))
    min_switch_pass = float(val_cfg.get("min_allosteric_switch_for_pass", 20.0))
    min_delta_photo = float(val_cfg.get("min_delta_photophysics_for_pass", -5.0))
    require_b2 = bool(val_cfg.get("require_boltz2_for_pass", True))
    require_allo = bool(val_cfg.get("require_allostery_for_pass", True))

    # Détecter si Boltz-2 / Allostérie ont réellement tourné dans ce run : évite les faux rejets
    # quand le binaire boltz est absent ou le module désactivé, tout en bloquant tout PASS non testé.
    boltz2_ran = any(
        (r.boltz2_consensus_score is not None or r.boltz2_plddt is not None)
        for r in validation_results
    )
    allostery_ran = any(
        r.allosteric_switch_score is not None
        for r in validation_results
    )

    demoted = 0
    for res in validation_results:
        reasons: list[str] = []
        if has_metal_target and res.n_metal_coord < min_metal_bonds:
            reasons.append(f"Metal={res.n_metal_coord} (< {min_metal_bonds} liaisons)")
        if res.target_reporter_dist_a is not None and res.target_reporter_dist_a > max_tgt_rep_dist:
            reasons.append(f"Met-Lig={res.target_reporter_dist_a:.1f}Å (>{max_tgt_rep_dist:.1f}Å)")

        has_b2 = (res.boltz2_consensus_score is not None or res.boltz2_plddt is not None)
        if require_b2 and boltz2_ran and not has_b2:
            reasons.append("Boltz2=N/A (non validé orthogonalement)")
        if res.boltz2_metal_shift_a is not None and res.boltz2_metal_shift_a > max_b2_met_shift:
            reasons.append(f"Boltz2 MetΔ={res.boltz2_metal_shift_a:.2f}Å (>{max_b2_met_shift:.1f}Å)")
        if res.boltz2_ligand_shift_a is not None and res.boltz2_ligand_shift_a > max_b2_lig_shift:
            reasons.append(f"Boltz2 LigΔ={res.boltz2_ligand_shift_a:.2f}Å (>{max_b2_lig_shift:.1f}Å)")
        if res.boltz2_bind_prob is not None and res.boltz2_bind_prob < min_b2_bind_prob:
            # Zone grise scientifiquement encadrée pour protéines de novo sans MSA (Boltz-2 single-sequence) :
            # si 0.35 <= P(bind) < 0.45 MAIS double preuve orthogonale forte (LigΔ <= 1.5 Å, MetΔ <= 1.5 Å,
            # ΔG <= -6.8 kcal/mol soit Kd <= 10 µM), on laisse le juge physique OpenMM MD trancher
            # (qui exigera alors des bornes MD renforcées : Holo Lig <= 3.5 Å et MD_Score >= 45).
            b2_cfg = cfg.get("boltz2", {}) or {}
            is_single_seq_b2 = not bool(b2_cfg.get("use_msa_server", False))
            allow_gray_zone = bool(val_cfg.get("boltz2_denovo_gray_zone", True))
            strong_cross_proof = (
                is_single_seq_b2
                and allow_gray_zone
                and float(res.boltz2_bind_prob) >= 0.35
                and res.boltz2_ligand_shift_a is not None
                and float(res.boltz2_ligand_shift_a) <= 1.5
                and (res.boltz2_metal_shift_a is None or float(res.boltz2_metal_shift_a) <= 1.5)
                and res.boltz2_delta_g_kcal is not None
                and float(res.boltz2_delta_g_kcal) <= -6.8
            )
            if strong_cross_proof:
                res.metadata["boltz2_gray_zone_pending_md"] = True
            else:
                reasons.append(f"Boltz2 P(bind)={res.boltz2_bind_prob:.2f} (<{min_b2_bind_prob:.2f})")

        if is_biosensor_run:
            eff_photo, photo_src = compute_effective_photophysics_score(res)
            if eff_photo is not None and eff_photo < min_holo_photo:
                reasons.append(f"Photo={eff_photo:.1f} [{photo_src}] (<{min_holo_photo:.0f}, fluorophore tordu/éteint)")
            if (
                min_ligand_burial > 0.0
                and res.ligand_burial_pct is not None
                and float(res.ligand_burial_pct) > 0.0
                and float(res.ligand_burial_pct) < min_ligand_burial
            ):
                reasons.append(
                    f"Burial={res.ligand_burial_pct:.1f}% (<{min_ligand_burial:.0f}%, poche trop exposée au solvant)"
                )
            if require_allo and allostery_ran and res.allosteric_switch_score is None:
                reasons.append("Allostérie ON/OFF=N/A (non testé)")
            if res.allosteric_switch_score is not None and res.allosteric_switch_score < min_switch_pass:
                reasons.append(f"Switch={res.allosteric_switch_score:.1f} (<{min_switch_pass:.0f})")
            if res.delta_photophysics_on_off is not None and res.delta_photophysics_on_off < min_delta_photo:
                reasons.append(f"ΔPhoto={res.delta_photophysics_on_off:+.1f} (switch inversé <{min_delta_photo:+.0f})")

        if reasons:
            res.metadata["biosensor_gate_reasons"] = "; ".join(reasons)
            if res.passed:
                res.passed = False
                demoted += 1
                logger.warning(
                    "  🛡️ [GATE ANTI-ILLUSION] %s rétrogradé PASS → FAIL : %s",
                    res.sequence.name,
                    "; ".join(reasons),
                )
        else:
            res.metadata["biosensor_gate_reasons"] = "OK"
    return demoted


def apply_post_md_biosensor_gate(
    validation_results: list[ValidationResult],
    cfg               : dict[str, Any],
    logger            : logging.Logger,
) -> int:
    """
    Garde-fou physique **post-OpenMM MD (Module 4)** : rétrograde ``PASS → FAIL`` tout
    candidat évalué en dynamique moléculaire à 310 K qui expulse son fluorophore
    (``md_holo_lig_rmsd_a > 4.0 Å``), se déplie (``md_holo_prot_rmsd_a > 3.5 Å``) ou
    obtient un ``md_stability_score < 35.0``.
    """
    val_cfg = cfg.get("validation", {}) or {}
    if not bool(val_cfg.get("biosensor_integrity_gate", True)):
        return 0

    max_md_lig = float(val_cfg.get("max_md_holo_lig_rmsd_a", 4.0))
    max_md_prot = float(val_cfg.get("max_md_holo_prot_rmsd_a", 3.5))
    min_md_score = float(val_cfg.get("min_md_stability_score_for_pass", 35.0))
    min_md_photo = float(val_cfg.get("min_md_holo_photophysics", 30.0))

    demoted = 0
    for res in validation_results:
        gray_zone_md = bool(res.metadata.get("boltz2_gray_zone_pending_md"))
        if (
            res.md_holo_lig_rmsd_a is None
            and res.md_holo_prot_rmsd_a is None
            and res.md_stability_score is None
            and res.md_holo_photo_mean is None
        ):
            # Un candidat en zone grise Boltz-2 P(bind) ∈ [0.35, 0.45) ne peut jamais rester PASS sans preuve MD !
            if gray_zone_md and res.passed:
                res.passed = False
                demoted += 1
                msg = f"Boltz2 P(bind)={res.boltz2_bind_prob:.2f} (<0.45, non confirmé par MD)"
                res.metadata["md_gate_reasons"] = msg
                logger.warning("  🛡️ [GATE POST-MD] %s rétrogradé PASS → FAIL : %s", res.sequence.name, msg)
            continue
        eff_max_md_lig = min(max_md_lig, 3.5) if gray_zone_md else max_md_lig
        eff_min_md_score = max(min_md_score, 45.0) if gray_zone_md else min_md_score
        md_reasons: list[str] = []
        if res.md_holo_lig_rmsd_a is not None and float(res.md_holo_lig_rmsd_a) > eff_max_md_lig:
            md_reasons.append(f"MD_Holo_Lig={res.md_holo_lig_rmsd_a:.2f}Å (>{eff_max_md_lig:.1f}Å)")
        if res.md_holo_prot_rmsd_a is not None and float(res.md_holo_prot_rmsd_a) > max_md_prot:
            md_reasons.append(f"MD_Holo_Prot={res.md_holo_prot_rmsd_a:.2f}Å (>{max_md_prot:.1f}Å)")
        if res.md_stability_score is not None and float(res.md_stability_score) < eff_min_md_score:
            md_reasons.append(f"MD_Score={res.md_stability_score:.1f} (<{eff_min_md_score:.0f})")
        if res.md_holo_photo_mean is not None and float(res.md_holo_photo_mean) < min_md_photo:
            std_s = (
                f", σ={res.metadata['md_holo_twist_std_deg']:.1f}°"
                if res.metadata.get("md_holo_twist_std_deg") is not None
                else ""
            )
            md_reasons.append(f"MD_Photo={res.md_holo_photo_mean:.1f} (<{min_md_photo:.0f}{std_s})")

        if md_reasons:
            prev = str(res.metadata.get("biosensor_gate_reasons", "") or "").strip()
            joined = "; ".join(md_reasons)
            res.metadata["biosensor_gate_reasons"] = f"{prev}; {joined}" if (prev and prev != "OK") else joined
            if res.passed:
                res.passed = False
                demoted += 1
                logger.warning(
                    "  🛡️ [GATE POST-MD] %s rétrogradé PASS → FAIL : %s",
                    res.sequence.name,
                    joined,
                )
    return demoted


def run_unconstrained_chai_verification(
    validation_results: list[ValidationResult],
    ligand_file       : Path,
    target_pdb        : Path,
    output_dir        : Path,
    dry_run           : bool,
    cfg               : dict[str, Any],
    logger            : logging.Logger,
) -> list[ValidationResult]:
    """
    Passe de vérification **Chai-1 sans aucune contrainte géométrique** (``constraint_path=None``)
    sur les **Top-K** (défaut `3`) meilleurs finalistes de lignées distinctes lorsque des
    contraintes métalliques ont été utilisées en Holo, afin d'écarter tout biais circulaire
    et de vérifier que la séquence encode réellement le site métallique de façon autonome.
    """
    from optobind_ai.utils.io_helpers import candidate_ranking_key, select_diverse_top_k

    val_cfg = cfg.get("validation", {}) or {}
    top_k = int(val_cfg.get("unconstrained_verify_top_k", 3))
    if top_k <= 0 or not validation_results:
        return validation_results

    has_metal = bool(target_pdb and Path(target_pdb).is_file() and detect_target_metals(Path(target_pdb)))
    if not has_metal:
        return validation_results

    ranked = sorted(
        [v for v in validation_results if v.pdb_path and Path(v.pdb_path).is_file()] or list(validation_results),
        key=candidate_ranking_key,
        reverse=True,
    )
    finalists = select_diverse_top_k(ranked, top_k=top_k)
    if not finalists:
        return validation_results

    logger.info(
        "  ▸ [VÉRIFICATION SANS CONTRAINTES] Repliement Chai-1 libre (constraint_path=None) sur Top-%d finaliste(s) :",
        len(finalists),
    )

    if dry_run:
        for cand in finalists:
            u_mrmsd = round(float(cand.motif_rmsd if cand.motif_rmsd != float("inf") else 0.75) + 0.12, 2)
            u_metal = max(0, int(cand.n_metal_coord or 0))
            cand.metadata["unconstrained_motif_rmsd"] = u_mrmsd
            cand.metadata["unconstrained_metal_coord"] = u_metal
            cand.metadata["unconstrained_plddt"] = round(float(cand.plddt_mean or 90.0), 1)
            logger.info(
                "    ✓ [DRY-RUN UNCONSTRAINED] %s | pLDDT=%.1f | mRMSD_libre=%.2f Å | Metal_libre=%d liaisons",
                cand.sequence.name, cand.metadata["unconstrained_plddt"], u_mrmsd, u_metal,
            )
        return validation_results

    import json as _json

    af_cfg = cfg.get("alphafold", {}) or {}
    recycles = int(af_cfg.get("num_trunk_recycles", 1))
    samples = int(af_cfg.get("num_diffn_samples", 3))
    diffn_steps = max(50, int(af_cfg.get("num_diffn_timesteps", 200)))
    use_esm = bool(af_cfg.get("use_esm_embeddings", True))

    ligand_smiles = _sdf_to_smiles(ligand_file, logger) if (ligand_file and Path(ligand_file).is_file()) else ""
    fasta_dir = output_dir.parent / "fasta"
    fasta_dir.mkdir(parents=True, exist_ok=True)
    tasks: list[dict[str, str]] = []
    task_map: dict[str, ValidationResult] = {}

    for cand in finalists:
        t_key = f"{cand.sequence.name}__unconstrained"
        fa_p = fasta_dir / f"{t_key}.fasta"
        _write_chai_fasta(
            fasta_path=fa_p,
            protein_seq=cand.sequence.sequence,
            ligand_smiles=ligand_smiles,
            target_pdb=target_pdb,
        )
        out_p = output_dir / t_key
        tasks.append({"name": t_key, "fasta": fa_p.as_posix(), "out": out_p.as_posix()})
        task_map[t_key] = cand

    max_len = max((len(c.sequence.sequence) for c in finalists), default=150)
    n_unc_workers = _detect_optimal_chai_workers(
        len(tasks), max_len, use_cuda=bool(af_cfg.get("use_cuda", True)), cfg=af_cfg
    )
    unc_shards = _shard_tasks_for_workers(tasks, n_unc_workers)
    n_active_unc = len(unc_shards)
    prelude = _chai_vram_cache_prelude(max_len)
    base_env = _resolve_chai_env()
    threads_per_w = max(1, (os.cpu_count() or 4) // max(1, n_active_unc))
    base_env["OMP_NUM_THREADS"] = str(threads_per_w)
    base_env["MKL_NUM_THREADS"] = str(threads_per_w)

    def _build_unc_py(sf_path: Path) -> str:
        return f"""
try:
{textwrap.indent(prelude, "    ")}
except Exception as exc:
    print(f"UNC_INIT_FAIL: {{exc}}", file=sys.stderr, flush=True)
    sys.exit(1)

with open('{sf_path.as_posix()}', 'r', encoding='utf-8') as f:
    task_list = json.load(f)

for t in task_list:
    out_p = pathlib.Path(t['out'])
    if out_p.exists():
        shutil.rmtree(out_p, ignore_errors=True)
    out_p.mkdir(parents=True, exist_ok=True)
    try:
        cands = run_inference(
            fasta_file=pathlib.Path(t['fasta']),
            output_dir=out_p,
            device=chai_device,
            constraint_path=None,
            num_trunk_recycles={recycles},
            num_diffn_timesteps={diffn_steps},
            num_diffn_samples={samples},
            use_esm_embeddings={use_esm},
            low_memory=not is_high_vram,
        )
        del cands
    except Exception as exc:
        print(f"UNC_FAIL:{{t['name']}}:{{exc}}", file=sys.stderr, flush=True)
"""

    if n_active_unc <= 1:
        sf = fasta_dir / "unconstrained_tasks.json"
        sf.write_text(_json.dumps(tasks), encoding="utf-8")
        try:
            proc_res = subprocess.run([sys.executable, "-u", "-c", _build_unc_py(sf)], env=base_env, check=False, capture_output=True, text=True)
            if proc_res.returncode != 0 and proc_res.stderr:
                logger.warning("  ⚠️ [UNCONSTRAINED] Code retour %d : %s", proc_res.returncode, proc_res.stderr.strip()[-200:])
        except Exception as exc:
            logger.warning("  ⚠️ [UNCONSTRAINED] Vérification libre interrompue : %s", exc)
            return validation_results
    else:
        logger.info("  ⚡ [UNCONSTRAINED BATCH] %d worker(s) Chai-1 parallèles pour %d finaliste(s)...", n_active_unc, len(tasks))
        procs: list[subprocess.Popen] = []
        try:
            for w_i, shard in enumerate(unc_shards):
                sf_i = fasta_dir / f"unconstrained_tasks_w{w_i}.json"
                sf_i.write_text(_json.dumps(shard), encoding="utf-8")
                procs.append(
                    subprocess.Popen(
                        [sys.executable, "-u", "-c", _build_unc_py(sf_i)],
                        stdout=subprocess.PIPE,
                        stderr=subprocess.STDOUT,
                        text=True,
                        env=base_env,
                    )
                )
            for p_obj in procs:
                out_txt, _ = p_obj.communicate()
                if p_obj.returncode != 0 and out_txt:
                    logger.warning("  ⚠️ [UNCONSTRAINED] Worker code %d : %s", p_obj.returncode, out_txt.strip()[-200:])
        except Exception as exc:
            logger.warning("  ⚠️ [UNCONSTRAINED] Vérification libre interrompue : %s", exc)
            return validation_results

    for t_key, cand in task_map.items():
        t_dir = output_dir / t_key
        if not t_dir.is_dir():
            continue
        best_idx = _select_best_chai_model_idx(t_dir)
        cif_f = _find_prediction_file(t_dir, [f"pred.model_idx_{best_idx}.cif", "*.cif"])
        pred_pdb = t_dir / "pred.pdb"
        if cif_f and cif_f.is_file() and not pred_pdb.is_file():
            try:
                import gemmi
                doc = gemmi.cif.read_file(str(cif_f))
                st = gemmi.make_structure_from_block(doc.sole_block())
                st.write_minimal_pdb(str(pred_pdb))
            except Exception as exc:
                logger.debug("  [UNCONSTRAINED] Conversion CIF→PDB échouée (%s) : %s", cif_f.name, exc)
                continue
        if not pred_pdb.is_file():
            continue
        u_plddt_vals = _parse_plddt_from_pdb(pred_pdb, logger)
        u_plddt = (sum(u_plddt_vals) / len(u_plddt_vals)) if u_plddt_vals else 0.0
        met_info = analyze_metal_coordination(pred_pdb, logger=logger)
        u_metal = int(met_info.get("coordination_number", 0))
        u_mrmsd = float("inf")
        if cand.pdb_path and Path(cand.pdb_path).is_file():
            try:
                u_mrmsd = float(_compute_rmsd(reference_pdb=Path(cand.pdb_path), predicted_pdb=pred_pdb, logger=logger))
            except Exception:
                u_mrmsd = float("inf")
        cand.metadata["unconstrained_plddt"] = round(u_plddt, 1)
        cand.metadata["unconstrained_metal_coord"] = u_metal
        cand.metadata["unconstrained_motif_rmsd"] = round(u_mrmsd, 2) if u_mrmsd != float("inf") else None
        logger.info(
            "    ✓ [UNCONSTRAINED] %s | pLDDT=%.1f | RMSD(libre↔contraint)=%s Å | Metal_libre=%d liaisons",
            cand.sequence.name,
            u_plddt,
            f"{u_mrmsd:.2f}" if u_mrmsd != float("inf") else "N/A",
            u_metal,
        )
    return validation_results

