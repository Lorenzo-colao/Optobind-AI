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


def _pdb_to_clean_motif_cif(target_pdb: Path, out_cif: Path) -> tuple[Path, list[str]]:
    """
    Exporte le motif protéique (chaîne ``A``) et les ions métalliques cristallins
    (chaînes dédiées ``M``, ``N``, ...) de ``target_pdb`` vers un fichier mmCIF propre
    pour le **3D Motif Scaffolding** natif de BoltzGen (sans le fluorophore rapporteur,
    qui est fourni séparément en ``ligand: {smiles: ...}``).

    Returns
    -------
    tuple[Path, list[str]]
        ``(cif_path, metal_chain_ids)``
    """
    from optobind_ai.modules.biophysics import ALL_METAL_SYMBOLS

    out_cif.parent.mkdir(parents=True, exist_ok=True)
    metal_elems = {m.upper() for m in ALL_METAL_SYMBOLS} | {
        "ZN", "MG", "CA", "FE", "MN", "CU", "CO", "NI", "NA", "K", "CD",
    }
    prot_lines: list[str] = []
    metal_lines: list[str] = []
    metal_chain_ids: list[str] = []
    next_m_ord = ord("M")

    with target_pdb.open("r", encoding="utf-8", errors="ignore") as fh:
        for line in fh:
            if line.startswith("ATOM  "):
                # Conserver uniquement la chaîne protéique A du motif
                if (line[21:22].strip() or "A") == "A":
                    prot_lines.append(line)
            elif line.startswith("HETATM"):
                rn = line[17:20].strip().upper()
                elem = line[76:78].strip().upper() if len(line) >= 78 else ""
                if not elem:
                    elem = re.sub(r"[^A-Z]", "", line[12:16].strip().upper())[:2]
                if elem in metal_elems or rn in metal_elems:
                    m_ch = chr(next_m_ord)
                    next_m_ord += 1
                    metal_chain_ids.append(m_ch)
                    # Réassigner l'ion métallique sur sa chaîne dédiée (res_seq=1)
                    patched = line[:21] + m_ch + f"{1:4d}" + line[26:]
                    metal_lines.append(patched)

    # BoltzGen parse nativement les fichiers .pdb via parse_pdb() (sans exiger
    # la table mmCIF _entity_poly_seq qui manque après un simple gemmi.setup_entities()).
    out_pdb = out_cif.with_suffix(".pdb")
    pdb_chunks = list(prot_lines)
    if prot_lines:
        pdb_chunks.append("TER\n")
    for ml in metal_lines:
        pdb_chunks.append(ml)
        pdb_chunks.append("TER\n")
    pdb_chunks.append("END\n")
    out_pdb.write_text("".join(pdb_chunks), encoding="utf-8")
    return out_pdb, metal_chain_ids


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
    embedded_contigs = pdb_summary["embedded_contigs"] or extract_embedded_contigs(target_pdb) or ""
    metals = detect_target_metals(target_pdb)

    lo, hi = backbone_len
    entities: list[dict[str, Any]] = []
    next_id_ord = ord("A")

    def _next_chain() -> str:
        nonlocal next_id_ord
        ch = chr(next_id_ord)
        next_id_ord += 1
        return ch

    if mode == "protein_binder":
        # Chaîne cible issue du fichier mmCIF + chaîne binder de novo
        cif_target = _pdb_to_clean_cif(target_pdb, output_yaml.parent / f"{target_pdb.stem}_target.cif")
        hotspots = pdb_summary["hotspots"]
        # Réserver A pour la cible file: et B pour le binder conçu
        next_id_ord = ord("B")
        binder_id = _next_chain()
        entities.append({"protein": {"id": binder_id, "sequence": f"{lo}..{hi}"}})
        file_entry: dict[str, Any] = {
            "path": str(cif_target.resolve()),
            "include": [{"chain": {"id": "A"}}],
        }
        if hotspots:
            file_entry["binding_types"] = [
                {"chain": {"id": "A", "binding": ",".join(str(h) for h in hotspots)}}
            ]
        entities.append({"file": file_entry})

        if is_biosensor is True:
            rep_src = reporter_sdf if (reporter_sdf and reporter_sdf.is_file()) else ligand_file
            rep_smi = _sdf_to_smiles(rep_src, _log)
            if rep_smi:
                entities.append({"ligand": {"id": _next_chain(), "smiles": rep_smi}})
        protocol = "protein-small_molecule" if is_biosensor is True else "protein-anything"

    elif mode == "ligand_pocket":
        seq_spec = _contigs_to_boltzgen_sequence(
            embedded_contigs, target_pdb, backbone_len, aa_map=pdb_summary["aa_map"]
        )
        entities.append({"protein": {"id": _next_chain(), "sequence": seq_spec}})

        tgt_src = target_lig_sdf if (target_lig_sdf and target_lig_sdf.is_file()) else ligand_file
        tgt_smi = meta.get("target_ligand_smiles") or _sdf_to_smiles(tgt_src, _log)
        if tgt_smi:
            entities.append({"ligand": {"id": _next_chain(), "smiles": tgt_smi}})

        if is_biosensor is True:
            rep_src = reporter_sdf if (reporter_sdf and reporter_sdf.is_file()) else ligand_file
            rep_smi = _sdf_to_smiles(rep_src, _log)
            if rep_smi:
                entities.append({"ligand": {"id": _next_chain(), "smiles": rep_smi}})

        for m in metals:
            entities.append({"ligand": {"id": _next_chain(), "ccd": m["element"][:3]}})
        protocol = "protein-small_molecule"

    else:
        # Mode metal_site (avec ou sans fluorophore rapporteur) :
        # Utiliser le 3D Motif Scaffolding natif BoltzGen (file: + structure_groups visibility=1
        # + design_insertions + fuse: A) afin de VERROUILLER les coordonnées 3D cristallines
        # exactes du motif + de l'ion métallique !
        use_3d_motif = bool((cfg or {}).get("boltzgen_3d_motif", True))
        aa_map = pdb_summary["aa_map"]
        if use_3d_motif and aa_map and metals and target_pdb.is_file():
            motif_cif, metal_chains = _pdb_to_clean_motif_cif(
                target_pdb, output_yaml.parent / f"{target_pdb.stem}_motif3d.cif"
            )
            if metal_chains:
                insertions, c_ter_seq = _parse_contigs_for_boltzgen_3d(
                    embedded_contigs, len(aa_map), backbone_len
                )
                # Le PDB motif3d ne contient strictement que la chaîne A (motif) et le(s) ion(s)
                # métallique(s) : include="all" + structure_groups="all" évite tout renommage
                # interne label_asym_id de gemmi/parse_pdb tout en figeant A + métal ensemble en 3D.
                file_block: dict[str, Any] = {
                    "path": motif_cif.name,
                    "include": "all",
                    "structure_groups": "all",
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

                include_reporter = (is_biosensor is True) or (is_biosensor is not False and ligand_file.is_file())
                if include_reporter:
                    rep_src = reporter_sdf if (reporter_sdf and reporter_sdf.is_file()) else ligand_file
                    rep_smi = _sdf_to_smiles(rep_src, _log)
                    if rep_smi:
                        entities.append({"ligand": {"id": "L", "smiles": rep_smi}})
                protocol = "protein-small_molecule"
            else:
                use_3d_motif = False
        else:
            use_3d_motif = False

        if not use_3d_motif:
            seq_spec = _contigs_to_boltzgen_sequence(
                embedded_contigs, target_pdb, backbone_len, aa_map=aa_map
            )
            entities.append({"protein": {"id": _next_chain(), "sequence": seq_spec}})

            include_reporter = (is_biosensor is True) or (is_biosensor is not False and ligand_file.is_file())
            if include_reporter:
                rep_src = reporter_sdf if (reporter_sdf and reporter_sdf.is_file()) else ligand_file
                rep_smi = _sdf_to_smiles(rep_src, _log)
                if rep_smi:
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
    et convertit les structures produites en objets ``Scaffold`` PDB standardisés.
    """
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

    cmd = [
        bg_bin, "run", str(spec_yaml.resolve()),
        "--output", str(work_dir.resolve()),
        "--protocol", protocol,
        "--num_designs", str(n_variants),
        "--budget", str(n_variants),
        "--devices", "1",
        "--steps", *steps,
    ]

    cache_dir = _resolve_safe_boltzgen_cache(cfg, logger)
    if cache_dir:
        cmd += ["--cache", str(cache_dir)]

    env = os.environ.copy()
    env["MPLBACKEND"] = "Agg"
    env["TORCH_ALLOW_TF32_CUBLAS_OVERRIDE"] = "1"
    env["NVIDIA_TF32_OVERRIDE"] = "1"
    env.setdefault("TRITON_DEFAULT_FP_FUSION", "1")
    env.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
    env.setdefault("OMP_NUM_THREADS", str(max(1, min(8, os.cpu_count() or 4))))
    if cache_dir:
        env["BOLTZGEN_CACHE"] = str(cache_dir)
        env["HF_HOME"] = str(cache_dir)

    logger.info("  ⚡ [BOLTZGEN] Lancement diffusion tout-atome | protocol=%s | steps=%s", protocol, ",".join(steps))
    logger.debug("  [BOLTZGEN CMD] %s", " ".join(cmd))

    proc = subprocess.Popen(
        cmd,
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
            if clean and any(k in clean.lower() for k in ("design", "step", "saved", "fold", "error", "finish")):
                logger.info("     [BoltzGen] %s", clean[:140])
        proc.stdout.close()

    ret = proc.wait()
    if ret != 0:
        tail = "".join(out_lines[-30:])
        logger.error("[BoltzGen] Échec (code=%d) :\n%s", ret, textwrap.indent(tail, "    "))
        raise RuntimeError(f"BoltzGen a échoué (code={ret}).")

    # Collecte déterministe des structures générées (priorité aux structures finalisées / inverse-folded)
    struct_files: list[Path] = []
    for sub in ("final_ranked_designs", "intermediate_designs_inverse_folded", "intermediate_designs"):
        sub_dir = work_dir / sub
        if sub_dir.is_dir():
            cands = sorted(list(sub_dir.rglob("*.cif")) + list(sub_dir.rglob("*.pdb")))
            if cands:
                struct_files = cands
                break
    if not struct_files:
        struct_files = sorted(
            p for p in (list(work_dir.rglob("*.cif")) + list(work_dir.rglob("*.pdb")))
            if "_target.cif" not in p.name
        )

    selected_files = struct_files[:n_variants]
    has_designed = "inverse_folding" in steps

    def _convert_single(item: tuple[int, Path]) -> Scaffold:
        idx, src = item
        dst_pdb = output_dir / f"{run_id}_scaffold_{idx:03d}.pdb"
        if src.suffix.lower() in (".cif", ".mmcif"):
            try:
                import gemmi
                doc = gemmi.cif.read_file(str(src))
                st = gemmi.make_structure_from_block(doc.sole_block())
                st.write_minimal_pdb(str(dst_pdb))
            except Exception:
                shutil.copy2(src, dst_pdb)
        else:
            shutil.copy2(src, dst_pdb)

        ensure_metal_coordination_conect(dst_pdb, target_pdb=target_pdb)
        n_res = count_pdb_residues(dst_pdb)
        return Scaffold(
            index=idx,
            pdb_path=dst_pdb,
            run_id=run_id,
            n_residues=n_res,
            metadata={
                "generator": "boltzgen",
                "protocol": protocol,
                "source_artifact": str(src),
                "has_designed_sequence": has_designed or "final_ranked_designs" in str(src),
            },
        )

    if len(selected_files) > 1:
        max_workers = min(len(selected_files), max(2, min(8, os.cpu_count() or 4)))
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            scaffolds = list(pool.map(_convert_single, enumerate(selected_files)))
    else:
        scaffolds = [_convert_single(item) for item in enumerate(selected_files)]
    return scaffolds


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
