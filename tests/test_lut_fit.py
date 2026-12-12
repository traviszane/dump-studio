"""A known color transform must be recovered by the LUT fitter within a small error."""

import numpy as np
import pytest

from dump_studio import synth
from dump_studio.looks import cube, effects, fit, lut_fit
from dump_studio.looks.color import delta_e2000, rgb_to_lab


def mean_de(a, b):
    return float(delta_e2000(rgb_to_lab(a), rgb_to_lab(b)).mean())


def test_identity_roundtrip_and_cube_io(tmp_path):
    rng = np.random.default_rng(0)
    x = rng.uniform(0, 1, (5000, 3)).astype(np.float32)
    assert np.abs(cube.apply(x, cube.identity(33)) - x).max() < 1e-5
    lut = lut_fit.fit_lut(x, synth.vsco_like(x), n=17)
    p = cube.write_cube(lut, tmp_path / "t.cube")
    assert np.abs(cube.read_cube(p) - lut).max() < 1e-5


def test_recovers_known_transform_from_samples():
    rng = np.random.default_rng(1)
    # Photo-like color distribution (not the whole cube) plus noise.
    src = np.clip(rng.beta(2, 2, (200_000, 3)) * 0.8
                  + rng.normal(0, 0.05, (200_000, 1)) + 0.05, 0, 1)
    dst = synth.vsco_like(src) + rng.normal(0, 0.01, src.shape)
    lut = lut_fit.fit_lut(src, dst)
    seen = src[:30_000].astype(np.float32)
    assert mean_de(cube.apply(seen, lut), synth.vsco_like(seen)) < 0.5
    # Colors never sampled still behave sensibly (smooth extrapolation + affine prior).
    unseen = rng.uniform(0, 1, (30_000, 3)).astype(np.float32)
    assert mean_de(cube.apply(unseen, lut), synth.vsco_like(unseen)) < 1.5


def test_strength_blend_is_exact():
    rng = np.random.default_rng(2)
    x = rng.uniform(0, 1, (2000, 3)).astype(np.float32)
    lut = lut_fit.fit_lut(x, synth.vsco_like(x), n=17)
    half = cube.apply(x, cube.blend(lut, 0.5))
    assert np.abs(half - (0.5 * x + 0.5 * cube.apply(x, lut))).max() < 1e-4


@pytest.mark.parametrize("crop_rotate", [False, True])
def test_full_pipeline_on_synthetic_pair(crop_rotate):
    orig = synth.scene(900, 1200, seed=3)
    edit = synth.edited_version(orig, crop_rotate=crop_rotate)
    result = fit.fit_pairs([(orig, edit)])
    pr = result.pairs[0]
    assert pr.alignment.method == ("features" if crop_rotate else "resize")
    if crop_rotate:
        assert abs(pr.alignment.rotation_deg - (-1.5)) < 0.3 or \
            abs(pr.alignment.rotation_deg - 1.5) < 0.3
    assert pr.delta_e < 1.5, pr.delta_e  # invisible-to-most difference
    v, g = result.vignette, result.grain
    assert abs(v.strength - synth.TRUE_VIGNETTE.strength) < 0.08, v
    assert abs(g.strength - synth.TRUE_GRAIN.strength) < 0.012, g
    assert 0.5 < g.size < 2.5, g


def test_combines_multiple_pairs():
    pairs = []
    for s in (4, 5):
        o = synth.scene(600, 800, seed=s)
        pairs.append((o, synth.edited_version(o, crop_rotate=False, grain=None,
                                              vignette=effects.Vignette())))
    result = fit.fit_pairs(pairs)
    assert len(result.pairs) == 2 and result.delta_e < 1.0


def test_approximate_look_moves_toward_edit_style():
    from dump_studio.looks.approx import approx_look

    edits = [synth.vsco_like(synth.scene(400, 500, seed=s)) for s in range(3)]
    lut = approx_look(edits, n=17)
    black = cube.apply(np.zeros((1, 3), np.float32), lut)
    assert black.min() > 0.02  # detected the faded blacks
