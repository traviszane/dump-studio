"""Fit a smooth 3D LUT from matched (source color, target color) samples.

We solve for every node of an N×N×N grid at once with sparse regularized least squares:

    minimize  w_d * Σ_i |trilinear(LUT, src_i) - dst_i|²      (match the samples)
            + λ_s * |second differences of LUT|²                (stay smooth)
            + λ_p * |LUT - affine(grid)|²                       (sensible far from data)

Second differences (not first) are penalized, so the LUT extends linearly into colors that
never appear in the samples, and the weak affine prior keeps those regions anchored to the
overall color shift instead of drifting.
"""

from __future__ import annotations

import numpy as np
import scipy.sparse as sp
from scipy.sparse.linalg import cg

from . import cube


def _interp_matrix(src: np.ndarray, n: int) -> sp.csr_matrix:
    """Sparse (M, n³) trilinear interpolation weights for sample colors in [0,1]."""
    x = np.clip(src, 0, 1) * (n - 1)
    i0 = np.minimum(x.astype(np.int64), n - 2)
    f = x - i0
    m = src.shape[0]
    rows, cols, vals = [], [], []
    ar = np.arange(m)
    for dr in (0, 1):
        wr = f[:, 0] if dr else 1 - f[:, 0]
        for dg in (0, 1):
            wg = f[:, 1] if dg else 1 - f[:, 1]
            for db in (0, 1):
                wb = f[:, 2] if db else 1 - f[:, 2]
                rows.append(ar)
                cols.append(((i0[:, 0] + dr) * n + (i0[:, 1] + dg)) * n + (i0[:, 2] + db))
                vals.append(wr * wg * wb)
    return sp.csr_matrix(
        (np.concatenate(vals), (np.concatenate(rows), np.concatenate(cols))), shape=(m, n**3)
    )


def _smoothness(n: int) -> sp.csr_matrix:
    """Stacked second-difference operators (pure and mixed) over the 3D grid."""
    e = sp.identity(n, format="csr")
    d1 = sp.diags([-1.0, 1.0], [0, 1], shape=(n - 1, n), format="csr")
    d2 = sp.diags([1.0, -2.0, 1.0], [0, 1, 2], shape=(n - 2, n), format="csr")
    ops = [
        sp.kron(sp.kron(d2, e), e), sp.kron(sp.kron(e, d2), e), sp.kron(sp.kron(e, e), d2),
        sp.kron(sp.kron(d1, d1), e), sp.kron(sp.kron(d1, e), d1), sp.kron(sp.kron(e, d1), d1),
    ]
    return sp.vstack(ops, format="csr")


def affine_fit(src: np.ndarray, dst: np.ndarray) -> np.ndarray:
    """Least-squares 4×3 matrix W with dst ≈ [src, 1] @ W."""
    X = np.hstack([src, np.ones((src.shape[0], 1))])
    W, *_ = np.linalg.lstsq(X, dst, rcond=None)
    return W


def fit_lut(
    src: np.ndarray,
    dst: np.ndarray,
    weights: np.ndarray | None = None,
    n: int = 33,
    smoothness: float = 0.1,
    prior: float = 0.002,
) -> np.ndarray:
    """Return an (n, n, n, 3) LUT mapping src colors to dst colors (both (M, 3) in [0,1])."""
    src = np.asarray(src, dtype=np.float64).reshape(-1, 3)
    dst = np.asarray(dst, dtype=np.float64).reshape(-1, 3)
    m = src.shape[0]
    w = np.ones(m) if weights is None else np.asarray(weights, dtype=np.float64)
    w = w * (m / max(w.sum(), 1e-9))

    A = _interp_matrix(src, n)
    Aw = A.multiply(w[:, None]).tocsr()
    wd = n**3 / m  # scale-free: average node sees weight ~1 regardless of sample count
    S = _smoothness(n)
    M = (wd * (A.T @ Aw) + smoothness * (S.T @ S) + prior * sp.identity(n**3)).tocsr()

    grid = cube.identity(n).reshape(-1, 3).astype(np.float64)
    W = affine_fit(src, dst)
    base = np.clip(np.hstack([grid, np.ones((n**3, 1))]) @ W, -0.25, 1.25)

    diag = M.diagonal()
    precond = sp.diags(1.0 / np.maximum(diag, 1e-12))
    out = np.empty_like(base)
    for c in range(3):
        b = wd * (Aw.T @ dst[:, c]) + prior * base[:, c]
        x, _ = cg(M, b, x0=base[:, c], rtol=1e-7, maxiter=2000, M=precond)
        out[:, c] = x
    return np.clip(out, 0.0, 1.0).reshape(n, n, n, 3).astype(np.float32)
