"""Grain and vignette: the models used both to render a look and to estimate it.

Vignette: brightness factor 1 - strength * t², t = clip((r - radius) / (1 - radius), 0, 1),
r = distance from center / half-diagonal. Negative strength brightens the corners.

Grain: monochrome Gaussian noise blurred with sigma = size px at a 2000 px reference width
(so it looks the same at any resolution), normalized to unit std, scaled by `strength` and
by a midtone weight (grain shows most in midtones, like film).
"""

from __future__ import annotations

from dataclasses import asdict, dataclass

import cv2
import numpy as np

from .color import luminance

REF_WIDTH = 2000.0


@dataclass
class Vignette:
    strength: float = 0.0
    radius: float = 0.5

    def to_dict(self):
        return asdict(self)


@dataclass
class Grain:
    strength: float = 0.0  # std of added noise in [0,1] units at midtones
    size: float = 1.0      # blur sigma in px at REF_WIDTH

    def to_dict(self):
        return asdict(self)


def radius_map(h: int, w: int) -> np.ndarray:
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    cy, cx = (h - 1) / 2, (w - 1) / 2
    return np.hypot(y - cy, x - cx) / np.hypot(cy, cx)


def vignette_factor(r: np.ndarray, v: Vignette) -> np.ndarray:
    t = np.clip((r - v.radius) / max(1.0 - v.radius, 1e-3), 0.0, 1.0)
    return (1.0 - v.strength * t * t).astype(np.float32)


def apply_vignette(img: np.ndarray, v: Vignette) -> np.ndarray:
    if abs(v.strength) < 1e-4:
        return img
    f = vignette_factor(radius_map(*img.shape[:2]), v)
    return img * f[..., None]


def midtone_weight(y: np.ndarray) -> np.ndarray:
    return 0.5 + 2.0 * y * (1.0 - y)


def grain_field(h: int, w: int, g: Grain, seed: int = 0) -> np.ndarray:
    rng = np.random.default_rng(seed)
    noise = rng.standard_normal((h, w)).astype(np.float32)
    sigma = g.size * w / REF_WIDTH
    if sigma > 0.3:
        noise = cv2.GaussianBlur(noise, (0, 0), sigma)
        noise /= max(float(noise.std()), 1e-6)
    return noise


def apply_grain(img: np.ndarray, g: Grain, seed: int = 0) -> np.ndarray:
    if g.strength < 1e-4:
        return img
    h, w = img.shape[:2]
    n = grain_field(h, w, g, seed) * g.strength * midtone_weight(luminance(img))
    return img + n[..., None]


# ---------- estimation ----------


def estimate_vignette(edit: np.ndarray, model: np.ndarray, mask: np.ndarray) -> Vignette:
    """Fit the vignette that best explains edit ≈ model * factor(r)."""
    ye, ym = luminance(edit), luminance(model)
    ok = mask & (ym > 0.06) & (ym < 0.97) & (ye < 0.99)
    if ok.sum() < 1000:
        return Vignette()
    r = radius_map(*edit.shape[:2])[ok]
    ratio = ye[ok] / ym[ok]
    bins = np.linspace(0, 1.0, 26)
    idx = np.clip(np.digitize(r, bins) - 1, 0, len(bins) - 2)
    centers, meds, counts = [], [], []
    for b in range(len(bins) - 1):
        sel = idx == b
        if sel.sum() > 50:
            centers.append((bins[b] + bins[b + 1]) / 2)
            meds.append(np.median(ratio[sel]))
            counts.append(np.sqrt(sel.sum()))
    if len(centers) < 6:
        return Vignette()
    c, y, wts = np.array(centers), 1.0 - np.array(meds), np.array(counts)
    # Normalize: center brightness ratio should be 1 (the LUT absorbs global exposure).
    y = y - np.average(y[c < 0.25], weights=wts[c < 0.25]) if (c < 0.25).any() else y
    best = (np.inf, Vignette())
    for radius in np.arange(0.0, 0.91, 0.05):
        t = np.clip((c - radius) / (1 - radius), 0, 1) ** 2
        denom = float(np.sum(wts * t * t))
        if denom < 1e-6:
            continue
        s = float(np.sum(wts * t * y) / denom)
        err = float(np.sum(wts * (y - s * t) ** 2))
        if err < best[0]:
            best = (err, Vignette(round(s, 3), round(float(radius), 2)))
    v = best[1]
    if abs(v.strength) < 0.02:
        return Vignette(0.0, v.radius)
    v.strength = float(np.clip(v.strength, -0.6, 0.9))
    return v



def estimate_grain_crop(edit: np.ndarray, model: np.ndarray, full_width: int) -> Grain:
    """edit/model: aligned full-res crops (H, W, 3). full_width: width of the full edit."""
    ye, ym = luminance(edit), luminance(model)
    res = (ye - ym).astype(np.float32)
    hp = res - cv2.GaussianBlur(res, (0, 0), 4.0)
    # Flat, mid-brightness areas only: edges carry alignment and fit errors.
    gx = cv2.Sobel(cv2.GaussianBlur(ym, (0, 0), 1.5), cv2.CV_32F, 1, 0)
    gy = cv2.Sobel(cv2.GaussianBlur(ym, (0, 0), 1.5), cv2.CV_32F, 0, 1)
    grad = np.hypot(gx, gy)
    flat = (grad < np.quantile(grad, 0.4)) & (ym > 0.12) & (ym < 0.9)
    flat = cv2.erode(flat.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    if flat.sum() < 2000:
        return Grain()
    # Robust std (MAD) so leftover edges don't inflate it.
    vals = hp[flat]
    std = 1.4826 * float(np.median(np.abs(vals - np.median(vals))))
    # The 4 px high-pass removes some power from coarse grain; correct after size is known.
    strength = std / float(np.mean(midtone_weight(ym[flat])))

    # Grain size from the autocorrelation half-width (Gaussian-blurred white noise with
    # blur sigma s has autocorrelation half-max radius ≈ 1.665 s).
    z = np.where(flat, hp, 0).astype(np.float32)
    F = np.fft.rfft2(z)
    ac = np.fft.irfft2(F * np.conj(F), s=z.shape)
    ac = np.fft.fftshift(ac) / max(ac[0, 0], 1e-12)
    cy, cx = np.array(ac.shape) // 2
    prof = [1.0]
    for rr in range(1, 12):
        ring = [ac[cy + rr, cx], ac[cy - rr, cx], ac[cy, cx + rr], ac[cy, cx - rr]]
        prof.append(float(np.mean(ring)))
    prof = np.array(prof)
    below = np.where(prof < 0.5)[0]
    if len(below) == 0:
        r_half = 11.0
    else:
        k = below[0]
        r_half = (k - 1) + (prof[k - 1] - 0.5) / max(prof[k - 1] - prof[k], 1e-6)
    sigma_px = max(r_half / 1.665, 0.0)
    # Pixel-level (white) noise has r_half ≈ 0.5 → treat sigma < 0.35 px as "fine".
    size = sigma_px * REF_WIDTH / full_width
    # High-pass compensation: blurred noise loses variance to a σ=4 high-pass.
    if sigma_px > 0.3:
        keep = 1.0 - (sigma_px**2 / (sigma_px**2 + 16.0)) ** 0.5
        strength /= max(np.sqrt(keep), 0.5)
    if strength < 0.004:
        return Grain(0.0, round(float(np.clip(size, 0.3, 6.0)), 2))
    return Grain(round(float(min(strength, 0.2)), 4), round(float(np.clip(size, 0.3, 6.0)), 2))
