"""End-to-end Look Lab API: fit → save → export .cube → bulk apply (photo + videos)."""

import io
import json
import subprocess

import numpy as np
import pytest
from fastapi.testclient import TestClient

from dump_studio import synth
from dump_studio.media import io as mio
from dump_studio.media import library
from dump_studio.media.video import ffmpeg_bin, probe
from dump_studio.server import app


def _jpg(img):
    return io.BytesIO(mio.jpeg_bytes(img, 95))


@pytest.fixture
def client():
    return TestClient(app)


def _wait(client, job_id):
    import time

    for _ in range(600):
        j = client.get(f"/api/jobs/{job_id}").json()
        if j["status"] in ("done", "error"):
            return j
        time.sleep(0.1)
    raise TimeoutError


def make_video(path, hdr=False, seconds=1.5):
    vf = "testsrc2=size=320x240:rate=24"
    cmd = [ffmpeg_bin(), "-y", "-v", "error", "-f", "lavfi", "-i", vf, "-f", "lavfi",
           "-i", "sine=frequency=440", "-t", str(seconds), "-shortest"]
    if hdr:
        cmd += ["-pix_fmt", "yuv420p10le", "-c:v", "libx264", "-color_primaries", "bt2020",
                "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc"]
    else:
        cmd += ["-pix_fmt", "yuv420p", "-c:v", "libx264"]
    subprocess.run(cmd + ["-c:a", "aac", str(path)], check=True)
    return path


def test_fit_save_export_apply(client, tmp_path):
    orig = synth.scene(600, 800, seed=7)
    edit = synth.edited_version(orig)
    r = client.post("/api/lab/fit", files=[
        ("originals", ("o.jpg", _jpg(orig), "image/jpeg")),
        ("edited", ("e.jpg", _jpg(edit), "image/jpeg")),
    ])
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["approximate"] is False and d["delta_e"] < 2.5
    for kind in ("original", "edited", "look", "heat"):
        img = client.get(f"/api/lab/{d['id']}/pair/0/{kind}.jpg?strength=0.7")
        assert img.status_code == 200 and img.content[:2] == b"\xff\xd8"

    saved = client.post(f"/api/lab/{d['id']}/save", json={"name": "Golden Hour"}).json()
    assert saved["id"] == "golden-hour"
    looks = client.get("/api/looks").json()
    assert looks[0]["name"] == "Golden Hour" and looks[0]["has_thumb"]
    cube = client.get("/api/looks/golden-hour/cube")
    assert b"LUT_3D_SIZE 33" in cube.content

    photo = tmp_path / "IMG_0001.jpg"
    mio.save_jpeg(synth.scene(300, 400, seed=8), photo)
    sdr = make_video(tmp_path / "clip.mp4")
    hdr = make_video(tmp_path / "hdr.mov", hdr=True)
    library.allow([photo, sdr, hdr])
    job = client.post("/api/apply", json={"look_id": "golden-hour", "strength": 0.8,
                                          "paths": [str(photo), str(sdr), str(hdr)]}).json()
    j = _wait(client, job["id"])
    assert j["status"] == "done" and not j["errors"], j
    assert len(j["outputs"]) == 3
    for out in j["outputs"][1:]:
        info = probe(out)
        assert info.has_audio and info.transfer == "bt709" and info.hdr is None
        assert abs(info.duration - 1.5) < 0.2
    assert mio.load_image(j["outputs"][0]).shape == (300, 400, 3)


def test_unpicked_paths_are_refused(client, tmp_path):
    p = tmp_path / "secret.jpg"
    mio.save_jpeg(np.zeros((8, 8, 3)), p)
    assert client.get("/api/thumb", params={"path": str(p)}).status_code == 403


def test_approximate_look(client):
    files = [("edited_only", (f"e{i}.jpg", _jpg(synth.vsco_like(synth.scene(300, 400, seed=i))),
                              "image/jpeg")) for i in range(2)]
    d = client.post("/api/lab/fit", files=files).json()
    assert d["approximate"] is True and d["delta_e"] is None
    t = client.post(f"/api/lab/{d['id']}/tryon",
                    files={"file": ("t.jpg", _jpg(synth.scene(300, 400, seed=9)), "image/jpeg")})
    assert t.json()["tryons"] == 1
    assert client.get(f"/api/lab/{d['id']}/tryon/0/look.jpg").status_code == 200
    saved = client.post(f"/api/lab/{d['id']}/save", json={"name": "Moody"}).json()
    assert saved["approximate"] is True


def test_misaligned_pair_gives_friendly_error(client):
    a, b = synth.scene(400, 600, seed=1), synth.scene(500, 500, seed=2)
    r = client.post("/api/lab/fit", files=[
        ("originals", ("o.jpg", _jpg(a), "image/jpeg")),
        ("edited", ("e.jpg", _jpg(b), "image/jpeg")),
    ])
    assert r.status_code == 422 and "line up" in r.json()["detail"]
