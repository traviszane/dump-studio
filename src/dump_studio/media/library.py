"""Files the user picked (native macOS picker) and thumbnails for them.

Only paths the user explicitly picked or uploaded can be read through the API.
"""

from __future__ import annotations

import hashlib
import subprocess
from pathlib import Path

from .. import config
from . import io as mio

_ALLOWED: set[str] = set()


def allow(paths: list[Path]) -> None:
    _ALLOWED.update(str(p.resolve()) for p in paths)


def is_allowed(path: str | Path) -> bool:
    p = Path(path).resolve()
    return str(p) in _ALLOWED or config.home().resolve() in p.parents


def describe(p: Path) -> dict:
    return {"path": str(p), "name": p.name, "kind": "video" if mio.is_video(p) else "photo",
            "size": p.stat().st_size}


def media_in(folder: Path) -> list[Path]:
    return sorted(p for p in folder.rglob("*") if p.is_file() and not p.name.startswith(".")
                  and (mio.is_photo(p) or mio.is_video(p)))


_PICK_FILES = '''
activate
set fs to choose file with prompt "%s" of type {"public.image", "public.movie"} ¬
    with multiple selections allowed
set out to ""
repeat with f in fs
    set out to out & POSIX path of f & linefeed
end repeat
return out
'''

_PICK_FOLDER = '''
activate
return POSIX path of (choose folder with prompt "%s")
'''


def pick(kind: str = "files", prompt: str = "Choose photos and videos") -> list[Path]:
    """Open the native macOS picker. Returns [] if cancelled."""
    script = (_PICK_FOLDER if kind == "folder" else _PICK_FILES) % prompt.replace('"', "")
    r = subprocess.run(["osascript", "-e", script], capture_output=True, text=True)
    if r.returncode != 0:
        return []
    raw = [Path(line) for line in r.stdout.splitlines() if line.strip()]
    if kind == "folder":
        files = media_in(raw[0]) if raw else []
    else:
        files = [p for p in raw if mio.is_photo(p) or mio.is_video(p)]
    allow(files)
    return files


def thumb(path: str | Path, size: int = 480) -> Path:
    p = Path(path)
    st = p.stat()
    key = hashlib.sha1(f"{p.resolve()}|{st.st_mtime_ns}|{size}".encode()).hexdigest()[:16]
    out = config.home() / ".cache" / "thumbs" / f"{key}.jpg"
    if out.exists():
        return out
    out.parent.mkdir(parents=True, exist_ok=True)
    if mio.is_video(p):
        from .video import ffmpeg_bin

        subprocess.run([ffmpeg_bin(), "-y", "-v", "error", "-ss", "0.5", "-i", str(p),
                        "-frames:v", "1", "-vf",
                        f"scale={size}:{size}:force_original_aspect_ratio=decrease",
                        str(out)], check=True)
        if not out.exists():  # very short clip: grab the first frame
            subprocess.run([ffmpeg_bin(), "-y", "-v", "error", "-i", str(p), "-frames:v", "1",
                            "-vf", f"scale={size}:{size}:force_original_aspect_ratio=decrease",
                            str(out)], check=True)
    else:
        mio.save_jpeg(mio.open_pil(p, size), out, quality=85)
    return out
