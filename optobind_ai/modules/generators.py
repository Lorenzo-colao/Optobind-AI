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


def _pdb_to_clean_cif(pdb_path: Path, out_cif: Path) -> Path:
    """Convertit un PDB en mmCIF propre via gemmi (requis pour les cibles file: de BoltzGen)."""
    try:
        import gemmi
        st = gemmi.read_pdb(str(pdb_path))
        st.setup_entities()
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
        # Mode metal_site (avec ou sans fluorophore rapporteur)
        seq_spec = _contigs_to_boltzgen_sequence(
            embedded_contigs, target_pdb, backbone_len, aa_map=pdb_summary["aa_map"]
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
