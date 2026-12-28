import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

from ..control.commands import CommandControl, Receipt, command_payload, find_command, project_device, validate_command
from ..control.errors import DemoError
from ..control.stream import StateStream
from ..control.telemetry import TelemetryControl
from ..data.repository import Repository, Row, Store, timestamp
from ..data.seed import reset_demo
from .household import run_due
from .audit import AuditService, record_log
from .automation import AutomationService, SOURCES, condition_status, readings_for, rule_readings
from .contracts import Command
from .devices import DeviceService
from .errors import denied, require
from .floorplans import FloorplanService
from .permissions import Actor, AuthService, authorize_device, may_see_device, seed_default_users
from .robots import RobotService


class Demo:
    def __init__(
        self, store: Store, control: CommandControl, telemetry: TelemetryControl, stream: StateStream,
        *, override_minutes: float, low_battery: float,
    ):
        self.store = store
        self.control = control
        self.stream = stream
        self.override_minutes = override_minutes
        self.auth = AuthService(store)
        self.audit = AuditService(store)
        self.devices = DeviceService(store, control)
        self.automation = AutomationService(store, control, telemetry)
        self.floorplans = FloorplanService(store, self.devices, self.automation)
        self.robots = RobotService(store, telemetry, low_battery)
        self.generation = 0

    def initialize(self) -> None:
        with self.store.transaction(write=True) as repo:
            seed_default_users(repo)
            if repo.get("demo_context", 1) is None:
                reset_demo(repo, "full", invalidate=False)
            else:
                floor = repo.get("floor_plan", 1)
                if (floor and floor["name"] == "三口之家 110㎡ 演示户型"
                        and (floor["width_cm"], floor["height_cm"]) == (1000, 680)):
                    repo.update("floor_plan", 1, name="三口之家 68㎡ 演示户型")
                for command in repo.list("command_log", status="accepted"):
                    self.settle_command(repo, command, self.control.timeout(), timestamp())
                self.automation.quarantine_cross_plan_rules(repo)
                self.robots.recover(repo)

    def reset(self, actor: Actor, preset: str) -> Row:
        if actor.role != "admin":
            denied()
        with self.store.transaction(write=True) as repo:
            reset_demo(repo, preset)
            label = "完整演示" if preset == "full" else "空白演示"
            record_log(repo, category="system", action="demo_reset", target=preset,
                       detail=f"重置为{label}环境。", actor=actor.identity, role=actor.role)
        self.generation += 1
        self.automation.delays.clear()
        return {"preset": preset}

    def submit_device_command(self, actor: Actor, device_id: str, body: Command) -> Row:
        if body.deviceId != device_id:
            raise DemoError(422, "DEVICE_ID_MISMATCH", "请求体设备 ID 须与路径一致。")
        data = body.model_dump()
        with self.store.transaction(write=True) as repo:
            device = require(repo, "device_instance", device_id)
            authorize_device(repo, actor.role, device, control=True)
            duplicate = self.control.existing(repo, actor.identity, data)
            if duplicate is not None:
                return duplicate
            validate_command(repo, device, body.capability, body.value)
            safety = self.automation.safety_reason(repo, device_id, body.capability, body.value)
            if safety is not None:
                raise DemoError(409, "SAFETY_PROTECTED", safety)
            accepted = self.control.accept(repo, actor.identity, "user", device, data)
            record_log(repo, category="device", action="device_command", target=device_id,
                       detail=f"提交 {body.capability} 指令（{body.requestId}）。",
                       actor=actor.identity, role=actor.role, status="accepted")
            return accepted

    def command_result(self, actor: Actor, request_id: str) -> Row:
        with self.store.transaction() as repo:
            command = find_command(repo, request_id)
            if command is None:
                raise DemoError(404, "NOT_FOUND", "指令不存在。")
            device = require(repo, "device_instance", command["device_id"])
            authorize_device(repo, actor.role, device)
            if actor.role == "guest" and actor.identity != command["actor"]:
                denied()
            return command_payload(command)

    def release_override(self, actor: Actor, device_id: str) -> Row:
        with self.store.transaction(write=True) as repo:
            device = require(repo, "device_instance", device_id)
            authorize_device(repo, actor.role, device, control=True)
            if self.automation.pending_manual(repo, device_id):
                raise DemoError(409, "DEVICE_BUSY", "请等待手动指令结算。")
            if device["manual_override_until"] is not None:
                device = repo.update("device_instance", device_id, manual_override_until=None, updated_at=timestamp())
                self.control.publish_device(repo, device)
            record_log(repo, category="device", action="release_override", target=device_id,
                       detail="请求解除设备手动接管。", actor=actor.identity, role=actor.role)
            return project_device(device)

    def get_state_snapshot(self, role: str) -> Row:
        with self.store.transaction() as repo:
            context = repo.get("demo_context", 1)
            return {
                "seq": repo.get("stream_head", 1)["seq"],
                "devices": [project_device(device) for device in repo.list("device_instance")
                            if may_see_device(repo, role, device)],
                "envSamples": self.automation.environment_payload(repo, context, role)["envSamples"],
                "robotTracks": [] if role == "guest" else repo.latest_robot_tracks(),
            }

    async def subscribe_state(self, token: str | None, cursor: int) -> AsyncIterator[Row]:
        async for item in self.stream.subscribe(cursor):
            actor = self.auth.authenticate(token)
            if actor.role == "guest" and not self.guest_event_visible(actor, item):
                # The stream advances its own cursor. Guests only receive authorized events.
                continue
            yield item

    def guest_event_visible(self, actor: Actor, item: Row) -> bool:
        with self.store.transaction() as repo:
            if item["type"] == "plan_changed":
                return bool(repo.list("room", floor_plan_id=item["payload"]["floorPlanId"], is_public=True, limit=1))
            if item["type"] == "env_sample":
                room = repo.get("room", item["payload"]["roomId"])
                return room is not None and room["is_public"]
            if item["type"] == "robot_pose":
                return False
            device = repo.get("device_instance", item["entityId"])
            if device is None or not may_see_device(repo, "guest", device):
                return False
            if item["type"] == "command_result":
                command = find_command(repo, item["payload"]["requestId"])
                return command is not None and command["actor"] == actor.identity
            return True

    async def command_loop(self) -> None:
        workers: dict[str, asyncio.Task] = {}
        async with asyncio.TaskGroup() as group:
            while True:
                self.automation.due_scenes()
                with self.store.transaction() as repo:
                    pending = repo.list("command_log", status="accepted")
                for command in sorted(pending, key=lambda row: -SOURCES[row["source"]]):
                    device_id = command["device_id"]
                    if device_id not in workers or workers[device_id].done():
                        workers[device_id] = group.create_task(self.execute_command(command, self.generation))
                workers = {device_id: worker for device_id, worker in workers.items() if not worker.done()}
                await asyncio.sleep(0.025)

    def dispatch_error(self, repo: Repository, command: Row, device: Row) -> DemoError | None:
        source, capability, value = command["source"], command["capability"], command["value"]
        device_id = device["device_id"]
        now = datetime.now(UTC)
        if source != "user":
            _, rule_id, revision = command["actor"].split(":")
            rule = repo.get("scene_rule", int(rule_id))
            if rule is None or not rule["enabled"] or rule["revision"] != int(revision):
                return DemoError(409, "RULE_REVISED", "规则停止或已修订，取消待执行动作。")
            status, reason = condition_status(rule, rule_readings(rule, readings_for(repo.latest_samples(), now)))
            if status != "matched":
                return DemoError(409, "CONDITION_CHANGED", reason)
        safety = self.automation.safety_reason(repo, device_id, capability, value)
        if safety is not None:
            return DemoError(409, "SAFETY_PROTECTED", safety)
        if source in ("scene", "automation") and (
            self.automation.manual_hold(device, timestamp(now)) or self.automation.pending_manual(repo, device_id)
        ):
            return DemoError(409, "MANUAL_OVERRIDE", "设备处于手动接管期或正在处理手动指令。")
        if source == "automation" and (blocked := self.automation.mode_block(repo, device, capability)):
            return DemoError(409, "SCENE_PRIORITY", blocked)
        if source == "automation" and (device_id, capability) in self.automation.scene_claims(repo):
            return DemoError(409, "SCENE_PRIORITY", "环境自动动作让位给一键场景。")
        return None

    async def execute_command(self, command: Row, generation: int) -> None:
        if generation != self.generation:
            return
        device_id = command["device_id"]
        with self.store.transaction() as repo:
            device = require(repo, "device_instance", device_id)
            blocked = self.dispatch_error(repo, command, device)
        receipt = self.control.rejected(blocked) if blocked else await self.control.execute(command, device)
        if generation != self.generation:
            return
        with self.store.transaction(write=True) as repo:
            finished = datetime.now(UTC)
            if receipt.status == "success" and command["source"] == "user":
                until = timestamp(finished + timedelta(minutes=self.override_minutes))
                repo.update("device_instance", device_id, manual_override_until=until)
            self.settle_command(repo, command, receipt, timestamp(finished))

    def settle_command(self, repo: Repository, command: Row, receipt: Receipt, finished_at: str) -> None:
        result = self.control.settle(repo, command, receipt, finished_at)
        if result["status"] == "success":
            return
        identity = command["actor"]
        role = "system"
        if command["source"] == "user":
            user = repo.get("user_account", identity.split(":", 1)[1])
            role = user["role"] if user is not None else "unknown"
        record_log(repo, category="device", action="device_command", target=command["device_id"],
                   detail=f"指令 {command['request_id']} 结算失败。{result['error']['message']}",
                   actor=identity, role=role, level="warning", status=result["status"])

    async def cleanup_samples(self, retention_days: int) -> None:
        limit = 500
        while True:
            before = timestamp(datetime.now(UTC) - timedelta(days=retention_days))
            with self.store.transaction(write=True) as repo:
                removed = repo.prune_samples(before, limit)
            await asyncio.sleep(1 if removed == limit else 60)

    async def environment_loop(self) -> None:
        while True:
            self.automation.sample_and_evaluate()
            run_due(self)
            await asyncio.sleep(1)

    async def robot_loop(self) -> None:
        while True:
            await asyncio.sleep(0.2)
            self.robots.tick()
