"""The carousel maker's core (browser/src/dump.js) and MP4 writer (browser/src/mp4.js) run their own Node tests."""

import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node")
def test_dump_builder_core():
    out = subprocess.run(["node", str(ROOT / "browser/tests/dump.test.js")],
                         capture_output=True, text=True, timeout=120)
    result = json.loads(out.stdout)
    assert result["failed"] == [], result["failed"]
    assert result["passed"] >= 20
    assert out.returncode == 0


@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node")
def test_mp4_writer():
    out = subprocess.run(["node", str(ROOT / "browser/tests/mp4.test.js")],
                         capture_output=True, text=True, timeout=180)
    result = json.loads(out.stdout)
    assert result["failed"] == [], result["failed"]
    assert out.returncode == 0
