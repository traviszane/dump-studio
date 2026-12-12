"""Reading and writing still images.

Everything is converted to sRGB float32 arrays in [0, 1], shape (H, W, 3), with EXIF
orientation applied. iPhone HEIC files are usually Display P3; we convert via their ICC
profile so colors match what Photos shows.
"""

from __future__ import annotations

import io
from pathlib import Path

import numpy as np
from PIL import Image, ImageCms, ImageOps

try:
    from pillow_heif import register_heif_opener

    register_heif_opener()
except ImportError:  # pragma: no cover
    pass

PHOTO_EXTS = {".jpg", ".jpeg", ".png", ".heic", ".heif", ".webp", ".tif", ".tiff"}
VIDEO_EXTS = {".mov", ".mp4", ".m4v"}

_SRGB = ImageCms.createProfile("sRGB")


def is_photo(path: str | Path) -> bool:
    return Path(path).suffix.lower() in PHOTO_EXTS


def is_video(path: str | Path) -> bool:
    return Path(path).suffix.lower() in VIDEO_EXTS


def _to_srgb(im: Image.Image) -> Image.Image:
    icc = im.info.get("icc_profile")
    if im.mode not in ("RGB", "RGBA"):
        im = im.convert("RGBA" if "A" in im.getbands() else "RGB")
    if im.mode == "RGBA":
        bg = Image.new("RGB", im.size, (255, 255, 255))
        bg.paste(im, mask=im.split()[3])
        im = bg
    if icc:
        try:
            src = ImageCms.ImageCmsProfile(io.BytesIO(icc))
            desc = (ImageCms.getProfileDescription(src) or "").lower()
            if "srgb" not in desc:
                im = ImageCms.profileToProfile(im, src, _SRGB, outputMode="RGB")
        except (ImageCms.PyCMSError, OSError):
            pass
    return im


def open_pil(path: str | Path, max_side: int | None = None) -> Image.Image:
    im = Image.open(path)
    im = ImageOps.exif_transpose(im)
    if max_side:
        im.draft("RGB", (max_side, max_side))  # fast JPEG downscale on decode
    im = _to_srgb(im)
    if max_side and max(im.size) > max_side:
        im.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
    return im


def load_image(path: str | Path, max_side: int | None = None) -> np.ndarray:
    """Load any supported photo as sRGB float32 (H, W, 3) in [0, 1]."""
    im = open_pil(path, max_side)
    return np.asarray(im, dtype=np.float32) / 255.0


def to_uint8(img: np.ndarray) -> np.ndarray:
    return (np.clip(img, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)


def to_pil(img: np.ndarray) -> Image.Image:
    return Image.fromarray(to_uint8(img))


def save_jpeg(img: np.ndarray | Image.Image, path: str | Path, quality: int = 95) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    im = img if isinstance(img, Image.Image) else to_pil(img)
    im.save(path, "JPEG", quality=quality, subsampling=0, optimize=True)
    return path


def jpeg_bytes(img: np.ndarray | Image.Image, quality: int = 88) -> bytes:
    buf = io.BytesIO()
    im = img if isinstance(img, Image.Image) else to_pil(img)
    im.save(buf, "JPEG", quality=quality)
    return buf.getvalue()


def resize_max(img: np.ndarray, max_side: int) -> np.ndarray:
    import cv2

    h, w = img.shape[:2]
    s = max_side / max(h, w)
    if s >= 1:
        return img
    return cv2.resize(img, (round(w * s), round(h * s)), interpolation=cv2.INTER_AREA)
