"""Folder layout under the Dump Studio home folder (default ~/Pictures/Dump Studio)."""

from __future__ import annotations

import re
from datetime import datetime
from pathlib import Path

from . import config


def _ensure(p: Path) -> Path:
    p.mkdir(parents=True, exist_ok=True)
    return p


def looks_dir() -> Path:
    return _ensure(config.home() / "Looks")


def lab_dir() -> Path:
    """Scratch space for Look Lab sessions (uploaded pairs, previews)."""
    return _ensure(config.home() / ".lab")


def projects_dir() -> Path:
    return _ensure(config.home() / "Projects")


def exports_dir() -> Path:
    return _ensure(config.home() / "Exports")


def slugify(name: str) -> str:
    s = re.sub(r"[^\w\s-]", "", name).strip().lower()
    s = re.sub(r"[\s_-]+", "-", s)
    return s or "untitled"


def new_export_dir(label: str) -> Path:
    stamp = datetime.now().strftime("%Y-%m-%d %H.%M")
    return _ensure(exports_dir() / f"{label} {stamp}")
