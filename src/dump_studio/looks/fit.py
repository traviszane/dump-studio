"""Look Lab pipeline: pairs of (original, VSCO edit) -> LUT + grain + vignette + accuracy.

Steps per pair: align → sample matched pixels (lightly blurred so grain doesn't bias the
fit, weighted toward flat areas, 15% held out for scoring). Then:
1. fit a first LUT on all pairs;
2. estimate the vignette against it, divide it out of the edits, refit the LUT;
3. estimate grain on a full-resolution crop;
4. score: mean CIEDE2000 between edit and LUT+vignette on held-out pixels, plus a heatmap.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np

from .. import config
from . import cube, effects
from .align import Alignment, align
from .color import delta_e2000, rgb_to_lab
from .lut_fit import fit_lut


@dataclass
class PairResult:
    alignment: Alignment
    delta_e: float = 0.0
    p95: float = 0.0
    heat: np.ndarray | None = None  # ΔE map (H, W) float32
    full_size: tuple[int, int] = (0, 0)


@dataclass
class LookFit:
    lut: np.ndarray
    grain: effects.Grain
    vignette: effects.Vignette
    pairs: list[PairResult] = field(default_factory=list)
    approximate: bool = False

    @property
    def delta_e(self) -> float:
        return float(np.mean([p.delta_e for p in self.pairs])) if self.pairs else 0.0


def clamp_strength(strength: float) -> float:
    return float(np.clip(strength, 0.0, config.load()["look"]["max_strength"]))


def render(img: np.ndarray, lut: np.ndarray, grain: effects.Grain | None = None,
           vignette: effects.Vignette | None = None, strength: float = 1.0,
           seed: int = 0) -> np.ndarray:
    """Apply a look to an sRGB float image (LUT → vignette → grain), clipped to [0,1].

    strength scales the whole look: 0 = original, 1 = as learned, up to
    [look].max_strength to push it further."""
    strength = clamp_strength(strength)
    out = cube.apply(img, cube.blend(lut, strength))
    if vignette is not None:
        v = effects.Vignette(vignette.strength * strength, vignette.radius)
        out = effects.apply_vignette(out, v)
    if grain is not None:
        out = effects.apply_grain(out, effects.Grain(grain.strength * strength, grain.size),
                                  seed)
    return np.clip(out, 0, 1).astype(np.float32)


def _samples(al: Alignment, rng: np.random.Generator, n: int, holdout: np.ndarray):
    o = cv2.GaussianBlur(al.original, (0, 0), 1.2)
    e = cv2.GaussianBlur(al.edited, (0, 0), 1.2)
    g = cv2.cvtColor(o, cv2.COLOR_RGB2GRAY)
    grad = np.hypot(cv2.Sobel(g, cv2.CV_32F, 1, 0), cv2.Sobel(g, cv2.CV_32F, 0, 1))
    ok = al.mask & ~holdout
    idx = np.flatnonzero(ok)
    if len(idx) > n:
        idx = rng.choice(idx, n, replace=False)
    w = 1.0 / (1.0 + 20.0 * grad.reshape(-1)[idx])
    return o.reshape(-1, 3)[idx], e.reshape(-1, 3)[idx], w, idx


def fit_pairs(pairs: list[tuple[np.ndarray, np.ndarray]], seed: int = 0) -> LookFit:
    """pairs: list of (original, edited) full-resolution sRGB float images."""
    cfg = config.load()["look"]
    n, sm, pr = cfg["lut_size"], cfg["smoothness"], cfg["prior"]
    per_pair = max(20_000, cfg["fit_samples"] // max(len(pairs), 1))
    rng = np.random.default_rng(seed)

    results, data = [], []
    for orig, edit in pairs:
        al = align(orig, edit)
        holdout = rng.random(al.mask.shape) < 0.15
        src, dst, w, idx = _samples(al, rng, per_pair, holdout)
        results.append(PairResult(al, full_size=(edit.shape[1], edit.shape[0])))
        data.append((src, dst, w, idx, holdout))

    def _fit(targets):
        S = np.concatenate([d[0] for d in data])
        T = np.concatenate(targets)
        W = np.concatenate([d[2] for d in data])
        return fit_lut(S, T, W, n=n, smoothness=sm, prior=pr)

    # Alternate LUT fit and vignette estimate: dark corners otherwise get partly absorbed
    # into the LUT (corners are often one kind of color, e.g. ground), so each round fits
    # the LUT on de-vignetted targets and re-estimates the vignette against it.
    vig = effects.Vignette()
    lut = _fit([d[1] for d in data])
    for _ in range(3):
        vigs = []
        for r in results:
            model = cube.apply(r.alignment.original, lut)
            vigs.append((effects.estimate_vignette(r.alignment.edited, model,
                                                   r.alignment.mask),
                         r.alignment.mask.sum()))
        tot = sum(wt for _, wt in vigs)
        new = effects.Vignette(
            round(float(sum(v.strength * wt for v, wt in vigs) / tot), 3),
            round(float(sum(v.radius * wt for v, wt in vigs) / tot), 2),
        )
        if abs(new.strength) < 1e-6 and abs(vig.strength) < 1e-6:
            break
        converged = abs(new.strength - vig.strength) < 0.01
        vig = new
        targets = []
        for r, d in zip(results, data):
            h, w_ = r.alignment.edited.shape[:2]
            f = effects.vignette_factor(effects.radius_map(h, w_), vig).reshape(-1)[d[3]]
            targets.append(np.clip(d[1] / np.maximum(f[:, None], 0.2), 0, 1))
        lut = _fit(targets)
        if converged:
            break

    # Grain at full resolution (largest pair only; grain is a global setting).
    big_i = int(np.argmax([r.full_size[0] * r.full_size[1] for r in results]))
    grain = _grain_full(pairs[big_i], results[big_i].alignment, lut, vig)

    # Score on held-out pixels. Both are blurred (σ 2.5 px) so grain, a random texture,
    # isn't counted as color error: the score measures color only.
    for r, d in zip(results, data):
        al = r.alignment
        model = render(al.original, lut, None, vig)
        lab_m = rgb_to_lab(cv2.GaussianBlur(model, (0, 0), 2.5))
        lab_e = rgb_to_lab(cv2.GaussianBlur(al.edited, (0, 0), 2.5))
        de = delta_e2000(lab_m, lab_e).astype(np.float32)
        de[~al.mask] = 0
        sel = al.mask & d[4]
        r.delta_e = round(float(de[sel].mean()), 2)
        r.p95 = round(float(np.quantile(de[sel], 0.95)), 2)
        r.heat = cv2.GaussianBlur(de, (0, 0), 3)
    return LookFit(lut, grain, vig, results)


def _grain_full(pair, al: Alignment, lut, vig) -> effects.Grain:
    orig_full, edit_full = pair
    H, W = edit_full.shape[:2]
    s = al.edited.shape[1] / W  # edit work scale
    M = al.matrix / s  # full-res original -> full-res edit
    cs = min(1024, H, W)
    y0, x0 = (H - cs) // 2, (W - cs) // 2
    Mc = M.copy()
    Mc[:, 2] -= (x0, y0)
    orig_crop = cv2.warpAffine(orig_full, Mc, (cs, cs), flags=cv2.INTER_CUBIC)
    edit_crop = edit_full[y0:y0 + cs, x0:x0 + cs]
    model = cube.apply(orig_crop, lut)
    r = effects.radius_map(H, W)[y0:y0 + cs, x0:x0 + cs]
    model = model * effects.vignette_factor(r, vig)[..., None]
    return effects.estimate_grain_crop(edit_crop, model, W)


def heat_rgb(heat: np.ndarray, mask: np.ndarray, max_de: float = 10.0) -> np.ndarray:
    """ΔE map → RGB float image: transparent-ish dark where accurate, hot where off."""
    v = np.clip(heat / max_de, 0, 1)
    rgb = cv2.applyColorMap((v * 255).astype(np.uint8), cv2.COLORMAP_INFERNO)
    rgb = cv2.cvtColor(rgb, cv2.COLOR_BGR2RGB).astype(np.float32) / 255
    rgb[~mask] = 0.08
    return rgb
