"""Choose a database before schema initialization. Never switch a running store."""
import logging
import os
import re
from collections.abc import Callable
from pathlib import Path

from dotenv import dotenv_values
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError, DBAPIError

from .repository import SqlStore

BACKEND = Path(__file__).resolve().parents[2]
LOG = logging.getLogger("uvicorn.error")


def supported_mysql(version: str) -> bool:
    match = re.match(r"^(\d+)\.\d+\.\d+", version)
    return bool(match and int(match[1]) >= 8 and "mariadb" not in version.lower())


def probe(store: SqlStore) -> bool:
    with store.engine.connect() as conn:
        return supported_mysql(conn.exec_driver_sql("SELECT VERSION()").scalar_one())


def select_store(event_limit: int, notify: Callable[[], None]) -> tuple[SqlStore, str, bool]:
    config = {**dotenv_values(BACKEND / ".env", interpolate=False), **os.environ}
    mode = (config.get("DB_MODE") or "").strip().lower()
    legacy = config.get("DATABASE_URL")
    # Preserve existing deployments that explicitly selected one database.
    if legacy and not mode:
        return SqlStore(legacy, event_limit, notify), "fixed", False
    mode = mode or "auto"
    if mode not in {"auto", "mysql", "sqlite"}:
        raise ValueError("DB_MODE 只支持 auto、mysql、sqlite。")

    local = config.get("SQLITE_URL") or f"sqlite:///{(BACKEND / 'demo.sqlite3').as_posix()}"
    remote = config.get("MYSQL_URL")
    if legacy:
        if legacy.startswith("sqlite:"):
            local = legacy
        elif legacy.startswith(("mysql:", "mysql+pymysql:")):
            remote = legacy
        else:
            raise ValueError("DATABASE_URL 必须为 SQLite 或 MySQL 连接地址。")

    fallback = False
    if mode != "sqlite":
        reason = "未配置 MYSQL_URL"
        if remote:
            try:
                url = make_url(remote)
                if url.drivername not in ("mysql", "mysql+pymysql") or not url.database:
                    raise ValueError
                url = url.set(drivername="mysql+pymysql")
                candidate = SqlStore(url, event_limit, notify)
            except (ArgumentError, ValueError, TypeError, ImportError):
                raise ValueError("请检查 MYSQL_URL、库名和 PyMySQL 驱动。") from None
            try:
                compatible = probe(candidate)
            except (DBAPIError, OSError, RuntimeError, ImportError) as exc:
                # Driver messages may contain connection details. Never log the URL.
                reason = f"MySQL 连接或认证失败（{type(exc).__name__}）"
            else:
                if compatible:
                    return candidate, mode, False
                reason = "目标服务不符合 MySQL 8.0 及以上版本要求"
            candidate.close()
            fallback = True
        if mode == "mysql":
            raise RuntimeError(f"{reason}，强制 MySQL 模式已停止启动。")
        if fallback:
            LOG.warning("%s，启动时改用 SQLite。两个数据库的数据相互独立。", reason)

    if not local.startswith("sqlite:"):
        raise ValueError("SQLITE_URL 必须是 SQLite 连接地址。")
    return SqlStore(local, event_limit, notify), mode, fallback
