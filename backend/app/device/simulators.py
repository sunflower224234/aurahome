import asyncio
from dataclasses import dataclass
from typing import Any, Protocol

State = dict[str, Any]


@dataclass(frozen=True)
class Receipt:
    status: str
    state: State | None = None
    error: dict | None = None


class Device(Protocol):
    async def execute(self, request_id: str, capability: str, value: Any) -> Receipt: ...
    def read_state(self) -> State: ...


class GenericSimulator:
    @staticmethod
    def defaults(specs: list[State]) -> State:
        return {spec["cap_key"]: spec["default_value"] for spec in specs}

    def __init__(self, state: State, fault: str | None):
        self.state = state.copy()
        self.fault = fault
        self.receipts: dict[str, Receipt] = {}

    def read_state(self) -> State:
        return self.state.copy()

    async def execute(self, request_id: str, capability: str, value: Any) -> Receipt:
        if request_id in self.receipts:
            return self.receipts[request_id]
        if self.fault == "offline":
            return Receipt("failed", error={
                "code": "DEVICE_OFFLINE", "message": "设备离线，未执行指令。", "details": {},
            })
        if self.fault == "timeout":
            await asyncio.sleep(2)
        first_response_lost = self.fault == "timeout_once"
        self.fault = None
        await asyncio.sleep(0.025)
        self.state[capability] = value
        receipt = Receipt("success", state=self.read_state())
        self.receipts[request_id] = receipt
        if first_response_lost:
            await asyncio.sleep(2)
        return receipt


class EnvironmentSimulator:
    METRICS = {
        "temperature": ("°C", -80, 80),
        "humidity": ("%RH", 0, 100),
        "illuminance": ("lx", 0, 200_000),
        "occupancy": (None, 0, 0),
    }

    @classmethod
    def valid_value(cls, metric: str, value: Any) -> bool:
        unit, minimum, maximum = cls.METRICS[metric]
        if unit is None:
            return type(value) is bool
        return type(value) in (int, float) and minimum <= value <= maximum

    @classmethod
    def sample(cls, sensor: State) -> State:
        return {
            "room_id": sensor["room_id"], "metric": sensor["metric"], "value": sensor["value"],
            "unit": cls.METRICS[sensor["metric"]][0],
            "quality": "stale" if sensor["offline"] else "valid",
        }
