from collections import defaultdict
from datetime import UTC, datetime, timedelta
from operator import eq, ge, gt, le, lt, ne
from uuid import uuid4

from ..control.commands import CommandControl, find_command, validate_command
from ..control.errors import DemoError
from ..control.telemetry import TelemetryControl, env_payload
from ..data.repository import Repository, Row, Store, timestamp
from .audit import record_log
from .comfort import comfort
from .contracts import EnvContext, EnvRule, SceneRule
from .errors import denied, require
from .permissions import Actor, device_room

OPERATORS = {"lt": lt, "lte": le, "gt": gt, "gte": ge, "eq": eq, "ne": ne}
SOURCES = {"safety": 4, "user": 3, "scene": 2, "automation": 1}
SAMPLE_MAX_AGE = 5
ARBITRATION_SKIPS = {"RULE_REVISED", "CONDITION_CHANGED", "SAFETY_PROTECTED", "MANUAL_OVERRIDE", "SCENE_PRIORITY"}


def work_items(action: Row) -> list[str]:
    return ["mode", "target_temp", "power"] if "calculator" in action else [action["capability"]]


def readings_for(samples: list[Row], now: datetime) -> dict[int, Row]:
    readings: dict[int, Row] = defaultdict(dict)
    earliest = timestamp(now - timedelta(seconds=SAMPLE_MAX_AGE))
    for sample in samples:
        if sample["quality"] == "valid" and sample["sampled_at"] >= earliest:
            readings[sample["room_id"]][sample["metric"]] = sample["value"]
    return readings


def condition_status(rule: Row, readings: Row) -> tuple[str, str]:
    checks = rule["condition_config"]
    missing = sorted({condition["metric"] for condition in checks if condition["metric"] not in readings})
    if missing:
        return "stale", f"传感器读数缺失或已过期（{', '.join(missing)}）。"
    for check in checks:
        metric, op, expected = check["metric"], check["op"], check["value"]
        if not OPERATORS[op](readings[metric], expected):
            return "condition_not_met", f"条件未命中（{metric}={readings[metric]}，要求 {op} {expected}）。"
    return "matched", "条件命中。"


def rule_readings(rule: Row, readings: dict[int, Row]) -> Row:
    if rule["room_id"] is not None:
        return readings.get(rule["room_id"], {})
    if len(readings) == 1:
        return next(iter(readings.values()))
    return {}


def rule_payload(rule: Row) -> Row:
    return {
        "id": rule["id"], "name": rule["name"], "scope": rule["scope"], "roomId": rule["room_id"],
        "priority": rule["priority"], "revision": rule["revision"], "trigger_type": rule["trigger_type"],
        "source": rule["source"], "condition_config": rule["condition_config"],
        "actions_config": rule["actions_config"], "enabled": rule["enabled"],
    }


def run_payload(run: Row) -> Row:
    return {
        "runId": run["run_id"], "sceneId": run["scene_id"], "revision": run["revision"],
        "status": run["status"], "startedAt": run["started_at"], "inputs": run["inputs"], "actions": run["progress"],
    }


def rule_rank(rule: Row) -> tuple[int, int, int]:
    return (-SOURCES[rule["source"]], -rule["priority"], rule["id"])


class AutomationService:
    def __init__(self, store: Store, control: CommandControl, telemetry: TelemetryControl):
        self.store = store
        self.control = control
        self.telemetry = telemetry
        self.delays: dict[tuple[int, int, int], datetime] = {}

    @staticmethod
    def get_rule(repo: Repository, trigger: str, rule_id: int) -> Row:
        rule = require(repo, "scene_rule", rule_id)
        if rule["trigger_type"] != trigger:
            raise DemoError(404, "NOT_FOUND", "规则不存在。")
        return rule

    def rules(self, role: str, trigger: str) -> list[Row]:
        if role == "guest":
            denied()
        with self.store.transaction() as repo:
            return [rule_payload(rule) for rule in repo.list("scene_rule", trigger_type=trigger)]

    def read_rule(self, role: str, trigger: str, rule_id: int) -> Row:
        if role == "guest":
            denied()
        with self.store.transaction() as repo:
            return rule_payload(self.get_rule(repo, trigger, rule_id))

    def write_rule(self, actor: Actor, trigger: str, body: EnvRule | SceneRule, rule_id: int | None = None) -> Row:
        if actor.role != "admin":
            denied()
        with self.store.transaction(write=True) as repo:
            prior = self.get_rule(repo, trigger, rule_id) if rule_id is not None else None
            saved = self.store_rule(repo, actor, trigger, body, rule_id)
            # Only an explicit rebuild can replace edited preset actions and conditions.
            if prior and (prior["name"] != saved["name"] or prior["room_id"] != saved["roomId"]):
                repo.delete("scene_preset", rule_id=rule_id)
            return saved

    def store_rule(self, repo: Repository, actor: Actor, trigger: str, body: EnvRule | SceneRule,
                   rule_id: int | None) -> Row:
        data = body.model_dump(exclude={"id", "revision", "trigger_type"})
        prior = self.get_rule(repo, trigger, rule_id) if rule_id is not None else None
        if (body.id is not None and body.id != rule_id) or (body.trigger_type is not None and body.trigger_type != trigger):
            raise DemoError(422, "RULE_ID_MISMATCH", "请求体规则编号或触发类型与路径不一致。")
        if prior is not None and body.revision is not None and body.revision != prior["revision"]:
            raise DemoError(409, "RULE_REVISION_MISMATCH", "规则已更新，请重新加载。")
        source = data.pop("source")
        room_id = data.pop("roomId")
        if body.scope == "room" and room_id is None:
            room_id = device_room(repo, require(repo, "device_instance", body.actions_config[0].deviceId))["id"]
        floor_id = require(repo, "room", room_id)["floor_plan_id"] if room_id is not None else None
        for check in body.condition_config:
            boolean = check.metric == "occupancy"
            if boolean != (type(check.value) is bool) or (boolean and check.op not in ("eq", "ne")):
                raise DemoError(422, "INVALID_CONDITION", "条件值必须符合传感器类型。")
        for action in data["actions_config"]:
            device = require(repo, "device_instance", action["deviceId"])
            target_floor = device_room(repo, device)["floor_plan_id"]
            if floor_id is not None and floor_id != target_floor:
                raise DemoError(422, "CROSS_PLAN_RULE", "一个场景或规则只能控制同一户型的设备。")
            floor_id = target_floor
            if source == "safety" and (action["delay_ms"] or "calculator" in action):
                raise DemoError(422, "INVALID_ACTION", "安全保护动作须使用即时设值。")
            if "calculator" not in action:
                validate_command(repo, device, action["capability"], action["value"])
            else:
                self.validate_comfort(repo, device, action)
        fields = {**data, "room_id": room_id, "source": source, "trigger_type": trigger,
                  "revision": prior["revision"] + 1 if prior else 1}
        if prior and (not body.enabled or prior["name"] != body.name):
            repo.delete("house_mode", scene_id=rule_id)
        rule = repo.update("scene_rule", rule_id, **fields) if prior else repo.add("scene_rule", **fields)
        self.log_rule(repo, actor, rule, "write", "更新" if prior else "新建")
        return rule_payload(rule)

    @staticmethod
    def quarantine_cross_plan_rules(repo: Repository) -> None:
        """Older versions allowed relocation without checking saved rule references."""
        homes = {room["id"]: room["floor_plan_id"] for room in repo.list("room")}
        furniture = {f["id"]: f["room_id"] for f in repo.list("furniture_instance")}
        devices = {d["device_id"]: homes[d["room_id"] or furniture[d["furniture_id"]]]
                   for d in repo.list("device_instance")}
        for rule in repo.list("scene_rule", enabled=True):
            targets = {devices.get(a["deviceId"]) for a in rule["actions_config"]}
            if rule["room_id"] is not None:
                targets.add(homes[rule["room_id"]])
            if len(targets) == 1 and None not in targets:
                continue
            repo.update("scene_rule", rule["id"], enabled=False, revision=rule["revision"] + 1)
            record_log(repo, category="scene" if rule["trigger_type"] == "manual" else "automation",
                       action="rule_disabled", target=str(rule["id"]), level="warning",
                       detail=f"规则「{rule['name']}」的设备缺失或跨户型，已停用。请重新选择设备。")

    def configure_home(self, repo: Repository, actor: Actor, plan: Row, policy: str = "preserve") -> None:
        """Install simulator readings and validated presets in the same transaction as the layout."""
        rooms = [room["id"] for room in plan["rooms"]]
        if not rooms:
            raise DemoError(422, "EMPTY_HOME", "请先创建房间。")
        context = repo.get("demo_context", 1)
        sensors = context["sensors"].copy()
        installed = {(s["room_id"], s["metric"]) for s in sensors.values()}
        added = []
        for room in rooms:
            for metric, value, unit in (("temperature", 31.5, "°C"), ("humidity", 74, "%RH"),
                                        ("illuminance", 100, "lx"), ("occupancy", True, None)):
                if (room, metric) in installed:
                    continue
                sensor_id = f"sensor-{metric}-room-{room}"
                sensors[sensor_id] = {"room_id": room, "metric": metric, "value": value, "unit": unit, "offline": False}
                added.append(sensor_id)
        repo.update("demo_context", 1, sensors=sensors)
        self.telemetry.sample(repo, sensors, added)
        if policy == "sensors":
            return
        managed = {row["rule_id"] for row in repo.list("scene_preset")}
        existing = [r for r in repo.list("scene_rule") if r["room_id"] in rooms]
        devices = [(d["device_id"], d["type_code"], device_room(repo, d)["id"]) for d in repo.list("device_instance")]
        devices = [d for d in devices if d[2] in rooms]

        def action(key: str, cap: str, value: object, delay: int = 0) -> Row:
            return {"deviceId": key, "capability": cap, "value": value, "delay_ms": delay}

        def install(name: str, priority: int, actions: list, room: int, conditions: list) -> None:
            trigger = "environment" if conditions else "manual"
            prior = next((r for r in existing if r["trigger_type"] == trigger and r["name"] == name
                          and (trigger == "manual" or r["room_id"] == room)), None)
            # An unmarked rule may be user-authored, including on older databases.
            if prior and (prior["id"] not in managed or policy == "preserve" or prior["source"] == "safety"):
                return
            if not actions:
                if prior and prior["enabled"]:
                    repo.update("scene_rule", prior["id"], enabled=False, revision=prior["revision"] + 1)
                    self.log_rule(repo, actor, prior, "write", "停用无目标的")
                return
            model = EnvRule if conditions else SceneRule
            body = model(name=name, roomId=room, priority=prior["priority"] if prior else priority,
                         enabled=prior["enabled"] if prior else True,
                         condition_config=conditions if policy == "rebuild" or not prior else prior["condition_config"], actions_config=actions)
            if (prior and prior["actions_config"] == body.model_dump()["actions_config"]
                    and prior["condition_config"] == body.model_dump()["condition_config"] and prior["room_id"] == room):
                return
            saved = self.store_rule(repo, actor, trigger, body, prior["id"] if prior else None)
            if not prior:
                repo.add("scene_preset", rule_id=saved["id"])

        lights = [key for key, code, _ in devices if code == "lamp"]
        acs = [key for key, code, _ in devices if code == "ac"]
        close = [action(key, "open_percent", 0) for key, code, _ in devices if code == "curtain"]
        lights_off = [action(key, "power", False) for key in lights]
        install("回家模式", 30, [
            *[{"deviceId": key, "calculator": "comfort_temperature"} for key in acs],
            *[action(key, "power", True, 3000) for key in lights],
            *[action(key, "open_percent", 100) for key, code, _ in devices if code == "curtain"],
        ], rooms[0], [])
        install("离家模式", 40, lights_off + [action(key, "power", False) for key in acs] + close, rooms[0], [])
        install("睡眠模式", 20, lights_off + close + [action(key, "mode", "auto") for key in acs], rooms[0], [])
        for room in rooms:
            lamps = [key for key, code, rid in devices if rid == room and code == "lamp"]
            air = [key for key, code, rid in devices if rid == room and code == "ac"]
            install("有人且低光补光", 10, [action(key, "power", True) for key in lamps], room, [
                {"metric": "occupancy", "op": "eq", "value": True},
                {"metric": "illuminance", "op": "lt", "value": 80},
            ])
            install("高湿除湿", 20, [a for key in air for a in (
                action(key, "mode", "dry"), action(key, "power", True),
            )], room, [{"metric": "humidity", "op": "gt", "value": 75}])
            install("无人关闭照明与空调", 30, [action(key, "power", False) for key in lamps + air], room,
                    [{"metric": "occupancy", "op": "eq", "value": False}])

    @staticmethod
    def log_rule(repo: Repository, actor: Actor, rule: Row, operation: str, verb: str) -> None:
        category, prefix, label = ("scene", "scene", "场景") if rule["trigger_type"] == "manual" else (
            "automation", "env_rule", "环境规则"
        )
        record_log(repo, category=category, action=f"{prefix}_{operation}", target=str(rule["id"]),
                   detail=f"{verb}{label}「{rule['name']}」。", actor=actor.identity, role=actor.role)

    @staticmethod
    def validate_comfort(repo: Repository, device: Row, action: Row) -> None:
        for key, value in [("power", True), ("mode", "cool"), ("mode", "heat")]:
            validate_command(repo, device, key, value)
        if action["params"]["high_humidity_action"] == "dry":
            validate_command(repo, device, "mode", "dry")
        specs = repo.list("capability_spec", type_code=device["type_code"], cap_key="target_temp")
        if not specs or not specs[0]["writable"] or specs[0]["data_type"] not in ("integer", "number"):
            raise DemoError(422, "INVALID_ACTION", "动态温控需要可写的数值型目标温度能力。")

    def delete_rule(self, actor: Actor, trigger: str, rule_id: int) -> None:
        if actor.role != "admin":
            denied()
        with self.store.transaction(write=True) as repo:
            rule = self.get_rule(repo, trigger, rule_id)
            repo.delete("scene_rule", id=rule_id)
            self.log_rule(repo, actor, rule, "delete", "删除")

    @staticmethod
    def activate_mode(repo: Repository, rule: Row, run: Row) -> None:
        if rule["name"] not in {"回家模式", "离家模式", "睡眠模式"} or not rule["room_id"]:
            return
        plan_id = require(repo, "room", rule["room_id"])["floor_plan_id"]
        mode = repo.get("house_mode", plan_id)
        if mode and mode["started_at"] > run["started_at"]:
            return
        fields = dict(scene_id=rule["id"], name=rule["name"], started_at=run["started_at"])
        if mode:
            repo.update("house_mode", plan_id, **fields)
        else:
            repo.add("house_mode", floor_plan_id=plan_id, **fields)

    def mode(self, actor: Actor, plan_id: int, *, clear: bool = False) -> Row:
        if actor.role == "guest":
            denied()
        with self.store.transaction(write=clear) as repo:
            require(repo, "floor_plan", plan_id)
            if clear:
                repo.delete("house_mode", floor_plan_id=plan_id)
                record_log(repo, category="scene", action="mode_exit", target=str(plan_id),
                           detail="恢复日常模式。", actor=actor.identity, role=actor.role)
            mode = repo.get("house_mode", plan_id)
            return {"mode": mode["name"] if mode else "日常模式"}

    @staticmethod
    def mode_block(repo: Repository, device: Row, capability: str) -> str | None:
        plan_id = device_room(repo, device)["floor_plan_id"]
        mode = repo.get("house_mode", plan_id)
        if not mode or mode["name"] == "回家模式":
            return None
        rule = require(repo, "scene_rule", mode["scene_id"])
        if any(a["deviceId"] == device["device_id"] and capability in work_items(a)
               for a in rule["actions_config"]):
            return f"已保持{mode['name']}，退出后恢复自动联动。"
        return None

    def run_scene(self, actor: Actor, scene_id: int) -> Row:
        if actor.role == "guest":
            denied()
        with self.store.transaction(write=True) as repo:
            rule = self.get_rule(repo, "manual", scene_id)
            if not rule["enabled"]:
                raise DemoError(409, "SCENE_DISABLED", "该场景已停用。")
            now = datetime.now(UTC)
            context = repo.get("demo_context", 1)
            readings = rule_readings(rule, readings_for(repo.latest_samples(), now))
            decision, reason = condition_status(rule, readings)
            progress = [{
                "index": index, "deviceId": action["deviceId"], "status": "pending" if decision == "matched" else "skipped",
                "reason": reason, "dueAt": timestamp(now + timedelta(milliseconds=action["delay_ms"])),
                "commands": [], "inputs": {}, "skippedCapabilities": [],
            } for index, action in enumerate(rule["actions_config"])]
            run = repo.add("scene_run", run_id=f"run-{uuid4().hex}", scene_id=scene_id, revision=rule["revision"],
                           started_at=timestamp(now), status="running" if decision == "matched" else "skipped",
                           inputs={"season": context["season"], "outdoor_temp": context["outdoor_temp"], **readings},
                           progress=progress)
            record_log(repo, category="scene", action="scene_run", target=str(scene_id),
                       detail=f"触发场景「{rule['name']}」（{run['run_id']}）。{reason}",
                       actor=actor.identity, role=actor.role, status=run["status"])
            return run_payload(run)

    def runs(self, role: str, run_id: str | None = None, *, scene_ids: list[int] | None = None,
             limit: int | None = None) -> Row | list[Row]:
        if role == "guest":
            denied()
        with self.store.transaction() as repo:
            if run_id is not None:
                return run_payload(require(repo, "scene_run", run_id))
            return [run_payload(run) for run in repo.recent_runs(scene_ids, limit)]

    @staticmethod
    def active_scenes(repo: Repository) -> list[tuple[Row, Row]]:
        active = []
        for run in repo.list("scene_run", status="running"):
            if run["scene_id"] is not None:
                active.append((repo.get("scene_rule", run["scene_id"]), run))
        return sorted(active, key=lambda pair: (*rule_rank(pair[0]), pair[1]["started_at"], pair[1]["run_id"]))

    @classmethod
    def scene_claims(cls, repo: Repository) -> dict[tuple[str, str], str]:
        claims: dict[tuple[str, str], str] = {}
        for rule, run in cls.active_scenes(repo):
            if rule["enabled"] and rule["revision"] == run["revision"]:
                for action, progress in zip(rule["actions_config"], run["progress"]):
                    if progress["status"] in ("pending", "accepted", "success"):
                        for capability in work_items(action):
                            claims.setdefault((action["deviceId"], capability), run["run_id"])
        return claims

    @staticmethod
    def safety_claims(repo: Repository, readings: dict[int, Row]) -> dict[tuple[str, str], tuple[int, object]]:
        claims: dict[tuple[str, str], tuple[int, object]] = {}
        rules = repo.list("scene_rule", trigger_type="environment", source="safety", enabled=True)
        for rule in sorted(rules, key=rule_rank):
            status, _ = condition_status(rule, rule_readings(rule, readings))
            if status == "matched":
                for action in rule["actions_config"]:
                    claims.setdefault((action["deviceId"], action["capability"]), (rule["id"], action["value"]))
        return claims

    @classmethod
    def safety_reason(cls, repo: Repository, device_id: str, capability: str, value: object) -> str | None:
        claims = cls.safety_claims(repo, readings_for(repo.latest_samples(), datetime.now(UTC)))
        claim = claims.get((device_id, capability))
        if claim is not None and claim[1] != value:
            return f"安全规则 #{claim[0]} 优先。"
        return None

    @staticmethod
    def manual_hold(device: Row, now: str) -> bool:
        until = device["manual_override_until"]
        return until is not None and until > now

    @staticmethod
    def pending_manual(repo: Repository, device_id: str) -> bool:
        return bool(repo.list("command_log", device_id=device_id, status="accepted", source="user", limit=1))

    def action_commands(
        self, repo: Repository, context: Row, readings: dict[int, Row], action: Row, device: Row,
    ) -> tuple[list[tuple[str, object]], str, Row]:
        if "calculator" not in action:
            return [(action["capability"], action["value"])], "执行配置的设值动作。", {}
        room = device_room(repo, device)
        return comfort(repo, context, device, readings.get(room["id"], {}), action["params"])

    def submit(self, repo: Repository, rule: Row, device: Row, capability: str, value: object) -> str:
        request_id = f"{rule['source']}-{uuid4().hex}"
        actor = f"rule:{rule['id']}:{rule['revision']}"
        self.control.accept(repo, actor, rule["source"], device, {
            "requestId": request_id, "deviceId": device["device_id"], "capability": capability, "value": value,
        })
        record_log(repo, category="device", action="device_command", target=device["device_id"],
                   detail=f"规则「{rule['name']}」提交 {capability} 指令（{request_id}）。",
                   actor=actor, status="accepted")
        return request_id

    def due_scenes(self) -> None:
        with self.store.transaction(write=True) as repo:
            runs = repo.list("scene_run", status="running")
            if not runs:
                return
            now = datetime.now(UTC)
            context = repo.get("demo_context", 1)
            readings = readings_for(repo.latest_samples(), now)
            safety = self.safety_claims(repo, readings)
            scenes = self.scene_claims(repo)
            for run in runs:
                rule = repo.get("scene_rule", run["scene_id"]) if run["scene_id"] is not None else None
                progress = [
                    self.scene_step(repo, rule, run, action, now, context, readings, safety, scenes)
                    for action in run["progress"]
                ]
                statuses = {action["status"] for action in progress}
                if statuses & {"pending", "accepted"}:
                    status = "running"
                elif statuses == {"skipped"}:
                    status = "skipped"
                elif statuses == {"success"}:
                    status = "success"
                elif statuses & {"failed", "timeout"}:
                    status = "partial" if "success" in statuses else "failed"
                else:
                    status = "partial"
                if status == "success" and rule and rule["enabled"] and rule["revision"] == run["revision"]:
                    self.activate_mode(repo, rule, run)
                if status != run["status"] or progress != run["progress"]:
                    repo.update("scene_run", run["run_id"], progress=progress, status=status)

    def scene_step(
        self, repo: Repository, rule: Row | None, run: Row, progress: Row,
        now: datetime, context: Row, readings: dict[int, Row], safety: dict, scenes: dict,
    ) -> Row:
        if progress["status"] == "accepted":
            results = [find_command(repo, request_id) for request_id in progress["commands"]]
            states = {result["status"] for result in results}
            if "accepted" in states:
                return progress
            errors = [result["error"] for result in results if result["error"] is not None]
            status = "success"
            if "timeout" in states:
                status = "timeout"
            elif any(item["code"] not in ARBITRATION_SKIPS for item in errors):
                status = "failed"
            elif errors or progress["skippedCapabilities"]:
                status = "partial" if "success" in states else "skipped"
            reasons = [progress["reason"], *dict.fromkeys(error["message"] for error in errors)]
            return {**progress, "status": status, "reason": " ".join(reasons)}
        if progress["status"] != "pending" or progress["dueAt"] > timestamp(now):
            return progress
        if rule is None or not rule["enabled"] or rule["revision"] != run["revision"]:
            return {**progress, "status": "skipped", "reason": "场景已停用、删除或修订，跳过旧动作。"}
        status, reason = condition_status(rule, rule_readings(rule, readings))
        if status != "matched":
            return {**progress, "status": "skipped", "reason": reason}
        action = rule["actions_config"][progress["index"]]
        device_id = action["deviceId"]
        device = require(repo, "device_instance", device_id)
        if self.manual_hold(device, timestamp(now)):
            return {**progress, "status": "skipped", "reason": "设备处于手动接管期，场景动作让位。"}
        if self.pending_manual(repo, device_id):
            return progress
        instructions, reason, inputs = self.action_commands(repo, context, readings, action, device)
        matched = []
        blocked = {}
        for capability, value in instructions:
            key = (device_id, capability)
            if key in safety and safety[key][1] != value:
                blocked[capability] = f"{capability} 让位给安全规则 #{safety[key][0]}。"
            elif key in scenes and scenes[key] != run["run_id"]:
                blocked[capability] = f"{capability} 让位给优先场景。"
            else:
                matched.append((capability, value))
        commands = [self.submit(repo, rule, device, capability, value) for capability, value in matched]
        return {**progress, "status": "accepted" if commands else "skipped", "commands": commands,
                "reason": " ".join([reason, *blocked.values()]), "inputs": inputs, "skippedCapabilities": list(blocked)}

    def evaluate_environment(self, repo: Repository, samples: list[Row]) -> None:
        now = datetime.now(UTC)
        readings = readings_for(samples, now)
        context = repo.get("demo_context", 1)
        rules = sorted(repo.list("scene_rule", trigger_type="environment", enabled=True), key=rule_rank)
        scenes = self.scene_claims(repo)
        pending = {(command["device_id"], command["capability"]): command
                   for command in repo.list("command_log", status="accepted")}
        claims: dict[tuple[str, str], int] = {}
        delays = {}
        for rule in rules:
            inputs = rule_readings(rule, readings)
            status, reason = condition_status(rule, inputs)
            outcomes = []
            if status == "matched":
                for index, action in enumerate(rule["actions_config"]):
                    delay_key = (rule["id"], rule["revision"], index)
                    if action["delay_ms"]:
                        due = self.delays.get(delay_key, now + timedelta(milliseconds=action["delay_ms"]))
                        delays[delay_key] = due
                        if due > now:
                            outcomes.append({"deviceId": action["deviceId"], "status": "delayed",
                                             "reason": "等待配置的延时，届时重新检查条件与优先级。"})
                            continue
                    device = require(repo, "device_instance", action["deviceId"])
                    instructions, note, _ = self.action_commands(repo, context, readings, action, device)
                    if not instructions:
                        outcomes.append({"deviceId": device["device_id"], "status": "skipped", "reason": note})
                    for capability, value in instructions:
                        outcomes.append(self.environment_action(
                            repo, rule, device, capability, value, timestamp(now), pending, claims, scenes,
                        ))
            self.log_environment(repo, rule, timestamp(now), {
                "status": status, "reason": reason, "inputs": inputs, "actions": outcomes,
            })
        self.delays = delays

    def environment_action(
        self, repo: Repository, rule: Row, device: Row, capability: str, value: object, now: str,
        pending: dict, claims: dict, scenes: dict,
    ) -> Row:
        device_id = device["device_id"]
        key = (device_id, capability)
        safety = rule["source"] == "safety"
        result = {"deviceId": device_id, "capability": capability, "value": value}
        if key in claims:
            return {**result, "status": "skipped", "reason": f"让位给优先规则 #{claims[key]}。"}
        claims[key] = rule["id"]
        if not safety and (self.manual_hold(device, now) or self.pending_manual(repo, device_id)):
            return {**result, "status": "skipped", "reason": "设备处于手动接管期或正在处理手动指令。"}
        if not safety and (blocked := self.mode_block(repo, device, capability)):
            return {**result, "status": "skipped", "reason": blocked}
        if not safety and key in scenes:
            return {**result, "status": "skipped", "reason": "让位给正在执行的一键场景。"}
        if key in pending and SOURCES[pending[key]["source"]] >= SOURCES[rule["source"]]:
            return {**result, "status": "pending", "reason": "同能力已有待结算的指令。"}
        if device["current_state"][capability] == value and key not in pending:
            return {**result, "status": "unchanged", "reason": "设备已处于目标状态。"}
        request_id = self.submit(repo, rule, device, capability, value)
        return {**result, "status": "accepted", "reason": "仲裁通过，已受理指令。", "requestId": request_id}

    @staticmethod
    def log_environment(repo: Repository, rule: Row, now: str, decision: Row) -> None:
        latest = repo.list("env_log", newest=True, limit=1, rule_id=rule["id"])
        if latest and latest[0]["revision"] == rule["revision"] and latest[0]["decision"] == decision:
            return
        repo.add("env_log", rule_id=rule["id"], revision=rule["revision"],
                 room_id=rule["room_id"], logged_at=now, decision=decision)

    def sample_and_evaluate(self) -> None:
        with self.store.transaction(write=True) as repo:
            sensors = repo.get("demo_context", 1)["sensors"]
            samples = self.telemetry.sample(repo, sensors, sensors)
            self.evaluate_environment(repo, samples)

    def change_context(self, actor: Actor, body: EnvContext) -> Row:
        if actor.role != "admin":
            denied()
        with self.store.transaction(write=True) as repo:
            context = repo.get("demo_context", 1)
            changes = body.model_dump(exclude_none=True, exclude={"sensor"})
            if body.sensor is not None:
                sensor_id = body.sensor.sensorId
                sensors = context["sensors"].copy()
                if sensor_id not in sensors:
                    raise DemoError(404, "NOT_FOUND", "传感器不存在。")
                target = body.sensor.model_dump(exclude_none=True, exclude={"sensorId"})
                if "value" in target and not self.telemetry.valid_sensor_value(sensors[sensor_id]["metric"], target["value"]):
                    raise DemoError(422, "INVALID_SENSOR_VALUE", "传感器数值或类型无效。")
                sensors[sensor_id] = {**sensors[sensor_id], **target}
                changes["sensors"] = sensors
                self.telemetry.sample(repo, sensors, [sensor_id])
            context = repo.update("demo_context", 1, **changes)
            self.evaluate_environment(repo, repo.latest_samples())
            target = body.sensor.sensorId if body.sensor is not None else "demo_context"
            detail = "更新传感器与环境设定。" if body.sensor is not None else "更新季节或室外温度设定。"
            record_log(repo, category="automation", action="env_context_update", target=target, detail=detail,
                       actor=actor.identity, role=actor.role)
            return self.environment_payload(repo, context, actor.role)

    @staticmethod
    def environment_payload(repo: Repository, context: Row, role: str, room_id: int | None = None) -> Row:
        def visible(sample: Row) -> bool:
            return ((room_id is None or sample["room_id"] == room_id)
                    and (role != "guest" or require(repo, "room", sample["room_id"])["is_public"]))
        return {"season": context["season"], "outdoor_temp": context["outdoor_temp"],
                "envSamples": [env_payload(sample) for sample in repo.latest_samples() if visible(sample)]}

    def latest_environment(self, role: str, room_id: int | None) -> Row:
        with self.store.transaction() as repo:
            if room_id is not None:
                room = require(repo, "room", room_id)
                if role == "guest" and not room["is_public"]:
                    denied()
            return self.environment_payload(repo, repo.get("demo_context", 1), role, room_id)

    def environment_logs(
        self, role: str, rule_ids: list[int] | None, limit: int, room_id: int | None = None,
    ) -> list[Row]:
        if role == "guest":
            denied()
        with self.store.transaction() as repo:
            return [{"id": row["id"], "ruleId": row["rule_id"], "roomId": row["room_id"],
                     "revision": row["revision"], "loggedAt": row["logged_at"], **row["decision"]}
                    for row in repo.environment_logs(rule_ids, limit, room_id)]
