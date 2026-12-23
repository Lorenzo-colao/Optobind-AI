"""
optobind_ai.web.presets
=======================
Gestionnaire de presets YAML pour **OptoBind Studio v2** :
  - Presets intégrés (lecture seule) : ``inputs/configs/*.yaml`` (``source="builtin"``)
  - Presets utilisateur (lecture/écriture) : ``outputs/_presets/*.yaml`` (``source="user"``)
"""

from __future__ import annotations

import re
import time
from pathlib import Path
from typing import Any

import yaml

try:
    from optobind_ai.web.schemas import PipelineConfig

    _HAS_PYDANTIC = True
except Exception:  # pragma: no cover - fallback when pydantic is absent (e.g. minimal WSL env)
    PipelineConfig = None  # type: ignore[assignment,misc]
    _HAS_PYDANTIC = False

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
BUILTIN_PRESETS_DIR = PROJECT_ROOT / "inputs" / "configs"
USER_PRESETS_DIR = PROJECT_ROOT / "outputs" / "_presets"

_PRESET_ID_RE = re.compile(r"[^A-Za-z0-9_-]+")
_NAME_META_PREFIX = "# optobind_preset_name:"
_DESC_META_PREFIX = "# optobind_preset_description:"


def _slugify_id(raw: str) -> str:
    slug = _PRESET_ID_RE.sub("_", str(raw or "").strip().lower()).strip("_-")
    return slug[:64] or f"preset_{int(time.time())}"


def _extract_yaml_header_meta(text: str, stem: str, source: str) -> tuple[str, str]:
    """Extrait nom/description depuis les commentaires d'en-tête YAML."""
    name = ""
    description_lines: list[str] = []

    for line in text.splitlines():
        stripped = line.strip()
        if not stripped:
            if name or description_lines:
                break
            continue
        if not stripped.startswith("#"):
            break
        if stripped.startswith(_NAME_META_PREFIX):
            name = stripped[len(_NAME_META_PREFIX):].strip()
        elif stripped.startswith(_DESC_META_PREFIX):
            desc = stripped[len(_DESC_META_PREFIX):].strip()
            if desc:
                description_lines.append(desc)
        else:
            comment = stripped.lstrip("#").strip()
            if comment:
                description_lines.append(comment)

    if not name:
        if stem == "default" and source == "builtin":
            name = "Default (Production)"
        else:
            name = stem.replace("_", " ").replace("-", " ").title()

    description = " ".join(description_lines[:2]).strip()
    return name, description


def _load_preset_file(path: Path, source: str) -> dict[str, Any]:
    text = path.read_text(encoding="utf-8", errors="ignore")
    data = yaml.safe_load(text) or {}
    if not isinstance(data, dict):
        data = {}
    name, description = _extract_yaml_header_meta(text, path.stem, source)
    return {
        "id": path.stem,
        "name": name,
        "description": description,
        "source": source,
        "readonly": source == "builtin",
        "filename": path.name,
        "updated_at": int(path.stat().st_mtime),
        "config": data,
    }


def _resolve_dirs(
    builtin_dir: Path | None = None,
    user_dir: Path | None = None,
) -> tuple[Path, Path]:
    return (
        builtin_dir if builtin_dir is not None else BUILTIN_PRESETS_DIR,
        user_dir if user_dir is not None else USER_PRESETS_DIR,
    )


def _validate_preset_config(config: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(config, dict):
        raise ValueError("La configuration du preset doit être un objet JSON/YAML.")
    if _HAS_PYDANTIC and PipelineConfig is not None:
        validated = PipelineConfig.model_validate(config)
        return validated.model_dump(mode="json", exclude_none=True)
    return config


def list_presets(
    builtin_dir: Path | None = None,
    user_dir: Path | None = None,
) -> list[dict[str, Any]]:
    """Liste tous les presets (built-in puis utilisateur)."""
    b_dir, u_dir = _resolve_dirs(builtin_dir, user_dir)
    presets: list[dict[str, Any]] = []

    if b_dir.is_dir():
        for p in sorted(list(b_dir.glob("*.yaml")) + list(b_dir.glob("*.yml"))):
            try:
                presets.append(_load_preset_file(p, source="builtin"))
            except Exception:
                continue

    if u_dir.is_dir():
        user_files = sorted(
            list(u_dir.glob("*.yaml")) + list(u_dir.glob("*.yml")),
            key=lambda fp: fp.stat().st_mtime,
            reverse=True,
        )
        for p in user_files:
            try:
                presets.append(_load_preset_file(p, source="user"))
            except Exception:
                continue

    return presets


def get_preset(
    preset_id: str,
    builtin_dir: Path | None = None,
    user_dir: Path | None = None,
) -> dict[str, Any] | None:
    """Retourne un preset par son identifiant (built-in prioritaire)."""
    safe_id = Path(str(preset_id or "").strip()).name
    if not safe_id or safe_id in (".", ".."):
        return None
    b_dir, u_dir = _resolve_dirs(builtin_dir, user_dir)

    for directory, source in ((b_dir, "builtin"), (u_dir, "user")):
        if not directory.is_dir():
            continue
        for ext in (".yaml", ".yml"):
            cand = (directory / f"{safe_id}{ext}").resolve()
            if cand.is_relative_to(directory.resolve()) and cand.is_file():
                return _load_preset_file(cand, source=source)
    return None


def save_preset(
    name: str,
    config: dict[str, Any],
    description: str = "",
    preset_id: str | None = None,
    *,
    builtin_dir: Path | None = None,
    user_dir: Path | None = None,
) -> dict[str, Any]:
    """Valide et sauvegarde un preset utilisateur dans ``outputs/_presets/<id>.yaml``."""
    clean_name = str(name or "").strip()
    if not clean_name:
        raise ValueError("Le nom du preset est requis.")
    clean_desc = str(description or "").replace("\r", " ").replace("\n", " ").strip()

    pid = _slugify_id(preset_id) if preset_id else _slugify_id(clean_name)
    b_dir, u_dir = _resolve_dirs(builtin_dir, user_dir)

    # Interdire l'écrasement d'un preset built-in
    if b_dir.is_dir():
        for ext in (".yaml", ".yml"):
            if (b_dir / f"{pid}{ext}").is_file():
                raise PermissionError(f"Le preset intégré '{pid}' est en lecture seule.")

    validated_cfg = _validate_preset_config(config)

    u_dir.mkdir(parents=True, exist_ok=True)
    out_path = (u_dir / f"{pid}.yaml").resolve()
    if not out_path.is_relative_to(u_dir.resolve()):
        raise ValueError(f"Identifiant de preset invalide : '{pid}'.")

    header_lines = [f"{_NAME_META_PREFIX} {clean_name}"]
    if clean_desc:
        header_lines.append(f"{_DESC_META_PREFIX} {clean_desc}")
    body_yaml = yaml.safe_dump(validated_cfg, sort_keys=False, allow_unicode=True)
    out_path.write_text("\n".join(header_lines) + "\n\n" + body_yaml, encoding="utf-8")

    return _load_preset_file(out_path, source="user")


def delete_preset(
    preset_id: str,
    *,
    builtin_dir: Path | None = None,
    user_dir: Path | None = None,
) -> bool:
    """Supprime un preset utilisateur. Lève ``PermissionError`` pour un preset built-in."""
    safe_id = Path(str(preset_id or "").strip()).name
    if not safe_id or safe_id in (".", ".."):
        return False
    b_dir, u_dir = _resolve_dirs(builtin_dir, user_dir)

    if b_dir.is_dir():
        for ext in (".yaml", ".yml"):
            if (b_dir / f"{safe_id}{ext}").is_file():
                raise PermissionError(f"Le preset intégré '{safe_id}' ne peut pas être supprimé.")

    if not u_dir.is_dir():
        return False
    for ext in (".yaml", ".yml"):
        cand = (u_dir / f"{safe_id}{ext}").resolve()
        if cand.is_relative_to(u_dir.resolve()) and cand.is_file():
            cand.unlink()
            return True
    return False
