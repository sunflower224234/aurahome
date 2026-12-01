from dataclasses import dataclass
from secrets import token_urlsafe

from ..control.errors import DemoError
from ..data.repository import Repository, Row
from .contracts import Role
from .errors import denied, require


@dataclass(frozen=True)
class Actor:
    role: str
    identity: str


class DemoAuth:
    def __init__(self):
        self.tokens: dict[str, Actor] = {}

    def login(self, role: Role) -> Row:
        token = token_urlsafe(32)
        # The demo has one named identity for each role, across renewed sessions.
        self.tokens[token] = Actor(role, f"demo:{role}")
        return {"role": role, "token": token}

    def logout(self, token: str | None) -> None:
        self.tokens.pop(token, None)

    def actor(self, role: str | None, token: str | None) -> Actor:
        if role is not None:
            if role not in ("admin", "member", "guest"):
                raise DemoError(401, "UNAUTHORIZED", "演示角色无效。")
            return Actor(role, f"demo:{role}")
        if token is not None:
            if token not in self.tokens:
                raise DemoError(401, "UNAUTHORIZED", "演示会话无效，请重新登录。")
            return self.tokens[token]
        return Actor("admin", "demo:admin")


def device_room(repo: Repository, device: Row) -> Row:
    if device["furniture_id"] is not None:
        return require(repo, "room", require(repo, "furniture_instance", device["furniture_id"])["room_id"])
    return require(repo, "room", device["room_id"])


def may_see_device(repo: Repository, role: str, device: Row) -> bool:
    return role != "guest" or device_room(repo, device)["is_public"]


def authorize_device(repo: Repository, role: str, device: Row, *, control: bool = False) -> None:
    if not may_see_device(repo, role, device):
        denied()
    if role == "guest" and control:
        category = require(repo, "device_type", device["type_code"])["category"]
        if category != "lighting":
            denied()
