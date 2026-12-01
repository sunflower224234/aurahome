from typing import Any


class DemoError(Exception):
    def __init__(self, status: int, code: str, message: str, details: dict[str, Any] | None = None):
        super().__init__(message)
        self.status = status
        self.body = {"code": code, "message": message, "details": details if details is not None else {}}
