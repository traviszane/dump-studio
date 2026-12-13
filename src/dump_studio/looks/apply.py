"""Apply a saved look to photos and videos in bulk."""

from __future__ import annotations

from pathlib import Path

from PIL import Image

from ..media import io as mio
from ..media.video import apply_look_video
from .fit import clamp_strength, render
from .store import Look


def output_name(src: Path, out_dir: Path, look: Look) -> Path:
    ext = ".mp4" if mio.is_video(src) else ".jpg"
    cand = out_dir / f"{src.stem}_{look.id}{ext}"
    i = 2
    while cand.exists():
        cand = out_dir / f"{src.stem}_{look.id}-{i}{ext}"
        i += 1
    return cand


def _exif_bytes(src: Path) -> bytes | None:
    try:
        exif = Image.open(src).getexif()
        if not exif:
            return None
        exif[0x0112] = 1  # orientation already applied
        return exif.tobytes()
    except Exception:
        return None


def apply_photo(src: Path, dst: Path, look: Look, strength: float = 1.0,
                grain: bool = True, vignette: bool = True) -> Path:
    img = mio.load_image(src)
    out = render(img, look.lut, look.grain if grain else None,
                 look.vignette if vignette else None, strength)
    dst.parent.mkdir(parents=True, exist_ok=True)
    pil = mio.to_pil(out)
    exif = _exif_bytes(src)
    kw = {"exif": exif} if exif else {}
    pil.save(dst, "JPEG", quality=95, subsampling=0, optimize=True, **kw)
    return dst


def apply_file(src: Path, out_dir: Path, look: Look, strength: float = 1.0,
               grain: bool = True, vignette: bool = True, progress=None) -> Path:
    dst = output_name(src, out_dir, look)
    strength = clamp_strength(strength)
    if mio.is_video(src):
        return apply_look_video(src, dst, look.lut, strength,
                                look.grain if grain else None,
                                look.vignette if vignette else None, progress=progress)
    return apply_photo(src, dst, look, strength, grain, vignette)
