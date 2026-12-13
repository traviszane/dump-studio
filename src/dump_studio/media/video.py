"""ffmpeg/ffprobe helpers: probing, HDR→SDR as a LUT, and applying a look to a video.

iPhone videos are usually HDR (HLG, BT.2020). This ffmpeg build has no zscale/libplacebo,
so we fold the HDR→SDR conversion into the 3D LUT itself (a per-pixel tone curve is just
another color mapping) and let ffmpeg's lut3d do everything natively.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

import numpy as np

from ..looks import cube, effects


def ffmpeg_bin() -> str:
    exe = shutil.which("ffmpeg")
    if not exe:
        raise RuntimeError("ffmpeg not found. Install it with: brew install ffmpeg")
    return exe


def ffprobe_bin() -> str:
    exe = shutil.which("ffprobe")
    if not exe:
        raise RuntimeError("ffprobe not found. Install it with: brew install ffmpeg")
    return exe


@dataclass
class VideoInfo:
    path: Path
    width: int          # display width (after rotation)
    height: int
    duration: float
    fps: float
    has_audio: bool
    transfer: str       # e.g. "bt709", "arib-std-b67" (HLG), "smpte2084" (PQ)
    primaries: str
    created: datetime | None

    @property
    def hdr(self) -> str | None:
        if self.transfer == "arib-std-b67":
            return "hlg"
        if self.transfer == "smpte2084":
            return "pq"
        return None


def probe(path: str | Path) -> VideoInfo:
    out = subprocess.run(
        [ffprobe_bin(), "-v", "error", "-print_format", "json", "-show_streams",
         "-show_format", str(path)],
        capture_output=True, text=True, check=True,
    ).stdout
    d = json.loads(out)
    v = next(s for s in d["streams"] if s.get("codec_type") == "video")
    w, h = int(v["width"]), int(v["height"])
    rot = 0
    for sd in v.get("side_data_list", []) or []:
        if "rotation" in sd:
            rot = int(sd["rotation"])
    rot = int(v.get("tags", {}).get("rotate", rot))
    if abs(rot) % 180 == 90:
        w, h = h, w
    num, _, den = v.get("avg_frame_rate", "30/1").partition("/")
    fps = float(num) / float(den or 1) if float(den or 1) else 30.0
    tags = {**d.get("format", {}).get("tags", {}), **v.get("tags", {})}
    created = None
    for key in ("com.apple.quicktime.creationdate", "creation_time"):
        if key in tags:
            try:
                created = datetime.fromisoformat(tags[key].replace("Z", "+00:00"))
                break
            except ValueError:
                pass
    return VideoInfo(
        Path(path), w, h, float(d["format"].get("duration", v.get("duration", 0)) or 0),
        fps or 30.0, any(s.get("codec_type") == "audio" for s in d["streams"]),
        v.get("color_transfer", "bt709") or "bt709", v.get("color_primaries", "bt709") or "bt709",
        created,
    )


# ---------- HDR → SDR as a LUT ----------

_BT2020_TO_709 = np.array([[1.6605, -0.5876, -0.0728],
                           [-0.1246, 1.1329, -0.0083],
                           [-0.0182, -0.1006, 1.1187]])


def _hlg_inverse_oetf(e):
    a, b, c = 0.17883277, 0.28466892, 0.55991073
    return np.where(e <= 0.5, (e * e) / 3.0, (np.exp((e - c) / a) + b) / 12.0)


def _pq_eotf(e):
    m1, m2 = 2610 / 16384, 2523 / 4096 * 128
    c1, c2, c3 = 3424 / 4096, 2413 / 4096 * 32, 2392 / 4096 * 32
    p = np.power(np.clip(e, 0, 1), 1 / m2)
    return 10000.0 * np.power(np.maximum(p - c1, 0) / (c2 - c3 * p), 1 / m1)  # nits


def _shoulder(x, knee=0.75):
    """Identity below `knee`, smooth roll-off to 1.0 above (keeps SDR midtones intact)."""
    over = np.maximum(x - knee, 0)
    rng = 1.0 - knee
    return np.where(x <= knee, x, knee + rng * (1 - np.exp(-over / rng)))


def hdr_to_sdr(rgb: np.ndarray, kind: str) -> np.ndarray:
    """HLG/PQ-encoded BT.2020 RGB in [0,1] -> sRGB-encoded BT.709 in [0,1]."""
    if kind == "hlg":
        scene = _hlg_inverse_oetf(rgb)
        ys = scene @ np.array([0.2627, 0.6780, 0.0593])
        display = scene * np.power(np.maximum(ys, 1e-6), 0.2)[..., None]  # OOTF, 1000 nit
        rel = display * (1000.0 / 203.0)  # relative to SDR reference white
    else:
        rel = _pq_eotf(rgb) / 203.0
    lin709 = np.clip(rel @ _BT2020_TO_709.T, 0, None)
    lum = lin709 @ np.array([0.2126, 0.7152, 0.0722])
    mapped = _shoulder(lum)
    lin709 = lin709 * (mapped / np.maximum(lum, 1e-6))[..., None]
    lin709 = np.clip(lin709, 0, 1)
    return np.where(lin709 <= 0.0031308, lin709 * 12.92,
                    1.055 * np.power(lin709, 1 / 2.4) - 0.055)


def compose_lut(look_lut: np.ndarray | None, hdr: str | None, n: int = 65) -> np.ndarray:
    """One LUT = (HDR→SDR if needed) then the look."""
    grid = cube.identity(n).reshape(-1, 3).astype(np.float64)
    x = hdr_to_sdr(grid, hdr) if hdr else grid
    if look_lut is not None:
        x = cube.apply(x.astype(np.float32), look_lut)
    return x.reshape(n, n, n, 3).astype(np.float32)


# ---------- apply a look to a video ----------


def _write_gray16(path: Path, arr: np.ndarray) -> None:
    import cv2

    cv2.imwrite(str(path), (np.clip(arr, 0, 1) * 65535).astype(np.uint16))


def _grain_clip(tmp: Path, w: int, h: int, fps: float, g: effects.Grain) -> Path:
    """24 frames of mid-gray + our grain model, lossless, looped under the video."""
    import cv2

    d = tmp / "grain"
    d.mkdir()
    for i in range(24):
        n = effects.grain_field(h, w, g, seed=i) * g.strength * 0.85  # avg midtone weight
        cv2.imwrite(str(d / f"{i:03d}.png"), (np.clip(0.5 + n, 0, 1) * 65535).astype(np.uint16))
    return d / "%03d.png"


def apply_look_video(src: str | Path, dst: str | Path, lut: np.ndarray | None,
                     strength: float = 1.0, grain: effects.Grain | None = None,
                     vignette: effects.Vignette | None = None, crf: int = 17,
                     progress=None) -> Path:
    """Apply look to a video with ffmpeg (keeps audio, metadata and frame rate)."""
    info = probe(src)
    dst = Path(dst)
    dst.parent.mkdir(parents=True, exist_ok=True)
    w, h = info.width, info.height
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        look = cube.blend(lut, strength) if lut is not None else None
        lut_path = cube.write_cube(compose_lut(look, info.hdr), tmp / "look.cube")
        inputs = ["-i", str(src)]
        chain = f"[0:v]format=gbrp16le,lut3d=file='{lut_path}':interp=tetrahedral[c]"
        last = "c"
        idx = 1
        if vignette is not None and abs(vignette.strength * strength) > 0.005:
            v = effects.Vignette(vignette.strength * strength, vignette.radius)
            f = effects.vignette_factor(effects.radius_map(h, w), v)
            mode = "multiply" if v.strength > 0 else "divide"
            _write_gray16(tmp / "vig.png", f if v.strength > 0 else 1 / f)
            inputs += ["-loop", "1", "-i", str(tmp / "vig.png")]
            chain += (f";[{idx}:v]format=gbrp16le,scale={w}:{h}[m{idx}]"
                      f";[{last}][m{idx}]blend=all_mode={mode}:shortest=1[v]")
            last, idx = "v", idx + 1
        if grain is not None and grain.strength * strength > 0.001:
            g = effects.Grain(grain.strength * strength, grain.size)
            pattern = _grain_clip(tmp, w, h, info.fps, g)
            inputs += ["-stream_loop", "-1", "-framerate", f"{info.fps:.3f}", "-i", str(pattern)]
            chain += (f";[{idx}:v]format=gbrp16le[n{idx}]"
                      f";[{last}][n{idx}]blend=all_mode=grainmerge:shortest=1[g]")
            last, idx = "g", idx + 1
        chain += (f";[{last}]scale=out_color_matrix=bt709:out_range=tv,"
                  f"format=yuv420p[out]")
        cmd = [ffmpeg_bin(), "-y", "-v", "error", "-progress", "pipe:1", *inputs,
               "-filter_complex", chain, "-map", "[out]", "-map", "0:a?",
               "-map_metadata", "0", "-c:v", "libx264", "-preset", "medium", "-crf", str(crf),
               "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
               "-c:a", "copy", "-movflags", "+faststart", "-t", f"{info.duration:.3f}",
               str(dst)]
        _run_with_progress(cmd, info.duration, progress)
    return dst


def _run_with_progress(cmd: list[str], duration: float, progress=None) -> None:
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    assert proc.stdout is not None
    for line in proc.stdout:
        if progress and line.startswith("out_time_us=") and duration > 0:
            try:
                progress(min(1.0, int(line.split("=")[1]) / 1e6 / duration))
            except ValueError:
                pass
    err = proc.stderr.read() if proc.stderr else ""
    if proc.wait() != 0:
        raise RuntimeError(f"ffmpeg failed: {err.strip()[-800:]}")
