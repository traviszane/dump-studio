import pytest


@pytest.fixture(autouse=True)
def _isolated_home(tmp_path, monkeypatch):
    """Never touch ~/Pictures/Dump Studio during tests."""
    monkeypatch.setenv("DUMP_STUDIO_HOME", str(tmp_path / "home"))
