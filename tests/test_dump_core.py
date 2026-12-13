"""The carousel maker's planning and layout code (browser/src/dump.js) runs its own Node tests."""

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
    assert result["passed"] >= 16
    assert out.returncode == 0
