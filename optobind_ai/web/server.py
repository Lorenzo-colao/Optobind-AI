"""
optobind_ai.web.server
======================
Serveur Web local Starlette + Uvicorn pour **OptoBind Studio** :
  - Constructeur automatisé de fichiers PDB cibles (RCSB PDB, AlphaFold DB, PubChem).
  - Pont d'exécution temps réel vers Google Colab GPU (et exécution locale WSL2 / Dry-Run).
  - Explorateur interactif des runs, métriques biophysiques 3D et optimisation ADN (Twist/IDT).
"""

from __future__ import annotations

import asyncio
import base64
import copy
import csv
import io
import json
import math
import mimetypes
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import threading
import time
import warnings
import zipfile
from typing import Any

with warnings.catch_warnings():
    warnings.simplefilter("ignore")
    import requests
import yaml
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    Response,
    StreamingResponse,
)
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

try:
    import numpy as np
except Exception:  # pragma: no cover
    np = None  # type: ignore[assignment]

from optobind_ai.modules.biophysics import (
    analyze_cysteines,
    analyze_metal_coordination,
    ensure_metal_coordination_conect,
    optimize_dna_sequence,
)
from optobind_ai.modules.pdb_builder import (
    build_target_pdb,
    extract_embedded_contigs,
    fetch_ligand_3d,
    fetch_structure,
    inspect_structure,
)
from optobind_ai.utils.config import DEFAULT_CONFIG, load_config
from optobind_ai.utils.io_helpers import count_pdb_residues, read_fasta
from optobind_ai.web import presets as preset_store

try:
    from optobind_ai.web.schemas import export_config_json_schema
except Exception:  # pragma: no cover - pydantic may be absent in minimal envs
    export_config_json_schema = None  # type: ignore[assignment]

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
STATIC_DIR = Path(__file__).resolve().parent / "static"
DIST_DIR = Path(__file__).resolve().parent / "dist"
BRIDGE_STATE_FILE = PROJECT_ROOT / "outputs" / ".colab_bridge.json"

ALL_STRUCTURE_KINDS: tuple[str, ...] = (
    "predicted",
    "boltz2",
    "apo",
    "md_holo",
    "md_apo",
    "scaffold",
)


# ──────────────────────────────────────────────────────────────────────────────
# État persistant du pont Google Colab & des jobs actifs
# ──────────────────────────────────────────────────────────────────────────────

class StudioRuntime:
    def __init__(self) -> None:
        self.colab_url: str = ""
        self.colab_token: str = ""
        self.colab_last_health: dict[str, Any] = {}
        self.jobs: dict[str, dict[str, Any]] = {}
        self.lock = threading.Lock()
        self._load_bridge_state()

    def _load_bridge_state(self) -> None:
        if BRIDGE_STATE_FILE.is_file():
            try:
                data = json.loads(BRIDGE_STATE_FILE.read_text(encoding="utf-8"))
                self.colab_url = data.get("url", "")
                self.colab_token = data.get("token", "")
            except Exception:
                pass

    def save_bridge_state(self) -> None:
        BRIDGE_STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        BRIDGE_STATE_FILE.write_text(
            json.dumps({"url": self.colab_url, "token": self.colab_token}, indent=2),
            encoding="utf-8",
        )

    def colab_headers(self) -> dict[str, str]:
        hdrs = {"Content-Type": "application/json"}
        if self.colab_token:
            hdrs["X-Optobind-Token"] = self.colab_token
        return hdrs

    def check_colab(self, timeout: float = 5.0) -> dict[str, Any]:
        if not self.colab_url:
            return {"connected": False, "url": ""}
        t0 = time.time()
        try:
            resp = requests.get(
                f"{self.colab_url.rstrip('/')}/api/worker/health",
                headers=self.colab_headers(),
                timeout=timeout,
            )
            latency_ms = int(round((time.time() - t0) * 1000))
            if resp.status_code == 200:
                info = resp.json()
                res = {
                    "connected": True,
                    "url": self.colab_url,
                    "latency_ms": latency_ms,
                    **info,
                }
                self.colab_last_health = res
                return res
            return {
                "connected": False,
                "url": self.colab_url,
                "error": f"HTTP {resp.status_code}: {resp.text[:160]}",
            }
        except Exception as exc:
            return {
                "connected": False,
                "url": self.colab_url,
                "error": str(exc),
            }


RUNTIME = StudioRuntime()


# ──────────────────────────────────────────────────────────────────────────────
# Indexation multi-sources des Runs (outputs/ + Output google colab/)
# ──────────────────────────────────────────────────────────────────────────────

def _discover_run_directories() -> dict[str, tuple[Path, str]]:
    """Retourne un mapping {run_id: (chemin_absolu, origine)} trié du plus récent au plus ancien."""
    found: dict[str, tuple[Path, str]] = {}

    colab_import_dir = PROJECT_ROOT / "Output google colab" / "optobind_results" / "outputs"
    if colab_import_dir.is_dir():
        for d in colab_import_dir.iterdir():
            if d.is_dir() and (d / "reports" / "report.csv").is_file():
                found[d.name] = (d, "Colab GPU")

    local_out_dir = PROJECT_ROOT / "outputs"
    if local_out_dir.is_dir():
        for d in local_out_dir.iterdir():
            if d.is_dir() and (d / "reports" / "report.csv").is_file():
                origin = "Colab Sync" if (d / ".synced_from_colab").is_file() else "Local"
                found[d.name] = (d, origin)

    return dict(sorted(found.items(), key=lambda kv: kv[1][0].stat().st_mtime, reverse=True))


def _safe_float(val: Any, default: float = 0.0) -> float:
    if val is None:
        return default
    s = str(val).strip().rstrip("%")
    if s in ("", "N/A", "inf", "-inf", "None"):
        return default
    try:
        return float(s)
    except ValueError:
        return default


def _compute_fallback_composite(row: dict[str, Any]) -> float:
    """Calcule le score composite à la volée pour les runs antérieurs à la v0.2."""
    existing = _safe_float(row.get("composite_score"), -1.0)
    if existing > 0:
        return existing
    plddt = _safe_float(row.get("plddt_mean"), 0.0)
    if plddt <= 0:
        return 0.0
    pocket = _safe_float(row.get("plddt_pocket"), plddt)
    iptm = _safe_float(row.get("iptm"), _safe_float(row.get("ptm"), 0.0))
    rmsd = _safe_float(row.get("rmsd_angstrom"), 5.0)
    m_rmsd = _safe_float(row.get("motif_rmsd_angstrom"), rmsd)
    hbd = _safe_float(row.get("hbond_density"), 0.0)
    dsasa = _safe_float(row.get("delta_sasa"), 0.0)
    hydro = _safe_float(row.get("hydrophobic_sasa_pct"), 25.0)
    rama = _safe_float(row.get("ramachandran_outliers_pct"), 1.0)
    coil = _safe_float(row.get("coil_pct"), 30.0)
    clashes = int(_safe_float(row.get("n_steric_clashes"), 0.0))
    cys = int(_safe_float(row.get("n_unpaired_cys"), 0.0))
    liab = int(_safe_float(row.get("n_liabilities"), 0.0))

    def _cl(v: float) -> float:
        return max(0.0, min(1.0, v))

    score = (
        25.0 * _cl((plddt - 50.0) / 45.0)
        + 15.0 * _cl((pocket - 50.0) / 45.0)
        + 10.0 * _cl(iptm)
        + 12.0 * _cl(1.0 - m_rmsd / 2.5)
        + 8.0 * _cl(1.0 - rmsd / 3.5)
        + 8.0 * _cl(hbd / 0.40)
        + 7.0 * _cl(dsasa / 600.0)
        + 5.0 * _cl(1.0 - max(0.0, hydro - 20.0) / 25.0)
        + 5.0 * _cl(1.0 - rama / 4.0)
        + 5.0 * _cl(1.0 - max(0.0, coil - 25.0) / 35.0)
        - 5.0 * clashes - 10.0 * cys - 5.0 * liab
    )
    return round(max(0.0, min(100.0, score)), 1)


def _resolve_variant_pdb(run_dir: Path, variant_name: str, kind: str = "predicted") -> Path | None:
    """
    Localise le fichier PDB/CIF d'un variant selon ``kind`` :
      - ``predicted`` : ``pdbs/<variant>/pred.pdb`` ou ``*.pdb``/``*.cif`` (hors ``boltz2*``)
      - ``boltz2``    : ``pdbs/<variant>/boltz2_pred.pdb`` ou ``pdbs/<variant>/*boltz2*.cif|pdb``
      - ``apo``       : ``pdbs/<variant>__apo/pred.pdb`` ou ``*.cif|pdb``
      - ``md_holo``   : ``pdbs/<variant>/_openmm_md/holo/pred_md_final.pdb``
      - ``md_apo``    : ``pdbs/<variant>/_openmm_md/apo/pred_md_final.pdb``
      - ``scaffold``  : ``pdbs/<scaffold>.pdb``
    """
    pdbs_dir = run_dir / "pdbs"
    if not pdbs_dir.is_dir():
        return None

    k = str(kind or "predicted").strip().lower()
    v_dir = pdbs_dir / variant_name

    if k == "predicted":
        if v_dir.is_dir():
            exact = v_dir / "pred.pdb"
            if exact.is_file():
                return exact
            for pat in ("*.pdb", "pred.model_idx_0.cif", "*.cif"):
                matches = [
                    p for p in sorted(v_dir.glob(pat))
                    if p.is_file() and "boltz2" not in p.name.lower()
                ]
                if matches:
                    return matches[0]
        direct = pdbs_dir / f"{variant_name}_pred.pdb"
        if direct.is_file():
            return direct
        return None

    if k == "boltz2":
        if v_dir.is_dir():
            exact = v_dir / "boltz2_pred.pdb"
            if exact.is_file():
                return exact
            for pat in ("*boltz2*.pdb", "*boltz2*.cif"):
                matches = [p for p in sorted(v_dir.glob(pat)) if p.is_file()]
                if matches:
                    return matches[0]
        return None

    if k == "apo":
        apo_dir = pdbs_dir / f"{variant_name}__apo"
        if apo_dir.is_dir():
            exact = apo_dir / "pred.pdb"
            if exact.is_file():
                return exact
            for pat in ("*.pdb", "pred.model_idx_0.cif", "*.cif"):
                matches = [p for p in sorted(apo_dir.glob(pat)) if p.is_file()]
                if matches:
                    return matches[0]
        direct = pdbs_dir / f"{variant_name}__apo_pred.pdb"
        if direct.is_file():
            return direct
        return None

    if k == "md_holo":
        cand = v_dir / "_openmm_md" / "holo" / "pred_md_final.pdb"
        return cand if cand.is_file() else None

    if k == "md_apo":
        cand = v_dir / "_openmm_md" / "apo" / "pred_md_final.pdb"
        return cand if cand.is_file() else None

    if k == "scaffold":
        m = re.match(r"(.+_scaffold_\d+)_seq_\d+", variant_name)
        scaf_stem = m.group(1) if m else variant_name
        for cand in (
            pdbs_dir / f"{scaf_stem}.pdb",
            *sorted(pdbs_dir.glob(f"{scaf_stem}*.pdb")),
        ):
            if cand.is_file():
                return cand
        return None

    return None


def _extract_ca_atoms_from_text(text: str, fmt: str) -> tuple[dict[tuple[str, int], list[float]], list[list[float]]]:
    """Extrait les coordonnées CA (par clé (chain, resseq) et en liste séquentielle)."""
    by_key: dict[tuple[str, int], list[float]] = {}
    seq: list[list[float]] = []
    if fmt == "cif":
        headers: list[str] = []
        in_atom = False
        for ln in text.splitlines():
            s = ln.strip()
            if s.startswith("_atom_site."):
                in_atom = True
                headers.append(s)
                continue
            if in_atom and (not s or s.startswith("#") or s.startswith("loop_")):
                if seq:
                    break
                in_atom = False
                headers = []
                continue
            if in_atom and headers and (s.startswith("ATOM") or s.startswith("HETATM")):
                parts = s.split()
                if len(parts) < len(headers):
                    continue
                idx = {h: i for i, h in enumerate(headers)}
                if parts[idx.get("_atom_site.group_PDB", 0)] != "ATOM":
                    continue
                atom_name = parts[idx.get("_atom_site.label_atom_id", idx.get("_atom_site.auth_atom_id", 0))]
                if atom_name != "CA":
                    continue
                xi, yi, zi = idx.get("_atom_site.Cartn_x"), idx.get("_atom_site.Cartn_y"), idx.get("_atom_site.Cartn_z")
                if xi is None or yi is None or zi is None:
                    continue
                ch_i = idx.get("_atom_site.auth_asym_id", idx.get("_atom_site.label_asym_id"))
                seq_i = idx.get("_atom_site.auth_seq_id", idx.get("_atom_site.label_seq_id"))
                try:
                    pt = [float(parts[xi]), float(parts[yi]), float(parts[zi])]
                    rseq = int(parts[seq_i]) if seq_i is not None else len(seq) + 1
                except ValueError:
                    continue
                ch = parts[ch_i] if ch_i is not None else "A"
                if (ch, rseq) not in by_key:
                    by_key[(ch, rseq)] = pt
                    seq.append(pt)
        return by_key, seq

    for ln in text.splitlines():
        if not ln.startswith("ATOM  "):
            continue
        if ln[12:16].strip() != "CA":
            continue
        ch = ln[21]
        try:
            rseq = int(ln[22:26].strip())
            pt = [float(ln[30:38]), float(ln[38:46]), float(ln[46:54])]
        except ValueError:
            continue
        if (ch, rseq) not in by_key:
            by_key[(ch, rseq)] = pt
            seq.append(pt)
    return by_key, seq


def _kabsch_align_structure_text(
    mobile_text: str,
    mobile_fmt: str,
    ref_text: str,
    ref_fmt: str,
) -> tuple[str, float | None]:
    """Superpose tous les atomes (ATOM + HETATM) de ``mobile_text`` sur ``ref_text`` par Kabsch CA."""
    if np is None:
        return mobile_text, None

    mob_map, mob_seq = _extract_ca_atoms_from_text(mobile_text, mobile_fmt)
    ref_map, ref_seq = _extract_ca_atoms_from_text(ref_text, ref_fmt)

    common_keys = sorted(set(mob_map.keys()) & set(ref_map.keys()))
    if len(common_keys) >= 3:
        P = np.asarray([mob_map[k] for k in common_keys], dtype=np.float64)
        Q = np.asarray([ref_map[k] for k in common_keys], dtype=np.float64)
    else:
        n = min(len(mob_seq), len(ref_seq))
        if n < 3:
            return mobile_text, None
        P = np.asarray(mob_seq[:n], dtype=np.float64)
        Q = np.asarray(ref_seq[:n], dtype=np.float64)

    c_p = P.mean(axis=0)
    c_q = Q.mean(axis=0)
    P0 = P - c_p
    Q0 = Q - c_q
    H = P0.T @ Q0
    U, _S, Vt = np.linalg.svd(H)
    d = float(np.linalg.det(Vt.T @ U.T))
    D = np.diag([1.0, 1.0, -1.0 if d < 0.0 else 1.0])
    R = U @ D @ Vt

    P_aligned = P0 @ R + c_q
    ca_rmsd = float(np.sqrt(np.mean(np.sum((P_aligned - Q) ** 2, axis=1))))

    if mobile_fmt == "cif":
        out_lines: list[str] = []
        headers: list[str] = []
        in_atom = False
        idx: dict[str, int] = {}
        for ln in mobile_text.splitlines():
            s = ln.strip()
            if s.startswith("_atom_site."):
                in_atom = True
                headers.append(s)
                idx = {h: i for i, h in enumerate(headers)}
                out_lines.append(ln)
                continue
            if in_atom and (not s or s.startswith("#") or s.startswith("loop_")):
                in_atom = False
                headers = []
                idx = {}
                out_lines.append(ln)
                continue
            if in_atom and headers and (s.startswith("ATOM") or s.startswith("HETATM")):
                parts = s.split()
                xi, yi, zi = idx.get("_atom_site.Cartn_x"), idx.get("_atom_site.Cartn_y"), idx.get("_atom_site.Cartn_z")
                if xi is not None and yi is not None and zi is not None and len(parts) >= len(headers):
                    try:
                        v = np.array([float(parts[xi]), float(parts[yi]), float(parts[zi])], dtype=np.float64)
                        nv = (v - c_p) @ R + c_q
                        parts[xi] = f"{nv[0]:.3f}"
                        parts[yi] = f"{nv[1]:.3f}"
                        parts[zi] = f"{nv[2]:.3f}"
                        out_lines.append(" ".join(parts))
                        continue
                    except ValueError:
                        pass
            out_lines.append(ln)
        return "\n".join(out_lines) + ("\n" if mobile_text.endswith("\n") else ""), round(ca_rmsd, 3)

    out_lines = []
    for ln in mobile_text.splitlines():
        if (ln.startswith("ATOM  ") or ln.startswith("HETATM")) and len(ln) >= 54:
            try:
                v = np.array([float(ln[30:38]), float(ln[38:46]), float(ln[46:54])], dtype=np.float64)
                nv = (v - c_p) @ R + c_q
                out_lines.append(f"{ln[:30]}{nv[0]:8.3f}{nv[1]:8.3f}{nv[2]:8.3f}{ln[54:]}")
                continue
            except ValueError:
                pass
        out_lines.append(ln)
    return "\n".join(out_lines) + ("\n" if mobile_text.endswith("\n") else ""), round(ca_rmsd, 3)


def _available_structures(run_dir: Path, variant_name: str) -> list[str]:
    return [k for k in ALL_STRUCTURE_KINDS if _resolve_variant_pdb(run_dir, variant_name, kind=k) is not None]


def _load_md_validation_map(run_dir: Path) -> dict[str, dict[str, str]]:
    md_csv = run_dir / "reports" / "md_validation.csv"
    if not md_csv.is_file():
        return {}
    out: dict[str, dict[str, str]] = {}
    try:
        with md_csv.open("r", encoding="utf-8-sig", errors="ignore") as fh:
            for row in csv.DictReader(fh):
                vn = str(row.get("variant_name", "")).strip()
                if vn:
                    out[vn] = row
    except Exception:
        return {}
    return out


def _enrich_row_with_md(row: dict[str, Any], md_row: dict[str, str] | None) -> dict[str, Any]:
    if not md_row:
        return row
    merged = dict(row)
    for k, v in md_row.items():
        if k in ("variant_name", "passed"):
            continue
        cur = merged.get(k)
        if cur in (None, "", "N/A", "None") and v not in (None, "", "None"):
            merged[k] = v
    return merged


def _parse_per_residue_plddt(pdb_path: Path) -> tuple[list[float], list[int]]:
    """Extrait les B-factors des atomes CA (pLDDT par résidu) arrondis à 1 décimale."""
    plddts: list[float] = []
    resnums: list[int] = []
    seen: set[tuple[str, int, str]] = set()
    try:
        if pdb_path.suffix.lower() in (".cif", ".mmcif"):
            lines = pdb_path.read_text(encoding="utf-8", errors="ignore").splitlines()
            headers: list[str] = []
            in_atom = False
            for ln in lines:
                s = ln.strip()
                if s.startswith("_atom_site."):
                    in_atom = True
                    headers.append(s)
                    continue
                if in_atom and (not s or s.startswith("#") or s.startswith("loop_")):
                    if plddts:
                        break
                    in_atom = False
                    headers = []
                    continue
                if in_atom and headers and (s.startswith("ATOM") or s.startswith("HETATM")):
                    parts = s.split()
                    if len(parts) < len(headers):
                        continue
                    idx_map = {h: i for i, h in enumerate(headers)}
                    if parts[idx_map.get("_atom_site.group_PDB", 0)] != "ATOM":
                        continue
                    atom_name = parts[idx_map.get("_atom_site.label_atom_id", idx_map.get("_atom_site.auth_atom_id", 0))]
                    if atom_name != "CA":
                        continue
                    ch_i = idx_map.get("_atom_site.auth_asym_id", idx_map.get("_atom_site.label_asym_id"))
                    seq_i = idx_map.get("_atom_site.auth_seq_id", idx_map.get("_atom_site.label_seq_id"))
                    b_i = idx_map.get("_atom_site.B_iso_or_equiv")
                    if seq_i is None or b_i is None:
                        continue
                    ch = parts[ch_i] if ch_i is not None else "A"
                    try:
                        rseq = int(parts[seq_i])
                        bval = float(parts[b_i])
                    except ValueError:
                        continue
                    key = (ch, rseq, "")
                    if key in seen:
                        continue
                    seen.add(key)
                    if 0.0 < bval <= 1.0:
                        bval *= 100.0
                    plddts.append(round(bval, 1))
                    resnums.append(rseq)
            return plddts, resnums

        for ln in pdb_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            if not ln.startswith("ATOM  "):
                continue
            if ln[12:16].strip() != "CA":
                continue
            ch = ln[21]
            ins = ln[26].strip()
            try:
                rseq = int(ln[22:26].strip())
                bval = float(ln[60:66].strip())
            except ValueError:
                continue
            key = (ch, rseq, ins)
            if key in seen:
                continue
            seen.add(key)
            plddts.append(round(bval, 1))
            resnums.append(rseq)
    except Exception:
        return [], []
    if plddts and max(plddts) <= 1.0:
        plddts = [round(v * 100.0, 1) for v in plddts]
    return plddts, resnums


def _parse_pocket_positions(pdb_path: Path, cutoff_a: float = 5.0) -> list[int]:
    """Retourne les numéros de résidus protéiques ayant au moins un atome à <= 5 Å d'un ligand HETATM."""
    water_res = {"HOH", "WAT", "TIP", "DOD"}
    lig_coords: list[tuple[float, float, float]] = []
    prot_atoms: list[tuple[int, float, float, float]] = []
    cutoff_sq = cutoff_a * cutoff_a
    if pdb_path.suffix.lower() != ".pdb":
        return []
    try:
        for ln in pdb_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            if ln.startswith("HETATM"):
                rname = ln[17:20].strip().upper()
                if rname in water_res:
                    continue
                try:
                    lig_coords.append((float(ln[30:38]), float(ln[38:46]), float(ln[46:54])))
                except ValueError:
                    continue
            elif ln.startswith("ATOM  "):
                try:
                    rseq = int(ln[22:26].strip())
                    prot_atoms.append((rseq, float(ln[30:38]), float(ln[38:46]), float(ln[46:54])))
                except ValueError:
                    continue
    except Exception:
        return []
    if not lig_coords or not prot_atoms:
        return []
    pocket: set[int] = set()
    for rseq, px, py, pz in prot_atoms:
        if rseq in pocket:
            continue
        for lx, ly, lz in lig_coords:
            dx = px - lx
            dy = py - ly
            dz = pz - lz
            if dx * dx + dy * dy + dz * dz <= cutoff_sq:
                pocket.add(rseq)
                break
    return sorted(pocket)


def _parse_motif_positions(contigs: str | None) -> list[int]:
    """Extrait les numéros de résidus verrouillés depuis une chaîne de contigs."""
    if not contigs or contigs.strip().lower() == "auto":
        return []
    positions: set[int] = set()
    for chain_seg in contigs.split("/"):
        for tok in chain_seg.split(","):
            m = re.match(r"^[A-Za-z](\d+)(?:-(\d+))?$", tok.strip())
            if m:
                start = int(m.group(1))
                end = int(m.group(2)) if m.group(2) else start
                if start <= end and (end - start) < 500:
                    positions.update(range(start, end + 1))
    return sorted(positions)


def _parse_liability_positions(details: str | None) -> list[int]:
    """Extrait les positions de résidus depuis ``liabilities_details`` (ex. 'NG(12), DG45, pos 78')."""
    if not details or str(details).strip() in ("", "N/A", "None", "OK"):
        return []
    positions: set[int] = set()
    text = str(details)
    for m in re.finditer(r"(?:[A-Z]{2,3}\s*\(?(\d+)\)?|pos(?:ition)?\s*[:=]?\s*(\d+)|[A-Z](\d+))", text):
        grp = m.group(1) or m.group(2) or m.group(3)
        if grp:
            try:
                val = int(grp)
                if 1 <= val <= 5000:
                    positions.add(val)
            except ValueError:
                continue
    return sorted(positions)


def _load_pae_matrix(pae_path: Path, max_dim: int = 64) -> tuple[list[list[float]] | None, int | None, int | None]:
    """Charge ``pae.npy``, sous-échantillonne si N > 64 (stride ceil(N/64)) et arrondit à 1 décimale."""
    if np is None or not pae_path.is_file():
        return None, None, None
    try:
        arr = np.load(str(pae_path), allow_pickle=False)
        if arr.ndim == 3:
            arr = arr[0]
        if arr.ndim != 2 or arr.shape[0] == 0 or arr.shape[1] == 0:
            return None, None, None
        n = int(max(arr.shape[0], arr.shape[1]))
        stride = int(math.ceil(n / float(max_dim))) if n > max_dim else 1
        sub = arr[::stride, ::stride]
        rounded = np.round(sub.astype(np.float64), 1)
        return rounded.tolist(), stride, int(arr.shape[0])
    except Exception:
        return None, None, None


def _parse_run_summary(run_id: str, run_dir: Path, origin: str) -> dict[str, Any]:
    csv_path = run_dir / "reports" / "report.csv"
    rows: list[dict[str, Any]] = []
    with csv_path.open("r", encoding="utf-8-sig", errors="ignore") as fh:
        rows = list(csv.DictReader(fh))

    n_total = len(rows)
    validated = [r for r in rows if r.get("plddt_mean") not in (None, "", "N/A")]
    passed = [r for r in rows if r.get("passed") == "True"]
    best_plddt = max((_safe_float(r.get("plddt_mean")) for r in validated), default=0.0)
    best_score = max((_compute_fallback_composite(r) for r in validated), default=0.0)

    is_dry = False
    if validated:
        first_v = validated[0]["variant_name"]
        pred_p = (
            _resolve_variant_pdb(run_dir, first_v, "predicted")
            or _resolve_variant_pdb(run_dir, first_v, "boltz2")
        )
        if pred_p and pred_p.is_file():
            head = pred_p.read_text(encoding="utf-8", errors="ignore")[:120]
            if "DRY-RUN" in head:
                is_dry = True
        elif all(r.get("predicted_pdb") in ("None", "N/A", "") for r in validated):
            is_dry = True

    tag = "Dry-Run" if is_dry and origin == "Local" else origin
    mtime = int(run_dir.stat().st_mtime)

    # Extraire cible PDB, fluorophore SDF et type de campagne (de_novo vs lead_opt)
    target_name = ""
    ligand_name = ""
    run_kind = "lead_opt" if run_id.lower().startswith("opt_") else "de_novo"
    inputs_dir = run_dir / "inputs"
    if inputs_dir.is_dir():
        pdbs = sorted(inputs_dir.glob("*.pdb"))
        if pdbs:
            target_name = pdbs[0].stem
        sdfs = sorted(inputs_dir.glob("*.sdf"))
        if sdfs:
            ligand_name = sdfs[0].stem
    if not target_name or not ligand_name:
        for cfg_cand in (inputs_dir / "default.yaml", inputs_dir / "config.yaml"):
            if cfg_cand.is_file():
                try:
                    raw_txt = cfg_cand.read_text(encoding="utf-8", errors="ignore")
                    if not target_name:
                        m_t = re.search(r"^\s*target\s*:\s*['\"]?([^'\"\r\n]+)", raw_txt, re.M)
                        if m_t:
                            target_name = Path(m_t.group(1).strip()).stem
                    if not ligand_name:
                        m_l = re.search(r"^\s*ligand\s*:\s*['\"]?([^'\"\r\n]+)", raw_txt, re.M)
                        if m_l:
                            ligand_name = Path(m_l.group(1).strip()).stem
                except Exception:
                    pass
                break

    return {
        "run_id": run_id,
        "origin": tag,
        "timestamp": mtime,
        "n_total": n_total,
        "n_validated": len(validated),
        "n_passed": len(passed),
        "best_plddt": round(best_plddt, 1),
        "best_score": round(best_score, 1),
        "target_name": target_name or None,
        "ligand_name": ligand_name or None,
        "run_kind": run_kind,
    }


# ──────────────────────────────────────────────────────────────────────────────
# Endpoints API
# ──────────────────────────────────────────────────────────────────────────────

async def homepage(request: Request) -> Response:
    dist_index = DIST_DIR / "index.html"
    use_legacy = request.query_params.get("legacy") == "1"
    if dist_index.is_file() and not use_legacy:
        return HTMLResponse(dist_index.read_text(encoding="utf-8"))
    index_file = STATIC_DIR / "index.html"
    return HTMLResponse(index_file.read_text(encoding="utf-8"))


async def serve_dist_asset(request: Request) -> Response:
    """Sert dynamiquement ``optobind_ai/web/dist/assets/*`` (sans redémarrage après rebuild)."""
    asset_rel = request.path_params.get("asset_path", "")
    assets_root = (DIST_DIR / "assets").resolve()
    if not assets_root.is_dir():
        return JSONResponse({"error": "Assets dist introuvables."}, status_code=404)
    cand = (assets_root / asset_rel).resolve()
    if not cand.is_relative_to(assets_root) or not cand.is_file():
        return JSONResponse({"error": "Asset introuvable."}, status_code=404)
    media_type, _ = mimetypes.guess_type(str(cand))
    return FileResponse(cand, media_type=media_type or "application/octet-stream")


async def api_schema(request: Request) -> JSONResponse:
    if export_config_json_schema is None:
        return JSONResponse(
            {"error": "Pydantic v2 requis pour exporter le schéma de configuration."},
            status_code=503,
        )
    return JSONResponse({
        "schema": export_config_json_schema(),
        "defaults": DEFAULT_CONFIG,
    })


async def api_presets_list(request: Request) -> JSONResponse:
    return JSONResponse({"presets": preset_store.list_presets()})


async def api_presets_get(request: Request) -> JSONResponse:
    preset_id = request.path_params["preset_id"]
    preset = preset_store.get_preset(preset_id)
    if preset is None:
        return JSONResponse({"error": f"Preset '{preset_id}' introuvable."}, status_code=404)
    return JSONResponse(preset)


async def api_presets_save(request: Request) -> JSONResponse:
    try:
        body = await request.json()
    except Exception:
        return JSONResponse({"error": "Corps JSON invalide."}, status_code=400)
    name = str(body.get("name", "")).strip()
    description = str(body.get("description", "")).strip()
    config = body.get("config")
    preset_id = body.get("preset_id") or body.get("id") or None
    try:
        saved = preset_store.save_preset(
            name=name,
            config=config,
            description=description,
            preset_id=str(preset_id) if preset_id else None,
        )
        return JSONResponse(saved, status_code=201)
    except PermissionError as exc:
        return JSONResponse({"error": str(exc)}, status_code=403)
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)


async def api_presets_delete(request: Request) -> JSONResponse:
    preset_id = request.path_params["preset_id"]
    try:
        deleted = preset_store.delete_preset(preset_id)
    except PermissionError as exc:
        return JSONResponse({"error": str(exc)}, status_code=403)
    if not deleted:
        return JSONResponse({"error": f"Preset '{preset_id}' introuvable."}, status_code=404)
    return JSONResponse({"deleted": preset_id})


async def api_workspace(request: Request) -> JSONResponse:
    targets_dir = PROJECT_ROOT / "inputs" / "targets"
    ligands_dir = PROJECT_ROOT / "inputs" / "ligands"
    targets_dir.mkdir(parents=True, exist_ok=True)
    ligands_dir.mkdir(parents=True, exist_ok=True)

    targets = []
    for p in sorted(
        targets_dir.glob("*.pdb"),
        key=lambda x: (-x.stat().st_mtime, x.name.lower()),
    ):
        st = p.stat()
        targets.append({
            "name": p.name,
            "path": f"inputs/targets/{p.name}",
            "n_residues": count_pdb_residues(p),
            "embedded_contigs": extract_embedded_contigs(p),
            "size_kb": round(st.st_size / 1024, 1),
            "mtime": int(st.st_mtime),
        })

    ligands = []
    for p in sorted(
        list(ligands_dir.glob("*.sdf"))
        + list(ligands_dir.glob("*.mol"))
        + list(ligands_dir.glob("*.pdb")),
        key=lambda x: (-x.stat().st_mtime, x.name.lower()),
    ):
        st = p.stat()
        ligands.append({
            "name": p.name,
            "path": f"inputs/ligands/{p.name}",
            "size_kb": round(st.st_size / 1024, 1),
            "kind": "motif_pdb" if p.suffix.lower() == ".pdb" else "sdf",
            "mtime": int(st.st_mtime),
        })

    recent_sources = []
    cache_dir = targets_dir / "_cache"
    if cache_dir.is_dir():
        for p in sorted(
            cache_dir.glob("*.pdb"),
            key=lambda x: (-x.stat().st_mtime, x.name.lower()),
        ):
            st = p.stat()
            stem = p.stem
            is_uniprot = stem.upper().startswith("AF_")
            code = stem[3:] if is_uniprot else stem.upper()
            recent_sources.append({
                "code": code,
                "name": p.name,
                "path": f"inputs/targets/_cache/{p.name}",
                "source_kind": "uniprot" if is_uniprot else "rcsb",
                "size_kb": round(st.st_size / 1024, 1),
                "mtime": int(st.st_mtime),
            })

    cfg_path = PROJECT_ROOT / "inputs" / "configs" / "default.yaml"
    cfg = load_config(cfg_path) if cfg_path.is_file() else DEFAULT_CONFIG

    colab_status = RUNTIME.check_colab(timeout=3.0) if RUNTIME.colab_url else {"connected": False, "url": ""}

    return JSONResponse({
        "targets": targets,
        "recent_sources": recent_sources,
        "ligands": ligands,
        "default_config": cfg,
        "colab": colab_status,
        "platform": sys.platform,
    })


async def api_pdb_preview(request: Request) -> JSONResponse:
    rel = request.query_params.get("path", "")
    if not rel:
        return JSONResponse({"error": "Paramètre path requis."}, status_code=400)
    cand = (PROJECT_ROOT / rel).resolve()
    if not cand.is_relative_to(PROJECT_ROOT.resolve()) or not cand.is_file():
        return JSONResponse({"error": "Fichier introuvable ou hors espace de travail."}, status_code=404)
    return JSONResponse({
        "filename": cand.name,
        "format": "cif" if cand.suffix.lower() in (".cif", ".mmcif") else "pdb",
        "pdb_text": cand.read_text(encoding="utf-8", errors="ignore"),
        "embedded_contigs": extract_embedded_contigs(cand),
    })


async def api_pdb_inspect(request: Request) -> JSONResponse:
    body = await request.json()
    source = str(body.get("source", "")).strip()
    if not source:
        return JSONResponse({"error": "Veuillez saisir un code PDB, un ID UniProt ou un fichier cible."}, status_code=400)
    try:
        cache_dir = PROJECT_ROOT / "inputs" / "targets" / "_cache"
        src_candidate = PROJECT_ROOT / source
        actual_source: str | Path = src_candidate if src_candidate.is_file() else source
        info = inspect_structure(actual_source, cache_dir=cache_dir)
        pdb_file = Path(info["resolved_pdb"])
        try:
            if pdb_file.is_file():
                os.utime(pdb_file, None)
        except OSError:
            pass
        pdb_text = pdb_file.read_text(encoding="utf-8", errors="ignore")
        return JSONResponse({**info, "pdb_text": pdb_text})
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)


async def api_pdb_build(request: Request) -> JSONResponse:
    body = await request.json()
    source = str(body.get("source", "")).strip()
    mode = str(body.get("mode", "metal_site")).strip()
    out_name = str(body.get("output_name", "")).strip()

    if not source:
        return JSONResponse({"error": "Source structurale requise."}, status_code=400)

    if not out_name:
        slug = re.sub(r"[^A-Za-z0-9_-]+", "_", Path(source).stem).lower()
        out_name = f"{slug}_{mode}.pdb"
    if not out_name.endswith(".pdb"):
        out_name += ".pdb"
    out_name = Path(out_name).name
    out_path = PROJECT_ROOT / "inputs" / "targets" / out_name

    res_range = None
    raw_range = str(body.get("residue_range", "")).strip()
    if raw_range and "-" in raw_range:
        try:
            a_s, b_s = raw_range.split("-", 1)
            res_range = (int(a_s.strip()), int(b_s.strip()))
        except ValueError:
            pass

    reporter = str(body.get("reporter_ligand", "")).strip() or None
    if reporter and (PROJECT_ROOT / reporter).is_file():
        reporter = str(PROJECT_ROOT / reporter)

    src_candidate = PROJECT_ROOT / source
    actual_source: str | Path = src_candidate if src_candidate.is_file() else source

    try:
        result = build_target_pdb(
            source=actual_source,
            output_pdb=out_path,
            mode=mode,
            metal_id=body.get("metal_id") or None,
            ligand_id=body.get("ligand_id") or None,
            reporter_ligand=reporter,
            reporter_distance=float(body.get("reporter_distance", 6.8)),
            target_chain=body.get("target_chain") or None,
            residue_range=res_range,
            pocket_cutoff=max(2.5, min(8.0, float(body.get("pocket_cutoff", 4.5)))),
            max_anchor_residues=max(0, min(12, int(body.get("max_anchor_residues", 4)))),
            min_length=int(body.get("min_length", 120)),
            max_length=int(body.get("max_length", 150)),
            cache_dir=PROJECT_ROOT / "inputs" / "targets" / "_cache",
        )
        rel_out = f"inputs/targets/{out_path.name}"
        rel_sdf = None
        if result.ligand_sdf and result.ligand_sdf.is_file():
            try:
                rel_sdf = result.ligand_sdf.resolve().relative_to(PROJECT_ROOT.resolve()).as_posix()
            except ValueError:
                dst_sdf = PROJECT_ROOT / "inputs" / "ligands" / result.ligand_sdf.name
                shutil.copy2(result.ligand_sdf, dst_sdf)
                rel_sdf = f"inputs/ligands/{dst_sdf.name}"

        payload = result.to_dict()
        payload["output_pdb"] = rel_out
        payload["ligand_sdf"] = rel_sdf
        payload["pdb_text"] = out_path.read_text(encoding="utf-8", errors="ignore")
        return JSONResponse(payload)
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)


async def api_upload_file(request: Request) -> JSONResponse:
    body = await request.json()
    kind = body.get("kind", "target")
    fname = Path(str(body.get("filename", "uploaded.pdb"))).name
    content_b64 = body.get("content_b64", "")
    if not content_b64:
        return JSONResponse({"error": "Contenu de fichier vide."}, status_code=400)

    folder = "targets" if kind == "target" else "ligands"
    dest = PROJECT_ROOT / "inputs" / folder / fname
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(base64.b64decode(content_b64))
    if kind == "target" and dest.suffix.lower() in (".cif", ".mmcif"):
        dest = fetch_structure(dest, cache_dir=PROJECT_ROOT / "inputs" / "targets")
    return JSONResponse({
        "name": dest.name,
        "path": f"inputs/{folder}/{dest.name}",
    })


async def api_fetch_pubchem_ligand(request: Request) -> JSONResponse:
    body = await request.json()
    query = str(body.get("query", "")).strip()
    if not query:
        return JSONResponse({"error": "Nom chimique, CID ou SMILES requis."}, status_code=400)
    try:
        slug = re.sub(r"[^A-Za-z0-9_-]+", "_", query)[:32].strip("_") or "ligand"
        out_sdf = PROJECT_ROOT / "inputs" / "ligands" / f"{slug}.sdf"
        sdf_p, atoms = fetch_ligand_3d(query, output_sdf=out_sdf)
        return JSONResponse({
            "name": sdf_p.name,
            "path": f"inputs/ligands/{sdf_p.name}",
            "n_heavy_atoms": len(atoms),
        })
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)


# ──────────────────────────────────────────────────────────────────────────────
# Pont Google Colab GPU
# ──────────────────────────────────────────────────────────────────────────────

async def api_colab_connect(request: Request) -> JSONResponse:
    body = await request.json()
    url = str(body.get("url", "")).strip().rstrip("/")
    token = str(body.get("token", "")).strip()
    if not url:
        return JSONResponse({"error": "URL du tunnel Colab requise."}, status_code=400)
    if not url.startswith(("http://", "https://")):
        url = "https://" + url

    RUNTIME.colab_url = url
    RUNTIME.colab_token = token
    status = RUNTIME.check_colab(timeout=8.0)
    if status.get("connected"):
        RUNTIME.save_bridge_state()
        return JSONResponse(status)
    return JSONResponse(status, status_code=502)


async def api_colab_disconnect(request: Request) -> JSONResponse:
    RUNTIME.colab_url = ""
    RUNTIME.colab_token = ""
    RUNTIME.save_bridge_state()
    return JSONResponse({"connected": False, "url": ""})


async def api_colab_status(request: Request) -> JSONResponse:
    return JSONResponse(RUNTIME.check_colab(timeout=5.0))


# ──────────────────────────────────────────────────────────────────────────────
# Lancement et Suivi des Jobs Pipeline (Colab GPU / Local WSL2 / Dry-Run)
# ──────────────────────────────────────────────────────────────────────────────

_ANSI_RE = re.compile(r"\x1b\[[0-9;]*[a-zA-Z]")


def _strip_ansi(s: str) -> str:
    return _ANSI_RE.sub("", s)


def _stage_from_log_line(line: str, cur_stage: str, cur_pct: int) -> tuple[str, int]:
    """Détecte les 11 étapes du pipeline OptoBind-AI depuis les logs temps réel."""
    if "Pipeline OptoBind-AI terminé avec succès" in line or "Pipeline terminé avec succès" in line or "Run terminé avec succès" in line:
        return "completed", 100
    if "MODULE 4" in line or "OpenMM Relaxation" in line or "Mini-MD" in line or "Solubilité Protein-Sol" in line or "RAPPORT :" in line or "Rapport sauvegardé" in line:
        return "md_reporting", max(cur_pct, 94)
    if "MODULE 3quater" in line or "BOLTZ-2 MATURATION" in line or "Maturation Poche" in line:
        return "maturation", max(cur_pct, 88)
    if "MODULE 3ter" in line or "BOLTZ-2 BATCH" in line or "Validation Orthogonale & Affinité Boltz-2" in line:
        return "boltz2", max(cur_pct, 82)
    if "MULTI-STATE SWITCH" in line or "Multi-State Switch" in line or "SWITCH DESIGN" in line or "Design Négatif" in line:
        return "switch_design", max(cur_pct, 76)
    if "MODULE 3bis" in line or "ALLOSTERY BATCH" in line or "Validation Allostérique" in line:
        return "allostery", max(cur_pct, 70)
    if "[Allostery " in line and "terminé" in line:
        return cur_stage, min(75, cur_pct + 2)
    if "MODULE 3-Refine" in line or "AUTO-REFINE" in line or "SolubleMPNN" in line:
        return "auto_refine", max(cur_pct, 64)
    if "Haute Précision" in line or "Chai-1 HQ" in line or "MODULE 3" in line or "Validation (" in line:
        if "Express" in line:
            return "chai_express", max(cur_pct, 46)
        return "chai_hq", max(cur_pct, 55)
    if "Express" in line and ("Chai" in line or "Entonnoir" in line or "Passe 1" in line):
        return "chai_express", max(cur_pct, 46)
    if "pLDDT=" in line and ("PASS" in line or "FAIL" in line):
        return cur_stage, min(63, cur_pct + 4)
    if "Smart Pre-Filter" in line or "Pre-Filter" in line:
        return "prefilter", max(cur_pct, 36)
    if "MODULE 2" in line or "Séquençage" in line or "LigandMPNN" in line or "ProteinMPNN" in line:
        return "ligandmpnn", max(cur_pct, 26)
    if "MODULE 1" in line or "Scaffolding" in line or "BoltzGen" in line or "RFdiffusion" in line or "BindCraft" in line:
        return "boltzgen", max(cur_pct, 10)
    if "Scaffold [" in line:
        return cur_stage, min(24, cur_pct + 4)
    return cur_stage, cur_pct


def _deep_merge_dicts(base: dict[str, Any], overrides: dict[str, Any]) -> dict[str, Any]:
    merged = json.loads(json.dumps(base))
    for k, v in overrides.items():
        if isinstance(v, dict) and isinstance(merged.get(k), dict):
            merged[k] = _deep_merge_dicts(merged[k], v)
        else:
            merged[k] = v
    return merged


def _serialize_job_status(run_id: str, job: dict[str, Any], offset: int = 0) -> dict[str, Any]:
    logs = job["logs"]
    end_t = job["finished_at"] or time.time()
    out: dict[str, Any] = {
        "run_id": run_id,
        "mode": job["mode"],
        "status": job["status"],
        "stage": job["stage"],
        "progress_pct": job["progress_pct"],
        "elapsed_sec": round(end_t - job["started_at"], 1),
        "started_at": job["started_at"],
        "finished_at": job["finished_at"],
        "logs": logs[offset:] if offset < len(logs) else [],
        "next_offset": len(logs),
    }
    if job.get("target"):
        out["target"] = job["target"]
    if job.get("ligand"):
        out["ligand"] = job["ligand"]
    if job.get("config"):
        out["config"] = job["config"]
    if job.get("is_reconstructed"):
        out["is_reconstructed"] = True
    if job.get("run_kind"):
        out["run_kind"] = job["run_kind"]
    if job.get("lead_opt_parent"):
        out["lead_opt_parent"] = job["lead_opt_parent"]
    if job.get("skip_validation"):
        out["skip_validation"] = True
    return out


def _persist_job_logs(run_id: str, job_state: dict[str, Any]) -> None:
    """Sauvegarde les logs complets et métadonnées d'un run sur disque pour consultation historique."""
    try:
        logs = [str(x) for x in (job_state.get("logs") or [])]
        logs_dir = PROJECT_ROOT / "outputs" / "logs"
        logs_dir.mkdir(parents=True, exist_ok=True)
        if logs:
            (logs_dir / f"{run_id}.log").write_text("\n".join(logs) + "\n", encoding="utf-8")
        run_dir = PROJECT_ROOT / "outputs" / run_id
        if run_dir.is_dir():
            if logs:
                (run_dir / "run.log").write_text("\n".join(logs) + "\n", encoding="utf-8")
            end_t = job_state.get("finished_at") or time.time()
            started_t = float(job_state.get("started_at") or end_t)
            meta = {
                "run_id": run_id,
                "mode": job_state.get("mode", "local_wsl"),
                "status": job_state.get("status", "completed"),
                "stage": job_state.get("stage", "completed"),
                "progress_pct": job_state.get("progress_pct", 100),
                "started_at": started_t,
                "finished_at": end_t,
                "elapsed_sec": round(max(0.0, end_t - started_t), 1),
                "target": job_state.get("target") or "",
                "ligand": job_state.get("ligand") or "",
                "run_kind": job_state.get("run_kind") or "de_novo",
                "lead_opt_parent": job_state.get("lead_opt_parent") or "",
                "skip_validation": bool(job_state.get("skip_validation", False)),
            }
            (run_dir / "run_meta.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


def _estimate_elapsed_from_logs(lines: list[str]) -> float:
    """Estime la durée totale (secondes) à partir des horodatages HH:MM:SS en début de ligne."""
    first_s: int | None = None
    last_s: int | None = None
    day_offset = 0
    prev_s: int | None = None
    ts_re = re.compile(r"^\s*\[?(\d{2}):(\d{2}):(\d{2})\]?")
    for line in lines:
        m = ts_re.match(line)
        if not m:
            continue
        sec = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3))
        if prev_s is not None and sec + 3600 < prev_s:
            day_offset += 86400
        prev_s = sec
        total_s = sec + day_offset
        if first_s is None:
            first_s = total_s
        last_s = total_s
    if first_s is not None and last_s is not None and last_s >= first_s:
        return float(last_s - first_s)
    return 0.0


def _safe_float_cell(row: dict[str, Any], key: str) -> float | None:
    raw = row.get(key)
    if raw is None:
        return None
    s = str(raw).strip()
    if not s or s.lower() in ("nan", "none", "n/a", "-"):
        return None
    if s.endswith("%"):
        s = s[:-1].strip()
    try:
        val = float(s)
        return val if math.isfinite(val) else None
    except ValueError:
        return None


def _reconstruct_historical_logs(
    run_id: str,
    run_dir: Path,
    cfg_dict: dict[str, Any] | None,
) -> tuple[list[str], str, str]:
    """Reconstruit un journal structuré 100 % fidèle depuis report.csv, md_validation.csv et pdbs/."""
    lines: list[str] = []
    inputs_dir = run_dir / "inputs"
    target_name = ""
    ligand_name = ""
    if inputs_dir.is_dir():
        pdbs = sorted(inputs_dir.glob("*.pdb"))
        ligs = sorted(list(inputs_dir.glob("*.sdf")) + list(inputs_dir.glob("*.mol")))
        if pdbs:
            target_name = pdbs[0].name
        if ligs:
            ligand_name = ligs[0].name
    if not target_name and isinstance(cfg_dict, dict):
        target_name = Path(str((cfg_dict.get("inputs") or {}).get("target") or "")).name
    if not ligand_name and isinstance(cfg_dict, dict):
        ligand_name = Path(str((cfg_dict.get("inputs") or {}).get("ligand") or "")).name

    lines.append(f"00:00:00  INFO      OptoBind-AI  |  Run ID : {run_id} (archive reconstruite depuis les rapports)")
    if target_name:
        lines.append(f"00:00:00  INFO      [INPUT] Cible (target) : {target_name}  ✓")
    if ligand_name:
        lines.append(f"00:00:00  INFO      [INPUT] Fluorophore (ligand) : {ligand_name}  ✓")

    is_lead_opt_run = run_id.lower().startswith("opt_")

    # 1. Squelettes générés (Module 1 — ignoré en Lead Optimization)
    pdbs_dir = run_dir / "pdbs"
    base_scaffolds: list[Path] = []
    if pdbs_dir.is_dir() and not is_lead_opt_run:
        for p in sorted(pdbs_dir.glob("*.pdb")):
            m_idx = re.search(r"scaffold_(\d+)\.pdb$", p.name, re.IGNORECASE)
            if m_idx and int(m_idx.group(1)) < 100:
                base_scaffolds.append(p)
    if base_scaffolds:
        lines.append("00:01:00  INFO      ┌─ MODULE 1 : Génération 3D (BoltzGen) ────────────────────")
        for sp in base_scaffolds:
            n_aa = 0
            n_het = 0
            try:
                seen_res: set[tuple[str, str]] = set()
                for raw_l in sp.read_text(encoding="utf-8", errors="ignore").splitlines():
                    if raw_l.startswith("ATOM  ") and raw_l[12:16].strip() == "CA":
                        seen_res.add((raw_l[21:22], raw_l[22:26]))
                    elif raw_l.startswith("HETATM") and raw_l[17:20].strip() != "HOH":
                        n_het += 1
                n_aa = len(seen_res)
            except Exception:
                pass
            lines.append(
                f"00:02:00  INFO        ✓ [BOLTZGEN] {sp.name} prêt ({n_aa} AA, {n_het} atomes HETATM conservés)"
            )
        lines.append(f"00:02:01  INFO      └─ Scaffolding terminé — {len(base_scaffolds)} squelettes générés.")

    # 2. Séquences conçues (Module 2)
    fasta_dir = run_dir / "fasta"
    fasta_count = len(list(fasta_dir.glob("*.fasta"))) if fasta_dir.is_dir() else 0

    # 3. Chargement report.csv et md_validation.csv
    report_csv = run_dir / "reports" / "report.csv"
    rows: list[dict[str, Any]] = []
    if report_csv.is_file():
        try:
            with report_csv.open("r", encoding="utf-8-sig", newline="") as fh:
                rows = list(csv.DictReader(fh))
        except Exception:
            rows = []

    if is_lead_opt_run:
        lines.append(f"00:00:01  INFO      ┌─ MODE LEAD OPTIMIZATION : Archive {run_id} ─")
    elif fasta_count > 0 or rows:
        lines.append("00:02:10  INFO      ┌─ MODULE 2 : Séquençage (LigandMPNN) ───────────────────")
        lines.append(f"00:02:20  INFO      └─ Séquençage terminé — {max(fasta_count, len(rows))} séquences optimisées.")

    def _scaf_num(row: dict[str, Any]) -> int:
        raw_idx = _safe_float_cell(row, "scaffold_index")
        if raw_idx is not None:
            return int(raw_idx)
        m = re.search(r"scaffold_(\d+)", str(row.get("variant_name") or ""), re.IGNORECASE)
        return int(m.group(1)) if m else 0

    def _fmt_chai_line(i: int, tot: int, row: dict[str, Any]) -> str:
        vname = str(row.get("variant_name") or f"variant_{i}")
        plddt = _safe_float_cell(row, "plddt_mean")
        ptm = _safe_float_cell(row, "ptm")
        iptm = _safe_float_cell(row, "iptm")
        pae = _safe_float_cell(row, "pae_inter")
        dsasa = _safe_float_cell(row, "delta_sasa")
        rmsd = _safe_float_cell(row, "rmsd_angstrom")
        mrmsd = _safe_float_cell(row, "motif_rmsd_angstrom")
        met_lig = _safe_float_cell(row, "target_reporter_dist_a")
        clashes = _safe_float_cell(row, "n_steric_clashes")
        photo = _safe_float_cell(row, "photophysics_score")
        passed = str(row.get("passed") or "").strip().lower() == "true"
        verdict = "✓ PASS" if passed else "✗ FAIL"
        parts = [f"✓ [Chai-1 {i}/{tot}] {vname} replié → {verdict}"]
        if plddt is not None:
            parts.append(f"pLDDT={plddt:.1f}")
        if ptm is not None:
            parts.append(f"pTM={ptm:.3f}")
        if iptm is not None:
            parts.append(f"ipTM={iptm:.3f}")
        if pae is not None:
            parts.append(f"PAE={pae:.1f} Å")
        if dsasa is not None:
            parts.append(f"ΔSASA={dsasa:.0f} Å²")
        if rmsd is not None:
            parts.append(f"RMSD={rmsd:.2f} Å")
        if clashes is not None:
            parts.append(f"clashes={int(clashes)}")
        if photo is not None:
            parts.append(f"Photo={photo:.1f}")
        extra: list[str] = []
        if mrmsd is not None:
            extra.append(f"mRMSD={mrmsd:.2f} Å")
        if met_lig is not None:
            extra.append(f"Met-Lig={met_lig:.1f} Å")
        if extra:
            parts.append("[" + " | ".join(extra) + "]")
        return "00:05:00  INFO           " + "  |  ".join(parts)

    def _fmt_allostery_line(row: dict[str, Any]) -> str:
        vname = str(row.get("variant_name") or "")
        sw = _safe_float_cell(row, "allosteric_switch_score")
        dbur = _safe_float_cell(row, "delta_burial_pct")
        diptm = _safe_float_cell(row, "delta_iptm_on_off")
        dphoto = _safe_float_cell(row, "delta_photophysics_on_off")
        prmsd = _safe_float_cell(row, "holo_apo_pocket_rmsd")
        sel = _safe_float_cell(row, "selectivity_margin")
        parts = [f"✓ {vname}", f"Switch={sw:.1f}/100" if sw is not None else "Switch=0.0/100"]
        if dbur is not None:
            parts.append(f"ΔBurial={dbur:+.1f}%")
        if diptm is not None:
            parts.append(f"ΔipTM(ON/OFF)={diptm:+.2f}")
        if dphoto is not None:
            parts.append(f"ΔPhoto={dphoto:+.1f}")
        if prmsd is not None:
            parts.append(f"PocketΔRMSD={prmsd:.2f} Å")
        if sel is not None:
            parts.append(f"Sel(Mg2+)={sel:+.2f}")
        return "00:10:00  INFO          " + " | ".join(parts)

    def _fmt_boltz2_line(row: dict[str, Any]) -> str:
        vname = str(row.get("variant_name") or "")
        cons = _safe_float_cell(row, "boltz2_consensus_score")
        b2_rmsd = _safe_float_cell(row, "boltz2_chai_rmsd")
        lig_d = _safe_float_cell(row, "boltz2_ligand_shift_a")
        met_d = _safe_float_cell(row, "boltz2_metal_shift_a")
        b2_iptm = _safe_float_cell(row, "boltz2_iptm")
        prob = _safe_float_cell(row, "boltz2_bind_prob")
        dg = _safe_float_cell(row, "boltz2_delta_g_kcal")
        kd = _safe_float_cell(row, "boltz2_kd_um")
        dprob = _safe_float_cell(row, "boltz2_delta_bind_prob")
        ddg = _safe_float_cell(row, "boltz2_delta_delta_g_kcal")
        kdr = _safe_float_cell(row, "boltz2_kd_ratio_apo_holo")
        parts = [f"✓ {vname}"]
        if cons is not None:
            parts.append(f"Consensus={cons:.1f}/100")
        if b2_rmsd is not None:
            parts.append(f"RMSD(Chai↔B2)={b2_rmsd:.2f} Å")
        if lig_d is not None:
            parts.append(f"LigΔ={lig_d:.2f} Å")
        if met_d is not None:
            parts.append(f"MetΔ={met_d:.2f} Å")
        if b2_iptm is not None:
            parts.append(f"B2_ipTM={b2_iptm:.3f}")
        if prob is not None:
            parts.append(f"P(bind)={prob:.2f}")
        if dg is not None and kd is not None:
            parts.append(f"ΔG={dg:.2f} kcal/mol (Kd={kd:.3f} µM)")
        elif kd is not None:
            parts.append(f"Kd={kd:.3f} µM")
        if dprob is not None:
            parts.append(f"ΔP(bind)={dprob:+.2f}")
        if ddg is not None:
            parts.append(f"ΔΔG={ddg:+.2f} kcal/mol")
        if kdr is not None:
            parts.append(f"Kd_Apo/Holo={kdr:.1f}×")
        return "00:15:00  INFO          " + " | ".join(parts)

    base_rows = [r for r in rows if _scaf_num(r) < 100]
    refine_rows = [r for r in rows if 100 <= _scaf_num(r) < 200]
    switch_rows = [r for r in rows if 200 <= _scaf_num(r) < 300]
    mat_rows = [r for r in rows if _scaf_num(r) >= 300]

    if base_rows and not is_lead_opt_run:
        lines.append("00:04:00  INFO      ┌─ MODULE 3 : Validation (AlphaFold 3 / Chai-1) ──────────")
        for idx_r, row in enumerate(base_rows, 1):
            lines.append(_fmt_chai_line(idx_r, len(base_rows), row))

    if refine_rows:
        lines.append("00:08:00  INFO      ┌─ MODULE 3-Refine : Affinement Itératif (Auto-Refine) ───")
        for idx_r, row in enumerate(refine_rows, 1):
            lines.append(_fmt_chai_line(idx_r, len(refine_rows), row))

    allo_rows = [r for r in (base_rows + refine_rows) if _safe_float_cell(r, "allosteric_switch_score") is not None]
    if allo_rows:
        lines.append("00:10:00  INFO      ┌─ MODULE 3bis : Allostérie ON/OFF (Apo/Holo) ────────────")
        lines.append(f"00:10:00  INFO        ▸ Validation Allostérique ON/OFF ({len(allo_rows)} candidat(s))")
        for row in allo_rows:
            lines.append(_fmt_allostery_line(row))

    if switch_rows:
        lines.append("00:12:00  INFO      ┌─ MODULE 3bis-Switch : Design Multi-États ON/OFF ────────")
        for idx_r, row in enumerate(switch_rows, 1):
            lines.append(_fmt_chai_line(idx_r, len(switch_rows), row))
            if _safe_float_cell(row, "allosteric_switch_score") is not None:
                lines.append(_fmt_allostery_line(row))

    b2_rows = [
        r for r in (base_rows + refine_rows + switch_rows)
        if _safe_float_cell(r, "boltz2_consensus_score") is not None or _safe_float_cell(r, "boltz2_bind_prob") is not None
    ]
    if b2_rows:
        lines.append("00:15:00  INFO      ┌─ MODULE 3ter : Boltz-2 (Consensus Orthogonal & Affinité ΔG/Kd) ─")
        for row in b2_rows:
            lines.append(_fmt_boltz2_line(row))

    if mat_rows:
        lines.append("00:20:00  INFO      ┌─ MODULE 3quater : Maturation Poche guidée par Boltz-2 ──")
        lines.append(f"00:20:00  INFO        ▸ [BOLTZ-2 MATURATION Cycle 1/1] {len(mat_rows)} mutant(s) promu(s)")
        for idx_r, row in enumerate(mat_rows, 1):
            if _safe_float_cell(row, "boltz2_consensus_score") is not None or _safe_float_cell(row, "boltz2_bind_prob") is not None:
                lines.append(_fmt_boltz2_line(row))
            lines.append(_fmt_chai_line(idx_r, len(mat_rows), row))
            if _safe_float_cell(row, "allosteric_switch_score") is not None:
                lines.append(_fmt_allostery_line(row))

    # 4. Gate Anti-Illusion (aligner le statut final PASS/FAIL exactement sur report.csv)
    demoted_rows = [r for r in rows if str(r.get("passed") or "").strip().lower() != "true"]
    for row in demoted_rows:
        vname = str(row.get("variant_name") or "").strip()
        if vname:
            lines.append(f"00:24:59  WARNING     🛡️ [GATE ANTI-ILLUSION] {vname} rétrogradé PASS → FAIL : archive report.csv")

    # 5. Module 4 — OpenMM MD & Rapport (uniquement si md_validation.csv existe)
    md_csv = run_dir / "reports" / "md_validation.csv"
    if md_csv.is_file():
        lines.append("00:25:00  INFO      ┌─ MODULE 4 : OpenMM Relaxation & Mini-MD 310 K (Holo/Apo) ─")
        try:
            with md_csv.open("r", encoding="utf-8-sig", newline="") as fh:
                md_rows = list(csv.DictReader(fh))
            for idx_m, mrow in enumerate(md_rows, 1):
                vname = str(mrow.get("variant_name") or "")
                md_sc = _safe_float_cell(mrow, "md_stability_score")
                h_prot = _safe_float_cell(mrow, "md_holo_prot_rmsd_a")
                h_lig = _safe_float_cell(mrow, "md_holo_lig_rmsd_a")
                h_photo = _safe_float_cell(mrow, "md_holo_photo_mean")
                a_lig = _safe_float_cell(mrow, "md_apo_lig_rmsd_a")
                d_lig = _safe_float_cell(mrow, "md_delta_lig_rmsd_a")
                h_twist = _safe_float_cell(mrow, "md_holo_twist_mean_deg")
                h_planar = _safe_float_cell(mrow, "md_holo_planar_pct")
                a_twist = _safe_float_cell(mrow, "md_apo_twist_mean_deg")
                cl = _safe_float_cell(mrow, "md_clashes_post_min")
                plat = str(mrow.get("md_platform") or "CUDA")
                solv = str(mrow.get("md_solvent_model") or "").strip()
                solv_prefix = f"{solv} | " if solv else ""
                holo_bits = []
                if h_prot is not None:
                    holo_bits.append(f"Prot={h_prot:.2f} Å")
                if h_lig is not None:
                    holo_bits.append(f"Lig={h_lig:.2f} Å")
                if h_photo is not None:
                    holo_bits.append(f"Photo={h_photo:.1f}")
                if h_twist is not None:
                    holo_bits.append(
                        f"Twist={h_twist:.1f}° [{h_planar:.0f}% plan]"
                        if h_planar is not None
                        else f"Twist={h_twist:.1f}°"
                    )
                if cl is not None:
                    holo_bits.append(f"Clash={int(cl)}")
                apo_bits = []
                if a_lig is not None:
                    dl_s = f", ΔLig={d_lig:+.2f} Å" if d_lig is not None else ""
                    apo_bits.append(f"Lig={a_lig:.2f} Å{dl_s}")
                if a_twist is not None and h_twist is not None:
                    apo_bits.append(f"Twist={a_twist:.1f}° (Δ{a_twist - h_twist:+.1f}°)")
                apo_str = f" | Apo({', '.join(apo_bits)})" if apo_bits else ""
                lines.append(
                    f"00:30:00  INFO          ✓ [MD {idx_m}/{len(md_rows)} | {solv_prefix}{plat}] {vname} | "
                    f"MD_Score={(md_sc if md_sc is not None else 0.0):.1f}/100 | Holo({', '.join(holo_bits)}){apo_str}"
                )
        except Exception:
            pass
    if report_csv.is_file():
        lines.append("00:31:00  INFO      ┌─ RAPPORT : Génération du rapport de validation ─────────────")
        lines.append(f"00:31:00  INFO      └─ Rapport sauvegardé : {report_csv.as_posix()}")
    lines.append(f"00:31:00  INFO      ✓  Pipeline OptoBind-AI terminé avec succès. Run ID : {run_id}")
    return lines, target_name, ligand_name


def _load_historical_job_status(run_id: str, offset: int = 0) -> dict[str, Any] | None:
    """Charge la télémétrie complète d'un run terminé sur disque (logs verbatim ou reconstruits)."""
    runs_map = _discover_run_directories()
    run_dir: Path | None = None
    origin = "Local"
    if run_id in runs_map:
        run_dir, origin = runs_map[run_id]
    else:
        cand_dir = PROJECT_ROOT / "outputs" / run_id
        if cand_dir.is_dir():
            run_dir = cand_dir
            origin = "Colab Sync" if (cand_dir / ".synced_from_colab").is_file() else "Local"

    if run_dir is None or not run_dir.is_dir():
        return None

    # Charger config YAML du snapshot si présent
    cfg_dict: dict[str, Any] | None = None
    inputs_dir = run_dir / "inputs"
    for c_path in [
        inputs_dir / "config.yaml",
        inputs_dir / "default.yaml",
        *(sorted(inputs_dir.glob("*.yaml")) if inputs_dir.is_dir() else []),
        PROJECT_ROOT / "outputs" / "_job_configs" / f"{run_id}.yaml",
    ]:
        if c_path.is_file():
            try:
                loaded = yaml.safe_load(c_path.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    cfg_dict = loaded
                    break
            except Exception:
                continue

    meta: dict[str, Any] = {}
    meta_file = run_dir / "run_meta.json"
    if meta_file.is_file():
        try:
            meta = json.loads(meta_file.read_text(encoding="utf-8"))
        except Exception:
            meta = {}

    # Priorité 1 : logs verbatim persistés sur disque
    raw_lines: list[str] = []
    is_reconstructed = False
    for log_cand in [run_dir / "run.log", PROJECT_ROOT / "outputs" / "logs" / f"{run_id}.log"]:
        if log_cand.is_file():
            try:
                txt = log_cand.read_text(encoding="utf-8", errors="replace").splitlines()
                if len(txt) >= 5:
                    raw_lines = [_strip_ansi(x) for x in txt]
                    break
            except Exception:
                continue

    target_name = str(meta.get("target") or "")
    ligand_name = str(meta.get("ligand") or "")
    if not target_name and inputs_dir.is_dir():
        pdbs = sorted(inputs_dir.glob("*.pdb"))
        if pdbs:
            target_name = pdbs[0].name
    if not ligand_name and inputs_dir.is_dir():
        ligs = sorted(list(inputs_dir.glob("*.sdf")) + list(inputs_dir.glob("*.mol")))
        if ligs:
            ligand_name = ligs[0].name

    if not raw_lines:
        raw_lines, rec_tgt, rec_lig = _reconstruct_historical_logs(run_id, run_dir, cfg_dict)
        is_reconstructed = True
        if not target_name:
            target_name = rec_tgt
        if not ligand_name:
            ligand_name = rec_lig

    has_report = (run_dir / "reports" / "report.csv").is_file()
    status = str(meta.get("status") or ("completed" if has_report else "failed"))
    stage = str(meta.get("stage") or ("completed" if status == "completed" else "failed"))
    elapsed = float(meta.get("elapsed_sec") or 0.0)
    if elapsed <= 0.0 and not is_reconstructed:
        elapsed = _estimate_elapsed_from_logs(raw_lines)
    mode = str(meta.get("mode") or ("colab" if origin == "Colab Sync" else "local_wsl"))
    run_kind = str(meta.get("run_kind") or "")
    lead_opt_parent = str(meta.get("lead_opt_parent") or "")
    skip_validation = bool(meta.get("skip_validation", False))
    if not run_kind:
        joined_head = "\n".join(raw_lines[:40])
        if run_id.lower().startswith("opt_") or "MODE LEAD OPTIMIZATION" in joined_head or "--lead-opt-bundle" in joined_head:
            run_kind = "lead_opt"
        elif "--skip-validation" in joined_head or "[SKIP] Étape de validation AlphaFold ignorée" in "\n".join(raw_lines):
            run_kind = "skip_validation"
            skip_validation = True
        else:
            run_kind = "de_novo"
    if run_kind == "lead_opt" and not lead_opt_parent:
        for ln in raw_lines[:40]:
            m_par = re.search(r"Reprise directe depuis\s+([^\s─]+)", ln)
            if m_par:
                lead_opt_parent = m_par.group(1).strip()
                break

    return {
        "run_id": run_id,
        "mode": mode,
        "status": status,
        "stage": stage,
        "progress_pct": 100 if status == "completed" else int(meta.get("progress_pct") or 0),
        "elapsed_sec": round(elapsed, 1),
        "started_at": meta.get("started_at"),
        "finished_at": meta.get("finished_at"),
        "logs": raw_lines[offset:] if offset < len(raw_lines) else [],
        "next_offset": len(raw_lines),
        "target": target_name or None,
        "ligand": ligand_name or None,
        "config": cfg_dict,
        "is_reconstructed": is_reconstructed,
        "run_kind": run_kind,
        "lead_opt_parent": lead_opt_parent or None,
        "skip_validation": skip_validation,
    }


def _to_project_rel_or_abs(path: Path) -> str:
    try:
        return path.resolve().relative_to(PROJECT_ROOT.resolve()).as_posix()
    except ValueError:
        return str(path.resolve())


def _resolve_embedded_reporter_sdf(target_path: Path) -> Path | None:
    """Lit REMARK OPTOBIND REPORTER_SDF dans un PDB cible si aucun ligand externe n'est choisi."""
    try:
        for line in target_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            if not line.startswith("REMARK"):
                continue
            m = re.search(r"OPTOBIND\s+REPORTER_SDF\s*:\s*(\S+)", line)
            if m:
                cand = (PROJECT_ROOT / m.group(1).strip()).resolve()
                if cand.is_file():
                    return cand
    except Exception:
        pass
    return None


def _launch_job(
    *,
    run_id: str,
    exec_mode: str,
    cfg_dict: dict[str, Any],
    target_path: Path,
    ligand_path: Path | None,
    skip_val: bool = False,
    lead_opt_bundle: dict[str, Any] | None = None,
) -> JSONResponse:
    run_id = re.sub(r"[^A-Za-z0-9_-]+", "_", str(run_id))
    cfg_yaml_str = yaml.safe_dump(cfg_dict, sort_keys=False, allow_unicode=True)

    # ── MODE 1 : Exécution GPU distante sur Google Colab ─────────────────────
    if exec_mode == "colab":
        if not RUNTIME.colab_url:
            return JSONResponse(
                {"error": "Aucun runtime Google Colab connecté. Connectez l'URL du Worker Colab ou choisissez le mode Local / Dry-Run."},
                status_code=400,
            )

        payload: dict[str, Any] = {
            "run_id": run_id,
            "config_yaml": cfg_yaml_str,
            "target_filename": target_path.name,
            "target_b64": base64.b64encode(target_path.read_bytes()).decode("ascii"),
            "no_ligand": ligand_path is None,
            "dry_run": False,
            "skip_validation": skip_val,
        }
        if ligand_path is not None:
            payload["ligand_filename"] = ligand_path.name
            payload["ligand_b64"] = base64.b64encode(ligand_path.read_bytes()).decode("ascii")
        if lead_opt_bundle is not None:
            payload["lead_opt_bundle"] = lead_opt_bundle
        try:
            r = requests.post(
                f"{RUNTIME.colab_url.rstrip('/')}/api/worker/jobs",
                headers=RUNTIME.colab_headers(),
                json=payload,
                timeout=15.0,
            )
            if r.status_code != 200:
                err_msg = r.json().get("error", r.text) if r.text else f"HTTP {r.status_code}"
                return JSONResponse({"error": f"Erreur Colab Worker : {err_msg}"}, status_code=r.status_code)
        except Exception as exc:
            return JSONResponse({"error": f"Impossible de joindre Google Colab : {exc}"}, status_code=502)

        run_kind = "lead_opt" if lead_opt_bundle is not None else ("skip_validation" if skip_val else "de_novo")
        lead_opt_parent = str(lead_opt_bundle.get("candidate_name") or "") if lead_opt_bundle is not None else ""
        job_state: dict[str, Any] = {
            "run_id": run_id,
            "mode": "colab",
            "status": "running",
            "stage": "initializing",
            "progress_pct": 5,
            "started_at": time.time(),
            "finished_at": None,
            "target": target_path.name,
            "ligand": ligand_path.name if ligand_path else "",
            "config": cfg_dict,
            "run_kind": run_kind,
            "lead_opt_parent": lead_opt_parent,
            "skip_validation": bool(skip_val),
            "logs": [f"[COLAB BRIDGE] Job {run_id} transmis au GPU distant ({RUNTIME.colab_url})."],
            "proc": None,
        }
        RUNTIME.jobs[run_id] = job_state

        def _poll_colab_job() -> None:
            remote_offset = 0
            while True:
                try:
                    pr = requests.get(
                        f"{RUNTIME.colab_url.rstrip('/')}/api/worker/jobs/{run_id}?offset={remote_offset}",
                        headers=RUNTIME.colab_headers(),
                        timeout=10.0,
                    )
                    if pr.status_code == 200:
                        pdata = pr.json()
                        new_lines = [_strip_ansi(x) for x in pdata.get("logs", [])]
                        if new_lines:
                            job_state["logs"].extend(new_lines)
                        remote_offset = int(pdata.get("next_offset", remote_offset))
                        job_state["stage"] = pdata.get("stage", job_state["stage"])
                        job_state["progress_pct"] = pdata.get("progress_pct", job_state["progress_pct"])

                        r_status = pdata.get("status", "running")
                        if r_status in ("completed", "failed", "cancelled"):
                            if r_status == "completed":
                                job_state["logs"].append("[COLAB BRIDGE] Téléchargement automatique des structures 3D et rapports depuis Colab...")
                                _sync_colab_archive(run_id, job_state)
                            job_state["status"] = r_status
                            job_state["finished_at"] = time.time()
                            _persist_job_logs(run_id, job_state)
                            break
                except Exception as exc:
                    job_state["logs"].append(f"[COLAB BRIDGE WARN] Interruption momentanée flux : {exc}")
                time.sleep(1.2)

        threading.Thread(target=_poll_colab_job, daemon=True).start()
        return JSONResponse({"run_id": run_id, "status": "running", "mode": "colab"})

    # ── MODE 2 & 3 : Exécution Locale (WSL2 GPU/CPU ou Simulation Dry-Run) ───
    run_cfg_dir = PROJECT_ROOT / "outputs" / "_job_configs"
    run_cfg_dir.mkdir(parents=True, exist_ok=True)
    cfg_file = run_cfg_dir / f"{run_id}.yaml"
    cfg_file.write_text(cfg_yaml_str, encoding="utf-8")

    lead_opt_arg: str | None = None
    if lead_opt_bundle is not None:
        lo_dir = run_cfg_dir / f"{run_id}_lead_opt"
        lo_dir.mkdir(parents=True, exist_ok=True)
        lo_json: dict[str, Any] = {
            "candidate_name": str(lead_opt_bundle.get("candidate_name") or "parent"),
            "sequence": str(lead_opt_bundle.get("sequence") or ""),
            "parent_metrics": lead_opt_bundle.get("parent_metrics") or {},
        }
        if lead_opt_bundle.get("holo_pdb_b64"):
            (lo_dir / "parent_holo.pdb").write_bytes(base64.b64decode(lead_opt_bundle["holo_pdb_b64"]))
            lo_json["holo_pdb"] = "parent_holo.pdb"
        if lead_opt_bundle.get("apo_pdb_b64"):
            (lo_dir / "parent_apo.pdb").write_bytes(base64.b64decode(lead_opt_bundle["apo_pdb_b64"]))
            lo_json["apo_pdb"] = "parent_apo.pdb"
        if lead_opt_bundle.get("boltz2_pdb_b64"):
            (lo_dir / "parent_boltz2.pdb").write_bytes(base64.b64decode(lead_opt_bundle["boltz2_pdb_b64"]))
            lo_json["boltz2_pdb"] = "parent_boltz2.pdb"
        lo_bundle_file = lo_dir / "lead_opt_bundle.json"
        lo_bundle_file.write_text(json.dumps(lo_json, indent=2), encoding="utf-8")
        lead_opt_arg = f"outputs/_job_configs/{run_id}_lead_opt/lead_opt_bundle.json"

    target_arg = _to_project_rel_or_abs(target_path)
    ligand_arg = _to_project_rel_or_abs(ligand_path) if ligand_path is not None else None

    run_kind_local = "lead_opt" if lead_opt_bundle is not None else ("skip_validation" if skip_val else "de_novo")
    lead_opt_parent_local = str(lead_opt_bundle.get("candidate_name") or "") if lead_opt_bundle is not None else ""
    job_state = {
        "run_id": run_id,
        "mode": exec_mode,
        "status": "running",
        "stage": "initializing",
        "progress_pct": 5,
        "started_at": time.time(),
        "finished_at": None,
        "target": target_path.name,
        "ligand": ligand_path.name if ligand_path else "",
        "config": cfg_dict,
        "run_kind": run_kind_local,
        "lead_opt_parent": lead_opt_parent_local,
        "skip_validation": bool(skip_val),
        "logs": [],
        "proc": None,
    }
    RUNTIME.jobs[run_id] = job_state

    def _run_local() -> None:
        is_dry = (exec_mode == "dry_run")
        rel_cfg_posix = f"outputs/_job_configs/{run_id}.yaml"

        if exec_mode == "local_wsl" and sys.platform == "win32":
            wsl_proj = "/mnt/" + PROJECT_ROOT.drive[0].lower() + PROJECT_ROOT.as_posix()[2:]
            py_resolve = (
                'WSL_PY="${OPTOBIND_WSL_PYTHON:-}"; '
                'for d in "$HOME/miniconda3" "$HOME/miniforge3" "$HOME/anaconda3" "/opt/conda"; do '
                '[ -z "$WSL_PY" ] && [ -x "$d/envs/optobind-ai/bin/python" ] && WSL_PY="$d/envs/optobind-ai/bin/python"; '
                'done; WSL_PY="${WSL_PY:-python3}"'
            )
            bash_cmd = (
                f"{py_resolve} && "
                f"ln -sfn '{wsl_proj}' /tmp/optobind_project && "
                f"cd /tmp/optobind_project && "
                f'PYTHONIOENCODING=utf-8 "$WSL_PY" -u orchestrator.py '
                f"--run-id {run_id} --config '{rel_cfg_posix}' "
                f"--target '{target_arg}'"
                + (f" --ligand '{ligand_arg}'" if ligand_arg else "")
                + (f" --lead-opt-bundle '{lead_opt_arg}'" if lead_opt_arg else "")
                + " --output-dir outputs"
            )
            if skip_val:
                bash_cmd += " --skip-validation"
            cmd = ["wsl", "-d", "Ubuntu", "-e", "bash", "-c", bash_cmd]
        else:
            cmd = [
                sys.executable,
                "-u",
                "orchestrator.py",
                "--run-id", run_id,
                "--config", rel_cfg_posix,
                "--target", target_arg,
                *(["--ligand", ligand_arg] if ligand_arg else []),
                *(["--lead-opt-bundle", lead_opt_arg] if lead_opt_arg else []),
                "--output-dir", "outputs",
            ]
            if is_dry:
                cmd.append("--dry-run")
            if skip_val:
                cmd.append("--skip-validation")

        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"
        if is_dry:
            env["OPTOBIND_NO_WSL_REDIRECT"] = "1"

        try:
            proc = subprocess.Popen(
                cmd,
                cwd=str(PROJECT_ROOT),
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
                env=env,
            )
            job_state["proc"] = proc
            if proc.stdout:
                for line in iter(proc.stdout.readline, ""):
                    clean = _strip_ansi(line.rstrip("\r\n"))
                    job_state["logs"].append(clean)
                    st, pct = _stage_from_log_line(clean, job_state["stage"], job_state["progress_pct"])
                    job_state["stage"] = st
                    job_state["progress_pct"] = pct
            proc.wait()
            job_state["finished_at"] = time.time()
            if job_state["status"] != "cancelled":
                if proc.returncode == 0:
                    job_state["status"] = "completed"
                    job_state["stage"] = "completed"
                    job_state["progress_pct"] = 100
                else:
                    job_state["status"] = "failed"
                    job_state["stage"] = "failed"
            _persist_job_logs(run_id, job_state)
        except Exception as exc:
            job_state["logs"].append(f"[LOCAL RUNNER ERROR] {exc}")
            job_state["status"] = "failed"
            job_state["finished_at"] = time.time()
            _persist_job_logs(run_id, job_state)

    threading.Thread(target=_run_local, daemon=True).start()
    return JSONResponse({"run_id": run_id, "status": "running", "mode": exec_mode})


async def api_job_start(request: Request) -> JSONResponse:
    body = await request.json()
    exec_mode = str(body.get("execution_mode", "colab")).strip()  # colab | local_wsl | dry_run
    cfg_dict = body.get("config") or DEFAULT_CONFIG
    target_rel = str(body.get("target", "inputs/targets/zn2+_site.pdb")).strip()
    ligand_rel = str(body.get("ligand", "") or "").strip()
    skip_val = bool(body.get("skip_validation", False))

    target_path = (PROJECT_ROOT / target_rel).resolve()
    if not target_path.is_file():
        return JSONResponse({"error": f"Fichier PDB cible introuvable : {target_rel}"}, status_code=400)

    ligand_path: Path | None = None
    if ligand_rel:
        ligand_path = (PROJECT_ROOT / ligand_rel).resolve()
        if not ligand_path.is_file():
            return JSONResponse({"error": f"Fichier ligand introuvable : {ligand_rel}"}, status_code=400)
    else:
        # Si le PDB cible embarque un OPTOBIND REPORTER_SDF (ex. DFHBI.sdf), l'utiliser automatiquement
        ligand_path = _resolve_embedded_reporter_sdf(target_path)

    run_id = body.get("run_id") or f"run_{int(time.time())}"
    return _launch_job(
        run_id=str(run_id),
        exec_mode=exec_mode,
        cfg_dict=cfg_dict,
        target_path=target_path,
        ligand_path=ligand_path,
        skip_val=skip_val,
    )


async def api_jobs_list(request: Request) -> JSONResponse:
    items = [
        _serialize_job_status(rid, job, offset=0)
        for rid, job in sorted(
            RUNTIME.jobs.items(),
            key=lambda kv: kv[1].get("started_at", 0.0),
            reverse=True,
        )
    ]
    return JSONResponse({"jobs": items})


async def api_job_stream(request: Request) -> Response:
    """Flux SSE temps réel (``text/event-stream``) poussant ``JobStatus`` toutes les ~0.8s (ou instantané pour un run archivé)."""
    run_id = request.path_params["run_id"]
    try:
        start_offset = max(0, int(request.query_params.get("offset", "0")))
    except ValueError:
        start_offset = 0

    if run_id not in RUNTIME.jobs:
        hist = _load_historical_job_status(run_id, offset=start_offset)
        if hist is None:
            return JSONResponse({"error": "Job inconnu."}, status_code=404)

        async def _hist_gen():
            yield f"data: {json.dumps(hist, ensure_ascii=False)}\n\n"

        return StreamingResponse(
            _hist_gen(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    async def _event_gen():
        offset = start_offset
        while True:
            job = RUNTIME.jobs.get(run_id)
            if job is None:
                break
            payload = _serialize_job_status(run_id, job, offset=offset)
            offset = int(payload["next_offset"])
            yield f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"
            if payload["status"] in ("completed", "failed", "cancelled"):
                break
            if await request.is_disconnected():
                break
            await asyncio.sleep(0.8)

    return StreamingResponse(
        _event_gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


async def api_job_rerun_stage(request: Request) -> JSONResponse:
    """Clone un run existant depuis son snapshot ``inputs/``, fusionne ``overrides`` et relance."""
    src_run_id = request.path_params["run_id"]
    try:
        body = await request.json()
    except Exception:
        body = {}

    runs_map = _discover_run_directories()
    if src_run_id in runs_map:
        run_dir = runs_map[src_run_id][0]
    else:
        cand_dir = PROJECT_ROOT / "outputs" / src_run_id
        run_dir = cand_dir if cand_dir.is_dir() else None  # type: ignore[assignment]

    if run_dir is None or not run_dir.is_dir():
        return JSONResponse({"error": f"Run source '{src_run_id}' introuvable."}, status_code=404)

    inputs_dir = run_dir / "inputs"
    cfg_dict: dict[str, Any] | None = None
    cfg_candidates = [
        inputs_dir / "default.yaml",
        inputs_dir / "config.yaml",
        *(sorted(inputs_dir.glob("*.yaml")) + sorted(inputs_dir.glob("*.yml")) if inputs_dir.is_dir() else []),
        PROJECT_ROOT / "outputs" / "_job_configs" / f"{src_run_id}.yaml",
    ]
    for c_path in cfg_candidates:
        if c_path.is_file():
            try:
                loaded = yaml.safe_load(c_path.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    cfg_dict = loaded
                    break
            except Exception:
                continue

    if cfg_dict is None:
        cfg_dict = json.loads(json.dumps(DEFAULT_CONFIG))

    overrides = body.get("overrides")
    if isinstance(overrides, dict):
        cfg_dict = _deep_merge_dicts(cfg_dict, overrides)

    # Localiser PDB cible et ligand depuis le snapshot (ou fallback config)
    target_path: Path | None = None
    ligand_path: Path | None = None
    if inputs_dir.is_dir():
        pdbs = sorted(inputs_dir.glob("*.pdb"))
        ligs = sorted(list(inputs_dir.glob("*.sdf")) + list(inputs_dir.glob("*.mol")))
        if pdbs:
            target_path = pdbs[0]
        if ligs:
            ligand_path = ligs[0]

    if target_path is None:
        rel_t = str(body.get("target") or cfg_dict.get("inputs", {}).get("target", ""))
        if rel_t and (PROJECT_ROOT / rel_t).is_file():
            target_path = (PROJECT_ROOT / rel_t).resolve()
    if ligand_path is None:
        rel_l = str(body.get("ligand") or cfg_dict.get("inputs", {}).get("ligand", ""))
        if rel_l and (PROJECT_ROOT / rel_l).is_file():
            ligand_path = (PROJECT_ROOT / rel_l).resolve()

    if target_path is None or not target_path.is_file():
        return JSONResponse({"error": f"PDB cible introuvable dans le snapshot de '{src_run_id}'."}, status_code=400)
    if ligand_path is None or not ligand_path.is_file():
        return JSONResponse({"error": f"Ligand introuvable dans le snapshot de '{src_run_id}'."}, status_code=400)

    exec_mode = str(body.get("execution_mode", "dry_run" if not RUNTIME.colab_url else "colab")).strip()
    skip_val = bool(body.get("skip_validation", False))
    new_run_id = body.get("new_run_id") or f"{src_run_id}_rerun_{int(time.time())}"

    return _launch_job(
        run_id=str(new_run_id),
        exec_mode=exec_mode,
        cfg_dict=cfg_dict,
        target_path=target_path,
        ligand_path=ligand_path,
        skip_val=skip_val,
    )


def _sync_colab_archive(run_id: str, job_state: dict[str, Any]) -> None:
    """Télécharge et extrait automatiquement l'archive complète du run Colab dans outputs/<run_id>/."""
    try:
        resp = requests.get(
            f"{RUNTIME.colab_url.rstrip('/')}/api/worker/jobs/{run_id}/archive",
            headers=RUNTIME.colab_headers(),
            timeout=60.0,
        )
        if resp.status_code == 200:
            dest_dir = PROJECT_ROOT / "outputs" / run_id
            dest_dir.mkdir(parents=True, exist_ok=True)
            with zipfile.ZipFile(io.BytesIO(resp.content), "r") as zf:
                zf.extractall(dest_dir)
            (dest_dir / ".synced_from_colab").write_text(RUNTIME.colab_url, encoding="utf-8")
            job_state["logs"].append(f"[COLAB BRIDGE] Synchronisation terminée → outputs/{run_id}/")
        else:
            job_state["logs"].append(f"[COLAB BRIDGE ERROR] Échec téléchargement archive (HTTP {resp.status_code}).")
    except Exception as exc:
        job_state["logs"].append(f"[COLAB BRIDGE ERROR] {exc}")


async def api_job_status(request: Request) -> JSONResponse:
    run_id = request.path_params["run_id"]
    offset = int(request.query_params.get("offset", "0"))
    job = RUNTIME.jobs.get(run_id)
    if job:
        return JSONResponse(_serialize_job_status(run_id, job, offset=offset))
    hist = _load_historical_job_status(run_id, offset=offset)
    if hist is not None:
        return JSONResponse(hist)
    return JSONResponse({"error": "Job inconnu."}, status_code=404)


async def api_job_cancel(request: Request) -> JSONResponse:
    run_id = request.path_params["run_id"]
    job = RUNTIME.jobs.get(run_id)
    if not job:
        return JSONResponse({"error": "Job inconnu."}, status_code=404)

    job["status"] = "cancelled"
    job["stage"] = "cancelled"
    job["finished_at"] = time.time()
    if job["mode"] == "colab" and RUNTIME.colab_url:
        try:
            requests.post(
                f"{RUNTIME.colab_url.rstrip('/')}/api/worker/jobs/{run_id}/cancel",
                headers=RUNTIME.colab_headers(),
                timeout=5.0,
            )
        except Exception:
            pass
    elif job.get("proc") and job["proc"].poll() is None:
        job["proc"].terminate()
    return JSONResponse({"run_id": run_id, "status": "cancelled"})


# ──────────────────────────────────────────────────────────────────────────────
# Consultation des Runs, Structures 3D & Synthèse ADN
# ──────────────────────────────────────────────────────────────────────────────

async def api_list_runs(request: Request) -> JSONResponse:
    runs_map = _discover_run_directories()
    summaries = []
    for run_id, (r_dir, origin) in runs_map.items():
        try:
            summaries.append(_parse_run_summary(run_id, r_dir, origin))
        except Exception:
            continue
    return JSONResponse({"runs": summaries})


async def api_run_detail(request: Request) -> JSONResponse:
    run_id = request.path_params["run_id"]
    runs_map = _discover_run_directories()
    if run_id not in runs_map:
        return JSONResponse({"error": f"Run '{run_id}' introuvable."}, status_code=404)

    run_dir, origin = runs_map[run_id]
    csv_path = run_dir / "reports" / "report.csv"
    with csv_path.open("r", encoding="utf-8-sig", errors="ignore") as fh:
        raw_rows = list(csv.DictReader(fh))

    md_map = _load_md_validation_map(run_dir)

    enriched: list[dict[str, Any]] = []
    for r in raw_rows:
        v_name = r.get("variant_name", "")
        seq_str = r.get("sequence", "")
        if not seq_str:
            fa_file = run_dir / "fasta" / f"{v_name}.fasta"
            if fa_file.is_file():
                entries = list(read_fasta(fa_file))
                if entries:
                    seq_str = entries[0][1]

        r_merged = _enrich_row_with_md(r, md_map.get(v_name))
        avail = _available_structures(run_dir, v_name)
        comp = _compute_fallback_composite(r_merged)
        fail_reasons = r_merged.get("fail_reasons")
        if fail_reasons in (None, ""):
            fail_reasons = "OK" if r_merged.get("passed") == "True" else ""

        enriched.append({
            **r_merged,
            "sequence": seq_str,
            "composite_score": f"{comp:.1f}",
            "fail_reasons": fail_reasons,
            "available_structures": avail,
            "has_predicted_pdb": ("predicted" in avail) or ("boltz2" in avail),
            "has_boltz2_pdb": "boltz2" in avail,
            "has_apo_pdb": "apo" in avail,
            "has_md_holo_pdb": "md_holo" in avail,
            "has_md_apo_pdb": "md_apo" in avail,
            "has_scaffold_pdb": "scaffold" in avail,
        })

    enriched.sort(
        key=lambda x: (
            x.get("passed") == "True",
            _safe_float(x.get("composite_score"), -1.0),
            -_safe_float(x.get("mpnn_score"), 99.0),
        ),
        reverse=True,
    )

    run_cfg = {}
    for cfg_cand in (run_dir / "inputs" / "default.yaml", run_dir / "inputs" / "config.yaml"):
        if cfg_cand.is_file():
            try:
                run_cfg = yaml.safe_load(cfg_cand.read_text(encoding="utf-8")) or {}
                break
            except Exception:
                pass

    return JSONResponse({
        "summary": _parse_run_summary(run_id, run_dir, origin),
        "variants": enriched,
        "config": run_cfg,
    })


async def api_run_structure(request: Request) -> JSONResponse:
    run_id = request.path_params["run_id"]
    variant_name = request.path_params["variant_name"]
    kind = str(request.query_params.get("kind", "predicted")).strip().lower()

    if kind not in ALL_STRUCTURE_KINDS:
        return JSONResponse(
            {"error": f"Type de structure invalide '{kind}'. Attendu : {', '.join(ALL_STRUCTURE_KINDS)}."},
            status_code=400,
        )

    runs_map = _discover_run_directories()
    if run_id not in runs_map:
        return JSONResponse({"error": "Run introuvable."}, status_code=404)

    run_dir, _ = runs_map[run_id]
    pdb_p = _resolve_variant_pdb(run_dir, variant_name, kind=kind)
    resolved_kind = kind
    if pdb_p is None and kind == "predicted":
        for fallback_kind in ("boltz2", "scaffold"):
            cand = _resolve_variant_pdb(run_dir, variant_name, kind=fallback_kind)
            if cand is not None:
                pdb_p = cand
                resolved_kind = fallback_kind
                break

    if pdb_p is None or not pdb_p.is_file():
        return JSONResponse(
            {"error": f"Aucune structure 3D '{kind}' disponible pour {variant_name}."},
            status_code=404,
        )

    if pdb_p.suffix.lower() == ".pdb":
        try:
            tgt_snap = sorted((run_dir / "inputs").glob("*.pdb"))
            ensure_metal_coordination_conect(pdb_p, target_pdb=tgt_snap[0] if tgt_snap else None)
        except Exception:
            pass

    metal_info = analyze_metal_coordination(pdb_p)
    cys_info = analyze_cysteines(pdb_p)
    fmt = "cif" if pdb_p.suffix.lower() in (".cif", ".mmcif") else "pdb"
    pdb_text = pdb_p.read_text(encoding="utf-8", errors="ignore")

    align_to = str(request.query_params.get("align_to", "")).strip().lower()
    align_to_variant = str(request.query_params.get("align_to_variant", "")).strip()
    align_to_kind = str(request.query_params.get("align_to_kind", "")).strip().lower()
    aligned_to: str | None = None
    ca_rmsd_a: float | None = None

    ref_p: Path | None = None
    ref_tag: str | None = None
    if align_to_variant:
        ref_k = align_to_kind if align_to_kind in ALL_STRUCTURE_KINDS else resolved_kind
        if align_to_variant != variant_name or ref_k != resolved_kind:
            ref_p = _resolve_variant_pdb(run_dir, align_to_variant, kind=ref_k)
            if ref_p is None and ref_k == "predicted":
                for fb in ("boltz2", "scaffold"):
                    ref_p = _resolve_variant_pdb(run_dir, align_to_variant, kind=fb)
                    if ref_p is not None:
                        break
            ref_tag = f"{align_to_variant}:{ref_k}"
    elif align_to and align_to in ALL_STRUCTURE_KINDS and align_to != resolved_kind:
        ref_p = _resolve_variant_pdb(run_dir, variant_name, kind=align_to)
        ref_tag = align_to

    if ref_p is not None and ref_p.is_file():
        ref_fmt = "cif" if ref_p.suffix.lower() in (".cif", ".mmcif") else "pdb"
        ref_text = ref_p.read_text(encoding="utf-8", errors="ignore")
        pdb_text, ca_rmsd_a = _kabsch_align_structure_text(pdb_text, fmt, ref_text, ref_fmt)
        if ca_rmsd_a is not None:
            aligned_to = ref_tag

    return JSONResponse({
        "variant_name": variant_name,
        "kind": resolved_kind,
        "requested_kind": kind,
        "filename": pdb_p.name,
        "format": fmt,
        "pdb_text": pdb_text,
        "aligned_to": aligned_to,
        "ca_rmsd_a": ca_rmsd_a,
        "metal_coordination": metal_info,
        "cysteines": cys_info,
    })


async def api_run_variant_diagnostics(request: Request) -> JSONResponse:
    """Retourne les diagnostics détaillés d'un variant (pLDDT par résidu, PAE, poche, MD)."""
    run_id = request.path_params["run_id"]
    variant_name = request.path_params["variant_name"]

    runs_map = _discover_run_directories()
    if run_id not in runs_map:
        return JSONResponse({"error": f"Run '{run_id}' introuvable."}, status_code=404)

    run_dir, _ = runs_map[run_id]
    csv_path = run_dir / "reports" / "report.csv"
    variant_row: dict[str, str] = {}
    if csv_path.is_file():
        with csv_path.open("r", encoding="utf-8-sig", errors="ignore") as fh:
            for row in csv.DictReader(fh):
                if row.get("variant_name") == variant_name:
                    variant_row = row
                    break

    avail = _available_structures(run_dir, variant_name)
    if not variant_row and not avail:
        return JSONResponse({"error": f"Variant '{variant_name}' introuvable dans '{run_id}'."}, status_code=404)

    seq_str = variant_row.get("sequence", "")
    if not seq_str:
        fa_file = run_dir / "fasta" / f"{variant_name}.fasta"
        if fa_file.is_file():
            entries = list(read_fasta(fa_file))
            if entries:
                seq_str = entries[0][1]

    # Source structure pour pLDDT par résidu & détection de poche
    plddt_source = None
    diag_pdb: Path | None = None
    for cand_kind in ("predicted", "boltz2", "md_holo", "scaffold"):
        p = _resolve_variant_pdb(run_dir, variant_name, kind=cand_kind)
        if p is not None and p.is_file():
            diag_pdb = p
            plddt_source = cand_kind
            break

    per_res_plddt: list[float] = []
    per_res_nums: list[int] = []
    pocket_positions: list[int] = []
    motif_positions: list[int] = []
    if diag_pdb is not None:
        per_res_plddt, per_res_nums = _parse_per_residue_plddt(diag_pdb)
        pocket_positions = _parse_pocket_positions(diag_pdb, cutoff_a=5.0)
        embedded = extract_embedded_contigs(diag_pdb)
        motif_positions = _parse_motif_positions(embedded)

    if not motif_positions:
        scaf_pdb = _resolve_variant_pdb(run_dir, variant_name, kind="scaffold")
        if scaf_pdb is not None and scaf_pdb.is_file():
            motif_positions = _parse_motif_positions(extract_embedded_contigs(scaf_pdb))
    if not motif_positions:
        inputs_dir = run_dir / "inputs"
        if inputs_dir.is_dir():
            for tgt in sorted(inputs_dir.glob("*.pdb")):
                motif_positions = _parse_motif_positions(extract_embedded_contigs(tgt))
                if motif_positions:
                    break

    liability_positions = _parse_liability_positions(variant_row.get("liabilities_details"))

    # Matrice PAE (sous-échantillonnée si N > 64, arrondie à 1 décimale)
    pae_path = run_dir / "pdbs" / variant_name / "pae.npy"
    pae_matrix, pae_stride, pae_size = _load_pae_matrix(pae_path, max_dim=64)

    md_map = _load_md_validation_map(run_dir)
    md_metrics = md_map.get(variant_name)

    md_trajectory: dict[str, Any] = {}
    for st_name in ("holo", "apo"):
        tj_path = run_dir / "pdbs" / variant_name / "_openmm_md" / st_name / "md_trajectory.json"
        if tj_path.is_file():
            try:
                md_trajectory[st_name] = json.loads(tj_path.read_text(encoding="utf-8"))
            except Exception:
                pass

    seq_len = len(seq_str) if seq_str else (
        int(_safe_float(variant_row.get("sequence_length"), 0.0)) or len(per_res_plddt)
    )

    return JSONResponse({
        "run_id": run_id,
        "variant_name": variant_name,
        "available_structures": avail,
        "sequence": seq_str,
        "sequence_length": seq_len,
        "plddt_source": plddt_source,
        "per_residue_plddt": per_res_plddt,
        "per_residue_resnums": per_res_nums,
        "pae_matrix": pae_matrix,
        "pae_stride": pae_stride,
        "pae_size": pae_size,
        "motif_positions": motif_positions,
        "pocket_positions": pocket_positions,
        "liability_positions": liability_positions,
        "md_metrics": md_metrics,
        "md_trajectory": md_trajectory or None,
        "fail_reasons": variant_row.get("fail_reasons", ""),
    })


async def api_run_export(request: Request) -> Response:
    """Exporte une sélection de variants aux formats ``fasta``, ``csv``, ``json`` ou ``pdb_zip``."""
    run_id = request.path_params["run_id"]
    runs_map = _discover_run_directories()
    if run_id not in runs_map:
        return JSONResponse({"error": f"Run '{run_id}' introuvable."}, status_code=404)

    try:
        body = await request.json()
    except Exception:
        return JSONResponse({"error": "Corps JSON invalide."}, status_code=400)

    fmt = str(body.get("format", "csv")).strip().lower()
    raw_names = body.get("variant_names")
    wanted: set[str] | None = None
    if isinstance(raw_names, list) and len(raw_names) > 0:
        wanted = {str(n).strip() for n in raw_names if str(n).strip()}

    if fmt not in ("fasta", "csv", "json", "pdb_zip"):
        return JSONResponse(
            {"error": f"Format d'export invalide '{fmt}'. Attendu : fasta, csv, json, pdb_zip."},
            status_code=400,
        )

    run_dir, _ = runs_map[run_id]
    csv_path = run_dir / "reports" / "report.csv"
    md_map = _load_md_validation_map(run_dir)
    selected_rows: list[dict[str, Any]] = []
    with csv_path.open("r", encoding="utf-8-sig", errors="ignore") as fh:
        for r in csv.DictReader(fh):
            vn = r.get("variant_name", "")
            if wanted is not None and vn not in wanted:
                continue
            r_merged = _enrich_row_with_md(r, md_map.get(vn))
            if not r_merged.get("sequence"):
                fa_file = run_dir / "fasta" / f"{vn}.fasta"
                if fa_file.is_file():
                    entries = list(read_fasta(fa_file))
                    if entries:
                        r_merged["sequence"] = entries[0][1]
            selected_rows.append(r_merged)

    if not selected_rows:
        return JSONResponse({"error": "Aucun variant correspondant à la sélection."}, status_code=404)

    if fmt == "fasta":
        lines = []
        for r in selected_rows:
            vn = r.get("variant_name", "variant")
            comp = r.get("composite_score", "")
            seq = r.get("sequence", "")
            lines.append(f">{vn} composite={comp}\n{seq}\n")
        content = "".join(lines).encode("utf-8")
        return Response(
            content=content,
            media_type="text/plain; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{run_id}_selected.fasta"'},
        )

    if fmt == "csv":
        fieldnames: list[str] = []
        for r in selected_rows:
            for k in r.keys():
                if k not in fieldnames:
                    fieldnames.append(k)
        buf = io.StringIO()
        writer = csv.DictWriter(buf, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(selected_rows)
        return Response(
            content=buf.getvalue().encode("utf-8-sig"),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{run_id}_selected.csv"'},
        )

    if fmt == "json":
        payload = json.dumps(
            {"run_id": run_id, "count": len(selected_rows), "variants": selected_rows},
            indent=2,
            ensure_ascii=False,
        ).encode("utf-8")
        return Response(
            content=payload,
            media_type="application/json; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{run_id}_selected.json"'},
        )

    # pdb_zip
    zbuf = io.BytesIO()
    n_files = 0
    with zipfile.ZipFile(zbuf, "w", zipfile.ZIP_DEFLATED) as zf:
        for r in selected_rows:
            vn = r.get("variant_name", "")
            if not vn:
                continue
            for kind in ALL_STRUCTURE_KINDS:
                p = _resolve_variant_pdb(run_dir, vn, kind=kind)
                if p is not None and p.is_file():
                    zf.write(p, arcname=f"{vn}/{kind}_{p.name}")
                    n_files += 1
    if n_files == 0:
        return JSONResponse({"error": "Aucune structure PDB/CIF trouvée pour la sélection."}, status_code=404)
    return Response(
        content=zbuf.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{run_id}_selected_pdbs.zip"'},
    )


async def api_run_download(request: Request) -> Response:
    run_id = request.path_params["run_id"]
    file_kind = request.path_params["file_kind"]
    runs_map = _discover_run_directories()
    if run_id not in runs_map:
        return JSONResponse({"error": "Run introuvable."}, status_code=404)

    run_dir, _ = runs_map[run_id]
    if file_kind == "csv":
        p = run_dir / "reports" / "report.csv"
        if p.is_file():
            return FileResponse(p, filename=f"{run_id}_report.csv")
    elif file_kind == "xlsx":
        p = run_dir / "reports" / "report.xlsx"
        if p.is_file():
            return FileResponse(p, filename=f"{run_id}_report.xlsx")
    elif file_kind == "zip":
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            for fp in run_dir.rglob("*"):
                if fp.is_file():
                    zf.write(fp, arcname=fp.relative_to(run_dir).as_posix())
        return Response(
            content=buf.getvalue(),
            media_type="application/zip",
            headers={"Content-Disposition": f'attachment; filename="{run_id}_bundle.zip"'},
        )
    return JSONResponse({"error": "Fichier demandé introuvable."}, status_code=404)


async def api_dna_optimize(request: Request) -> JSONResponse:
    body = await request.json()
    seq = str(body.get("sequence", "")).strip()
    host = str(body.get("host", "ecoli")).strip()
    add_his = bool(body.get("add_his_tev", True))
    variant_name = str(body.get("variant_name", "candidate")).strip()
    try:
        res = optimize_dna_sequence(seq, host=host, add_his_tev=add_his)
        fasta = f">{variant_name}_{res['host']}_CAI_optimized ({res['dna_length_bp']}bp, GC={res['gc_percent']}%)\n{res['dna_sequence']}\n"
        return JSONResponse({**res, "fasta": fasta})
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)


_BENCHMARK_6CZI_CACHE: dict[str, Any] | None = None


async def api_benchmark_6czi(request: Request) -> JSONResponse:
    """
    Évalue en direct la structure cristalline publiée **6CZI** (mFAP2b + DFHBI,
    Dou et al., *Nature* 2018) avec exactement les mêmes évaluateurs 3D que le pipeline
    (photophysique SVD, SASA Burial, angle solide 3D) pour servir d'étalon de comparaison.
    """
    global _BENCHMARK_6CZI_CACHE
    if _BENCHMARK_6CZI_CACHE is not None:
        return JSONResponse(_BENCHMARK_6CZI_CACHE)

    candidates = [
        PROJECT_ROOT / "inputs" / "targets" / "_cache" / "6CZI.pdb",
        PROJECT_ROOT / "inputs" / "targets" / "6czi_mfap1_ca_dfhbi_biosensor.pdb",
    ]
    pdb_p = next((p for p in candidates if p.is_file()), None)
    if pdb_p is None:
        return JSONResponse({"error": "Structure de référence 6CZI introuvable dans inputs/targets/."}, status_code=404)

    try:
        from optobind_ai.modules.biophysics import analyze_fluorophore_photophysics
        from optobind_ai.modules.generators import score_scaffold_pocket_burial
        from optobind_ai.modules.validation import _compute_sasa_and_burial

        photo = analyze_fluorophore_photophysics(pdb_p)
        _, _, _, sasa_burial = _compute_sasa_and_burial(pdb_p)
        burial_3d = score_scaffold_pocket_burial(pdb_p)
        payload = {
            "pdb_id": "6CZI",
            "name": "mFAP2b · DFHBI (Nature 2018)",
            "source_file": pdb_p.name,
            "citation": "Dou et al., Nature 561, 485–491 (2018)",
            "measured": {
                "ligand_burial_pct": round(float(sasa_burial), 1),
                "solid_angle_pct": round(float(burial_3d.get("solid_angle_pct", 0.0)), 1),
                "pocket_contacts": int(burial_3d.get("contacts", 0)),
                "photophysics_score": photo.get("photophysics_score"),
                "planarity_rmsd": photo.get("planarity_rmsd"),
                "methine_twist_deg": photo.get("methine_twist_deg"),
                "n_phenolate_hbonds": int(photo.get("n_phenolate_hbonds", 0)),
                "n_safe_pi_stack": int(photo.get("n_safe_pi_stack", 0)),
                "two_sided_clamp": bool(photo.get("two_sided_clamp", False)),
                "cage_density": photo.get("cage_density"),
            },
            "experimental": {
                "kd_um": 0.56,
                "quantum_yield": 0.021,
                "fold_activation": 10.1,
                "ligand": "DFHBI",
            },
        }
        _BENCHMARK_6CZI_CACHE = payload
        return JSONResponse(payload)
    except Exception as exc:
        return JSONResponse({"error": f"Échec évaluation étalon 6CZI : {exc}"}, status_code=500)


async def api_optimize_candidate(request: Request) -> JSONResponse:
    """
    Lance une **Lead Optimization en 1 clic** directement depuis un candidat existant :
    saute BoltzGen / LigandMPNN global / Chai-1 Express et enchaîne immédiatement
    Maturation de poche (`photoLock` + `negApo`) → Chai-1 HQ + Allostérie →
    Boltz-2 (Holo + Apo ΔΔG) → OpenMM MD 310 K (phénolate -O⁻).
    """
    run_id_src = request.path_params["run_id"]
    variant_name = request.path_params["variant_name"]
    try:
        body = await request.json()
    except Exception:
        body = {}

    runs_map = _discover_run_directories()
    if run_id_src not in runs_map:
        return JSONResponse({"error": f"Run source '{run_id_src}' introuvable."}, status_code=404)
    run_dir, _ = runs_map[run_id_src]

    csv_path = run_dir / "reports" / "report.csv"
    if not csv_path.is_file():
        return JSONResponse({"error": f"Rapport introuvable pour '{run_id_src}'."}, status_code=404)

    parent_row: dict[str, Any] | None = None
    with csv_path.open("r", encoding="utf-8-sig", errors="ignore") as fh:
        for r in csv.DictReader(fh):
            if r.get("variant_name") == variant_name:
                parent_row = dict(r)
                break
    if parent_row is None:
        return JSONResponse({"error": f"Candidat '{variant_name}' introuvable dans {run_id_src}."}, status_code=404)

    holo_pdb = _resolve_variant_pdb(run_dir, variant_name, kind="predicted")
    if holo_pdb is None or not holo_pdb.is_file():
        return JSONResponse({"error": f"Structure 3D Holo introuvable pour '{variant_name}'."}, status_code=404)
    apo_pdb = _resolve_variant_pdb(run_dir, variant_name, kind="apo")
    b2_pdb = _resolve_variant_pdb(run_dir, variant_name, kind="boltz2")

    seq_str = str(parent_row.get("sequence", "") or "").strip()
    if not seq_str:
        fa_file = run_dir / "fasta" / f"{variant_name}.fasta"
        if fa_file.is_file():
            entries = list(read_fasta(fa_file))
            if entries:
                seq_str = entries[0][1]
    if not seq_str:
        return JSONResponse({"error": f"Séquence protéique introuvable pour '{variant_name}'."}, status_code=400)

    # Retrouver target.pdb, ligand.sdf et config YAML du run source
    snap_dir = run_dir / "inputs"
    target_path = next(iter(sorted(snap_dir.glob("*.pdb"))), None) if snap_dir.is_dir() else None
    ligand_path = next(iter(sorted(snap_dir.glob("*.sdf"))), None) if snap_dir.is_dir() else None
    if target_path is None:
        return JSONResponse({"error": "Fichier PDB cible introuvable dans inputs/ du run source."}, status_code=400)
    if ligand_path is None:
        ligand_path = _resolve_embedded_reporter_sdf(target_path) or (PROJECT_ROOT / "inputs" / "ligands" / "DFHBI-1T.sdf")

    base_cfg: dict[str, Any] = copy.deepcopy(DEFAULT_CONFIG)
    for cfg_cand in (snap_dir / "config.yaml", snap_dir / "default.yaml"):
        if cfg_cand.is_file():
            try:
                loaded = yaml.safe_load(cfg_cand.read_text(encoding="utf-8")) or {}
                if isinstance(loaded, dict):
                    for sec, val in loaded.items():
                        if isinstance(val, dict) and isinstance(base_cfg.get(sec), dict):
                            base_cfg[sec].update(val)
                        else:
                            base_cfg[sec] = val
                break
            except Exception:
                pass

    cycles = max(1, min(3, int(body.get("cycles", 2))))
    num_seq = max(6, min(32, int(body.get("num_seq_per_parent", 16))))
    samp_temp = max(0.10, min(0.60, float(body.get("sampling_temp", 0.25))))
    run_md = bool(body.get("run_md", True))
    check_b2_apo = bool(body.get("check_boltz2_apo", True))

    base_cfg.setdefault("refinement", {}).update({
        "enabled": True,
        "boltz2_maturation": True,
        "always_run_maturation": True,
        "maturation_cycles": cycles,
        "maturation_top_k": 1,
        "maturation_num_seq_per_parent": num_seq,
        "maturation_batch_per_parent": min(8, max(4, num_seq // 2)),
        "maturation_promote_top_k": 3,
        "maturation_sampling_temp": samp_temp,
        "differential_negative_design": True,
    })
    base_cfg.setdefault("boltz2", {}).update({
        "enabled": True,
        "check_apo": check_b2_apo,
    })
    base_cfg.setdefault("md", {}).update({
        "enabled": run_md,
        "deprotonate_fluorophore_phenolate": True,
    })

    exec_mode = str(body.get("exec_mode") or ("colab" if RUNTIME.colab_url else "dry_run")).strip()
    opt_run_id = f"opt_{time.strftime('%H%M%S')}"
    lo_bundle: dict[str, Any] = {
        "candidate_name": variant_name,
        "sequence": seq_str,
        "parent_metrics": parent_row,
        "holo_pdb_b64": base64.b64encode(holo_pdb.read_bytes()).decode("ascii"),
    }
    if apo_pdb is not None and apo_pdb.is_file():
        lo_bundle["apo_pdb_b64"] = base64.b64encode(apo_pdb.read_bytes()).decode("ascii")
    if b2_pdb is not None and b2_pdb.is_file():
        lo_bundle["boltz2_pdb_b64"] = base64.b64encode(b2_pdb.read_bytes()).decode("ascii")

    return _launch_job(
        run_id=opt_run_id,
        exec_mode=exec_mode,
        cfg_dict=base_cfg,
        target_path=target_path,
        ligand_path=ligand_path if (ligand_path and ligand_path.is_file()) else None,
        skip_val=False,
        lead_opt_bundle=lo_bundle,
    )


# ──────────────────────────────────────────────────────────────────────────────
# Application ASGI Starlette
# ──────────────────────────────────────────────────────────────────────────────

STATIC_DIR.mkdir(parents=True, exist_ok=True)

routes = [
    Route("/", homepage, methods=["GET"]),
    Route("/assets/{asset_path:path}", serve_dist_asset, methods=["GET"]),
    Route("/api/workspace", api_workspace, methods=["GET"]),
    Route("/api/schema", api_schema, methods=["GET"]),
    Route("/api/presets", api_presets_list, methods=["GET"]),
    Route("/api/presets", api_presets_save, methods=["POST"]),
    Route("/api/presets/{preset_id}", api_presets_get, methods=["GET"]),
    Route("/api/presets/{preset_id}", api_presets_delete, methods=["DELETE"]),
    Route("/api/pdb/preview", api_pdb_preview, methods=["GET"]),
    Route("/api/pdb/inspect", api_pdb_inspect, methods=["POST"]),
    Route("/api/pdb/build", api_pdb_build, methods=["POST"]),
    Route("/api/pdb/pubchem", api_fetch_pubchem_ligand, methods=["POST"]),
    Route("/api/files/upload", api_upload_file, methods=["POST"]),
    Route("/api/colab/connect", api_colab_connect, methods=["POST"]),
    Route("/api/colab/disconnect", api_colab_disconnect, methods=["POST"]),
    Route("/api/colab/status", api_colab_status, methods=["GET"]),
    Route("/api/jobs", api_jobs_list, methods=["GET"]),
    Route("/api/jobs/start", api_job_start, methods=["POST"]),
    Route("/api/jobs/{run_id}/stream", api_job_stream, methods=["GET"]),
    Route("/api/jobs/{run_id}/rerun-stage", api_job_rerun_stage, methods=["POST"]),
    Route("/api/jobs/{run_id}/cancel", api_job_cancel, methods=["POST"]),
    Route("/api/jobs/{run_id}", api_job_status, methods=["GET"]),
    Route("/api/runs", api_list_runs, methods=["GET"]),
    Route("/api/runs/{run_id}", api_run_detail, methods=["GET"]),
    Route("/api/runs/{run_id}/structure/{variant_name}", api_run_structure, methods=["GET"]),
    Route("/api/runs/{run_id}/variant/{variant_name}/diagnostics", api_run_variant_diagnostics, methods=["GET"]),
    Route("/api/runs/{run_id}/variant/{variant_name}/optimize", api_optimize_candidate, methods=["POST"]),
    Route("/api/benchmarks/6czi", api_benchmark_6czi, methods=["GET"]),
    Route("/api/runs/{run_id}/export", api_run_export, methods=["POST"]),
    Route("/api/runs/{run_id}/download/{file_kind}", api_run_download, methods=["GET"]),
    Route("/api/dna/optimize", api_dna_optimize, methods=["POST"]),
    Mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static"),
]

app = Starlette(debug=False, routes=routes)
