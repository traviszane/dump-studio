"""Loads config.toml. All paths and tunables come from here, never hard-coded."""

from __future__ import annotations

import os
import tomllib
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CONFIG_FILE = ROOT / "config.toml"

DEFAULTS: dict = {
    "server": {"host": "127.0.0.1", "port": 8765},
    "paths": {"home": "~/Pictures/Dump Studio"},
    "look": {"lut_size": 33, "fit_samples": 400_000, "smoothness": 0.1, "prior": 0.002,
             "max_strength": 1.5},
    "dump": {
        "max_slides": 20,
        "max_items_per_slide": 9,
        "proxy_long_edge": 640,
        "max_video_seconds": 60,
    },
}


@lru_cache(maxsize=1)
def load() -> dict:
    cfg = {k: dict(v) for k, v in DEFAULTS.items()}
    if CONFIG_FILE.exists():
        with CONFIG_FILE.open("rb") as f:
            for section, values in tomllib.load(f).items():
                cfg.setdefault(section, {}).update(values)
    return cfg


def home() -> Path:
    """Root folder for looks, projects and exports (outside the repo)."""
    raw = os.environ.get("DUMP_STUDIO_HOME") or load()["paths"]["home"]
    return Path(raw).expanduser()
