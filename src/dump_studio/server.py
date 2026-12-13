"""FastAPI backend. Binds to 127.0.0.1 only; serves the built Svelte UI from ./static."""

from __future__ import annotations

import shutil
import subprocess
import threading
import uuid
import webbrowser
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import config, jobs, paths
from .looks import apply as look_apply
from .looks import effects, fit, store
from .looks.approx import approx_look
from .media import io as mio
from .media import library

app = FastAPI(title="Dump Studio", docs_url="/docs")
STATIC = Path(__file__).parent / "static"
PREVIEW_SIDE = 1400


# ---------------------------------------------------------------- Look Lab drafts


@dataclass
class Draft:
    id: str
    lut: np.ndarray
    grain: effects.Grain
    vignette: effects.Vignette
    approximate: bool
    pairs: list[dict] = field(default_factory=list)      # stats per pair
    originals: list[np.ndarray] = field(default_factory=list)  # aligned, preview size
    edits: list[np.ndarray] = field(default_factory=list)
    heats: list[np.ndarray] = field(default_factory=list)
    tryons: list[np.ndarray] = field(default_factory=list)
    thumb_src: np.ndarray | None = None

    def summary(self) -> dict:
        de = [p["delta_e"] for p in self.pairs if p.get("delta_e") is not None]
        return {
            "id": self.id, "approximate": self.approximate,
            "delta_e": round(float(np.mean(de)), 2) if de else None,
            "pairs": self.pairs, "grain": self.grain.to_dict(),
            "vignette": self.vignette.to_dict(), "tryons": len(self.tryons),
        }


DRAFTS: dict[str, Draft] = {}
_draft_lock = threading.Lock()


def _save_upload(up: UploadFile, folder: Path) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    name = Path(up.filename or "upload").name
    dest = folder / f"{uuid.uuid4().hex[:6]}_{name}"
    with dest.open("wb") as f:
        shutil.copyfileobj(up.file, f)
    return dest


def _jpeg(img: np.ndarray, quality: int = 88) -> Response:
    return Response(mio.jpeg_bytes(img, quality), media_type="image/jpeg",
                    headers={"Cache-Control": "no-store"})


@app.post("/api/lab/fit")
def lab_fit(originals: list[UploadFile] = File(default=[]),
            edited: list[UploadFile] = File(default=[]),
            edited_only: list[UploadFile] = File(default=[])) -> dict:
    """Fit a look. originals[i] pairs with edited[i]; edited_only builds an approximate look."""
    if len(originals) != len(edited):
        raise HTTPException(400, "Each original needs a matching VSCO edit.")
    if not originals and not edited_only:
        raise HTTPException(400, "Add at least one pair, or edited photos for an approximate look.")
    did = uuid.uuid4().hex[:10]
    folder = paths.lab_dir() / did
    try:
        if originals:
            pairs = [(mio.load_image(_save_upload(o, folder)),
                      mio.load_image(_save_upload(e, folder)))
                     for o, e in zip(originals, edited)]
            res = fit.fit_pairs(pairs)
            d = Draft(did, res.lut, res.grain, res.vignette, False)
            for i, pr in enumerate(res.pairs):
                al = pr.alignment
                d.pairs.append({"index": i, "delta_e": pr.delta_e, "p95": pr.p95,
                                "method": al.method, "rotation": round(al.rotation_deg, 2),
                                "width": al.edited.shape[1], "height": al.edited.shape[0]})
                d.originals.append(mio.resize_max(al.original, PREVIEW_SIDE))
                d.edits.append(mio.resize_max(al.edited, PREVIEW_SIDE))
                d.heats.append(mio.resize_max(fit.heat_rgb(pr.heat, al.mask), PREVIEW_SIDE))
            d.thumb_src = pairs[0][0]
        else:
            imgs = [mio.load_image(_save_upload(e, folder), 1600) for e in edited_only]
            d = Draft(did, approx_look(imgs), effects.Grain(), effects.Vignette(), True)
            for i, im in enumerate(imgs):
                d.pairs.append({"index": i, "delta_e": None, "width": im.shape[1],
                                "height": im.shape[0]})
                d.edits.append(mio.resize_max(im, PREVIEW_SIDE))
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    with _draft_lock:
        DRAFTS[did] = d
    return d.summary()


def _draft(did: str) -> Draft:
    d = DRAFTS.get(did)
    if not d:
        raise HTTPException(404, "This draft expired. Fit the look again.")
    return d


def _params(d: Draft, strength, g_strength, g_size, v_strength, v_radius):
    g = effects.Grain(d.grain.strength if g_strength is None else g_strength,
                      d.grain.size if g_size is None else g_size)
    v = effects.Vignette(d.vignette.strength if v_strength is None else v_strength,
                         d.vignette.radius if v_radius is None else v_radius)
    return strength, g, v


@app.get("/api/lab/{did}/pair/{i}/{kind}.jpg")
def lab_image(did: str, i: int, kind: str, strength: float = 1.0,
              g_strength: float | None = None, g_size: float | None = None,
              v_strength: float | None = None, v_radius: float | None = None):
    d = _draft(did)
    if kind == "edited":
        return _jpeg(d.edits[i])
    if d.approximate:
        raise HTTPException(404, "Approximate looks have no originals")
    if kind == "original":
        return _jpeg(d.originals[i])
    if kind == "heat":
        return _jpeg(d.heats[i])
    if kind == "look":
        s, g, v = _params(d, strength, g_strength, g_size, v_strength, v_radius)
        return _jpeg(fit.render(d.originals[i], d.lut, g, v, s))
    raise HTTPException(404)


@app.post("/api/lab/{did}/tryon")
def lab_tryon(did: str, file: UploadFile = File(...)) -> dict:
    d = _draft(did)
    p = _save_upload(file, paths.lab_dir() / did)
    d.tryons.append(mio.load_image(p, PREVIEW_SIDE))
    if d.thumb_src is None:
        d.thumb_src = d.tryons[-1]
    return d.summary()


@app.get("/api/lab/{did}/tryon/{k}/{kind}.jpg")
def lab_tryon_image(did: str, k: int, kind: str, strength: float = 1.0,
                    g_strength: float | None = None, g_size: float | None = None,
                    v_strength: float | None = None, v_radius: float | None = None):
    d = _draft(did)
    img = d.tryons[k]
    if kind == "original":
        return _jpeg(img)
    s, g, v = _params(d, strength, g_strength, g_size, v_strength, v_radius)
    return _jpeg(fit.render(img, d.lut, g, v, s))


class SaveLook(BaseModel):
    name: str
    strength: float = 1.0
    grain: dict | None = None
    vignette: dict | None = None


@app.post("/api/lab/{did}/save")
def lab_save(did: str, body: SaveLook) -> dict:
    d = _draft(did)
    g = effects.Grain(**body.grain) if body.grain else d.grain
    v = effects.Vignette(**body.vignette) if body.vignette else d.vignette
    thumb = d.thumb_src if d.thumb_src is not None else (d.edits[0] if d.edits else None)
    look = store.save(body.name, d.lut, g, v, d.approximate, d.summary()["delta_e"],
                      len(d.pairs), thumb, body.strength)
    return look.meta()


# ---------------------------------------------------------------- Looks library


@app.get("/api/looks")
def looks_list() -> list[dict]:
    return store.list_looks()


def _look(look_id: str) -> store.Look:
    try:
        return store.load(look_id)
    except FileNotFoundError as e:
        raise HTTPException(404, "Look not found") from e


@app.get("/api/looks/{look_id}/thumb.jpg")
def look_thumb(look_id: str):
    f = paths.looks_dir() / look_id / "thumb.jpg"
    if not f.exists():
        raise HTTPException(404)
    return FileResponse(f, headers={"Cache-Control": "no-cache"})


@app.get("/api/looks/{look_id}/cube")
def look_cube(look_id: str):
    look = _look(look_id)
    return FileResponse(look.folder / "look.cube", filename=f"{look.name}.cube",
                        media_type="application/octet-stream")


class PatchLook(BaseModel):
    name: str | None = None
    strength: float | None = None
    grain: dict | None = None
    vignette: dict | None = None


@app.patch("/api/looks/{look_id}")
def look_patch(look_id: str, body: PatchLook) -> dict:
    _look(look_id)
    return store.update(look_id, **body.model_dump())


@app.delete("/api/looks/{look_id}")
def look_delete(look_id: str) -> dict:
    store.delete(look_id)
    return {"ok": True}


@app.post("/api/looks/{look_id}/reveal")
def look_reveal(look_id: str) -> dict:
    look = _look(look_id)
    subprocess.run(["open", "-R", str(look.folder / "look.cube")], check=False)
    return {"ok": True}


# ---------------------------------------------------------------- media + apply


class PickBody(BaseModel):
    kind: str = "files"  # files | folder


@app.post("/api/pick")
def pick(body: PickBody) -> list[dict]:
    return [library.describe(p) for p in library.pick(body.kind)]


@app.post("/api/upload")
def upload(files: list[UploadFile] = File(...)) -> list[dict]:
    """Drag-and-drop from the browser: copied into the home folder (still on this Mac)."""
    folder = config.home() / ".uploads"
    saved = [_save_upload(f, folder) for f in files]
    library.allow(saved)
    return [library.describe(p) for p in saved if mio.is_photo(p) or mio.is_video(p)]


@app.get("/api/thumb")
def thumb(path: str, size: int = 480):
    if not library.is_allowed(path):
        raise HTTPException(403, "Not a file you picked")
    return FileResponse(library.thumb(path, min(size, 1600)))


@app.get("/api/preview")
def preview(path: str, look: str, strength: float | None = None, size: int = 900):
    """A photo (or video's first frame) with a saved look applied, for the apply screen."""
    if not library.is_allowed(path):
        raise HTTPException(403, "Not a file you picked")
    lk = _look(look)
    img = mio.load_image(library.thumb(path, min(size, 1600)))
    s = lk.strength if strength is None else strength
    return _jpeg(fit.render(img, lk.lut, lk.grain, lk.vignette, s))


class ApplyBody(BaseModel):
    look_id: str
    paths: list[str]
    strength: float = 1.0
    grain: bool = True
    vignette: bool = True


@app.post("/api/apply")
def apply(body: ApplyBody) -> dict:
    look = _look(body.look_id)
    files = [Path(p) for p in body.paths if library.is_allowed(p)]
    if not files:
        raise HTTPException(400, "No files to process")
    out_dir = paths.new_export_dir(f"{look.name} applied")

    def work(job: jobs.Job):
        job.out_dir = str(out_dir)
        for f in files:
            job.current, job.current_progress = f.name, 0.0
            try:
                def prog(x):
                    job.current_progress = x
                out = look_apply.apply_file(f, out_dir, look, body.strength, body.grain,
                                            body.vignette, progress=prog)
                job.outputs.append(str(out))
            except Exception as e:
                job.errors.append(f"{f.name}: {e}")
            job.done += 1
            job.current_progress = 0.0

    return jobs.submit("apply", work, total=len(files)).to_dict()


@app.get("/api/jobs/{job_id}")
def job_status(job_id: str) -> dict:
    j = jobs.get(job_id)
    if not j:
        raise HTTPException(404)
    return j.to_dict()


class RevealBody(BaseModel):
    path: str


@app.post("/api/reveal")
def reveal(body: RevealBody) -> dict:
    p = Path(body.path).resolve()
    if config.home().resolve() not in [p, *p.parents]:
        raise HTTPException(403)
    subprocess.run(["open", str(p)] if p.is_dir() else ["open", "-R", str(p)], check=False)
    return {"ok": True}


@app.get("/api/health")
def health() -> dict:
    return {"ok": True, "home": str(config.home()),
            "ffmpeg": shutil.which("ffmpeg") is not None,
            "max_strength": config.load()["look"]["max_strength"]}


if STATIC.exists():
    app.mount("/", StaticFiles(directory=STATIC, html=True), name="ui")


def main() -> None:
    import uvicorn

    cfg = config.load()["server"]
    url = f"http://{cfg['host']}:{cfg['port']}"
    print(f"Dump Studio → {url}   (media stays on this Mac; Ctrl+C to stop)")
    threading.Timer(1.2, lambda: webbrowser.open(url)).start()
    uvicorn.run(app, host=cfg["host"], port=cfg["port"], log_level="warning")


if __name__ == "__main__":
    main()
