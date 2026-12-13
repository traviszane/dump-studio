"""Strength: 0 = original, 1 = the learned look, above 1 pushes it further (up to max_strength),
and each saved look remembers its own default strength."""

import io
import json

import numpy as np
import pytest
from fastapi.testclient import TestClient

from dump_studio import config, paths, synth
from dump_studio.looks import cube, effects, fit, lut_fit, store
from dump_studio.media import io as mio
from dump_studio.server import app


@pytest.fixture(scope="module")
def lut():
    rng = np.random.default_rng(3)
    src = rng.uniform(0, 1, (60_000, 3)).astype(np.float32)
    return lut_fit.fit_lut(src, synth.vsco_like(src), n=17)


def test_blend_tones_down_and_pushes_further(lut):
    ident = cube.identity(lut.shape[0])
    assert np.allclose(cube.blend(lut, 0.0), ident)
    assert cube.blend(lut, 1.0) is lut
    assert np.allclose(cube.blend(lut, 0.5), (ident + lut) / 2, atol=1e-6)
    pushed = cube.blend(lut, 1.5)
    assert np.allclose(pushed, np.clip(ident + 1.5 * (lut - ident), 0, 1), atol=1e-6)
    assert pushed.min() >= 0 and pushed.max() <= 1
    # Above 100% must actually differ from 100% (it used to stop at 100%).
    assert np.abs(pushed - lut).max() > 0.02
    assert np.allclose(cube.blend(lut, -1.0), ident)


def test_render_strength_moves_steadily_and_is_capped(lut):
    img = synth.scene(120, 160, seed=4)
    look = fit.render(img, lut)
    dist = [float(np.abs(fit.render(img, lut, strength=s) - img).mean())
            for s in (0.0, 0.5, 1.0, 1.5)]
    assert dist[0] < 1e-6
    assert dist[0] < dist[1] < dist[2] < dist[3]
    assert np.allclose(fit.render(img, lut, strength=1.0), look)
    cap = config.load()["look"]["max_strength"]
    assert np.allclose(fit.render(img, lut, strength=cap + 3), fit.render(img, lut, strength=cap))
    # Grain and vignette scale with strength too: at 0 the photo is untouched.
    g, v = effects.Grain(0.03, 1.0), effects.Vignette(0.4, 0.3)
    assert np.allclose(fit.render(img, lut, g, v, strength=0.0), np.clip(img, 0, 1), atol=1e-6)


def _jpg(img):
    return io.BytesIO(mio.jpeg_bytes(img, 95))


def test_saved_look_keeps_its_strength():
    client = TestClient(app)
    orig = synth.scene(300, 400, seed=11)
    d = client.post("/api/lab/fit", files=[
        ("originals", ("o.jpg", _jpg(orig), "image/jpeg")),
        ("edited", ("e.jpg", _jpg(synth.edited_version(orig)), "image/jpeg")),
    ]).json()
    for s in (0.0, 1.4):
        r = client.get(f"/api/lab/{d['id']}/pair/0/look.jpg", params={"strength": s})
        assert r.status_code == 200
    saved = client.post(f"/api/lab/{d['id']}/save",
                        json={"name": "Dump", "strength": 0.7}).json()
    assert saved["strength"] == 0.7
    assert client.get("/api/looks").json()[0]["strength"] == 0.7
    assert client.patch("/api/looks/dump", json={"strength": 1.3}).json()["strength"] == 1.3
    cap = config.load()["look"]["max_strength"]
    assert client.patch("/api/looks/dump", json={"strength": 9}).json()["strength"] == cap
    assert client.get("/api/health").json()["max_strength"] == cap
    # Looks saved before strength was stored have none in look.json: they open at 100%.
    old = client.post(f"/api/lab/{d['id']}/save", json={"name": "Older"}).json()
    meta_file = paths.looks_dir() / old["id"] / "look.json"
    meta = json.loads(meta_file.read_text())
    del meta["strength"]
    meta_file.write_text(json.dumps(meta))
    assert store.load(old["id"]).strength == 1.0
