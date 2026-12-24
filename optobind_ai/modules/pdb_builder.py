"""
optobind_ai.modules.pdb_builder
===============================
Construction et extraction 100% automatisées de fichiers PDB cibles prêts pour
RFdiffusion All-Atom, LigandMPNN / ProteinMPNN et Chai-1.

Fonctionnalités principales :
  1. Téléchargement automatique depuis RCSB PDB (code à 4 caractères, ex: 1A1L, 2CBA)
     ou AlphaFold Protein Structure Database (identifiant UniProt, ex: P00918).
  2. Inspection structurale complète : chaînes protéiques, ions métalliques et sphères
     de coordination 3D (angles, distances, géométrie Td/Oh), poches de ligands.
  3. Résolution de petites molécules / fluorophores en 3D depuis fichier SDF local
     ou l'API PubChem (nom chimique, CID ou SMILES).
  4. Extraction chirurgicale selon 3 modes universels :
     - ``metal_site``     : Site de coordination métallique (+ co-positionnement optionnel
                            sans clash d'un fluorophore rapporteur type DFHBI-1T).
     - ``ligand_pocket``  : Poche de liaison d'une petite molécule (+ résidus clés).
     - ``protein_binder`` : Domaine protéique cible nettoyé (+ détection hotspots).
  5. Synthèse mathématique exacte des ``contigs`` RFdiffusion : mesure les distances
     euclidiennes Cα-Cα entre résidus extraits et insère automatiquement les boucles
     de liaison (linkers) nécessaires pour garantir 0 distorsion stérique.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import logging
import math
from pathlib import Path
import re
from typing import Any
import warnings

import numpy as np
with warnings.catch_warnings():
    warnings.simplefilter("ignore")
    import requests

log = logging.getLogger("optobind.pdb_builder")

# ──────────────────────────────────────────────────────────────────────────────
# Constantes cristallographiques et chimiques
# ──────────────────────────────────────────────────────────────────────────────

STANDARD_AA = {
    "ALA", "ARG", "ASN", "ASP", "CYS", "GLN", "GLU", "GLY", "HIS", "ILE",
    "LEU", "LYS", "MET", "PHE", "PRO", "SER", "THR", "TRP", "TYR", "VAL",
}

AA_3TO1 = {
    "ALA": "A", "ARG": "R", "ASN": "N", "ASP": "D", "CYS": "C",
    "GLN": "Q", "GLU": "E", "GLY": "G", "HIS": "H", "ILE": "I",
    "LEU": "L", "LYS": "K", "MET": "M", "PHE": "F", "PRO": "P",
    "SER": "S", "THR": "T", "TRP": "W", "TYR": "Y", "VAL": "V",
}

from optobind_ai.modules.biophysics import ALL_METAL_SYMBOLS

METAL_ELEMENTS = set(ALL_METAL_SYMBOLS)

TRANSITION_METALS = {
    "ZN", "FE", "FE2", "FE3", "CU", "CU1", "MN", "NI", "CO", "CD",
    "MO", "V", "W", "HG", "PT", "AU", "LA", "GD", "EU", "TB", "PB",
}

CRYSTAL_ARTIFACTS = {
    "HOH", "WAT", "DOD", "SO4", "PO4", "GOL", "EDO", "PEG", "PGE", "PG4",
    "ACT", "ACE", "DMS", "FMT", "TRS", "EPE", "MES", "MPD", "CIT", "TAR",
    "CL", "BR", "IOD", "BME", "DTT", "NO3", "SUL",
}

# Acides aminés modifiés (ex: MSE sélénométhionine en phasage MAD, résidus phosphorylés)
# enregistrés en HETATM dans la PDB mais appartenant au squelette polymérique.
MODIFIED_AA_TO_CANONICAL: dict[str, str] = {
    "MSE": "MET", "FME": "MET", "MHO": "MET",
    "SEP": "SER", "TPO": "THR", "PTR": "TYR", "TYS": "TYR",
    "CSO": "CYS", "CSD": "CYS", "CME": "CYS", "OCS": "CYS",
    "CSS": "CYS", "CAS": "CYS", "CAF": "CYS", "SEC": "CYS", "SMC": "CYS",
    "KCX": "LYS", "MLY": "LYS", "M3L": "LYS", "MLZ": "LYS", "ALY": "LYS", "LLP": "LYS", "PYL": "LYS",
    "HYP": "PRO", "PCA": "GLU", "CGU": "GLU", "NEP": "HIS", "HIP": "HIS",
}

DONOR_ATOMS_BY_RES = {
    "CYS": {"SG"},
    "HIS": {"ND1", "NE2"},
    "ASP": {"OD1", "OD2"},
    "GLU": {"OE1", "OE2"},
    "MET": {"SD"},
    "SER": {"OG"},
    "THR": {"OG1"},
    "TYR": {"OH"},
    "ASN": {"OD1"},
    "GLN": {"OE1"},
}

COVALENT_RADII = {
    "H": 0.31, "C": 0.76, "N": 0.71, "O": 0.66, "F": 0.57,
    "P": 1.07, "S": 1.05, "CL": 1.02, "BR": 1.20, "I": 1.39, "B": 0.84,
}


@dataclass
class TargetBuildResult:
    """Résultat complet de la génération automatisée d'un PDB cible."""

    output_pdb       : Path
    ligand_sdf       : Path | None
    mode             : str
    source_id        : str
    recommended_contigs : str
    hotspot_residues : list[str]
    motif_summary    : list[dict[str, Any]] = field(default_factory=list)
    coordination_info: dict[str, Any]       = field(default_factory=dict)
    gap_analysis     : list[dict[str, Any]] = field(default_factory=list)
    warnings         : list[str]            = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "output_pdb": str(self.output_pdb.as_posix()),
            "ligand_sdf": str(self.ligand_sdf.as_posix()) if self.ligand_sdf else None,
            "mode": self.mode,
            "source_id": self.source_id,
            "recommended_contigs": self.recommended_contigs,
            "hotspot_residues": self.hotspot_residues,
            "motif_summary": self.motif_summary,
            "coordination_info": self.coordination_info,
            "gap_analysis": self.gap_analysis,
            "warnings": self.warnings,
        }


# ──────────────────────────────────────────────────────────────────────────────
# 1. Téléchargement RCSB PDB / AlphaFold DB
# ──────────────────────────────────────────────────────────────────────────────

def fetch_structure(
    source: str | Path,
    cache_dir: Path | None = None,
    timeout: float = 15.0,
) -> Path:
    """
    Résout une structure 3D depuis :
      - un chemin local (.pdb, .cif, .mmcif)
      - un code RCSB PDB à 4 caractères (ex: ``1A1L``, ``2CBA``, ``4KZE``)
      - un identifiant UniProt / AlphaFold DB (ex: ``P00918``, ``AF-P00918-F1``)
    """
    src_str = str(source).strip()
    local_candidate = Path(src_str)
    if local_candidate.is_file():
        return _ensure_pdb_format(local_candidate, cache_dir)

    if cache_dir is None:
        cache_dir = Path("inputs/targets/_cache")
    cache_dir.mkdir(parents=True, exist_ok=True)

    clean_id = src_str.upper()

    # Cas 1 : Identifiant RCSB PDB (4 caractères alphanumériques commençant par un chiffre)
    if re.fullmatch(r"[0-9][A-Z0-9]{3}", clean_id):
        cached_pdb = cache_dir / f"{clean_id}.pdb"
        if cached_pdb.is_file() and cached_pdb.stat().st_size > 200:
            return cached_pdb

        pdb_url = f"https://files.rcsb.org/download/{clean_id}.pdb"
        resp = requests.get(pdb_url, timeout=timeout)
        if resp.status_code == 200 and ("ATOM" in resp.text or "HETATM" in resp.text):
            cached_pdb.write_text(resp.text, encoding="utf-8")
            return cached_pdb

        # Fallback mmCIF si la structure n'est distribuée qu'en mmCIF
        cif_url = f"https://files.rcsb.org/download/{clean_id}.cif"
        resp_cif = requests.get(cif_url, timeout=timeout)
        if resp_cif.status_code == 200:
            cached_cif = cache_dir / f"{clean_id}.cif"
            cached_cif.write_text(resp_cif.text, encoding="utf-8")
            return _ensure_pdb_format(cached_cif, cache_dir)

        raise ValueError(f"Code PDB '{clean_id}' introuvable sur RCSB PDB.")

    # Cas 2 : Identifiant UniProt ou AlphaFold DB
    uniprot_id = clean_id
    if uniprot_id.startswith("AF-"):
        parts = uniprot_id.split("-")
        if len(parts) >= 2:
            uniprot_id = parts[1]

    if re.fullmatch(r"[OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9]([A-Z][A-Z0-9]{2}[0-9]){1,2}", uniprot_id):
        cached_af = cache_dir / f"AF_{uniprot_id}.pdb"
        if cached_af.is_file() and cached_af.stat().st_size > 200:
            return cached_af

        # Interrogation API AlphaFold EBI pour obtenir l'URL exacte de la dernière version
        api_url = f"https://alphafold.ebi.ac.uk/api/prediction/{uniprot_id}"
        api_resp = requests.get(api_url, timeout=timeout)
        if api_resp.status_code == 200:
            entries = api_resp.json()
            if isinstance(entries, list) and entries:
                pdb_dl = entries[0].get("pdbUrl")
                if pdb_dl:
                    r_pdb = requests.get(pdb_dl, timeout=timeout)
                    if r_pdb.status_code == 200:
                        cached_af.write_text(r_pdb.text, encoding="utf-8")
                        return cached_af

        # Fallback direct v4
        direct_url = f"https://alphafold.ebi.ac.uk/files/AF-{uniprot_id}-F1-model_v4.pdb"
        r_pdb = requests.get(direct_url, timeout=timeout)
        if r_pdb.status_code == 200 and "ATOM" in r_pdb.text:
            cached_af.write_text(r_pdb.text, encoding="utf-8")
            return cached_af

        raise ValueError(f"Structure AlphaFold introuvable pour l'identifiant UniProt '{uniprot_id}'.")

    raise ValueError(
        f"Source structurale invalide ou fichier introuvable : '{src_str}'. "
        "Fournissez un code PDB (ex: 1A1L), un ID UniProt (ex: P00918) ou un fichier local."
    )


def _ensure_pdb_format(path: Path, cache_dir: Path | None = None) -> Path:
    """Convertit un fichier mmCIF en PDB propre si nécessaire."""
    if path.suffix.lower() not in (".cif", ".mmcif"):
        return path

    out_dir = cache_dir or path.parent
    out_dir.mkdir(parents=True, exist_ok=True)
    out_pdb = out_dir / f"{path.stem}.pdb"
    if out_pdb.is_file() and out_pdb.stat().st_size > 200:
        return out_pdb

    from Bio.PDB import MMCIFParser, PDBIO
    parser = MMCIFParser(QUIET=True)
    structure = parser.get_structure(path.stem, str(path))
    io = PDBIO()
    io.set_structure(structure)
    io.save(str(out_pdb))
    return out_pdb


# ──────────────────────────────────────────────────────────────────────────────
# 2. Parsing atomique léger et nettoyage cristallographique (AltLoc, Modèle 0)
# ──────────────────────────────────────────────────────────────────────────────

def _parse_clean_pdb_atoms(pdb_path: Path) -> list[dict[str, Any]]:
    """
    Lit le premier modèle d'un PDB en filtrant les conformations alternatives (garde ' ', 'A', '1')
    et les hydrogènes cristallographiques redondants.
    """
    atoms: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, int, str, str]] = set()

    with pdb_path.open("r", encoding="utf-8", errors="ignore") as fh:
        for line in fh:
            if line.startswith("ENDMDL"):
                break
            if not line.startswith(("ATOM  ", "HETATM")):
                continue
            if len(line) < 54:
                continue

            altloc = line[16]
            if altloc not in (" ", "A", "1"):
                continue

            record = line[:6].strip()
            atom_name = line[12:16].strip()
            res_name = line[17:20].strip().upper()
            chain = line[21].strip() or "A"
            try:
                res_seq = int(line[22:26].strip())
            except ValueError:
                continue
            ins_code = line[26].strip()

            try:
                x = float(line[30:38])
                y = float(line[38:46])
                z = float(line[46:54])
            except ValueError:
                continue

            occupancy = 1.0
            bfactor = 20.0
            try:
                if len(line) >= 60 and line[54:60].strip():
                    occupancy = float(line[54:60])
                if len(line) >= 66 and line[60:66].strip():
                    bfactor = float(line[60:66])
            except ValueError:
                pass

            elem = ""
            if len(line) >= 78 and line[76:78].strip():
                elem = "".join(c for c in line[76:78].strip().upper() if c.isalpha())
            if not elem:
                stripped = "".join(c for c in atom_name.upper() if c.isalpha())
                elem = stripped[:2] if stripped[:2] in METAL_ELEMENTS else stripped[:1]

            # Normaliser les acides aminés polymériques modifiés (ex: MSE -> MET, SE -> SD)
            if res_name in MODIFIED_AA_TO_CANONICAL:
                orig_res = res_name
                res_name = MODIFIED_AA_TO_CANONICAL[orig_res]
                record = "ATOM"
                if orig_res == "MSE" and (atom_name == "SE" or elem == "SE"):
                    atom_name = "SD"
                    elem = "S"
                elif orig_res in {"SEP", "TPO", "PTR"} and atom_name in {"P", "O1P", "O2P", "O3P"}:
                    continue

            # Ignorer les hydrogènes pour alléger RFdiffusion / LigandMPNN
            if elem == "H":
                continue

            dedup_key = (chain, res_seq, ins_code, atom_name)
            if dedup_key in seen_keys:
                continue
            seen_keys.add(dedup_key)

            atoms.append({
                "record": "ATOM" if res_name in STANDARD_AA else record,
                "atom_name": atom_name,
                "res_name": res_name,
                "chain": chain,
                "res_seq": res_seq,
                "ins_code": ins_code,
                "coord": np.array([x, y, z], dtype=np.float64),
                "occupancy": occupancy,
                "bfactor": bfactor,
                "element": elem,
            })

    return atoms


def _group_residues(atoms: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Regroupe une liste d'atomes par résidu ordonné."""
    grouped: dict[tuple[str, int, str, str], dict[str, Any]] = {}
    order: list[tuple[str, int, str, str]] = []

    for a in atoms:
        key = (a["chain"], a["res_seq"], a["ins_code"], a["res_name"])
        if key not in grouped:
            grouped[key] = {
                "chain": a["chain"],
                "res_seq": a["res_seq"],
                "ins_code": a["ins_code"],
                "res_name": a["res_name"],
                "is_protein": a["res_name"] in STANDARD_AA,
                "atoms": [],
            }
            order.append(key)
        grouped[key]["atoms"].append(a)

    return [grouped[k] for k in order]


def _classify_coordination_geometry(metal_coord: np.ndarray, donor_coords: list[np.ndarray]) -> dict[str, Any]:
    """Calcule les angles L-M-L et identifie la géométrie de coordination 3D."""
    n = len(donor_coords)
    if n == 0:
        return {"n_bonds": 0, "geometry": "Uncoordinated", "mean_angle_deg": 0.0, "angles_deg": []}
    if n == 1:
        return {"n_bonds": 1, "geometry": "Monodentate (1)", "mean_angle_deg": 0.0, "angles_deg": []}

    vecs = []
    for dc in donor_coords:
        v = dc - metal_coord
        norm = float(np.linalg.norm(v))
        if norm > 1e-6:
            vecs.append(v / norm)

    angles: list[float] = []
    for i in range(len(vecs)):
        for j in range(i + 1, len(vecs)):
            cos_a = float(np.clip(np.dot(vecs[i], vecs[j]), -1.0, 1.0))
            angles.append(round(math.degrees(math.acos(cos_a)), 1))

    mean_angle = round(sum(angles) / len(angles), 1) if angles else 0.0

    if n == 2:
        geom = "Linear (2)" if mean_angle > 150 else "Bent (2)"
    elif n == 3:
        geom = "Trigonal Planar (3)" if mean_angle > 112 else "Trigonal Pyramidal (3)"
    elif n == 4:
        max_a = max(angles) if angles else 0.0
        if max_a > 155.0:
            geom = "Square Planar / Seesaw (4)"
        else:
            dev = abs(mean_angle - 109.5)
            geom = f"Tetrahedral Td (4, Δ={dev:.1f}°)"
    elif n == 5:
        geom = "Trigonal Bipyramidal / Square Pyramidal (5)"
    elif n == 6:
        geom = "Octahedral Oh (6)"
    else:
        geom = f"High-Coordination ({n})"

    return {
        "n_bonds": n,
        "geometry": geom,
        "mean_angle_deg": mean_angle,
        "angles_deg": angles,
    }


# ──────────────────────────────────────────────────────────────────────────────
# 3. Inspection complète d'une structure (API & Interface Web)
# ──────────────────────────────────────────────────────────────────────────────

def inspect_structure(source: str | Path, cache_dir: Path | None = None) -> dict[str, Any]:
    """
    Analyse une structure PDB/AlphaFold et renvoie l'inventaire structuré :
    chaînes protéiques, sites métalliques (avec résidus coordinants) et ligands organiques.
    """
    pdb_path = fetch_structure(source, cache_dir=cache_dir)
    atoms = _parse_clean_pdb_atoms(pdb_path)
    residues = _group_residues(atoms)

    prot_residues = [r for r in residues if r["is_protein"]]

    # 1. Inventaire des chaînes protéiques
    chains_info: dict[str, dict[str, Any]] = {}
    for r in prot_residues:
        ch = r["chain"]
        if ch not in chains_info:
            chains_info[ch] = {
                "chain": ch,
                "n_residues": 0,
                "min_res": r["res_seq"],
                "max_res": r["res_seq"],
                "seq_chars": [],
            }
        info = chains_info[ch]
        info["n_residues"] += 1
        info["min_res"] = min(info["min_res"], r["res_seq"])
        info["max_res"] = max(info["max_res"], r["res_seq"])
        info["seq_chars"].append(AA_3TO1.get(r["res_name"], "X"))

    chains_list = []
    for ch, info in chains_info.items():
        seq_str = "".join(info["seq_chars"])
        chains_list.append({
            "chain": ch,
            "n_residues": info["n_residues"],
            "residue_range": f"{info['min_res']}-{info['max_res']}",
            "sequence_preview": seq_str[:60] + ("..." if len(seq_str) > 60 else ""),
        })

    # 2. Inventaire des ions métalliques et sphères de coordination
    metals_list: list[dict[str, Any]] = []
    for r in residues:
        if r["is_protein"]:
            continue
        for a in r["atoms"]:
            if a["element"] in METAL_ELEMENTS or r["res_name"] in METAL_ELEMENTS:
                m_elem = a["element"] if a["element"] in METAL_ELEMENTS else r["res_name"]
                cutoff = 2.90 if m_elem in TRANSITION_METALS else 3.15
                coordinating = _find_coordinating_residues(a["coord"], prot_residues, cutoff=cutoff)
                geom_info = _classify_coordination_geometry(
                    a["coord"],
                    [c["donor_coord"] for c in coordinating],
                )
                metals_list.append({
                    "id": f"{m_elem}:{r['chain']}:{r['res_seq']}",
                    "element": m_elem,
                    "res_name": r["res_name"],
                    "chain": r["chain"],
                    "res_seq": r["res_seq"],
                    "coord": [round(float(v), 3) for v in a["coord"]],
                    "n_coordinating": len(coordinating),
                    "geometry": geom_info["geometry"],
                    "mean_angle_deg": geom_info["mean_angle_deg"],
                    "coordinating_residues": [
                        {
                            "chain": c["res"]["chain"],
                            "res_seq": c["res"]["res_seq"],
                            "res_name": c["res"]["res_name"],
                            "donor_atom": c["donor_atom"],
                            "distance_angstrom": c["distance"],
                        }
                        for c in coordinating
                    ],
                })

    # Trier les métaux par nombre de liaisons décroissant (le site catalytique complet en premier)
    metals_list.sort(key=lambda m: m["n_coordinating"], reverse=True)

    # 3. Inventaire des ligands organiques (hors solvants/tampons cristallographiques et métaux)
    ligands_list: list[dict[str, Any]] = []
    for r in residues:
        if r["is_protein"]:
            continue
        if r["res_name"] in CRYSTAL_ARTIFACTS or r["res_name"] in METAL_ELEMENTS or r["res_name"] in MODIFIED_AA_TO_CANONICAL:
            continue
        if len(r["atoms"]) == 1 and r["atoms"][0]["element"] in METAL_ELEMENTS:
            continue
        if len(r["atoms"]) < 3:
            continue
        # Ignorer tout autre acide aminé non-canonique incorporé dans une chaîne peptidique (N, CA, C, O)
        atom_names_set = {a["atom_name"] for a in r["atoms"]}
        if {"N", "CA", "C", "O"}.issubset(atom_names_set):
            continue

        lig_coords = np.array([a["coord"] for a in r["atoms"]], dtype=np.float64)
        pocket_res = _find_pocket_residues(lig_coords, prot_residues, cutoff=4.5)
        ligands_list.append({
            "id": f"{r['res_name']}:{r['chain']}:{r['res_seq']}",
            "res_name": r["res_name"],
            "chain": r["chain"],
            "res_seq": r["res_seq"],
            "n_heavy_atoms": len(r["atoms"]),
            "n_pocket_residues": len(pocket_res),
            "pocket_residues": [f"{p['chain']}{p['res_seq']}({p['res_name']})" for p in pocket_res[:12]],
        })

    return {
        "source": str(source),
        "resolved_pdb": str(pdb_path.as_posix()),
        "n_total_atoms": len(atoms),
        "chains": chains_list,
        "metals": metals_list,
        "ligands": ligands_list,
    }


def _find_coordinating_residues(
    metal_coord: np.ndarray,
    prot_residues: list[dict[str, Any]],
    cutoff: float = 2.90,
) -> list[dict[str, Any]]:
    """Détecte les résidus protéiques coordonnant un ion métallique par atome donneur."""
    matches: list[dict[str, Any]] = []
    for r in prot_residues:
        allowed_donors = DONOR_ATOMS_BY_RES.get(r["res_name"], set()) | {"O"}
        best_atom = None
        best_dist = 999.0
        best_coord = None

        for a in r["atoms"]:
            if a["atom_name"] in allowed_donors or a["element"] in {"S", "N", "O"}:
                # Privilégier les chaînes latérales donneuses sur l'oxygène du squelette
                if a["atom_name"] in {"N", "C", "CA", "CB"}:
                    continue
                d = float(np.linalg.norm(a["coord"] - metal_coord))
                if d <= cutoff and d < best_dist:
                    best_dist = d
                    best_atom = a["atom_name"]
                    best_coord = a["coord"]

        if best_atom is not None and best_coord is not None:
            matches.append({
                "res": r,
                "donor_atom": best_atom,
                "donor_coord": best_coord,
                "distance": round(best_dist, 2),
            })

    matches.sort(key=lambda x: (x["res"]["chain"], x["res"]["res_seq"]))
    return matches


def _find_pocket_residues(
    lig_coords: np.ndarray,
    prot_residues: list[dict[str, Any]],
    cutoff: float = 4.5,
) -> list[dict[str, Any]]:
    """Retourne les résidus protéiques situés à moins de ``cutoff`` Å d'un ligand."""
    pocket = []
    for r in prot_residues:
        r_coords = np.array([a["coord"] for a in r["atoms"]], dtype=np.float64)
        # Distance minimale atome-atome entre le résidu et le ligand
        diffs = r_coords[:, None, :] - lig_coords[None, :, :]
        min_d = float(np.min(np.linalg.norm(diffs, axis=-1)))
        if min_d <= cutoff:
            pocket.append({**r, "min_dist": round(min_d, 2)})
    pocket.sort(key=lambda x: x["min_dist"])
    return pocket


_AROMATIC_RING_ATOMS: dict[str, set[str]] = {
    "PHE": {"CG", "CD1", "CD2", "CE1", "CE2", "CZ"},
    "TYR": {"CG", "CD1", "CD2", "CE1", "CE2", "CZ"},
    "TRP": {"CG", "CD1", "CD2", "NE1", "CE2", "CE3", "CZ2", "CZ3", "CH2"},
    "HIS": {"CG", "ND1", "CD2", "CE1", "NE2"},
}


def _select_pharmacophore_anchors(
    lig_atoms: list[dict[str, Any]],
    pocket_candidates: list[dict[str, Any]],
    max_anchors: int = 4,
) -> list[dict[str, Any]]:
    """
    Sélection pharmacophorique intelligente et spatialement diversifiée des
    résidus d'ancrage autour d'un ligand organique :
      1. Garantit en priorité le meilleur résidu aromatique en π-π stacking
         (PHE/TYR/TRP/HIS empilé face à un cycle C/N du ligand à ≤ 4.2 Å),
         même si des liaisons H sur des phosphates sont plus courtes (~2.7 Å).
      2. Complète par les meilleurs donneurs/accepteurs de liaisons H et ponts
         salins (chaînes latérales privilégiées) tout en maximisant la couverture
         3D sur toute la longueur du ligand (ex. adénine + ribose + phosphates).
    """
    if max_anchors <= 0 or not pocket_candidates or not lig_atoms:
        return []

    lig_coords = np.array([a["coord"] for a in lig_atoms], dtype=np.float64)
    lig_elems = [str(a.get("element", "")).upper() for a in lig_atoms]
    polar_lig_idx = [i for i, e in enumerate(lig_elems) if e in {"N", "O", "F", "S"}]
    ring_lig_idx = [i for i, e in enumerate(lig_elems) if e in {"C", "N"}]

    annotated: list[dict[str, Any]] = []
    for r in pocket_candidates:
        r_atoms = r["atoms"]
        r_coords = np.array([a["coord"] for a in r_atoms], dtype=np.float64)
        dist_mat = np.linalg.norm(r_coords[:, None, :] - lig_coords[None, :, :], axis=-1)
        flat_min = int(np.argmin(dist_mat))
        _, best_lig_i = divmod(flat_min, dist_mat.shape[1])
        contact_pt = lig_coords[best_lig_i]

        # 1. Détection π-π stacking aromatique
        resn = str(r["res_name"]).upper()
        ring_set = _AROMATIC_RING_ATOMS.get(resn)
        is_pi_stack = False
        n_ring_contacts = 0
        min_ring_dist = 99.0
        if ring_set and ring_lig_idx:
            r_ring_idx = [i for i, a in enumerate(r_atoms) if str(a["atom_name"]).upper() in ring_set]
            if r_ring_idx:
                sub = dist_mat[np.ix_(r_ring_idx, ring_lig_idx)]
                min_ring_dist = float(np.min(sub))
                # Nombre d'atomes C/N du ligand faisant face au cycle aromatique (<= 4.2 Å)
                n_ring_contacts = int(np.sum(np.min(sub, axis=0) <= 4.2))
                if n_ring_contacts >= 3 and min_ring_dist <= 4.1:
                    is_pi_stack = True

        # 2. Détection liaisons H / ponts salins (polaire ↔ polaire <= 3.5 Å)
        polar_dist = 99.0
        is_sidechain_polar = False
        if polar_lig_idx:
            for ai, a in enumerate(r_atoms):
                el = str(a.get("element", "")).upper()
                if el not in {"N", "O", "S"}:
                    continue
                d_pol = float(np.min(dist_mat[ai, polar_lig_idx]))
                if d_pol < polar_dist:
                    polar_dist = d_pol
                if d_pol <= 3.5 and str(a["atom_name"]).upper() not in {"N", "O"}:
                    is_sidechain_polar = True
        is_hbond = polar_dist <= 3.5

        role = "π-stacking" if is_pi_stack else ("liaison H" if is_hbond else "contact poche")
        annotated.append({
            **r,
            "_contact_pt": contact_pt,
            "_is_pi_stack": is_pi_stack,
            "_n_ring_contacts": n_ring_contacts,
            "_min_ring_dist": min_ring_dist,
            "_is_hbond": is_hbond,
            "_is_sidechain_polar": is_sidechain_polar,
            "_polar_dist": polar_dist,
            "anchor_role": role,
        })

    selected: list[dict[str, Any]] = []
    remaining = list(annotated)

    # Étape 1 : Garantir le meilleur ancrage aromatique π-π stacking s'il existe
    pi_candidates = [c for c in remaining if c["_is_pi_stack"]]
    if pi_candidates and max_anchors >= 2:
        pi_candidates.sort(key=lambda c: (-c["_n_ring_contacts"], c["_min_ring_dist"]))
        best_pi = pi_candidates[0]
        selected.append(best_pi)
        remaining.remove(best_pi)

    # Étape 2 : Sélection gloutonne combinant force pharmacophorique + couverture 3D du ligand
    while len(selected) < max_anchors and remaining:
        best_item = None
        best_score = -1e9
        for cand in remaining:
            score = -0.65 * float(cand["min_dist"])
            if cand["_is_sidechain_polar"]:
                score += 3.2
            elif cand["_is_hbond"]:
                score += 1.9
            if cand["_is_pi_stack"]:
                score += 1.8

            # Bonus de diversité spatiale sur la surface du ligand
            if selected:
                d_spread = min(
                    float(np.linalg.norm(cand["_contact_pt"] - s["_contact_pt"]))
                    for s in selected
                )
                score += 0.45 * min(7.0, d_spread)

            if score > best_score:
                best_score = score
                best_item = cand

        if best_item is None:
            break
        selected.append(best_item)
        remaining.remove(best_item)

    # Nettoyer les champs internes avant retour
    cleaned = []
    for s in selected:
        cleaned.append({k: v for k, v in s.items() if not k.startswith("_")})
    return cleaned


# ──────────────────────────────────────────────────────────────────────────────
# 4. Résolution 3D de Ligands / Fluorophores (SDF local ou API PubChem)
# ──────────────────────────────────────────────────────────────────────────────

def fetch_ligand_3d(
    identifier: str | Path,
    output_sdf: Path | None = None,
    timeout: float = 15.0,
) -> tuple[Path, list[dict[str, Any]]]:
    """
    Charge un ligand 3D depuis un fichier SDF local ou le télécharge automatiquement
    depuis l'API PubChem (par nom chimique, CID numérique ou chaîne SMILES).

    Returns
    -------
    tuple[Path, list[dict]]
        (chemin_sdf, liste_atomes_lourds)
    """
    ident_str = str(identifier).strip()
    local_p = Path(ident_str)
    if local_p.is_file():
        atoms = parse_sdf_heavy_atoms(local_p)
        return local_p, atoms

    # Vérifier dans inputs/ligands/
    preset_p = Path("inputs/ligands") / f"{ident_str}.sdf"
    if preset_p.is_file():
        return preset_p, parse_sdf_heavy_atoms(preset_p)

    if output_sdf is None:
        safe_slug = re.sub(r"[^A-Za-z0-9_-]+", "_", ident_str)[:32].strip("_") or "ligand"
        output_sdf = Path("inputs/ligands") / f"{safe_slug}.sdf"
    output_sdf.parent.mkdir(parents=True, exist_ok=True)

    # Déterminer le namespace PubChem : cid, smiles ou name
    if ident_str.isdigit():
        ns = f"cid/{ident_str}"
    elif any(c in ident_str for c in ("=", "#", "@", "(", ")", "[", "]")) and " " not in ident_str:
        ns = f"smiles/{requests.utils.quote(ident_str, safe='')}"
    else:
        ns = f"name/{requests.utils.quote(ident_str, safe='')}"

    # 1. Essayer le conformère 3D MMFF94 PubChem
    for record_type in ("3d", "2d"):
        url = f"https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/{ns}/SDF?record_type={record_type}"
        resp = requests.get(url, timeout=timeout)
        if resp.status_code == 200 and "V2000" in resp.text:
            output_sdf.write_text(resp.text, encoding="utf-8")
            atoms = parse_sdf_heavy_atoms(output_sdf)
            if atoms:
                return output_sdf, atoms

    raise ValueError(
        f"Impossible de résoudre le ligand '{ident_str}' sur PubChem ou localement. "
        "Vérifiez le nom chimique, le CID PubChem ou fournissez un fichier .sdf."
    )


def parse_sdf_heavy_atoms(sdf_path: Path) -> list[dict[str, Any]]:
    """
    Extrait les atomes lourds (hors H), leurs coordonnées 3D et leur graphe covalent
    d'un fichier SDF V2000. Si les coordonnées sont en 2D normalisée (longueur de
    liaison moyenne < 1.18 Å, ex: 1.00 Å OEChem), les coordonnées sont mises à
    l'échelle physique (~1.42 Å/liaison) autour du centroïde.
    """
    lines = sdf_path.read_text(encoding="utf-8", errors="ignore").splitlines()
    counts_idx = -1
    for idx, line in enumerate(lines[:15]):
        if "V2000" in line:
            counts_idx = idx
            break

    if counts_idx == -1:
        return []

    counts_line = lines[counts_idx]
    try:
        n_atoms = int(counts_line[:3].strip())
        n_bonds = int(counts_line[3:6].strip()) if len(counts_line) >= 6 and counts_line[3:6].strip() else 0
    except ValueError:
        parts = counts_line.split()
        n_atoms = int(parts[0]) if parts else 0
        n_bonds = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0

    heavy_atoms: list[dict[str, Any]] = []
    elem_counters: dict[str, int] = {}
    sdf_to_heavy: dict[int, int] = {}

    atom_start = counts_idx + 1
    atom_end = min(atom_start + n_atoms, len(lines))
    for sdf_idx, i in enumerate(range(atom_start, atom_end), start=1):
        parts = lines[i].split()
        if len(parts) < 4:
            continue
        try:
            x, y, z = float(parts[0]), float(parts[1]), float(parts[2])
        except ValueError:
            continue
        elem = "".join(c for c in parts[3].upper() if c.isalpha())
        if elem == "H":
            continue
        heavy_idx = len(heavy_atoms)
        sdf_to_heavy[sdf_idx] = heavy_idx
        elem_counters[elem] = elem_counters.get(elem, 0) + 1
        atom_name = f"{elem}{elem_counters[elem]}"[:4]
        heavy_atoms.append({
            "atom_name": atom_name,
            "element": elem,
            "coord": np.array([x, y, z], dtype=np.float64),
            "bonded_heavy_indices": [],
        })

    # Lecture explicite de la table de liaisons SDF V2000
    bond_lengths: list[float] = []
    bond_start = atom_start + n_atoms
    bond_end = min(bond_start + n_bonds, len(lines))
    for i in range(bond_start, bond_end):
        line = lines[i]
        try:
            a1 = int(line[:3].strip())
            a2 = int(line[3:6].strip())
        except ValueError:
            parts = line.split()
            if len(parts) < 2:
                continue
            try:
                a1, a2 = int(parts[0]), int(parts[1])
            except ValueError:
                continue
        if a1 in sdf_to_heavy and a2 in sdf_to_heavy and a1 != a2:
            h1, h2 = sdf_to_heavy[a1], sdf_to_heavy[a2]
            if h2 not in heavy_atoms[h1]["bonded_heavy_indices"]:
                heavy_atoms[h1]["bonded_heavy_indices"].append(h2)
            if h1 not in heavy_atoms[h2]["bonded_heavy_indices"]:
                heavy_atoms[h2]["bonded_heavy_indices"].append(h1)
            bond_lengths.append(float(np.linalg.norm(heavy_atoms[h1]["coord"] - heavy_atoms[h2]["coord"])))

    # Si aucune table de liaisons n'a pu être lue, nettoyer le champ optionnel
    if not any(a["bonded_heavy_indices"] for a in heavy_atoms):
        for a in heavy_atoms:
            a.pop("bonded_heavy_indices", None)
    elif bond_lengths:
        mean_bond = sum(bond_lengths) / len(bond_lengths)
        if 0.2 < mean_bond < 1.18:
            scale = 1.42 / mean_bond
            coords = np.array([a["coord"] for a in heavy_atoms], dtype=np.float64)
            center = np.mean(coords, axis=0)
            for a in heavy_atoms:
                a["coord"] = center + (a["coord"] - center) * scale

    return heavy_atoms


# ──────────────────────────────────────────────────────────────────────────────
# 5. Synthèse Mathématique des Contigs RFdiffusion avec Linkers (Boucles 3D)
# ──────────────────────────────────────────────────────────────────────────────

def synthesize_optimal_contigs(
    motif_residues: list[dict[str, Any]],
    min_length: int = 70,
    max_length: int = 100,
    chain_id: str = "A",
) -> tuple[str, list[dict[str, Any]]]:
    """
    Calcule le contig RFdiffusion optimal en mesurant les écarts géométriques 3D
    réels entre les carbones alpha (Cα) des résidus du motif.

    - Si deux résidus consécutifs ont d(Cα_i, Cα_{i+1}) <= 4.25 Å (liaison peptidique native),
      ils sont fusionnés dans un même bloc rigide (ex: ``A1-2``).
    - Si d(Cα_i, Cα_{i+1}) > 4.25 Å, une boucle flexible ``Lmin-Lmax`` calibrée sur la
      distance euclidienne est automatiquement insérée pour éliminer toute tension stérique !

    Returns
    -------
    tuple[str, list[dict]]
        (contig_string, gap_analysis_details)
    """
    if not motif_residues:
        return f"{min_length}-{max_length}", []

    def _get_atom_coord(res: dict[str, Any], aname: str) -> np.ndarray | None:
        for a in res.get("atoms", []):
            if a["atom_name"] == aname:
                return a["coord"]
        return None

    blocks: list[list[int]] = [[1]]
    gap_loops: list[tuple[int, int]] = []
    gap_details: list[dict[str, Any]] = []

    for idx in range(len(motif_residues) - 1):
        r_curr = motif_residues[idx]
        r_next = motif_residues[idx + 1]
        ca_curr = _get_atom_coord(r_curr, "CA")
        ca_next = _get_atom_coord(r_next, "CA")
        c_curr  = _get_atom_coord(r_curr, "C")
        n_next  = _get_atom_coord(r_next, "N")

        ca_dist = float(np.linalg.norm(ca_next - ca_curr)) if (ca_curr is not None and ca_next is not None) else 0.0
        cn_dist = float(np.linalg.norm(n_next - c_curr)) if (c_curr is not None and n_next is not None) else 9.9

        is_peptide_contiguous = (ca_dist <= 4.25 and cn_dist <= 1.75)

        if is_peptide_contiguous:
            blocks[-1].append(idx + 2)
            gap_details.append({
                "from": f"{r_curr['res_name']}{idx + 1}",
                "to": f"{r_next['res_name']}{idx + 2}",
                "ca_distance_angstrom": round(ca_dist, 2),
                "contiguous": True,
                "inserted_loop": "0 (peptide bond)",
            })
        else:
            # Calibration biophysique de la longueur de boucle requise :
            # Pas axial d'une hélice α (~1.5 Å/AA) à brin étendu (~3.0 Å/AA)
            l_min = max(2, int(math.ceil(ca_dist / 2.85)))
            l_max = max(l_min + 2, int(math.ceil(ca_dist / 1.45)) + 2)
            gap_loops.append((l_min, l_max))
            blocks.append([idx + 2])
            gap_details.append({
                "from": f"{r_curr['res_name']}{idx + 1}",
                "to": f"{r_next['res_name']}{idx + 2}",
                "ca_distance_angstrom": round(ca_dist, 2),
                "contiguous": False,
                "inserted_loop": f"{l_min}-{l_max} AA",
            })

    n_motif = len(motif_residues)
    sum_internal_min = sum(lo for lo, _ in gap_loops)
    sum_internal_max = sum(hi for _, hi in gap_loops)

    # Budget restant pour les régions d'échafaudage N-terminale et C-terminale
    rem_min = max(16, min_length - n_motif - sum_internal_min)
    rem_max = max(rem_min + 8, max_length - n_motif - sum_internal_max)

    # Répartition équilibrée N-ter (~35%) et C-ter (~65% pour replier le cœur hydrophobe)
    n_ter_min = max(6, int(round(rem_min * 0.35)))
    n_ter_max = max(n_ter_min + 4, int(round(rem_max * 0.35)))
    c_ter_min = max(10, rem_min - n_ter_min)
    c_ter_max = max(c_ter_min + 6, rem_max - n_ter_max)

    contig_parts: list[str] = [f"{n_ter_min}-{n_ter_max}"]
    for b_idx, block in enumerate(blocks):
        if len(block) == 1:
            contig_parts.append(f"{chain_id}{block[0]}-{block[0]}")
        else:
            contig_parts.append(f"{chain_id}{block[0]}-{block[-1]}")
        if b_idx < len(gap_loops):
            lo, hi = gap_loops[b_idx]
            contig_parts.append(f"{lo}-{hi}")
    contig_parts.append(f"{c_ter_min}-{c_ter_max}")

    return ",".join(contig_parts), gap_details


def rescale_contigs_to_length(
    contigs_str: str,
    min_length: int,
    max_length: int,
) -> str:
    """
    Adapte une chaîne de contigs embarquée dans un PDB cible (ex. ``20-25,A1-12,36-46``
    ou ``20-25,A1-1,3-7,A2-2,4-10,A3-3,3-8,A4-4,36-46`` ou ``A1-144/0 70-100``) à la
    taille cible ``[min_length, max_length]`` choisie dans Pipeline Studio.

    - Les blocs de motif verrouillés (``A1-12``, ``A1-1``, …) et TOUS les linkers
      internes calibrés sur les distances 3D Cα–Cα entre résidus du motif restent
      strictement intacts (zéro distorsion stérique).
    - Seules les extrémités d'échafaudage N-terminale (~35 %) et C-terminale (~65 %)
      sont réajustées au budget AA demandé par le run.
    - Un même PDB cible peut ainsi être réutilisé pour n'importe quelle longueur AA.
    """
    lo_tot = int(min_length)
    hi_tot = max(lo_tot, int(max_length))
    raw = str(contigs_str or "").strip().strip("[]'\" ")
    if not raw:
        return f"{lo_tot}-{hi_tot}"

    # Cas 1 : Mode protein_binder ("A1-144/0 70-100" ou "A1-144/0,70-100")
    if "/0" in raw:
        prefix = raw.split("/0", 1)[0].strip()
        return f"{prefix}/0 {lo_tot}-{hi_tot}" if prefix else f"{lo_tot}-{hi_tot}"

    # Cas 2 : Mode motif scaffolding ("N-ter,A1-12,C-ter" ou multi-blocs avec linkers internes)
    tokens = [t.strip() for t in re.split(r"[,/\s]+", raw) if t.strip() and t.strip() != "0"]
    motif_indices: list[int] = []
    n_motif = 0
    for idx, tok in enumerate(tokens):
        m = re.fullmatch(r"[A-Za-z](\d+)(?:-(\d+))?", tok)
        if m:
            a = int(m.group(1))
            b = int(m.group(2) or a)
            n_motif += max(1, b - a + 1)
            motif_indices.append(idx)

    if not motif_indices:
        return f"{lo_tot}-{hi_tot}"

    first_m = motif_indices[0]
    last_m = motif_indices[-1]
    core_tokens = tokens[first_m : last_m + 1]

    # Cas 2b : Échafaudage complet greffé (ex. β-tonneau 6CZI où N-ter et C-ter sont verrouillés
    # et seules des boucles internes sont conçues) → ne jamais rajouter de queues N/C-ter !
    if first_m == 0 and last_m == len(tokens) - 1:
        return ",".join(core_tokens)

    # Calculer le budget des linkers internes (qui restent strictement intacts)
    sum_internal_min = 0
    sum_internal_max = 0
    for tok in core_tokens:
        m_rng = re.fullmatch(r"(\d+)(?:-(\d+))?", tok)
        if m_rng:
            r_lo = int(m_rng.group(1))
            r_hi = int(m_rng.group(2) or r_lo)
            sum_internal_min += r_lo
            sum_internal_max += max(r_lo, r_hi)

    rem_min = max(16, lo_tot - n_motif - sum_internal_min)
    rem_max = max(rem_min + 8, hi_tot - n_motif - sum_internal_max)

    n_ter_min = max(6, int(round(rem_min * 0.35)))
    n_ter_max = max(n_ter_min + 4, int(round(rem_max * 0.35)))
    c_ter_min = max(10, rem_min - n_ter_min)
    c_ter_max = max(c_ter_min + 6, rem_max - n_ter_max)

    out_parts = [f"{n_ter_min}-{n_ter_max}", *core_tokens, f"{c_ter_min}-{c_ter_max}"]
    return ",".join(out_parts)


# ──────────────────────────────────────────────────────────────────────────────
# 6. Positionnement Allostérique Optimal sans Clash d'un Fluorophore Rapporteur
# ──────────────────────────────────────────────────────────────────────────────

def _estimate_motif_core_direction(
    motif_residues: list[dict[str, Any]],
    anchor_coord: np.ndarray,
) -> np.ndarray | None:
    """
    Estime universellement la direction du futur cœur protéique *de novo* à partir
    des extrémités N-ter et C-ter du motif (où les nouvelles hélices/brins vont
    se raccorder). Fonctionne pour tout motif métallique ou poche ligand.
    """
    ca_pts: list[np.ndarray] = []
    for r in motif_residues:
        for a in r.get("atoms", []):
            if a.get("atom_name") == "CA":
                ca_pts.append(np.asarray(a["coord"], dtype=np.float64))
                break
    if not ca_pts:
        return None
    termini_mid = 0.5 * (ca_pts[0] + ca_pts[-1]) if len(ca_pts) >= 2 else ca_pts[0]
    vec = termini_mid - np.asarray(anchor_coord, dtype=np.float64)
    n = float(np.linalg.norm(vec))
    if n < 1.0:
        return None
    return vec / n


def _place_allosteric_reporter(
    reporter_atoms: list[dict[str, Any]],
    anchor_coord: np.ndarray,
    obstacle_coords: np.ndarray,
    target_distance: float = 6.8,
    min_clearance: float = 3.4,
    core_dir: np.ndarray | None = None,
) -> list[dict[str, Any]]:
    """
    Positionne universellement tout fluorophore rapporteur (DFHO, DFHBI-1T, ou tout
    SDF/SMILES personnalisé) à ``target_distance`` Å du site cible (métal, ligand ou
    hotspots protéiques) par recherche sphérique 3D (26 directions + roulis/tangage) :
      - Garanti **0 clash stérique** (``>= min_clearance`` Å).
      - Maximise la **paroi partagée** avec le motif (atomes à 3,4–5,5 Å) et l'orientation
        vers le **cœur protéique** (``core_dir``) afin que le générateur 3D (BoltzGen /
        RFdiffusion) enfouisse conjointement le motif cible ET le fluorophore au lieu
        d'expulser le fluorophore dans le solvant.
    """
    if not reporter_atoms:
        return []

    lig_xyz = np.array([a["coord"] for a in reporter_atoms], dtype=np.float64)
    lig_centered = lig_xyz - np.mean(lig_xyz, axis=0)

    # Aligner le plan principal du fluorophore par SVD
    try:
        _, _, vt = np.linalg.svd(lig_centered, full_matrices=False)
        lig_aligned = lig_centered @ vt.T
    except Exception:
        lig_aligned = lig_centered

    # Direction d'ouverture par défaut (opposée aux obstacles, utile en mode protein_binder)
    if len(obstacle_coords) > 0:
        obs_rel = obstacle_coords - anchor_coord
        norms = np.linalg.norm(obs_rel, axis=1, keepdims=True)
        unit_obs = np.where(norms > 1e-6, obs_rel / np.maximum(norms, 1e-6), 0.0)
        mean_obs_dir = np.mean(unit_obs, axis=0)
        norm_dir = float(np.linalg.norm(mean_obs_dir))
        if norm_dir > 0.15:
            open_dir = -mean_obs_dir / norm_dir
        else:
            open_dir = np.array([0.0, 0.0, 1.0], dtype=np.float64)
    else:
        open_dir = np.array([0.0, 0.0, 1.0], dtype=np.float64)

    pref_dir = open_dir
    if core_dir is not None:
        cn = float(np.linalg.norm(core_dir))
        if cn > 1e-6:
            pref_dir = np.asarray(core_dir, dtype=np.float64) / cn

    # Grille sphérique déterministe : cône dense autour de pref_dir (cœur protéique N/C-ter)
    # complété par les 26 directions cubiques (garantit un placement dans la cavité concave
    # interne plutôt que sur la face convexe exposée au solvant).
    raw_dirs: list[np.ndarray] = [pref_dir]
    if core_dir is not None:
        ref_u = np.array([0.0, 0.0, 1.0]) if abs(pref_dir[2]) < 0.85 else np.array([1.0, 0.0, 0.0])
        u1 = np.cross(pref_dir, ref_u)
        u1 /= float(np.linalg.norm(u1))
        u2 = np.cross(pref_dir, u1)
        for theta_deg in (18.0, 34.0, 50.0, 66.0):
            th = math.radians(theta_deg)
            cth, sth = math.cos(th), math.sin(th)
            for phi_deg in range(0, 360, 30):
                ph = math.radians(phi_deg)
                v = cth * pref_dir + sth * (math.cos(ph) * u1 + math.sin(ph) * u2)
                raw_dirs.append(v / float(np.linalg.norm(v)))
    raw_dirs.append(open_dir)
    for dx in (-1.0, 0.0, 1.0):
        for dy in (-1.0, 0.0, 1.0):
            for dz in (-1.0, 0.0, 1.0):
                if dx == 0.0 and dy == 0.0 and dz == 0.0:
                    continue
                v = np.array([dx, dy, dz], dtype=np.float64)
                raw_dirs.append(v / float(np.linalg.norm(v)))

    # Pré-calculer les rotations 3D du ligand (3 tangages × 9 roulis = 27 poses compactes)
    rot_ligs: list[np.ndarray] = []
    for tilt_deg in (0, 40, 75):
        t_rad = math.radians(tilt_deg)
        ct, st_t = math.cos(t_rad), math.sin(t_rad)
        rot_x = np.array([[1.0, 0.0, 0.0], [0.0, ct, -st_t], [0.0, st_t, ct]], dtype=np.float64)
        tilted = lig_aligned @ rot_x.T
        for angle_deg in range(0, 360, 40):
            rad = math.radians(angle_deg)
            c, s = math.cos(rad), math.sin(rad)
            rot_z = np.array([[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64)
            rot_ligs.append(tilted @ rot_z.T)

    best_core_coords: np.ndarray | None = None
    best_core_score: float = -1e9
    best_valid_coords: np.ndarray | None = None
    best_valid_score: float = -1e9
    fallback_coords: np.ndarray | None = None
    fallback_clearance: float = -1.0

    # Balayer les couches de distance [target_distance .. target_distance + 2.8]
    # (reste strictement <= 9,6 Å pour garantir un couplage allostérique fort <= 10,5 Å)
    for dist_shift in (0.0, 0.5, 1.0, 1.6, 2.2, 2.8):
        cur_dist = float(target_distance) + dist_shift
        for d_vec in raw_dirs:
            ref = np.array([1.0, 0.0, 0.0]) if abs(d_vec[0]) < 0.85 else np.array([0.0, 1.0, 0.0])
            e1 = np.cross(d_vec, ref)
            e1 /= float(np.linalg.norm(e1))
            e2 = np.cross(d_vec, e1)
            e2 /= float(np.linalg.norm(e2))
            basis = np.stack([e1, e2, d_vec], axis=1)  # (3, 3)

            center_pos = anchor_coord + cur_dist * d_vec
            core_align = float(np.dot(d_vec, pref_dir))

            for r_lig in rot_ligs:
                cand = (r_lig @ basis.T) + center_pos
                if len(obstacle_coords) == 0:
                    best_core_coords = cand
                    best_valid_coords = cand
                    best_valid_score = 100.0
                    break

                dists = np.linalg.norm(cand[:, None, :] - obstacle_coords[None, :, :], axis=-1)
                min_d = float(np.min(dists))
                if min_d > fallback_clearance:
                    fallback_clearance = min_d
                    fallback_coords = cand

                if min_d >= min_clearance:
                    # Atomes obstacles dans la coquille de paroi allostérique partagée [min_clearance .. 5.5 Å]
                    obs_min = np.min(dists, axis=0)
                    n_wall = int(np.sum((obs_min >= min_clearance) & (obs_min <= 5.5)))
                    # Priorité absolue à l'hémisphère cœur (core_align >= 0.35) quand core_dir est fourni :
                    # évite d'expulser le fluorophore sur la face convexe externe du motif.
                    if core_dir is not None and core_align >= 0.35:
                        c_score = 18.0 * core_align + 1.5 * min(n_wall, 10) - 2.2 * dist_shift
                        if c_score > best_core_score:
                            best_core_score = c_score
                            best_core_coords = cand
                    score = 1.8 * min(n_wall, 10) + 12.0 * core_align - 2.5 * dist_shift
                    if score > best_valid_score:
                        best_valid_score = score
                        best_valid_coords = cand
            if len(obstacle_coords) == 0 and best_valid_coords is not None:
                break
        # Arrêt anticipé UNIQUEMENT si une pose orientée cœur (core_dir) est trouvée
        if core_dir is not None:
            if best_core_coords is not None and dist_shift >= 1.0:
                break
        elif best_valid_coords is not None and dist_shift >= 0.5:
            break

    best_coords = (
        best_core_coords
        if best_core_coords is not None
        else (best_valid_coords if best_valid_coords is not None else fallback_coords)
    )

    placed: list[dict[str, Any]] = []
    assert best_coords is not None
    for idx, a in enumerate(reporter_atoms):
        item = {
            "atom_name": a["atom_name"],
            "element": a["element"],
            "coord": best_coords[idx],
        }
        if "bonded_heavy_indices" in a:
            item["bonded_heavy_indices"] = list(a["bonded_heavy_indices"])
        placed.append(item)
    return placed


def _load_fluorophore_motif_pdb(
    motif_pdb_path: Path,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], Path | None]:
    """
    Charge un motif fluorophore autonome `.pdb` (ex. `DFHBI_6CZI_motif.pdb`) contenant :
      - les résidus protéiques d'ancrage autour du fluorophore (ATOM),
      - le fluorophore en conformation fluorescente plane (HETATM organique),
      - le chemin `.sdf` compagnon via `REMARK OPTOBIND REPORTER_SDF:` (ou généré si absent).
    """
    raw_atoms = _parse_clean_pdb_atoms(motif_pdb_path)
    all_res = _group_residues(raw_atoms)
    prot_residues = [r for r in all_res if r["res_name"] in STANDARD_AA]
    org_ligands = [
        r
        for r in all_res
        if r["res_name"] not in STANDARD_AA
        and r["res_name"] not in CRYSTAL_ARTIFACTS
        and r["res_name"] not in METAL_ELEMENTS
        and len(r.get("atoms", [])) >= 6
    ]
    if not org_ligands:
        raise ValueError(f"Aucun fluorophore HETATM détecté dans le motif PDB : {motif_pdb_path.name}")

    # Sélectionner le plus grand ligand organique (le fluorophore)
    lig_entry = max(org_ligands, key=lambda r: len(r.get("atoms", [])))
    lig_atoms = [
        {
            "atom_name": a["atom_name"],
            "element": a["element"],
            "coord": np.asarray(a["coord"], dtype=np.float64),
        }
        for a in lig_entry["atoms"]
    ]

    meta = extract_biosensor_metadata(motif_pdb_path)
    rep_sdf: Path | None = meta.get("reporter_sdf")
    if rep_sdf is not None:
        if not rep_sdf.is_file():
            alt = motif_pdb_path.parent / rep_sdf.name
            rep_sdf = alt if alt.is_file() else None
    if rep_sdf is None:
        auto_sdf = motif_pdb_path.with_suffix(".sdf")
        if not auto_sdf.is_file():
            _write_minimal_sdf(lig_atoms, auto_sdf, title=motif_pdb_path.stem[:20])
        rep_sdf = auto_sdf

    return prot_residues, lig_atoms, rep_sdf


def _place_allosteric_reporter_motif(
    motif_residues: list[dict[str, Any]],
    lig_atoms: list[dict[str, Any]],
    anchor_coord: np.ndarray,
    obstacle_coords: np.ndarray,
    target_distance: float = 7.5,
    min_clearance: float = 3.0,
    core_dir: np.ndarray | None = None,
    target_cter_ca: np.ndarray | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """
    Positionne d'un seul bloc rigide (0 distorsion des liaisons H internes) un motif
    fluorophore `.pdb` (fluorophore + ses 3–4 résidus d'ancrage) à distance allostérique
    ``target_distance`` Å du site cible, avec **0 clash stérique** (`>= min_clearance` Å).
    """
    if not lig_atoms:
        return [], []
    if not motif_residues:
        return [], _place_allosteric_reporter(
            lig_atoms,
            anchor_coord=anchor_coord,
            obstacle_coords=obstacle_coords,
            target_distance=target_distance,
            min_clearance=max(3.2, min_clearance),
            core_dir=core_dir,
        )

    from scipy.spatial import cKDTree

    lig_xyz = np.array([a["coord"] for a in lig_atoms], dtype=np.float64)
    lig_com = np.mean(lig_xyz, axis=0)
    lig_rel = lig_xyz - lig_com

    res_rel_list: list[np.ndarray] = []
    all_rel_chunks: list[np.ndarray] = [lig_rel]
    first_ca_rel: np.ndarray | None = None
    for idx_r, r in enumerate(motif_residues):
        arr = np.array([a["coord"] for a in r["atoms"]], dtype=np.float64) - lig_com
        res_rel_list.append(arr)
        all_rel_chunks.append(arr)
        if idx_r == 0:
            ca_match = [a["coord"] for a in r["atoms"] if a["atom_name"] == "CA"]
            first_ca_rel = (np.asarray(ca_match[0], dtype=np.float64) - lig_com) if ca_match else arr.mean(axis=0)
    all_rel = np.vstack(all_rel_chunks)

    obs_tree = cKDTree(obstacle_coords) if len(obstacle_coords) > 0 else None

    # Directions sphériques (cône autour de core_dir + 26 directions cubiques)
    pref_dir = np.array([0.0, 0.0, 1.0], dtype=np.float64)
    if core_dir is not None and float(np.linalg.norm(core_dir)) > 1e-6:
        pref_dir = np.asarray(core_dir, dtype=np.float64) / float(np.linalg.norm(core_dir))
    elif len(obstacle_coords) > 0:
        obs_rel = obstacle_coords - anchor_coord
        norms = np.linalg.norm(obs_rel, axis=1, keepdims=True)
        mean_v = np.mean(np.where(norms > 1e-6, obs_rel / np.maximum(norms, 1e-6), 0.0), axis=0)
        if float(np.linalg.norm(mean_v)) > 0.15:
            pref_dir = -mean_v / float(np.linalg.norm(mean_v))

    dirs: list[np.ndarray] = [pref_dir]
    ref_u = np.array([0.0, 0.0, 1.0]) if abs(pref_dir[2]) < 0.85 else np.array([1.0, 0.0, 0.0])
    u1 = np.cross(pref_dir, ref_u)
    u1 /= float(np.linalg.norm(u1))
    u2 = np.cross(pref_dir, u1)
    for theta_deg in (20.0, 42.0, 68.0, 95.0, 130.0):
        th = math.radians(theta_deg)
        cth, sth = math.cos(th), math.sin(th)
        for phi_deg in range(0, 360, 36):
            ph = math.radians(phi_deg)
            v = cth * pref_dir + sth * (math.cos(ph) * u1 + math.sin(ph) * u2)
            dirs.append(v / float(np.linalg.norm(v)))

    # 36 rotations SO(3) déterministes propres
    rots: list[np.ndarray] = []
    for rx_d in (0, 60, 120):
        rx = math.radians(rx_d)
        cx, sx = math.cos(rx), math.sin(rx)
        Rx = np.array([[1.0, 0.0, 0.0], [0.0, cx, -sx], [0.0, sx, cx]], dtype=np.float64)
        for ry_d in (0, 90, 180, 270):
            ry = math.radians(ry_d)
            cy, sy = math.cos(ry), math.sin(ry)
            Ry = np.array([[cy, 0.0, sy], [0.0, 1.0, 0.0], [-sy, 0.0, cy]], dtype=np.float64)
            for rz_d in (0, 120, 240):
                rz = math.radians(rz_d)
                cz, sz = math.cos(rz), math.sin(rz)
                Rz = np.array([[cz, -sz, 0.0], [sz, cz, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64)
                rots.append(Rz @ Ry @ Rx)

    best_pose: tuple[float, np.ndarray, np.ndarray] | None = None
    fallback_pose: tuple[float, np.ndarray, np.ndarray] | None = None

    # Distance minimale réaliste (target_distance puis +0.8/+1.6/+2.4/+3.2 Å si nécessaire pour 0 clash)
    for shift_d in (0.0, 0.8, 1.6, 2.4, 3.2):
        dist = max(6.5, float(target_distance) + shift_d)
        for d_vec in dirs:
            center = anchor_coord + d_vec * dist
            core_align = float(np.dot(d_vec, pref_dir))
            for Rm in rots:
                cand_all = all_rel @ Rm.T + center
                if obs_tree is not None:
                    clearance = float(obs_tree.query(cand_all)[0].min())
                else:
                    clearance = 99.0

                if fallback_pose is None or clearance > fallback_pose[0]:
                    fallback_pose = (clearance, Rm, center)

                if clearance < min_clearance:
                    continue

                # Score : privilégier la distance demandée, l'orientation cœur, la compacité
                # de la jonction C-ter cible -> N-ter motif fluo, et une paroi partagée (3,2–5,5 Å)
                gap_bonus = 0.0
                if target_cter_ca is not None and first_ca_rel is not None:
                    n_ca = first_ca_rel @ Rm.T + center
                    gap_d = float(np.linalg.norm(n_ca - target_cter_ca))
                    gap_bonus = -0.25 * abs(gap_d - 9.0)
                wall_bonus = 1.5 if clearance <= 5.5 else max(0.0, 1.5 - 0.3 * (clearance - 5.5))
                sc = 3.0 * core_align + wall_bonus + gap_bonus - 0.8 * shift_d
                if best_pose is None or sc > best_pose[0]:
                    best_pose = (sc, Rm, center)
        if best_pose is not None:
            break

    chosen = best_pose if best_pose is not None else fallback_pose
    assert chosen is not None
    _, R_best, c_best = chosen

    placed_res: list[dict[str, Any]] = []
    for idx_r, r in enumerate(motif_residues):
        coords_t = res_rel_list[idx_r] @ R_best.T + c_best
        new_atoms = []
        for idx_a, a in enumerate(r["atoms"]):
            new_atoms.append({
                **a,
                "coord": coords_t[idx_a],
            })
        placed_res.append({
            **r,
            "chain": "F",  # Chaîne logique distincte du motif cible pour forcer un linker flexible
            "res_seq": idx_r + 1,
            "atoms": new_atoms,
        })

    lig_t = lig_rel @ R_best.T + c_best
    placed_lig: list[dict[str, Any]] = []
    for idx_a, a in enumerate(lig_atoms):
        placed_lig.append({
            "atom_name": a["atom_name"],
            "element": a["element"],
            "coord": lig_t[idx_a],
        })

    return placed_res, placed_lig


# ──────────────────────────────────────────────────────────────────────────────
# 7. Écriture PDB Cristallographique Standard (LINK + CONECT Géométriques)
# ──────────────────────────────────────────────────────────────────────────────

def _format_pdb_atom_line(
    serial: int,
    record: str,
    atom_name: str,
    res_name: str,
    chain: str,
    res_seq: int,
    coord: np.ndarray,
    occupancy: float = 1.00,
    bfactor: float = 20.00,
    element: str = "C",
) -> str:
    """Formate une ligne ATOM/HETATM conforme au standard strict PDB v3.3 (80 colonnes)."""
    rec_field = f"{record:<6}"
    if len(atom_name) < 4 and len(element) == 1:
        name_field = f" {atom_name:<3}"
    else:
        name_field = f"{atom_name:<4}"
    res_field = f"{res_name:>3}"
    x, y, z = float(coord[0]), float(coord[1]), float(coord[2])
    return (
        f"{rec_field}{serial:>5} {name_field} {res_field} {chain:1}{res_seq:>4}    "
        f"{x:>8.3f}{y:>8.3f}{z:>8.3f}{occupancy:>6.2f}{bfactor:>6.2f}          {element:>2}"
    )


def _build_ligand_conect_lines(lig_serials_and_atoms: list[tuple[int, dict[str, Any]]]) -> list[str]:
    """
    Construit les enregistrements CONECT covalents du ligand.
    Utilise en priorité la topologie exacte issue du SDF (`bonded_heavy_indices`),
    sinon déduit les liaisons depuis les rayons covalents.
    """
    bonds: dict[int, list[int]] = {s: [] for s, _ in lig_serials_and_atoms}
    n = len(lig_serials_and_atoms)

    if any("bonded_heavy_indices" in a for _, a in lig_serials_and_atoms):
        serial_by_idx = {idx: s for idx, (s, _) in enumerate(lig_serials_and_atoms)}
        for idx, (s_i, a_i) in enumerate(lig_serials_and_atoms):
            for nbr_idx in a_i.get("bonded_heavy_indices", []):
                if nbr_idx in serial_by_idx and nbr_idx != idx:
                    s_j = serial_by_idx[nbr_idx]
                    if s_j not in bonds[s_i]:
                        bonds[s_i].append(s_j)
    else:
        for i in range(n):
            s_i, a_i = lig_serials_and_atoms[i]
            r_i = COVALENT_RADII.get(a_i["element"], 0.77)
            for j in range(i + 1, n):
                s_j, a_j = lig_serials_and_atoms[j]
                r_j = COVALENT_RADII.get(a_j["element"], 0.77)
                d = float(np.linalg.norm(a_i["coord"] - a_j["coord"]))
                if 0.85 <= d <= (r_i + r_j + 0.38):
                    bonds[s_i].append(s_j)
                    bonds[s_j].append(s_i)

    lines: list[str] = []
    for s_i, partners in bonds.items():
        if not partners:
            continue
        # PDB CONECT supporte jusqu'à 4 partenaires par ligne
        for chunk_start in range(0, len(partners), 4):
            chunk = partners[chunk_start:chunk_start + 4]
            partner_str = "".join(f"{p:>5}" for p in chunk)
            lines.append(f"CONECT{s_i:>5}{partner_str}")
    return lines


# ──────────────────────────────────────────────────────────────────────────────
# 8. Constructeur Universel de Cibles PDB (API Principale)
# ──────────────────────────────────────────────────────────────────────────────

def build_target_pdb(
    source: str | Path,
    output_pdb: str | Path,
    *,
    mode: str = "metal_site",
    metal_id: str | None = None,
    ligand_id: str | None = None,
    reporter_ligand: str | Path | None = None,
    reporter_distance: float = 6.8,
    target_chain: str | None = None,
    residue_range: tuple[int, int] | None = None,
    pocket_cutoff: float = 4.5,
    max_anchor_residues: int = 4,
    min_length: int = 70,
    max_length: int = 100,
    cache_dir: Path | None = None,
) -> TargetBuildResult:
    """
    Construit automatiquement un fichier PDB cible 100% conforme pour OptoBind-AI.

    Modes supportés :
      - ``metal_site``     : Extrait la sphère de coordination d'un ion métallique
                             (+ fluorophore rapporteur optionnel type DFHBI-1T).
      - ``ligand_pocket``  : Extrait un ligand organique et les résidus catalytiques clés.
      - ``protein_binder`` : Extrait une chaîne/domaine protéique cible nettoyé pour binder design.
    """
    src_pdb = fetch_structure(source, cache_dir=cache_dir)
    atoms = _parse_clean_pdb_atoms(src_pdb)
    residues = _group_residues(atoms)
    prot_residues = [r for r in residues if r["is_protein"]]

    out_path = Path(output_pdb)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    warnings_list: list[str] = []
    resolved_sdf: Path | None = None

    # ══════════════════════════════════════════════════════════════════════════
    # MODE A : Site de Coordination Métallique (+ Biosenseur Fluorophore optionnel)
    # ══════════════════════════════════════════════════════════════════════════
    if mode == "metal_site":
        metal_candidates = []
        for r in residues:
            if r["is_protein"]:
                continue
            for a in r["atoms"]:
                if a["element"] in METAL_ELEMENTS or r["res_name"] in METAL_ELEMENTS:
                    m_elem = a["element"] if a["element"] in METAL_ELEMENTS else r["res_name"]
                    tag = f"{m_elem}:{r['chain']}:{r['res_seq']}"
                    cutoff = 2.90 if m_elem in TRANSITION_METALS else 3.15
                    coord_res = _find_coordinating_residues(a["coord"], prot_residues, cutoff=cutoff)
                    metal_candidates.append((tag, m_elem, r, a, coord_res))

        if not metal_candidates:
            raise ValueError(f"Aucun ion métallique détecté dans la structure '{source}'.")

        # Filtrer par metal_id (ex: "ZN" ou "ZN:A:100") sinon prendre le mieux coordonné
        selected = None
        if metal_id:
            q = metal_id.strip().upper()
            for item in metal_candidates:
                if item[0].upper() == q or item[1].upper() == q:
                    if selected is None or len(item[4]) > len(selected[4]):
                        selected = item
        if selected is None:
            metal_candidates.sort(key=lambda x: len(x[4]), reverse=True)
            selected = metal_candidates[0]

        tag, m_elem, m_res, m_atom, coord_matches = selected
        if len(coord_matches) < 2:
            warnings_list.append(
                f"Attention : seulement {len(coord_matches)} résidu(s) coordinant(s) détecté(s) autour de {tag}."
            )

        geom_info = _classify_coordination_geometry(
            m_atom["coord"],
            [c["donor_coord"] for c in coord_matches],
        )

        # Fusion automatique des boucles métalliques courtes natives (gap <= 5 AA sur la même chaîne,
        # ex: boucle EF-hand Ca²⁺ complète D20..E31 = DKDGDGTITTKE ou hairpin His94-Phe95-His96),
        # uniquement lorsque les résidus intermédiaires existent réellement dans le PDB source !
        coord_matches.sort(key=lambda c: (c["res"]["chain"], c["res"]["res_seq"]))
        coord_by_key = {(c["res"]["chain"], c["res"]["res_seq"]): c for c in coord_matches}
        prot_by_chain: dict[str, dict[int, dict[str, Any]]] = {}
        for pr in prot_residues:
            prot_by_chain.setdefault(pr["chain"], {})[pr["res_seq"]] = pr

        expanded_entries: list[dict[str, Any]] = []
        seen_motif_keys: set[tuple[str, int]] = set()
        for idx_c, cm in enumerate(coord_matches):
            ch_c = cm["res"]["chain"]
            rseq_c = cm["res"]["res_seq"]
            if (ch_c, rseq_c) not in seen_motif_keys:
                expanded_entries.append({"res": cm["res"], "coord_match": cm})
                seen_motif_keys.add((ch_c, rseq_c))
            if idx_c + 1 < len(coord_matches):
                nxt = coord_matches[idx_c + 1]
                ch_n = nxt["res"]["chain"]
                rseq_n = nxt["res"]["res_seq"]
                gap_len = rseq_n - rseq_c - 1
                if ch_n == ch_c and 1 <= gap_len <= 5:
                    chain_map = prot_by_chain.get(ch_c, {})
                    inter_res = [chain_map[k] for k in range(rseq_c + 1, rseq_n) if k in chain_map]
                    if len(inter_res) == gap_len:
                        for ir in inter_res:
                            ik = (ir["chain"], ir["res_seq"])
                            if ik not in seen_motif_keys:
                                expanded_entries.append({"res": ir, "coord_match": coord_by_key.get(ik)})
                                seen_motif_keys.add(ik)

        # Optionnel : Co-positionnement d'un fluorophore rapporteur (.sdf OU motif .pdb avec résidus d'ancrage)
        placed_reporter: list[dict[str, Any]] = []
        lock_reporter_pose = False
        if reporter_ligand:
            rep_path_cand = Path(str(reporter_ligand))
            if rep_path_cand.is_file() and rep_path_cand.suffix.lower() == ".pdb":
                flr_motif_res, flr_lig_atoms, resolved_sdf = _load_fluorophore_motif_pdb(rep_path_cand)
                obs_coords = np.array(
                    [a["coord"] for e in expanded_entries for a in e["res"]["atoms"]] + [m_atom["coord"]],
                    dtype=np.float64,
                )
                last_tgt_res = expanded_entries[-1]["res"] if expanded_entries else None
                last_tgt_ca = None
                if last_tgt_res:
                    ca_hits = [a["coord"] for a in last_tgt_res["atoms"] if a["atom_name"] == "CA"]
                    if ca_hits:
                        last_tgt_ca = np.asarray(ca_hits[0], dtype=np.float64)
                placed_flr_res, placed_reporter = _place_allosteric_reporter_motif(
                    flr_motif_res,
                    flr_lig_atoms,
                    anchor_coord=m_atom["coord"],
                    obstacle_coords=obs_coords,
                    target_distance=reporter_distance,
                    core_dir=_estimate_motif_core_direction([e["res"] for e in expanded_entries], m_atom["coord"]),
                    target_cter_ca=last_tgt_ca,
                )
                for fr in placed_flr_res:
                    expanded_entries.append({"res": fr, "coord_match": None, "flr_anchor": True})
                lock_reporter_pose = bool(placed_flr_res)
            else:
                resolved_sdf, rep_atoms = fetch_ligand_3d(reporter_ligand)
                obs_coords = np.array(
                    [a["coord"] for e in expanded_entries for a in e["res"]["atoms"]] + [m_atom["coord"]],
                    dtype=np.float64,
                )
                placed_reporter = _place_allosteric_reporter(
                    rep_atoms,
                    anchor_coord=m_atom["coord"],
                    obstacle_coords=obs_coords,
                    target_distance=reporter_distance,
                    core_dir=_estimate_motif_core_direction([e["res"] for e in expanded_entries], m_atom["coord"]),
                )

        # Renumérotation propre A1..AK pour tous les résidus du motif (cible + éventuels ancrages fluo)
        motif_res_list = [e["res"] for e in expanded_entries]
        contigs_str, gap_details = synthesize_optimal_contigs(
            motif_res_list, min_length=min_length, max_length=max_length, chain_id="A"
        )
        hotspots = [f"A{i}" for i in range(1, len(motif_res_list) + 1)]

        # Assemblage du fichier PDB conforme
        pdb_lines: list[str] = [
            f"REMARK   OptoBind-AI Automated Target PDB Builder (mode=metal_site, source={source})",
            f"REMARK   Metal Center : {m_elem} ({geom_info['geometry']})",
            f"REMARK   OPTOBIND BIOSENSOR: {'true' if placed_reporter else 'false'}",
            f"REMARK   OPTOBIND CONTIGS: {contigs_str}",
            f"REMARK   OPTOBIND HOTSPOTS: {','.join(hotspots)}",
        ]
        if lock_reporter_pose:
            pdb_lines.append("REMARK   OPTOBIND LOCK_REPORTER_POSE: true")
        if resolved_sdf:
            pdb_lines.append(f"REMARK   OPTOBIND REPORTER_SDF: {resolved_sdf.as_posix()}")

        # Écriture séquentielle des atomes pour connaître les numéros de série exacts
        body_lines: list[str] = []
        serial = 1
        donor_serials: list[tuple[int, str, str, int, float]] = []
        motif_summary: list[dict[str, Any]] = []

        for new_idx, entry in enumerate(expanded_entries, 1):
            r = entry["res"]
            c_match = entry["coord_match"]
            donor_name = c_match["donor_atom"] if c_match else ""
            if c_match:
                motif_summary.append({
                    "new_id": f"A{new_idx}",
                    "original_id": f"{r['chain']}{r['res_seq']}",
                    "res_name": r["res_name"],
                    "donor_atom": donor_name,
                    "bond_distance_angstrom": c_match["distance"],
                })
            for a in r["atoms"]:
                body_lines.append(_format_pdb_atom_line(
                    serial=serial, record="ATOM", atom_name=a["atom_name"],
                    res_name=r["res_name"], chain="A", res_seq=new_idx,
                    coord=a["coord"], bfactor=a["bfactor"], element=a["element"],
                ))
                if donor_name and a["atom_name"] == donor_name:
                    donor_serials.append((serial, donor_name, r["res_name"], new_idx, c_match["distance"]))
                serial += 1

        body_lines.append(f"TER   {serial:>5}      {motif_res_list[-1]['res_name']:>3} A{len(motif_res_list):>4}" if motif_res_list else "TER")
        serial += 1

        # Ion métallique sur Chaîne A res 100
        metal_serial = serial
        body_lines.append(_format_pdb_atom_line(
            serial=metal_serial, record="HETATM", atom_name=m_elem,
            res_name=m_elem[:3], chain="A", res_seq=100,
            coord=m_atom["coord"], bfactor=20.0, element=m_elem,
        ))
        serial += 1

        # Enregistrements LINK officiels PDB pour la coordination métallique
        link_lines: list[str] = []
        for _, d_name, r_name, r_idx, dist in donor_serials:
            link_lines.append(
                f"LINK        {d_name:>4} {r_name:>3} A{r_idx:>4}                "
                f"{m_elem:>4} {m_elem:>3} A 100     1555   1555 {dist:>5.2f}"
            )

        # Fluorophore / Ligand rapporteur éventuel sur Chaîne B res 200
        lig_serials_atoms: list[tuple[int, dict[str, Any]]] = []
        for rep_a in placed_reporter:
            body_lines.append(_format_pdb_atom_line(
                serial=serial, record="HETATM", atom_name=rep_a["atom_name"],
                res_name="LIG", chain="B", res_seq=200,
                coord=rep_a["coord"], bfactor=20.0, element=rep_a["element"],
            ))
            lig_serials_atoms.append((serial, rep_a))
            serial += 1

        # Enregistrements CONECT (métal + ligand covalent)
        conect_lines: list[str] = []
        if donor_serials:
            d_nums = "".join(f"{ds[0]:>5}" for ds in donor_serials[:4])
            conect_lines.append(f"CONECT{metal_serial:>5}{d_nums}")
            for ds in donor_serials:
                conect_lines.append(f"CONECT{ds[0]:>5}{metal_serial:>5}")
        conect_lines.extend(_build_ligand_conect_lines(lig_serials_atoms))

        full_pdb = "\n".join(pdb_lines + link_lines + body_lines + conect_lines + ["END", ""])
        out_path.write_text(full_pdb, encoding="utf-8")

        return TargetBuildResult(
            output_pdb=out_path,
            ligand_sdf=resolved_sdf,
            mode=mode,
            source_id=str(source),
            recommended_contigs=contigs_str,
            hotspot_residues=hotspots,
            motif_summary=motif_summary,
            coordination_info={
                "metal": m_elem,
                **geom_info,
            },
            gap_analysis=gap_details,
            warnings=warnings_list,
        )

    # ══════════════════════════════════════════════════════════════════════════
    # MODE B : Poche de Liaison Petite Molécule (Ligand Pocket)
    # ══════════════════════════════════════════════════════════════════════════
    elif mode == "ligand_pocket":
        lig_res = None
        if ligand_id:
            q = ligand_id.strip().upper()
            for r in residues:
                if not r["is_protein"] and r["res_name"] not in CRYSTAL_ARTIFACTS:
                    tag = f"{r['res_name']}:{r['chain']}:{r['res_seq']}".upper()
                    if tag == q or r["res_name"].upper() == q:
                        lig_res = r
                        break
        else:
            for r in residues:
                if not r["is_protein"] and r["res_name"] not in CRYSTAL_ARTIFACTS and r["res_name"] not in METAL_ELEMENTS and len(r["atoms"]) >= 4:
                    lig_res = r
                    break

        if lig_res is None:
            raise ValueError(f"Aucun ligand organique correspondant trouvé dans '{source}'.")

        lig_coords = np.array([a["coord"] for a in lig_res["atoms"]], dtype=np.float64)
        pocket_candidates = _find_pocket_residues(lig_coords, prot_residues, cutoff=pocket_cutoff)
        n_anchors = max(0, min(12, int(max_anchor_residues)))
        if n_anchors == 0:
            anchor_res = []
            contigs_str = f"{min_length}-{max_length}"
            gap_details = []
            hotspots = []
        else:
            anchor_res = _select_pharmacophore_anchors(
                lig_res["atoms"], pocket_candidates, max_anchors=n_anchors
            )
            anchor_res.sort(key=lambda r: (r["chain"], r["res_seq"]))
            if len(anchor_res) > 6 and max_length < 110:
                warnings_list.append(
                    f"{len(anchor_res)} résidus d'ancrage fixés pour max_length={max_length} AA : "
                    "pensez à augmenter la longueur max (110–150 AA) pour faciliter la fermeture des boucles RFdiffusion."
                )
            contigs_str, gap_details = synthesize_optimal_contigs(
                anchor_res, min_length=min_length, max_length=max_length, chain_id="A"
            )
            hotspots = [f"A{i}" for i in range(1, len(anchor_res) + 1)]

        # Co-positionnement optionnel d'un fluorophore rapporteur (.sdf ou motif .pdb avec ancrages)
        placed_reporter: list[dict[str, Any]] = []
        reporter_sdf_path: Path | None = None
        lock_reporter_pose_lp = False
        if reporter_ligand:
            try:
                anchor_center = np.mean(lig_coords, axis=0)
                obs_list = [a["coord"] for r in anchor_res for a in r["atoms"]] + [a["coord"] for a in lig_res["atoms"]]
                obstacles = np.array(obs_list, dtype=np.float64) if obs_list else np.zeros((0, 3))
                rep_path_cand = Path(str(reporter_ligand))
                if rep_path_cand.is_file() and rep_path_cand.suffix.lower() == ".pdb":
                    flr_motif_res, flr_lig_atoms, reporter_sdf_path = _load_fluorophore_motif_pdb(rep_path_cand)
                    last_tgt_ca = None
                    if anchor_res:
                        ca_hits = [a["coord"] for a in anchor_res[-1]["atoms"] if a["atom_name"] == "CA"]
                        if ca_hits:
                            last_tgt_ca = np.asarray(ca_hits[0], dtype=np.float64)
                    placed_flr_res, placed_reporter = _place_allosteric_reporter_motif(
                        flr_motif_res,
                        flr_lig_atoms,
                        anchor_coord=anchor_center,
                        obstacle_coords=obstacles,
                        target_distance=reporter_distance,
                        core_dir=_estimate_motif_core_direction(anchor_res, anchor_center),
                        target_cter_ca=last_tgt_ca,
                    )
                    for fr in placed_flr_res:
                        anchor_res.append({**fr, "min_dist": 3.0, "anchor_role": "ancrage fluo"})
                    if placed_flr_res:
                        lock_reporter_pose_lp = True
                        contigs_str, gap_details = synthesize_optimal_contigs(
                            anchor_res, min_length=min_length, max_length=max_length, chain_id="A"
                        )
                        hotspots = [f"A{i}" for i in range(1, len(anchor_res) + 1)]
                else:
                    rep_sdf, rep_atoms = fetch_ligand_3d(
                        reporter_ligand,
                        output_sdf=out_path.parent.parent / "ligands" / "reporter_auto.sdf"
                        if not Path(reporter_ligand).is_file() else None,
                    )
                    reporter_sdf_path = rep_sdf
                    placed_reporter = _place_allosteric_reporter(
                        rep_atoms,
                        anchor_center,
                        obstacles,
                        target_distance=reporter_distance,
                        core_dir=_estimate_motif_core_direction(anchor_res, anchor_center),
                    )
            except Exception as exc:
                warnings_list.append(f"Fluorophore rapporteur non placé : {exc}")

        # Générer également un fichier SDF 3D compagnon + résoudre le SMILES canonique exact (RCSB CCD → RDKit)
        target_sdf_path = out_path.with_suffix(".sdf")
        _write_minimal_sdf(lig_res["atoms"], target_sdf_path, title=lig_res["res_name"])
        resolved_sdf = reporter_sdf_path if reporter_sdf_path else target_sdf_path

        target_smiles = ""
        try:
            import requests as _req
            ccd_resp = _req.get(f"https://data.rcsb.org/rest/v1/core/chemcomp/{lig_res['res_name'].strip().upper()}", timeout=6)
            if ccd_resp.status_code == 200:
                ccd_json = ccd_resp.json()
                for desc in ccd_json.get("pdbx_chem_comp_descriptor", []):
                    if desc.get("type") in ("SMILES_CANONICAL", "SMILES") and desc.get("descriptor"):
                        target_smiles = str(desc["descriptor"]).strip()
                        if desc.get("type") == "SMILES_CANONICAL":
                            break
        except Exception:
            pass
        if not target_smiles:
            try:
                from rdkit import Chem
                m_lig = Chem.MolFromMolFile(str(target_sdf_path))
                if m_lig:
                    target_smiles = Chem.MolToSmiles(m_lig)
            except Exception:
                pass

        pdb_lines = [
            f"REMARK   OptoBind-AI Automated Target PDB Builder (mode=ligand_pocket, source={source})",
            f"REMARK   Bound Ligand : {lig_res['res_name']} ({len(lig_res['atoms'])} heavy atoms)",
            f"REMARK   OPTOBIND BIOSENSOR: {'true' if placed_reporter else 'false'}",
            f"REMARK   OPTOBIND CONTIGS: {contigs_str}",
            f"REMARK   OPTOBIND HOTSPOTS: {','.join(hotspots)}",
            f"REMARK   OPTOBIND TARGET_LIGAND_SDF: {target_sdf_path.as_posix()}",
        ]
        if target_smiles:
            pdb_lines.append(f"REMARK   OPTOBIND TARGET_LIGAND_SMILES: {target_smiles}")
        if lock_reporter_pose_lp:
            pdb_lines.append("REMARK   OPTOBIND LOCK_REPORTER_POSE: true")
        if reporter_sdf_path:
            pdb_lines.append(f"REMARK   OPTOBIND REPORTER_SDF: {reporter_sdf_path.as_posix()}")

        serial = 1
        body_lines = []
        motif_summary = []
        for new_idx, r in enumerate(anchor_res, 1):
            motif_summary.append({
                "new_id": f"A{new_idx}",
                "original_id": f"{r['chain']}{r['res_seq']}",
                "res_name": r["res_name"],
                "min_dist_angstrom": r["min_dist"],
                "anchor_role": r.get("anchor_role", "contact poche"),
            })
            for a in r["atoms"]:
                body_lines.append(_format_pdb_atom_line(
                    serial=serial, record="ATOM", atom_name=a["atom_name"],
                    res_name=r["res_name"], chain="A", res_seq=new_idx,
                    coord=a["coord"], bfactor=a["bfactor"], element=a["element"],
                ))
                serial += 1

        if anchor_res:
            body_lines.append(f"TER   {serial:>5}      {anchor_res[-1]['res_name']:>3} A{len(anchor_res):>4}")
            serial += 1

        lig_serials_atoms = []
        for a in lig_res["atoms"]:
            body_lines.append(_format_pdb_atom_line(
                serial=serial, record="HETATM", atom_name=a["atom_name"],
                res_name="LIG", chain="B", res_seq=200,
                coord=a["coord"], bfactor=a["bfactor"], element=a["element"],
            ))
            lig_serials_atoms.append((serial, a))
            serial += 1

        rep_serials_atoms = []
        for a in placed_reporter:
            body_lines.append(_format_pdb_atom_line(
                serial=serial, record="HETATM", atom_name=a["atom_name"],
                res_name="FLR", chain="C", res_seq=201,
                coord=a["coord"], bfactor=20.0, element=a["element"],
            ))
            rep_serials_atoms.append((serial, a))
            serial += 1

        conect_lines = _build_ligand_conect_lines(lig_serials_atoms)
        if rep_serials_atoms:
            conect_lines.extend(_build_ligand_conect_lines(rep_serials_atoms))
        out_path.write_text("\n".join(pdb_lines + body_lines + conect_lines + ["END", ""]), encoding="utf-8")

        return TargetBuildResult(
            output_pdb=out_path,
            ligand_sdf=resolved_sdf,
            mode=mode,
            source_id=str(source),
            recommended_contigs=contigs_str,
            hotspot_residues=hotspots,
            motif_summary=motif_summary,
            gap_analysis=gap_details,
            warnings=warnings_list,
        )

    # ══════════════════════════════════════════════════════════════════════════
    # MODE C : Cible Protéique Pure / Épitope (Binder Design)
    # ══════════════════════════════════════════════════════════════════════════
    elif mode == "protein_binder":
        avail_chains = sorted({r["chain"] for r in prot_residues})
        if not avail_chains:
            raise ValueError(f"Aucune chaîne protéique standard trouvée dans '{source}'.")
        chosen_chain = target_chain if (target_chain and target_chain in avail_chains) else avail_chains[0]

        chain_res = [r for r in prot_residues if r["chain"] == chosen_chain]
        if residue_range:
            lo_r, hi_r = residue_range
            chain_res = [r for r in chain_res if lo_r <= r["res_seq"] <= hi_r]

        if not chain_res:
            raise ValueError(f"Aucun résidu retenu sur la chaîne {chosen_chain}.")

        n_tgt = len(chain_res)
        contigs_str = f"A1-{n_tgt}/0 {min_length}-{max_length}"

        # Sélectionner 3 résidus aromatiques/exposés centraux comme hotspots de liaison
        mid = n_tgt // 2
        candidate_indices = [
            idx + 1 for idx, r in enumerate(chain_res)
            if r["res_name"] in {"TYR", "TRP", "PHE", "LEU", "ILE", "MET", "VAL"}
        ]
        if len(candidate_indices) >= 3:
            c_mid = len(candidate_indices) // 2
            hs_nums = candidate_indices[max(0, c_mid - 1):c_mid + 2]
        else:
            hs_nums = [max(1, mid - 2), max(1, mid), min(n_tgt, mid + 2)]
        hotspots = [f"A{idx}" for idx in sorted(set(hs_nums))]

        # Co-positionnement optionnel d'un fluorophore à l'interface des hotspots (Mode Biosenseur)
        placed_reporter_pb: list[dict[str, Any]] = []
        reporter_sdf_pb: Path | None = None
        if reporter_ligand:
            try:
                rep_sdf, rep_atoms = fetch_ligand_3d(
                    reporter_ligand,
                    output_sdf=out_path.parent.parent / "ligands" / "reporter_auto.sdf"
                    if not Path(reporter_ligand).is_file() else None,
                )
                reporter_sdf_pb = rep_sdf
                hs_set = set(hs_nums)
                hs_coords = [
                    a["coord"] for idx_r, r in enumerate(chain_res, 1)
                    if idx_r in hs_set for a in r["atoms"]
                ]
                anchor_center = (
                    np.mean(np.array(hs_coords, dtype=np.float64), axis=0)
                    if hs_coords else np.mean(np.array([a["coord"] for r in chain_res for a in r["atoms"]]), axis=0)
                )
                obstacles = np.array([a["coord"] for r in chain_res for a in r["atoms"]], dtype=np.float64)
                placed_reporter_pb = _place_allosteric_reporter(
                    rep_atoms, anchor_center, obstacles, target_distance=reporter_distance
                )
            except Exception as exc:
                warnings_list.append(f"Fluorophore rapporteur non placé : {exc}")

        pdb_lines = [
            f"REMARK   OptoBind-AI Automated Target PDB Builder (mode=protein_binder, source={source})",
            f"REMARK   Target Chain : {chosen_chain} ({n_tgt} residues renumbered A1-A{n_tgt})",
            f"REMARK   OPTOBIND BIOSENSOR: {'true' if placed_reporter_pb else 'false'}",
            f"REMARK   OPTOBIND CONTIGS: {contigs_str}",
            f"REMARK   OPTOBIND HOTSPOTS: {','.join(hotspots)}",
        ]
        if reporter_sdf_pb:
            pdb_lines.append(f"REMARK   OPTOBIND REPORTER_SDF: {reporter_sdf_pb.as_posix()}")

        serial = 1
        body_lines = []
        for new_idx, r in enumerate(chain_res, 1):
            for a in r["atoms"]:
                body_lines.append(_format_pdb_atom_line(
                    serial=serial, record="ATOM", atom_name=a["atom_name"],
                    res_name=r["res_name"], chain="A", res_seq=new_idx,
                    coord=a["coord"], bfactor=a["bfactor"], element=a["element"],
                ))
                serial += 1
        body_lines.append(f"TER   {serial:>5}      {chain_res[-1]['res_name']:>3} A{n_tgt:>4}")
        serial += 1

        rep_pb_serials = []
        for a in placed_reporter_pb:
            body_lines.append(_format_pdb_atom_line(
                serial=serial, record="HETATM", atom_name=a["atom_name"],
                res_name="FLR", chain="C", res_seq=201,
                coord=a["coord"], bfactor=20.0, element=a["element"],
            ))
            rep_pb_serials.append((serial, a))
            serial += 1

        conect_pb = _build_ligand_conect_lines(rep_pb_serials) if rep_pb_serials else []
        out_path.write_text("\n".join(pdb_lines + body_lines + conect_pb + ["END", ""]), encoding="utf-8")

        return TargetBuildResult(
            output_pdb=out_path,
            ligand_sdf=reporter_sdf_pb,
            mode=mode,
            source_id=str(source),
            recommended_contigs=contigs_str,
            hotspot_residues=hotspots,
            motif_summary=[{"target_residues": n_tgt, "original_chain": chosen_chain, "biosensor": bool(placed_reporter_pb)}],
            warnings=warnings_list,
        )

    else:
        raise ValueError(f"Mode inconnu '{mode}'. Modes valides : 'metal_site', 'ligand_pocket', 'protein_binder'.")


def _write_minimal_sdf(atoms: list[dict[str, Any]], sdf_path: Path, title: str = "LIG") -> None:
    """Écrit un fichier SDF V2000 valide avec table de liaisons géométriques."""
    n_atoms = len(atoms)
    bonds: list[tuple[int, int]] = []
    for i in range(n_atoms):
        r_i = COVALENT_RADII.get(atoms[i]["element"], 0.77)
        for j in range(i + 1, n_atoms):
            r_j = COVALENT_RADII.get(atoms[j]["element"], 0.77)
            d = float(np.linalg.norm(atoms[i]["coord"] - atoms[j]["coord"]))
            if 0.85 <= d <= (r_i + r_j + 0.38):
                bonds.append((i + 1, j + 1))

    lines = [
        title,
        "  OptoBind-AI Automated SDF",
        "",
        f"{n_atoms:>3}{len(bonds):>3}  0  0  0  0  0  0  0  0999 V2000",
    ]
    for a in atoms:
        x, y, z = float(a["coord"][0]), float(a["coord"][1]), float(a["coord"][2])
        lines.append(f"{x:>10.4f}{y:>10.4f}{z:>10.4f} {a['element']:<3} 0  0  0  0  0  0  0  0  0  0  0  0")
    for b1, b2 in bonds:
        lines.append(f"{b1:>3}{b2:>3}  1  0  0  0  0")
    lines.extend(["M  END", "$$$$", ""])
    sdf_path.write_text("\n".join(lines), encoding="utf-8")


def extract_embedded_contigs(pdb_path: Path | None) -> str | None:
    """Lit la directive ``REMARK OPTOBIND CONTIGS:`` si présente dans un PDB généré."""
    if pdb_path is None or not Path(pdb_path).is_file():
        return None
    try:
        with Path(pdb_path).open("r", encoding="utf-8", errors="ignore") as fh:
            for line in fh:
                if "OPTOBIND CONTIGS:" in line:
                    return line.split("OPTOBIND CONTIGS:", 1)[1].strip()
                if line.startswith("ATOM"):
                    break
    except Exception:
        pass
    return None


def extract_biosensor_metadata(pdb_path: Path | str | None) -> dict[str, Any]:
    """
    Lit les métadonnées ``OPTOBIND`` embarquées dans l'en-tête d'un PDB cible :
      - ``mode`` : 'metal_site' | 'ligand_pocket' | 'protein_binder' | None
      - ``biosensor`` : True / False / None (si non spécifié)
      - ``target_ligand_sdf`` : Path | None (ligand cible en mode ligand_pocket)
      - ``reporter_sdf`` : Path | None (fluorophore rapporteur DFHBI-1T, etc.)
      - ``target_protein_sequence`` : str (séquence de la chaîne A pour protein_binder)
    """
    meta: dict[str, Any] = {
        "mode": None,
        "biosensor": None,
        "target_ligand_sdf": None,
        "target_ligand_smiles": "",
        "reporter_sdf": None,
        "target_protein_sequence": "",
    }
    if not pdb_path:
        return meta
    p = Path(pdb_path)
    if not p.is_file():
        return meta

    seen_res: set[int] = set()
    seq_chars: list[str] = []
    try:
        with p.open("r", encoding="utf-8", errors="ignore") as fh:
            for line in fh:
                if line.startswith("REMARK"):
                    if "mode=metal_site" in line:
                        meta["mode"] = "metal_site"
                    elif "mode=ligand_pocket" in line:
                        meta["mode"] = "ligand_pocket"
                    elif "mode=protein_binder" in line:
                        meta["mode"] = "protein_binder"
                    if "OPTOBIND BIOSENSOR:" in line:
                        val = line.split("OPTOBIND BIOSENSOR:", 1)[1].strip().lower()
                        meta["biosensor"] = val in ("true", "1", "yes", "oui")
                    elif "OPTOBIND TARGET_LIGAND_SDF:" in line:
                        raw = line.split("OPTOBIND TARGET_LIGAND_SDF:", 1)[1].strip()
                        if raw:
                            meta["target_ligand_sdf"] = Path(raw)
                    elif "OPTOBIND TARGET_LIGAND_SMILES:" in line:
                        meta["target_ligand_smiles"] = line.split("OPTOBIND TARGET_LIGAND_SMILES:", 1)[1].strip()
                    elif "OPTOBIND REPORTER_SDF:" in line:
                        raw = line.split("OPTOBIND REPORTER_SDF:", 1)[1].strip()
                        if raw:
                            meta["reporter_sdf"] = Path(raw)
                elif line.startswith("ATOM  ") and line[21:22] == "A":
                    try:
                        rseq = int(line[22:26].strip())
                    except ValueError:
                        continue
                    if rseq not in seen_res:
                        seen_res.add(rseq)
                        resn = line[17:20].strip().upper()
                        aa = AA_3TO1.get(resn)
                        if aa:
                            seq_chars.append(aa)
    except Exception:
        pass

    if meta["mode"] == "protein_binder" and seq_chars:
        meta["target_protein_sequence"] = "".join(seq_chars)
    return meta
