from ..control.errors import DemoError
from ..data.repository import Repository, Row


def require(repo: Repository, table: str, key: str | int) -> Row:
    row = repo.get(table, key)
    if row is None:
        raise DemoError(404, "NOT_FOUND", "资源不存在。", {"id": key})
    return row


def denied() -> None:
    raise DemoError(403, "FORBIDDEN", "当前角色无权执行此操作。")
