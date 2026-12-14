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

    return defects


def build_refinement_fixed_positions(
    result: ValidationResult,
    motif_positions: list[int],
    *,
    lock_plddt_threshold: float = 85.0,
    min_redesign_frac: float = 0.20,
    max_redesign_frac: float = 0.55,
    logger: logging.Logger | None = None,
) -> tuple[list[int], list[int]]:
    """
    Calcule ``(fixed_positions, redesign_positions)`` (indices 1-based) pour un cycle
    d'affinement LigandMPNN sur un candidat Chai-1 :
      - Le motif fonctionnel (``motif_positions``) est TOUJOURS verrouillé.
      - Tous les résidus défectueux (BUNS, Ramachandran, Liabilities) hors motif sont ouverts.
      - Les résidus de faible confiance (`pLDDT < lock_plddt_threshold`) sont ouverts.
      - La fraction ré-échantillonnée est encadrée dans ``[min_redesign_frac, max_redesign_frac]``
        en triant les résidus non-motif par pLDDT croissant (on ouvre les plus faibles en premier).
    """
    _log = logger or logging.getLogger("optobind")
    n_res = len(result.sequence.sequence)
    if n_res <= 0:
        return [], []

    motif_set = {p for p in motif_positions if 1 <= p <= n_res}
    defects = _parse_defect_residue_indices(result, n_res) - motif_set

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

    # Résidus à ouvrir en priorité : défauts + pLDDT sous seuil
    open_set: set[int] = set(defects)
    for i in mutable_pool:
        if per_res_plddt[i - 1] < lock_plddt_threshold:
            open_set.add(i)

    min_open = max(1, int(round(len(mutable_pool) * min_redesign_frac)))
    max_open = max(min_open, int(round(len(mutable_pool) * max_redesign_frac)))

    # Trier le pool mutable par priorité de ré-design (défauts d'abord, puis pLDDT croissant)
    ranked_mutable = sorted(
        mutable_pool,
        key=lambda i: (0 if i in defects else 1, per_res_plddt[i - 1], i),
    )

    if len(open_set) < min_open:
        for i in ranked_mutable:
            open_set.add(i)
            if len(open_set) >= min_open:
                break
    elif len(open_set) > max_open:
        # Garder en priorité tous les défauts (jusqu'à max_open) + les pLDDT les plus bas
        open_set = set(ranked_mutable[:max_open])

    fixed_positions = sorted(set(range(1, n_res + 1)) - open_set)
    redesign_positions = sorted(open_set)
    return fixed_positions, redesign_positions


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

    for cycle in range(1, n_cycles + 1):
        n_passed = sum(1 for v in all_val_results if v.passed)
        if not always_run and n_passed >= target_min_pass:
            logger.info(
                "  ✓ [AUTO-REFINE] Déjà %d candidat(s) PASS (objectif >= %d) — affinement non requis.",
                n_passed, target_min_pass,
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

        # Privilégier les parents dont le motif cristallin est fidèle (< 2.0 Å)
        # afin que l'affinement n'ancre pas un motif déjà dérivé.
        ranked = sorted(
            eligible,
            key=lambda v: (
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
            fixed_pos, redesign_pos = build_refinement_fixed_positions(
                parent,
                motif_pos,
                lock_plddt_threshold=lock_plddt,
                min_redesign_frac=min_frac,
                max_redesign_frac=max_frac,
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
        ref_pf_cfg = {
            **cfg,
            "pre_filter": {
                **cfg.get("pre_filter", {}),
                "top_k_per_scaffold": ref_top_k_per_scaf,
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

        if not ref_qualified:
            # Fallback gracieux : si le pré-filtre strict rejette tout (ex: T basse ou cible atypique),
            # retenir la meilleure séquence non-native par squelette affiné pour ne jamais bloquer le cycle.
            non_native = [s for s in ref_seqs if s.index > 0] or list(ref_seqs)
            by_scaf: dict[int, list[DesignedSequence]] = {}
            for s in non_native:
                by_scaf.setdefault(s.scaffold.index, []).append(s)
            for scaf_seqs in by_scaf.values():
                scaf_seqs.sort(key=lambda s: float(s.score) if s.score is not None else 9.9)
                ref_qualified.extend(scaf_seqs[:ref_top_k_per_scaf])
            if ref_qualified:
                logger.info(
                    "  ⚠ [AUTO-REFINE Cycle %d] Pré-filtre strict vide → fallback sur %d meilleure(s) séquence(s) MPNN.",
                    cycle, len(ref_qualified),
                )
            else:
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
