#!/usr/bin/env python3
"""
OptoBind-AI — Script d'orchestration principal
=================================================
Pipeline de design de novo de biosenseurs optiques (Zn²⁺ / DFHBI-1T à pH 7.4).

Enchaîne séquentiellement :
  1. RFdiffusion All-Atom  → génération des squelettes 3D
  2. ProteinMPNN           → optimisation des séquences
  3. AlphaFold 3 / Chai-1  → validation structurale et scoring

Usage
-----
    python orchestrator.py --target inputs/targets/zn2+_site.pdb \
                           --ligand  inputs/ligands/DFHBI-1T.sdf  \
                           --config  inputs/configs/default.yaml

Auteur  : OptoBind-AI Team
Version : 0.1.0
"""

from __future__ import annotations

# Patch de rétrocompatibilité Python 3.10+ (pour dgl et dépendances anciennes)
import collections
import collections.abc
for _attr in ("Mapping", "Iterable", "Sequence", "MutableMapping", "Callable"):
    if not hasattr(collections, _attr) and hasattr(collections.abc, _attr):
        setattr(collections, _attr, getattr(collections.abc, _attr))

import argparse
import logging
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

# Sur Windows, redirection transparente vers l'environnement WSL2 Ubuntu
# qui contient PyTorch, DGL et toutes les dépendances GPU/Linux du pipeline.
# La redirection se fait TOUJOURS sur Windows sauf si on est déjà dans WSL2.
if sys.platform == "win32" and "--wsl-passthrough" not in sys.argv and not os.environ.get("OPTOBIND_NO_WSL_REDIRECT"):
    if shutil.which("wsl"):
        cur_dir = str(Path.cwd().resolve())
        drive = cur_dir[0].lower()
        subpath = cur_dir[2:].replace("\\", "/")
        wsl_dir = f"/mnt/{drive}{subpath}"
        wsl_py_probe = (
            'if [ -n "$OPTOBIND_WSL_PYTHON" ] && [ -x "$OPTOBIND_WSL_PYTHON" ]; then echo "$OPTOBIND_WSL_PYTHON"; '
            'else for d in "$HOME/miniconda3" "$HOME/miniforge3" "$HOME/anaconda3" "/opt/conda"; do '
            'if [ -x "$d/envs/optobind-ai/bin/python" ]; then echo "$d/envs/optobind-ai/bin/python"; break; fi; done; fi'
        )
        check_env = subprocess.run(
            ["wsl", "-d", "Ubuntu", "-e", "bash", "-c", wsl_py_probe],
            capture_output=True, text=True,
        )
        wsl_python = check_env.stdout.strip().splitlines()[0].strip() if check_env.stdout.strip() else ""
        if wsl_python:
            subprocess.run([
                "wsl", "-d", "Ubuntu", "-e", "bash", "-c",
                f"ln -sfn '{wsl_dir}' /tmp/optobind_project"
            ], check=False)

            def _win_to_wsl_arg(arg: str) -> str:
                s = arg.replace("\\", "/")
                if len(s) >= 3 and s[1] == ":" and s[2] == "/":
                    return f"/mnt/{s[0].lower()}{s[2:]}"
                return s

            safe_args = [_win_to_wsl_arg(a) for a in sys.argv[1:]]
            cli_args = " ".join(f'"{a}"' for a in safe_args)
            print("[OptoBind-AI] Redirection vers WSL2 Ubuntu (env: optobind-ai)...")
            cmd = [
                "wsl", "-d", "Ubuntu", "-e", "bash", "-c",
                f"cd /tmp/optobind_project && PYTHONIOENCODING=utf-8 "
                f"'{wsl_python}' orchestrator.py {cli_args}"
            ]
            ret = subprocess.run(cmd)
            sys.exit(ret.returncode)
        else:
            print("[AVERTISSEMENT] Environnement WSL2 optobind-ai introuvable. "
                  "Execution locale (modules GPU desactives).")
    else:
        print("[AVERTISSEMENT] WSL2 non detecte. Execution locale.")

from optobind_ai.utils.config     import load_config, validate_config
from optobind_ai.utils.logger     import setup_logger
from optobind_ai.utils.io_helpers import ensure_output_dirs, copy_inputs_snapshot
from optobind_ai.modules.scaffolding   import run_rfdiffusion, _build_contigs
from optobind_ai.modules.sequencing    import run_proteinmpnn
from optobind_ai.modules.validation    import run_alphafold, run_differential_allostery_validation
from optobind_ai.modules.reporting     import build_report, print_summary
from optobind_ai.modules.biophysics    import smart_pre_filter_sequences


# ──────────────────────────────────────────────────────────────────────────────
# CLI
# ──────────────────────────────────────────────────────────────────────────────

def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="orchestrator",
        description="OptoBind-AI — Pipeline de design de novo de biosenseurs optiques",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument(
        "--target", "-t",
        type=Path,
        default=None,
        help="Fichier PDB de la cible (ex: site Zn²⁺). Si omis, lu depuis config ou défaut.",
    )
    parser.add_argument(
        "--ligand", "-l",
        type=Path,
        default=None,
        help="Fichier SDF/PDB du fluorophore (ex: DFHBI-1T). Si omis, lu depuis config ou défaut.",
    )
    parser.add_argument(
        "--config", "-c",
        type=Path,
        default=Path("inputs/configs/default.yaml"),
        help="Fichier YAML de configuration du pipeline.",
    )
    parser.add_argument(
        "--output-dir", "-o",
        type=Path,
        default=Path("outputs"),
        help="Répertoire racine des sorties.",
    )
    parser.add_argument(
        "--run-id",
        type=str,
        default=None,
        help="Identifiant unique du run (généré automatiquement si absent).",
    )
    parser.add_argument(
        "--skip-validation",
        action="store_true",
        help="Sauter l'étape AlphaFold (pour des tests rapides).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Simuler l'exécution sans appeler les outils externes.",
    )
    parser.add_argument(
        "--lead-opt-bundle",
        type=Path,
        default=None,
        help="Chemin vers un bundle JSON de Lead Optimization (reprise directe d'un candidat en Maturation + Boltz-2 + MD).",
    )
    parser.add_argument(
        "--verbose", "-v",
        action="store_true",
        help="Mode verbeux (niveau DEBUG).",
    )
    return parser.parse_args()


# ──────────────────────────────────────────────────────────────────────────────
# Orchestrateur principal
# ──────────────────────────────────────────────────────────────────────────────

def main() -> int:
    args = parse_args()

    # ── 0. Initialisation ────────────────────────────────────────────────────
    run_id = args.run_id or f"run_{int(time.time())}"
    logger = setup_logger(
        name="optobind",
        log_dir=args.output_dir / "logs",
        run_id=run_id,
        verbose=args.verbose,
    )
    logger.info("=" * 60)
    logger.info(f"  OptoBind-AI  |  Run ID : {run_id}")
    logger.info("=" * 60)

    # ── 1. Chargement et validation de la configuration ───────────────────────
    logger.info("[CONFIG] Chargement de la configuration depuis %s", args.config)
    cfg = load_config(args.config)
    validate_config(cfg)

    n_variants  : int   = cfg["design"]["n_variants"]
    backbone_len: tuple = (cfg["design"]["min_length"], cfg["design"]["max_length"])
    ph_target   : float = cfg["design"]["pH"]

    logger.info(
        "[CONFIG] n_variants=%d | longueur=[%d-%d] AA | pH=%.1f",
        n_variants, *backbone_len, ph_target,
    )

    # ── 2. Vérification des fichiers d'entrée ─────────────────────────────────
    target_path = args.target or Path(cfg.get("inputs", {}).get("target", "inputs/targets/zn2+_site.pdb"))
    ligand_path = args.ligand or Path(cfg.get("inputs", {}).get("ligand", "inputs/ligands/DFHBI-1T.sdf"))

    for label, path in [("Cible (target)", target_path), ("Fluorophore (ligand)", ligand_path)]:
        if not path.exists():
            logger.error("[INPUT] Fichier introuvable : %s → %s", label, path)
            return 1
        logger.info("[INPUT] %s : %s  ✓", label, path)

    # ── 3. Création des répertoires de sortie ─────────────────────────────────
    out_dirs = ensure_output_dirs(args.output_dir, run_id)
    copy_inputs_snapshot(
        target=target_path,
        ligand=ligand_path,
        config=args.config,
        dest=out_dirs["inputs_snapshot"],
    )
    logger.info("[SETUP] Répertoires de sortie initialisés sous %s/", args.output_dir / run_id)

    # ══════════════════════════════════════════════════════════════════════════
    # MODE LEAD OPTIMIZATION (reprise directe depuis un candidat existant)
    # ══════════════════════════════════════════════════════════════════════════
    lead_opt_mode = False
    scaffolds = []
    sequences = []
    validation_results = []
    resolved_contigs = _build_contigs(cfg.get("rfdiffusion", {}), backbone_len, target_pdb=target_path)

    if args.lead_opt_bundle is not None:
        import json as _json
        from optobind_ai.utils.io_helpers import (
            DesignedSequence,
            Scaffold,
            ValidationResult,
            count_pdb_residues,
        )

        bundle_path = Path(args.lead_opt_bundle)
        if not bundle_path.is_file():
            logger.error("[LEAD-OPT] Bundle JSON introuvable : %s", bundle_path)
            return 1
        bundle = _json.loads(bundle_path.read_text(encoding="utf-8"))
        cand_name = str(bundle.get("candidate_name") or f"{run_id}_lead_000_seq_01")
        seq_str = str(bundle.get("sequence") or "").strip().upper()
        holo_src = Path(str(bundle.get("holo_pdb") or ""))
        if not holo_src.is_absolute():
            holo_src = (bundle_path.parent / holo_src).resolve()
        if not holo_src.is_file() or not seq_str:
            logger.error("[LEAD-OPT] PDB Holo ou séquence manquante dans le bundle (%s).", holo_src)
            return 1

        lead_opt_mode = True
        logger.info("")
        logger.info("┌─ MODE LEAD OPTIMIZATION : Reprise directe depuis %s ─", cand_name)

        cand_dir = out_dirs["pdbs"] / cand_name
        cand_dir.mkdir(parents=True, exist_ok=True)
        parent_holo_pdb = cand_dir / "pred.pdb"
        shutil.copy2(holo_src, parent_holo_pdb)

        apo_raw = str(bundle.get("apo_pdb") or "").strip()
        if apo_raw:
            apo_src = Path(apo_raw)
            if not apo_src.is_absolute():
                apo_src = (bundle_path.parent / apo_src).resolve()
            if apo_src.is_file():
                apo_dir = out_dirs["pdbs"] / f"{cand_name}__apo"
                apo_dir.mkdir(parents=True, exist_ok=True)
                shutil.copy2(apo_src, apo_dir / "pred.pdb")

        b2_raw = str(bundle.get("boltz2_pdb") or "").strip()
        if b2_raw:
            b2_src = Path(b2_raw)
            if not b2_src.is_absolute():
                b2_src = (bundle_path.parent / b2_src).resolve()
            if b2_src.is_file():
                shutil.copy2(b2_src, cand_dir / "boltz2_pred.pdb")

        parent_fa = out_dirs["fasta"] / f"{cand_name}.fasta"
        parent_fa.write_text(f">{cand_name}\n{seq_str}\n", encoding="utf-8")

        m = bundle.get("parent_metrics") or {}

        def _opt_f(k: str) -> float | None:
            v = m.get(k)
            if v is None or v == "" or str(v).upper() == "N/A":
                return None
            try:
                return float(str(v).replace("%", "").strip())
            except ValueError:
                return None

        n_res_p = count_pdb_residues(parent_holo_pdb) or len(seq_str)
        parent_scaf = Scaffold(
            index=0,
            pdb_path=parent_holo_pdb,
            run_id=run_id,
            n_residues=n_res_p,
            metadata={"lead_opt_parent": cand_name, "root_scaffold_id": 0},
        )
        parent_seq = DesignedSequence(
            index=1,
            scaffold=parent_scaf,
            sequence=seq_str,
            fasta_path=parent_fa,
            mpnn_score=_opt_f("mpnn_score") or 0.5,
            metadata={"lead_opt_parent": cand_name},
        )
        parent_val = ValidationResult(
            sequence=parent_seq,
            pdb_path=parent_holo_pdb,
            plddt_mean=_opt_f("plddt_mean") or 90.0,
            plddt_pocket=_opt_f("plddt_pocket") or (_opt_f("plddt_mean") or 90.0),
            ptm=_opt_f("ptm") or 0.85,
            iptm=_opt_f("iptm") or 0.70,
            rmsd=_opt_f("rmsd_angstrom") or 0.6,
            motif_rmsd=_opt_f("motif_rmsd_angstrom") or 0.4,
            ligand_burial_pct=_opt_f("ligand_burial_pct") or 75.0,
            n_metal_coord=int(_opt_f("n_metal_coord") or 0),
            target_reporter_dist_a=_opt_f("target_reporter_dist_a"),
            photophysics_score=_opt_f("photophysics_score"),
            allosteric_switch_score=_opt_f("allosteric_switch_score"),
            delta_photophysics_on_off=_opt_f("delta_photophysics_on_off"),
            delta_burial_pct=_opt_f("delta_burial_pct"),
            boltz2_plddt=_opt_f("boltz2_plddt"),
            boltz2_iptm=_opt_f("boltz2_iptm"),
            boltz2_chai_rmsd=_opt_f("boltz2_chai_rmsd"),
            boltz2_ligand_shift_a=_opt_f("boltz2_ligand_shift_a"),
            boltz2_metal_shift_a=_opt_f("boltz2_metal_shift_a"),
            boltz2_bind_prob=_opt_f("boltz2_bind_prob"),
            boltz2_delta_g_kcal=_opt_f("boltz2_delta_g_kcal"),
            boltz2_kd_um=_opt_f("boltz2_kd_um"),
            boltz2_consensus_score=_opt_f("boltz2_consensus_score"),
            boltz2_apo_bind_prob=_opt_f("boltz2_apo_bind_prob"),
            boltz2_apo_delta_g_kcal=_opt_f("boltz2_apo_delta_g_kcal"),
            boltz2_apo_kd_um=_opt_f("boltz2_apo_kd_um"),
            boltz2_delta_bind_prob=_opt_f("boltz2_delta_bind_prob"),
            boltz2_delta_delta_g_kcal=_opt_f("boltz2_delta_delta_g_kcal"),
            boltz2_kd_ratio_apo_holo=_opt_f("boltz2_kd_ratio_apo_holo"),
            composite_score=_opt_f("composite_score") or 80.0,
            passed=str(m.get("passed", "")).lower() == "true",
        )
        scaffolds = [parent_scaf]
        sequences = [parent_seq]
        validation_results = [parent_val]
        cfg.setdefault("refinement", {})["enabled"] = True
        cfg["refinement"]["boltz2_maturation"] = True
        cfg["refinement"]["always_run_maturation"] = True
        logger.info(
            "  ✓ Parent %s chargé (%d AA | pLDDT=%.1f | Photo=%s | Switch=%s | B2=%s) → saut direct vers Boltz-2 / Maturation / MD.",
            cand_name,
            len(seq_str),
            parent_val.plddt_mean,
            f"{parent_val.photophysics_score:.1f}" if parent_val.photophysics_score is not None else "N/A",
            f"{parent_val.allosteric_switch_score:.1f}" if parent_val.allosteric_switch_score is not None else "N/A",
            f"{parent_val.boltz2_consensus_score:.1f}" if parent_val.boltz2_consensus_score is not None else "N/A",
        )
    else:
        # ══════════════════════════════════════════════════════════════════════════
        # MODULE 1 — Génération du squelette (RFdiffusion All-Atom)
        # ══════════════════════════════════════════════════════════════════════════
        logger.info("")
        logger.info("┌─ MODULE 1 : Génération 3D (BoltzGen / RFdiffusion / BindCraft) ─")
        t0 = time.time()
        scaffolds = run_rfdiffusion(
            target_pdb   = target_path,
            ligand_file  = ligand_path,
            output_dir   = out_dirs["pdbs"],
            n_variants   = n_variants,
            backbone_len = backbone_len,
            ph           = ph_target,
            dry_run      = args.dry_run,
            cfg          = cfg.get("rfdiffusion", {}),
            logger       = logger,
        )
        logger.info("└─ Scaffolding terminé en %.1fs — %d squelettes générés.", time.time() - t0, len(scaffolds))

        if not scaffolds:
            logger.error("[ERROR] Aucun squelette généré. Arrêt du pipeline.")
            return 1

        resolved_contigs = _build_contigs(cfg.get("rfdiffusion", {}), backbone_len, target_pdb=target_path)

        # ══════════════════════════════════════════════════════════════════════════
        # MODULE 2 — Design des séquences (ProteinMPNN / LigandMPNN)
        # ══════════════════════════════════════════════════════════════════════════
        logger.info("")
        logger.info("┌─ MODULE 2 : Séquençage (ProteinMPNN / LigandMPNN) ──────────")
        t0 = time.time()
        sequences = run_proteinmpnn(
            scaffolds   = scaffolds,
            output_dir  = out_dirs["fasta"],
            ph          = ph_target,
            dry_run     = args.dry_run,
            cfg         = {**cfg.get("proteinmpnn", {}),
                           "contigs": resolved_contigs,
                           "target_pdb": target_path,
                           "ligand_file": ligand_path},
            logger      = logger,
        )
        logger.info("└─ Séquençage terminé en %.1fs — %d séquences optimisées.", time.time() - t0, len(sequences))

    # ══════════════════════════════════════════════════════════════════════════
    # MODULE 3 — Validation structurale (AlphaFold 3 / Chai-1)
    # ══════════════════════════════════════════════════════════════════════════
    if not args.skip_validation:
        val_cfg = {
            **cfg.get("validation", {}),
            **cfg.get("alphafold", {}),
            "contigs": resolved_contigs,
        }

        if not lead_opt_mode:
            # ── Smart Pre-Filter Universel CPU (0 ms) avant envoi sur GPU ────────
            logger.info("")
            seqs_to_validate, rejected_seqs = smart_pre_filter_sequences(
                sequences  = sequences,
                target_pdb = target_path,
                cfg        = cfg,
                logger     = logger,
            )
            for rej_seq, reason in rejected_seqs:
                rej_seq.metadata["rejection_reason"] = reason

            logger.info("")
            logger.info("┌─ MODULE 3 : Validation (AlphaFold 3 / Chai-1) ──────────────")
            t0 = time.time()
            validation_results = run_alphafold(
                sequences   = seqs_to_validate,
                ligand_file = ligand_path,
                target_pdb  = target_path,
                output_dir  = out_dirs["pdbs"],
                dry_run     = args.dry_run,
                cfg         = val_cfg,
                logger      = logger,
            )
            logger.info("└─ Validation terminée en %.1fs.", time.time() - t0)

            # ── MODULE 3-Refine : Boucle Itérative d'Affinement Ciblé (Auto-Refine) ──
            if validation_results and cfg.get("refinement", {}).get("enabled", True):
                from optobind_ai.modules.refinement import run_iterative_refinement
                logger.info("")
                logger.info("┌─ MODULE 3-Refine : Affinement Itératif (Auto-Refine) ───────")
                t_ref = time.time()
                scaffolds, sequences, validation_results = run_iterative_refinement(
                    validation_results = validation_results,
                    scaffolds          = scaffolds,
                    sequences          = sequences,
                    target_pdb         = target_path,
                    ligand_file        = ligand_path,
                    pdbs_dir           = out_dirs["pdbs"],
                    fasta_dir          = out_dirs["fasta"],
                    resolved_contigs   = resolved_contigs,
                    run_id             = run_id,
                    dry_run            = args.dry_run,
                    cfg                = cfg,
                    logger             = logger,
                )
                logger.info("└─ Affinement itératif terminé en %.1fs.", time.time() - t_ref)

                # Polissage ciblé SolubleMPNN uniquement si un champion présente un patch hydrophobe SAP >= 0.45
                if cfg.get("refinement", {}).get("surface_soluble_polish", True):
                    from optobind_ai.modules.refinement import run_surface_soluble_polish
                    scaffolds, sequences, validation_results = run_surface_soluble_polish(
                        validation_results = validation_results,
                        scaffolds          = scaffolds,
                        sequences          = sequences,
                        target_pdb         = target_path,
                        ligand_file        = ligand_path,
                        pdbs_dir           = out_dirs["pdbs"],
                        fasta_dir          = out_dirs["fasta"],
                        resolved_contigs   = resolved_contigs,
                        run_id             = run_id,
                        dry_run            = args.dry_run,
                        cfg                = cfg,
                        logger             = logger,
                    )

        # ── MODULE 3bis : Validation Différentielle Apo/Holo (ON/OFF) & Sélectivité ──
        if (
            validation_results
            and cfg.get("allostery", {}).get("enabled", True)
            and not (lead_opt_mode and all(v.allosteric_switch_score is not None for v in validation_results))
        ):
            logger.info("")
            logger.info("┌─ MODULE 3bis : Allostérie ON/OFF (Apo/Holo) & Sélectivité ──")
            t_allo = time.time()
            run_differential_allostery_validation(
                validation_results = validation_results,
                ligand_file        = ligand_path,
                target_pdb         = target_path,
                output_dir         = out_dirs["pdbs"],
                dry_run            = args.dry_run,
                cfg                = cfg,
                logger             = logger,
            )
            logger.info("└─ Validation allostérique terminée en %.1fs.", time.time() - t_allo)

            # ── MODULE 3bis-Switch : Affinement Multi-États ON/OFF (si Switch insuffisant) ──
            if cfg.get("refinement", {}).get("enabled", True) and cfg.get("refinement", {}).get("multistate_switch", True):
                from optobind_ai.modules.refinement import run_multistate_switch_refinement
                logger.info("")
                logger.info("┌─ MODULE 3bis-Switch : Design Multi-États ON/OFF (Holo/Apo) ─")
                t_sw = time.time()
                scaffolds, sequences, validation_results = run_multistate_switch_refinement(
                    validation_results = validation_results,
                    scaffolds          = scaffolds,
                    sequences          = sequences,
                    target_pdb         = target_path,
                    ligand_file        = ligand_path,
                    pdbs_dir           = out_dirs["pdbs"],
                    fasta_dir          = out_dirs["fasta"],
                    resolved_contigs   = resolved_contigs,
                    run_id             = run_id,
                    dry_run            = args.dry_run,
                    cfg                = cfg,
                    logger             = logger,
                )
                logger.info("└─ Design multi-états ON/OFF terminé en %.1fs.", time.time() - t_sw)

        # ── MODULE 3ter : Validation Orthogonale & Affinité ΔG / Kd (Boltz-2 Top-5) ──
        if validation_results and cfg.get("boltz2", {}).get("enabled", True):
            from optobind_ai.modules.boltz2 import run_boltz2_orthogonal_validation
            logger.info("")
            logger.info("┌─ MODULE 3ter : Boltz-2 (Consensus Orthogonal & Affinité ΔG/Kd) ──")
            t_b2 = time.time()
            run_boltz2_orthogonal_validation(
                validation_results = validation_results,
                ligand_file        = ligand_path,
                target_pdb         = target_path,
                output_dir         = out_dirs["pdbs"],
                dry_run            = args.dry_run,
                cfg                = cfg,
                logger             = logger,
            )
            logger.info("└─ Validation Boltz-2 terminée en %.1fs.", time.time() - t_b2)

            # ── MODULE 3quater : Maturation d'Affinité & Photophysique guidée par Boltz-2 ──
            if (
                cfg.get("refinement", {}).get("enabled", True)
                and cfg.get("refinement", {}).get("boltz2_maturation", True)
            ):
                from optobind_ai.modules.refinement import run_boltz2_pocket_maturation
                logger.info("")
                logger.info("┌─ MODULE 3quater : Maturation Poche guidée par Boltz-2 ──────")
                t_mat = time.time()
                scaffolds, sequences, validation_results = run_boltz2_pocket_maturation(
                    validation_results = validation_results,
                    scaffolds          = scaffolds,
                    sequences          = sequences,
                    target_pdb         = target_path,
                    ligand_file        = ligand_path,
                    pdbs_dir           = out_dirs["pdbs"],
                    fasta_dir          = out_dirs["fasta"],
                    resolved_contigs   = resolved_contigs,
                    run_id             = run_id,
                    dry_run            = args.dry_run,
                    cfg                = cfg,
                    logger             = logger,
                )
                logger.info("└─ Maturation Boltz-2 terminée en %.1fs.", time.time() - t_mat)

        # ── Vérification Chai-1 sans contraintes sur Top-3 finalistes (absence de biais circulaire) ──
        if validation_results and int(cfg.get("validation", {}).get("unconstrained_verify_top_k", 3)) > 0:
            from optobind_ai.modules.validation import run_unconstrained_chai_verification
            run_unconstrained_chai_verification(
                validation_results=validation_results,
                ligand_file=ligand_path,
                target_pdb=target_path,
                output_dir=out_dirs["pdbs"],
                dry_run=args.dry_run,
                cfg=cfg,
                logger=logger,
            )

        # ── Garde-fou final anti-illusion (Métal + Boltz-2 LigΔ/MetΔ/P(bind) + Couplage 3D) ──
        if validation_results and not args.dry_run:
            from optobind_ai.modules.validation import apply_post_validation_biosensor_gate
            n_demoted = apply_post_validation_biosensor_gate(
                validation_results=validation_results,
                target_pdb=target_path,
                cfg=cfg,
                logger=logger,
            )
            if n_demoted > 0:
                logger.info("  🛡️ [GATE ANTI-ILLUSION] %d faux positif(s) rétrogradé(s) PASS → FAIL.", n_demoted)

        # ── MODULE 4 : Wet-Lab Readiness — Relaxation OpenMM & Mini-MD 310 K (Top-4 / tous PASS) ──
        if validation_results and cfg.get("md", {}).get("enabled", True):
            from optobind_ai.modules.md_relax import run_openmm_md_validation
            logger.info("")
            logger.info("┌─ MODULE 4 : OpenMM Relaxation & Mini-MD 310 K (Holo/Apo) ───")
            t_md = time.time()
            run_openmm_md_validation(
                validation_results = validation_results,
                ligand_file        = ligand_path,
                target_pdb         = target_path,
                output_dir         = out_dirs["pdbs"],
                reports_dir        = out_dirs["reports"],
                dry_run            = args.dry_run,
                cfg                = cfg,
                logger             = logger,
            )
            logger.info("└─ Validation dynamique OpenMM terminée en %.1fs.", time.time() - t_md)

            if not args.dry_run:
                from optobind_ai.modules.validation import apply_post_md_biosensor_gate
                n_md_dem = apply_post_md_biosensor_gate(
                    validation_results=validation_results,
                    cfg=cfg,
                    logger=logger,
                )
                if n_md_dem > 0:
                    logger.info("  🛡️ [GATE POST-MD] %d candidat(s) instable(s) en MD rétrogradé(s) PASS → FAIL.", n_md_dem)

        # ── Annotation de solubilité (API Protein-Sol sur le Top 3) ───────────
        if validation_results:
            from optobind_ai.modules.biophysics import annotate_top_candidates_solubility
            logger.info("")
            logger.info("┌─ OPTION : Solubilité Protein-Sol (Top 3 candidats) ─────────")
            annotate_top_candidates_solubility(
                validation_results = validation_results,
                top_n              = val_cfg.get("top_solubility_api", 3),
                logger             = logger,
            )
            logger.info("└─ Analyse de solubilité terminée.")
    else:
        logger.warning("[SKIP] Étape de validation AlphaFold ignorée (--skip-validation).")

    # ══════════════════════════════════════════════════════════════════════════
    # RAPPORT FINAL
    # ══════════════════════════════════════════════════════════════════════════
    logger.info("")
    logger.info("┌─ RAPPORT : Génération du rapport de validation ─────────────")
    report_path = build_report(
        scaffolds          = scaffolds,
        sequences          = sequences,
        validation_results = validation_results,
        output_path        = out_dirs["reports"] / "report.csv",
        run_id             = run_id,
        cfg                = cfg,
        logger             = logger,
    )
    logger.info("└─ Rapport sauvegardé : %s", report_path)

    # ── Résumé console ────────────────────────────────────────────────────────
    print_summary(
        scaffolds          = scaffolds,
        sequences          = sequences,
        validation_results = validation_results,
        report_path        = report_path,
        plddt_threshold    = cfg["validation"]["plddt_threshold"],
        rmsd_threshold     = cfg["validation"]["rmsd_threshold"],
        cfg                = cfg,
    )

    logger.info("")
    logger.info("✓  Pipeline OptoBind-AI terminé avec succès. Run ID : %s", run_id)
    return 0


# ──────────────────────────────────────────────────────────────────────────────
if __name__ == "__main__":
    sys.exit(main())
