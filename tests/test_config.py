from dump_studio import config, paths


def test_home_is_overridable_and_outside_repo(tmp_path):
    assert config.home() == tmp_path / "home"
    assert paths.looks_dir().is_dir()
    assert config.ROOT not in paths.looks_dir().parents


def test_server_binds_localhost_only():
    assert config.load()["server"]["host"] == "127.0.0.1"


def test_slugify():
    assert paths.slugify("Golden Hour / A6!") == "golden-hour-a6"
