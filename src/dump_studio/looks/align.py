"""Align an original photo to its VSCO-edited version.

The edit may be resized, cropped or straightened. We map the original into the edit's frame
(every edit pixel then has a matching original pixel) and return a validity mask.

1. Same aspect ratio → plain resize, then verify with feature matching.
2. Otherwise (or if the resize check fails) → SIFT features on contrast-equalized grayscale
   (robust to the color grade), ratio test, RANSAC similarity transform
   (rotation + uniform scale + translation).
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from .color import luminance


@dataclass
class Alignment:
    original: np.ndarray  # original warped into the edit's frame, float32 (H, W, 3)
    edited: np.ndarray    # edited image, float32 (H, W, 3)
    mask: np.ndarray      # bool (H, W): pixels where both are valid
    method: str           # "resize" | "features"
    matrix: np.ndarray    # 2×3 affine mapping original coords -> edit coords
    inliers: int = 0
    rotation_deg: float = 0.0
    scale: float = 1.0


def _gray8(img: np.ndarray) -> np.ndarray:
    g = (np.clip(luminance(img), 0, 1) * 255).astype(np.uint8)
    return cv2.createCLAHE(clipLimit=3.0, tileGridSize=(8, 8)).apply(g)


def _feature_transform(orig: np.ndarray, edit: np.ndarray) -> tuple[np.ndarray | None, int]:
    sift = cv2.SIFT_create(nfeatures=4000)
    k1, d1 = sift.detectAndCompute(_gray8(orig), None)
    k2, d2 = sift.detectAndCompute(_gray8(edit), None)
    if d1 is None or d2 is None or len(k1) < 8 or len(k2) < 8:
        return None, 0
    matches = cv2.BFMatcher(cv2.NORM_L2).knnMatch(d1, d2, k=2)
    good = [m for m, *rest in matches if rest and m.distance < 0.75 * rest[0].distance]
    if len(good) < 8:
        return None, 0
    p1 = np.float32([k1[m.queryIdx].pt for m in good])
    p2 = np.float32([k2[m.trainIdx].pt for m in good])
    M, inl = cv2.estimateAffinePartial2D(p1, p2, method=cv2.RANSAC,
                                         ransacReprojThreshold=2.0, maxIters=5000,
                                         confidence=0.999)
    if M is None:
        return None, 0
    return M, int(inl.sum())


def _refine_ecc(orig: np.ndarray, edit: np.ndarray, M: np.ndarray) -> np.ndarray:
    """Sub-pixel refinement with ECC (correlation-based, so robust to the color grade)."""
    h, w = edit.shape[:2]
    tmpl = cv2.GaussianBlur(_gray8(edit).astype(np.float32) / 255, (0, 0), 1.0)
    src = cv2.GaussianBlur(_gray8(orig).astype(np.float32) / 255, (0, 0), 1.0)
    warp = cv2.invertAffineTransform(M).astype(np.float32)  # edit coords -> orig coords
    try:
        _, warp = cv2.findTransformECC(
            tmpl, src, warp, cv2.MOTION_AFFINE,
            (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 100, 1e-6), None, 5)
    except cv2.error:
        return M
    refined = cv2.invertAffineTransform(warp)
    corners = np.array([[0, 0, 1], [w, 0, 1], [0, h, 1], [w, h, 1]], float)
    if np.abs(corners @ refined.T - corners @ M.T).max() > 0.02 * max(w, h):
        return M  # refinement wandered off; keep the feature estimate
    return refined


def align(original: np.ndarray, edited: np.ndarray, work_side: int = 1600) -> Alignment:
    """Align at most `work_side` px on the long edge (both images get downscaled to it)."""
    eh, ew = edited.shape[:2]
    s = min(1.0, work_side / max(eh, ew))
    edit = cv2.resize(edited, (round(ew * s), round(eh * s)), interpolation=cv2.INTER_AREA) \
        if s < 1 else edited
    h, w = edit.shape[:2]
    oh, ow = original.shape[:2]
    # Bring the original near the same scale first so SIFT scales match.
    so = min(1.0, (max(h, w) * 1.25) / max(oh, ow))
    orig = cv2.resize(original, (round(ow * so), round(oh * so)), interpolation=cv2.INTER_AREA) \
        if so < 1 else original

    same_aspect = abs((ow / oh) - (w / h)) < 0.01
    M, inliers = _feature_transform(orig, edit)
    method = "features"
    if M is not None and inliers >= 12:
        scale = float(np.hypot(M[0, 0], M[1, 0]))
        rot = float(np.degrees(np.arctan2(M[1, 0], M[0, 0])))
        if same_aspect:
            # Prefer the exact resize when features agree it's just a resize.
            rs = np.array([[w / orig.shape[1], 0, 0], [0, h / orig.shape[0], 0]])
            corners = np.array([[0, 0, 1], [orig.shape[1], 0, 1], [0, orig.shape[0], 1],
                                [orig.shape[1], orig.shape[0], 1]], float)
            if np.abs(corners @ M.T - corners @ rs.T).max() < 0.01 * max(w, h):
                M, method, rot, scale = rs, "resize", 0.0, w / orig.shape[1]
    elif same_aspect:
        M = np.array([[w / orig.shape[1], 0, 0], [0, h / orig.shape[0], 0]])
        method, rot, scale, inliers = "resize", 0.0, w / orig.shape[1], 0
    else:
        raise ValueError(
            "Couldn't line up this pair. Make sure both files show the same photo "
            "(crops and small rotations are fine)."
        )

    if method == "features":
        M = _refine_ecc(orig, edit, M)
        scale = float(np.hypot(M[0, 0], M[1, 0]))
        rot = float(np.degrees(np.arctan2(M[1, 0], M[0, 0])))

    warped = cv2.warpAffine(orig, M, (w, h), flags=cv2.INTER_AREA if method == "resize"
                            else cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
    valid = cv2.warpAffine(np.ones(orig.shape[:2], np.uint8), M, (w, h),
                           flags=cv2.INTER_NEAREST, borderValue=0)
    valid = cv2.erode(valid, np.ones((5, 5), np.uint8)) > 0
    if valid.mean() < 0.3:
        raise ValueError("The edited photo only overlaps a small part of the original.")
    # Express M relative to the full-resolution original (for grain analysis at full res).
    M_full = M.copy()
    M_full[:, :2] = M[:, :2] * so
    return Alignment(warped.astype(np.float32), edit.astype(np.float32), valid, method,
                     M_full, inliers, rot, scale)
