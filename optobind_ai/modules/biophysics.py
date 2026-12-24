"""
optobind_ai.modules.biophysics
==============================
Calcul des propriétés biophysiques et prédiction de la solubilité des variants.

Ce module combine :
  1. Le calcul analytique local (0 ms, 100% hors-ligne via Biopython ProtParam) :
     - Point isoélectrique (pI)
     - Charge nette à pH 7.4
     - Indice d'hydropathie globale (GRAVY)
     - Poids moléculaire (kDa) et indice d'instabilité
  2. L'interrogation sécurisée de l'API externe Protein-Sol (Université de Manchester)
     réservée uniquement aux meilleurs candidats finaux (Top 3).
     Cette requête est totalement non-bloquante : en cas de timeout réseau ou
     de panne du serveur distant, le pipeline continue sans interruption.
"""

from __future__ import annotations

import logging
import math
from pathlib import Path
import re
from typing import Any

from Bio.SeqUtils.ProtParam import ProteinAnalysis

log = logging.getLogger("optobind")

_STANDARD_AAS = set("ACDEFGHIKLMNPQRSTVWY")

# ──────────────────────────────────────────────────────────────────────────────
# Référentiel universel des ions métalliques (SMILES Chai-1, cutoffs, labels)
# ──────────────────────────────────────────────────────────────────────────────

METAL_ION_SPECS: dict[str, dict[str, Any]] = {
    "ZN":  {"element": "ZN", "smiles": "[Zn+2]", "label": "Zn2+", "cutoff": 2.75, "vdw": 1.39},
    "CA":  {"element": "CA", "smiles": "[Ca+2]", "label": "Ca2+", "cutoff": 2.95, "vdw": 1.74},
    "MG":  {"element": "MG", "smiles": "[Mg+2]", "label": "Mg2+", "cutoff": 2.65, "vdw": 1.73},
    "FE":  {"element": "FE", "smiles": "[Fe+2]", "label": "Fe2+", "cutoff": 2.75, "vdw": 1.40},
    "FE2": {"element": "FE", "smiles": "[Fe+2]", "label": "Fe2+", "cutoff": 2.75, "vdw": 1.40},
    "FE3": {"element": "FE", "smiles": "[Fe+3]", "label": "Fe3+", "cutoff": 2.75, "vdw": 1.40},
    "CU":  {"element": "CU", "smiles": "[Cu+2]", "label": "Cu2+", "cutoff": 2.75, "vdw": 1.40},
    "CU1": {"element": "CU", "smiles": "[Cu+]",  "label": "Cu+",  "cutoff": 2.75, "vdw": 1.40},
    "MN":  {"element": "MN", "smiles": "[Mn+2]", "label": "Mn2+", "cutoff": 2.80, "vdw": 1.40},
    "NI":  {"element": "NI", "smiles": "[Ni+2]", "label": "Ni2+", "cutoff": 2.75, "vdw": 1.63},
    "CO":  {"element": "CO", "smiles": "[Co+2]", "label": "Co2+", "cutoff": 2.75, "vdw": 1.40},
    "CD":  {"element": "CD", "smiles": "[Cd+2]", "label": "Cd2+", "cutoff": 2.85, "vdw": 1.58},
    "NA":  {"element": "NA", "smiles": "[Na+]",  "label": "Na+",  "cutoff": 3.00, "vdw": 2.27},
    "K":   {"element": "K",  "smiles": "[K+]",   "label": "K+",   "cutoff": 3.20, "vdw": 2.75},
    "HG":  {"element": "HG", "smiles": "[Hg+2]", "label": "Hg2+", "cutoff": 2.90, "vdw": 1.55},
    "PT":  {"element": "PT", "smiles": "[Pt+2]", "label": "Pt2+", "cutoff": 2.80, "vdw": 1.75},
    "AU":  {"element": "AU", "smiles": "[Au+]",  "label": "Au+",  "cutoff": 2.85, "vdw": 1.66},
    "MO":  {"element": "MO", "smiles": "[Mo+6]", "label": "Mo6+", "cutoff": 2.80, "vdw": 1.54},
    "SR":  {"element": "SR", "smiles": "[Sr+2]", "label": "Sr2+", "cutoff": 3.05, "vdw": 2.15},
    "BA":  {"element": "BA", "smiles": "[Ba+2]", "label": "Ba2+", "cutoff": 3.15, "vdw": 2.20},
    "LA":  {"element": "LA", "smiles": "[La+3]", "label": "La3+", "cutoff": 3.00, "vdw": 2.07},
    "GD":  {"element": "GD", "smiles": "[Gd+3]", "label": "Gd3+", "cutoff": 2.95, "vdw": 1.96},
    "EU":  {"element": "EU", "smiles": "[Eu+3]", "label": "Eu3+", "cutoff": 2.95, "vdw": 1.98},
    "TB":  {"element": "TB", "smiles": "[Tb+3]", "label": "Tb3+", "cutoff": 2.95, "vdw": 1.94},
    "PB":  {"element": "PB", "smiles": "[Pb+2]", "label": "Pb2+", "cutoff": 3.00, "vdw": 2.02},
    "V":   {"element": "V",  "smiles": "[V+3]",  "label": "V3+",  "cutoff": 2.75, "vdw": 1.40},
    "W":   {"element": "W",  "smiles": "[W+6]",  "label": "W6+",  "cutoff": 2.80, "vdw": 1.50},
}

ALL_METAL_SYMBOLS: set[str] = set(METAL_ION_SPECS.keys())

_SIDECHAIN_DONORS: dict[str, set[str]] = {
    "CYS": {"SG"},
    "HIS": {"ND1", "NE2"},
    "ASP": {"OD1", "OD2"},
    "GLU": {"OE1", "OE2"},
    "ASN": {"OD1"},
    "GLN": {"OE1"},
    "SER": {"OG"},
    "THR": {"OG1"},
    "TYR": {"OH"},
    "MET": {"SD"},
}


def _resolve_metal_spec(res_name: str, atom_name: str, elem: str) -> dict[str, Any] | None:
    """Identifie la spécification d'un ion métallique à partir des champs HETATM PDB."""
    for tok in (res_name.strip().upper(), elem.strip().upper(), atom_name.strip().upper()):
        if tok in METAL_ION_SPECS:
            return METAL_ION_SPECS[tok]
    return None


def _is_protein_metal_donor(res_name: str, atom_name: str) -> bool:
    """Retourne True si l'atome protéique peut coordonner un ion métallique (chaîne latérale ou O carbonyle)."""
    if atom_name == "O":
        return True
    donors = _SIDECHAIN_DONORS.get(res_name)
    return bool(donors and atom_name in donors)


def detect_target_metals(pdb_path: Path | str | None) -> list[dict[str, Any]]:
    """
    Détecte universellement tous les ions métalliques (lignes HETATM uniquement,
    sans jamais confondre un carbone-alpha ``ATOM ... CA`` avec du Calcium) dans
    un fichier PDB. Retourne une liste ordonnée de dicts (element, smiles, label,
    cutoff, chain, res_seq, pos).
    """
    if not pdb_path:
        return []
    path = Path(pdb_path)
    if not path.is_file():
        return []

    metals: list[dict[str, Any]] = []
    try:
        with path.open("r", encoding="utf-8", errors="ignore") as fh:
            for line in fh:
                if not line.startswith("HETATM"):
                    continue
                res_name = line[17:20].strip().upper()
                atom_name = line[12:16].strip().upper()
                elem = line[76:78].strip().upper() if len(line) >= 78 else ""
                spec = _resolve_metal_spec(res_name, atom_name, elem)
                if not spec:
                    continue
                try:
                    x = float(line[30:38].strip())
                    y = float(line[38:46].strip())
                    z = float(line[46:54].strip())
                    res_seq = int(line[22:26].strip())
                except Exception:
                    x, y, z, res_seq = 0.0, 0.0, 0.0, 0
                metals.append({
                    **spec,
                    "res_name": res_name,
                    "atom_name": atom_name,
                    "chain": (line[21] if len(line) > 21 else "A").strip() or "A",
                    "res_seq": res_seq,
                    "pos": (x, y, z),
                })
    except Exception as exc:
        log.debug("[METAL] Erreur détection métaux sur %s : %s", path.name, exc)
    return metals


def compute_physicochemical_properties(sequence: str) -> dict[str, float]:
    """
    Calcule les constantes physico-chimiques d'une séquence protéique en local.

    Parameters
    ----------
    sequence : Séquence d'acides aminés (chaîne brute).

    Returns
    -------
    dict avec 'pi', 'charge_ph7', 'gravy', 'mw_kda', 'instability'.
    """
    clean_seq = "".join(aa for aa in sequence.upper() if aa in _STANDARD_AAS)
    if not clean_seq:
        return {
            "pi": 7.0,
            "charge_ph7": 0.0,
            "gravy": 0.0,
            "mw_kda": 0.0,
            "instability": 0.0,
        }

    try:
        pa = ProteinAnalysis(clean_seq)
        return {
            "pi": round(float(pa.isoelectric_point()), 2),
            "charge_ph7": round(float(pa.charge_at_pH(7.4)), 2),
            "gravy": round(float(pa.gravy()), 3),
            "mw_kda": round(float(pa.molecular_weight()) / 1000.0, 2),
            "instability": round(float(pa.instability_index()), 1),
        }
    except Exception as exc:
        log.debug("[BIOPHYSICS] Erreur calcul ProtParam sur séquence : %s", exc)
        return {
            "pi": 7.0,
            "charge_ph7": 0.0,
            "gravy": 0.0,
            "mw_kda": 0.0,
            "instability": 0.0,
        }


def analyze_sequence_liabilities(
    sequence: str,
    exempt_positions: set[int] | list[int] | None = None,
    *,
    check_n_glyco: bool = False,
    include_weak_motifs: bool = False,
    helix_positions: set[int] | None = None,
    residue_sasa: dict[int, float] | None = None,
    met_sasa_threshold: float = 25.0,
) -> dict[str, Any]:
    """
    Analyse les motifs de vulnérabilité chimique et d'instabilité de séquence (Sequence Liabilities)
    en mode **1D rapide** (Pre-Filter) ou **3D-conscient** (Module 3 avec structure secondaire + SASA) :
      - Déamidation spontanée : ``NG`` toujours ; ``NS`` en 3D exposé hors hélice α.
      - Isomérisation de l'aspartate : ``DG`` toujours ; ``DS`` en 3D exposé hors hélice α.
      - Protection structurale 3D : les motifs succinimide (``NG/NS/DG/DS``) situés en
        **hélice α rigide** (``helix_positions``) ou **enfouis** (``SASA < 15 Å²``) sont
        exemptés car la cyclisation succinimide y est stériquement bloquée.
      - Clivage acide spontané : ``DP`` (actif partout hors motif verrouillé).
      - Homopolymères : ``>= 5`` résidus identiques consécutifs.
      - N-glycosylation ``N[^P][ST]`` : optionnel (``check_n_glyco=False`` par défaut car
        absent en *E. coli* / cytosol ; dédupliqué sur la position Asn pour éviter tout
        double comptage sur ``NGS/NGT/NSS/NST``).
      - Oxydation 3D des Méthionines exposées en surface (``SASA >= 25 Å²``, hors Met1)
        lorsque ``residue_sasa`` est fourni.

    Returns
    -------
    dict avec 'n_liabilities', 'liabilities', 'details', 'exempted'.
    """
    clean_seq = "".join(aa for aa in sequence.upper() if aa in _STANDARD_AAS)
    exempt_set: set[int] = {int(p) for p in exempt_positions} if exempt_positions else set()
    helix_set: set[int] = {int(p) for p in helix_positions} if helix_positions else set()
    liabilities: list[str] = []
    exempted: list[str] = []
    seen_asn_pos: set[int] = set()

    def _is_3d_succinimide_protected(pos_1: int) -> str | None:
        if helix_set and pos_1 in helix_set:
            return "helix_protected"
        if residue_sasa is not None and pos_1 in residue_sasa and float(residue_sasa[pos_1]) < 15.0:
            return "buried_protected"
        return None

    def _record(label: str, start_1: int, span_len: int, *, succinimide: bool = False) -> bool:
        span_pos = set(range(start_1, start_1 + span_len))
        if exempt_set and (span_pos & exempt_set):
            exempted.append(label)
            return False
        if succinimide:
            prot = _is_3d_succinimide_protected(start_1)
            if prot is not None:
                exempted.append(f"{label}:{prot}")
                return False
        liabilities.append(label)
        return True

    # 1. Déamidation spontanée (NG fort ; NS seulement en 3D exposé hors hélice)
    deam_pat = r"N[GS]" if include_weak_motifs else r"NG"
    for match in re.finditer(deam_pat, clean_seq):
        pos = match.start() + 1
        if _record(f"{match.group()}(pos:{pos}:deamidation)", pos, 2, succinimide=True):
            seen_asn_pos.add(pos)

    # 2. Isomérisation de l'aspartate (DG fort ; DS seulement en 3D exposé hors hélice)
    iso_pat = r"D[GS]" if include_weak_motifs else r"DG"
    for match in re.finditer(iso_pat, clean_seq):
        pos = match.start() + 1
        _record(f"{match.group()}(pos:{pos}:isomerization)", pos, 2, succinimide=True)

    # 3. Clivage acide spontané (vrai même en structure secondaire)
    for match in re.finditer(r"DP", clean_seq):
        pos = match.start() + 1
        _record(f"DP(pos:{pos}:acid_cleavage)", pos, 2)

    # 4. N-glycosylation consensus N-X-S/T (optionnel, dédupliqué sur la position Asn)
    if check_n_glyco:
        for match in re.finditer(r"N[^P][ST]", clean_seq):
            pos = match.start() + 1
            if pos in seen_asn_pos:
                continue  # Évite le double comptage sur NGS/NGT/NSS/NST
            _record(f"{match.group()}(pos:{pos}:n_glyco)", pos, 3)

    # 5. Homopolymères consécutifs (>= 5 du même acide aminé ; 4 Ala/Glu en hélice α sont bénins)
    for match in re.finditer(r"([A-Z])\1{4,}", clean_seq):
        pos = match.start() + 1
        motif = match.group()
        _record(f"{motif}(pos:{pos}:poly_{motif[0]})", pos, len(motif))

    # 6. Oxydation 3D des Méthionines exposées en surface (hors Met1 initiatrice)
    if residue_sasa is not None:
        for idx0, aa in enumerate(clean_seq):
            pos = idx0 + 1
            if aa == "M" and pos > 1 and float(residue_sasa.get(pos, 0.0)) >= met_sasa_threshold:
                _record(f"M(pos:{pos}:oxidation)", pos, 1)

    details = ", ".join(liabilities) if liabilities else "-"
    return {
        "n_liabilities": len(liabilities),
        "liabilities": liabilities,
        "exempted": exempted,
        "details": details,
    }


# ──────────────────────────────────────────────────────────────────────────────
# Smart Pre-Filter Universel (CPU, 0 ms) avant inférence 3D GPU
# ──────────────────────────────────────────────────────────────────────────────

def _effective_nll_score(seq: Any) -> float:
    """
    Normalise le score MPNN en équivalent NLL (plus petit = meilleur) :
      - LigandMPNN écrit ``overall_confidence = exp(-loss)`` ∈ (0, 1] (plus grand = meilleur).
      - ProteinMPNN écrit ``global_score = loss`` (plus petit = meilleur).
    """
    sc = float(getattr(seq, "mpnn_score", 0.0) or 0.0)
    meta = getattr(seq, "metadata", {}) or {}
    header = str(meta.get("mpnn_header", ""))
    model_tag = str(meta.get("mpnn_model") or meta.get("model") or meta.get("source") or "").lower()
    is_ligand_conf = "overall_confidence=" in header or (
        "ligandmpnn" in model_tag and 0.0 < sc <= 1.0
    )
    if is_ligand_conf:
        if sc <= 0.0:
            return 999.0
        return -math.log(max(sc, 1e-6))
    return sc


def _extract_target_motif_substrings(target_pdb: Path | None) -> list[str]:
    """
    Extrait les séquences continues (≥ 4 AA) des résidus protéiques verrouillés dans
    ``target_pdb`` (ex. boucle EF-hand Ca²⁺ ``DKDGDGTITTKE`` de 1CLL) afin d'exempter
    avec 100 % de précision leurs liabilities intrinsèques même si l'insertion N-ter
    BoltzGen est aléatoire (ex. ``50..62``) et sans fichier ``.trb``.
    """
    if not target_pdb or not Path(target_pdb).is_file():
        return []
    _aa3_to_1 = {
        "ALA": "A", "CYS": "C", "ASP": "D", "GLU": "E", "PHE": "F",
        "GLY": "G", "HIS": "H", "ILE": "I", "LYS": "K", "LEU": "L",
        "MET": "M", "ASN": "N", "PRO": "P", "GLN": "Q", "ARG": "R",
        "SER": "S", "THR": "T", "VAL": "V", "TRP": "W", "TYR": "Y",
        "MSE": "M",
    }
    by_chain: dict[str, list[tuple[int, str]]] = {}
    seen: set[tuple[str, int]] = set()
    try:
        for ln in Path(target_pdb).read_text(encoding="utf-8", errors="ignore").splitlines():
            if not ln.startswith("ATOM  "):
                continue
            ch = ln[21:22].strip() or "A"
            rname = ln[17:20].strip().upper()
            aa1 = _aa3_to_1.get(rname)
            if not aa1:
                continue
            try:
                rseq = int(ln[22:26].strip())
            except ValueError:
                continue
            if (ch, rseq) in seen:
                continue
            seen.add((ch, rseq))
            by_chain.setdefault(ch, []).append((rseq, aa1))
    except Exception:
        return []

    substrings: list[str] = []
    for items in by_chain.values():
        items.sort(key=lambda x: x[0])
        cur: list[str] = []
        prev_r: int | None = None
        for rseq, aa1 in items:
            if prev_r is not None and rseq != prev_r + 1:
                if len(cur) >= 4:
                    substrings.append("".join(cur))
                cur = []
            cur.append(aa1)
            prev_r = rseq
        if len(cur) >= 4:
            substrings.append("".join(cur))
    return substrings


def find_target_motif_positions_in_sequence(
    sequence: str,
    target_pdb: Path | None,
    motif_substrings: list[str] | None = None,
) -> set[int]:
    """Localise exactement les positions 1-based du motif cible verrouillé dans ``sequence``."""
    clean_seq = "".join(aa for aa in str(sequence or "").upper() if aa in _STANDARD_AAS)
    subs = motif_substrings if motif_substrings is not None else _extract_target_motif_substrings(target_pdb)
    found: set[int] = set()
    for sub in subs:
        if not sub or len(sub) > len(clean_seq):
            continue
        start = clean_seq.find(sub)
        while start != -1:
            found.update(range(start + 1, start + 1 + len(sub)))
            start = clean_seq.find(sub, start + 1)
    return found


def smart_pre_filter_sequences(
    sequences  : list[Any],
    target_pdb : Path | str,
    cfg        : dict[str, Any],
    logger     : logging.Logger | None = None,
) -> tuple[list[Any], list[tuple[Any, str]]]:
    """
    Pré-filtrage analytique universel (CPU, 0 ms) pour qualifier uniquement
    les séquences d'élite vers l'inférence 3D Chai-1 / AlphaFold.

    Critères universels :
      1. Sequence Liabilities (max_liabilities = 0)
      2. Parité et compatibilité universelle des Cystéines (avec ou sans ion métallique)
      3. Charge nette et pI (évitement du pI neutre et charge nulle)
      4. Score ProteinMPNN (max_mpnn_score)
      5. Quota Top-K par squelette (diversité des scaffolds)

    Returns
    -------
    (passed_sequences, rejected_sequences_with_reasons)
    """
    _log = logger or log
    pref_cfg = cfg.get("pre_filter", {})
    if not pref_cfg.get("enabled", True):
        _log.info("[PRE-FILTER] Pré-filtrage désactivé via configuration.")
        return sequences, []

    max_liab        = int(pref_cfg.get("max_liabilities", 0))
    filter_cys      = bool(pref_cfg.get("filter_cysteines", True))
    min_charge      = float(pref_cfg.get("min_net_charge", 0.8))
    avoid_pi        = bool(pref_cfg.get("avoid_neutral_pi", True))
    max_mpnn        = pref_cfg.get("max_mpnn_score", 1.40)
    max_mpnn        = float(max_mpnn) if max_mpnn is not None else None
    top_k           = int(pref_cfg.get("top_k_per_scaffold", 3))
    filter_native   = bool(pref_cfg.get("filter_native", True))

    # Détection automatique et universelle de tout ion métallique dans la cible (CA, ZN, MG, FE, ...)
    tgt_p = Path(target_pdb) if target_pdb else None
    has_metal = bool(detect_target_metals(tgt_p)) if (tgt_p and tgt_p.is_file()) else False
    target_cys_count = 0
    if tgt_p and tgt_p.is_file():
        try:
            seen_cys_res = set()
            with tgt_p.open("r", encoding="utf-8", errors="ignore") as fh:
                for line in fh:
                    if line.startswith("ATOM  "):
                        rname = line[17:20].strip().upper()
                        if rname == "CYS":
                            chain = line[21]
                            r_seq = line[22:26].strip()
                            seen_cys_res.add((chain, r_seq))
            target_cys_count = len(seen_cys_res)
        except Exception as exc:
            _log.debug("[PRE-FILTER] Erreur lecture cystéines cible : %s", exc)

    survivors: list[Any] = []
    # Filet de sécurité : séquences propres en Cys/pI/MPNN mais à (max_liab + 1) liability
    # (rescapées Top-1 uniquement pour les scaffolds ayant 0 survivant strict, corrigeables en Auto-Refine)
    soft_liab_candidates: dict[str, list[tuple[Any, str]]] = {}
    rejected: list[tuple[Any, str]] = []
    stats = {
        "liabilities": 0,
        "cysteines": 0,
        "precipitation": 0,
        "mpnn_score": 0,
        "native": 0,
        "duplicates": 0,
        "quota": 0,
    }
    existing_seqs: set[str] = {
        str(s).strip().upper()
        for s in (pref_cfg.get("existing_sequences") or [])
        if str(s).strip()
    }

    # Cache des positions du motif fonctionnel par squelette (exemption des liabilities natives,
    # ex. motifs DG obligatoires dans une boucle EF-hand Ca²⁺ D-K-D-G-D-G).
    motif_cache: dict[int, set[int]] = {}
    contigs_hint = str(cfg.get("rfdiffusion", {}).get("contigs", "") or "")
    target_motif_substrings = _extract_target_motif_substrings(tgt_p)

    def _get_motif_exempt_positions(seq_obj: Any) -> set[int]:
        raw_s = getattr(seq_obj, "sequence", "")
        seq_motif_hits = find_target_motif_positions_in_sequence(
            raw_s, tgt_p, motif_substrings=target_motif_substrings
        )
        scaf = getattr(seq_obj, "scaffold", None)
        if scaf is None:
            return seq_motif_hits
        sc_idx = getattr(scaf, "index", -1)
        if sc_idx in motif_cache:
            return motif_cache[sc_idx] | seq_motif_hits
        s_meta = getattr(scaf, "metadata", {}) or {}
        pos_set: set[int] = set()
        # En maturation / polissage / affinement local, exempter aussi les positions figées
        # (custom_fixed_positions) afin qu'une liability préexistante hors masque mutable ne
        # rejette pas les mutants locaux.
        if s_meta.get("custom_fixed_positions"):
            pos_set.update(int(p) for p in s_meta["custom_fixed_positions"])
        if s_meta.get("motif_positions"):
            pos_set.update(int(p) for p in s_meta["motif_positions"])
            motif_cache[sc_idx] = pos_set
            return pos_set | seq_motif_hits
        try:
            from optobind_ai.modules.sequencing import motif_positions_from_contigs
            pos_list = motif_positions_from_contigs(
                contigs_hint or "auto",
                len(raw_s),
                _log,
                scaffold_pdb=getattr(scaf, "pdb_path", None),
                target_pdb=tgt_p,
            )
            pos_set.update(int(p) for p in pos_list)
        except Exception:
            pass
        motif_cache[sc_idx] = pos_set
        return pos_set | seq_motif_hits

    for seq in sequences:
        # Exclure seq_00 si demandé (squelette poly-Gly RFdiffusion non optimisé),
        # MAIS conserver seq_00 si généré tout-atome par BoltzGen / BindCraft !
        scaf_meta = getattr(getattr(seq, "scaffold", None), "metadata", {}) or {}
        if filter_native and getattr(seq, "index", -1) == 0 and not scaf_meta.get("has_designed_sequence", False):
            rejected.append((seq, "Native seq_00 (non optimisée)"))
            stats["native"] += 1
            continue

        raw_seq = getattr(seq, "sequence", "")
        mpnn_sc = getattr(seq, "mpnn_score", 0.0)

        # 1. Pièges chimiques de séquence (1D fort : NG/DG/DP/poly>=5 ; N-glyco optionnel)
        exempt_pos = _get_motif_exempt_positions(seq)
        check_n_glyco = bool(pref_cfg.get("check_n_glyco", False))
        liab_info = analyze_sequence_liabilities(
            raw_seq,
            exempt_positions=exempt_pos,
            check_n_glyco=check_n_glyco,
            include_weak_motifs=False,
        )
        is_soft_liab = False
        soft_liab_reason = ""
        if liab_info["n_liabilities"] > max_liab:
            if liab_info["n_liabilities"] <= max_liab + 1 and top_k > 0:
                is_soft_liab = True
                soft_liab_reason = f"Liabilities: {liab_info['details']}"
            else:
                rejected.append((seq, f"Liabilities: {liab_info['details']}"))
                stats["liabilities"] += 1
                continue

        # 2. Règle universelle et adaptative des cystéines
        if filter_cys:
            c_count = raw_seq.count("C")
            if target_cys_count > 0:
                # Si le motif cible contient des Cys de coordination (ex: zinc finger):
                extra_cys = c_count - target_cys_count
                if c_count < target_cys_count:
                    rejected.append((seq, f"Cys={c_count} inférieure au motif cible ({target_cys_count} Cys requises)"))
                    stats["cysteines"] += 1
                    continue
                elif extra_cys % 2 != 0:
                    rejected.append((seq, f"Cys extra orpheline ({extra_cys} Cys supplémentaires non appariables)"))
                    stats["cysteines"] += 1
                    continue
            elif not has_metal:
                # Cible sans métal : toute Cys doit pouvoir s'apparier en pont disulfure
                if c_count % 2 != 0:
                    rejected.append((seq, f"Cys impaire ({c_count}) sans ion métallique (orpheline garantie)"))
                    stats["cysteines"] += 1
                    continue
            else:
                # Cible métallique sans Cys dans le motif (ex: Mg2+, Ca2+, ou site Zn His3/His4/Asp):
                # Les Cys de novo éventuelles doivent impérativement être en nombre pair pour faire des disulfures.
                if c_count % 2 != 0:
                    rejected.append((seq, f"Cys impaire ({c_count}) sur cible métallique sans Cys de coordination"))
                    stats["cysteines"] += 1
                    continue

        # 3. Risque de précipitation (pI neutre + charge quasi-nulle)
        if avoid_pi:
            phys = compute_physicochemical_properties(raw_seq)
            if abs(phys["charge_ph7"]) < min_charge and (7.1 <= phys["pi"] <= 7.7):
                rejected.append((seq, f"Risque précipitation (pI={phys['pi']:.2f}, q={phys['charge_ph7']:.2f})"))
                stats["precipitation"] += 1
                continue

        # 4. Score ProteinMPNN / LigandMPNN (normalisé en NLL)
        eff_nll = _effective_nll_score(seq)
        if max_mpnn is not None and eff_nll > max_mpnn:
            rejected.append((seq, f"Score MPNN ({mpnn_sc:.4f} / NLL={eff_nll:.2f}) > {max_mpnn:.2f}"))
            stats["mpnn_score"] += 1
            continue

        if is_soft_liab:
            scaf_id = getattr(getattr(seq, "scaffold", None), "name", "scaffold")
            soft_liab_candidates.setdefault(scaf_id, []).append((seq, soft_liab_reason))
            continue

        survivors.append(seq)

    # 4bis. Filet de sécurité par scaffold : si un squelette n'a 0 survivant strict
    # à cause d'une seule liability de surface (corrigeable par Auto-Refine), repêcher son Top-1
    surviving_scaffolds = {
        getattr(getattr(s, "scaffold", None), "name", "scaffold") for s in survivors
    }
    rescued_count = 0
    for scaf_id, soft_list in soft_liab_candidates.items():
        if scaf_id not in surviving_scaffolds and soft_list:
            soft_list.sort(key=lambda pair: _effective_nll_score(pair[0]))
            best_seq, _ = soft_list[0]
            survivors.append(best_seq)
            rescued_count += 1
            for drop_seq, drop_reason in soft_list[1:]:
                rejected.append((drop_seq, drop_reason))
                stats["liabilities"] += 1
        else:
            for drop_seq, drop_reason in soft_list:
                rejected.append((drop_seq, drop_reason))
                stats["liabilities"] += 1
    if rescued_count > 0:
        _log.info(
            "  🛟 [PRE-FILTER] Filet de sécurité : %d squelette(s) sans séquence à 0-liability repêché(s) (Top-1 à %d liability, corrigeable par Auto-Refine)",
            rescued_count,
            max_liab + 1,
        )

    # 5. Déduplication exacte (meilleur score MPNN prioritaire) + Quota Top-K par squelette
    # Élimine les séquences déjà validées (existing_sequences) et les doublons identiques
    # produits par LigandMPNN à basse température (ex. T=0.08).
    seen_seqs: set[str] = set(existing_seqs)
    unique_survivors: list[Any] = []
    for s in sorted(survivors, key=_effective_nll_score):
        seq_key = str(getattr(s, "sequence", "") or "").strip().upper()
        if seq_key and seq_key in seen_seqs:
            rejected.append((s, "Doublon exact de séquence (déjà retenue ou validée)"))
            stats["duplicates"] += 1
            continue
        if seq_key:
            seen_seqs.add(seq_key)
        unique_survivors.append(s)
    survivors = unique_survivors

    final_qualified: list[Any] = []
    if top_k > 0 and survivors:
        by_scaffold: dict[str, list[Any]] = {}
        for s in survivors:
            scaf_id = getattr(getattr(s, "scaffold", None), "name", "scaffold")
            by_scaffold.setdefault(scaf_id, []).append(s)

        for scaf_id, scaf_seqs in by_scaffold.items():
            scaf_seqs.sort(key=_effective_nll_score)
            kept = scaf_seqs[:top_k]
            dropped = scaf_seqs[top_k:]
            final_qualified.extend(kept)
            for d in dropped:
                rejected.append((d, f"Dépassement quota Top {top_k} du scaffold"))
                stats["quota"] += 1
    else:
        final_qualified = survivors

    n_total = len(sequences)
    n_kept = len(final_qualified)
    n_rej = len(rejected)
    gpu_saving = round(100.0 * (1.0 - n_kept / n_total), 1) if n_total > 0 else 0.0

    target_stage = str(pref_cfg.get("target_stage", "Chai-1") or "Chai-1")
    _log.info("  🎯 Smart Pre-Filter Universel (CPU) : %d séquences → %d qualifiées pour %s (%d éliminées)",
              n_total, n_kept, target_stage, n_rej)
    _log.info("     ↳ Rejets : %d Liabilities | %d Cys incompatibles | %d Précipitation | %d Score MPNN | %d Native | %d Doublons | %d Quota Top-%d",
              stats["liabilities"], stats["cysteines"], stats["precipitation"], stats["mpnn_score"], stats["native"], stats["duplicates"], stats["quota"], top_k)
    _log.info("     ↳ Économie GPU estimée : ~%.1f%% de temps de calcul économisé", gpu_saving)

    return final_qualified, rejected


def query_protein_sol(
    sequence: str,
    timeout: float = 8.0,
    logger: logging.Logger | None = None,
) -> dict[str, float] | None:
    """
    Interroge le serveur Protein-Sol (Université de Manchester) pour obtenir
    le score prédit d'expression soluble dans E. coli.

    Garanti non-bloquant : capture toute exception réseau ou de parsing et
    renvoie None pour ne jamais faire échouer le pipeline.

    Parameters
    ----------
    sequence : Séquence d'acides aminés.
    timeout  : Délai maximal d'attente en secondes (défaut: 8s).
    logger   : Logger partagé.

    Returns
    -------
    dict avec 'scaled_sol' et 'percent_sol' si succès, sinon None.
    """
    _log = logger or log
    clean_seq = "".join(aa for aa in sequence.upper() if aa in _STANDARD_AAS)
    if not clean_seq:
        return None

    try:
        import requests
        url = "https://protein-sol.manchester.ac.uk/cgi-bin/solubility/sequenceprediction.php"
        resp = requests.post(url, data={"sequence-input": clean_seq}, timeout=timeout)
        if resp.status_code != 200:
            _log.debug("[SOLUBILITY] Protein-Sol HTTP %s", resp.status_code)
            return None

        # Extraction de l'identifiant timestamp généré par le serveur
        match = re.search(r'var timestamp = "([a-f0-9]+)";', resp.text)
        if not match:
            _log.debug("[SOLUBILITY] Identifiant de résultat introuvable dans la réponse.")
            return None

        ts = match.group(1)
        res_url = f"https://protein-sol.manchester.ac.uk/results/solubility/run-{ts}/seq_prediction.txt"
        res_resp = requests.get(res_url, timeout=timeout)
        if res_resp.status_code != 200:
            return None

        for line in res_resp.text.splitlines():
            if line.startswith("SEQUENCE PREDICTIONS"):
                # Format: SEQUENCE PREDICTIONS,> Protein-sol,86.827, 0.756, 0.446, 7.890
                parts = [p.strip() for p in line.split(",")]
                if len(parts) >= 4:
                    percent_sol = float(parts[2])
                    scaled_sol = float(parts[3])
                    return {
                        "scaled_sol": round(scaled_sol, 3),
                        "percent_sol": round(percent_sol, 1),
                    }
        return None

    except Exception as exc:
        _log.warning(
            "  ⚠️ [Solubilité] Serveur externe Protein-Sol injoignable ou délai dépassé (%s) — étape ignorée en toute sécurité.",
            exc.__class__.__name__,
        )
        return None


def annotate_top_candidates_solubility(
    validation_results: list[Any],
    top_n: int = 3,
    logger: logging.Logger | None = None,
) -> None:
    """
    Sélectionne les top_n meilleurs candidats validés et les annote avec le score Protein-Sol.

    Parameters
    ----------
    validation_results : Liste des objets ValidationResult.
    top_n              : Nombre de candidats finaux à tester (défaut: 3).
    logger             : Logger partagé.
    """
    _log = logger or log
    if not validation_results or top_n <= 0:
        return

    from optobind_ai.utils.io_helpers import candidate_ranking_key

    # Tri unifié avec reporting.py : PASS d'abord, puis composite_score (intégrant Boltz-2 + MD_Score)
    ranked = sorted(validation_results, key=candidate_ranking_key, reverse=True)

    top_candidates = ranked[:top_n]
    _log.info(
        "  ▸ Analyse de solubilité Protein-Sol sur les %d meilleurs candidats :",
        len(top_candidates),
    )

    for cand in top_candidates:
        if cand.solubility_score is not None:
            continue
        res = query_protein_sol(cand.sequence.sequence, timeout=8.0, logger=_log)
        if res:
            cand.solubility_score = res["scaled_sol"]
            cand.solubility_percent = res["percent_sol"]
            status_sol = "SOLUBLE" if res["scaled_sol"] > 0.45 else "RISQUE D'AGREGATION"
            _log.info(
                "    ✓ %s : score=%.3f (seuil > 0.45) | solubilité=%.1f%% → %s",
                cand.sequence.name,
                res["scaled_sol"],
                res["percent_sol"],
                status_sol,
            )
        else:
            cand.solubility_score = None
            cand.solubility_percent = None


# ──────────────────────────────────────────────────────────────────────────────
# Cache SASA passe unique (atome + résidu) pour tous les analyseurs 3D
# ──────────────────────────────────────────────────────────────────────────────

def ensure_atom_and_residue_sasa(structure: Any) -> bool:
    """
    Calcule la SASA de Shrake-Rupley en UNE SEULE passe au niveau atome (``level="A"``)
    et agrège immédiatement ``residue.sasa = sum(atom.sasa)`` sur chaque résidu.

    Avantage : fournit simultanément la SASA exacte par atome (requise par ``analyze_buns``)
    et la SASA par résidu (requise par ``_compute_sasa_and_burial`` et ``analyze_cysteines``)
    pour le coût d'un seul appel Shrake-Rupley (~9 ms pour 100 AA).
    """
    if structure is None or len(structure) == 0:
        return False

    first_atom = next(structure.get_atoms(), None)
    if first_atom is None:
        return False

    has_atom_sasa = hasattr(first_atom, "sasa")
    if not has_atom_sasa:
        try:
            from Bio.PDB.SASA import ShrakeRupley
            sr = ShrakeRupley()
            sr.compute(structure, level="A")
        except Exception:
            return False

    # Toujours s'assurer que chaque résidu expose ``r.sasa`` (agrégation O(N_atoms) < 0.2 ms)
    first_res = next(structure.get_residues(), None)
    if first_res is not None and (not hasattr(first_res, "sasa") or not has_atom_sasa):
        for res in structure.get_residues():
            res.sasa = float(sum(getattr(a, "sasa", 0.0) for a in res.get_atoms()))
    return True


# ──────────────────────────────────────────────────────────────────────────────
# Analyse des cystéines orphelines (Unpaired / Free Cysteines)
# ──────────────────────────────────────────────────────────────────────────────

def analyze_cysteines(
    pdb_path: Path | str | None = None,
    metal_cutoff: float = 3.2,
    disulfide_cutoff: float = 3.0,
    logger: logging.Logger | None = None,
    structure: Any = None,
) -> dict[str, Any]:
    """
    Analyse les résidus CYS dans la structure 3D pour détecter les cystéines orphelines.

    Une cystéine est considérée comme 'sécurisée' si :
      1. Elle coordonne un ion métallique (SG à <= metal_cutoff Å d'un ion Zn²⁺, Fe, Cu...).
      2. Elle forme un pont disulfure structural (SG à <= disulfide_cutoff Å d'un autre CYS).
    
    Toute autre cystéine est classée comme 'orpheline' (unpaired), avec indication
    de son exposition au solvant (SASA) :
      - Exposée (SASA >= 10 Å²) : risque maximal d'oxydation et d'agrégation intermoléculaire.
      - Enfouie (SASA < 10 Å²) : enfouie dans le cœur, risque moindre mais déstabilisant.

    Parameters
    ----------
    pdb_path         : Chemin vers le fichier PDB ou mmCIF (optionnel si structure fournie).
    metal_cutoff     : Distance max SG - métal pour la coordination (Å, défaut 3.2).
    disulfide_cutoff : Distance max SG - SG pour un pont disulfure (Å, défaut 3.0).
    logger           : Logger partagé.
    structure        : Objet Bio.PDB.Structure pré-chargé en mémoire (optimisation I/O).

    Returns
    -------
    dict avec 'total_cys', 'metal_coord', 'disulfides', 'unpaired_cys', 'n_unpaired', 'details'.
    """
    _log = logger or log
    default_result: dict[str, Any] = {
        "total_cys": 0,
        "metal_coord": [],
        "disulfides": [],
        "unpaired_cys": [],
        "n_unpaired": 0,
        "details": "-",
    }

    if structure is None:
        if not pdb_path:
            return default_result
        path = Path(pdb_path)
        if not path.is_file():
            return default_result
        try:
            from Bio.PDB import PDBParser, MMCIFParser
            is_cif = path.suffix.lower() in [".cif", ".mmcif"]
            parser = MMCIFParser(QUIET=True) if is_cif else PDBParser(QUIET=True)
            structure = parser.get_structure("pred_struct", str(path))
        except Exception:
            return default_result

    if structure is None or len(structure) == 0:
        return default_result

    try:
        # Calcul SASA passe unique (atome + résidu) si pas déjà mis en cache
        ensure_atom_and_residue_sasa(structure)

        # 1. Extraction universelle des atomes métalliques (27 ions de METAL_ION_SPECS, hors AA standards)
        std_aa = {
            "ALA", "ARG", "ASN", "ASP", "CYS", "GLN", "GLU", "GLY", "HIS", "ILE",
            "LEU", "LYS", "MET", "PHE", "PRO", "SER", "THR", "TRP", "TYR", "VAL",
        }
        metal_atoms = []
        for atom in structure.get_atoms():
            resn = atom.parent.resname.upper()
            if resn in std_aa:
                continue
            elem = atom.element.strip().upper() if atom.element else ""
            name = atom.name.strip().upper()
            clean_name = "".join(c for c in name if c.isalpha())
            if (
                _resolve_metal_spec(resn, name, elem) is not None
                or clean_name in ALL_METAL_SYMBOLS
                or any(name.startswith(m) for m in ("ZN", "FE", "CU", "MG", "MN", "NI", "CO", "CD", "HG", "PT", "AU", "PB"))
            ):
                metal_atoms.append(atom)

        # 2. Identification des résidus CYS
        cys_residues = [r for r in structure.get_residues() if r.resname.upper() == "CYS"]
        if not cys_residues:
            return default_result

        # 3. Détection des Cys coordinant un métal
        metal_coord: set[int] = set()
        for r in cys_residues:
            if "SG" in r:
                for m in metal_atoms:
                    if (r["SG"] - m) <= metal_cutoff:
                        metal_coord.add(r.id[1])
                        break

        # 4. Détection des ponts disulfures entre Cys restantes
        paired_cys = set(metal_coord)
        disulfides: list[tuple[int, int]] = []
        remaining = [r for r in cys_residues if r.id[1] not in paired_cys and "SG" in r]

        for i in range(len(remaining)):
            r1 = remaining[i]
            if r1.id[1] in paired_cys:
                continue
            for j in range(i + 1, len(remaining)):
                r2 = remaining[j]
                if r2.id[1] in paired_cys:
                    continue
                if (r1["SG"] - r2["SG"]) <= disulfide_cutoff:
                    disulfides.append((r1.id[1], r2.id[1]))
                    paired_cys.add(r1.id[1])
                    paired_cys.add(r2.id[1])
                    break

        # 5. Détection des Cys orphelines (libres)
        unpaired: list[int] = [r.id[1] for r in cys_residues if r.id[1] not in paired_cys]

        details_list = []
        for r in cys_residues:
            if r.id[1] in unpaired:
                sasa = getattr(r, "sasa", 0.0)
                tag = "exp" if sasa >= 10.0 else "bur"
                details_list.append(f"C{r.id[1]}({tag}:{sasa:.0f}Å²)")

        details_str = ", ".join(details_list) if details_list else "-"

        return {
            "total_cys": len(cys_residues),
            "metal_coord": sorted(metal_coord),
            "disulfides": disulfides,
            "unpaired_cys": unpaired,
            "n_unpaired": len(unpaired),
            "details": details_str,
        }

    except Exception as exc:
        _log.debug("[BIOPHYSICS] Erreur lors de l'analyse des cystéines : %s", exc)
        return default_result


# ──────────────────────────────────────────────────────────────────────────────
# Analyse des interactions à l'interface (Liaisons H et Ponts Salins)
# ──────────────────────────────────────────────────────────────────────────────

def analyze_interface_interactions(
    pdb_path: Path | str | None = None,
    hbond_cutoff: float = 3.5,
    salt_bridge_cutoff: float = 4.0,
    logger: logging.Logger | None = None,
    structure: Any = None,
) -> dict[str, Any]:
    """
    Détecte et quantifie les liaisons hydrogène (H-bonds) et les ponts salins (salt bridges)
    formés à l'interface entre la protéine de novo (Chaîne principale) et ses partenaires
    (cible, récepteur ou ligand/fluorophore).

    Critères géométriques :
      - Liaisons hydrogène : Atomes électronégatifs donneur/accepteur (N, O, S) séparés par <= 3.5 Å.
      - Ponts salins       : Oxygène anionique (Asp/Glu) et azote cationique (Lys/Arg/His) séparés par <= 4.0 Å.

    Parameters
    ----------
    pdb_path           : Chemin du fichier PDB/CIF du complexe (optionnel si structure fournie).
    hbond_cutoff       : Distance maximale pour liaison H (Å, défaut 3.5).
    salt_bridge_cutoff : Distance maximale pour pont salin (Å, défaut 4.0).
    logger             : Logger partagé.
    structure          : Objet Bio.PDB.Structure pré-chargé en mémoire (optimisation I/O).

    Returns
    -------
    dict avec 'n_hbonds', 'n_salt_bridges', 'hbonds_details', 'salt_bridges_details'.
    """
    _log = logger or log
    default_result: dict[str, Any] = {
        "n_hbonds": 0,
        "n_salt_bridges": 0,
        "hbonds_details": [],
        "salt_bridges_details": [],
    }

    if structure is None:
        if not pdb_path:
            return default_result
        path = Path(pdb_path)
        if not path.is_file():
            return default_result
        try:
            from Bio.PDB import PDBParser, MMCIFParser
            is_cif = path.suffix.lower() in [".cif", ".mmcif"]
            parser = MMCIFParser(QUIET=True) if is_cif else PDBParser(QUIET=True)
            structure = parser.get_structure("complex", str(path))
        except Exception:
            return default_result

    if structure is None or len(structure) == 0:
        return default_result

    try:
        import numpy as np

        model = structure[0]
        chains = list(model.get_chains())
        std_aas = {
            "ALA", "CYS", "ASP", "GLU", "PHE", "GLY", "HIS", "ILE", "LYS", "LEU",
            "MET", "ASN", "PRO", "GLN", "ARG", "SER", "THR", "VAL", "TRP", "TYR"
        }

        if len(chains) > 1:
            # Plusieurs chaînes : Chaîne 0 = binder ; autres chaînes = cible / ligand
            prot_chain = chains[0]
            other_chains = chains[1:]
            prot_atoms = list(prot_chain.get_atoms())
            other_atoms = [a for ch in other_chains for a in ch.get_atoms()]
        else:
            # Chaîne unique (monomère / biocapteur monobloc) :
            # Séparer atomes protéiques des atomes non-standards / ligands / HETATMs
            prot_atoms = [a for a in model.get_atoms() if a.parent.resname.upper() in std_aas]
            other_atoms = [a for a in model.get_atoms() if a.parent.resname.upper() not in std_aas]

        if not prot_atoms or not other_atoms:
            return default_result

        # 1. Liaisons hydrogène à l'interface (Donneurs/Accepteurs N, O, S) — cKDTree O(N log N)
        prot_polar = [a for a in prot_atoms if a.element in {"N", "O", "S"}]
        other_polar = [a for a in other_atoms if a.element in {"N", "O", "S"}]

        hbonds: list[str] = []
        if prot_polar and other_polar:
            try:
                from scipy.spatial import cKDTree
                p_coords = np.array([a.coord for a in prot_polar], dtype=np.float32)
                o_coords = np.array([a.coord for a in other_polar], dtype=np.float32)
                neighbors = cKDTree(p_coords).query_ball_tree(cKDTree(o_coords), r=hbond_cutoff)
                for i_p, o_indices in enumerate(neighbors):
                    pa = prot_polar[i_p]
                    pr = pa.parent
                    for i_o in o_indices:
                        oa = other_polar[i_o]
                        opr = oa.parent
                        d = float(np.linalg.norm(pa.coord - oa.coord))
                        hbonds.append(f"{pr.resname}{pr.id[1]}:{pa.name}--{opr.resname}{opr.id[1]}:{oa.name} ({d:.1f}Å)")
            except Exception:
                for pa in prot_polar:
                    for oa in other_polar:
                        d = float(np.linalg.norm(pa.coord - oa.coord))
                        if d <= hbond_cutoff:
                            pr, opr = pa.parent, oa.parent
                            hbonds.append(f"{pr.resname}{pr.id[1]}:{pa.name}--{opr.resname}{opr.id[1]}:{oa.name} ({d:.1f}Å)")

        # 2. Ponts salins à l'interface (Anion: Asp/Glu, Cation: Lys/Arg/His)
        anion_p = [a for a in prot_atoms if (a.parent.resname == "ASP" and a.name in ["OD1", "OD2"]) or (a.parent.resname == "GLU" and a.name in ["OE1", "OE2"])]
        cation_p = [a for a in prot_atoms if (a.parent.resname == "LYS" and a.name == "NZ") or (a.parent.resname == "ARG" and a.name in ["NH1", "NH2", "NE"]) or (a.parent.resname == "HIS" and a.name in ["ND1", "NE2"])]

        anion_o = [a for a in other_atoms if (a.parent.resname == "ASP" and a.name in ["OD1", "OD2"]) or (a.parent.resname == "GLU" and a.name in ["OE1", "OE2"])]
        cation_o = [a for a in other_atoms if (a.parent.resname == "LYS" and a.name == "NZ") or (a.parent.resname == "ARG" and a.name in ["NH1", "NH2", "NE"]) or (a.parent.resname == "HIS" and a.name in ["ND1", "NE2"])]

        salt_bridges: list[str] = []
        for ca in cation_p:
            for aa in anion_o:
                d = float(np.linalg.norm(ca.coord - aa.coord))
                if d <= salt_bridge_cutoff:
                    salt_bridges.append(f"{ca.parent.resname}{ca.parent.id[1]}:{ca.name}--{aa.parent.resname}{aa.parent.id[1]}:{aa.name} ({d:.1f}Å)")

        for aa in anion_p:
            for ca in cation_o:
                d = float(np.linalg.norm(aa.coord - ca.coord))
                if d <= salt_bridge_cutoff:
                    salt_bridges.append(f"{aa.parent.resname}{aa.parent.id[1]}:{aa.name}--{ca.parent.resname}{ca.parent.id[1]}:{ca.name} ({d:.1f}Å)")

        return {
            "n_hbonds": len(hbonds),
            "n_salt_bridges": len(salt_bridges),
            "hbonds_details": hbonds,
            "salt_bridges_details": salt_bridges,
        }

    except Exception as exc:
        _log.debug("[BIOPHYSICS] Erreur lors de l'analyse des interactions d'interface : %s", exc)
        return default_result


# ──────────────────────────────────────────────────────────────────────────────
# Analyse des structures secondaires et du diagramme de Ramachandran
# ──────────────────────────────────────────────────────────────────────────────

def analyze_secondary_structure_and_ramachandran(
    pdb_path: Path | str | None = None,
    logger: logging.Logger | None = None,
    structure: Any = None,
) -> dict[str, Any]:
    """
    Analyse les angles dièdres du squelette (φ, ψ) de la protéine de novo pour :
      1. Assigner les structures secondaires (% Hélice α, % Brin β, % Boucle/Coil)
         avec filtre physique de consécutivité (Hélice >= 4 résidus, Brin >= 2 résidus).
      2. Détecter les résidus en régions énergétiquement interdites (Ramachandran Outliers).

    Fonctionne en pur Python/NumPy sans aucune dépendance externe (mkdssp / C++ non requis).

    Parameters
    ----------
    pdb_path  : Chemin du fichier PDB/CIF (optionnel si structure fournie).
    logger    : Logger partagé.
    structure : Objet Bio.PDB.Structure pré-chargé en mémoire (optimisation I/O).

    Returns
    -------
    dict avec :
      'helix_pct', 'beta_pct', 'coil_pct',
      'n_helix', 'n_beta', 'n_coil',
      'ramachandran_outliers_pct', 'n_ramachandran_outliers', 'ramachandran_details'.
    """
    _log = logger or log
    default_result: dict[str, Any] = {
        "helix_pct": 0.0,
        "beta_pct": 0.0,
        "coil_pct": 100.0,
        "n_helix": 0,
        "n_beta": 0,
        "n_coil": 0,
        "ramachandran_outliers_pct": 0.0,
        "n_ramachandran_outliers": 0,
        "ramachandran_details": "-",
    }

    if structure is None:
        if not pdb_path:
            return default_result
        path = Path(pdb_path)
        if not path.is_file():
            return default_result
        try:
            from Bio.PDB import PDBParser, MMCIFParser
            is_cif = path.suffix.lower() in [".cif", ".mmcif"]
            parser = MMCIFParser(QUIET=True) if is_cif else PDBParser(QUIET=True)
            structure = parser.get_structure("struct_dssp", str(path))
        except Exception:
            return default_result

    if structure is None or len(structure) == 0:
        return default_result

    try:
        from Bio.PDB import Polypeptide

        ppb = Polypeptide.PPBuilder()
        peptides = ppb.build_peptides(structure)

        if not peptides:
            return default_result

        phi_psi_map: list[tuple[str, int, float | None, float | None]] = []
        for pp in peptides:
            for res, (phi, psi) in zip(pp, pp.get_phi_psi_list()):
                p_deg = round(phi * 180.0 / 3.14159265, 1) if phi is not None else None
                s_deg = round(psi * 180.0 / 3.14159265, 1) if psi is not None else None
                phi_psi_map.append((res.resname, res.id[1], p_deg, s_deg))

        total = len(phi_psi_map)
        if total == 0:
            return default_result

        raw_ss: list[str] = []
        outliers: list[str] = []

        for rname, rid, phi, psi in phi_psi_map:
            if phi is None or psi is None:
                raw_ss.append("C")
                continue

            # ── Vérification Ramachandran (zones autorisées vs interdites) ──
            is_outlier = False
            if rname == "GLY":
                if abs(phi) < 20 and abs(psi) < 20:
                    is_outlier = True
            elif rname == "PRO":
                if not (-110 <= phi <= -30 and -80 <= psi <= 190):
                    is_outlier = True
            else:
                alpha_zone = (-160 <= phi <= -25 and -90 <= psi <= 50)
                beta_zone = (-180 <= phi <= -40 and (70 <= psi <= 180 or -180 <= psi <= -150))
                l_alpha_zone = (30 <= phi <= 100 and 10 <= psi <= 90)
                if not (alpha_zone or beta_zone or l_alpha_zone):
                    is_outlier = True

            if is_outlier:
                outliers.append(f"{rname}{rid}(φ={int(phi)}°,ψ={int(psi)}°)")

            # ── Affectation locale selon les bassins dièdres ──
            if -140 <= phi <= -30 and -90 <= psi <= -10:
                raw_ss.append("H")
            elif -180 <= phi <= -50 and (90 <= psi <= 180 or -180 <= psi <= -160):
                raw_ss.append("E")
            else:
                raw_ss.append("C")

        # ── Filtre de consécutivité (Hélice >= 4 résidus, Brin >= 2 résidus) ──
        filtered_ss = ["C"] * total

        # Hélices α (runs >= 4)
        i = 0
        while i < total:
            if raw_ss[i] == "H":
                j = i
                while j < total and raw_ss[j] == "H":
                    j += 1
                if j - i >= 4:
                    for k in range(i, j):
                        filtered_ss[k] = "H"
                i = j
            else:
                i += 1

        # Brins β (runs >= 2)
        i = 0
        while i < total:
            if raw_ss[i] == "E":
                j = i
                while j < total and raw_ss[j] == "E":
                    j += 1
                if j - i >= 2:
                    for k in range(i, j):
                        filtered_ss[k] = "E"
                i = j
            else:
                i += 1

        n_h = sum(1 for s in filtered_ss if s == "H")
        n_e = sum(1 for s in filtered_ss if s == "E")
        n_c = total - n_h - n_e

        helix_pct = round(100.0 * n_h / total, 1)
        beta_pct = round(100.0 * n_e / total, 1)
        coil_pct = round(100.0 * n_c / total, 1)

        evaluated_angles = sum(1 for _, _, p, s in phi_psi_map if p is not None and s is not None)
        outlier_pct = round(100.0 * len(outliers) / evaluated_angles, 1) if evaluated_angles else 0.0

        details = ", ".join(outliers[:3]) if outliers else "-"

        helix_positions = {idx + 1 for idx, s in enumerate(filtered_ss) if s == "H"}
        return {
            "helix_pct": helix_pct,
            "beta_pct": beta_pct,
            "coil_pct": coil_pct,
            "n_helix": n_h,
            "n_beta": n_e,
            "n_coil": n_c,
            "helix_positions": helix_positions,
            "ramachandran_outliers_pct": outlier_pct,
            "n_ramachandran_outliers": len(outliers),
            "ramachandran_details": details,
        }

    except Exception as exc:
        _log.debug("[BIOPHYSICS] Erreur analyse structures secondaires / Ramachandran : %s", exc)
        return default_result


# ──────────────────────────────────────────────────────────────────────────────
# Analyse et Préservation de la Coordination Métallique (Zn2+, etc.)
# ──────────────────────────────────────────────────────────────────────────────

def ensure_metal_coordination_conect(
    pdb_path: Path | str,
    cutoff: float | None = None,
    target_pdb: Path | str | None = None,
) -> dict[str, Any]:
    """
    Détecte tous les ions métalliques (Zn2+, Ca2+, Mg2+, Fe2+, Cu2+, Mn2+, lanthanides...)
    et les atomes coordinateurs (chaînes latérales Cys/His/Asp/Glu/Asn/Gln/Ser/Thr/Tyr/Met
    et oxygène carbonyle O) dans un PDB, puis injecte explicitement LINK et CONECT.
    Reconstitue également les CONECT du ligand organique.
    """
    path = Path(pdb_path)
    if not path.is_file():
        return {"metals": 0, "bonds": 0}

    import numpy as _np

    lines = path.read_text(encoding="utf-8").splitlines()

    metals = []
    coord_candidates = []
    lig_atoms = []
    existing_conect = set()
    existing_links = []

    for line in lines:
        if line.startswith("LINK"):
            existing_links.append(line)
        elif line.startswith("CONECT"):
            existing_conect.add(line)
        elif line.startswith(("ATOM", "HETATM")):
            try:
                serial = int(line[6:11].strip())
                name = line[12:16].strip().upper()
                res_name = line[17:20].strip().upper()
                chain = line[21]
                res_seq = int(line[22:26].strip())
                x = float(line[30:38].strip())
                y = float(line[38:46].strip())
                z = float(line[46:54].strip())
                elem = line[76:78].strip().upper() if len(line) >= 78 else ""
                pos = _np.array([x, y, z])
            except Exception:
                continue

            spec = _resolve_metal_spec(res_name, name, elem) if line.startswith("HETATM") else None
            if line.startswith("HETATM") and spec is not None:
                metals.append({
                    "serial": serial, "name": name, "res_name": res_name,
                    "chain": chain, "res_seq": res_seq, "pos": pos,
                    "cutoff": float(cutoff) if cutoff is not None else float(spec["cutoff"]),
                })
            elif line.startswith("HETATM"):
                if res_name not in {"HOH", "WAT", "DOD"}:
                    lig_atoms.append((serial, pos))
            elif _is_protein_metal_donor(res_name, name):
                coord_candidates.append({
                    "serial": serial, "name": name, "res_name": res_name,
                    "chain": chain, "res_seq": res_seq, "pos": pos,
                })

    new_links = []
    new_conects = []
    bonds_count = 0

    # Coordination métallique universelle (Zn2+, Ca2+, Mg2+, Fe2+, etc.)
    for m in metals:
        bonded_serials = []
        m_cutoff = m["cutoff"]
        for c in coord_candidates:
            d = _np.linalg.norm(m["pos"] - c["pos"])
            if d <= m_cutoff:
                bonded_serials.append(c["serial"])
                bonds_count += 1
                link_str = (
                    f"LINK         {c['name']:<4s}{c['res_name']:>3s} {c['chain']}{c['res_seq']:4d}                 "
                    f"{m['name']:<4s}{m['res_name']:>3s} {m['chain']}{m['res_seq']:4d}     1555   1555  {d:4.2f}"
                )
                new_links.append(link_str)
                new_conects.append(f"CONECT{c['serial']:5d}{m['serial']:5d}")

        if bonded_serials:
            for chunk_start in range(0, len(bonded_serials), 4):
                chunk = bonded_serials[chunk_start:chunk_start + 4]
                s_str = "".join(f"{s:5d}" for s in chunk)
                new_conects.append(f"CONECT{m['serial']:5d}{s_str}")

    # Reconstitution universelle des liaisons covalentes du ligand organique (DFHBI-1T, etc.)
    if lig_atoms:
        lig_bonds = {}
        for i in range(len(lig_atoms)):
            for j in range(i + 1, len(lig_atoms)):
                s1, p1 = lig_atoms[i]
                s2, p2 = lig_atoms[j]
                d = _np.linalg.norm(p1 - p2)
                if 1.15 <= d <= 1.75:
                    lig_bonds.setdefault(s1, []).append(s2)
                    lig_bonds.setdefault(s2, []).append(s1)

        for s in sorted(lig_bonds.keys()):
            targets = sorted(lig_bonds[s])
            for chunk_start in range(0, len(targets), 4):
                chunk = targets[chunk_start:chunk_start + 4]
                s_str = "".join(f"{t:5d}" for t in chunk)
                new_conects.append(f"CONECT{s:5d}{s_str}")

    header = []
    body = []
    conects = []

    for line in lines:
        if line.startswith("LINK"):
            continue
        elif line.startswith("CONECT"):
            conects.append(line)
        elif line.startswith("END"):
            continue
        elif line.startswith(("REMARK", "HEADER", "TITLE")):
            header.append(line)
        else:
            body.append(line)

    all_links = list(dict.fromkeys(new_links + existing_links))
    all_conects = list(dict.fromkeys(conects + new_conects))

    final_lines = header + all_links + body + all_conects + ["END"]
    path.write_text("\n".join(final_lines) + "\n", encoding="utf-8")

    return {"metals": len(metals), "bonds": bonds_count}


def analyze_metal_coordination(
    pdb_path: Path | str | None,
    cutoff: float | None = None,
    logger: logging.Logger | None = None,
) -> dict[str, Any]:
    """
    Analyse quantitative universelle de la sphère de coordination métallique
    (Zn2+, Ca2+, Mg2+, Fe2+, Cu2+, Mn2+, lanthanides...).
    Retourne le métal détecté, le nombre de ligands coordinateurs, les distances
    et la géométrie (incluant les oxygènes carbonyles O du squelette pour Ca2+/Mg2+).
    """
    _log = logger or log
    default_res: dict[str, Any] = {
        "metals_count": 0,
        "metal_element": "",
        "metal_label": "",
        "coordination_number": 0,
        "is_tetrahedral": False,
        "coordination_residues": [],
        "coordination_details": "-",
    }
    if not pdb_path:
        return default_res

    path = Path(pdb_path)
    if not path.is_file():
        return default_res

    try:
        import numpy as _np
        lines = path.read_text(encoding="utf-8", errors="ignore").splitlines()

        metals = []
        candidates = []

        for line in lines:
            if not line.startswith(("ATOM", "HETATM")):
                continue
            try:
                name = line[12:16].strip().upper()
                res_name = line[17:20].strip().upper()
                chain = line[21]
                res_seq = int(line[22:26].strip())
                x = float(line[30:38].strip())
                y = float(line[38:46].strip())
                z = float(line[46:54].strip())
                elem = line[76:78].strip().upper() if len(line) >= 78 else ""
                pos = _np.array([x, y, z])
            except Exception:
                continue

            spec = _resolve_metal_spec(res_name, name, elem) if line.startswith("HETATM") else None
            if line.startswith("HETATM") and spec is not None:
                metals.append({
                    "name": name, "res": res_name, "chain": chain, "seq": res_seq,
                    "pos": pos, "spec": spec,
                })
            elif line.startswith("ATOM") and _is_protein_metal_donor(res_name, name):
                candidates.append({"name": name, "res": res_name, "chain": chain, "seq": res_seq, "pos": pos})

        if not metals:
            return default_res

        # Évaluer le métal principal avec son rayon de coordination physiologique
        m = metals[0]
        m_spec = m["spec"]
        eff_cutoff = float(cutoff) if cutoff is not None else float(m_spec["cutoff"])
        coord_bonds = []
        for c in candidates:
            d = _np.linalg.norm(m["pos"] - c["pos"])
            if d <= eff_cutoff:
                coord_bonds.append((f"{c['res']}{c['seq']}({c['name']})", round(float(d), 2)))

        cn = len(coord_bonds)
        details = ", ".join(f"{res}:{d}Å" for res, d in coord_bonds) if coord_bonds else "-"

        return {
            "metals_count": len(metals),
            "metal_element": m_spec["element"],
            "metal_label": m_spec["label"],
            "coordination_number": cn,
            "is_tetrahedral": cn == 4,
            "coordination_residues": [r for r, _ in coord_bonds],
            "coordination_details": details,
        }

    except Exception as exc:
        _log.debug("[BIOPHYSICS] Erreur analyse coordination métallique : %s", exc)
        return default_res


# ──────────────────────────────────────────────────────────────────────────────
# Détecteur vectorisé BUNS (Buried Unsatisfied Polar Atoms) — SciPy cKDTree
# ──────────────────────────────────────────────────────────────────────────────

_STD_AA_3: frozenset[str] = frozenset({
    "ALA", "ARG", "ASN", "ASP", "CYS", "GLN", "GLU", "GLY", "HIS", "ILE",
    "LEU", "LYS", "MET", "PHE", "PRO", "SER", "THR", "TRP", "TYR", "VAL",
})
_WATER_RESNAMES: frozenset[str] = frozenset({"HOH", "WAT", "DOD", "H2O", "TIP", "SOL"})
_BACKBONE_POLAR: frozenset[str] = frozenset({"N", "O", "OXT"})
_PROTEIN_HBOND_DONOR_ATOMS: frozenset[str] = frozenset({
    "N", "NE", "NH1", "NH2", "ND1", "ND2", "NE1", "NE2", "NZ", "OG", "OG1", "OH",
})
_FLUOROPHORE_PRIORITY_RESNAMES: frozenset[str] = frozenset({
    "FLR", "HBC", "HBI", "DFH", "CRO", "DFP", "GFP", "BOD", "RHO",
})


def _load_structure_if_needed(pdb_path: Path | str | None, structure: Any) -> Any:
    """Charge une structure Bio.PDB uniquement si elle n'est pas déjà en mémoire."""
    if structure is not None:
        return structure
    if not pdb_path:
        return None
    path = Path(pdb_path)
    if not path.is_file():
        return None
    try:
        from Bio.PDB import MMCIFParser, PDBParser
        is_cif = path.suffix.lower() in (".cif", ".mmcif")
        parser = MMCIFParser(QUIET=True) if is_cif else PDBParser(QUIET=True)
        return parser.get_structure("struct", str(path))
    except Exception:
        return None


def _atom_element(atom: Any) -> str:
    """Déduit l'élément chimique en majuscules d'un atome Bio.PDB."""
    elem = (getattr(atom, "element", "") or "").strip().upper()
    if elem:
        return elem
    name = (getattr(atom, "name", "") or "").strip().upper()
    letters = "".join(c for c in name if c.isalpha())
    return letters[:1] if letters else ""


def analyze_buns(
    pdb_path: Path | str | None = None,
    structure: Any = None,
    sasa_cutoff: float = 2.0,
    hbond_cutoff: float = 3.5,
    metal_cutoff: float = 3.2,
    logger: logging.Logger | None = None,
) -> dict[str, Any]:
    """
    Détecte les atomes polaires enfouis non satisfaits (BUNS — Buried Unsatisfied Polar Atoms)
    par requête spatiale vectorisée ``scipy.spatial.cKDTree`` (< 1 ms sur CPU).

    Principe biophysique (Rosetta ``BuriedUnsatHbonds`` / Baker Lab) :
      Un atome polaire lourd (N ou O de chaîne latérale protéique ou de ligand organique)
      enfoui dans le cœur ou l'interface (SASA atomique < ``sasa_cutoff`` Å²) sans aucun
      partenaire de liaison hydrogène (atome polaire N/O d'un autre résidu ou backbone à
      <= ``hbond_cutoff`` Å) ni coordination métallique (<= ``metal_cutoff`` Å) inflige
      une pénalité de désolvatation de +2 à +5 kcal/mol et cause fréquemment un défaut de
      repliement ou de liaison en laboratoire.

    Réutilise directement la SASA atomique mise en cache par ``ensure_atom_and_residue_sasa``
    (zéro passe Shrake-Rupley supplémentaire).
    """
    _log = logger or log
    default_res: dict[str, Any] = {
        "n_buns": 0,
        "n_protein_buns": 0,
        "n_ligand_buns": 0,
        "n_buried_polar": 0,
        "buns_list": [],
        "buns_details": "-",
    }

    st = _load_structure_if_needed(pdb_path, structure)
    if st is None or len(st) == 0:
        return default_res

    try:
        import numpy as np
        from scipy.spatial import cKDTree

        if not ensure_atom_and_residue_sasa(st):
            return default_res

        polar_coords: list[np.ndarray] = []
        polar_res_keys: list[tuple[str, int, str]] = []
        polar_is_backbone: list[bool] = []
        polar_is_ligand: list[bool] = []

        # Sous-ensemble d'atomes candidats à être un BUNS (chaînes latérales + ligands organiques)
        cand_indices: list[int] = []
        cand_labels: list[str] = []
        cand_is_ligand: list[bool] = []

        metal_coords: list[np.ndarray] = []

        model = st[0]
        for chain in model:
            chain_id = str(chain.id).strip() or "A"
            for res in chain:
                resn = res.resname.strip().upper()
                res_seq = int(res.id[1])
                res_key = (chain_id, res_seq, resn)
                is_water = resn in _WATER_RESNAMES
                is_std_aa = resn in _STD_AA_3

                # Pré-calcul des coordonnées lourdes pour les ligands organiques (exclut les N tertiaires/amidiques deg>=3)
                lig_heavy_coords: list[np.ndarray] = []
                if not is_std_aa and not is_water:
                    for a_h in res:
                        if _atom_element(a_h) != "H":
                            lig_heavy_coords.append(a_h.coord)
                lig_heavy_arr = np.asarray(lig_heavy_coords, dtype=np.float64) if len(lig_heavy_coords) >= 4 else None

                for atom in res:
                    elem = _atom_element(atom)
                    if elem == "H":
                        continue
                    aname = atom.name.strip().upper()

                    # Détection des ions métalliques (satisfont les donneurs polaires)
                    if not is_std_aa and not is_water:
                        clean_name = "".join(c for c in aname if c.isalpha())
                        if (
                            _resolve_metal_spec(resn, aname, elem) is not None
                            or clean_name in ALL_METAL_SYMBOLS
                        ):
                            metal_coords.append(atom.coord)
                            continue

                    if elem not in ("N", "O"):
                        continue

                    idx = len(polar_coords)
                    is_bb = is_std_aa and (aname in _BACKBONE_POLAR)
                    is_lig = (not is_std_aa) and (not is_water)

                    polar_coords.append(atom.coord)
                    polar_res_keys.append(res_key)
                    polar_is_backbone.append(is_bb)
                    polar_is_ligand.append(is_lig)

                    # Exclure les azotes tertiaires / amidiques de ligand (deg covalent >= 3, sans H ni doublet accepteur fort, ex: DFHBI-1T:N2)
                    is_tertiary_lig_n = False
                    if is_lig and elem == "N" and lig_heavy_arr is not None:
                        dists_lig = np.linalg.norm(lig_heavy_arr - atom.coord, axis=1)
                        cov_deg = int(np.sum((dists_lig > 0.1) & (dists_lig <= 1.78)))
                        if cov_deg >= 3:
                            is_tertiary_lig_n = True

                    # Candidat BUNS : atome polaire de chaîne latérale ou de ligand enfoui
                    if not is_water and not is_bb and not is_tertiary_lig_n:
                        atom_sasa = float(getattr(atom, "sasa", 99.0))
                        if atom_sasa < sasa_cutoff:
                            cand_indices.append(idx)
                            cand_labels.append(f"{resn}{res_seq}:{aname}")
                            cand_is_ligand.append(is_lig)

        n_buried = len(cand_indices)
        if n_buried == 0 or not polar_coords:
            return default_res

        polar_arr = np.asarray(polar_coords, dtype=np.float64)
        polar_tree = cKDTree(polar_arr)
        cand_arr = polar_arr[cand_indices]

        # Requête batch vectorisée C pour tous les atomes polaires enfouis
        neighbors_batch = polar_tree.query_ball_point(cand_arr, r=float(hbond_cutoff))

        metal_satisfied = np.zeros(n_buried, dtype=bool)
        if metal_coords:
            metal_tree = cKDTree(np.asarray(metal_coords, dtype=np.float64))
            m_dists, _ = metal_tree.query(cand_arr, k=1)
            metal_satisfied = np.asarray(m_dists) <= float(metal_cutoff)

        buns_list: list[str] = []
        n_prot_buns = 0
        n_lig_buns = 0

        for i, p_idx in enumerate(cand_indices):
            if metal_satisfied[i]:
                continue

            my_key = polar_res_keys[p_idx]
            my_coord = polar_arr[p_idx]
            is_lig = cand_is_ligand[i]
            satisfied = False

            for nb_idx in neighbors_batch[i]:
                if nb_idx == p_idx:
                    continue
                nb_key = polar_res_keys[nb_idx]
                if nb_key != my_key:
                    satisfied = True
                    break
                # Intra-résidu : uniquement accepté si liaison H réelle (>= 2.60 Å,
                # exclut les géminaux OD1-OD2 / NH1-NH2 / OD1-ND2 qui sont à ~2.25 Å)
                # et backbone-chaîne latérale (ex: SER OG -> O) ou liaison H intra-ligand
                if (is_lig or polar_is_backbone[nb_idx]):
                    dist = float(np.linalg.norm(my_coord - polar_arr[nb_idx]))
                    if dist >= 2.60:
                        satisfied = True
                        break

            if not satisfied:
                buns_list.append(cand_labels[i])
                if is_lig:
                    n_lig_buns += 1
                else:
                    n_prot_buns += 1

        details = ", ".join(buns_list[:12]) + (" ..." if len(buns_list) > 12 else "") if buns_list else "-"
        return {
            "n_buns": len(buns_list),
            "n_protein_buns": n_prot_buns,
            "n_ligand_buns": n_lig_buns,
            "n_buried_polar": n_buried,
            "buns_list": buns_list,
            "buns_details": details,
        }
    except Exception as exc:
        _log.debug("[BIOPHYSICS] Erreur analyse BUNS : %s", exc)
        return default_res


# ──────────────────────────────────────────────────────────────────────────────
# Analyseur Photophysique du Fluorophore (Planarité cis SVD + Twist + Phénolate)
# ──────────────────────────────────────────────────────────────────────────────

def analyze_fluorophore_photophysics(
    pdb_path: Path | str | None = None,
    structure: Any = None,
    hbond_cutoff: float = 3.4,
    cage_cutoff: float = 4.5,
    expected_heavy_atoms: int | None = None,
    logger: logging.Logger | None = None,
) -> dict[str, Any]:
    """
    Évalue le verrouillage photophysique d'un fluorophore organique (HBC, HBI, DFHBI,
    DFHO, rhodamine, BODIPY, etc.) dans la poche protéique en pure NumPy/SciPy (< 1 ms).

    Critères biophysiques corrélés au rendement quantique de fluorescence (Φ_F) :
      1. **Planarité globale du cœur conjugué** (``planarity_rmsd``, Å) via SVD :
         un fluorophore verrouillé plan (< 0.12 Å) supprime la relaxation non-radiative TICT.
      2. **Angle de torsion inter-cycles** (``methine_twist_deg``, 0–90°) :
         partition du chromophore le long de son axe principal SVD en deux demi-cycles
         et mesure de l'angle dièdre entre leurs plans normaux locaux (plan < 12°, tordu > 35°).
      3. **Stabilisation H-bond du phénolate / tête polaire** (``n_phenolate_hbonds``) :
         nombre de donneurs protéiques (N/O) à <= ``hbond_cutoff`` Å des atomes O/N terminaux
         du fluorophore (abaisse le pKa et favorise la forme anionique émissive).
      4. **Confinement stérique de la cage** (``cage_contacts``, ``cage_density``) :
         densité de contacts lourds protéiques à <= ``cage_cutoff`` Å par atome lourd du dye.
    """
    _log = logger or log
    default_res: dict[str, Any] = {
        "has_fluorophore": False,
        "fluorophore_resname": "",
        "n_heavy_atoms": 0,
        "planarity_rmsd": None,
        "methine_twist_deg": None,
        "n_phenolate_hbonds": 0,
        "cage_contacts": 0,
        "cage_density": 0.0,
        "two_sided_clamp": False,
        "clamp_face_counts": (0, 0),
        "n_safe_pi_stack": 0,
        "trp_pet_risk": False,
        "photophysics_score": None,
        "hbond_anchor_positions": [],
        "pi_anchor_positions": [],
        "active_anchor_positions": [],
    }

    st = _load_structure_if_needed(pdb_path, structure)
    if st is None or len(st) == 0:
        return default_res

    try:
        import numpy as np
        from scipy.spatial import cKDTree

        model = st[0]
        prot_heavy_coords: list[np.ndarray] = []
        prot_donor_coords: list[np.ndarray] = []
        prot_donor_res_idx: list[int] = []
        pi_ring_groups: list[tuple[int, str, list[np.ndarray]]] = []
        organic_ligands: list[tuple[int, int, str, list[tuple[np.ndarray, str]]]] = []

        _RING_ATOMS: dict[str, set[str]] = {
            "PHE": {"CG", "CD1", "CD2", "CE1", "CE2", "CZ"},
            "TYR": {"CG", "CD1", "CD2", "CE1", "CE2", "CZ"},
            "HIS": {"CG", "ND1", "CD2", "CE1", "NE2"},
            "ARG": {"NE", "CZ", "NH1", "NH2"},
            "TRP": {"CG", "CD1", "CD2", "NE1", "CE2", "CE3", "CZ2", "CZ3", "CH2"},
        }

        prot_res_counter = 0
        for chain in model:
            for res in chain:
                resn = res.resname.strip().upper()
                if resn in _WATER_RESNAMES:
                    continue
                if resn in _STD_AA_3:
                    prot_res_counter += 1
                    ring_wanted = _RING_ATOMS.get(resn)
                    ring_pts: list[np.ndarray] = []
                    for atom in res:
                        elem = _atom_element(atom)
                        if elem == "H":
                            continue
                        prot_heavy_coords.append(atom.coord)
                        aname = atom.name.strip().upper()
                        if aname in _PROTEIN_HBOND_DONOR_ATOMS:
                            prot_donor_coords.append(atom.coord)
                            prot_donor_res_idx.append(prot_res_counter)
                        if ring_wanted is not None and aname in ring_wanted:
                            ring_pts.append(atom.coord)
                    if ring_wanted is not None and len(ring_pts) >= 4:
                        pi_ring_groups.append((prot_res_counter, resn, ring_pts))
                    continue

                # Résidu HETATM non-eau : collecter atomes lourds organiques (hors ions métalliques purs)
                heavy_atoms: list[tuple[np.ndarray, str]] = []
                n_cn = 0
                for atom in res:
                    elem = _atom_element(atom)
                    if elem == "H":
                        continue
                    aname = atom.name.strip().upper()
                    if _resolve_metal_spec(resn, aname, elem) is not None:
                        continue
                    heavy_atoms.append((atom.coord, elem))
                    if elem in ("C", "N"):
                        n_cn += 1

                if len(heavy_atoms) >= 8 and n_cn >= 6:
                    prio = 1 if (resn in _FLUOROPHORE_PRIORITY_RESNAMES or resn.startswith("LIG")) else 0
                    organic_ligands.append((prio, len(heavy_atoms), resn, heavy_atoms))

        if not organic_ligands:
            return default_res

        # Choisir le fluorophore prioritaire :
        # En mode bi-ligand (ex. ATP 31 at. + DFHO 20 at. tous deux nommés LIG),
        # `expected_heavy_atoms` garantit qu'on mesure bien le fluorophore et non la cible !
        if expected_heavy_atoms is not None and expected_heavy_atoms >= 6 and len(organic_ligands) > 1:
            organic_ligands.sort(
                key=lambda item: (
                    0 if abs(item[1] - expected_heavy_atoms) <= 1 else 1,
                    abs(item[1] - expected_heavy_atoms),
                    -item[0],
                    -item[1],
                )
            )
        else:
            organic_ligands.sort(key=lambda item: (item[0], item[1]), reverse=True)
        _, n_heavy, flr_resname, flr_atoms = organic_ligands[0]

        coords = np.asarray([c for c, _ in flr_atoms], dtype=np.float64)
        elems = [e for _, e in flr_atoms]

        # Graphe covalent rapide via cKDTree pour isoler le cœur conjugué et les hétéroatomes terminaux
        flr_tree = cKDTree(coords)
        cov_neighbors = flr_tree.query_ball_point(coords, r=1.78)
        degrees = np.asarray([max(0, len(nbs) - 1) for nbs in cov_neighbors], dtype=np.int32)

        # Cœur conjugué sp2 : atomes de degré 2 ou 3 (exclut les groupes sp3 comme -CH2-CF3 de DFHBI-1T)
        # + O/N terminaux directement rattachés au cœur conjugué
        sp3_center = (degrees >= 4)
        adj_to_sp3 = np.array(
            [any(sp3_center[j] for j in nbs if j != i) for i, nbs in enumerate(cov_neighbors)],
            dtype=bool,
        )
        core_mask = (degrees >= 2) & (degrees <= 3) & (~adj_to_sp3)
        for i, nbs in enumerate(cov_neighbors):
            if not core_mask[i] and elems[i] in ("O", "N") and not adj_to_sp3[i]:
                if any(core_mask[j] for j in nbs if j != i):
                    core_mask[i] = True

        core_coords = coords[core_mask] if int(core_mask.sum()) >= 6 else coords

        # 1. Planarité globale SVD : RMSD hors-plan = sigma_min / sqrt(N)
        centered = core_coords - core_coords.mean(axis=0)
        _, svals, vt = np.linalg.svd(centered, full_matrices=False)
        planarity_rmsd = float(svals[-1] / math.sqrt(len(core_coords))) if len(svals) >= 3 else 0.0

        # 2. Angle de torsion inter-cycles le long de l'axe principal v1
        proj = centered @ vt[0]
        # Partition en 2 demi-cycles (en écartant la charnière centrale étroite si assez d'atomes)
        left_mask = proj < -0.25
        right_mask = proj > 0.25
        if int(left_mask.sum()) < 3 or int(right_mask.sum()) < 3:
            med = float(np.median(proj))
            left_mask = proj <= med
            right_mask = proj > med

        methine_twist_deg = 0.0
        if int(left_mask.sum()) >= 3 and int(right_mask.sum()) >= 3:
            left_c = core_coords[left_mask]
            right_c = core_coords[right_mask]
            _, _, vt_l = np.linalg.svd(left_c - left_c.mean(axis=0), full_matrices=False)
            _, _, vt_r = np.linalg.svd(right_c - right_c.mean(axis=0), full_matrices=False)
            if vt_l.shape[0] >= 3 and vt_r.shape[0] >= 3:
                cos_ang = float(np.clip(abs(np.dot(vt_l[2], vt_r[2])), 0.0, 1.0))
                methine_twist_deg = float(math.degrees(math.acos(cos_ang)))

        # 3. Stabilisation H-bond des oxygènes phénoliques / carbonyles / têtes polaires (O, ou N terminal)
        polar_head_indices = [
            i for i, e in enumerate(elems)
            if e == "O" or (e == "N" and degrees[i] <= 1)
        ]
        n_phenolate_hbonds = 0
        hbond_anchor_positions: set[int] = set()
        if polar_head_indices and prot_donor_coords:
            donor_tree = cKDTree(np.asarray(prot_donor_coords, dtype=np.float64))
            head_coords = coords[polar_head_indices]
            hits = donor_tree.query_ball_point(head_coords, r=float(hbond_cutoff))
            # Compter les couples uniques (donneur protéique, tête polaire) + mémoriser les résidus ancres
            n_phenolate_hbonds = int(sum(len(h) for h in hits))
            for h in hits:
                for donor_i in h:
                    hbond_anchor_positions.add(prot_donor_res_idx[donor_i])

        # 4. Confinement stérique de la cage hydrophobe + étau moléculaire 2 faces (sandwich π)
        cage_contacts = 0
        pos_face_contacts = 0
        neg_face_contacts = 0
        two_sided_clamp = False
        clamp_factor = 1.0
        if prot_heavy_coords:
            prot_arr = np.asarray(prot_heavy_coords, dtype=np.float64)
            prot_tree = cKDTree(prot_arr)
            nearby_lists = prot_tree.query_ball_point(coords, r=float(cage_cutoff))
            unique_prot_atoms: set[int] = set()
            for nb in nearby_lists:
                unique_prot_atoms.update(nb)
            cage_contacts = len(unique_prot_atoms)
            if unique_prot_atoms and vt.shape[0] >= 3:
                core_center = core_coords.mean(axis=0)
                plane_n = vt[2]
                sel_xyz = prot_arr[list(unique_prot_atoms)]
                signed_h = (sel_xyz - core_center) @ plane_n
                pos_face_contacts = int(np.sum(signed_h > 1.0))
                neg_face_contacts = int(np.sum(signed_h < -1.0))
                two_sided_clamp = (pos_face_contacts >= 3 and neg_face_contacts >= 3)
                if two_sided_clamp:
                    clamp_factor = 1.0
                elif pos_face_contacts >= 1 and neg_face_contacts >= 1:
                    clamp_factor = 0.78
                else:
                    # Contact d'un seul côté du plan : n'empêche pas la rotation TICT vers le solvant
                    clamp_factor = 0.55

        cage_density = cage_contacts / max(1, n_heavy)

        # 4b. Stacking π–π / cation-π sûr (Phe, Tyr, His, Arg) & garde-fou PET face-à-face (Trp)
        n_safe_pi_stack = 0
        pi_anchor_positions: set[int] = set()
        trp_pet_risk = False
        if pi_ring_groups and vt.shape[0] >= 3 and len(core_coords) >= 6:
            core_plane_n = vt[2]
            core_tree = cKDTree(core_coords)
            for res_idx1, resn, ring_pts in pi_ring_groups:
                r_arr = np.asarray(ring_pts, dtype=np.float64)
                min_d = float(np.min(core_tree.query(r_arr)[0]))
                if min_d > 4.2:
                    continue
                r_centered = r_arr - r_arr.mean(axis=0)
                _, _, r_vt = np.linalg.svd(r_centered, full_matrices=False)
                if r_vt.shape[0] < 3:
                    continue
                cos_planes = float(abs(np.dot(r_vt[2], core_plane_n)))
                if resn == "TRP":
                    # Trp empilé face-à-face serré (< 3,9 Å, angle < 37°) → risque d'extinction PET
                    # (un Trp par le bord / liaison H comme W27 dans 6CZI a cos_planes < 0,80 → 0 pénalité !)
                    if min_d <= 3.9 and cos_planes >= 0.80:
                        trp_pet_risk = True
                else:
                    # Phe / Tyr / His / Arg cation-π en stacking parallèle décalé ou T-shaped
                    if min_d <= 4.1 and (cos_planes >= 0.65 or resn in ("PHE", "ARG")):
                        n_safe_pi_stack += 1
                        pi_anchor_positions.add(res_idx1)

        # 5. Score composite photophysique [0 - 100]
        # Cible H-bond calibrée sur 3 liaisons (6CZH/6CZI mFAP0/mFAP1 = 3–4 liaisons H)
        s_planar = max(0.0, min(1.0, 1.0 - (planarity_rmsd - 0.05) / 0.45))
        s_twist = max(0.0, min(1.0, 1.0 - (methine_twist_deg - 5.0) / 45.0))
        s_cage = max(0.0, min(1.0, (cage_density - 0.5) / 2.5)) * clamp_factor

        if polar_head_indices:
            s_hbond = min(1.0, n_phenolate_hbonds / 3.0)
            score = 35.0 * s_planar + 30.0 * s_twist + 20.0 * s_cage + 15.0 * s_hbond
        else:
            score = (35.0 * s_planar + 30.0 * s_twist + 20.0 * s_cage) * (100.0 / 85.0)

        if n_safe_pi_stack > 0:
            score = min(100.0, score + min(6.0, 4.0 * n_safe_pi_stack))
        if trp_pet_risk:
            score = max(0.0, score - 15.0)

        return {
            "has_fluorophore": True,
            "fluorophore_resname": flr_resname,
            "n_heavy_atoms": n_heavy,
            "planarity_rmsd": round(planarity_rmsd, 3),
            "methine_twist_deg": round(methine_twist_deg, 1),
            "n_phenolate_hbonds": n_phenolate_hbonds,
            "cage_contacts": cage_contacts,
            "cage_density": round(cage_density, 2),
            "two_sided_clamp": two_sided_clamp,
            "clamp_face_counts": (pos_face_contacts, neg_face_contacts),
            "n_safe_pi_stack": n_safe_pi_stack,
            "trp_pet_risk": trp_pet_risk,
            "photophysics_score": round(score, 1),
            "hbond_anchor_positions": sorted(hbond_anchor_positions),
            "pi_anchor_positions": sorted(pi_anchor_positions),
            "active_anchor_positions": sorted(hbond_anchor_positions | pi_anchor_positions),
        }
    except Exception as exc:
        _log.debug("[BIOPHYSICS] Erreur analyse photophysique fluorophore : %s", exc)
        return default_res


# ──────────────────────────────────────────────────────────────────────────────
# Rétro-traduction & Optimisation de Codons ADN pour Synthèse (Twist / IDT)
# ──────────────────────────────────────────────────────────────────────────────

_CODON_TABLES: dict[str, dict[str, list[str]]] = {
    "ecoli": {
        "A": ["GCG", "GCC", "GCA", "GCT"],
        "C": ["TGC", "TGT"],
        "D": ["GAT", "GAC"],
        "E": ["GAA", "GAG"],
        "F": ["TTT", "TTC"],
        "G": ["GGC", "GGT", "GGA"],
        "H": ["CAT", "CAC"],
        "I": ["ATT", "ATC"],
        "K": ["AAA", "AAG"],
        "L": ["CTG", "TTA", "TTG", "CTC"],
        "M": ["ATG"],
        "N": ["AAC", "AAT"],
        "P": ["CCG", "CCA", "CCT"],
        "Q": ["CAG", "CAA"],
        "R": ["CGT", "CGC"],
        "S": ["AGC", "TCT", "TCC", "AGT"],
        "T": ["ACC", "ACT", "ACG"],
        "V": ["GTG", "GTT", "GTA", "GTC"],
        "W": ["TGG"],
        "Y": ["TAT", "TAC"],
        "*": ["TAA"],
    },
    "human": {
        "A": ["GCC", "GCT", "GCA"],
        "C": ["TGC", "TGT"],
        "D": ["GAC", "GAT"],
        "E": ["GAG", "GAA"],
        "F": ["TTC", "TTT"],
        "G": ["GGC", "GGA", "GGG"],
        "H": ["CAC", "CAT"],
        "I": ["ATC", "ATT"],
        "K": ["AAG", "AAA"],
        "L": ["CTG", "CTC", "CTT"],
        "M": ["ATG"],
        "N": ["AAC", "AAT"],
        "P": ["CCC", "CCT", "CCA"],
        "Q": ["CAG", "CAA"],
        "R": ["CGG", "AGA", "AGG", "CGC"],
        "S": ["AGC", "TCC", "TCT"],
        "T": ["ACC", "ACA", "ACT"],
        "V": ["GTG", "GTC", "GTT"],
        "W": ["TGG"],
        "Y": ["TAC", "TAT"],
        "*": ["TGA"],
    },
}

_FORBIDDEN_RESTRICTION_SITES = {
    "BsaI_fwd": "GGTCTC",
    "BsaI_rev": "GAGACC",
    "BbsI_fwd": "GAAGAC",
    "BbsI_rev": "GTCTTC",
    "BsmBI_fwd": "CGTCTC",
    "BsmBI_rev": "GAGACG",
    "EcoRI": "GAATTC",
    "BamHI": "GGATCC",
    "NdeI": "CATATG",
    "XhoI": "CTCGAG",
}


def optimize_dna_sequence(
    protein_seq: str,
    host: str = "ecoli",
    add_his_tev: bool = True,
    add_stop: bool = True,
) -> dict[str, Any]:
    """
    Rétro-traduit et optimise une séquence protéique en ADN synthétique prêt pour
    commande de gènes (Twist Bioscience / IDT gBlocks) :
      - Maximisation de l'indice d'adaptation des codons (CAI) pour E. coli BL21 ou Homo sapiens.
      - Évitement des homopolymères (>= 5 bases identiques consécutives).
      - Élimination stricte des sites de restriction Golden Gate (BsaI, BbsI, BsmBI) et standard.
      - Ajout optionnel d'une étiquette N-terminale clivable His6-TEV.
    """
    clean_aa = "".join(c for c in protein_seq.upper().strip() if c in _STANDARD_AAS)
    if not clean_aa:
        raise ValueError("Séquence protéique vide ou invalide.")

    if add_his_tev:
        full_aa = "MGSSHHHHHHSSGENLYFQG" + (clean_aa[1:] if clean_aa.startswith("M") else clean_aa)
    else:
        full_aa = clean_aa if clean_aa.startswith("M") else ("M" + clean_aa)

    table = _CODON_TABLES.get(host.lower(), _CODON_TABLES["ecoli"])
    codons: list[str] = []

    for idx, aa in enumerate(full_aa):
        choices = table.get(aa, ["GCG"])
        chosen = choices[0]
        # Alterner légèrement pour équilibrer le %GC et éviter les répétitions locales
        if len(choices) > 1 and idx % 4 == 3:
            chosen = choices[1]

        prefix = "".join(codons[-2:])
        for cand in choices:
            test_window = prefix + cand
            has_homopoly = any(b * 5 in test_window for b in "ACGT")
            has_site = any(site in test_window for site in _FORBIDDEN_RESTRICTION_SITES.values())
            if not has_homopoly and not has_site:
                chosen = cand
                break
        codons.append(chosen)

    if add_stop:
        codons.append(table["*"][0])

    dna = "".join(codons)

    # Passe globale finale de nettoyage de tout site chevauchant
    for site_name, site_seq in _FORBIDDEN_RESTRICTION_SITES.items():
        pos = dna.find(site_seq)
        while pos != -1:
            codon_idx = pos // 3
            if codon_idx < len(full_aa):
                aa = full_aa[codon_idx]
                for alt in table.get(aa, []):
                    if alt != codons[codon_idx]:
                        codons[codon_idx] = alt
                        break
            dna = "".join(codons)
            new_pos = dna.find(site_seq)
            if new_pos == pos:
                break
            pos = new_pos

    gc_count = dna.count("G") + dna.count("C")
    gc_pct = round(100.0 * gc_count / len(dna), 1) if dna else 0.0
    remaining_sites = [k for k, v in _FORBIDDEN_RESTRICTION_SITES.items() if v in dna]

    return {
        "host": host.lower(),
        "protein_length_aa": len(full_aa),
        "dna_length_bp": len(dna),
        "gc_percent": gc_pct,
        "has_his6_tev": add_his_tev,
        "restriction_sites_free": len(remaining_sites) == 0,
        "protein_sequence": full_aa,
        "dna_sequence": dna,
    }


def measure_target_reporter_distance(
    pdb_path: Path | str | None = None,
    structure: Any = None,
    expected_reporter_heavy: int | None = None,
) -> float | None:
    """
    Mesure la distance centroïde-à-centroïde (Å) entre le site cible (ion métallique
    ou ligand organique cible) et le fluorophore rapporteur dans une structure 3D.
    Permet de détecter immédiatement les boucles découplées qui pendent à > 10–13 Å.
    """
    st = _load_structure_if_needed(pdb_path, structure)
    if st is None or len(st) == 0:
        return None
    try:
        import numpy as np

        model = st[0]
        metal_coords: list[np.ndarray] = []
        organic_groups: list[tuple[int, np.ndarray]] = []
        for chain in model:
            for res in chain:
                resn = res.resname.strip().upper()
                if resn in _WATER_RESNAMES or resn in _STD_AA_3:
                    continue
                m_pts: list[np.ndarray] = []
                o_pts: list[np.ndarray] = []
                for atom in res:
                    elem = _atom_element(atom)
                    if elem == "H":
                        continue
                    aname = atom.name.strip().upper()
                    if _resolve_metal_spec(resn, aname, elem) is not None:
                        m_pts.append(np.asarray(atom.coord, dtype=np.float64))
                    else:
                        o_pts.append(np.asarray(atom.coord, dtype=np.float64))
                metal_coords.extend(m_pts)
                if len(o_pts) >= 6:
                    organic_groups.append((len(o_pts), np.mean(np.vstack(o_pts), axis=0)))

        if not organic_groups:
            return None

        # Identifier le fluorophore (proche de expected_reporter_heavy si bi-ligand)
        if expected_reporter_heavy is not None and len(organic_groups) > 1:
            organic_groups.sort(key=lambda x: abs(x[0] - expected_reporter_heavy))
        reporter_center = organic_groups[0][1]

        if metal_coords:
            target_center = np.mean(np.vstack(metal_coords), axis=0)
            return round(float(np.linalg.norm(reporter_center - target_center)), 2)
        if len(organic_groups) >= 2:
            target_center = organic_groups[1][1]
            return round(float(np.linalg.norm(reporter_center - target_center)), 2)
        return None
    except Exception:
        return None


# Échelle d'hydrophobicité Black & Mould normalisée (centrée sur GLY = 0.0, Chennamsetty et al. PNAS)
_SAP_HYDROPHOBICITY: dict[str, float] = {
    "PHE":  0.500, "ILE":  0.443, "LEU":  0.443, "TRP":  0.378, "TYR":  0.380,
    "VAL":  0.325, "MET":  0.238, "PRO":  0.211, "CYS":  0.180, "ALA":  0.116,
    "HIS":  0.065, "GLY":  0.000, "THR": -0.050, "SER": -0.141, "LYS": -0.217,
    "GLN": -0.249, "ASN": -0.264, "GLU": -0.457, "ASP": -0.472, "ARG": -0.500,
}

# SASA maximale de référence par résidu (Å², Tien et al. 2013)
_SAP_MAX_SASA: dict[str, float] = {
    "ALA": 129.0, "ARG": 274.0, "ASN": 195.0, "ASP": 193.0, "CYS": 167.0,
    "GLN": 225.0, "GLU": 223.0, "GLY": 104.0, "HIS": 224.0, "ILE": 197.0,
    "LEU": 201.0, "LYS": 236.0, "MET": 224.0, "PHE": 240.0, "PRO": 159.0,
    "SER": 155.0, "THR": 172.0, "TRP": 285.0, "TYR": 263.0, "VAL": 174.0,
}


def analyze_spatial_aggregation_propensity(
    pdb_path          : Path | str | None = None,
    *,
    radius            : float = 5.0,
    hotspot_threshold : float = 0.35,
    structure         : Any = None,
    logger            : logging.Logger | None = None,
) -> dict[str, Any]:
    """
    Calcule le score 3D **SAP (*Spatial Aggregation Propensity*, Chennamsetty et al. PNAS)**
    sur la surface exposée au solvant en réutilisant la passe SASA unique déjà attachée à
    ``structure`` (~2 ms CPU, zéro API externe).

    Détecte les **patchs hydrophobes locaux collants** que ``%Hydro SASA`` global masque :
      - ``sap_max < 0.35`` : surface propre, faible risque d'agrégation en *E. coli*,
      - ``sap_max 0.35–0.55`` : patch local modéré (ouvert en priorité dans Auto-Refine),
      - ``sap_max > 0.65`` : point chaud d'agrégation sévère.
    """
    default: dict[str, Any] = {
        "sap_max": 0.0,
        "sap_pos_sum": 0.0,
        "n_sap_hotspots": 0,
        "hotspot_residues": [],
        "hotspot_details": "",
        "per_residue_sap": {},
    }
    st = _load_structure_if_needed(pdb_path, structure)
    if st is None or len(st) == 0:
        return default

    try:
        import numpy as np

        if not ensure_atom_and_residue_sasa(st):
            return default

        model = st[0]
        atom_coords: list[np.ndarray] = []
        atom_contrib: list[float] = []
        res_atom_indices: dict[int, list[int]] = {}
        res_meta: dict[int, tuple[str, int, float]] = {}  # idx1 -> (resname, resseq, rel_sasa)

        idx1 = 0
        for chain in model:
            for res in chain:
                if res.id[0] != " ":
                    continue
                rname = res.resname.strip().upper()
                if rname not in _SAP_HYDROPHOBICITY:
                    continue
                idx1 += 1
                h_val = _SAP_HYDROPHOBICITY[rname]
                max_sasa = _SAP_MAX_SASA[rname]
                res_sasa = float(getattr(res, "sasa", 0.0) or 0.0)
                rel_sasa = min(1.0, res_sasa / max_sasa) if max_sasa > 0 else 0.0
                res_meta[idx1] = (rname, int(res.id[1]), rel_sasa)

                a_indices: list[int] = []
                for atom in res:
                    if _atom_element(atom) == "H":
                        continue
                    a_sasa = float(getattr(atom, "sasa", 0.0) or 0.0)
                    a_idx = len(atom_coords)
                    atom_coords.append(np.asarray(atom.coord, dtype=np.float64))
                    atom_contrib.append((a_sasa / max_sasa) * h_val)
                    # Ancres de chaîne latérale (ou CA pour GLY) pour centrer la sphère SAP
                    aname = atom.name.strip().upper()
                    if aname not in ("N", "C", "O", "OXT") or rname == "GLY":
                        a_indices.append(a_idx)
                if a_indices:
                    res_atom_indices[idx1] = a_indices

        if not atom_coords or not res_atom_indices:
            return default

        coords_arr = np.vstack(atom_coords)
        contrib_arr = np.asarray(atom_contrib, dtype=np.float64)
        # Matrice booléenne de voisinage <= radius (Å)
        diff = coords_arr[:, None, :] - coords_arr[None, :, :]
        dist2 = np.sum(diff * diff, axis=-1)
        nbr_mask = dist2 <= (float(radius) ** 2)
        atom_sap = nbr_mask @ contrib_arr  # (N_atoms,)

        per_res_sap: dict[int, float] = {}
        hotspots: list[tuple[float, int, str]] = []
        sap_pos_sum = 0.0
        sap_max = 0.0

        for r_idx, a_idxs in res_atom_indices.items():
            rname, _, rel_sasa = res_meta[r_idx]
            if rel_sasa < 0.10:
                # Résidu enfoui dans le cœur : ne contribue pas à l'agrégation de surface
                per_res_sap[r_idx] = 0.0
                continue
            r_sap = float(np.max(atom_sap[a_idxs]))
            per_res_sap[r_idx] = round(r_sap, 3)
            if r_sap > 0.0:
                sap_pos_sum += r_sap
            if r_sap > sap_max:
                sap_max = r_sap
            if r_sap >= float(hotspot_threshold):
                hotspots.append((r_sap, r_idx, f"{rname}{r_idx}({r_sap:.2f})"))

        hotspots.sort(key=lambda x: (-x[0], x[1]))
        return {
            "sap_max": round(sap_max, 3),
            "sap_pos_sum": round(sap_pos_sum, 2),
            "n_sap_hotspots": len(hotspots),
            "hotspot_residues": [h[1] for h in hotspots],
            "hotspot_details": ", ".join(h[2] for h in hotspots[:8]),
            "per_residue_sap": per_res_sap,
        }
    except Exception as exc:
        if logger:
            logger.debug("[SAP] Calcul ignoré : %s", exc)
        return default




