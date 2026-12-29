"""The browser version (browser/src/core.js) must fit the same LUT as the Python fitter."""

import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest

from dump_studio.looks.lut_fit import fit_lut

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node")
def test_browser_fit_matches_python(tmp_path):
    rng = np.random.default_rng(3)
    src = rng.random((30000, 3)).astype(np.float32)
    dst = np.clip(src**1.2 * 0.9 + 0.05 + 0.03 * np.sin(6 * src[:, [1, 2, 0]]), 0, 1).astype(np.float32)
    w = (rng.random(30000) + 0.5).astype(np.float32)
    for name, a in [("src", src), ("dst", dst), ("w", w)]:
        a.tofile(tmp_path / f"{name}.f32")
    out = subprocess.run(["node", str(ROOT / "browser/tests/parity.js"), str(tmp_path)],
                         capture_output=True, text=True, check=True, timeout=120)
    checks = json.loads(out.stdout)
    js = np.fromfile(tmp_path / "js_lut.f32", np.float32).reshape(33, 33, 33, 3)
    py = fit_lut(src, dst, w)
    assert np.abs(js - py).max() < 1e-3
    assert checks["roundtrip"] < 1e-5
    assert checks["blend"] < 1e-6


@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node")
def test_fast_renderer_matches_the_plain_math():
    out = subprocess.run(["node", str(ROOT / "browser/tests/render.test.js")],
                         capture_output=True, text=True, timeout=120)
    result = json.loads(out.stdout)
    assert result["failed"] == [], result["failed"]
    assert result["passed"] >= 8
    assert out.returncode == 0
