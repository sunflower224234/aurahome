import asyncio
import hashlib
import json
from math import isclose, isfinite
from typing import Any

from ..data.repository import Repository, Row, timestamp
from ..device.simulators import Device, GenericSimulator, Receipt
from .errors import DemoError

TIMEOUT_MS = 1000


def valid_value(spec: Row, value: Any) -> bool:
    kind, bounds = spec["data_type"], spec["range_or_enum"]
    if kind == "boolean":
        return type(value) is bool
    if kind == "enum":
        return type(value) is str and value in bounds
    if type(value) not in ((int,) if kind == "integer" else (int, float)):
        return False
    if type(value) is float and not isfinite(value):
        return False
    if bounds is None:
        return True
    step = bounds.get("step")
    if not bounds["min"] <= value <= bounds["max"]:
        return False
    if step is None:
        return True
    units = (value - bounds["min"]) / step
    return isclose(units, round(units), rel_tol=0, abs_tol=1e-7)


def validate_specs(specs: list[Row]) -> None:
    seen = set()
    for spec in specs:
        kind, bounds, key = spec["data_type"], spec["range_or_enum"], spec["cap_key"]
        bounds_ok = {
            "enum": lambda: isinstance(bounds, list) and bool(bounds) and len(set(bounds)) == len(bounds),
            "boolean": lambda: bounds is None,
            "integer": lambda: bounds is None or (
                isinstance(bounds, dict) and bounds["min"] <= bounds["max"]
                and all(value is None or value.is_integer() for value in bounds.values())
            ),
            "number": lambda: bounds is None or (isinstance(bounds, dict) and bounds["min"] <= bounds["max"]),
        }
        if key in seen or not bounds_ok[kind]() or not valid_value(spec, spec["default_value"]):
            raise DemoError(422, "INVALID_CAPABILITY_SPEC", "能力定义或默认值无效。", {"capability": key})
        seen.add(key)


def validate_command(repo: Repository, device: Row, capability: str, value: Any) -> None:
    specs = repo.list("capability_spec", type_code=device["type_code"], cap_key=capability)
    if not specs or not specs[0]["writable"]:
        raise DemoError(422, "INVALID_CAPABILITY", "此设备没有该可写能力。", {"capability": capability})
    if not valid_value(specs[0], value):
        raise DemoError(422, "INVALID_CAPABILITY_VALUE", "指令值不符合能力规格。", {"capability": capability})


def project_device(device: Row) -> Row:
    return {
        "deviceId": device["device_id"], "type_code": device["type_code"],
        "online_status": device["online_status"], "current_state": device["current_state"],
        "manual_override_until": device["manual_override_until"], "updatedAt": device["updated_at"],
    }


def command_payload(command: Row, *, accepted: bool = False) -> Row:
    if accepted or command["status"] == "accepted":
        return {"requestId": command["request_id"], "status": "accepted", "acceptedAt": command["accepted_at"]}
    return {
        "requestId": command["request_id"], "deviceId": command["device_id"],
        "capability": command["capability"], "value": command["value"], "source": command["source"],
        "status": command["status"], "finishedAt": command["finished_at"], "error": command["error"],
    }


def find_command(repo: Repository, request_id: str) -> Row | None:
    rows = repo.list("command_log", request_id=request_id)
    return rows[0] if rows else None


def fingerprint(actor: str, body: Row) -> str:
    raw = json.dumps([actor, body["deviceId"], body["capability"], body["value"]], ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(raw.encode()).hexdigest()


class CommandControl:
    @staticmethod
    def existing(repo: Repository, actor: str, body: Row) -> Row | None:
        existing = find_command(repo, body["requestId"])
        if existing is None:
            return None
        if existing["fingerprint"] != fingerprint(actor, body):
            raise DemoError(409, "REQUEST_ID_CONFLICT", "该请求编号已用于另一条指令。",
                            {"requestId": body["requestId"]})
        return command_payload(existing, accepted=True)

    @staticmethod
    def accept(repo: Repository, actor: str, source: str, device: Row, body: Row) -> Row:
        validate_command(repo, device, body["capability"], body["value"])
        command = repo.add(
            "command_log", request_id=body["requestId"], device_id=device["device_id"], actor=actor,
            fingerprint=fingerprint(actor, body), capability=body["capability"], value=body["value"],
            source=source, status="accepted", accepted_at=timestamp(), finished_at=None, error=None,
        )
        return command_payload(command)

    @staticmethod
    def initial_state(specs: list[Row]) -> Row:
        return GenericSimulator.defaults(specs)

    @staticmethod
    async def execute(command: Row, device: Row) -> Receipt:
        simulator: Device = GenericSimulator(device["current_state"], device["fault"])
        loop = asyncio.get_running_loop()
        deadline = loop.time() + TIMEOUT_MS / 1000
        for attempt in range(4):
            remaining = deadline - loop.time()
            if remaining <= 0:
                break
            try:
                return await asyncio.wait_for(
                    simulator.execute(command["request_id"], command["capability"], command["value"]),
                    timeout=min(0.2, remaining),
                )
            except TimeoutError:
                if attempt < 3:
                    await asyncio.sleep(min(0.025 * 2**attempt, max(0, deadline - loop.time())))
        return CommandControl.timeout()

    @staticmethod
    def timeout() -> Receipt:
        return Receipt("timeout", error={
            "code": "COMMAND_TIMEOUT", "message": "命令到期仍未收到回执，请以设备状态为准。",
            "details": {"timeoutMs": TIMEOUT_MS},
        })

    @staticmethod
    def rejected(error: DemoError) -> Receipt:
        return Receipt("failed", error=error.body)

    @staticmethod
    def publish_device(repo: Repository, device: Row) -> None:
        repo.emit("device_state", device["device_id"], project_device(device), device["updated_at"])

    def create_device(self, repo: Repository, specs: list[Row], fields: Row) -> Row:
        device = repo.add("device_instance", **fields, current_state=self.initial_state(specs),
                          online_status="offline" if fields["fault"] == "offline" else "online",
                          updated_at=timestamp(), manual_override_until=None)
        self.publish_device(repo, device)
        return device

    def update_device(self, repo: Repository, device_id: str, fields: Row) -> Row:
        device = repo.update("device_instance", device_id, **fields, updated_at=timestamp(),
                             online_status="offline" if fields["fault"] == "offline" else "online")
        self.publish_device(repo, device)
        return device

    def replace_state(self, repo: Repository, device_id: str, state: Row) -> None:
        device = repo.update("device_instance", device_id, current_state=state, updated_at=timestamp())
        self.publish_device(repo, device)

    def settle(self, repo: Repository, command: Row, receipt: Receipt, now: str) -> Row:
        if command["status"] != "accepted":
            return command_payload(command)
        device_id = command["device_id"]
        if receipt.status == "success":
            device = repo.get("device_instance", device_id)
            capability = command["capability"]
            value = receipt.state[capability]
            changes = {"current_state": {**device["current_state"], capability: value},
                       "updated_at": now, "online_status": "online"}
            if device["fault"] == "timeout_once":
                changes["fault"] = None
            device = repo.update("device_instance", device_id, **changes)
            repo.add("state_log", device_id=device_id, capability=capability, value=value, sampled_at=now)
            self.publish_device(repo, device)
        finished = repo.update("command_log", command["order_id"], status=receipt.status,
                               finished_at=now, error=receipt.error)
        payload = command_payload(finished)
        repo.emit("command_result", device_id, payload, now)
        return payload

    def recover(self, repo: Repository) -> None:
        for command in repo.list("command_log", status="accepted"):
            self.settle(repo, command, self.timeout(), timestamp())
