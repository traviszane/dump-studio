"""Synthetic test media: a procedurally generated "photo" and a known VSCO-like look.

Used by the tests and by `python -m dump_studio.synth <folder>` to make a demo pair.
No real photos are needed or committed.
"""

from __future__ import annotations

import sys
from pathlib import Path

import cv2
import numpy as np

from .looks import color, effects


def scene(h: int = 1500, w: int = 2000, seed: int = 0) -> np.ndarray:
    """A sunset-ish scene: sky gradient, sun, hills, foliage, skin tones, colored objects."""
    rng = np.random.default_rng(seed)
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    v = y / h
    sky = np.stack([0.35 + 0.55 * v, 0.55 + 0.25 * v, 0.95 - 0.45 * v], -1)
    img = sky.copy()
    sun = np.exp(-(((x - 0.7 * w) ** 2 + (y - 0.35 * h) ** 2) / (2 * (0.06 * w) ** 2)))
    img += sun[..., None] * np.array([0.6, 0.45, 0.2])
    for k, (base, col) in enumerate([(0.55, (0.25, 0.42, 0.22)), (0.68, (0.15, 0.3, 0.12)),
                                     (0.8, (0.45, 0.35, 0.25))]):
        ridge = base * h + 0.05 * h * np.sin(x / w * (5 + 3 * k) + k) \
            + 0.02 * h * np.sin(x / w * 23 + 2 * k)
        m = (y > ridge)[..., None]
        shade = 0.8 + 0.4 * ((y - ridge) / h)[..., None]
        img = np.where(m, np.array(col) * np.clip(shade, 0.5, 1.3), img)
    for _ in range(40):  # objects: skin tones, saturated primaries, neutrals
        cx, cy = rng.uniform(0.05, 0.95) * w, rng.uniform(0.45, 0.95) * h
        r = rng.uniform(0.02, 0.07) * w
        kind = rng.integers(0, 3)
        if kind == 0:
            c = rng.choice([[0.94, 0.76, 0.64], [0.78, 0.57, 0.44], [0.55, 0.37, 0.27]])
        elif kind == 1:
            c = rng.uniform(0, 1, 3) ** 0.6
            c[rng.integers(0, 3)] *= 0.2
        else:
            c = np.full(3, rng.uniform(0.1, 0.95))
        d = np.sqrt((x - cx) ** 2 + ((y - cy) * rng.uniform(0.6, 1.4)) ** 2) / r
        m = np.clip(1.5 - d, 0, 1)[..., None]
        light = (1.1 - 0.4 * np.clip(d, 0, 1))[..., None]
        img = img * (1 - m) + np.asarray(c) * light * m
    tex = cv2.GaussianBlur(rng.standard_normal((h, w)).astype(np.float32), (0, 0), 2)
    img = img * (1 + 0.05 * tex[..., None])
    img += rng.normal(0, 0.006, img.shape)  # sensor noise
    return np.clip(img, 0, 1).astype(np.float32)


def vsco_like(rgb: np.ndarray) -> np.ndarray:
    """A known 'film' look: faded blacks, S-curve, warm highlights, teal shadows, -sat."""
    y = color.luminance(rgb)[..., None]
    s = np.clip(0.5 + (rgb - 0.5) * 1.18, 0, 1)
    s = 0.07 + 0.88 * s
    s = s + np.array([0.045, 0.012, -0.035]) * y + np.array([-0.025, 0.012, 0.035]) * (1 - y)
    g = color.luminance(s)[..., None]
    return np.clip(g + (s - g) * 0.82, 0, 1).astype(np.float32)


TRUE_VIGNETTE = effects.Vignette(0.28, 0.45)
TRUE_GRAIN = effects.Grain(0.03, 1.2)


def edited_version(orig: np.ndarray, crop_rotate: bool = True, grain=TRUE_GRAIN,
                   vignette=TRUE_VIGNETTE, seed: int = 1) -> np.ndarray:
    """Apply the look, optionally straighten 1.5° + crop ~8% + resize, then vignette/grain."""
    out = vsco_like(orig)
    if crop_rotate:
        h, w = out.shape[:2]
        M = cv2.getRotationMatrix2D((w / 2, h / 2), 1.5, 1.09)
        out = cv2.warpAffine(out, M, (w, h), flags=cv2.INTER_CUBIC)
        out = cv2.resize(out, (int(w * 0.8), int(h * 0.8)), interpolation=cv2.INTER_AREA)
    out = effects.apply_vignette(out, vignette) if vignette else out
    out = effects.apply_grain(out, grain, seed) if grain else out
    return np.clip(out, 0, 1).astype(np.float32)


def main() -> None:
    from .media.io import save_jpeg

    folder = Path(sys.argv[1] if len(sys.argv) > 1 else ".").expanduser()
    for i in range(2):
        o = scene(seed=i)
        save_jpeg(o, folder / f"test_pair_{i + 1}_original.jpg")
        save_jpeg(edited_version(o, seed=i + 5), folder / f"test_pair_{i + 1}_vsco.jpg")
    print(f"Wrote 2 synthetic pairs to {folder}")


if __name__ == "__main__":
    main()
