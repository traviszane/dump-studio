"""3D LUTs: identity, trilinear apply, strength blend, and .cube read/write.

A LUT is a float32 array of shape (N, N, N, 3) indexed lut[r, g, b] -> output RGB, with
inputs and outputs in sRGB-encoded [0, 1] (same space as JPEGs and ffmpeg's lut3d).
"""

from __future__ import annotations

from pathlib import Path

import numpy as np


def identity(n: int = 33) -> np.ndarray:
    g = np.linspace(0.0, 1.0, n, dtype=np.float32)
    r, gg, b = np.meshgrid(g, g, g, indexing="ij")
    return np.stack([r, gg, b], axis=-1)


def blend(lut: np.ndarray, strength: float) -> np.ndarray:
    """Exact strength blend: trilinear interpolation is linear in the node values, so
    mixing with the identity LUT equals mixing the output images.

    Strength below 1 tones the look down; above 1 pushes each color further in the
    direction the look moves it (clipped to [0, 1]). Negative values count as 0.
    """
    strength = max(float(strength), 0.0)
    if strength == 1.0:
        return lut
    out = identity(lut.shape[0]) * (1 - strength) + lut * strength
    return np.clip(out, 0.0, 1.0).astype(np.float32) if strength > 1.0 else out


def apply(img: np.ndarray, lut: np.ndarray, chunk: int = 1 << 20) -> np.ndarray:
    """Apply a LUT to an (H, W, 3) or (M, 3) float image with trilinear interpolation."""
    n = lut.shape[0]
    flat = img.reshape(-1, 3)
    out = np.empty_like(flat, dtype=np.float32)
    lut_flat = lut.reshape(-1, 3)
    for s in range(0, flat.shape[0], chunk):
        x = np.clip(flat[s:s + chunk], 0.0, 1.0) * (n - 1)
        i0 = np.minimum(x.astype(np.int32), n - 2)
        f = (x - i0).astype(np.float32)
        acc = np.zeros((x.shape[0], 3), dtype=np.float32)
        for dr in (0, 1):
            wr = f[:, 0] if dr else 1 - f[:, 0]
            for dg in (0, 1):
                wg = f[:, 1] if dg else 1 - f[:, 1]
                for db in (0, 1):
                    wb = f[:, 2] if db else 1 - f[:, 2]
                    idx = ((i0[:, 0] + dr) * n + (i0[:, 1] + dg)) * n + (i0[:, 2] + db)
                    acc += (wr * wg * wb)[:, None] * lut_flat[idx]
        out[s:s + chunk] = acc
    return out.reshape(img.shape)


def write_cube(lut: np.ndarray, path: str | Path, title: str = "Dump Studio look") -> Path:
    """Write an Adobe/Resolve .cube file (red varies fastest)."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    n = lut.shape[0]
    lines = [f'TITLE "{title}"', f"LUT_3D_SIZE {n}", "DOMAIN_MIN 0.0 0.0 0.0",
             "DOMAIN_MAX 1.0 1.0 1.0"]
    data = np.clip(lut, 0, 1).transpose(2, 1, 0, 3).reshape(-1, 3)  # b, g, r order
    lines += [f"{r:.6f} {g:.6f} {b:.6f}" for r, g, b in data]
    path.write_text("\n".join(lines) + "\n")
    return path


def read_cube(path: str | Path) -> np.ndarray:
    n = None
    rows: list[list[float]] = []
    for line in Path(path).read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if line.upper().startswith("LUT_3D_SIZE"):
            n = int(line.split()[1])
        elif line[0].isdigit() or line[0] in "-.":
            rows.append([float(v) for v in line.split()[:3]])
    if n is None or len(rows) != n**3:
        raise ValueError(f"Not a valid 3D .cube file: {path}")
    return np.asarray(rows, dtype=np.float32).reshape(n, n, n, 3).transpose(2, 1, 0, 3).copy()
