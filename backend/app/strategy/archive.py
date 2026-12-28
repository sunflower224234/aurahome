"""Portable plan copies. External identifiers never become live database keys."""
from typing import Annotated, Literal
from uuid import uuid4

from pydantic import Field

from ..control.commands import validate_specs
from ..control.errors import DemoError
from .audit import record_log
from .automation import rule_payload
from .contracts import (Capability, DeviceCreate, DeviceId, DeviceTypeInput, EnvRule, FloorplanCreate,
                        Input, Key, Name, Positive, SceneRule)
from .errors import denied, require
from .floorplans import check_lock, check_revision, invalid, persist_geometry, snapshot, unique, validate_geometry
from .permissions import device_room


class Binding(Input):
    deviceId: DeviceId
    name: Name
    type_code: Key
    roomId: Positive
    furnitureId: Positive | None


class Archive(Input):
    format: Literal["homewright-v1"]
    layout: FloorplanCreate
    devices: Annotated[list[Binding], Field(max_length=500)]
    types: Annotated[list[DeviceTypeInput], Field(max_length=500)]
    rules: Annotated[list[SceneRule | EnvRule], Field(max_length=500)]
    sensed: bool


def inventory(repo, plan_id):
    rooms = {r["id"] for r in repo.list("room", floor_plan_id=plan_id)}
    devices = {d["device_id"]: d for d in repo.list("device_instance") if device_room(repo, d)["id"] in rooms}
    rules = []
    for rule in repo.list("scene_rule"):
        targets = {a["deviceId"] for a in rule["actions_config"]}
        if targets.intersection(devices) or rule["room_id"] in rooms:
            if not targets.issubset(devices) or rule["room_id"] is not None and rule["room_id"] not in rooms:
                invalid("存在跨户型引用，请先修正规则。")
            rules.append(rule)
    return rooms, devices, rules


def export_home(app, actor, plan_id):
    if actor.role != "admin":
        denied()
    with app.store.transaction() as repo:
        return serialize_home(app, repo, plan_id)


def serialize_home(app, repo, plan_id):
    plan = snapshot(repo, require(repo, "floor_plan", plan_id))
    rooms, devices, rules = inventory(repo, plan_id)
    codes = {i["type_code"] for i in plan["furniture"]} | {d["type_code"] for d in devices.values()}
    return {
        "format": "homewright-v1",
        "layout": {k: plan[k] for k in FloorplanCreate.model_fields if k != "staging" and k in plan},
        "devices": [{"deviceId": key, "roomId": device_room(repo, d)["id"], "name": d["name"],
                     "furnitureId": d["furniture_id"], "type_code": d["type_code"]} for key, d in devices.items()],
        "rules": [rule_payload(r) for r in rules],
        "types": [app.devices.type_payload(repo, require(repo, "device_type", c)) for c in sorted(codes)],
        "sensed": any(s["room_id"] in rooms for s in repo.get("demo_context", 1)["sensors"].values()),
    }


def restore_home(app, actor, archive: Archive):
    if actor.role != "admin":
        denied()
    data = archive.layout.model_dump()
    with app.store.transaction(write=True) as repo:
        for template in archive.types:
            code = template.type_code
            specs = [s.model_dump() for s in template.capabilities]
            validate_specs(specs)
            existing = repo.get("device_type", code)
            if existing:
                existing_specs = app.devices.type_payload(repo, existing)["capabilities"]
                if [Capability.model_validate(s).model_dump() for s in existing_specs] != specs:
                    invalid("同名设备类型的能力不兼容：" + code)
            else:
                if code == "robot":
                    invalid("请先安装机器人类型。")
                repo.add("device_type", **template.model_dump(exclude={"capabilities"}))
                for spec in specs:
                    repo.add("capability_spec", type_code=code, **spec)
        validate_geometry(repo, data)
        rooms = unique(data["rooms"], "房间")
        items = unique(data["furniture"], "家具")
        for i, room in enumerate(rooms.values(), 1):
            room["id"] = -i
        for i, item in enumerate(items.values(), 1):
            item.update(id=-i, roomId=rooms[item["roomId"]]["id"], deviceId=None)
        plan = repo.add("floor_plan", plan_revision=1, **app.floorplans.plan_fields(data))
        ids = persist_geometry(repo, plan["id"], {"rooms": [], "furniture": []}, data)
        saved = snapshot(repo, plan)
        room_ids = dict(zip(rooms, (r["id"] for r in saved["rooms"]), strict=True))
        devices = {}
        for d in archive.devices:
            if d.deviceId in devices or d.roomId not in rooms or (d.furnitureId and d.furnitureId not in items):
                invalid("设备编号重复或引用无效。")
            devices[d.deviceId] = "dev-" + uuid4().hex
            app.devices.create_in_transaction(repo, actor, DeviceCreate(
                deviceId=devices[d.deviceId], type_code=d.type_code, name=d.name,
                roomId=None if d.furnitureId else room_ids[d.roomId],
                furnitureId=ids[items[d.furnitureId]["id"]] if d.furnitureId else None))
        if archive.sensed:
            app.automation.configure_home(repo, actor, saved, "sensors")
        for rule in archive.rules:
            if rule.roomId is not None and rule.roomId not in rooms:
                invalid("场景引用的房间无效。")
            rule.roomId = room_ids.get(rule.roomId)
            rule.id = rule.revision = None
            for action in rule.actions_config:
                if action.deviceId not in devices:
                    invalid("场景引用的设备无效。")
                action.deviceId = devices[action.deviceId]
            trigger = "manual" if isinstance(rule, SceneRule) else "environment"
            app.automation.store_rule(repo, actor, trigger, rule, None)
        record_log(repo, category="floorplan", action="restore", target=str(plan["id"]),
                   detail="从备份新建户型。", actor=actor.identity, role=actor.role)
        return snapshot(repo, plan)


def delete_home(app, actor, plan_id, revision):
    if actor.role != "admin":
        denied()
    with app.store.transaction(write=True) as repo:
        plan = require(repo, "floor_plan", plan_id)
        check_revision(plan, revision)
        check_lock(repo, plan_id)
        rooms, devices, rules = inventory(repo, plan_id)
        for key in devices:
            app.devices.check_device_write(repo, key)
        for rule in rules:
            if repo.list("scene_run", scene_id=rule["id"], status="running"):
                raise DemoError(409, "SCENE_BUSY", "请等待场景完成。")
            repo.delete("env_log", rule_id=rule["id"])
            repo.delete("scene_run", scene_id=rule["id"])
            repo.delete("scene_rule", id=rule["id"])
        repo.delete("robot_task", floor_plan_id=plan_id)
        for key in devices:
            repo.delete("device_instance", device_id=key)
        sensors = repo.get("demo_context", 1)["sensors"]
        repo.update("demo_context", 1, sensors={k: s for k, s in sensors.items() if s["room_id"] not in rooms})
        for rid in rooms:
            repo.delete("furniture_instance", room_id=rid)
        repo.delete("room", floor_plan_id=plan_id)
        repo.delete("floor_plan", id=plan_id)
        repo.invalidate_stream()
        record_log(repo, category="floorplan", action="delete", target=str(plan_id),
                   detail=f"删除户型「{plan['name']}」。", actor=actor.identity, role=actor.role)
