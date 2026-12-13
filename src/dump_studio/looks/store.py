"""Saved looks: one folder per look under <home>/Looks/<slug>/

    look.cube   the LUT (exportable to Lightroom, Resolve, CapCut, etc.)
    look.json   name, strength, grain, vignette, accuracy, approximate flag, created
    thumb.jpg   a sample photo with the look applied
"""

from __future__ import annotations

import json
import shutil
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

import numpy as np

from .. import paths
from ..media.io import resize_max, save_jpeg
from . import cube, effects


@dataclass
class Look:
    id: str
    name: str
    lut: np.ndarray
    grain: effects.Grain = field(default_factory=effects.Grain)
    vignette: effects.Vignette = field(default_factory=effects.Vignette)
    approximate: bool = False
    delta_e: float | None = None
    pairs: int = 0
    created: str = ""
    strength: float = 1.0  # default strength when applying; the apply screen can change it

    @property
    def folder(self) -> Path:
        return paths.looks_dir() / self.id

    def meta(self) -> dict:
        return {
            "id": self.id, "name": self.name, "strength": self.strength,
            "grain": self.grain.to_dict(),
            "vignette": self.vignette.to_dict(), "approximate": self.approximate,
            "delta_e": self.delta_e, "pairs": self.pairs, "created": self.created,
        }


def _unique_id(name: str) -> str:
    base = paths.slugify(name)
    i, cand = 2, base
    while (paths.looks_dir() / cand).exists():
        cand, i = f"{base}-{i}", i + 1
    return cand


def save(name: str, lut, grain, vignette, approximate=False, delta_e=None, pairs=0,
         thumb_src: np.ndarray | None = None, strength: float = 1.0) -> Look:
    from .fit import clamp_strength, render

    look = Look(_unique_id(name), name.strip() or "Untitled", lut, grain, vignette,
                approximate, delta_e, pairs, datetime.now().isoformat(timespec="seconds"),
                round(clamp_strength(strength), 2))
    look.folder.mkdir(parents=True, exist_ok=True)
    cube.write_cube(lut, look.folder / "look.cube", title=look.name)
    (look.folder / "look.json").write_text(json.dumps(look.meta(), indent=2))
    if thumb_src is not None:
        save_jpeg(render(resize_max(thumb_src, 600), lut, grain, vignette, look.strength),
                  look.folder / "thumb.jpg", quality=88)
    return look


def load(look_id: str) -> Look:
    folder = paths.looks_dir() / look_id
    meta = json.loads((folder / "look.json").read_text())
    return Look(
        meta["id"], meta["name"], cube.read_cube(folder / "look.cube"),
        effects.Grain(**meta.get("grain", {})), effects.Vignette(**meta.get("vignette", {})),
        meta.get("approximate", False), meta.get("delta_e"), meta.get("pairs", 0),
        meta.get("created", ""), float(meta.get("strength", 1.0)),
    )


def list_looks() -> list[dict]:
    out = []
    for f in sorted(paths.looks_dir().glob("*/look.json")):
        try:
            m = json.loads(f.read_text())
            m["has_thumb"] = (f.parent / "thumb.jpg").exists()
            out.append(m)
        except (OSError, json.JSONDecodeError):
            continue
    return sorted(out, key=lambda m: m.get("created", ""), reverse=True)


def update(look_id: str, **changes) -> dict:
    f = paths.looks_dir() / look_id / "look.json"
    meta = json.loads(f.read_text())
    from .fit import clamp_strength

    for k in ("name", "grain", "vignette"):
        if k in changes and changes[k] is not None:
            meta[k] = changes[k]
    if changes.get("strength") is not None:
        meta["strength"] = round(clamp_strength(changes["strength"]), 2)
    f.write_text(json.dumps(meta, indent=2))
    return meta


def delete(look_id: str) -> None:
    """Move the look's folder to the macOS Trash (recoverable), not a hard delete."""
    folder = paths.looks_dir() / look_id
    if not (folder.is_dir() and folder.parent == paths.looks_dir()):
        return
    trash = Path.home() / ".Trash"
    if trash.is_dir():
        dest = trash / f"Dump Studio look - {look_id}"
        i = 2
        while dest.exists():
            dest, i = trash / f"Dump Studio look - {look_id} {i}", i + 1
        shutil.move(str(folder), dest)
    else:
        shutil.rmtree(folder)
