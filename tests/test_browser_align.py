"""The browser version (browser/src/align.js) lines up cropped, straightened and rotated edits."""

import json
import shutil
import subprocess
from pathlib import Path

import cv2
import numpy as np
import pytest

from dump_studio import synth
from dump_studio.looks import effects

ROOT = Path(__file__).resolve().parents[1]

# name: (rotation in degrees, zoom, output width, output height, center x, center y)
CASES = {
    "straightened": (1.5, 1.09, 960, 720, 0.5, 0.5),
    "square crop": (0.0, 1.0, 700, 700, 0.62, 0.55),
    "tight tilted crop": (-6.0, 1.6, 800, 1000, 0.45, 0.6),
    "quarter turn": (90.0, 1.0, 900, 1200, 0.5, 0.5),
    "resize only": (0.0, 0.8, 960, 720, 0.5, 0.5),
}


@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node")
@pytest.mark.parametrize("case", CASES)
def test_browser_aligns_edits(tmp_path, case):
    angle, zoom, w, h, cx, cy = CASES[case]
    orig = synth.scene(900, 1200, seed=3)
    center = (cx * 1200, cy * 900)
    M = cv2.getRotationMatrix2D(center, angle, zoom)  # pixel centers at whole numbers
    M[:, 2] += (w / 2 - center[0], h / 2 - center[1])
    M[:, 2] += 0.5 - M[:, :2] @ (0.5, 0.5)            # ... now at .5, like the browser code
    Mi = M.copy()
    Mi[:, 2] += M[:, :2] @ (0.5, 0.5) - 0.5
    edit = cv2.warpAffine(synth.vsco_like(orig), Mi, (w, h), flags=cv2.INTER_LINEAR)
    edit = effects.apply_vignette(edit, synth.TRUE_VIGNETTE)
    edit = np.clip(effects.apply_grain(edit, effects.Grain(0.015, 1.2), 1), 0, 1)
    images = {"orig": orig, "edit": edit}
    if case == "square crop":  # an unrelated photo; slow, so only once
        images["other"] = synth.scene(900, 1200, seed=11)
    for name, im in images.items():
        im.astype(np.float32).tofile(tmp_path / f"{name}.f32")
    (tmp_path / "meta.json").write_text(json.dumps({k: [v.shape[1], v.shape[0]] for k, v in images.items()}))
    out = subprocess.run(["node", str(ROOT / "browser/tests/align.js"), str(tmp_path)],
                         capture_output=True, text=True, check=True, timeout=120)
    r = json.loads(out.stdout)
    assert r["M"], "no alignment found"
    got = np.array(r["M"]).reshape(2, 3)
    corners = np.array([[0, 0, 1], [w, 0, 1], [0, h, 1], [w, h, 1]], float)
    back = corners @ cv2.invertAffineTransform(M).T  # edit corners in the original
    err = np.abs(np.c_[back, np.ones(4)] @ got.T - corners[:, :2]).max()
    assert err < 1.5, err
    assert r["method"] == ("resize" if case == "resize only" else "features")
    assert r["deltaE"] < 1.5
    assert r["other"] is None  # a different photo must not line up
