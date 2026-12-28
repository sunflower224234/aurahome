from __future__ import annotations

from datetime import datetime

from ..control.commands import CommandControl, project_device, valid_value, validate_specs
from ..control.errors import DemoError
from ..data.repository import Repository, Row, Store, timestamp
from .audit import record_log
from .contracts import ACTIVE, DeviceCreate, DevicePlacement, DeviceTypeInput
from .errors import denied, require
from .permissions import Actor, authorize_device, device_room, may_see_device


class DeviceService:
    def __init__(self, store: Store, control: CommandControl):
        self.store = store
        self.control = control

    @staticmethod
    def specs(repo: Repository, type_code: str) -> list[Row]:
        return repo.list("capability_spec", type_code=type_code)

    def get_types(self) -> list[Row]:
        with self.store.transaction() as repo:
            return [self.type_payload(repo, template) for template in repo.list("device_type")]

    def type_payload(self, repo: Repository, template: Row) -> Row:
        return {**template, "capabilities": [
            {key: value for key, value in spec.items() if key not in {"id", "type_code"}}
            for spec in self.specs(repo, template["type_code"])
        ]}

    def write_type(self, actor: Actor, body: DeviceTypeInput, *, update: bool, path_code: str | None = None) -> Row:
        if actor.role != "admin":
            denied()
        code, specs = body.type_code, [spec.model_dump() for spec in body.capabilities]
        if path_code is not None and code != path_code:
            raise DemoError(422, "TYPE_CODE_MISMATCH", "请求体设备类型须与路径一致。")
        validate_specs(specs)
        if code == "robot":
            battery = next((spec for spec in specs if spec["cap_key"] == "battery"), None)
            if battery is None or battery["writable"] or battery["data_type"] != "number":
                raise DemoError(422, "INVALID_CAPABILITY_SPEC", "机器人须保留只读数值电量能力。")
        with self.store.transaction(write=True) as repo:
            fields = body.model_dump(exclude={"type_code", "capabilities"})
            if update:
                require(repo, "device_type", code)
                devices = repo.list("device_instance", type_code=code)
                if devices and not specs:
                    raise DemoError(409, "TYPE_IN_USE", "已实例化类型须保留设备能力。")
                for device in devices:
                    self.check_device_write(repo, device["device_id"])
                self.check_rule_specs(repo, {device["device_id"] for device in devices}, specs)
                template = repo.update("device_type", code, **fields)
                repo.delete("capability_spec", type_code=code)
                for device in devices:
                    old_state = device["current_state"]
                    state = self.control.initial_state(specs)
                    for spec in specs:
                        key = spec["cap_key"]
                        if key in old_state and valid_value(spec, old_state[key]):
                            state[key] = old_state[key]
                    if state != old_state:
                        self.control.replace_state(repo, device["device_id"], state)
            else:
                if repo.get("device_type", code) is not None:
                    raise DemoError(409, "TYPE_EXISTS", "设备类型编号已存在。")
                template = repo.add("device_type", type_code=code, **fields)
            for spec in specs:
                repo.add("capability_spec", type_code=code, **spec)
            verb = "更新" if update else "新建"
            record_log(repo, category="device", action="device_type_write", target=code,
                       detail=f"{verb}设备类型「{body.display_name}」。", actor=actor.identity, role=actor.role)
            return self.type_payload(repo, template)

    @staticmethod
    def check_rule_specs(repo: Repository, device_ids: set[str], specs: list[Row]) -> None:
        writable = {spec["cap_key"]: spec for spec in specs if spec["writable"]}
        for rule in repo.list("scene_rule"):
            for action in rule["actions_config"]:
                if action["deviceId"] not in device_ids:
                    continue
                if "calculator" in action:
                    modes = ("cool", "heat", "dry") if action["params"].get("high_humidity_action") == "dry" else ("cool", "heat")
                    valid = (
                        {"target_temp", "mode", "power"} <= writable.keys()
                        and writable["target_temp"]["data_type"] in ("integer", "number")
                        and valid_value(writable["power"], True)
                        and all(valid_value(writable["mode"], mode) for mode in modes)
                    )
                else:
                    key = action["capability"]
                    valid = key in writable and valid_value(writable[key], action["value"])
                if not valid:
                    raise DemoError(409, "TYPE_IN_USE", "类型变更与现有规则动作冲突。", {"ruleId": rule["id"]})

    @staticmethod
    def payload(repo: Repository, device: Row) -> Row:
        room = device_room(repo, device)
        return {
            **project_device(device),
            "roomId": room["id"], "floorPlanId": room["floor_plan_id"], "fault": device["fault"],
        }

    def list(
        self, role: str, room_id: int | None, category: str | None, keyword: str | None, floor_id: int | None,
    ) -> list[Row]:
        with self.store.transaction() as repo:
            if room_id is not None:
                room = require(repo, "room", room_id)
                if role == "guest" and not room["is_public"]:
                    denied()
            if floor_id is not None:
                require(repo, "floor_plan", floor_id)
                if room_id is not None and room["floor_plan_id"] != floor_id:
                    raise DemoError(422, "INVALID_GEOMETRY", "房间不属于所选户型。")
            categories = {item["type_code"]: item["category"] for item in repo.list("device_type")}
            visible = [
                self.payload(repo, device) for device in repo.list("device_instance")
                if may_see_device(repo, role, device)
                and (category is None or categories[device["type_code"]] == category)
                and (keyword is None or keyword.casefold() in device["name"].casefold())
            ]
            return [device for device in visible if (room_id is None or device["roomId"] == room_id)
                    and (floor_id is None or device["floorPlanId"] == floor_id)]

    def get(self, role: str, device_id: str) -> Row:
        with self.store.transaction() as repo:
            device = require(repo, "device_instance", device_id)
            authorize_device(repo, role, device)
            return self.payload(repo, device)

    @staticmethod
    def check_binding(repo: Repository, device_id: str, type_code: str, body: DevicePlacement) -> None:
        if body.furnitureId is not None:
            furniture = require(repo, "furniture_instance", body.furnitureId)
            if furniture["type_code"] != type_code:
                raise DemoError(422, "INVALID_BINDING", "家具和设备类型须一致。")
            if any(other["device_id"] != device_id for other in repo.list("device_instance", furniture_id=body.furnitureId)):
                raise DemoError(409, "FURNITURE_ALREADY_BOUND", "该家具已有绑定设备。")
        else:
            require(repo, "room", body.roomId)

    @staticmethod
    def check_device_write(repo: Repository, device_id: str, *, geometry: bool = True) -> None:
        if repo.list("command_log", status="accepted", device_id=device_id, limit=1):
            raise DemoError(409, "DEVICE_BUSY", "请等待设备指令结算。")
        if geometry and any(repo.list("robot_task", robot_id=device_id, status=status, limit=1) for status in ACTIVE):
            raise DemoError(409, "PLAN_LOCKED", "机器人任务正在运行。")

    def create(self, actor: Actor, body: DeviceCreate) -> Row:
        if actor.role != "admin":
            denied()
        with self.store.transaction(write=True) as repo:
            return self.create_in_transaction(repo, actor, body)

    def create_in_transaction(self, repo: Repository, actor: Actor, body: DeviceCreate) -> Row:
        if repo.get("device_instance", body.deviceId) is not None:
            raise DemoError(409, "DEVICE_EXISTS", "设备编号已存在。")
        require(repo, "device_type", body.type_code)
        specs = self.specs(repo, body.type_code)
        if not specs:
            raise DemoError(422, "NO_CAPABILITIES", "普通家具没有可实例化的设备能力。")
        self.check_binding(repo, body.deviceId, body.type_code, body)
        device = self.control.create_device(repo, specs, {
            "device_id": body.deviceId, "type_code": body.type_code, "name": body.name,
            "furniture_id": body.furnitureId, "room_id": body.roomId, "fault": body.fault,
        })
        record_log(repo, category="device", action="device_create", target=body.deviceId,
                   detail=f"新建设备「{body.name}」。", actor=actor.identity, role=actor.role)
        return self.payload(repo, device)

    def rename(self, repo: Repository, device_id: str, name: str) -> None:
        device = repo.update("device_instance", device_id, name=name, updated_at=timestamp())
        self.control.publish_device(repo, device)

    def reattach(self, repo: Repository, actor: Actor, device_id: str, item: Row) -> None:
        old = require(repo, "device_instance", device_id)
        if old["furniture_id"] is not None or old["room_id"] != item["room_id"]:
            raise DemoError(422, "INVALID_BINDING", "只能放回本房间中尚未绑定家具的设备。")
        self.check_device_write(repo, device_id)
        body = DevicePlacement(furnitureId=item["id"], name=item["name"], fault=old["fault"])
        self.check_binding(repo, device_id, old["type_code"], body)
        self.control.update_device(repo, device_id, {
            "name": body.name, "furniture_id": body.furnitureId, "room_id": None, "fault": body.fault,
        })
        record_log(repo, category="device", action="device_update", target=device_id,
                   detail="将原设备重新放回户型。", actor=actor.identity, role=actor.role)

    def detach(self, repo: Repository, actor: Actor, device_id: str, room_id: int) -> None:
        self.check_device_write(repo, device_id)
        device = require(repo, "device_instance", device_id)
        self.control.update_device(repo, device_id, {
            "furniture_id": None, "room_id": room_id, "fault": device["fault"],
        })
        record_log(repo, category="device", action="device_update", target=device_id,
                   detail="移除家具，设备保留在原房间。", actor=actor.identity, role=actor.role)

    def update(self, role: str, device_id: str, body: DevicePlacement) -> Row:
        if role != "admin":
            denied()
        with self.store.transaction(write=True) as repo:
            old = require(repo, "device_instance", device_id)
            moved = (body.furnitureId, body.roomId) != (old["furniture_id"], old["room_id"])
            self.check_device_write(repo, device_id, geometry=moved)
            self.check_binding(repo, device_id, old["type_code"], body)
            if moved:
                target = {"furniture_id": body.furnitureId, "room_id": body.roomId}
                if device_room(repo, old)["floor_plan_id"] != device_room(repo, target)["floor_plan_id"]:
                    self.check_rule_references(repo, device_id)
                repo.invalidate_stream()
            device = self.control.update_device(repo, device_id, {
                "name": body.name, "furniture_id": body.furnitureId, "room_id": body.roomId, "fault": body.fault,
            })
            return self.payload(repo, device)

    @staticmethod
    def check_rule_references(repo: Repository, device_id: str) -> None:
        blockers = [r for r in repo.list("scene_rule")
                    if any(a["deviceId"] == device_id for a in r["actions_config"])]
        if blockers:
            names = "、".join(r["name"] for r in blockers)
            raise DemoError(409, "DEVICE_IN_USE", f"请先编辑或删除引用它的规则（含已停用）：{names}",
                            {"ruleId": blockers[0]["id"], "name": blockers[0]["name"],
                             "ruleIds": [r["id"] for r in blockers]})

    def delete(self, actor: Actor, device_id: str) -> None:
        if actor.role != "admin":
            denied()
        with self.store.transaction(write=True) as repo:
            device = require(repo, "device_instance", device_id)
            self.check_device_write(repo, device_id)
            if device["type_code"] == "robot":
                raise DemoError(409, "ROBOT_BOUND", "请保留户型中的机器人与充电桩。")
            self.check_rule_references(repo, device_id)
            for run in repo.list("scene_run", status="running"):
                if any(action["deviceId"] == device_id and action["status"] == "accepted" for action in run["progress"]):
                    raise DemoError(409, "DEVICE_BUSY", "请等待场景动作结算。")
            if device["furniture_id"]:
                plan_id = device_room(repo, device)["floor_plan_id"]
                plan = require(repo, "floor_plan", plan_id)
                repo.update("floor_plan", plan_id, plan_revision=plan["plan_revision"] + 1)
            repo.delete("device_instance", device_id=device_id)
            repo.invalidate_stream()
            record_log(repo, category="device", action="device_delete", target=device_id,
                       detail=f"删除设备「{device['name']}」。", actor=actor.identity, role=actor.role)

    def logs(
        self, role: str, device_id: str, capability: str | None, limit: int,
        after: datetime | None, before: datetime | None,
    ) -> list[Row]:
        with self.store.transaction() as repo:
            device = require(repo, "device_instance", device_id)
            authorize_device(repo, role, device)
            if capability is not None and capability not in device["current_state"]:
                raise DemoError(422, "INVALID_CAPABILITY", "此设备没有该能力。")
            if after is not None and before is not None and after > before:
                raise DemoError(422, "INVALID_TIME_RANGE", "历史起始时间须早于结束时间。")
            start = timestamp(after) if after is not None else None
            end = timestamp(before) if before is not None else None
            filters = {"capability": capability} if capability is not None else {}
            logs = repo.list("state_log", device_id=device_id, newest=True, **filters)
            selected = [log for log in logs if (start is None or log["sampled_at"] >= start)
                        and (end is None or log["sampled_at"] <= end)][:limit]
            sources = {(c["finished_at"], c["capability"]): c["source"] for c in
                       repo.list("command_log", device_id=device_id, status="success", newest=True, limit=limit * 2)}
            return [{"deviceId": device_id, "capability": row["capability"], "value": row["value"],
                     "source": sources.get((row["sampled_at"], row["capability"]), "sample"),
                     "sampledAt": row["sampled_at"]} for row in reversed(selected)]


    def delete_type(self, actor: Actor, code: str) -> None:
        if actor.role != "admin":
            denied()
        with self.store.transaction(write=True) as repo:
            require(repo, "device_type", code)
            if (code in {"lamp", "ac", "robot", "curtain", "sofa", "bed", "table"}
                    or repo.list("furniture_instance", type_code=code) or repo.list("device_instance", type_code=code)):
                raise DemoError(409, "TYPE_IN_USE", "内置或已有物品使用的类型不能删除。")
            repo.delete("device_type", type_code=code)
