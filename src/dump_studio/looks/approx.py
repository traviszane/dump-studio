"""Approximate look from edited photos only (no originals). Always labeled "approximate".

Without the original we can't know what changed, so we estimate the look's signature from
statistics that are usually stable across a preset, relative to a neutral photo:
- tone: luminance quantiles of the edits vs. a neutral reference curve (catches faded
  blacks, muted highlights, contrast);
- tint: average a*/b* in shadows, midtones and highlights (split toning), assuming the
  scene averages to gray in each zone (gray world);
- saturation: average chroma relative to a typical natural photo.
These become a LUT in CIELAB.
"""

from __future__ import annotations

import numpy as np

from . import cube
from .color import lab_to_rgb, rgb_to_lab

# Luminance (L*) quantiles of a typical, ungraded phone photo at q = 0, 0.01, ..., 1.
_Q = np.linspace(0, 1, 101)
_REF_L = 100 * (0.5 - 0.5 * np.cos(np.pi * _Q)) ** 0.95  # soft S, full range
_REF_CHROMA = 22.0


def _zones(L):
    s = np.clip((50 - L) / 35, 0, 1)
    h = np.clip((L - 50) / 35, 0, 1)
    return s, 1 - s - h, h


def approx_look(edited: list[np.ndarray], n: int = 33) -> np.ndarray:
    labs = [rgb_to_lab(e[:: max(1, e.shape[0] // 400), :: max(1, e.shape[1] // 400)])
            .reshape(-1, 3) for e in edited]
    lab = np.concatenate(labs)
    L, a, b = lab[:, 0], lab[:, 1], lab[:, 2]

    # Tone: average quantile curve across images (each image weighted equally).
    qs = np.mean([np.quantile(x[:, 0], _Q) for x in labs], axis=0)
    qs = np.maximum.accumulate(qs)

    zs, zm, zh = _zones(L)
    tint = []
    for z in (zs, zm, zh):
        wsum = max(z.sum(), 1e-6)
        tint.append((float((z * a).sum() / wsum), float((z * b).sum() / wsum)))
    tint = np.clip(np.array(tint), -25, 25)
    chroma = np.hypot(a - np.interp(L, [0, 50, 100], tint[:, 0]),
                      b - np.interp(L, [0, 50, 100], tint[:, 1]))
    sat = float(np.clip(np.mean(chroma) / _REF_CHROMA, 0.55, 1.4))

    grid = rgb_to_lab(cube.identity(n).reshape(-1, 3))
    gL = np.interp(grid[:, 0], _REF_L, qs)
    s_, m_, h_ = _zones(gL)
    ta = s_ * tint[0, 0] + m_ * tint[1, 0] + h_ * tint[2, 0]
    tb = s_ * tint[0, 1] + m_ * tint[1, 1] + h_ * tint[2, 1]
    out = np.stack([gL, grid[:, 1] * sat + ta, grid[:, 2] * sat + tb], axis=-1)
    return lab_to_rgb(out).reshape(n, n, n, 3).astype(np.float32)
