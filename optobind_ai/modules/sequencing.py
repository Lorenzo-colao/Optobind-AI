"""
optobind_ai.modules.sequencing
================================
Module 2 — Design de la séquence d'acides aminés via ProteinMPNN / LigandMPNN.

Ce module intègre une sélection intelligente et automatique du modèle de design :
  - **LigandMPNN** (Dauparas et al., 2023) : Sélectionné dès qu'un ligand chimique
    (petite molécule organique, fluorophore, cofacteur) ou un ion métallique
    (Zn²⁺, Fe²⁺, Mg²⁺, etc.) est présent. LigandMPNN intègre les coordonnées 3D
    et les éléments chimiques de ces hétéroatomes pour optimiser les contacts de poche,
    les liaisons hydrogène et l'agencement stérique.
  - **ProteinMPNN Vanilla** (Dauparas et al., 2022) : Sélectionné pour les cibles
    protéiques pures (sans hétéroatome). Optimal pour la stabilité thermodynamique
    du squelette carboné.

Ce module :
  - Détecte automatiquement le meilleur modèle (mode "auto") ou respecte le choix explicite.
  - Injecte les coordonnées atomiques du ligand / métal dans le complexe analysé par LigandMPNN.
  - Verrouille automatiquement les résidus du motif (catalyse, coordination Zn²⁺).
  - Fournit une bascule transparente (fallback) vers ProteinMPNN en cas d'erreur.
  - Parse les sorties FASTA et retourne des objets DesignedSequence enrichis.
"""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import subprocess
import sys
import textwrap
from pathlib import Path
from typing import Any

from optobind_ai.modules.biophysics import compute_physicochemical_properties
from optobind_ai.utils.io_helpers import DesignedSequence, Scaffold, read_fasta


# ──────────────────────────────────────────────────────────────────────────────
# Détection automatique du modèle optimal (Auto-Selection Engine)
# ──────────────────────────────────────────────────────────────────────────────

def detect_optimal_mpnn_model(
    target_pdb       : Path | str | None = None,
    ligand_file      : Path | str | None = None,
    scaffold_pdb     : Path | str | None = None,
    configured_model : str = "auto",
    logger           : logging.Logger | None = None,
) -> tuple[str, str]:
    """
    Détecte automatiquement si LigandMPNN ou ProteinMPNN est le meilleur choix.

    Critères de décision :
      1. Si ``configured_model`` est explicite ('ligandmpnn' ou 'proteinmpnn'),
         ce choix est strictement respecté.
      2. Si ``configured_model == 'auto'`` :
         - Si un fichier ligand existe (SDF, MOL2, PDB non vide)
         - OU si des hétéroatomes non-eau (HETATM) ou ions métalliques sont détectés
           dans la cible ou le squelette
         → Sélectionne **LigandMPNN** (chimie de poche et coordination all-atom).
         - Si la cible est une protéine pure (strictement des acides aminés standards)
         → Sélectionne **ProteinMPNN** (stabilité maximale du squelette carboné).

    Returns
    -------
    tuple[str, str]
        (selected_model: "ligandmpnn" | "proteinmpnn", justification)
    """
    mode = (configured_model or "auto").strip().lower()
    if mode in ("ligandmpnn", "ligand_mpnn"):
        return "ligandmpnn", "Choix forcé par configuration (LigandMPNN)"
    if mode in ("proteinmpnn", "protein_mpnn", "vanilla"):
        return "proteinmpnn", "Choix forcé par configuration (ProteinMPNN vanilla)"

    # Mode automatique : analyse physique de la cible et des ligands
    has_ligand_file = False
    if ligand_file is not None:
        p_lig = Path(ligand_file)
        if p_lig.exists() and p_lig.is_file() and p_lig.stat().st_size > 0:
            has_ligand_file = True

    from optobind_ai.modules.biophysics import ALL_METAL_SYMBOLS, detect_target_metals
    has_hetatm = False
    has_metal = False
    metals = ALL_METAL_SYMBOLS
    std_aa = {
        "ALA", "ARG", "ASN", "ASP", "CYS", "GLN", "GLU", "GLY", "HIS", "ILE",
        "LEU", "LYS", "MET", "PHE", "PRO", "SER", "THR", "TRP", "TYR", "VAL",
        "HOH", "WAT", "TIP", "DOD",
    }

    pdbs_to_scan = []
    if target_pdb is not None and Path(target_pdb).exists():
        pdbs_to_scan.append(Path(target_pdb))
    if scaffold_pdb is not None and Path(scaffold_pdb).exists():
        pdbs_to_scan.append(Path(scaffold_pdb))

    for pdb_path in pdbs_to_scan:
        if detect_target_metals(pdb_path):
            has_metal = True
            has_hetatm = True
        try:
            with open(pdb_path, "r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    if line.startswith("HETATM"):
                        res_name = line[17:20].strip().upper()
                        elem = line[76:78].strip().upper() if len(line) >= 78 else ""
                        if res_name not in std_aa:
                            has_hetatm = True
                        if elem in metals or res_name in metals:
                            has_metal = True
                            has_hetatm = True
        except Exception as exc:
            if logger:
                logger.debug("  [AUTO-DETECT] Erreur scan %s : %s", pdb_path.name, exc)

    if has_ligand_file or has_hetatm or has_metal:
        reasons = []
        if has_metal:
            reasons.append("ion(s) métallique(s) détecté(s)")
        if has_ligand_file or (has_hetatm and not has_metal):
            reasons.append("ligand organique / petite molécule détecté(e)")
        reason_str = " + ".join(reasons) if reasons else "hétéroatomes détectés"
        return "ligandmpnn", f"Automatique : {reason_str} → LigandMPNN optimal pour la poche"

    return "proteinmpnn", "Automatique : cible protéique pure (aucun hétéroatome) → ProteinMPNN optimal"


# ──────────────────────────────────────────────────────────────────────────────
# Point d'entrée public
# ──────────────────────────────────────────────────────────────────────────────

def run_proteinmpnn(
    scaffolds  : list[Scaffold],
    output_dir : Path,
    ph         : float,
    dry_run    : bool,
    cfg        : dict[str, Any],
    logger     : logging.Logger,
) -> list[DesignedSequence]:
    """
    Infère les séquences optimisées pour chaque squelette généré.
    Sélectionne automatiquement LigandMPNN ou ProteinMPNN selon la cible.

    Parameters
    ----------
    scaffolds  : Liste des squelettes issus de RFdiffusion.
    output_dir : Répertoire de sortie pour les fichiers FASTA.
    ph         : pH cible (documenté dans les métadonnées de sortie).
    dry_run    : Si True, génère des séquences fictives.
    cfg        : Sous-configuration ``proteinmpnn`` du YAML.
    logger     : Logger partagé du pipeline.

    Returns
    -------
    list[DesignedSequence]
    """
    sampling_temp       = cfg.get("sampling_temp",       0.1)
    num_seq             = cfg.get("num_seq_per_target",  8)
    backbone_noise      = cfg.get("backbone_noise",      0.00)
    model_weights       = cfg.get("model_weights",       "")
    ligandmpnn_weights  = cfg.get("ligandmpnn_weights",  "weights/ligandmpnn_v_32_010_25.pt")
    use_cuda            = cfg.get("use_cuda",            True)
    seed                = cfg.get("seed",                42)
    fix_motif           = cfg.get("fix_motif",           True)
    contigs             = cfg.get("contigs",             "")
    model_mode          = cfg.get("model",               "auto")
    target_pdb          = cfg.get("target_pdb",          None)
    ligand_file         = cfg.get("ligand_file",         None)
    ligand_cutoff       = cfg.get("ligand_cutoff",       8.0)

    # ── Détection automatique du modèle optimal ──────────────────────────────
    first_scaffold_pdb = scaffolds[0].pdb_path if scaffolds else None
    selected_model, model_reason = detect_optimal_mpnn_model(
        target_pdb       = target_pdb,
        ligand_file      = ligand_file,
        scaffold_pdb     = first_scaffold_pdb,
        configured_model = model_mode,
        logger           = logger,
    )

    logger.info("  ▸ Modèle sélectionné          : %s", selected_model.upper())
    logger.info("  ▸ Justification               : %s", model_reason)
    logger.info("  ▸ Température d'échantillonnage : %.2f", sampling_temp)
    logger.info("  ▸ Séquences par squelette       : %d", num_seq)
    logger.info("  ▸ Bruit de squelette            : %.3f", backbone_noise)
    logger.info("  ▸ pH (metadata)                 : %.1f", ph)

    all_sequences: list[DesignedSequence] = []

    if dry_run:
        for scaffold in scaffolds:
            logger.info("  ── Scaffold %03d : %s", scaffold.index, scaffold.pdb_path.name)
            seqs = _dry_run_sequences(scaffold, num_seq, output_dir)
            for s in seqs:
                s.metadata["mpnn_model"] = selected_model
                logger.info(
                    "       → seq_%02d  score=%.4f  len=%d AA  [%s]",
                    s.index, s.mpnn_score, len(s.sequence), selected_model,
                )
            all_sequences.extend(seqs)
        return all_sequences

    # Pré-calcul des positions exactes du motif par squelette (.trb + géométrie 3D + contigs),
    # ou masque personnalisé fourni par Module 3-Refine (custom_fixed_positions),
    # ainsi que les biais par résidu (design négatif multi-états Holo-Apo / étau photophysique π-π)
    fixed_by_scaffold: dict[str, list[int]] = {}
    bias_by_scaffold: dict[str, dict[str, dict[str, float]]] = {}
    sc_ctx_any = bool(cfg.get("use_side_chain_context", False))
    for scaffold in scaffolds:
        custom_fixed = (scaffold.metadata or {}).get("custom_fixed_positions")
        if custom_fixed is not None:
            fixed_by_scaffold[scaffold.name] = [int(p) for p in custom_fixed]
        else:
            fixed_by_scaffold[scaffold.name] = (
                motif_positions_from_contigs(
                    contigs,
                    scaffold.n_residues,
                    logger,
                    scaffold_pdb=scaffold.pdb_path,
                    target_pdb=target_pdb,
                )
                if fix_motif else []
            )
        custom_bias = (scaffold.metadata or {}).get("custom_aa_bias")
        if isinstance(custom_bias, dict) and custom_bias:
            bias_by_scaffold[scaffold.name] = custom_bias
        if (scaffold.metadata or {}).get("use_side_chain_context"):
            sc_ctx_any = True

    # Optimisation Batch GPU : Chargement unique de LigandMPNN en VRAM si > 1 squelette
    omit_aa = str(cfg.get("omit_aa", "C")).strip().upper()
    if omit_aa:
        logger.info("  ▸ Acides aminés omis (hors motif) : %s", omit_aa)
    if bias_by_scaffold:
        n_biased_res = sum(len(v) for v in bias_by_scaffold.values())
        logger.info(
            "  ▸ Biais AA par résidu actifs (LigandMPNN) : %d position(s) biaisée(s) sur %d squelette(s)",
            n_biased_res, len(bias_by_scaffold),
        )

    if selected_model == "ligandmpnn" and len(scaffolds) > 1:
        try:
            batch_seqs = _invoke_ligandmpnn_batch(
                scaffolds              = scaffolds,
                output_dir             = output_dir,
                num_seq                = num_seq,
                sampling_temp          = sampling_temp,
                model_weights          = ligandmpnn_weights,
                use_cuda               = use_cuda,
                seed                   = seed,
                logger                 = logger,
                fixed_by_scaffold      = fixed_by_scaffold,
                target_pdb             = target_pdb,
                ligand_cutoff          = ligand_cutoff,
                pack_side_chains       = bool(cfg.get("pack_side_chains", False)),
                omit_aa                = omit_aa,
                bias_by_scaffold       = bias_by_scaffold or None,
                use_side_chain_context = sc_ctx_any,
            )
            for s in batch_seqs:
                s.metadata["mpnn_model"] = "ligandmpnn"
                logger.info(
                    "       → %s  score=%.4f  len=%d AA  [ligandmpnn-batch]",
                    s.name, s.mpnn_score, len(s.sequence),
                )
            return batch_seqs
        except Exception as exc:
            logger.warning(
                "  [LIGANDMPNN BATCH] Repli sur exécution séquentielle (%s).", exc
            )

    try:
        from tqdm import tqdm
        scaffold_iter = tqdm(
            scaffolds,
            desc=f"  [2/3] {selected_model.upper()} Séquençage",
            unit="scaffold",
            dynamic_ncols=True,
        )
    except ImportError:
        scaffold_iter = scaffolds

    for scaffold in scaffold_iter:
        logger.info("  ── Scaffold %03d : %s", scaffold.index, scaffold.pdb_path.name)
        if hasattr(scaffold_iter, "set_postfix_str"):
            scaffold_iter.set_postfix_str(f"{scaffold.pdb_path.name} ({scaffold.n_residues} AA)")

        fixed_positions = fixed_by_scaffold.get(scaffold.name, [])

        # Exécution conditionnelle avec bascule transparente en cas d'erreur
        if selected_model == "ligandmpnn":
            try:
                seqs = _invoke_ligandmpnn(
                    scaffold               = scaffold,
                    output_dir             = output_dir,
                    num_seq                = num_seq,
                    sampling_temp          = sampling_temp,
                    model_weights          = ligandmpnn_weights,
                    use_cuda               = use_cuda,
                    seed                   = seed,
                    logger                 = logger,
                    fixed_positions        = fixed_positions,
                    target_pdb             = target_pdb,
                    ligand_cutoff          = ligand_cutoff,
                    omit_aa                = omit_aa,
                    aa_bias_per_residue    = bias_by_scaffold.get(scaffold.name),
                    use_side_chain_context = bool((scaffold.metadata or {}).get("use_side_chain_context", sc_ctx_any)),
                )
            except Exception as exc:
                logger.warning(
                    "  [LIGANDMPNN FALLBACK] Échec LigandMPNN (%s). "
                    "Bascule automatique sur ProteinMPNN vanilla.", exc
                )
                seqs = _invoke_proteinmpnn(
                    scaffold        = scaffold,
                    output_dir      = output_dir,
                    num_seq         = num_seq,
                    sampling_temp   = sampling_temp,
                    backbone_noise  = backbone_noise,
                    model_weights   = model_weights,
                    use_cuda        = use_cuda,
                    seed            = seed,
                    logger          = logger,
                    fixed_positions = fixed_positions,
                    omit_aa         = omit_aa,
                )
        else:
            seqs = _invoke_proteinmpnn(
                scaffold        = scaffold,
                output_dir      = output_dir,
                num_seq         = num_seq,
                sampling_temp   = sampling_temp,
                backbone_noise  = backbone_noise,
                model_weights   = model_weights,
                use_cuda        = use_cuda,
                seed            = seed,
                logger          = logger,
                fixed_positions = fixed_positions,
                omit_aa         = omit_aa,
            )

        for s in seqs:
            s.metadata["mpnn_model"] = selected_model
            logger.info(
                "       → seq_%02d  score=%.4f  len=%d AA  [%s]",
                s.index, s.mpnn_score, len(s.sequence), selected_model,
            )
        all_sequences.extend(seqs)

    return all_sequences


# ──────────────────────────────────────────────────────────────────────────────
# Analyse exacte des positions du motif (.trb + Géométrie 3D + Contigs)
# ──────────────────────────────────────────────────────────────────────────────

def motif_positions_from_contigs(
    contigs: str,
    n_residues: int,
    logger: logging.Logger | None = None,
    scaffold_pdb: Path | str | None = None,
    target_pdb: Path | str | None = None,
) -> list[int]:
    """
    Déduit les positions (1-indexées) du motif à conserver depuis les contigs
    RFdiffusion, y compris pour les motifs multi-boucles à longueurs variables !

    Ordre de résolution :
      1. Métadonnées exactes RFdiffusion ``.trb`` (``con_hal_idx0``) si disponibles.
      2. Calcul arithmétique direct si 0 ou 1 segment libre.
      3. Alignement géométrique 3D invariant par matrice de distances Cα-Cα entre
         ``target_pdb`` et ``scaffold_pdb`` contraint par les bornes des boucles.
    """
    # 1. Lecture directe du fichier .trb généré par RFdiffusion
    if scaffold_pdb:
        trb_path = Path(scaffold_pdb).with_suffix(".trb")
        if trb_path.is_file():
            try:
                import pickle
                with trb_path.open("rb") as fh:
                    trb = pickle.load(fh)
                if "con_hal_idx0" in trb and len(trb["con_hal_idx0"]) > 0:
                    return sorted(int(idx) + 1 for idx in trb["con_hal_idx0"])
            except Exception:
                pass

    if not contigs or contigs.strip().lower() == "auto":
        if target_pdb and Path(target_pdb).is_file():
            try:
                from optobind_ai.modules.scaffolding import _build_contigs
                contigs = _build_contigs(
                    {"contigs": "auto"},
                    (max(50, n_residues - 15), max(70, n_residues + 15)),
                    target_pdb=Path(target_pdb),
                )
            except Exception:
                return []
        else:
            return []

    # Si binder inter-chaînes pur ("A1-100/0 70-100"), la chaîne générée n'a pas de motif fixe interne
    if "/0 " in contigs or "/0," in contigs:
        after_break = contigs.split("/0", 1)[1].strip(" ,")
        if not re.search(r"[A-Za-z]", after_break):
            return []

    segs = [s for s in re.split(r"[,/\s]+", contigs.strip("[]'\" ")) if s and s != "0"]
    parsed: list[tuple[bool, int | None, tuple[str, int, int] | tuple[int, int]]] = []
    for s in segs:
        m = re.fullmatch(r"([A-Za-z])(\d+)(?:-(\d+))?", s)
        if m:
            ch = m.group(1).upper()
            a = int(m.group(2))
            b = int(m.group(3) or a)
            parsed.append((True, b - a + 1, (ch, a, b)))
            continue
        m = re.fullmatch(r"(\d+)(?:-(\d+))?", s)
        if m:
            lo = int(m.group(1))
            hi = int(m.group(2) or lo)
            parsed.append((False, None, (lo, hi)))

    motif_total = sum(n for is_m, n, _ in parsed if is_m and n is not None)
    if motif_total == 0:
        return []

    n_free = sum(1 for is_m, _, _ in parsed if not is_m)
    if n_free <= 1:
        free_len = max(0, n_residues - motif_total) if n_free == 1 else 0
        positions: list[int] = []
        cursor = 0
        for is_motif, n, _ in parsed:
            if is_motif and n is not None:
                positions += list(range(cursor + 1, cursor + n + 1))
                cursor += n
            else:
                cursor += free_len
        return positions

    # 3. Résolution géométrique 3D exacte pour contigs multi-segments (ex: 20-27,A1,3-5,A2...)
    if scaffold_pdb and Path(scaffold_pdb).is_file():
        resolved_3d = _resolve_multi_segment_motif_3d(parsed, Path(scaffold_pdb), Path(target_pdb) if target_pdb else None)
        if resolved_3d:
            return resolved_3d

    # Fallback proportionnel déterministe sur la valeur médiane des intervalles libres
    free_bounds = [meta for is_m, _, meta in parsed if not is_m]
    rem_total = max(0, n_residues - motif_total)
    min_sum = sum(lo for lo, _ in free_bounds)  # type: ignore[misc]
    span_sum = sum(max(0, hi - lo) for lo, hi in free_bounds)  # type: ignore[misc]

    positions = []
    cursor = 0
    for is_motif, n, meta in parsed:
        if is_motif and n is not None:
            positions += list(range(cursor + 1, cursor + n + 1))
            cursor += n
        else:
            lo, hi = meta  # type: ignore[misc]
            if span_sum > 0 and rem_total >= min_sum:
                ratio = min(1.0, (rem_total - min_sum) / span_sum)
                alloc = lo + int(round(ratio * (hi - lo)))
            else:
                alloc = lo
            cursor += alloc
    return [p for p in positions if 1 <= p <= n_residues]


def _resolve_multi_segment_motif_3d(
    parsed_segs: list[Any],
    scaffold_pdb: Path,
    target_pdb: Path | None,
) -> list[int]:
    """
    Identifie exactement les indices 1-based des blocs du motif dans ``scaffold_pdb``
    en minimisant l'erreur de matrice de distances Cα-Cα par rapport à ``target_pdb``
    sous les contraintes topologiques exactes des intervalles de boucles.
    """
    try:
        import numpy as np

        def _extract_ca_map(p: Path) -> tuple[list[tuple[str, int, str, np.ndarray]], dict[tuple[str, int], tuple[str, np.ndarray]]]:
            ordered = []
            by_id = {}
            seen = set()
            with p.open("r", encoding="utf-8", errors="ignore") as fh:
                for line in fh:
                    if line.startswith("ATOM  ") and line[12:16].strip() == "CA":
                        ch = line[21].strip() or "A"
                        rseq = int(line[22:26].strip())
                        rname = line[17:20].strip().upper()
                        if (ch, rseq) in seen:
                            continue
                        seen.add((ch, rseq))
                        xyz = np.array([float(line[30:38]), float(line[38:46]), float(line[46:54])], dtype=np.float64)
                        ordered.append((ch, rseq, rname, xyz))
                        by_id[(ch, rseq)] = (rname, xyz)
            return ordered, by_id

        scaf_ordered, _ = _extract_ca_map(scaffold_pdb)
        if not scaf_ordered:
            return []
        L = len(scaf_ordered)
        scaf_xyz = np.array([x[3] for x in scaf_ordered], dtype=np.float64)

        tgt_by_id = {}
        if target_pdb and target_pdb.is_file():
            _, tgt_by_id = _extract_ca_map(target_pdb)

        # Construire la séquence des blocs motifs et des intervalles libres
        # Normaliser pour alterner : [free_0, motif_0, free_1, motif_1, ..., free_K]
        motif_blocks: list[list[tuple[str, int]]] = []
        free_intervals: list[tuple[int, int]] = []

        cur_free_lo, cur_free_hi = 0, 0
        for is_m, _, meta in parsed_segs:
            if not is_m:
                lo, hi = meta
                cur_free_lo += lo
                cur_free_hi += hi
            else:
                ch, a, b = meta
                if motif_blocks and cur_free_lo == 0 and cur_free_hi == 0:
                    motif_blocks[-1].extend((ch, r) for r in range(a, b + 1))
                else:
                    free_intervals.append((cur_free_lo, cur_free_hi))
                    motif_blocks.append([(ch, r) for r in range(a, b + 1)])
                cur_free_lo, cur_free_hi = 0, 0
        free_intervals.append((cur_free_lo, cur_free_hi))

        if not motif_blocks:
            return []

        # Coordonnées Cα de référence pour le premier résidu de chaque bloc motif
        ref_anchors = []
        ref_names = []
        has_ref_3d = True
        for blk in motif_blocks:
            ch, rseq = blk[0]
            if (ch, rseq) in tgt_by_id:
                rname, xyz = tgt_by_id[(ch, rseq)]
                ref_names.append(rname)
                ref_anchors.append(xyz)
            else:
                has_ref_3d = False
                break

        K = len(motif_blocks)
        block_lens = [len(b) for b in motif_blocks]

        # Recherche récursive bornée des positions de départ (0-indexées) de chaque bloc
        best_starts: list[int] | None = None
        best_err = float("inf")

        ref_dist_mat = None
        if has_ref_3d and len(ref_anchors) == K:
            ref_arr = np.array(ref_anchors, dtype=np.float64)
            ref_dist_mat = np.linalg.norm(ref_arr[:, None, :] - ref_arr[None, :, :], axis=-1)

        def _dfs(idx: int, prev_end: int, chosen: list[int]) -> None:
            nonlocal best_starts, best_err
            lo_g, hi_g = free_intervals[idx]
            min_start = prev_end + lo_g
            max_start = min(prev_end + hi_g, L - sum(block_lens[idx:]))

            for s_pos in range(min_start, max_start + 1):
                end_pos = s_pos + block_lens[idx]
                if idx == K - 1:
                    tail_lo, tail_hi = free_intervals[K]
                    rem = L - end_pos
                    if not (tail_lo <= rem <= tail_hi):
                        continue
                    cand = chosen + [s_pos]
                    err = 0.0
                    if ref_dist_mat is not None:
                        c_xyz = scaf_xyz[cand]
                        c_mat = np.linalg.norm(c_xyz[:, None, :] - c_xyz[None, :, :], axis=-1)
                        err = float(np.max(np.abs(c_mat - ref_dist_mat)))
                        # Bonus si les noms d'acides aminés correspondent
                        for m_i, st in enumerate(cand):
                            if scaf_ordered[st][2] != ref_names[m_i]:
                                err += 0.25
                    if err < best_err:
                        best_err = err
                        best_starts = cand
                else:
                    _dfs(idx + 1, end_pos, chosen + [s_pos])

        _dfs(0, 0, [])
        if best_starts is not None:
            out_pos: list[int] = []
            for b_i, st in enumerate(best_starts):
                out_pos.extend(range(st + 1, st + block_lens[b_i] + 1))
            return out_pos
    except Exception:
        pass
    return []


# ──────────────────────────────────────────────────────────────────────────────
# Invocation LigandMPNN (Context-Aware All-Atom Model)
# ──────────────────────────────────────────────────────────────────────────────

def _find_or_clone_ligandmpnn(logger: logging.Logger) -> Path:
    """Localise ou clone automatiquement le dépôt LigandMPNN."""
    candidates = [
        Path("LigandMPNN/run.py"),
        Path(__file__).resolve().parent.parent.parent / "LigandMPNN" / "run.py",
        Path("/content/Optobind-AI/LigandMPNN/run.py"),
        Path("/content/LigandMPNN/run.py"),
        Path("/tmp/optobind_project/LigandMPNN/run.py"),
    ]
    for p in candidates:
        if p.exists():
            return p.resolve()

    logger.info("  [AUTO-SETUP] Clonage automatique de LigandMPNN...")
    subprocess.run(
        ["git", "clone", "--depth", "1", "https://github.com/dauparas/LigandMPNN.git", "LigandMPNN"],
        check=False,
    )
    for p in candidates:
        if p.exists():
            return p.resolve()

    return Path("LigandMPNN/run.py")


def _resolve_ligandmpnn_weights(model_weights: str, ligand_script: Path, logger: logging.Logger) -> Path:
    """Résout ou télécharge automatiquement le fichier de poids LigandMPNN."""
    candidates = []
    if model_weights:
        candidates.append(Path(model_weights))
    candidates.extend([
        Path("weights/ligandmpnn_v_32_010_25.pt"),
        ligand_script.parent / "model_params" / "ligandmpnn_v_32_010_25.pt",
        Path("/content/drive/MyDrive/optobind_weights_cache/weights/ligandmpnn_v_32_010_25.pt"),
    ])
    for c in candidates:
        if c.exists() and c.stat().st_size > 5_000_000:
            return c.resolve()

    target = Path("weights/ligandmpnn_v_32_010_25.pt")
    target.parent.mkdir(parents=True, exist_ok=True)
    logger.info("  [AUTO-SETUP] Téléchargement des poids LigandMPNN (~10 Mo)...")
    url = "https://files.ipd.uw.edu/pub/ligandmpnn/ligandmpnn_v_32_010_25.pt"
    try:
        import urllib.request
        urllib.request.urlretrieve(url, str(target))
        if target.exists() and target.stat().st_size > 5_000_000:
            return target.resolve()
    except Exception as exc:
        logger.warning("  [AUTO-SETUP] Échec téléchargement direct LigandMPNN : %s", exc)

    return target.resolve()


def _extract_ca_coords_by_pos(pdb_path: Path) -> list[tuple[int, Any]]:
    """Retourne la liste ordonnée ``[(res_seq, np.array([x,y,z])), ...]`` des Cα protéiques."""
    import numpy as _np
    out: list[tuple[int, Any]] = []
    seen: set[tuple[str, int]] = set()
    with open(pdb_path, "r", encoding="utf-8", errors="ignore") as f:
        for line in f:
            if line.startswith("ATOM  ") and line[12:16].strip() == "CA":
                ch = line[21]
                try:
                    seq_i = int(line[22:26].strip())
                    xyz = _np.array([float(line[30:38]), float(line[38:46]), float(line[46:54])], dtype=float)
                except ValueError:
                    continue
                if (ch, seq_i) not in seen:
                    seen.add((ch, seq_i))
                    out.append((seq_i, xyz))
    return out


def _prepare_scaffold_for_ligandmpnn(
    scaffold        : Scaffold,
    target_pdb      : Path | str | None,
    tmp_dir         : Path,
    logger          : logging.Logger,
    fixed_positions : list[int] | None = None,
) -> Path:
    """
    S'assure que le fichier PDB transmis à LigandMPNN contient à la fois :
      - le squelette protéique du scaffold,
      - le ligand organique (DFHBI-1T / LIG),
      - et tout ion métallique (Ca2+, Zn2+, Mg2+, Fe2+, ...) issu de ``target_pdb``.

    Si RFdiffusion All-Atom a exporté le ligand organique ``LIG`` mais omis l'ion
    métallique (RFdiffusion AA ne propage qu'un seul ``inference.ligand``), l'ion
    métallique de ``target_pdb`` est projeté exactement dans le repère 3D du
    scaffold via superposition Kabsch SVD sur les Cα du motif verrouillé.
    """
    from optobind_ai.modules.biophysics import detect_target_metals

    scaffold_pdb = Path(scaffold.pdb_path)
    if not scaffold_pdb.exists() or target_pdb is None or not Path(target_pdb).exists():
        return scaffold_pdb

    tgt_path = Path(target_pdb)
    scaf_het_resnames: set[str] = set()
    scaf_het_elements: set[str] = set()
    tgt_het_lines_by_res: dict[str, list[str]] = {}

    scaffold_has_any_hetatm = False
    max_serial = 0
    try:
        with open(scaffold_pdb, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                if line.startswith(("ATOM  ", "HETATM")):
                    try:
                        max_serial = max(max_serial, int(line[6:11].strip()))
                    except ValueError:
                        pass
                if line.startswith("HETATM"):
                    scaffold_has_any_hetatm = True
                    rn = line[17:20].strip().upper()
                    if rn not in {"HOH", "WAT", "DOD"}:
                        scaf_het_resnames.add(rn)
                        elem = line[76:78].strip().upper() if len(line) >= 78 else ""
                        if not elem:
                            elem = re.sub(r"[^A-Z]", "", line[12:16].strip().upper())[:2]
                        if elem:
                            scaf_het_elements.add(elem)
        with open(tgt_path, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                if line.startswith("HETATM"):
                    rn = line[17:20].strip().upper()
                    if rn in {"HOH", "WAT", "DOD"}:
                        continue
                    tgt_het_lines_by_res.setdefault(rn, []).append(line)
    except Exception:
        pass

    # Chai-1 exporte les ions métalliques avec resname="LIG" mais element="ZN"/"MG"/"CA"
    # en colonnes 77-78, et BoltzGen renomme les ligands organiques en LIG/FLR :
    # vérifier scaf_het_elements (pour les métaux) ET le nombre d'entités organiques
    # évite tout doublon fantôme lors de BoltzGen 3D-Lock ou d'Auto-Refine.
    from optobind_ai.modules.biophysics import ALL_METAL_SYMBOLS
    _metal_set = {m.upper() for m in ALL_METAL_SYMBOLS} | {"ZN", "MG", "CA", "FE", "MN", "CU", "CO", "NI"}
    scaf_has_organic = any(
        rn not in _metal_set and rn not in {"HOH", "WAT", "DOD"}
        for rn in scaf_het_resnames
    )
    missing_resnames = []
    for rn in tgt_het_lines_by_res:
        is_metal_rn = rn in _metal_set
        if is_metal_rn:
            if rn not in scaf_het_resnames and rn not in scaf_het_elements:
                missing_resnames.append(rn)
        else:
            if rn not in scaf_het_resnames and not scaf_has_organic:
                missing_resnames.append(rn)
    need_all_hetatm = not scaffold_has_any_hetatm
    need_kabsch_transfer = bool(missing_resnames) and (scaffold_has_any_hetatm or need_all_hetatm)

    if not need_all_hetatm and not need_kabsch_transfer:
        return scaffold_pdb

    # Toujours projeter les HETATM manquants par superposition Kabsch SVD sur les Cα du motif
    # (y compris quand le scaffold n'a aucun HETATM, afin de ne JAMAIS copier des coordonnées
    # brutes non-alignées qui clasheraient avec le squelette diffusé par BoltzGen/RFdiffusion).
    transfer_resnames = list(tgt_het_lines_by_res.keys()) if need_all_hetatm else missing_resnames
    extra_lines: list[str] = []
    if transfer_resnames:
        try:
            import numpy as _np
            tgt_ca = _extract_ca_coords_by_pos(tgt_path)
            scaf_ca = _extract_ca_coords_by_pos(scaffold_pdb)
            scaf_by_pos = {idx: xyz for idx, xyz in scaf_ca}

            P_list, Q_list = [], []
            if fixed_positions and len(fixed_positions) == len(tgt_ca) and len(tgt_ca) >= 3:
                for (_, p_xyz), s_pos in zip(tgt_ca, fixed_positions):
                    if s_pos in scaf_by_pos:
                        P_list.append(p_xyz)
                        Q_list.append(scaf_by_pos[s_pos])
            elif len(tgt_ca) >= 3 and len(scaf_ca) >= len(tgt_ca):
                # Mode protein_binder : la chaîne cible A est en positions 1..N du scaffold
                for (t_pos, p_xyz) in tgt_ca:
                    if t_pos in scaf_by_pos:
                        P_list.append(p_xyz)
                        Q_list.append(scaf_by_pos[t_pos])

            if len(P_list) >= 3:
                P = _np.array(P_list, dtype=float)
                Q = _np.array(Q_list, dtype=float)
                p_mean = P.mean(axis=0)
                q_mean = Q.mean(axis=0)
                H = (P - p_mean).T @ (Q - q_mean)
                U, _, Vt = _np.linalg.svd(H)
                d = _np.sign(_np.linalg.det(Vt.T @ U.T))
                R = Vt.T @ _np.diag([1.0, 1.0, d]) @ U.T

                serial = max_serial
                for rn in transfer_resnames:
                    for hline in tgt_het_lines_by_res[rn]:
                        try:
                            hx = float(hline[30:38])
                            hy = float(hline[38:46])
                            hz = float(hline[46:54])
                        except ValueError:
                            continue
                        serial += 1
                        h_new = (_np.array([hx, hy, hz], dtype=float) - p_mean) @ R.T + q_mean
                        rebuilt = (
                            f"HETATM{serial:5d}{hline[11:30]}"
                            f"{h_new[0]:8.3f}{h_new[1]:8.3f}{h_new[2]:8.3f}"
                            f"{hline[54:]}"
                        )
                        if not rebuilt.endswith("\n"):
                            rebuilt += "\n"
                        extra_lines.append(rebuilt)
                logger.info(
                    "  ✓ [LIGANDMPNN] Entité(s) HETATM manquante(s) (%s) projetée(s) dans %s via Kabsch SVD",
                    ", ".join(transfer_resnames),
                    scaffold.name,
                )
            elif need_all_hetatm:
                # Repli ultime uniquement si < 3 Cα alignables (ex. motif 1–2 résidus)
                with open(tgt_path, "r", encoding="utf-8", errors="ignore") as f:
                    for line in f:
                        if line.startswith(("HETATM", "LINK", "CONECT")):
                            extra_lines.append(line)
        except Exception as exc:
            logger.debug("  [LIGANDMPNN] Alignement Kabsch HETATM ignoré : %s", exc)

    if not extra_lines:
        return scaffold_pdb

    complex_pdb = tmp_dir / f"{scaffold.name}_complex.pdb"
    with open(complex_pdb, "w", encoding="utf-8") as out_f:
        with open(scaffold_pdb, "r", encoding="utf-8", errors="ignore") as in_f:
            for line in in_f:
                if line.startswith("END"):
                    continue
                out_f.write(line)
        for h_line in extra_lines:
            out_f.write(h_line)
        out_f.write("END\n")

    logger.debug("  [LIGANDMPNN] Complexe enrichi généré : %s (+%d lignes HETATM)", complex_pdb.name, len(extra_lines))
    return complex_pdb


_MPNN_VRAM_CACHE_GB: float | None = None


def _detect_optimal_mpnn_batch_size(
    num_seq: int,
    *,
    vram_gb_override: float | None = None,
) -> int:
    """Adapte le batch_size LigandMPNN / SolubleMPNN à la VRAM GPU (A100-80 Go → 32 en 1 seul forward)."""
    global _MPNN_VRAM_CACHE_GB
    n = max(1, int(num_seq))
    if vram_gb_override is not None:
        vram_gb = float(vram_gb_override)
    else:
        if _MPNN_VRAM_CACHE_GB is None:
            try:
                from optobind_ai.modules.generators import detect_gpu_vram_gb
                free_gb, total_gb, _ = detect_gpu_vram_gb()
                _MPNN_VRAM_CACHE_GB = free_gb if free_gb > 0.0 else total_gb
            except Exception:
                _MPNN_VRAM_CACHE_GB = 0.0
        vram_gb = _MPNN_VRAM_CACHE_GB

    if vram_gb >= 60.0:
        cap = 32
    elif vram_gb >= 30.0:
        cap = 24
    elif vram_gb >= 18.0:
        cap = 16
    else:
        cap = 8
    return min(n, cap)


def _invoke_ligandmpnn_batch(
    scaffolds              : list[Scaffold],
    output_dir             : Path,
    num_seq                : int,
    sampling_temp          : float,
    model_weights          : str,
    use_cuda               : bool,
    seed                   : int,
    logger                 : logging.Logger,
    fixed_by_scaffold      : dict[str, list[int]],
    target_pdb             : Path | str | None = None,
    ligand_cutoff          : float = 8.0,
    pack_side_chains       : bool = False,
    omit_aa                : str = "C",
    bias_by_scaffold       : dict[str, dict[str, dict[str, float]]] | None = None,
    use_side_chain_context : bool = False,
) -> list[DesignedSequence]:
    """
    Exécute LigandMPNN en session GPU unique (``--pdb_path_multi`` + ``--fixed_residues_multi``
    + optionnellement ``--bias_AA_per_residue_multi``) sur l'ensemble des squelettes
    simultanément, divisant le temps d'initialisation par N.
    """
    ligand_script = _find_or_clone_ligandmpnn(logger)
    weights_path = _resolve_ligandmpnn_weights(model_weights, ligand_script, logger)
    if not weights_path.exists() or weights_path.stat().st_size < 1_000_000:
        raise FileNotFoundError(f"Poids LigandMPNN introuvables : {weights_path}")

    batch_dir = output_dir / "_ligandmpnn_batch"
    batch_dir.mkdir(parents=True, exist_ok=True)

    pdb_multi: dict[str, str] = {}
    fixed_multi: dict[str, str] = {}
    bias_multi: dict[str, dict[str, dict[str, float]]] = {}
    stem_by_scaffold: dict[str, str] = {}

    for sc in scaffolds:
        f_pos = fixed_by_scaffold.get(sc.name, [])
        input_pdb = _prepare_scaffold_for_ligandmpnn(sc, target_pdb, batch_dir, logger, fixed_positions=f_pos)
        pdb_key = str(input_pdb.resolve())
        pdb_multi[pdb_key] = ""
        stem_by_scaffold[sc.name] = input_pdb.stem

        chain_id = "A"
        try:
            with input_pdb.open("r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    if line.startswith("ATOM"):
                        chain_id = line[21].strip() or "A"
                        break
        except Exception:
            pass

        if f_pos:
            fixed_multi[pdb_key] = " ".join(f"{chain_id}{p}" for p in f_pos)
        else:
            fixed_multi[pdb_key] = ""

        if bias_by_scaffold is not None:
            sc_bias = bias_by_scaffold.get(sc.name) or {}
            # Normaliser les clés (ex. "42" ou "A42" → f"{chain_id}42")
            norm_bias: dict[str, dict[str, float]] = {}
            for rk, aa_map in sc_bias.items():
                rk_str = str(rk).strip()
                if rk_str.isdigit():
                    rk_str = f"{chain_id}{rk_str}"
                if aa_map:
                    norm_bias[rk_str] = {str(aa): round(float(val), 4) for aa, val in aa_map.items()}
            bias_multi[pdb_key] = norm_bias

    pdb_json_path = batch_dir / "pdb_path_multi.json"
    fixed_json_path = batch_dir / "fixed_residues_multi.json"
    pdb_json_path.write_text(json.dumps(pdb_multi, indent=2), encoding="utf-8")
    fixed_json_path.write_text(json.dumps(fixed_multi, indent=2), encoding="utf-8")

    runner_script = (Path(__file__).resolve().parent.parent / "utils" / "runner.py").resolve()
    batch_size = _detect_optimal_mpnn_batch_size(num_seq)
    number_of_batches = max(1, (num_seq + batch_size - 1) // batch_size)

    cmd = [
        sys.executable, str(runner_script), str(ligand_script),
        "--model_type",                   "ligand_mpnn",
        "--checkpoint_ligand_mpnn",       str(weights_path),
        "--pdb_path_multi",               str(pdb_json_path),
        "--fixed_residues_multi",         str(fixed_json_path),
        "--out_folder",                   str(batch_dir),
        "--temperature",                  str(sampling_temp),
        "--batch_size",                   str(batch_size),
        "--number_of_batches",            str(number_of_batches),
        "--seed",                         str(seed),
        "--ligand_mpnn_use_atom_context", "1",
        "--ligand_mpnn_cutoff_for_score", str(ligand_cutoff),
    ]
    if use_side_chain_context:
        cmd += ["--ligand_mpnn_use_side_chain_context", "1"]
    if bias_multi and any(bias_multi.values()):
        bias_json_path = batch_dir / "bias_AA_per_residue_multi.json"
        bias_json_path.write_text(json.dumps(bias_multi, indent=2), encoding="utf-8")
        cmd += ["--bias_AA_per_residue_multi", str(bias_json_path)]
    if omit_aa:
        cmd += ["--omit_AA", omit_aa]

    if pack_side_chains:
        sc_weights = Path("weights/ligandmpnn_sc_v_32_002_16.pt")
        if sc_weights.is_file() and sc_weights.stat().st_size > 500_000:
            cmd += ["--pack_side_chains", "1", "--checkpoint_path_sc", str(sc_weights.resolve())]

    env = os.environ.copy()
    env["TORCH_ALLOW_TF32_CUBLAS_OVERRIDE"] = "1"
    env["NVIDIA_TF32_OVERRIDE"] = "1"
    env.setdefault("PYTORCH_ALLOC_CONF", "expandable_segments:True")
    mpnn_root = ligand_script.parent
    current_pp = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = os.pathsep.join([str(mpnn_root)] + ([current_pp] if current_pp else []))

    logger.info("  ⚡ [LIGANDMPNN BATCH] Session GPU unique lancée pour %d squelettes...", len(scaffolds))
    result = subprocess.run(cmd, capture_output=True, text=True, check=False, env=env)
    if result.returncode != 0:
        raise RuntimeError(f"LigandMPNN batch code={result.returncode} : {result.stderr.strip()[:200]}")

    all_designed: list[DesignedSequence] = []
    seqs_dir = batch_dir / "seqs"
    for sc in scaffolds:
        stem = stem_by_scaffold[sc.name]
        fa_file = seqs_dir / f"{stem}.fa"
        if not fa_file.exists():
            fa_file = seqs_dir / f"{stem}.fasta"
        if not fa_file.exists():
            raise FileNotFoundError(f"Fichier FASTA LigandMPNN manquant pour {sc.name} ({fa_file})")

        seq_index = 0
        n_designed = 0
        for header, sequence in read_fasta(fa_file):
            is_native_header = (
                seq_index == 0
                and "id=" not in header
                and "overall_confidence=" not in header
                and "global_score=" not in header
                and "score=" not in header
            )
            score = _parse_global_score(header)
            fasta_out = output_dir / f"{sc.name}_seq_{seq_index:02d}.fasta"
            props = compute_physicochemical_properties(sequence)
            ds = DesignedSequence(
                index=seq_index,
                scaffold=sc,
                sequence=sequence,
                fasta_path=fasta_out,
                mpnn_score=score,
                pi=props["pi"],
                charge_ph7=props["charge_ph7"],
                gravy=props["gravy"],
                mw_kda=props["mw_kda"],
                metadata={
                    "mpnn_header": header,
                    "mpnn_model": "ligandmpnn",
                    "instability": props["instability"],
                },
            )
            fasta_out.write_text(ds.to_fasta(), encoding="utf-8")
            all_designed.append(ds)
            seq_index += 1
            if not is_native_header:
                n_designed += 1
            if n_designed >= num_seq:
                break

    return all_designed


def _invoke_ligandmpnn(
    scaffold               : Scaffold,
    output_dir             : Path,
    num_seq                : int,
    sampling_temp          : float,
    model_weights          : str,
    use_cuda               : bool,
    seed                   : int,
    logger                 : logging.Logger,
    fixed_positions        : list[int] | None = None,
    target_pdb             : Path | str | None = None,
    ligand_cutoff          : float = 8.0,
    omit_aa                : str = "C",
    aa_bias_per_residue    : dict[str, dict[str, float]] | None = None,
    use_side_chain_context : bool = False,
) -> list[DesignedSequence]:
    """Exécute LigandMPNN en mode atom-context-aware (+ biais par résidu optionnel) et parse les séquences."""
    ligand_script = _find_or_clone_ligandmpnn(logger)
    weights_path = _resolve_ligandmpnn_weights(model_weights, ligand_script, logger)

    if not weights_path.exists() or weights_path.stat().st_size < 1_000_000:
        raise FileNotFoundError(f"Poids LigandMPNN introuvables : {weights_path}")

    tmp_dir = output_dir / scaffold.name
    tmp_dir.mkdir(parents=True, exist_ok=True)

    input_pdb = _prepare_scaffold_for_ligandmpnn(scaffold, target_pdb, tmp_dir, logger, fixed_positions=fixed_positions)
    runner_script = (Path(__file__).resolve().parent.parent / "utils" / "runner.py").resolve()

    batch_size = _detect_optimal_mpnn_batch_size(num_seq)
    number_of_batches = max(1, (num_seq + batch_size - 1) // batch_size)

    chain_id = "A"
    try:
        with open(input_pdb, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                if line.startswith("ATOM"):
                    chain_id = line[21].strip() or "A"
                    break
    except Exception:
        pass

    cmd = [
        sys.executable, str(runner_script), str(ligand_script),
        "--model_type",                   "ligand_mpnn",
        "--checkpoint_ligand_mpnn",       str(weights_path),
        "--pdb_path",                     str(input_pdb),
        "--out_folder",                   str(tmp_dir),
        "--temperature",                  str(sampling_temp),
        "--batch_size",                   str(batch_size),
        "--number_of_batches",            str(number_of_batches),
        "--seed",                         str(seed),
        "--ligand_mpnn_use_atom_context", "1",
        "--ligand_mpnn_cutoff_for_score", str(ligand_cutoff),
    ]
    if use_side_chain_context:
        cmd += ["--ligand_mpnn_use_side_chain_context", "1"]
    if aa_bias_per_residue:
        norm_bias: dict[str, dict[str, float]] = {}
        for rk, aa_map in aa_bias_per_residue.items():
            rk_str = str(rk).strip()
            if rk_str.isdigit():
                rk_str = f"{chain_id}{rk_str}"
            if aa_map:
                norm_bias[rk_str] = {str(aa): round(float(val), 4) for aa, val in aa_map.items()}
        if norm_bias:
            bias_json_path = tmp_dir / "bias_AA_per_residue.json"
            bias_json_path.write_text(json.dumps(norm_bias, indent=2), encoding="utf-8")
            cmd += ["--bias_AA_per_residue", str(bias_json_path)]
    if omit_aa:
        cmd += ["--omit_AA", omit_aa]

    if fixed_positions:
        fixed_str = " ".join(f"{chain_id}{p}" for p in fixed_positions)
        cmd += ["--fixed_residues", fixed_str]
        logger.info("  ▸ Résidus verrouillés (LigandMPNN) : %s", fixed_str)

    env = os.environ.copy()
    env["TORCH_ALLOW_TF32_CUBLAS_OVERRIDE"] = "1"
    env["NVIDIA_TF32_OVERRIDE"] = "1"
    env.setdefault("PYTORCH_ALLOC_CONF", "expandable_segments:True")
    mpnn_root = ligand_script.parent
    current_pp = env.get("PYTHONPATH", "")
    paths = [str(mpnn_root)]
    if current_pp:
        paths.append(current_pp)
    env["PYTHONPATH"] = os.pathsep.join(paths)

    logger.debug("  [LIGANDMPNN CMD] %s", " ".join(cmd))
    result = subprocess.run(cmd, capture_output=True, text=True, check=False, env=env)

    if result.returncode != 0:
        logger.warning("[LigandMPNN] STDERR:\n%s", textwrap.indent(result.stderr, "    "))
        raise RuntimeError(f"LigandMPNN code={result.returncode} : {result.stderr.strip()[:200]}")

    return _collect_sequences(scaffold, tmp_dir, num_seq, output_dir)


# ──────────────────────────────────────────────────────────────────────────────
# Invocation ProteinMPNN Vanilla (Backbone-Only Model)
# ──────────────────────────────────────────────────────────────────────────────

def _find_or_clone_proteinmpnn(logger: logging.Logger) -> tuple[Path, Path]:
    """Trouve ou clone automatiquement ProteinMPNN et retourne (protein_mpnn_run.py, parse_chains.py)."""
    candidates = [
        Path("ProteinMPNN/protein_mpnn_run.py"),
        Path(__file__).resolve().parent.parent.parent / "ProteinMPNN" / "protein_mpnn_run.py",
        Path("/content/Optobind-AI/ProteinMPNN/protein_mpnn_run.py"),
        Path("/content/ProteinMPNN/protein_mpnn_run.py"),
    ]
    for p in candidates:
        if p.exists():
            parse_script = p.parent / "helper_scripts" / "parse_multiple_chains.py"
            return p.resolve(), parse_script.resolve()

    logger.info("  [AUTO-SETUP] Clonage automatique de ProteinMPNN...")
    subprocess.run(["git", "clone", "https://github.com/dauparas/ProteinMPNN.git"], check=False)
    for p in candidates:
        if p.exists():
            parse_script = p.parent / "helper_scripts" / "parse_multiple_chains.py"
            return p.resolve(), parse_script.resolve()

    return Path("ProteinMPNN/protein_mpnn_run.py"), Path("ProteinMPNN/helper_scripts/parse_multiple_chains.py")


def _invoke_proteinmpnn(
    scaffold       : Scaffold,
    output_dir     : Path,
    num_seq        : int,
    sampling_temp  : float,
    backbone_noise : float,
    model_weights  : str,
    use_cuda       : bool,
    seed           : int,
    logger         : logging.Logger,
    fixed_positions: list[int] | None = None,
    omit_aa        : str = "C",
) -> list[DesignedSequence]:
    """Lance ProteinMPNN Vanilla via subprocess et parse les FASTA de sortie."""
    mpnn_script, _ = _find_or_clone_proteinmpnn(logger)

    tmp_dir = output_dir / scaffold.name
    tmp_dir.mkdir(parents=True, exist_ok=True)

    runner_script = (Path(__file__).resolve().parent.parent / "utils" / "runner.py").resolve()

    cmd = [
        sys.executable, str(runner_script), str(mpnn_script),
        "--pdb_path",            str(scaffold.pdb_path),
        "--out_folder",          str(tmp_dir),
        "--num_seq_per_target",  str(num_seq),
        "--sampling_temp",       str(sampling_temp),
        "--backbone_noise",      str(backbone_noise),
        "--batch_size",          str(_detect_optimal_mpnn_batch_size(num_seq)),
        "--seed",                str(seed),
    ]
    if omit_aa:
        omit_str = "".join(dict.fromkeys("X" + omit_aa))
        cmd += ["--omit_AAs", omit_str]

    if fixed_positions:
        chain_id = "A"
        for line in Path(scaffold.pdb_path).read_text(errors="ignore").splitlines():
            if line.startswith("ATOM"):
                chain_id = line[21].strip() or "A"
                break
        fixed_jsonl = tmp_dir / "fixed_positions.jsonl"
        fixed_jsonl.write_text(
            json.dumps({Path(scaffold.pdb_path).stem: {chain_id: fixed_positions}}) + "\n",
            encoding="utf-8",
        )
        cmd += ["--fixed_positions_jsonl", str(fixed_jsonl)]
        logger.info("  ▸ Résidus du motif verrouillés (ProteinMPNN, chaîne %s) : %s", chain_id, fixed_positions)

    weights_dir = None
    model_name = "v_48_020"

    if model_weights:
        w_path = Path(model_weights)
        if w_path.is_file():
            weights_dir = w_path.parent
            for m_cand in ("v_48_002", "v_48_010", "v_48_020", "v_48_030"):
                if m_cand in w_path.name:
                    model_name = m_cand
                    break
            target_file = weights_dir / f"{model_name}.pt"
            if not target_file.exists():
                try:
                    shutil.copyfile(w_path, target_file)
                except Exception:
                    pass
        elif w_path.is_dir():
            weights_dir = w_path

    mpnn_root = mpnn_script.parent
    vanilla_dir = mpnn_root / "vanilla_model_weights"
    if weights_dir is None or not (weights_dir / f"{model_name}.pt").exists():
        if (vanilla_dir / f"{model_name}.pt").exists():
            weights_dir = vanilla_dir
        elif (Path("weights") / f"{model_name}.pt").exists():
            weights_dir = Path("weights")
        elif (Path("weights") / f"ProteinMPNN_{model_name}.pt").exists():
            shutil.copyfile(Path("weights") / f"ProteinMPNN_{model_name}.pt", Path("weights") / f"{model_name}.pt")
            weights_dir = Path("weights")

    if weights_dir is not None:
        cmd += ["--path_to_model_weights", str(weights_dir), "--model_name", model_name]

    env = os.environ.copy()
    current_pp = env.get("PYTHONPATH", "")
    paths = [str(mpnn_root)]
    if current_pp:
        paths.append(current_pp)
    env["PYTHONPATH"] = os.pathsep.join(paths)

    result = subprocess.run(cmd, capture_output=True, text=True, check=False, env=env)

    if result.returncode != 0:
        logger.error("[ProteinMPNN] STDERR:\n%s", textwrap.indent(result.stderr, "    "))
        raise RuntimeError(f"ProteinMPNN a échoué pour {scaffold.name} (code={result.returncode}).")

    return _collect_sequences(scaffold, tmp_dir, num_seq, output_dir)


# ──────────────────────────────────────────────────────────────────────────────
# Collecte et parsing des séquences FASTA générées
# ──────────────────────────────────────────────────────────────────────────────

def _collect_sequences(
    scaffold   : Scaffold,
    tmp_dir    : Path,
    num_seq    : int,
    output_dir : Path,
) -> list[DesignedSequence]:
    """
    Parcourt les fichiers FASTA générés par ProteinMPNN ou LigandMPNN
    et construit des objets DesignedSequence complets.
    """
    seqs_dir = tmp_dir / "seqs"
    fasta_files = list(seqs_dir.glob("*.fa")) + list(seqs_dir.glob("*.fasta"))

    designed: list[DesignedSequence] = []
    seq_index = 0
    n_designed = 0

    for fasta_file in fasta_files:
        for header, sequence in read_fasta(fasta_file):
            is_native_header = (
                seq_index == 0
                and "id=" not in header
                and "overall_confidence=" not in header
                and "global_score=" not in header
                and "score=" not in header
            )
            score = _parse_global_score(header)
            fasta_out = output_dir / f"{scaffold.name}_seq_{seq_index:02d}.fasta"
            props = compute_physicochemical_properties(sequence)
            ds = DesignedSequence(
                index      = seq_index,
                scaffold   = scaffold,
                sequence   = sequence,
                fasta_path = fasta_out,
                mpnn_score = score,
                pi         = props["pi"],
                charge_ph7 = props["charge_ph7"],
                gravy      = props["gravy"],
                mw_kda     = props["mw_kda"],
                metadata   = {"mpnn_header": header, "instability": props["instability"]},
            )
            fasta_out.write_text(ds.to_fasta(), encoding="utf-8")
            designed.append(ds)
            seq_index += 1
            if not is_native_header:
                n_designed += 1
            if n_designed >= num_seq:
                break
        if n_designed >= num_seq:
            break

    return designed


def _resolve_solublempnn_weights(
    model_weights : str,
    ligand_script : Path,
    logger        : logging.Logger,
    *,
    allow_download: bool = True,
) -> Path | None:
    """Résout (ou télécharge si autorisé) les poids officiels SolubleMPNN (~6 Mo)."""
    candidates: list[Path] = []
    if model_weights:
        candidates.append(Path(model_weights))
    candidates.extend([
        Path("weights/solublempnn_v_48_020.pt"),
        ligand_script.parent / "model_params" / "solublempnn_v_48_020.pt",
        Path("/content/drive/MyDrive/optobind_weights_cache/weights/solublempnn_v_48_020.pt"),
    ])
    for c in candidates:
        if c.exists() and c.stat().st_size > 1_000_000:
            return c.resolve()

    if not allow_download:
        return None

    target = Path("weights/solublempnn_v_48_020.pt")
    target.parent.mkdir(parents=True, exist_ok=True)
    logger.info("  [AUTO-SETUP] Téléchargement des poids SolubleMPNN (~6 Mo)...")
    url = "https://files.ipd.uw.edu/pub/ligandmpnn/solublempnn_v_48_020.pt"
    try:
        import urllib.request
        urllib.request.urlretrieve(url, str(target))
        if target.exists() and target.stat().st_size > 1_000_000:
            return target.resolve()
    except Exception as exc:
        logger.debug("  [SOLUBLEMPNN] Téléchargement ignoré (%s).", exc)
    return None


def run_solublempnn_surface_polish(
    scaffold        : Scaffold,
    output_dir      : Path,
    fixed_positions : list[int],
    *,
    num_seq         : int = 4,
    sampling_temp   : float = 0.08,
    model_weights   : str = "weights/solublempnn_v_48_020.pt",
    omit_aa         : str = "C",
    seed            : int = 42,
    dry_run         : bool = False,
    logger          : logging.Logger | None = None,
) -> list[DesignedSequence]:
    """
    Exécute **SolubleMPNN** (via ``LigandMPNN/run.py --model_type soluble_mpnn``) en
    verrouillant strictement le cœur, le motif et toute la poche afin de polir uniquement
    les patchs hydrophobes de surface (SAP hotspots) et maximiser l'expression soluble.
    Non-bloquant : retourne ``[]`` si SolubleMPNN est indisponible.
    """
    _log = logger or logging.getLogger("optobind")
    if dry_run:
        seqs = _dry_run_sequences(scaffold, num_seq, output_dir)
        for s in seqs:
            s.metadata["mpnn_model"] = "soluble_mpnn"
        return seqs

    try:
        ligand_script = _find_or_clone_ligandmpnn(_log)
        weights_path = _resolve_solublempnn_weights(model_weights, ligand_script, _log)
        if weights_path is None or not weights_path.is_file():
            _log.info("  [SOLUBLEMPNN] Poids introuvables — polissage de surface ignoré.")
            return []

        tmp_dir = output_dir / f"{scaffold.name}_soluble"
        tmp_dir.mkdir(parents=True, exist_ok=True)
        runner_script = (Path(__file__).resolve().parent.parent / "utils" / "runner.py").resolve()

        chain_id = "A"
        with scaffold.pdb_path.open("r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                if line.startswith("ATOM"):
                    chain_id = line[21].strip() or "A"
                    break

        batch_size = _detect_optimal_mpnn_batch_size(num_seq)
        number_of_batches = max(1, (num_seq + batch_size - 1) // batch_size)
        cmd = [
            sys.executable, str(runner_script), str(ligand_script),
            "--model_type",              "soluble_mpnn",
            "--checkpoint_soluble_mpnn", str(weights_path),
            "--pdb_path",                str(scaffold.pdb_path.resolve()),
            "--out_folder",              str(tmp_dir),
            "--temperature",             str(sampling_temp),
            "--batch_size",              str(batch_size),
            "--number_of_batches",       str(number_of_batches),
            "--seed",                    str(seed),
        ]
        if omit_aa:
            cmd += ["--omit_AA", omit_aa]
        if fixed_positions:
            cmd += ["--fixed_residues", " ".join(f"{chain_id}{p}" for p in fixed_positions)]

        env = os.environ.copy()
        mpnn_root = ligand_script.parent
        current_pp = env.get("PYTHONPATH", "")
        env["PYTHONPATH"] = os.pathsep.join([str(mpnn_root)] + ([current_pp] if current_pp else []))

        res = subprocess.run(cmd, capture_output=True, text=True, check=False, env=env, timeout=180)
        if res.returncode != 0:
            _log.debug("  [SOLUBLEMPNN] Échec (code=%d) : %s", res.returncode, res.stderr.strip()[:200])
            return []
        seqs = _collect_sequences(scaffold, tmp_dir, num_seq, output_dir)
        for s in seqs:
            s.metadata["mpnn_model"] = "soluble_mpnn"
        return seqs
    except Exception as exc:
        _log.debug("  [SOLUBLEMPNN] Polissage ignoré (%s).", exc)
        return []


def score_ligandmpnn_logprobs_batch(
    pdb_paths        : list[Path],
    output_dir       : Path,
    model_weights    : str,
    logger           : logging.Logger,
    *,
    ligand_cutoff    : float = 8.0,
    seed             : int = 42,
    number_of_batches: int = 10,
) -> dict[Path, dict[str, Any]]:
    """
    Exécute ``LigandMPNN/score.py`` en **une seule session GPU** (``--pdb_path_multi``
    + ``--single_aa_score 1 --use_sequence 1``) sur une liste de structures (ex. états
    **Apo** et **Off-Target**) afin d'extraire les ``log_probs`` exacts par résidu (moyennés
    sur ``number_of_batches = 10`` ordres de décodage, conformément à la doc LigandMPNN) et
    alimenter le design négatif multi-états ``logits(Holo) − α·logP(Apo) − β·logP(Off)``.

    Chaque PDB est mis en scène sous un nom unique ``state_XX.pdb`` pour éviter toute
    collision de nom de fichier (ex. plusieurs ``pred.pdb`` dans des dossiers distincts).
    Garanti non-bloquant : retourne ``{}`` si ``score.py`` ou les poids sont indisponibles.
    """
    valid_pdbs = [Path(p) for p in pdb_paths if p and Path(p).is_file()]
    if not valid_pdbs:
        return {}

    try:
        ligand_script = _find_or_clone_ligandmpnn(logger)
        score_script = ligand_script.parent / "score.py"
        if not score_script.is_file():
            logger.debug("  [MPNN-SCORE] score.py introuvable (%s) — design négatif ignoré.", score_script)
            return {}
        weights_path = _resolve_ligandmpnn_weights(model_weights, ligand_script, logger)
        if not weights_path.exists() or weights_path.stat().st_size < 1_000_000:
            return {}

        score_dir = output_dir / "_mpnn_multistate_score"
        if score_dir.exists():
            shutil.rmtree(score_dir, ignore_errors=True)
        score_dir.mkdir(parents=True, exist_ok=True)

        pdb_multi: dict[str, str] = {}
        orig_by_stem: dict[str, Path] = {}
        for idx, orig_p in enumerate(valid_pdbs):
            stem = f"state_{idx:02d}"
            staged_p = score_dir / f"{stem}.pdb"
            shutil.copy2(orig_p, staged_p)
            pdb_multi[staged_p.resolve().as_posix()] = ""
            orig_by_stem[stem] = orig_p

        pdb_json = score_dir / "pdb_path_multi.json"
        pdb_json.write_text(json.dumps(pdb_multi, indent=2), encoding="utf-8")

        runner_script = (Path(__file__).resolve().parent.parent / "utils" / "runner.py").resolve()
        n_batches = max(1, int(number_of_batches))
        cmd = [
            sys.executable, str(runner_script), str(score_script),
            "--model_type",                   "ligand_mpnn",
            "--checkpoint_ligand_mpnn",       str(weights_path),
            "--pdb_path_multi",               str(pdb_json),
            "--out_folder",                   str(score_dir),
            "--single_aa_score",              "1",
            "--use_sequence",                 "1",
            "--batch_size",                   "1",
            "--number_of_batches",            str(n_batches),
            "--seed",                         str(seed),
            "--ligand_mpnn_use_atom_context", "1",
            "--ligand_mpnn_cutoff_for_score", str(ligand_cutoff),
            "--verbose",                      "0",
        ]
        env = os.environ.copy()
        mpnn_root = ligand_script.parent
        current_pp = env.get("PYTHONPATH", "")
        env["PYTHONPATH"] = os.pathsep.join([str(mpnn_root)] + ([current_pp] if current_pp else []))

        res = subprocess.run(cmd, capture_output=True, text=True, check=False, env=env, timeout=180)
        if res.returncode != 0:
            logger.debug("  [MPNN-SCORE] Échec score.py (code=%d) : %s", res.returncode, res.stderr.strip()[:200])
            return {}

        import numpy as _np
        import torch as _torch

        out_map: dict[Path, dict[str, Any]] = {}
        for stem, orig_p in orig_by_stem.items():
            pt_file = score_dir / f"{stem}.pt"
            if not pt_file.is_file():
                continue
            try:
                data = _torch.load(str(pt_file), map_location="cpu", weights_only=False)
            except TypeError:
                data = _torch.load(str(pt_file), map_location="cpu")
            lp = _np.asarray(data.get("log_probs"), dtype=_np.float64)
            if lp.ndim == 3:
                lp = lp.mean(axis=0)  # (L, 21)
            out_map[orig_p] = {
                "log_probs": lp,
                "residue_names": data.get("residue_names") or {},
                "alphabet": str(data.get("alphabet") or "ACDEFGHIKLMNPQRSTVWYX"),
            }
        return out_map
    except Exception as exc:
        logger.debug("  [MPNN-SCORE] Scoring différentiel indisponible (%s).", exc)
        return {}


def _parse_global_score(header: str) -> float:
    """
    Extrait le score de confiance global depuis le header FASTA
    compatible avec ProteinMPNN (global_score=X, score=X)
    et LigandMPNN (overall_confidence=X, ligand_confidence=X).
    """
    for part in header.split(","):
        part = part.strip()
        for prefix in ("global_score=", "overall_confidence=", "score=", "ligand_confidence="):
            if part.startswith(prefix):
                try:
                    return float(part.split("=")[1].strip())
                except (ValueError, IndexError):
                    pass
    return 0.0


# ──────────────────────────────────────────────────────────────────────────────
# Mode dry_run (tests unitaires sans GPU)
# ──────────────────────────────────────────────────────────────────────────────

_AA_POOL = "ACDEFGHIKLMNPQRSTVWY"
_AROMATIC = "FYWH"


def _dry_run_sequences(
    scaffold   : Scaffold,
    num_seq    : int,
    output_dir : Path,
) -> list[DesignedSequence]:
    """Génère des séquences pseudo-aléatoires enrichies pour les tests sans GPU."""
    import random

    n_res = max(scaffold.n_residues, 70)
    designed: list[DesignedSequence] = []

    for i in range(num_seq):
        seq_chars = []
        for pos in range(n_res):
            if 30 <= pos <= 50 and random.random() < 0.20:
                seq_chars.append(random.choice(_AROMATIC))
            else:
                seq_chars.append(random.choice(_AA_POOL))

        sequence = "".join(seq_chars)
        score = round(random.uniform(0.3, 1.5), 4)
        fasta_out = output_dir / f"{scaffold.name}_seq_{i:02d}.fasta"
        props = compute_physicochemical_properties(sequence)

        ds = DesignedSequence(
            index      = i,
            scaffold   = scaffold,
            sequence   = sequence,
            fasta_path = fasta_out,
            mpnn_score = score,
            pi         = props["pi"],
            charge_ph7 = props["charge_ph7"],
            gravy      = props["gravy"],
            mw_kda     = props["mw_kda"],
            metadata   = {"dry_run": True, "instability": props["instability"]},
        )
        fasta_out.write_text(ds.to_fasta(), encoding="utf-8")
        designed.append(ds)

    return designed
