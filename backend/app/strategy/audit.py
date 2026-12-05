from typing import TYPE_CHECKING

from ..data.repository import Repository, Row, Store, timestamp
from .errors import denied

if TYPE_CHECKING:
    from .permissions import Actor


def record_log(
    repo: Repository, *, category: str, action: str, target: str, detail: str,
    actor: str = "system", role: str = "system", level: str = "info", status: str = "success",
) -> None:
    repo.add("system_log", created_at=timestamp(), category=category, action=action, target=target,
             detail=detail, actor=actor, role=role, level=level, status=status)


class AuditService:
    def __init__(self, store: Store):
        self.store = store

    def logs(
        self, actor: "Actor", category: str | None, level: str | None, q: str | None, limit: int,
    ) -> list[Row]:
        if actor.role == "guest":
            denied()
        with self.store.transaction() as repo:
            return repo.system_logs(include_auth=actor.role == "admin", category=category, level=level, q=q, limit=limit)

    def export(self, actor: "Actor") -> Row:
        if actor.role != "admin":
            denied()
        with self.store.transaction() as repo:
            logs = repo.system_logs(include_auth=True)
        return {"exportedAt": timestamp(), "count": len(logs), "logs": logs}
