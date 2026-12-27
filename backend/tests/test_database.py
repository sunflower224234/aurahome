import pytest
from fastapi.testclient import TestClient

from backend.app.data import database
from backend.app.main import create_app


@pytest.fixture
def config(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "BACKEND", tmp_path)
    for key in ("DB_MODE", "MYSQL_URL", "SQLITE_URL", "DATABASE_URL"):
        monkeypatch.delenv(key, raising=False)
    return tmp_path


@pytest.mark.parametrize("version, expected", [
    ("5.7.44", False), ("8.0.36", True), ("8.4.0-commercial", True),
    ("9.7.1", True), ("10.11.6-MariaDB", False), ("unknown", False),
])
def test_versions(version, expected):
    assert database.supported_mysql(version) is expected


def test_default_sqlite_and_legacy_health(config):
    with TestClient(create_app()) as client:
        assert client.get("/api/health").json() == {"status": "ok"}
        assert client.get("/api/health?details=true").json()["database"] == {
            "engine": "sqlite", "mode": "auto", "fallback": False,
        }
    assert (config / "demo.sqlite3").exists()


def test_auto_uses_mysql_without_opening_sqlite(config, monkeypatch):
    monkeypatch.setenv("MYSQL_URL", "mysql://demo@127.0.0.1/smart")
    monkeypatch.setattr(database, "probe", lambda store: True)
    store, mode, fallback = database.select_store(16, lambda: None)
    try:
        assert not store.sqlite and mode == "auto" and not fallback
        assert not (config / "demo.sqlite3").exists()
    finally:
        store.close()


@pytest.mark.parametrize("unsupported", [False, True])
def test_auto_fallback_and_strict_mode(config, monkeypatch, caplog, unsupported):
    (config / ".env").write_text("DB_MODE=auto\nMYSQL_URL=mysql+pymysql://demo:hidden@localhost/smart\n")
    def check(store):
        if unsupported:
            return False
        raise OSError("hidden")
    monkeypatch.setattr(database, "probe", check)
    with TestClient(create_app()) as client:
        info = client.get("/api/health?details=true").json()["database"]
        assert info == {"engine": "sqlite", "mode": "auto", "fallback": True}
        assert "hidden" not in str(info) + caplog.text
    monkeypatch.setenv("DB_MODE", "mysql")
    with pytest.raises(RuntimeError, match="MySQL"):
        with TestClient(create_app()):
            pytest.fail("strict mode must not fall back")


def test_sqlite_fixed_and_explicit_precedence(config, monkeypatch):
    monkeypatch.setenv("MYSQL_URL", "mysql://demo@localhost/smart")
    monkeypatch.setattr(database, "probe", lambda _: pytest.fail("unexpected MySQL connection"))
    monkeypatch.setenv("DB_MODE", "sqlite")
    with TestClient(create_app()) as client:
        assert client.get("/api/health?details=true").json()["database"]["mode"] == "sqlite"
    monkeypatch.delenv("DB_MODE")
    monkeypatch.setenv("DATABASE_URL", "sqlite://")
    with TestClient(create_app()) as client:
        assert client.get("/api/health?details=true").json()["database"]["mode"] == "fixed"
    monkeypatch.setenv("DB_MODE", "mysql")
    with TestClient(create_app("sqlite://")) as client:
        assert client.get("/api/health?details=true").json()["database"]["engine"] == "sqlite"


def test_no_fallback_after_initialization_begins(config, monkeypatch):
    monkeypatch.setenv("MYSQL_URL", "mysql://demo@localhost/smart")
    monkeypatch.setattr(database, "probe", lambda store: True)
    def fail(store):
        assert not store.sqlite
        raise RuntimeError("schema failed")
    monkeypatch.setattr(database.SqlStore, "initialize", fail)
    with pytest.raises(RuntimeError, match="schema failed"):
        with TestClient(create_app()):
            pytest.fail("unexpected startup")
    assert not (config / "demo.sqlite3").exists()


def test_invalid_mode_and_missing_mysql(config, monkeypatch):
    monkeypatch.setenv("DB_MODE", "typo")
    with pytest.raises(ValueError, match="DB_MODE"):
        database.select_store(16, lambda: None)
    monkeypatch.setenv("DB_MODE", "mysql")
    with pytest.raises(RuntimeError, match="MYSQL_URL"):
        database.select_store(16, lambda: None)
