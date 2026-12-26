"""
optobind_ai.modules.generators
==============================
Adaptateurs modulaires pour les moteurs génératifs tout-atome nouvelle génération :
  - **BoltzGen** (MIT Jameel Clinic, 2025/2026, `pip install boltzgen`, Python >= 3.11) :
    Diffusion tout-atome conjointe (squelette + chaînes latérales + multi-ligands + métaux).
    Supporte nativement les complexes ternaires (cible + fluorophore + ion métallique)
    sans la limitation mono-ligand de RFdiffusion All-Atom.
  - **BindCraft** (Pacesa et al., Nature 2025, `martinpacesa/BindCraft`) :
    Co-design différentiable par rétropropagation AlphaFold2-Multimer + MPNNsol,
    état de l'art (10–100% de succès expérimental) pour le mode ``protein_binder``.

Chaque adaptateur tourne dans son propre environnement isolé (évitant tout conflit
entre DGL/PyTorch 3.10, BoltzGen Python >= 3.11 et BindCraft JAX/ColabDesign) et
retourne des objets ``Scaffold`` 100% normalisés consommables par les Modules 2, 3 et 3bis.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import logging
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import textwrap
from typing import Any

import yaml

from optobind_ai.modules.biophysics import (
    detect_target_metals,
    ensure_metal_coordination_conect,
)
from optobind_ai.modules.pdb_builder import (
    AA_3TO1,
    extract_biosensor_metadata,
    extract_embedded_contigs,
    rescale_contigs_to_length,
)
from optobind_ai.utils.io_helpers import Scaffold, count_pdb_residues


# ──────────────────────────────────────────────────────────────────────────────
# 1. Localisation des exécutables isolés & Routeur Automatique
# ──────────────────────────────────────────────────────────────────────────────

def find_boltzgen_bin(cfg: dict[str, Any] | None = None) -> str | None:
    """Localise l'exécutable CLI ``boltzgen`` (env isolé Python >= 3.11 ou PATH)."""
    c = cfg or {}
    explicit = str(c.get("boltzgen_bin", "") or os.environ.get("OPTOBIND_BOLTZGEN_BIN", "")).strip()
    if explicit and Path(explicit).is_file():
        return str(Path(explicit).resolve())

    home = Path.home()
    candidates = [
        shutil.which("boltzgen"),
        str(home / "miniconda3" / "envs" / "boltzgen" / "bin" / "boltzgen"),
        str(home / "miniforge3" / "envs" / "boltzgen" / "bin" / "boltzgen"),
        str(home / "miniconda3" / "envs" / "bg" / "bin" / "boltzgen"),
        "/content/boltzgen_env/bin/boltzgen",
        "/opt/conda/envs/boltzgen/bin/boltzgen",
    ]
    for cand in candidates:
        if cand and Path(cand).is_file():
            return str(Path(cand).resolve())
    return None


def find_bindcraft_script(cfg: dict[str, Any] | None = None) -> tuple[Path | None, str | None]:
    """Localise ``BindCraft/bindcraft.py`` et son interpréteur Python (env BindCraft/JAX)."""
    c = cfg or {}
    project_root = Path(__file__).resolve().parent.parent.parent
    explicit_dir = str(c.get("bindcraft_dir", "") or os.environ.get("OPTOBIND_BINDCRAFT_DIR", "")).strip()

    dir_candidates: list[Path] = []
    if explicit_dir:
        dir_candidates.append(Path(explicit_dir))
    dir_candidates.extend([
        Path("BindCraft"),
        project_root / "BindCraft",
        Path("/content/BindCraft"),
        Path("/content/Optobind-AI/BindCraft"),
        Path.home() / "BindCraft",
    ])

    script_path: Path | None = None
    for d in dir_candidates:
        cand = d / "bindcraft.py"
        if cand.is_file():
            script_path = cand.resolve()
            break

    explicit_py = str(c.get("bindcraft_python", "") or os.environ.get("OPTOBIND_BINDCRAFT_PYTHON", "")).strip()
    py_candidates: list[str] = []
    if explicit_py:
        py_candidates.append(explicit_py)
    home = Path.home()
    py_candidates.extend([
        str(home / "miniconda3" / "envs" / "BindCraft" / "bin" / "python"),
        str(home / "miniforge3" / "envs" / "BindCraft" / "bin" / "python"),
        "/content/bindcraft_env/bin/python",
        "/opt/conda/envs/BindCraft/bin/python",
        sys.executable,
    ])
    py_bin = next((p for p in py_candidates if p and Path(p).is_file()), sys.executable)
    return script_path, py_bin


def detect_optimal_generator_backend(
    target_pdb: Path | str | None,
    configured_backend: str = "auto",
    cfg: dict[str, Any] | None = None,
    logger: logging.Logger | None = None,
) -> tuple[str, str]:
    """
    Sélectionne le meilleur moteur génératif 3D selon la cible et les outils installés :
      - ``rfdiffusion`` : RFdiffusion All-Atom (universel, pré-installé).
      - ``boltzgen``    : Diffusion tout-atome conjointe multi-ligands/métaux (MIT).
      - ``bindcraft``   : AF2-Multimer backpropagation + MPNNsol (optimal pour ``protein_binder``).
      - ``auto``        : Routage intelligent privilégiant BindCraft (``protein_binder``) ou
                          BoltzGen (``ligand_pocket`` / ``metal_site`` / Biosenseur) s'ils sont
                          installés, sinon repli transparent sur ``rfdiffusion``.
    """
    raw = (configured_backend or "auto").strip().lower()
    if raw in ("rfdiffusion", "rfdiffusion_aa", "rfaa"):
        return "rfdiffusion", "Choix explicite : RFdiffusion All-Atom"
    if raw in ("boltzgen", "boltz-gen"):
        return "boltzgen", "Choix explicite : BoltzGen (diffusion tout-atome)"
    if raw in ("bindcraft", "bind-craft"):
        return "bindcraft", "Choix explicite : BindCraft (AF2-Multimer + MPNNsol)"

    meta = extract_biosensor_metadata(target_pdb) if target_pdb else {}
    mode = meta.get("mode")
    is_biosensor = meta.get("biosensor") is True
    bc_script, _ = find_bindcraft_script(cfg)
    bg_bin = find_boltzgen_bin(cfg)

    if mode == "protein_binder" and not is_biosensor and bc_script is not None:
        return "bindcraft", "Automatique : mode protein_binder + BindCraft détecté → BindCraft optimal (Nature 2025)"

    if bg_bin is not None:
        return "boltzgen", "Automatique : BoltzGen détecté → diffusion tout-atome par défaut"

    return "rfdiffusion", "Automatique : RFdiffusion All-Atom (BoltzGen/BindCraft non installés dans cet env)"


# ──────────────────────────────────────────────────────────────────────────────
# 2. Adaptateur BoltzGen (All-Atom Universal Diffusion, MIT)
# ──────────────────────────────────────────────────────────────────────────────

def _read_target_pdb_summary(pdb_path: Path) -> dict[str, Any]:
    """
    Lit ``target_pdb`` en UNE SEULE passe I/O pour extraire simultanément :
      - ``aa_map`` : ``{res_seq: AA_1_letter}`` sur la chaîne A
      - ``hotspots`` : liste triée des résidus ``REMARK OPTOBIND HOTSPOTS:``
      - ``embedded_contigs`` : chaîne ``REMARK OPTOBIND CONTIGS:``
    """
    aa_map: dict[int, str] = {}
    hotspots: list[int] = []
    embedded_contigs = ""
    try:
        with pdb_path.open("r", encoding="utf-8", errors="ignore") as fh:
            for line in fh:
                if line.startswith("REMARK"):
                    if "OPTOBIND HOTSPOTS:" in line:
                        raw = line.split("OPTOBIND HOTSPOTS:", 1)[1].strip()
                        for tok in re.split(r"[,;\s]+", raw):
                            m = re.search(r"(\d+)", tok)
                            if m:
                                hotspots.append(int(m.group(1)))
                    elif "OPTOBIND CONTIGS:" in line:
                        embedded_contigs = line.split("OPTOBIND CONTIGS:", 1)[1].strip()
                elif line.startswith("ATOM  ") and (line[21:22].strip() or "A") == "A":
                    try:
                        rseq = int(line[22:26].strip())
                    except ValueError:
                        continue
                    if rseq not in aa_map:
                        aa = AA_3TO1.get(line[17:20].strip().upper())
                        if aa:
                            aa_map[rseq] = aa
    except Exception:
        pass
    return {
        "aa_map": aa_map,
        "hotspots": sorted(set(hotspots)),
        "embedded_contigs": embedded_contigs,
    }


def _extract_chain_a_aa_map(pdb_path: Path) -> dict[int, str]:
    """Retourne {res_seq: AA_1_letter} pour la chaîne A d'un PDB cible."""
    return _read_target_pdb_summary(pdb_path)["aa_map"]


def _contigs_to_boltzgen_sequence(
    contigs_str: str,
    target_pdb: Path,
    backbone_len: tuple[int, int],
    aa_map: dict[int, str] | None = None,
) -> str:
    """
    Traduit une directive de contigs RFdiffusion (ex: ``20-25,A1-1,3-7,A2-2,4-10,A3-3,3-8,A4-4,36-46``)
    en syntaxe native de séquence BoltzGen (ex: ``20..25C3..7C4..10H3..8H36..46``).
    """
    lo, hi = backbone_len
    if not contigs_str or "/0" in contigs_str:
        return f"{lo}..{hi}"

    res_aa_map = aa_map if aa_map is not None else _extract_chain_a_aa_map(target_pdb)
    parts: list[str] = []
    for tok in re.split(r"[,/\s]+", contigs_str.strip("[]'\" ")):
        if not tok or tok == "0":
            continue
        m_motif = re.fullmatch(r"[A-Za-z](\d+)(?:-(\d+))?", tok)
        if m_motif:
            a = int(m_motif.group(1))
            b = int(m_motif.group(2) or a)
            motif_aa = "".join(res_aa_map.get(r, "X") for r in range(a, b + 1))
            if motif_aa and "X" not in motif_aa:
                parts.append(motif_aa)
            else:
                parts.append(str(b - a + 1))
            continue
        m_range = re.fullmatch(r"(\d+)(?:-(\d+))?", tok)
        if m_range:
            r_lo = int(m_range.group(1))
            r_hi = int(m_range.group(2) or r_lo)
            parts.append(f"{r_lo}..{r_hi}" if r_lo != r_hi else str(r_lo))

    return "".join(parts) if parts else f"{lo}..{hi}"


def _extract_hotspots_from_pdb(pdb_path: Path) -> list[int]:
    """Lit ``REMARK OPTOBIND HOTSPOTS: A42,A45,A49`` et retourne ``[42, 45, 49]``."""
    return _read_target_pdb_summary(pdb_path)["hotspots"]


def _boltzgen_heavy_atom_names(smiles: str) -> tuple[Any, list[tuple[str, str]]]:
    """
    Calcule les noms d'atomes lourds **exacts** générés par ``boltzgen.data.parse.schema.parse_file``
    pour un SMILES donné (``C1, C2, ..., N1, O1, F1, ...`` dans l'ordre RDKit de ``MolFromSmiles``).
    """
    from rdkit import Chem

    ref_mol = Chem.MolFromSmiles(smiles)
    if ref_mol is None:
        raise ValueError(f"SMILES invalide pour BoltzGen : {smiles!r}")
    counts: dict[str, int] = {}
    names: list[tuple[str, str]] = []
    for atom in ref_mol.GetAtoms():
        sym = atom.GetSymbol().upper()
        counts[sym] = counts.get(sym, 0) + 1
        names.append((f"{sym}{counts[sym]}", sym))
    return ref_mol, names


def _match_coords_to_smiles_mol(
    ref_mol: Any,
    atom_names: list[tuple[str, str]],
    *,
    sdf_path: Path | None = None,
    pdb_het_lines: list[str] | None = None,
) -> list[dict[str, Any]] | None:
    """
    Aligne des coordonnées 3D (issues d'un bloc ``HETATM`` PDB ou d'un fichier SDF)
    atome par atome sur ``ref_mol`` (issus de ``MolFromSmiles``) afin que chaque
    ``C1, C2, N1, O1, F1...`` porte exactement la bonne coordonnée 3D.
    """
    import numpy as np
    from rdkit import Chem
    from rdkit.Chem import AllChem

    n_heavy = ref_mol.GetNumAtoms()

    def _extract_from_rdkit_mol(src_mol: Any) -> list[dict[str, Any]] | None:
        if src_mol is None:
            return None
        try:
            src_noh = Chem.RemoveHs(src_mol)
        except Exception:
            src_noh = src_mol
        if src_noh.GetNumAtoms() != n_heavy or src_noh.GetNumConformers() == 0:
            return None
        match = src_noh.GetSubstructMatch(ref_mol)
        if not match or len(match) != n_heavy:
            # Fallback : réassignation des ordres de liaisons depuis le gabarit SMILES
            try:
                assigned = AllChem.AssignBondOrdersFromTemplate(ref_mol, src_noh)
                match = assigned.GetSubstructMatch(ref_mol)
                src_noh = assigned
            except Exception:
                match = ()
        if not match or len(match) != n_heavy:
            return None
        conf = src_noh.GetConformer()
        out: list[dict[str, Any]] = []
        for ref_idx, src_idx in enumerate(match):
            pos = conf.GetAtomPosition(int(src_idx))
            aname, elem = atom_names[ref_idx]
            out.append({
                "atom_name": aname,
                "element": elem,
                "coord": np.array([float(pos.x), float(pos.y), float(pos.z)], dtype=np.float64),
            })
        return out

    # 1. Essayer les coordonnées 3D déjà présentes dans le PDB (ex. ligand cristallin / rapporteur)
    if pdb_het_lines:
        try:
            pdb_mol = Chem.MolFromPDBBlock("".join(pdb_het_lines), sanitize=False, removeHs=True)
            if pdb_mol is not None and pdb_mol.GetNumAtoms() == n_heavy:
                res = _extract_from_rdkit_mol(pdb_mol)
                if res is not None:
                    return res
        except Exception:
            pass

    # 2. Essayer le fichier SDF (coordonnées 3D intrinsèques du fluorophore / ligand)
    if sdf_path is not None and Path(sdf_path).is_file():
        try:
            sup = Chem.SDMolSupplier(str(sdf_path), removeHs=False)
            sdf_mol = sup[0] if len(sup) > 0 else None
            res = _extract_from_rdkit_mol(sdf_mol)
            if res is not None:
                return res
        except Exception:
            pass

    # 3. Fallback universel : conformère 3D ETKDGv3 + MMFF94 directement depuis le SMILES
    try:
        mol_h = Chem.AddHs(Chem.Mol(ref_mol))
        params = AllChem.ETKDGv3()
        params.randomSeed = 42
        if AllChem.EmbedMolecule(mol_h, params) == 0:
            try:
                AllChem.MMFFOptimizeMolecule(mol_h, maxIters=200)
            except Exception:
                pass
            mol_noh = Chem.RemoveHs(mol_h)
            if mol_noh.GetNumAtoms() == n_heavy and mol_noh.GetNumConformers() > 0:
                conf = mol_noh.GetConformer()
                out = []
                for idx in range(n_heavy):
                    pos = conf.GetAtomPosition(idx)
                    aname, elem = atom_names[idx]
                    out.append({
                        "atom_name": aname,
                        "element": elem,
                        "coord": np.array([float(pos.x), float(pos.y), float(pos.z)], dtype=np.float64),
                    })
                return out
    except Exception:
        pass
    return None


def _split_target_pdb_entities(target_pdb: Path) -> dict[str, Any]:
    """
    Sépare proprement un PDB cible OptoBind en :
      - ``protein_residues`` : résidus de la chaîne A (avec coordonnées et mapping auth→label)
      - ``metal_atoms`` : liste des ions métalliques ``[{element, coord, res_name, chain}]``
      - ``organic_groups`` : groupes ``HETATM`` organiques (hors eau/métaux) indexés par ``(chain, res_name, res_seq)``
    """
    import numpy as np
    from optobind_ai.modules.biophysics import ALL_METAL_SYMBOLS

    metal_elems = {m.upper() for m in ALL_METAL_SYMBOLS} | {
        "ZN", "MG", "CA", "FE", "MN", "CU", "CO", "NI", "NA", "K", "CD",
    }
    water_names = {"HOH", "WAT", "DOD", "H2O"}

    prot_res_order: list[tuple[int, str]] = []
    prot_res_atoms: dict[tuple[int, str], list[dict[str, Any]]] = {}
    metals: list[dict[str, Any]] = []
    organic_order: list[tuple[str, str, int]] = []
    organic_lines: dict[tuple[str, str, int], list[str]] = {}
    organic_coords: dict[tuple[str, str, int], list[np.ndarray]] = {}

    with target_pdb.open("r", encoding="utf-8", errors="ignore") as fh:
        for line in fh:
            if line.startswith("ATOM  "):
                ch = line[21:22].strip() or "A"
                if ch != "A":
                    continue
                try:
                    rseq = int(line[22:26].strip())
                    x = float(line[30:38])
                    y = float(line[38:46])
                    z = float(line[46:54])
                except ValueError:
                    continue
                rname = line[17:20].strip().upper()
                aname = line[12:16].strip()
                elem = line[76:78].strip().upper() if len(line) >= 78 else ""
                if not elem:
                    elem = re.sub(r"[^A-Za-z]", "", aname)[:1].upper() or "C"
                if elem == "H":
                    continue
                key = (rseq, rname)
                if key not in prot_res_atoms:
                    prot_res_order.append(key)
                    prot_res_atoms[key] = []
                prot_res_atoms[key].append({
                    "atom_name": aname,
                    "element": elem,
                    "coord": np.array([x, y, z], dtype=np.float64),
                })
            elif line.startswith("HETATM"):
                rname = line[17:20].strip().upper()
                if rname in water_names:
                    continue
                ch = line[21:22].strip() or "B"
                try:
                    rseq = int(line[22:26].strip())
                    x = float(line[30:38])
                    y = float(line[38:46])
                    z = float(line[46:54])
                except ValueError:
                    continue
                aname = line[12:16].strip()
                elem = line[76:78].strip().upper() if len(line) >= 78 else ""
                if not elem:
                    elem = re.sub(r"[^A-Za-z]", "", aname).upper()[:2] or rname[:2]
                if elem == "H":
                    continue
                if elem in metal_elems or rname in metal_elems:
                    m_elem = elem if elem in metal_elems else rname
                    metals.append({
                        "element": m_elem,
                        "res_name": m_elem,
                        "coord": np.array([x, y, z], dtype=np.float64),
                        "orig_chain": ch,
                    })
                else:
                    okey = (ch, rname, rseq)
                    if okey not in organic_lines:
                        organic_order.append(okey)
                        organic_lines[okey] = []
                        organic_coords[okey] = []
                    organic_lines[okey].append(line)
                    organic_coords[okey].append(np.array([x, y, z], dtype=np.float64))

    protein_residues = [
        {"auth_seq": rseq, "res_name": rname, "atoms": prot_res_atoms[(rseq, rname)]}
        for (rseq, rname) in prot_res_order
    ]
    organic_groups = [
        {
            "chain": ch,
            "res_name": rname,
            "res_seq": rseq,
            "lines": organic_lines[(ch, rname, rseq)],
            "coords": np.array(organic_coords[(ch, rname, rseq)], dtype=np.float64),
        }
        for (ch, rname, rseq) in organic_order
    ]
    return {
        "protein_residues": protein_residues,
        "metals": metals,
        "organic_groups": organic_groups,
    }


def _gemmi_element(sym: str) -> Any:
    """Convertit un symbole chimique ('CA', 'ZN', 'C', 'F') en ``gemmi.Element`` exact."""
    import gemmi

    s = re.sub(r"[^A-Za-z]", "", str(sym or "C"))
    if not s:
        s = "C"
    norm = s[0].upper() + s[1:].lower()
    return gemmi.Element(norm)


def _write_boltzgen_locked_cif(
    target_pdb: Path,
    out_cif: Path,
    *,
    mode: str = "metal_site",
    target_ligand_smiles: str | None = None,
    target_ligand_sdf: Path | None = None,
    reporter_smiles: str | None = None,
    reporter_sdf: Path | None = None,
    hotspots: list[int] | None = None,
    allosteric_distance: float = 6.8,
    min_clearance: float = 3.4,
    logger: logging.Logger | None = None,
) -> dict[str, Any]:
    """
    Construit un fichier **mmCIF BoltzGen 0.3+ verrouillé en 3D** (avec ``_entity_poly_seq``
    complet) regroupant dans un même repère 3D (``structure_groups: "all"``) :
      - Chaîne ``A`` : motif protéique ou protéine cible ;
      - Chaînes ``M``, ``N``, ... : ions métalliques cristallins (code CCD natif) ;
      - Chaîne ``T`` (optionnelle, mode ``ligand_pocket``) : ligand cible organique en 3D
        cristallin nommé ``LIG1`` avec noms d'atomes alignés sur son SMILES ;
      - Chaîne ``L`` (optionnelle, tout mode biosenseur) : fluorophore rapporteur en 3D
        nommé ``LIG1`` (ou ``LIG2`` si ``T`` existe), conservé s'il est déjà couplé (≤ 8,8 Å)
        ou **repositionné adaptativement** à ``allosteric_distance`` Å (défaut 6,8 Å, 0 clash)
        contre le site cible (métal, ligand cible ou hotspots protéiques) !

    Adaptatif à **n'importe quelle cible** (ion, petite molécule ou protéine) et
    **n'importe quel fluorophore** (DFHO, DFHBI-1T, HBC, SDF personnalisé).
    """
    import gemmi
    import numpy as np
    from optobind_ai.modules.pdb_builder import (
        _estimate_motif_core_direction,
        _place_allosteric_reporter,
    )

    _log = logger or logging.getLogger("optobind")
    parsed = _split_target_pdb_entities(target_pdb)
    prot_res = parsed["protein_residues"]
    metals = parsed["metals"]
    org_groups = parsed["organic_groups"]

    st = gemmi.Structure()
    st.name = out_cif.stem[:32]
    model = gemmi.Model("1")
    next_entity_id = 1

    # 1. Préparer la chaîne protéique A (ajoutée EN DERNIER dans le modèle mmCIF !)
    # IMPORTANT : placer M/T/L AVANT A garantit que lorsque BoltzGen fusionne `C_TER`
    # sur `A` (`fuse: A`), `A` est la DERNIÈRE chaîne (`boundary == old_count`) : les
    # masques `design_mask` / `structure_groups` de M/T/L ne sont jamais décalés ni écrasés !
    auth_to_label_seq: dict[int, int] = {}
    prot_all_coords: list[np.ndarray] = []
    hotspot_coords: list[np.ndarray] = []
    hotspot_set = set(hotspots or [])
    ch_a = None
    full_seq_a: list[str] = []
    if prot_res:
        ch_a = gemmi.Chain("A")
        for l_idx, r in enumerate(prot_res, start=1):
            auth_to_label_seq[r["auth_seq"]] = l_idx
            res = gemmi.Residue()
            res.name = r["res_name"]
            res.seqid = gemmi.SeqId(str(l_idx))
            res.subchain = "A"
            res.label_seq = l_idx
            res.entity_type = gemmi.EntityType.Polymer
            full_seq_a.append(r["res_name"])
            for a in r["atoms"]:
                ga = gemmi.Atom()
                ga.name = a["atom_name"]
                ga.element = _gemmi_element(a["element"])
                ga.pos = gemmi.Position(float(a["coord"][0]), float(a["coord"][1]), float(a["coord"][2]))
                ga.occ = 1.0
                ga.b_iso = 20.0
                res.add_atom(ga)
                prot_all_coords.append(a["coord"])
                if r["auth_seq"] in hotspot_set and a["atom_name"] == "CA":
                    hotspot_coords.append(a["coord"])
            ch_a.add_residue(res)

    # 2. Chaînes métalliques M, N, ...
    metal_chain_ids: list[str] = []
    metal_coords: list[np.ndarray] = []
    next_m_ord = ord("M")
    for m_item in metals:
        m_ch = chr(next_m_ord)
        next_m_ord += 1
        metal_chain_ids.append(m_ch)
        metal_coords.append(m_item["coord"])

        ch_m = gemmi.Chain(m_ch)
        res_m = gemmi.Residue()
        res_m.name = m_item["res_name"]
        res_m.seqid = gemmi.SeqId("1")
        res_m.subchain = m_ch
        res_m.entity_type = gemmi.EntityType.NonPolymer
        ga = gemmi.Atom()
        ga.name = m_item["element"].upper()
        ga.element = _gemmi_element(m_item["element"])
        ga.pos = gemmi.Position(
            float(m_item["coord"][0]), float(m_item["coord"][1]), float(m_item["coord"][2])
        )
        ga.occ = 1.0
        ga.b_iso = 20.0
        res_m.add_atom(ga)
        ch_m.add_residue(res_m)
        model.add_chain(ch_m)

        ent_m = gemmi.Entity(str(next_entity_id))
        next_entity_id += 1
        ent_m.entity_type = gemmi.EntityType.NonPolymer
        ent_m.subchains = [m_ch]
        st.entities.append(ent_m)

    # Suivi du compteur LIG1 / LIG2 (doit correspondre exactement à l'ordre des `smiles:` dans `include:`)
    next_lig_num = 1
    used_org_indices: set[int] = set()
    target_lig_coords: list[np.ndarray] = []
    target_ligand_chain: str | None = None

    # 3. Chaîne T : ligand cible organique en mode ligand_pocket (coordonnées cristallines exactes)
    if mode == "ligand_pocket" and target_ligand_smiles:
        try:
            t_ref_mol, t_names = _boltzgen_heavy_atom_names(target_ligand_smiles)
            t_atoms = None
            for idx_g, grp in enumerate(org_groups):
                matched = _match_coords_to_smiles_mol(t_ref_mol, t_names, pdb_het_lines=grp["lines"])
                if matched is not None:
                    t_atoms = matched
                    used_org_indices.add(idx_g)
                    break
            if t_atoms is None and target_ligand_sdf is not None:
                t_atoms = _match_coords_to_smiles_mol(t_ref_mol, t_names, sdf_path=target_ligand_sdf)
            if t_atoms is not None:
                lig_code = f"LIG{next_lig_num}"
                next_lig_num += 1
                target_ligand_chain = "T"
                ch_t = gemmi.Chain("T")
                res_t = gemmi.Residue()
                res_t.name = lig_code
                res_t.seqid = gemmi.SeqId("1")
                res_t.subchain = "T"
                res_t.entity_type = gemmi.EntityType.NonPolymer
                for a in t_atoms:
                    ga = gemmi.Atom()
                    ga.name = a["atom_name"]
                    ga.element = _gemmi_element(a["element"])
                    ga.pos = gemmi.Position(float(a["coord"][0]), float(a["coord"][1]), float(a["coord"][2]))
                    ga.occ = 1.0
                    ga.b_iso = 20.0
                    res_t.add_atom(ga)
                    target_lig_coords.append(a["coord"])
                ch_t.add_residue(res_t)
                model.add_chain(ch_t)

                ent_t = gemmi.Entity(str(next_entity_id))
                next_entity_id += 1
                ent_t.entity_type = gemmi.EntityType.NonPolymer
                ent_t.subchains = ["T"]
                st.entities.append(ent_t)
        except Exception as exc:
            _log.warning("  ⚠ [BOLTZGEN 3D] Impossible d'aligner le ligand cible 3D (%s) → mode SMILES libre.", exc)

    # 4. Chaîne L : fluorophore rapporteur verrouillé en 3D au contact allostérique de la cible
    reporter_chain: str | None = None
    reporter_anchor_dist: float | None = None
    reporter_min_clearance: float | None = None
    if reporter_smiles:
        try:
            r_ref_mol, r_names = _boltzgen_heavy_atom_names(reporter_smiles)

            # Ancre cible adaptative : métal > ligand cible > hotspots protéiques > barycentre protéine
            if metal_coords:
                anchor_coord = np.mean(np.array(metal_coords, dtype=np.float64), axis=0)
            elif target_lig_coords:
                anchor_coord = np.mean(np.array(target_lig_coords, dtype=np.float64), axis=0)
            elif hotspot_coords:
                anchor_coord = np.mean(np.array(hotspot_coords, dtype=np.float64), axis=0)
            elif prot_all_coords:
                anchor_coord = np.mean(np.array(prot_all_coords, dtype=np.float64), axis=0)
            else:
                anchor_coord = np.zeros(3, dtype=np.float64)

            obs_list = list(prot_all_coords) + list(metal_coords) + list(target_lig_coords)
            obstacle_coords = np.array(obs_list, dtype=np.float64) if obs_list else np.zeros((0, 3), dtype=np.float64)

            # Direction du futur cœur protéique (N/C-ter du motif pour metal_site / ligand_pocket;
            # None -> côté ouvert vers le binder en mode protein_binder)
            core_dir = (
                _estimate_motif_core_direction(prot_res, anchor_coord)
                if (mode != "protein_binder" and prot_res)
                else None
            )

            # Vérifier si le PDB verrouille explicitement la pose cristallographique du fluorophore
            # (ex. poche pré-formée type 6CZI mFAP1–DFHBI où les liaisons H réelles sont à 2,6–3,0 Å)
            lock_reporter_pose = False
            try:
                with Path(target_pdb).open("r", encoding="utf-8", errors="ignore") as _fh:
                    for _ln in _fh:
                        if "OPTOBIND LOCK_REPORTER_POSE:" in _ln:
                            lock_reporter_pose = _ln.split("OPTOBIND LOCK_REPORTER_POSE:", 1)[1].strip().lower() in ("true", "1", "yes")
                            break
                        if _ln.startswith("ATOM  "):
                            break
            except Exception:
                pass
            is_preformed_pocket = lock_reporter_pose or (len(prot_res) >= 30)

            # Vérifier si un fluorophore identique et déjà bien couplé existe dans target_pdb
            chosen_rep_atoms: list[dict[str, Any]] | None = None
            max_keep_dist = 10.8 if is_preformed_pocket else max(8.8, float(allosteric_distance) + 1.8)
            min_keep_clear = 2.2 if is_preformed_pocket else 3.0
            for idx_g, grp in enumerate(org_groups):
                if idx_g in used_org_indices:
                    continue
                cand = _match_coords_to_smiles_mol(r_ref_mol, r_names, pdb_het_lines=grp["lines"])
                if cand is None:
                    continue
                cand_xyz = np.array([a["coord"] for a in cand], dtype=np.float64)
                c_vec = np.mean(cand_xyz, axis=0) - anchor_coord
                c_dist = float(np.linalg.norm(c_vec))
                if len(obstacle_coords) > 0:
                    c_clear = float(np.min(np.linalg.norm(cand_xyz[:, None, :] - obstacle_coords[None, :, :], axis=-1)))
                else:
                    c_clear = 99.0
                core_ok = True
                if not is_preformed_pocket and core_dir is not None and c_dist > 1e-6:
                    core_ok = (float(np.dot(c_vec / c_dist, core_dir)) >= 0.35) and (c_clear <= 5.5)
                if c_clear >= min_keep_clear and c_dist <= max_keep_dist and core_ok:
                    chosen_rep_atoms = cand
                    reporter_anchor_dist = round(c_dist, 2)
                    reporter_min_clearance = round(c_clear, 2)
                    break

            # Sinon : placement allostérique adaptatif orienté cœur + paroi partagée (~6,8 Å, 0 clash)
            if chosen_rep_atoms is None:
                base_rep = _match_coords_to_smiles_mol(r_ref_mol, r_names, sdf_path=reporter_sdf)
                if base_rep is not None:
                    placed = _place_allosteric_reporter(
                        base_rep,
                        anchor_coord=anchor_coord,
                        obstacle_coords=obstacle_coords,
                        target_distance=float(allosteric_distance),
                        min_clearance=float(min_clearance),
                        core_dir=core_dir,
                    )
                    if placed:
                        chosen_rep_atoms = placed
                        p_xyz = np.array([a["coord"] for a in placed], dtype=np.float64)
                        reporter_anchor_dist = round(float(np.linalg.norm(np.mean(p_xyz, axis=0) - anchor_coord)), 2)
                        if len(obstacle_coords) > 0:
                            reporter_min_clearance = round(
                                float(np.min(np.linalg.norm(p_xyz[:, None, :] - obstacle_coords[None, :, :], axis=-1))),
                                2,
                            )

            if chosen_rep_atoms is not None:
                lig_code = f"LIG{next_lig_num}"
                next_lig_num += 1
                reporter_chain = "L"
                ch_l = gemmi.Chain("L")
                res_l = gemmi.Residue()
                res_l.name = lig_code
                res_l.seqid = gemmi.SeqId("1")
                res_l.subchain = "L"
                res_l.entity_type = gemmi.EntityType.NonPolymer
                for a in chosen_rep_atoms:
                    ga = gemmi.Atom()
                    ga.name = a["atom_name"]
                    ga.element = _gemmi_element(a["element"])
                    ga.pos = gemmi.Position(float(a["coord"][0]), float(a["coord"][1]), float(a["coord"][2]))
                    ga.occ = 1.0
                    ga.b_iso = 20.0
                    res_l.add_atom(ga)
                ch_l.add_residue(res_l)
                model.add_chain(ch_l)

                ent_l = gemmi.Entity(str(next_entity_id))
                next_entity_id += 1
                ent_l.entity_type = gemmi.EntityType.NonPolymer
                ent_l.subchains = ["L"]
                st.entities.append(ent_l)
                core_dot_str = ""
                if core_dir is not None and chosen_rep_atoms:
                    r_xyz = np.mean(np.array([a["coord"] for a in chosen_rep_atoms], dtype=np.float64), axis=0)
                    rv = r_xyz - anchor_coord
                    rn = float(np.linalg.norm(rv))
                    if rn > 1e-6:
                        core_dot_str = f" | align_cœur={float(np.dot(rv / rn, core_dir)):+.2f}"
                _log.info(
                    "  🔒 [BOLTZGEN 3D LOCK] Fluorophore %s verrouillé avec le site cible | centroïde=%.2f Å | dégagement=%.2f Å%s",
                    lig_code,
                    reporter_anchor_dist or 0.0,
                    reporter_min_clearance or 0.0,
                    core_dot_str,
                )
        except Exception as exc:
            _log.warning("  ⚠ [BOLTZGEN 3D] Verrouillage 3D du fluorophore impossible (%s) → repli SMILES libre.", exc)

    # 5. Ajouter la chaîne protéique A EN DERNIER (invariance stricte face à `fuse: A`)
    if ch_a is not None:
        model.add_chain(ch_a)
        ent_a = gemmi.Entity(str(next_entity_id))
        next_entity_id += 1
        ent_a.entity_type = gemmi.EntityType.Polymer
        ent_a.polymer_type = gemmi.PolymerType.PeptideL
        ent_a.subchains = ["A"]
        ent_a.full_sequence = full_seq_a
        st.entities.append(ent_a)

    st.add_model(model)
    out_cif.parent.mkdir(parents=True, exist_ok=True)
    st.make_mmcif_document().write_file(str(out_cif))

    return {
        "cif_path": out_cif,
        "has_protein": bool(prot_res),
        "metal_chains": metal_chain_ids,
        "target_ligand_chain": target_ligand_chain,
        "reporter_chain": reporter_chain,
        "auth_to_label_seq": auth_to_label_seq,
        "reporter_anchor_dist": reporter_anchor_dist,
        "reporter_min_clearance": reporter_min_clearance,
    }


def _pdb_to_clean_motif_cif(target_pdb: Path, out_cif: Path) -> tuple[Path, list[str]]:
    """
    Wrapper rétrocompatible exportant le motif protéique (chaîne ``A``) et les ions
    métalliques (chaînes ``M``, ``N``, ...) vers un mmCIF propre pour BoltzGen.
    """
    info = _write_boltzgen_locked_cif(target_pdb, out_cif, mode="metal_site")
    return info["cif_path"], info["metal_chains"]


def _parse_contigs_for_boltzgen_3d(
    contigs_str: str,
    n_motif_res: int,
    backbone_len: tuple[int, int],
) -> tuple[list[dict[str, Any]], str | None]:
    """
    Convertit une chaîne de contigs (ex. ``33-41,A1-12,60-77`` ou ``34-39,A1-3,8-14,A4-4,55-68``)
    en :
      1. ``design_insertions`` BoltzGen (segment N-ter avant résidu 1 + boucles internes avant chaque bloc) ;
      2. ``c_ter_seq`` (plage C-terminale ``lo..hi`` à fusionner via ``fuse: A`` après le motif).
    """
    lo_tot, hi_tot = backbone_len
    tokens = [t for t in re.split(r"[,/\s]+", (contigs_str or "").strip("[]'\" ")) if t and t != "0"]
    if not tokens or "/0" in (contigs_str or ""):
        rem_lo = max(12, lo_tot - n_motif_res)
        rem_hi = max(rem_lo + 6, hi_tot - n_motif_res)
        n_lo = max(6, int(round(rem_lo * 0.35)))
        n_hi = max(n_lo + 4, int(round(rem_hi * 0.35)))
        c_lo = max(10, rem_lo - n_lo)
        c_hi = max(c_lo + 6, rem_hi - n_hi)
        return (
            [{"insertion": {"id": "A", "res_index": 1, "num_residues": f"{n_lo}..{n_hi}"}}],
            f"{c_lo}..{c_hi}",
        )

    insertions: list[dict[str, Any]] = []
    pending_range: str | None = None
    seen_motif = False

    for tok in tokens:
        m_motif = re.fullmatch(r"[A-Za-z](\d+)(?:-(\d+))?", tok)
        if m_motif:
            blk_start = int(m_motif.group(1))
            if pending_range is not None:
                insertions.append(
                    {"insertion": {"id": "A", "res_index": blk_start, "num_residues": pending_range}}
                )
                pending_range = None
            seen_motif = True
            continue
        m_range = re.fullmatch(r"(\d+)(?:-(\d+))?", tok)
        if m_range:
            r_lo, r_hi = m_range.group(1), m_range.group(2)
            pending_range = f"{r_lo}..{r_hi}" if (r_hi and r_hi != r_lo) else r_lo

    c_ter_seq = pending_range if seen_motif else None
    return insertions, c_ter_seq


def _pdb_to_clean_cif(pdb_path: Path, out_cif: Path) -> Path:
    """Convertit un PDB en mmCIF complet (avec _entity_poly_seq) pour les cibles file: de BoltzGen."""
    try:
        import gemmi
        st = gemmi.read_pdb(str(pdb_path))
        st.setup_entities()
        for ent in st.entities:
            if ent.entity_type == gemmi.EntityType.Polymer and not ent.full_sequence:
                for ch in st[0]:
                    poly = ch.get_polymer()
                    if poly and poly.subchain_id() in ent.subchains:
                        ent.full_sequence = [r.name for r in poly]
                        break
        st.assign_label_seq_id()
        out_cif.parent.mkdir(parents=True, exist_ok=True)
        st.make_mmcif_document().write_file(str(out_cif))
        return out_cif
    except Exception:
        return pdb_path


def build_boltzgen_yaml(
    target_pdb: Path,
    ligand_file: Path,
    backbone_len: tuple[int, int],
    output_yaml: Path,
    cfg: dict[str, Any] | None = None,
    logger: logging.Logger | None = None,
) -> tuple[Path, str]:
    """
    Construit un fichier de spécification YAML officiel **BoltzGen 0.3+** couvrant
    l'ensemble des modes OptoBind (``metal_site``, ``ligand_pocket``, ``protein_binder``)
    ainsi que le **Mode Biosenseur** multi-ligands + métaux.

    Returns
    -------
    tuple[Path, str]
        ``(yaml_path, protocol_name)`` où ``protocol_name`` vaut ``protein-small_molecule``
        ou ``protein-anything``.
    """
    from optobind_ai.modules.validation import _sdf_to_smiles

    _log = logger or logging.getLogger("optobind")
    meta = extract_biosensor_metadata(target_pdb)
    pdb_summary = _read_target_pdb_summary(target_pdb)
    mode = meta.get("mode") or "metal_site"
    is_biosensor = meta.get("biosensor")
    target_lig_sdf = meta.get("target_ligand_sdf")
    reporter_sdf = meta.get("reporter_sdf")
    raw_embedded = pdb_summary["embedded_contigs"] or extract_embedded_contigs(target_pdb) or ""
    metals = detect_target_metals(target_pdb)

    lo, hi = backbone_len
    explicit_contigs = str((cfg or {}).get("contigs", "") or "").strip()
    if explicit_contigs and explicit_contigs.lower() != "auto":
        embedded_contigs = explicit_contigs
    elif raw_embedded:
        embedded_contigs = rescale_contigs_to_length(raw_embedded, lo, hi)
        if embedded_contigs != raw_embedded:
            _log.info(
                f"  [BoltzGen] Contigs adaptés à la taille du run ({lo}-{hi} AA) : "
                f"{raw_embedded} → {embedded_contigs}"
            )
    else:
        embedded_contigs = ""
    entities: list[dict[str, Any]] = []
    next_id_ord = ord("A")
    use_3d_motif = bool((cfg or {}).get("boltzgen_3d_motif", True))
    lock_fluorophore = bool((cfg or {}).get("boltzgen_lock_fluorophore", True))
    allosteric_dist = float((cfg or {}).get("boltzgen_allosteric_distance", 6.8))
    aa_map = pdb_summary["aa_map"]

    def _next_chain() -> str:
        nonlocal next_id_ord
        ch = chr(next_id_ord)
        next_id_ord += 1
        return ch

    if mode == "protein_binder":
        hotspots = pdb_summary["hotspots"]
        next_id_ord = ord("B")
        binder_id = _next_chain()
        entities.append({"protein": {"id": binder_id, "sequence": f"{lo}..{hi}"}})

        rep_src = ligand_file if (ligand_file and ligand_file.is_file()) else reporter_sdf
        rep_smi = _sdf_to_smiles(rep_src, _log) if (is_biosensor is True and rep_src and rep_src.is_file()) else ""

        if is_biosensor is True and lock_fluorophore and rep_smi and target_pdb.is_file():
            locked = _write_boltzgen_locked_cif(
                target_pdb,
                output_yaml.parent / f"{target_pdb.stem}_motif3d.cif",
                mode="protein_binder",
                reporter_smiles=rep_smi,
                reporter_sdf=rep_src,
                hotspots=hotspots,
                allosteric_distance=allosteric_dist,
                logger=_log,
            )
            inc_list: list[dict[str, Any]] = [{"chain": {"id": "A"}}]
            bind_list: list[dict[str, Any]] = []
            if hotspots:
                mapped_hs = [locked["auth_to_label_seq"].get(h, h) for h in hotspots]
                bind_list.append({"chain": {"id": "A", "binding": ",".join(str(h) for h in mapped_hs)}})
            if locked["reporter_chain"]:
                inc_list.append({"chain": {"id": locked["reporter_chain"], "smiles": rep_smi}})
                bind_list.append({"chain": {"id": locked["reporter_chain"], "binding": "all"}})
            file_entry: dict[str, Any] = {
                "path": locked["cif_path"].name,
                "include": inc_list,
                "structure_groups": "all",
            }
            if bind_list:
                file_entry["binding_types"] = bind_list
            entities.append({"file": file_entry})
            if not locked["reporter_chain"]:
                entities.append({"ligand": {"id": _next_chain(), "smiles": rep_smi}})
        else:
            cif_target = _pdb_to_clean_cif(target_pdb, output_yaml.parent / f"{target_pdb.stem}_target.cif")
            file_entry = {
                "path": str(cif_target.resolve()),
                "include": [{"chain": {"id": "A"}}],
            }
            if hotspots:
                file_entry["binding_types"] = [
                    {"chain": {"id": "A", "binding": ",".join(str(h) for h in hotspots)}}
                ]
            entities.append({"file": file_entry})
            if is_biosensor is True and rep_smi:
                entities.append({"ligand": {"id": _next_chain(), "smiles": rep_smi}})
        protocol = "protein-small_molecule" if is_biosensor is True else "protein-anything"

    elif mode == "ligand_pocket":
        tgt_src = target_lig_sdf if (target_lig_sdf and target_lig_sdf.is_file()) else ligand_file
        tgt_smi = meta.get("target_ligand_smiles") or (_sdf_to_smiles(tgt_src, _log) if (tgt_src and tgt_src.is_file()) else "")
        rep_src = (
            ligand_file
            if (is_biosensor is True and ligand_file and ligand_file.is_file() and (not target_lig_sdf or ligand_file.resolve() != target_lig_sdf.resolve()))
            else reporter_sdf
        )
        rep_smi = _sdf_to_smiles(rep_src, _log) if (is_biosensor is True and rep_src and rep_src.is_file()) else ""

        used_3d_pocket = False
        if use_3d_motif and aa_map and tgt_smi and target_pdb.is_file():
            locked = _write_boltzgen_locked_cif(
                target_pdb,
                output_yaml.parent / f"{target_pdb.stem}_motif3d.cif",
                mode="ligand_pocket",
                target_ligand_smiles=tgt_smi,
                target_ligand_sdf=tgt_src,
                reporter_smiles=rep_smi if lock_fluorophore else None,
                reporter_sdf=rep_src if lock_fluorophore else None,
                allosteric_distance=allosteric_dist,
                logger=_log,
            )
            if locked["has_protein"] and locked["target_ligand_chain"]:
                insertions, c_ter_seq = _parse_contigs_for_boltzgen_3d(
                    embedded_contigs, len(aa_map), backbone_len
                )
                inc_list = []
                bind_list = []
                for m_ch in locked["metal_chains"]:
                    inc_list.append({"chain": {"id": m_ch}})
                    bind_list.append({"chain": {"id": m_ch, "binding": "all"}})
                inc_list.append({"chain": {"id": locked["target_ligand_chain"], "smiles": tgt_smi}})
                bind_list.append({"chain": {"id": locked["target_ligand_chain"], "binding": "all"}})
                if locked["reporter_chain"] and rep_smi:
                    inc_list.append({"chain": {"id": locked["reporter_chain"], "smiles": rep_smi}})
                    bind_list.append({"chain": {"id": locked["reporter_chain"], "binding": "all"}})
                # Chaîne A EN DERNIER pour que `fuse: A` ajoute C_TER en fin de tenseur sans décaler M/T/L
                inc_list.append({"chain": {"id": "A"}})

                file_block: dict[str, Any] = {
                    "path": locked["cif_path"].name,
                    "include": inc_list,
                    "structure_groups": "all",
                    "binding_types": bind_list,
                }
                if insertions:
                    file_block["design_insertions"] = insertions
                file_block["reset_res_index"] = [{"chain": {"id": "A"}}]
                entities.append({"file": file_block})

                if c_ter_seq:
                    entities.append({
                        "protein": {
                            "id": "C_TER",
                            "fuse": "A",
                            "sequence": c_ter_seq,
                        }
                    })
                if is_biosensor is True and rep_smi and not locked["reporter_chain"]:
                    entities.append({"ligand": {"id": "L", "smiles": rep_smi}})
                used_3d_pocket = True

        if not used_3d_pocket:
            seq_spec = _contigs_to_boltzgen_sequence(
                embedded_contigs, target_pdb, backbone_len, aa_map=aa_map
            )
            entities.append({"protein": {"id": _next_chain(), "sequence": seq_spec}})
            if tgt_smi:
                entities.append({"ligand": {"id": _next_chain(), "smiles": tgt_smi}})
            if is_biosensor is True and rep_smi:
                entities.append({"ligand": {"id": _next_chain(), "smiles": rep_smi}})
            for m in metals:
                entities.append({"ligand": {"id": _next_chain(), "ccd": m["element"][:3]}})
        protocol = "protein-small_molecule"

    else:
        # Mode metal_site (avec ou sans fluorophore rapporteur) :
        # Verrouillage 3D conjoint natif BoltzGen (file: .cif + structure_groups: "all"
        # + binding_types + design_insertions + fuse: A) figeant ensemble le motif, l'ion
        # métallique ET le fluorophore rapporteur à distance allostérique (paroi partagée) !
        include_reporter = (is_biosensor is True) or (is_biosensor is not False and ligand_file.is_file())
        rep_src = ligand_file if (ligand_file and ligand_file.is_file()) else reporter_sdf
        rep_smi = _sdf_to_smiles(rep_src, _log) if (include_reporter and rep_src and rep_src.is_file()) else ""

        used_3d_metal = False
        if use_3d_motif and aa_map and metals and target_pdb.is_file():
            locked = _write_boltzgen_locked_cif(
                target_pdb,
                output_yaml.parent / f"{target_pdb.stem}_motif3d.cif",
                mode="metal_site",
                reporter_smiles=rep_smi if (include_reporter and lock_fluorophore) else None,
                reporter_sdf=rep_src if (include_reporter and lock_fluorophore) else None,
                allosteric_distance=allosteric_dist,
                logger=_log,
            )
            if locked["has_protein"] and locked["metal_chains"]:
                insertions, c_ter_seq = _parse_contigs_for_boltzgen_3d(
                    embedded_contigs, len(aa_map), backbone_len
                )
                inc_list = []
                bind_list = []
                for m_ch in locked["metal_chains"]:
                    inc_list.append({"chain": {"id": m_ch}})
                    bind_list.append({"chain": {"id": m_ch, "binding": "all"}})
                if locked["reporter_chain"] and rep_smi:
                    inc_list.append({"chain": {"id": locked["reporter_chain"], "smiles": rep_smi}})
                    bind_list.append({"chain": {"id": locked["reporter_chain"], "binding": "all"}})
                # Chaîne A EN DERNIER pour que `fuse: A` ajoute C_TER en fin de tenseur sans décaler M/L
                inc_list.append({"chain": {"id": "A"}})

                file_block = {
                    "path": locked["cif_path"].name,
                    "include": inc_list,
                    "structure_groups": "all",
                }
                if bind_list:
                    file_block["binding_types"] = bind_list
                if insertions:
                    file_block["design_insertions"] = insertions
                file_block["reset_res_index"] = [{"chain": {"id": "A"}}]
                entities.append({"file": file_block})

                if c_ter_seq:
                    entities.append({
                        "protein": {
                            "id": "C_TER",
                            "fuse": "A",
                            "sequence": c_ter_seq,
                        }
                    })

                if include_reporter and rep_smi and not locked["reporter_chain"]:
                    entities.append({"ligand": {"id": "L", "smiles": rep_smi}})
                used_3d_metal = True

        if not used_3d_metal:
            seq_spec = _contigs_to_boltzgen_sequence(
                embedded_contigs, target_pdb, backbone_len, aa_map=aa_map
            )
            entities.append({"protein": {"id": _next_chain(), "sequence": seq_spec}})
            if include_reporter and rep_smi:
                entities.append({"ligand": {"id": _next_chain(), "smiles": rep_smi}})
            for m in metals:
                entities.append({"ligand": {"id": _next_chain(), "ccd": m["element"][:3]}})
        protocol = "protein-small_molecule"

    explicit_proto = str((cfg or {}).get("boltzgen_protocol", "") or "").strip()
    if explicit_proto:
        protocol = explicit_proto

    spec = {"entities": entities}
    output_yaml.parent.mkdir(parents=True, exist_ok=True)
    output_yaml.write_text(yaml.safe_dump(spec, sort_keys=False, allow_unicode=True), encoding="utf-8")
    return output_yaml, protocol


def score_scaffold_pocket_burial(pdb_path: Path) -> dict[str, Any]:
    """
    Évalue universellement en ~2 ms (CPU, pur NumPy) l'enfouissement 3D réel du
    fluorophore / ligand organique dans un squelette diffusé (BoltzGen / RFdiffusion) :
      - ``pocket_burial_score`` (0–100) :
          * **Enceinte 3D** (40 pts) : fraction des 6 axes cardinaux (±X, ±Y, ±Z)
            autour du fluorophore occupés par des atomes protéiques (≤ 8,0 Å) ;
          * **Contacts directs** (35 pts) : résidus protéiques uniques ≤ 4,8 Å (cible ≥ 12) ;
          * **Profondeur cœur** (25 pts) : ratio ``r / Rg`` (≤ 0,50 = plein cœur, ≥ 1,55 = surface) ;
          * **Pénalités universelles** : -15 si distance cible↔fluorophore > 11 Å ou clash < 1,6 Å.
      - Fonctionne de manière agnostique pour **toute cible** (ion, petite molécule,
        protéine) et **tout fluorophore** (DFHO, DFHBI-1T, SDF/SMILES personnalisé).
    """
    import numpy as np
    from optobind_ai.modules.biophysics import ALL_METAL_SYMBOLS

    default: dict[str, Any] = {
        "has_ligand": False,
        "pocket_burial_score": 50.0,
        "contacts": 0,
        "ca_within_8a": 0,
        "enclosure_axes": 0,
        "solid_angle_pct": 0.0,
        "r_over_rg": 9.99,
        "target_lig_dist": None,
        "min_clearance": 9.99,
        "n_clashes": 0,
        "metal_coord": None,
        "rg_over_flory": 1.0,
        "ca_overpack_ratio": 0.0,
        "ala_gly_pct": 0.0,
        "is_collapsed_polyag": False,
        "slit_clamp_score": None,
        "slit_gap_a": None,
        "slit_wall_pos_a": None,
        "slit_wall_neg_a": None,
        "slit_two_sided": False,
    }
    if not pdb_path.is_file():
        return default

    metal_elems = {m.upper() for m in ALL_METAL_SYMBOLS} | {
        "ZN", "MG", "CA", "FE", "MN", "CU", "CO", "NI", "NA", "K", "CD",
    }
    water_names = {"HOH", "WAT", "DOD", "H2O"}

    prot_xyz: list[list[float]] = []
    prot_res_ids: list[tuple[str, int]] = []
    prot_donors_xyz: list[list[float]] = []
    ca_xyz: list[list[float]] = []
    ca_resnames: list[str] = []
    ca_by_chain: dict[str, list[list[float]]] = {}
    metal_xyz: list[list[float]] = []
    org_groups: dict[tuple[str, str, int], list[list[float]]] = {}

    for ln in pdb_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        if not ln.startswith(("ATOM  ", "HETATM")):
            continue
        rec = ln[:6].strip()
        aname = ln[12:16].strip()
        rname = ln[17:20].strip().upper()
        ch = ln[21:22].strip() or "A"
        try:
            rseq = int(ln[22:26].strip())
            x = float(ln[30:38])
            y = float(ln[38:46])
            z = float(ln[46:54])
        except ValueError:
            continue
        elem = (ln[76:78].strip() if len(ln) >= 78 else "").upper()
        if not elem:
            elem = re.sub(r"[^A-Za-z]", "", aname).upper()[:2]
        if elem == "H":
            continue

        if rec == "ATOM":
            prot_xyz.append([x, y, z])
            prot_res_ids.append((ch, rseq))
            if elem in ("N", "O", "S") and aname not in ("N", "C", "CA"):
                prot_donors_xyz.append([x, y, z])
            if aname == "CA":
                ca_xyz.append([x, y, z])
                ca_resnames.append(rname)
                ca_by_chain.setdefault(ch, []).append([x, y, z])
        else:
            if rname in water_names:
                continue
            if elem in metal_elems or rname in metal_elems:
                metal_xyz.append([x, y, z])
            else:
                org_groups.setdefault((ch, rname, rseq), []).append([x, y, z])

    if not prot_xyz or not ca_xyz or not org_groups:
        return default

    prot_arr = np.asarray(prot_xyz, dtype=np.float64)
    ca_arr = np.asarray(ca_xyz, dtype=np.float64)
    prot_com = np.mean(ca_arr, axis=0)
    rg = float(np.sqrt(np.mean(np.sum((ca_arr - prot_com) ** 2, axis=1))))
    rg = max(rg, 1.0)

    # S'il y a 2 ligands organiques (mode ligand_pocket biosenseur : LIG + FLR), on score
    # en priorité le fluorophore (FLR ou dernier groupe), et le 1er sert de cible de référence.
    group_items = list(org_groups.items())
    flr_idx = len(group_items) - 1
    for i, ((_, rn, _), _) in enumerate(group_items):
        if rn in ("FLR", "LIG2"):
            flr_idx = i
            break
    lig_arr = np.asarray(group_items[flr_idx][1], dtype=np.float64)
    lig_com = np.mean(lig_arr, axis=0)

    r_over_rg = float(np.linalg.norm(lig_com - prot_com) / rg)
    dists = np.linalg.norm(lig_arr[:, None, :] - prot_arr[None, :, :], axis=-1)
    min_clearance = float(np.min(dists))
    n_clashes = int(np.sum(dists < 2.2))
    n_severe_clashes = int(np.sum(dists < 1.8))

    # Nombre de résidus protéiques uniques en contact direct (<= 4.8 Å) + densité Cα coquille (<= 8.0 Å)
    atom_min_d = np.min(dists, axis=0)
    contact_res = {prot_res_ids[j] for j, d in enumerate(atom_min_d) if d <= 4.8}
    n_contacts = len(contact_res)
    ca_within_8a = int(np.sum(np.linalg.norm(ca_arr - lig_com, axis=1) <= 8.0))

    # Enceinte 3D : 6 demi-axes (±X, ±Y, ±Z) + angle solide sphérique Fibonacci (64 directions, <= 9.5 Å)
    rel = prot_arr - lig_com
    rel_norm = np.linalg.norm(rel, axis=1)
    near_mask = (rel_norm > 1e-6) & (rel_norm <= 8.0)
    near_unit = rel[near_mask] / rel_norm[near_mask, None]
    axes = np.array([
        [1.0, 0.0, 0.0], [-1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0], [0.0, -1.0, 0.0],
        [0.0, 0.0, 1.0], [0.0, 0.0, -1.0],
    ], dtype=np.float64)
    enclosure_axes = 0
    if len(near_unit) > 0:
        dots = near_unit @ axes.T  # (N_near, 6)
        enclosure_axes = int(np.sum(np.max(dots, axis=0) >= 0.45))

    near_95_mask = (rel_norm > 1e-6) & (rel_norm <= 9.5)
    near_95_unit = rel[near_95_mask] / rel_norm[near_95_mask, None]
    solid_angle_pct = 0.0
    if len(near_95_unit) > 0:
        idx_s = np.arange(64, dtype=np.float64)
        phi_s = np.pi * (3.0 - np.sqrt(5.0))
        ys = 1.0 - (idx_s / 63.0) * 2.0
        rs = np.sqrt(np.maximum(0.0, 1.0 - ys * ys))
        ths = phi_s * idx_s
        sphere_dirs = np.stack([np.cos(ths) * rs, ys, np.sin(ths) * rs], axis=1)
        solid_angle_pct = float(np.mean(np.max(sphere_dirs @ near_95_unit.T, axis=1) >= 0.80) * 100.0)

    # Géométrie « fente plate » (Slit-Pocket Clamp) autour du plan conjugué du fluorophore :
    # Un fluorophore fluorogénique (DFHBI/DFHBI-1T/DFHO) ne reste plan (|twist| ≤ 15°) que si
    # deux parois protéiques opposées le prennent en étau perpendiculairement à son plan moléculaire
    # (écart inter-parois idéal ~6.5–8.8 Å, symétrique sur les deux faces +n et -n).
    slit_clamp_score: float | None = None
    slit_gap_a: float | None = None
    slit_wall_pos_a: float | None = None
    slit_wall_neg_a: float | None = None
    slit_two_sided = False
    if len(lig_arr) >= 6:
        lig_c = lig_arr - lig_com
        _, s_lig, vt_lig = np.linalg.svd(lig_c, full_matrices=False)
        # S'applique aux chromophores plans / semi-plans (pas aux petites molécules globulaires sp3)
        if len(s_lig) >= 3 and s_lig[0] > 1e-6 and (s_lig[2] / s_lig[0]) <= 0.45:
            lig_normal = vt_lig[2]
            lig_inplane = lig_c - np.outer(lig_c @ lig_normal, lig_normal)
            lig_half_span = max(3.2, float(np.max(np.linalg.norm(lig_inplane, axis=1))))
            # Cylindre centré sur le cœur conjugué (exclut la bordure équatoriale |z_perp| < 2.0 Å)
            lat_radius = min(5.0, max(3.6, 0.90 * lig_half_span))

            z_perp = rel @ lig_normal
            inplane_vec = rel - np.outer(z_perp, lig_normal)
            inplane_dist = np.linalg.norm(inplane_vec, axis=1)

            cyl_mask = (inplane_dist <= lat_radius) & (np.abs(z_perp) <= 7.5) & (rel_norm >= 1.8)
            pos_z = z_perp[cyl_mask & (z_perp >= 2.0)]
            neg_z = np.abs(z_perp[cyl_mask & (z_perp <= -2.0)])

            if len(pos_z) > 0:
                slit_wall_pos_a = float(np.percentile(pos_z, 10)) if len(pos_z) >= 4 else float(np.min(pos_z))
            if len(neg_z) > 0:
                slit_wall_neg_a = float(np.percentile(neg_z, 10)) if len(neg_z) >= 4 else float(np.min(neg_z))

            if slit_wall_pos_a is not None and slit_wall_neg_a is not None:
                slit_gap_a = slit_wall_pos_a + slit_wall_neg_a
                n_pos_tight = int(np.sum(pos_z <= 6.2))
                n_neg_tight = int(np.sum(neg_z <= 6.2))
                slit_two_sided = bool(
                    slit_wall_pos_a <= 6.2
                    and slit_wall_neg_a <= 6.2
                    and n_pos_tight >= 2
                    and n_neg_tight >= 2
                )
                # 55 pts : serrage inter-parois (6.2–8.8 Å optimal, 0 pt si >= 13.5 Å ou écrasé < 4.5 Å)
                if slit_gap_a < 4.5:
                    gap_frac = 0.0
                elif slit_gap_a < 6.2:
                    gap_frac = (slit_gap_a - 4.5) / 1.7
                elif slit_gap_a <= 8.8:
                    gap_frac = 1.0
                else:
                    gap_frac = max(0.0, 1.0 - (slit_gap_a - 8.8) / 4.7)
                # 25 pts : symétrie des deux faces (+n vs -n)
                asym = abs(slit_wall_pos_a - slit_wall_neg_a)
                sym_frac = max(0.0, min(1.0, 1.0 - max(0.0, asym - 0.8) / 2.7))
                # 20 pts : densité d'atomes de paroi sur la face la plus faible
                wall_dens = min(1.0, min(n_pos_tight, n_neg_tight) / 4.0)
                slit_clamp_score = round(100.0 * (0.55 * gap_frac + 0.25 * sym_frac + 0.20 * wall_dens), 1)
            else:
                # Une seule face couverte (gouttière / tablette ouverte) -> étau nul
                slit_clamp_score = 0.0

    # Distance cible <-> fluorophore + intégrité coordination métallique (si ion présent)
    target_lig_dist: float | None = None
    metal_coord: int | None = None
    if metal_xyz:
        m_arr = np.asarray(metal_xyz, dtype=np.float64)
        t_com = np.mean(m_arr, axis=0)
        target_lig_dist = float(np.linalg.norm(lig_com - t_com))
        if prot_donors_xyz:
            d_arr = np.asarray(prot_donors_xyz, dtype=np.float64)
            m_dists = np.linalg.norm(m_arr[:, None, :] - d_arr[None, :, :], axis=-1)
            metal_coord = int(np.sum(np.min(m_dists, axis=0) <= 2.85))
        else:
            metal_coord = 0
    elif len(group_items) >= 2:
        other_idx = 0 if flr_idx != 0 else 1
        t_com = np.mean(np.asarray(group_items[other_idx][1], dtype=np.float64), axis=0)
        target_lig_dist = float(np.linalg.norm(lig_com - t_com))

    # Détection des artefacts BoltzGen hyper-compressés (boules poly-Ala/Gly : Rg << Flory,
    # hélices écrasées à < 5 Å, > 42% ALA+GLY) qui trichent sur l'angle solide 3D mais forcent
    # LigandMPNN à générer des homopolymères AAAAAAAA / GGGGGG.
    n_ca = len(ca_arr)
    flory_rg = 2.2 * (max(n_ca, 10) ** 0.38)
    rg_over_flory = float(rg / flory_rg)
    ca_overpack_ratio = 0.0
    if n_ca >= 30:
        ca_dmat = np.linalg.norm(ca_arr[:, None, :] - ca_arr[None, :, :], axis=-1)
        idx_ca = np.arange(n_ca)
        nonseq_mask = np.abs(idx_ca[:, None] - idx_ca[None, :]) >= 4
        n_tight_pairs = int(np.sum(ca_dmat[nonseq_mask] < 5.0)) // 2
        ca_overpack_ratio = float(n_tight_pairs / max(1, n_ca))
    # Ne compter ALA+GLY que sur des protéines réelles (>= 50 AA) ayant un alphabet varié ou généré par BoltzGen
    # (évite de pénaliser les petits squelettes synthétiques poly-ALA de tests unitaires < 60 AA)
    ala_gly_pct = float(
        100.0 * sum(1 for rn in ca_resnames if rn in ("ALA", "GLY")) / max(1, len(ca_resnames))
    )
    is_collapsed_polyag = bool(
        n_ca >= 60
        and (
            rg_over_flory < 0.86
            or ca_overpack_ratio > 0.28
            or ala_gly_pct > 42.0
        )
    )

    # Continuité du squelette Cα par chaîne (évite faux positifs multi-chaînes protein_binder)
    max_ca_step = 3.8
    for pts in ca_by_chain.values():
        if len(pts) >= 2:
            arr_c = np.asarray(pts, dtype=np.float64)
            step = float(np.max(np.linalg.norm(np.diff(arr_c, axis=0), axis=1)))
            if step > max_ca_step:
                max_ca_step = step

    encl_pts = 35.0 * (enclosure_axes / 6.0)
    contact_pts = 30.0 * min(n_contacts / 14.0, 1.0)
    shell_pts = 15.0 * min(ca_within_8a / 12.0, 1.0)
    depth_pts = 20.0 * max(0.0, min(1.0, (1.55 - r_over_rg) / 1.05))
    score = encl_pts + contact_pts + shell_pts + depth_pts

    # Pénalités strictes universelles anti-effondrement & anti-ligand posé en surface / gouttière ouverte :
    # 0. Fluorophore exposé en surface externe ou poche demi-ouverte (cible : Cα <= 8 Å >= 9, enceinte 6/6, angle solide >= 85%)
    if ca_within_8a < 6:
        score -= 28.0
    elif ca_within_8a < 9:
        score -= 12.0
    if enclosure_axes < 4:
        score -= 22.0
    elif enclosure_axes < 6:
        score -= 8.0
    if solid_angle_pct < 78.0:
        score -= 16.0
    elif solid_angle_pct < 88.0:
        score -= 8.0
    if r_over_rg > 0.85:
        score -= 12.0
    # 1. Clashs protéine↔ligand (< 2.2 Å) : un squelette qui écrase le fluorophore s'effondre en Chai-1
    if n_clashes > 0:
        score -= (8.0 * n_clashes + 15.0 * n_severe_clashes)
    # 2. Site métallique cassé dans le squelette diffusé
    if metal_coord is not None:
        if metal_coord < 2:
            score -= 30.0
        elif metal_coord == 2:
            score -= 12.0
    # 3. Distance cible↔fluorophore excessive ou rupture Cα
    if target_lig_dist is not None and target_lig_dist > 11.0:
        score -= 15.0
    if max_ca_step > 4.2:
        score -= 20.0
    if is_collapsed_polyag:
        score -= 45.0
    # 4. Géométrie « fente plate » (Slit-Pocket Clamp) : favorise les poches aplaties verrouillant
    #    les deux faces du fluorophore plan contre les cavités sphériques lâches où il se tord.
    if slit_clamp_score is not None:
        if slit_two_sided and slit_clamp_score >= 60.0:
            score += min(8.0, 8.0 * (slit_clamp_score - 55.0) / 45.0)
        elif not slit_two_sided:
            score -= 10.0
        elif slit_clamp_score < 35.0:
            score -= 6.0

    return {
        "has_ligand": True,
        "pocket_burial_score": round(max(0.0, min(100.0, score)), 1),
        "contacts": n_contacts,
        "ca_within_8a": ca_within_8a,
        "enclosure_axes": enclosure_axes,
        "solid_angle_pct": round(solid_angle_pct, 1),
        "r_over_rg": round(r_over_rg, 2),
        "target_lig_dist": round(target_lig_dist, 2) if target_lig_dist is not None else None,
        "min_clearance": round(min_clearance, 2),
        "n_clashes": n_clashes,
        "metal_coord": metal_coord,
        "rg_over_flory": round(rg_over_flory, 2),
        "ca_overpack_ratio": round(ca_overpack_ratio, 2),
        "ala_gly_pct": round(ala_gly_pct, 1),
        "is_collapsed_polyag": is_collapsed_polyag,
        "slit_clamp_score": slit_clamp_score,
        "slit_gap_a": round(slit_gap_a, 2) if slit_gap_a is not None else None,
        "slit_wall_pos_a": round(slit_wall_pos_a, 2) if slit_wall_pos_a is not None else None,
        "slit_wall_neg_a": round(slit_wall_neg_a, 2) if slit_wall_neg_a is not None else None,
        "slit_two_sided": slit_two_sided,
    }


def _resolve_safe_boltzgen_cache(cfg: dict[str, Any], logger: logging.Logger) -> str | None:
    """
    Résout un répertoire de cache **POSIX fiable** pour BoltzGen / HuggingFace Hub.

    Google Drive FUSE (`/content/drive/...`) ne supporte pas les liens symboliques POSIX
    utilisés par `huggingface_hub` (`snapshots/.../mols.zip -> ../../blobs/...`), ce qui
    corrompt `mols.zip` (`zipfile.BadZipFile`) d'une session Colab à l'autre.
    Sur Colab, force donc un cache SSD local POSIX (`/content/boltzgen_cache`) et purge
    automatiquement tout fichier `.zip` corrompu avant le lancement.
    """
    import zipfile

    raw_cache = str(cfg.get("boltzgen_cache") or os.environ.get("BOLTZGEN_CACHE") or "").strip()
    is_colab = Path("/content").is_dir()

    if raw_cache and "/content/drive" in raw_cache.replace("\\", "/"):
        logger.info(
            "  ▸ [BOLTZGEN CACHE] Google Drive FUSE incompatible avec les symlinks HF Hub → bascule SSD POSIX /content/boltzgen_cache"
        )
        raw_cache = "/content/boltzgen_cache"
    elif not raw_cache and is_colab:
        raw_cache = "/content/boltzgen_cache"

    if not raw_cache:
        return None

    cache_path = Path(raw_cache)
    cache_path.mkdir(parents=True, exist_ok=True)

    # Auto-réparation : supprimer tout .zip corrompu (ex. mols.zip tronqué ou symlink cassé)
    try:
        for z_file in list(cache_path.rglob("*.zip")):
            try:
                if (z_file.is_symlink() and not z_file.exists()) or (z_file.is_file() and not zipfile.is_zipfile(z_file)):
                    logger.warning("  ⚠ [BOLTZGEN CACHE] Archive corrompue détectée et purgée : %s", z_file.name)
                    z_file.unlink(missing_ok=True)
            except Exception:
                pass
    except Exception:
        pass

    return str(cache_path)


def detect_gpu_vram_gb() -> tuple[float, float, str]:
    """
    Interroge dynamiquement la VRAM GPU réelle disponible ``(free_gb, total_gb, gpu_name)``
    via PyTorch CUDA (``mem_get_info``) avec repli ``nvidia-smi``.
    Retourne ``(0.0, 0.0, "CPU")`` si aucun GPU CUDA n'est détecté.
    """
    try:
        import torch
        if torch.cuda.is_available():
            free_b, total_b = torch.cuda.mem_get_info(0)
            name = torch.cuda.get_device_name(0)
            return round(free_b / (1024**3), 2), round(total_b / (1024**3), 2), str(name)
    except Exception:
        pass
    try:
        smi = shutil.which("nvidia-smi")
        if smi:
            out = subprocess.check_output(
                [smi, "--query-gpu=memory.free,memory.total,name", "--format=csv,noheader,nounits"],
                text=True,
                timeout=4,
                stderr=subprocess.DEVNULL,
            ).strip()
            if out:
                parts = [p.strip() for p in out.splitlines()[0].split(",")]
                if len(parts) >= 2:
                    free_gb = round(float(parts[0]) / 1024.0, 2)
                    total_gb = round(float(parts[1]) / 1024.0, 2)
                    name = parts[2] if len(parts) >= 3 else "NVIDIA GPU"
                    return free_gb, total_gb, name
    except Exception:
        pass
    return 0.0, 0.0, "CPU"


def detect_optimal_boltzgen_parallelism(
    num_designs: int,
    max_seq_len: int,
    *,
    min_seq_len: int = 0,
    use_cuda: bool = True,
    cfg: dict[str, Any] | None = None,
    free_vram_gb_override: float | None = None,
    total_vram_gb_override: float | None = None,
) -> tuple[int, int]:
    """
    Calcule automatiquement ``(n_workers, diffusion_batch_size)`` pour **BoltzGen**
    en fonction de la VRAM GPU libre réelle, de la longueur de protéine et du nombre
    de designs demandés (compatibilité universelle T4 / L4 / A100-40 / A100-80 / H100) :

      - **T4 (~15 Go)**          : 1 worker, batch = 2 (~1,5×, 0 OOM)
      - **L4 (~22 Go)**          : 2 workers, batch = 2 (~2–2,5×, 0 OOM)
      - **A100 40 Go (~39 Go)**  : 4 workers, batch = 2–3 (~3,5×, diversité longueurs préservée)
      - **A100 80 Go / H100**    : 4–6 workers, batch = 4 (~4,5–5×)

    Garde-fous intégrés :
      - Réduction automatique pour les grandes protéines (`> 250 AA` et `> 400 AA`),
      - Préservation de la diversité des longueurs aléatoires (`lo..hi`) en gardant un
        `diffusion_batch_size` modéré (au lieu de tout regrouper sur 1 seul tirage de longueur),
      - Surcharges manuelles possibles via `boltzgen_workers` et `boltzgen_diffusion_batch_size`.
    """
    import math as _math

    n_des = max(1, int(num_designs))
    if not use_cuda:
        return 1, 1

    cfg_d = cfg or {}
    exp_w = cfg_d.get("boltzgen_workers")
    exp_b = cfg_d.get("boltzgen_diffusion_batch_size")

    def _parse_pos_int(val: Any) -> int | None:
        if val is None or str(val).strip().lower() in ("", "0", "auto", "none"):
            return None
        try:
            iv = int(val)
            return iv if iv > 0 else None
        except (TypeError, ValueError):
            return None

    manual_w = _parse_pos_int(exp_w)
    manual_b = _parse_pos_int(exp_b)

    if free_vram_gb_override is not None or total_vram_gb_override is not None:
        free_gb = float(free_vram_gb_override or 0.0)
        total_gb = float(total_vram_gb_override or free_gb)
    else:
        free_gb, total_gb, _ = detect_gpu_vram_gb()

    avail_gb = free_gb if free_gb > 0.0 else total_gb
    if avail_gb <= 0.0 and manual_w is None and manual_b is None:
        return 1, 1

    # 1. Palier VRAM de base (1 worker BoltzGen design ≈ 3–5 Go selon batch_size et longueur)
    if avail_gb >= 65.0:        # A100 80 Go / H100 80 Go
        if n_des >= 60 and max_seq_len <= 220:
            auto_w = 8          # 8w × b=4 ≈ 34–42 Go / 80 Go (~×1,8–2 plus rapide sur 60 designs 155–190 AA)
            auto_b = 4
        elif n_des >= 24 and max_seq_len <= 220:
            auto_w = 6          # 6w × b=4 ≈ 26–32 Go / 80 Go (inclut 155–190 AA)
            auto_b = 4
        else:
            auto_w = 4
            auto_b = 4 if n_des >= 16 else 3
    elif avail_gb >= 34.0:      # A100 40 Go (4 workers × batch=3 évite 2m07s contention startup de 6w)
        auto_w = 4
        auto_b = 3 if n_des >= 20 else 2
    elif avail_gb >= 19.0:      # L4 22.5–24 Go
        auto_w = 2
        auto_b = 2
    elif avail_gb >= 12.0:      # T4 15–16 Go
        auto_w = 1
        auto_b = 2
    else:                       # Petit GPU < 12 Go
        auto_w = 1
        auto_b = 1

    # 2. Garde-fou longueur de protéine (attention quadratique + activations diffusion)
    if max_seq_len > 400:
        auto_w = max(1, auto_w // 2)
        auto_b = 1
    elif max_seq_len > 250:
        auto_w = max(1, auto_w // 2)
        auto_b = min(auto_b, 2)

    workers = manual_w if manual_w is not None else auto_w
    batch = manual_b if manual_b is not None else auto_b

    # 3. Borner workers par le nombre de designs (au moins 2 designs/worker si n_des >= 2)
    max_useful_w = max(1, n_des // 2) if n_des >= 2 else 1
    workers = max(1, min(workers, max_useful_w))

    per_worker = max(1, int(_math.ceil(n_des / workers)))
    if manual_b is None:
        # Si plage de longueurs variable, préserver au moins ~2 tirages de longueurs par worker
        if max_seq_len > min_seq_len > 0 and per_worker >= 4:
            batch = min(batch, max(2, per_worker // 2))
        batch = max(1, min(batch, per_worker))
    else:
        batch = max(1, min(batch, per_worker))

    return workers, batch


def run_boltzgen(
    target_pdb: Path,
    ligand_file: Path,
    output_dir: Path,
    n_variants: int,
    backbone_len: tuple[int, int],
    run_id: str,
    cfg: dict[str, Any],
    logger: logging.Logger,
) -> list[Scaffold]:
    """
    Exécute **BoltzGen** (diffusion tout-atome conjointe + BoltzIF/SolubleMPNN)
    avec **auto-scaling VRAM multi-GPU (T4 / L4 / A100-40 / A100-80 / H100)**,
    parallélisme multi-workers, ``--diffusion_batch_size`` adaptatif et **repli
    automatique anti-OOM**, puis convertit les structures produites en objets
    ``Scaffold`` PDB standardisés.
    """
    import queue as _queue
    import threading as _threading
    import time as _time

    bg_bin = find_boltzgen_bin(cfg)
    if not bg_bin:
        raise FileNotFoundError(
            "Exécutable 'boltzgen' introuvable. Installez BoltzGen dans un environnement Python >= 3.11 via :\n"
            "  bash scripts/install_nextgen_generators.sh --boltzgen\n"
            "ou définissez OPTOBIND_BOLTZGEN_BIN=/chemin/vers/boltzgen"
        )

    work_dir = output_dir / "_boltzgen"
    work_dir.mkdir(parents=True, exist_ok=True)
    spec_yaml, protocol = build_boltzgen_yaml(
        target_pdb=target_pdb,
        ligand_file=ligand_file,
        backbone_len=backbone_len,
        output_yaml=work_dir / f"{run_id}_boltzgen_spec.yaml",
        cfg=cfg,
        logger=logger,
    )

    steps = cfg.get("boltzgen_steps") or ["design", "inverse_folding"]
    if isinstance(steps, str):
        steps = [s.strip() for s in steps.split() if s.strip()]
    else:
        steps = list(steps)

    # Quand un ligand personnalisé (smiles:) est verrouillé en 3D dans file: (LIG1/LIG2),
    # Step 1 (design) diffuse parfaitement le complexe tout-atome, mais Step 2 (BoltzIF
    # FromGeneratedDataModule) cherche LIG1 dans mols.zip et échoue. On saute inverse_folding
    # interne car notre Module 2 (LigandMPNN avec omit_aa="C" + fix_motif) prend le relais !
    parsed_spec: dict[str, Any] = {}
    try:
        parsed_spec = yaml.safe_load(spec_yaml.read_text(encoding="utf-8")) or {}
        has_file_smiles_lig = any(
            isinstance(ent.get("file", {}).get("include"), list)
            and any("smiles" in (c.get("chain") or {}) for c in ent["file"]["include"])
            for ent in parsed_spec.get("entities", [])
            if isinstance(ent, dict)
        )
    except Exception:
        has_file_smiles_lig = False
    if has_file_smiles_lig and "inverse_folding" in steps:
        steps = [s for s in steps if s != "inverse_folding"] or ["design"]
        logger.info(
            "  ▸ [BOLTZGEN 3D LOCK] Ligand personnalisé verrouillé dans file: → étape 'design' seule (LigandMPNN dédié en Module 2)."
        )

    has_organic_lig = has_file_smiles_lig
    if not has_organic_lig:
        try:
            for ent in (parsed_spec.get("entities") or []):
                if isinstance(ent, dict) and "ligand" in ent and isinstance(ent["ligand"], dict) and ent["ligand"].get("smiles"):
                    has_organic_lig = True
                    break
        except Exception:
            pass

    oversample_factor = float(
        cfg.get(
            "boltzgen_oversample_factor",
            (cfg.get("generator") or {}).get("boltzgen_oversample_factor", 2.0),
        )
    )
    if has_organic_lig and oversample_factor > 1.0 and n_variants >= 2:
        max_bg_designs = max(n_variants, int(cfg.get("boltzgen_max_designs", 96)))
        num_designs = min(max_bg_designs, max(n_variants, int(round(n_variants * oversample_factor))))
        logger.info(
            "  🎯 [BOLTZGEN POCKET FILTER] Sur-échantillonnage adaptatif : %d designs diffusés → sélection CPU Top-%d cavités enfouies sans clash",
            num_designs, n_variants,
        )
    else:
        num_designs = n_variants

    cache_dir = _resolve_safe_boltzgen_cache(cfg, logger)

    use_cuda = bool(cfg.get("use_cuda", True))
    free_vram, total_vram, gpu_name = detect_gpu_vram_gb() if use_cuda else (0.0, 0.0, "CPU")
    n_bg_workers, diff_batch_size = detect_optimal_boltzgen_parallelism(
        num_designs=num_designs,
        max_seq_len=int(backbone_len[1]),
        min_seq_len=int(backbone_len[0]),
        use_cuda=use_cuda,
        cfg=cfg,
        free_vram_gb_override=free_vram if use_cuda else 0.0,
        total_vram_gb_override=total_vram if use_cuda else 0.0,
    )

    base_env = os.environ.copy()
    base_env["MPLBACKEND"] = "Agg"
    base_env["PYTHONWARNINGS"] = "ignore"
    base_env["TORCH_ALLOW_TF32_CUBLAS_OVERRIDE"] = "1"
    base_env["NVIDIA_TF32_OVERRIDE"] = "1"
    base_env.setdefault("TRITON_DEFAULT_FP_FUSION", "1")
    base_env.setdefault("PYTORCH_ALLOC_CONF", "expandable_segments:True")
    base_env.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
    threads_per_w = max(1, min(8, (os.cpu_count() or 4) // max(1, n_bg_workers)))
    base_env["OMP_NUM_THREADS"] = str(threads_per_w)
    base_env["MKL_NUM_THREADS"] = str(threads_per_w)
    if cache_dir:
        base_env["BOLTZGEN_CACHE"] = str(cache_dir)
        base_env["HF_HOME"] = str(cache_dir)

    def _collect_structs_in(root_dir: Path) -> list[Path]:
        found: list[Path] = []
        for sub in ("final_ranked_designs", "intermediate_designs_inverse_folded", "intermediate_designs"):
            sub_dir = root_dir / sub
            if sub_dir.is_dir():
                cands = sorted(list(sub_dir.rglob("*.cif")) + list(sub_dir.rglob("*.pdb")))
                if cands:
                    found = cands
                    break
        if not found and root_dir.is_dir():
            found = sorted(
                p for p in (list(root_dir.rglob("*.cif")) + list(root_dir.rglob("*.pdb")))
                if "_target.cif" not in p.name and "_motif3d." not in p.name
            )
        return found

    def _is_oom(lines: list[str], retcode: int) -> bool:
        if retcode in (-9, 137):
            return True
        joined = "\n".join(lines[-40:]).lower()
        return any(
            tok in joined
            for tok in (
                "out of memory",
                "cuda out of memory",
                "cublas_status_alloc_failed",
                "cuda error: out of memory",
                "torch.outofmemoryerror",
                "cannot allocate memory",
            )
        )

    def _has_unknown_batch_flag(lines: list[str]) -> bool:
        joined = "\n".join(lines[-30:]).lower()
        return "unrecognized arguments" in joined and "diffusion_batch_size" in joined

    avoid_aa = str(
        cfg.get(
            "inverse_fold_avoid",
            (cfg.get("proteinmpnn") or {}).get("omit_aa", "C"),
        )
        or ""
    ).strip().upper()

    def _build_cmd(out_p: Path, count: int, bsize: int | None) -> list[str]:
        c = [
            bg_bin, "run", str(spec_yaml.resolve()),
            "--output", str(out_p.resolve()),
            "--protocol", protocol,
            "--num_designs", str(count),
            "--budget", str(count),
            "--devices", "1",
            "--steps", *steps,
        ]
        if avoid_aa and "inverse_folding" in steps:
            c += ["--inverse_fold_avoid", avoid_aa]
        if bsize is not None and bsize >= 1:
            c += ["--diffusion_batch_size", str(bsize)]
        if cache_dir:
            c += ["--cache", str(cache_dir)]
        return c

    def _run_batch(
        shard_counts: list[int],
        bsize: int | None,
        out_prefix: str,
    ) -> tuple[list[Path], bool, bool, list[str], int]:
        """Exécute 1 ou N workers BoltzGen en parallèle et collecte toutes leurs structures."""
        k = len(shard_counts)
        worker_dirs: list[Path] = []
        procs: list[subprocess.Popen] = []
        log_q: _queue.Queue = _queue.Queue()
        all_lines: list[str] = []
        worker_lines: dict[int, list[str]] = {i: [] for i in range(k)}

        def _reader(w_i: int, p_obj: subprocess.Popen) -> None:
            if p_obj.stdout:
                for ln in iter(p_obj.stdout.readline, ""):
                    log_q.put((w_i, ln))
                p_obj.stdout.close()
            log_q.put((w_i, None))

        for i, cnt in enumerate(shard_counts):
            w_dir = work_dir if (k == 1 and out_prefix == "single") else (work_dir / f"{out_prefix}_w{i:02d}")
            if w_dir != work_dir and w_dir.exists():
                shutil.rmtree(w_dir, ignore_errors=True)
            w_dir.mkdir(parents=True, exist_ok=True)
            worker_dirs.append(w_dir)
            cmd_i = _build_cmd(w_dir, cnt, bsize)
            logger.debug("  [BOLTZGEN CMD W%d/%d] %s", i + 1, k, " ".join(cmd_i))
            env_i = dict(base_env)
            env_i["PYTHONHASHSEED"] = str(int(cfg.get("seed", 42)) + 97 * i)
            p_i = subprocess.Popen(
                cmd_i,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
                env=env_i,
            )
            procs.append(p_i)
            _threading.Thread(target=_reader, args=(i, p_i), daemon=True).start()
            if k > 1 and i + 1 < k:
                _time.sleep(0.35)  # Échelonne l'init CUDA & les graines RNG

        alive = k
        while alive > 0:
            w_i, raw_ln = log_q.get()
            if raw_ln is None:
                alive -= 1
                continue
            worker_lines[w_i].append(raw_ln)
            all_lines.append(raw_ln)
            clean = raw_ln.strip()
            if clean and any(tok in clean.lower() for tok in ("design", "step", "saved", "fold", "error", "finish", "memory")):
                tag = f"BoltzGen W{w_i + 1}/{k}" if k > 1 else "BoltzGen"
                logger.info("     [%s] %s", tag, clean[:140])

        rets = [p.wait() for p in procs]
        collected: list[Path] = []
        any_oom = False
        unknown_bflag = False
        for i, (w_dir, rc) in enumerate(zip(worker_dirs, rets)):
            if rc != 0:
                if _is_oom(worker_lines[i], rc):
                    any_oom = True
                if _has_unknown_batch_flag(worker_lines[i]):
                    unknown_bflag = True
            collected.extend(_collect_structs_in(w_dir))

        worst_ret = 0 if all(r == 0 for r in rets) else next((r for r in rets if r != 0), 1)
        return collected, any_oom, unknown_bflag, all_lines, worst_ret

    # Répartir num_designs de manière équilibrée sur n_bg_workers
    base_q, rem = divmod(num_designs, n_bg_workers)
    shards = [base_q + (1 if i < rem else 0) for i in range(n_bg_workers)]

    gpu_tag = f"{gpu_name} ({free_vram:.1f}/{total_vram:.1f} Go VRAM)" if total_vram > 0 else "CPU"
    logger.info(
        "  ⚡ [BOLTZGEN] Diffusion tout-atome | protocol=%s | steps=%s | %d worker(s) × batch=%d | %s",
        protocol, ",".join(steps), n_bg_workers, diff_batch_size, gpu_tag,
    )

    struct_files, any_oom, unknown_bflag, out_lines, ret = _run_batch(
        shards,
        bsize=diff_batch_size,
        out_prefix="single" if n_bg_workers == 1 else "bg_par",
    )

    # Rétrocompatibilité CLI si une ancienne version de boltzgen n'accepte pas --diffusion_batch_size
    if unknown_bflag and not struct_files:
        logger.warning("  ⚠ [BOLTZGEN] Option --diffusion_batch_size non reconnue → relance sans ce flag.")
        struct_files, any_oom, _, out_lines, ret = _run_batch(
            shards,
            bsize=None,
            out_prefix="single" if n_bg_workers == 1 else "bg_compat",
        )

    # Garde-fou anti-OOM automatique : si un worker a manqué de VRAM (ou si des designs manquent
    # avec parallélisme/batch > 1), relancer proprement en mode sûr (1 worker, batch=1).
    if (any_oom or (len(struct_files) < n_variants and (n_bg_workers > 1 or diff_batch_size > 1))):
        missing = max(n_variants - len(struct_files), num_designs - len(struct_files))
        if missing > 0:
            logger.warning(
                "  ⚠ [BOLTZGEN ANTI-OOM] %s (%d/%d structures récupérées) → repli automatique sûr (1 worker, batch=1) pour %d design(s)...",
                "Mémoire GPU saturée" if any_oom else "Batch parallèle incomplet",
                len(struct_files),
                num_designs,
                missing,
            )
            fb_files, _, _, fb_lines, fb_ret = _run_batch(
                [missing],
                bsize=1,
                out_prefix="oom_fallback",
            )
            struct_files.extend(fb_files)
            out_lines.extend(fb_lines)
            if fb_ret == 0 and len(struct_files) >= n_variants:
                ret = 0

    if ret != 0:
        if struct_files:
            logger.warning(
                "  ⚠ [BoltzGen] Code retour %d sur une étape secondaire, mais %d structure(s) diffusée(s) valide(s) récupérée(s) → poursuite avec LigandMPNN !",
                ret,
                len(struct_files),
            )
        else:
            tail = "".join(out_lines[-30:])
            logger.error("[BoltzGen] Échec (code=%d) :\n%s", ret, textwrap.indent(tail, "    "))
            raise RuntimeError(f"BoltzGen a échoué (code={ret}).")

    candidate_files = struct_files[:num_designs]
    has_designed = any(
        ("inverse_folded" in str(p) or "final_ranked_designs" in str(p))
        for p in candidate_files
    )

    def _cif_to_clean_pdb(src_cif: Path, dst_pdb: Path) -> None:
        """
        Parseur streaming pur-Python de la table ``_atom_site.`` d'un fichier mmCIF
        BoltzGen → PDB strict colonnes 1–80.

        Contrairement à ``gemmi.cif.read_file()``, il s'arrête dès la fin de la boucle
        ``_atom_site.`` et reste donc **100 % immunisé** contre les boucles secondaires
        malformées écrites par BoltzGen (ex. ``_ma_qa_metric_local.*`` en fin de fichier
        avec un nombre de colonnes décalé), tout en normalisant ``UNK→GLY``, ``LIG1→LIG``,
        ``LIG2→FLR`` et ``auth_seq_id='?'``.
        """
        import shlex

        col_idx: dict[str, int] = {}
        rows: list[list[str]] = []
        in_loop = False
        reading_headers = False
        reading_atom_rows = False

        with src_cif.open("r", encoding="utf-8", errors="ignore") as fh:
            for raw_line in fh:
                s = raw_line.strip()
                if not s or s.startswith("#"):
                    if reading_atom_rows and rows:
                        break
                    in_loop = False
                    reading_headers = False
                    continue
                if s == "loop_":
                    if reading_atom_rows and rows:
                        break
                    in_loop = True
                    reading_headers = True
                    col_idx = {}
                    continue
                if s.startswith("_"):
                    if reading_atom_rows and rows:
                        break
                    if in_loop and reading_headers:
                        col_name = s.split()[0]
                        if col_name.startswith("_atom_site."):
                            col_idx[col_name] = len(col_idx)
                        else:
                            # Une autre boucle non _atom_site
                            in_loop = False
                            reading_headers = False
                            col_idx = {}
                    continue
                # Ligne de données
                if in_loop and col_idx:
                    reading_headers = False
                    reading_atom_rows = True
                    try:
                        toks = shlex.split(s)
                    except ValueError:
                        toks = s.split()
                    if len(toks) >= len(col_idx):
                        rows.append(toks)

        if not rows or "_atom_site.Cartn_x" not in col_idx:
            import gemmi
            st = gemmi.read_structure(str(src_cif))
            st.write_minimal_pdb(str(dst_pdb))
            return

        i_grp = col_idx.get("_atom_site.group_PDB", 0)
        i_aname = col_idx.get("_atom_site.label_atom_id", col_idx.get("_atom_site.auth_atom_id", 1))
        i_comp = col_idx.get("_atom_site.label_comp_id", col_idx.get("_atom_site.auth_comp_id", 2))
        i_asym = col_idx.get("_atom_site.label_asym_id", col_idx.get("_atom_site.auth_asym_id", 3))
        i_aseq = col_idx.get("_atom_site.auth_seq_id")
        i_lseq = col_idx.get("_atom_site.label_seq_id")
        i_x = col_idx["_atom_site.Cartn_x"]
        i_y = col_idx["_atom_site.Cartn_y"]
        i_z = col_idx["_atom_site.Cartn_z"]
        i_elem = col_idx.get("_atom_site.type_symbol")
        i_bfac = col_idx.get("_atom_site.B_iso_or_equiv")

        chain_map: dict[str, str] = {}
        used_ch: set[str] = set()
        fallback_pool = list("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")

        def _map_chain(raw_ch: str) -> str:
            if raw_ch in chain_map:
                return chain_map[raw_ch]
            if len(raw_ch) == 1 and raw_ch not in used_ch and raw_ch.isalnum():
                ch1 = raw_ch
            else:
                ch1 = next((c for c in fallback_pool if c not in used_ch), "Z")
            chain_map[raw_ch] = ch1
            used_ch.add(ch1)
            return ch1

        def _map_resname(grp: str, raw_rn: str) -> str:
            rn = raw_rn.strip().upper()
            if grp == "ATOM" and rn in ("UNK", "X", ""):
                return "GLY"
            if rn == "LIG1":
                return "LIG"
            if rn == "LIG2":
                return "FLR"
            return rn[:3] if rn else "LIG"

        pdb_lines: list[str] = []
        serial = 0
        prev_chain = None
        het_seq_counter: dict[tuple[str, str], int] = {}

        for toks in rows:
            grp = toks[i_grp].strip().upper()
            if grp not in ("ATOM", "HETATM"):
                continue
            aname = toks[i_aname].strip().strip("\"'")
            raw_rn = toks[i_comp].strip().strip("\"'")
            raw_ch = toks[i_asym].strip().strip("\"'") or "A"
            auth_seq = toks[i_aseq].strip() if i_aseq is not None else "."
            lbl_seq = toks[i_lseq].strip() if i_lseq is not None else "."
            try:
                x = float(toks[i_x])
                y = float(toks[i_y])
                z = float(toks[i_z])
            except ValueError:
                continue
            raw_el = toks[i_elem].strip().strip("\"'") if i_elem is not None else ""
            elem = re.sub(r"[^A-Za-z]", "", raw_el).upper()[:2]
            if not elem:
                elem = re.sub(r"[^A-Za-z]", "", aname).upper()[:1] or "C"
            bfac = 20.0
            if i_bfac is not None:
                try:
                    bfac = float(toks[i_bfac])
                except ValueError:
                    bfac = 20.0

            ch1 = _map_chain(raw_ch)
            rn3 = _map_resname(grp, raw_rn)

            res_num = None
            for cand_seq in (auth_seq, lbl_seq):
                if cand_seq not in ("", ".", "?"):
                    m_int = re.search(r"-?\d+", cand_seq)
                    if m_int:
                        res_num = int(m_int.group(0))
                        break
            if res_num is None:
                res_num = het_seq_counter.setdefault((ch1, rn3), 1)
            res_num = max(1, min(9999, res_num))

            if prev_chain is not None and ch1 != prev_chain:
                pdb_lines.append("TER\n")
            prev_chain = ch1

            serial += 1
            aname_fmt = f"{aname[:4]:<4s}" if len(aname) >= 4 else f" {aname:<3s}"
            rec = "ATOM  " if grp == "ATOM" else "HETATM"
            pdb_lines.append(
                f"{rec}{serial:5d} {aname_fmt} {rn3:>3s} {ch1:1s}{res_num:4d}    "
                f"{x:8.3f}{y:8.3f}{z:8.3f}{1.00:6.2f}{bfac:6.2f}          {elem:>2s}\n"
            )

        if pdb_lines:
            pdb_lines.append("TER\n")
        pdb_lines.append("END\n")
        dst_pdb.write_text("".join(pdb_lines), encoding="utf-8")

    pool_dir = work_dir / "_converted_pool"
    pool_dir.mkdir(parents=True, exist_ok=True)

    def _stage_and_score(item: tuple[int, Path]) -> dict[str, Any]:
        raw_idx, src = item
        tmp_pdb = pool_dir / f"cand_{raw_idx:03d}.pdb"
        if src.suffix.lower() in (".cif", ".mmcif"):
            _cif_to_clean_pdb(src, tmp_pdb)
        else:
            shutil.copy2(src, tmp_pdb)
        burial = score_scaffold_pocket_burial(tmp_pdb)
        return {"raw_idx": raw_idx, "src": src, "tmp_pdb": tmp_pdb, "burial": burial}

    if len(candidate_files) > 1:
        max_workers = min(len(candidate_files), max(2, min(8, os.cpu_count() or 4)))
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            staged = list(pool.map(_stage_and_score, enumerate(candidate_files)))
    else:
        staged = [_stage_and_score(item) for item in enumerate(candidate_files)]

    # Filtrage géométrique 3D universel sur CPU avec bornes dures :
    #   - coord >= min_coord (défaut min(4, liaisons natives) si cible métallique)
    #   - r/Rg <= 1.0 (fluorophore réellement à l'intérieur du cœur protéique, pas en surface)
    any_lig = any(item["burial"].get("has_ligand") for item in staged)
    if len(staged) > n_variants and any_lig:
        max_r_rg = float(cfg.get("boltzgen_max_r_over_rg", 0.88))
        min_solid_angle = float(cfg.get("boltzgen_min_solid_angle_pct", 82.0))
        max_bg_clashes = int(cfg.get("boltzgen_max_clashes", 2))
        min_coord_hard = int(cfg.get("boltzgen_min_metal_coord", 4))
        has_metal_tgt = bool(target_pdb and target_pdb.is_file() and detect_target_metals(target_pdb))
        kept_items, dropped_items, n_hard_ok = select_boltzgen_scaffolds_with_bounds(
            staged,
            n_variants=n_variants,
            has_metal_target=has_metal_tgt,
            min_metal_coord=min_coord_hard,
            max_r_over_rg=max_r_rg,
            min_solid_angle_pct=min_solid_angle,
            max_clashes=max_bg_clashes,
        )
        n_collapsed = sum(1 for it in staged if (it.get("burial") or {}).get("is_collapsed_polyag"))
        logger.info(
            "  🎯 [BOLTZGEN POCKET FILTER] Classement 3D de %d squelettes (%d passent bornes dures r/Rg≤%.2f, angle≥%.0f%%, clash≤%d%s ; %d poly-Ala/Gly écrasés rejetés) → Top-%d cavités retenues (%d écartés) :",
            len(staged),
            n_hard_ok,
            max_r_rg,
            min_solid_angle,
            max_bg_clashes,
            f", coord≥{min_coord_hard}" if has_metal_tgt else "",
            n_collapsed,
            len(kept_items),
            len(dropped_items),
        )
        for rank_i, it in enumerate(kept_items):
            b = it["burial"]
            tl = f" | Cible↔Fluo={b['target_lig_dist']:.1f} Å" if b["target_lig_dist"] is not None else ""
            mc = f" | coord={b['metal_coord']}" if b.get("metal_coord") is not None else ""
            sl = (
                f" | Slit={b['slit_clamp_score']:.0f}/100 ({b['slit_gap_a']:.1f} Å)"
                if (b.get("slit_clamp_score") is not None and b.get("slit_gap_a") is not None)
                else (f" | Slit={b['slit_clamp_score']:.0f}/100" if b.get("slit_clamp_score") is not None else "")
            )
            logger.info(
                "     ✓ Retenu [%03d] Burial=%.1f/100%s | angle=%.0f%% | Cα≤8Å=%d | contacts=%d rés | r/Rg=%.2f | Rg/F=%.2f | clash=%d%s%s",
                rank_i, b["pocket_burial_score"], sl, float(b.get("solid_angle_pct", 0.0)), int(b.get("ca_within_8a", 0)), b["contacts"], b["r_over_rg"],
                float(b.get("rg_over_flory", 1.0)), int(b.get("n_clashes", 0)), mc, tl,
            )
        if dropped_items:
            worst = dropped_items[-1]["burial"]
            best_drop = dropped_items[0]["burial"]
            logger.info(
                "     ✗ Écartés (%d squelettes surface/ouverts) : Burial=%.1f–%.1f/100 (r/Rg=%.2f–%.2f)",
                len(dropped_items), worst["pocket_burial_score"], best_drop["pocket_burial_score"],
                best_drop["r_over_rg"], worst["r_over_rg"],
            )
    else:
        kept_items = staged[:n_variants]

    scaffolds: list[Scaffold] = []
    for idx, it in enumerate(kept_items):
        dst_pdb = output_dir / f"{run_id}_scaffold_{idx:03d}.pdb"
        shutil.copy2(it["tmp_pdb"], dst_pdb)
        ensure_metal_coordination_conect(dst_pdb, target_pdb=target_pdb)
        n_res = count_pdb_residues(dst_pdb)
        n_het = sum(
            1 for ln in dst_pdb.read_text(encoding="utf-8", errors="ignore").splitlines()
            if ln.startswith("HETATM")
        )
        b = it["burial"]
        if n_het == 0 and (detect_target_metals(target_pdb) or (ligand_file and ligand_file.is_file())):
            logger.warning(
                "  ⚠ [BOLTZGEN] %s converti sans HETATM (0 atome métal/ligand) → Kabsch SVD prendra le relais en Module 2.",
                dst_pdb.name,
            )
        else:
            b_tag = (
                f" | Burial={b['pocket_burial_score']:.0f}/100, {b['contacts']} contacts, r/Rg={b['r_over_rg']:.2f}"
                if b.get("has_ligand")
                else ""
            )
            logger.info("  ✓ [BOLTZGEN] %s prêt (%d AA, %d atomes HETATM conservés%s)", dst_pdb.name, n_res, n_het, b_tag)
        scaffolds.append(
            Scaffold(
                index=idx,
                pdb_path=dst_pdb,
                run_id=run_id,
                n_residues=n_res,
                metadata={
                    "generator": "boltzgen",
                    "protocol": protocol,
                    "source_artifact": str(it["src"]),
                    "has_designed_sequence": has_designed or "final_ranked_designs" in str(it["src"]),
                    "pocket_burial_score": b.get("pocket_burial_score"),
                    "pocket_solid_angle_pct": b.get("solid_angle_pct"),
                    "pocket_contacts": b.get("contacts"),
                    "pocket_enclosure": b.get("enclosure_axes"),
                    "pocket_r_over_rg": b.get("r_over_rg"),
                    "pocket_slit_clamp_score": b.get("slit_clamp_score"),
                    "pocket_slit_gap_a": b.get("slit_gap_a"),
                },
            )
        )
    return scaffolds


def select_boltzgen_scaffolds_with_bounds(
    staged: list[dict[str, Any]],
    n_variants: int,
    *,
    has_metal_target: bool = False,
    min_metal_coord: int = 4,
    max_r_over_rg: float = 0.88,
    min_solid_angle_pct: float = 82.0,
    max_clashes: int = 2,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], int]:
    """
    Trie et filtre les squelettes BoltzGen en appliquant des bornes dures 3D anti-surface,
    anti-clash et anti-collapse poly-Ala/Gly :
      - ``not is_collapsed_polyag`` (élimine les boules hyper-compressées Rg/Flory < 0.86 ou > 42% ALA+GLY),
      - ``r_over_rg <= max_r_over_rg`` (défaut ``0.88``, élimine les sillons en bordure),
      - ``solid_angle_pct >= min_solid_angle_pct`` (défaut ``82.0 %``, élimine les gouttières ouvertes),
      - ``n_clashes <= max_clashes`` (défaut ``2``, élimine les squelettes qui écrasent le ligand),
      - ``metal_coord >= min_metal_coord`` (défaut ``4`` si cible métallique avec métal présent).
    Complète automatiquement jusqu'à ``min(6, n_variants)`` avec des squelettes sains
    (non-écrasés, métal intact, clash <= 2) si peu de squelettes passent la borne stricte.
    """
    def _passes_metal(b: dict[str, Any]) -> bool:
        if has_metal_target and b.get("metal_coord") is not None:
            return int(b["metal_coord"]) >= min_metal_coord
        return True

    def _passes_hard(it: dict[str, Any]) -> bool:
        b = it.get("burial") or {}
        if b.get("is_collapsed_polyag"):
            return False
        if float(b.get("r_over_rg", 9.9)) > max_r_over_rg:
            return False
        if b.get("solid_angle_pct") is not None and float(b["solid_angle_pct"]) < min_solid_angle_pct:
            return False
        if int(b.get("n_clashes", 0)) > max_clashes:
            return False
        return _passes_metal(b)

    def _passes_relaxed(it: dict[str, Any]) -> bool:
        b = it.get("burial") or {}
        if b.get("is_collapsed_polyag"):
            return False
        if float(b.get("r_over_rg", 9.9)) > max(1.0, max_r_over_rg):
            return False
        if int(b.get("n_clashes", 0)) > max_clashes + 2:
            return False
        return _passes_metal(b)

    def _sort_key(it: dict[str, Any]) -> tuple:
        b = it.get("burial") or {}
        slit_s = float(b.get("slit_clamp_score") or 0.0)
        return (
            0 if b.get("is_collapsed_polyag") else 1,
            1 if _passes_hard(it) else 0,
            1 if _passes_relaxed(it) else 0,
            round(float(b.get("pocket_burial_score", 0.0)) + 0.15 * slit_s, 2),
            1 if b.get("slit_two_sided") else 0,
            slit_s,
            float(b.get("solid_angle_pct", 0.0)),
            int(b.get("contacts", 0)),
            -float(b.get("r_over_rg", 9.9)),
        )

    ordered = sorted(staged, key=_sort_key, reverse=True)
    hard_ok = [it for it in ordered if _passes_hard(it)]
    if hard_ok:
        kept = list(hard_ok[:n_variants])
        # Si très peu de squelettes passent strict (< min(6, n_variants)), compléter avec les
        # meilleurs squelettes sains (non-écrasés, métal intact, clash <= 2) pour éviter la famine GPU
        min_floor = min(6, n_variants)
        if len(kept) < min_floor:
            kept_ids = {id(it) for it in kept}
            for it in ordered:
                if id(it) in kept_ids:
                    continue
                if _passes_relaxed(it):
                    kept.append(it)
                    kept_ids.add(id(it))
                    if len(kept) >= min_floor:
                        break
        kept_ids = {id(it) for it in kept}
        dropped = [it for it in ordered if id(it) not in kept_ids]
        return kept, dropped, len(hard_ok)
    # Repli intermédiaire : squelettes sains (non-écrasés, métal intact, r/Rg <= 1.0)
    relaxed_ok = [it for it in ordered if _passes_relaxed(it)]
    if relaxed_ok:
        kept = relaxed_ok[:n_variants]
        kept_ids = {id(it) for it in kept}
        dropped = [it for it in ordered if id(it) not in kept_ids]
        return kept, dropped, 0
    return ordered[:n_variants], ordered[n_variants:], 0


# ──────────────────────────────────────────────────────────────────────────────
# 3. Adaptateur BindCraft (AF2-Multimer Backprop + MPNNsol, Nature 2025)
# ──────────────────────────────────────────────────────────────────────────────

def build_bindcraft_settings(
    target_pdb: Path,
    design_dir: Path,
    run_id: str,
    n_variants: int,
    backbone_len: tuple[int, int],
    cfg: dict[str, Any] | None = None,
) -> Path:
    """
    Génère le fichier ``settings_target.json`` officiel pour **BindCraft**
    (`martinpacesa/BindCraft`).
    """
    hotspots = _extract_hotspots_from_pdb(target_pdb)
    cfg_hs = (cfg or {}).get("hotspot_residues") or []
    if cfg_hs:
        hs_nums = []
        for tok in cfg_hs:
            m = re.search(r"(\d+)", str(tok))
            if m:
                hs_nums.append(int(m.group(1)))
        if hs_nums:
            hotspots = sorted(set(hs_nums))

    chains = str((cfg or {}).get("bindcraft_chains", "A") or "A").strip()
    lo, hi = backbone_len
    settings = {
        "design_path": str(design_dir.resolve()),
        "binder_name": run_id,
        "starting_pdb": str(target_pdb.resolve()),
        "chains": chains,
        "target_hotspot_residues": ",".join(str(h) for h in hotspots) if hotspots else "",
        "lengths": [int(lo), int(hi)],
        "number_of_final_designs": int(n_variants),
    }
    design_dir.mkdir(parents=True, exist_ok=True)
    out_json = design_dir / f"{run_id}_bindcraft_target.json"
    out_json.write_text(json.dumps(settings, indent=2), encoding="utf-8")
    return out_json


def build_bindcraft_env(base_env: dict[str, str] | None = None) -> dict[str, str]:
    """
    Construit l'environnement JAX/TensorFlow sécurisé pour BindCraft afin d'empêcher
    JAX de pré-allouer 90% de la VRAM GPU (évite les OOM sur T4/L4 et libère la VRAM
    pour Chai-1 / LigandMPNN en aval).
    """
    env = dict(base_env) if base_env is not None else os.environ.copy()
    env["MPLBACKEND"] = "Agg"
    env["XLA_PYTHON_CLIENT_PREALLOCATE"] = "false"
    env["XLA_PYTHON_CLIENT_ALLOCATOR"] = "platform"
    env["TF_FORCE_GPU_ALLOW_GROWTH"] = "true"
    env.setdefault("OMP_NUM_THREADS", str(max(1, min(8, os.cpu_count() or 4))))
    return env


def run_bindcraft(
    target_pdb: Path,
    output_dir: Path,
    n_variants: int,
    backbone_len: tuple[int, int],
    run_id: str,
    cfg: dict[str, Any],
    logger: logging.Logger,
) -> list[Scaffold]:
    """
    Exécute **BindCraft** (rétropropagation AF2-Multimer + MPNNsol + filtres interface)
    et collecte les binders acceptés sous forme d'objets ``Scaffold`` normalisés.
    """
    bc_script, bc_python = find_bindcraft_script(cfg)
    if not bc_script or not bc_python:
        raise FileNotFoundError(
            "BindCraft/bindcraft.py introuvable. Installez BindCraft via :\n"
            "  bash scripts/install_nextgen_generators.sh --bindcraft\n"
            "ou définissez OPTOBIND_BINDCRAFT_DIR=/chemin/vers/BindCraft"
        )

    bc_root = bc_script.parent
    design_dir = output_dir / "_bindcraft"
    settings_json = build_bindcraft_settings(
        target_pdb=target_pdb,
        design_dir=design_dir,
        run_id=run_id,
        n_variants=n_variants,
        backbone_len=backbone_len,
        cfg=cfg,
    )

    filters_json = Path(cfg.get("bindcraft_filters") or (bc_root / "settings_filters" / "default_filters.json"))
    advanced_json = Path(cfg.get("bindcraft_advanced") or (bc_root / "settings_advanced" / "default_4stage_multimer.json"))

    cmd = [
        bc_python, "-u", str(bc_script),
        "--settings", str(settings_json.resolve()),
    ]
    if filters_json.is_file():
        cmd += ["--filters", str(filters_json.resolve())]
    if advanced_json.is_file():
        cmd += ["--advanced", str(advanced_json.resolve())]

    logger.info("  ⚡ [BINDCRAFT] Lancement co-design AF2-Multimer + MPNNsol (%d binders visés)...", n_variants)
    logger.debug("  [BINDCRAFT CMD] %s", " ".join(cmd))

    env = build_bindcraft_env()
    proc = subprocess.Popen(
        cmd,
        cwd=str(bc_root),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
        env=env,
    )
    out_lines: list[str] = []
    if proc.stdout:
        for line in iter(proc.stdout.readline, ""):
            out_lines.append(line)
            clean = line.strip()
            if clean and any(k in clean.lower() for k in ("accepted", "trajectory", "design", "plddt", "iptm", "error")):
                logger.info("     [BindCraft] %s", clean[:140])
        proc.stdout.close()

    ret = proc.wait()
    if ret != 0:
        tail = "".join(out_lines[-30:])
        logger.error("[BindCraft] Échec (code=%d) :\n%s", ret, textwrap.indent(tail, "    "))
        raise RuntimeError(f"BindCraft a échoué (code={ret}).")

    pdb_files: list[Path] = []
    for sub in ("Accepted/Ranked", "Accepted", "Trajectory/Relaxed", "Trajectory"):
        cand_dir = design_dir / sub
        if cand_dir.is_dir():
            found = sorted(cand_dir.glob("*.pdb"))
            if found:
                pdb_files = found
                break

    scaffolds: list[Scaffold] = []
    for idx, src in enumerate(pdb_files[:n_variants]):
        dst_pdb = output_dir / f"{run_id}_scaffold_{idx:03d}.pdb"
        shutil.copy2(src, dst_pdb)
        n_res = count_pdb_residues(dst_pdb)
        scaffolds.append(
            Scaffold(
                index=idx,
                pdb_path=dst_pdb,
                run_id=run_id,
                n_residues=n_res,
                metadata={
                    "generator": "bindcraft",
                    "source_artifact": str(src),
                    "has_designed_sequence": True,
                },
            )
        )
    return scaffolds
