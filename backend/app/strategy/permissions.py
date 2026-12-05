import hashlib
import hmac
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from time import monotonic

from ..control.errors import DemoError
from ..data.repository import Repository, Row, Store, timestamp
from .audit import record_log
from .errors import denied, require

DEFAULT_USERS = (
    ("admin", "admin123", "户主管理员", "admin"),
    ("member", "member123", "家庭成员", "member"),
    ("guest", "guest123", "访客", "guest"),
)
FAILURE_WINDOW = 60
LOCK_DURATION = 30
MAX_FAILURES = 5
DUMMY_HASH = f"scrypt${'00' * 16}${'00' * 64}"


@dataclass(frozen=True)
class Actor:
    role: str
    identity: str
    username: str
    display_name: str
    expires_at: str

    def user(self) -> Row:
        return {"username": self.username, "displayName": self.display_name, "role": self.role}


def password_digest(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1)


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    return f"scrypt${salt.hex()}${password_digest(password, salt).hex()}"


def verify_password(password: str, encoded: str) -> bool:
    scheme, salt, digest = encoded.split("$")
    if scheme != "scrypt":
        raise ValueError("不支持的密码哈希格式")
    return hmac.compare_digest(password_digest(password, bytes.fromhex(salt)), bytes.fromhex(digest))


def seed_default_users(repo: Repository) -> None:
    for username, password, display_name, role in DEFAULT_USERS:
        if repo.get("user_account", username) is None:
            repo.add("user_account", username=username, display_name=display_name, role=role,
                     password_hash=hash_password(password), is_active=True, created_at=timestamp())


def unauthorized() -> DemoError:
    return DemoError(401, "UNAUTHORIZED", "请先登录后再操作。")


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def account_actor(user: Row, expires_at: str) -> Actor:
    username = user["username"]
    return Actor(user["role"], f"user:{username}", username, user["display_name"], expires_at)


class AuthService:
    def __init__(self, store: Store):
        self.store = store
        self.failures: dict[str, list[float]] = {}
        self.locked_until: dict[str, float] = {}
        self.prune_at = monotonic() + FAILURE_WINDOW

    def login(self, username: str, password: str) -> Row:
        now = monotonic()
        cutoff = now - FAILURE_WINDOW
        if now >= self.prune_at:
            self.failures = {name: times for name, times in self.failures.items() if times[-1] > cutoff}
            self.locked_until = {name: until for name, until in self.locked_until.items() if until > now}
            self.prune_at = now + FAILURE_WINDOW

        with self.store.transaction() as repo:
            user = repo.get("user_account", username)
        identity = f"user:{username}"
        role = user["role"] if user is not None else "anonymous"
        if self.locked_until.get(username, 0) > now:
            message = "登录失败次数过多，请 30 秒后再试。"
            self.log_failure(username, identity, role, message, status="locked")
            raise DemoError(429, "TOO_MANY_REQUESTS", message)

        matches = verify_password(password, user["password_hash"] if user is not None else DUMMY_HASH)
        if user is None or not user["is_active"] or not matches:
            failures = [when for when in self.failures.get(username, []) if when > cutoff]
            failures.append(now)
            if len(failures) == MAX_FAILURES:
                self.locked_until[username] = now + LOCK_DURATION
                self.failures.pop(username, None)
            else:
                self.failures[username] = failures
            message = "用户名或密码错误。"
            self.log_failure(username, identity, role, message, status="failed")
            raise DemoError(401, "INVALID_CREDENTIALS", message)

        self.failures.pop(username, None)
        self.locked_until.pop(username, None)
        created = datetime.now(UTC)
        expires_at = timestamp(created + timedelta(hours=24))
        token = secrets.token_urlsafe(32)
        actor = account_actor(user, expires_at)
        with self.store.transaction(write=True) as repo:
            repo.add("user_session", token_hash=token_hash(token), username=username, role=actor.role,
                     created_at=timestamp(created), expires_at=expires_at)
            record_log(repo, category="auth", action="login", target=username, detail="登录成功。",
                       actor=actor.identity, role=actor.role)
        return {"token": token, "role": actor.role, "expiresAt": expires_at, "user": actor.user()}

    def log_failure(self, username: str, actor: str, role: str, detail: str, *, status: str) -> None:
        with self.store.transaction(write=True) as repo:
            record_log(repo, category="auth", action="login_failed", target=username, detail=detail,
                       actor=actor, role=role, level="warning", status=status)

    @staticmethod
    def session_actor(repo: Repository, digest: str) -> Actor | None:
        session = repo.get("user_session", digest)
        if session is None or session["revoked"] or session["expires_at"] <= timestamp():
            return None
        user = repo.get("user_account", session["username"])
        if not user["is_active"] or session["role"] != user["role"]:
            return None
        return account_actor(user, session["expires_at"])

    def authenticate(self, token: str | None) -> Actor:
        if not token:
            raise unauthorized()
        with self.store.transaction() as repo:
            actor = self.session_actor(repo, token_hash(token))
        if actor is None:
            raise unauthorized()
        return actor

    def logout(self, token: str | None) -> None:
        if not token:
            return
        digest = token_hash(token)
        with self.store.transaction(write=True) as repo:
            actor = self.session_actor(repo, digest)
            if actor is not None:
                repo.update("user_session", digest, revoked=True)
                record_log(repo, category="auth", action="logout", target=actor.username, detail="退出登录。",
                           actor=actor.identity, role=actor.role)

    @staticmethod
    def me(actor: Actor) -> Row:
        return {"authenticated": True, "role": actor.role, "expiresAt": actor.expires_at, "user": actor.user()}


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
