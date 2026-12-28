from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterator
from itertools import combinations, count
from uuid import uuid4

from shapely import STRtree
from shapely.affinity import rotate
from shapely.geometry import GeometryCollection, LineString, MultiLineString, Point, Polygon, box
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union
from shapely.prepared import prep

from ..control.errors import DemoError
from ..data.repository import Repository, Row, Store, timestamp
from .audit import record_log
from .automation import AutomationService
from .contracts import (
    ACTIVE, DeviceCreate, FloorplanCreate, FloorplanSave, Furniture, FurnitureImport, FurnitureWrite, RoomCreate,
)
from .devices import DeviceService
from .errors import denied, require
from .permissions import Actor


def xy(point: Row) -> tuple[float, float]:
    return point["x_cm"], point["y_cm"]


def footprint(furniture: Row) -> Polygon:
    x, y = xy(furniture)
    w, h = furniture["w_cm"] / 2, furniture["h_cm"] / 2
    return rotate(box(x - w, y - h, x + w, y + h), furniture["rot_deg"], origin=(x, y))


def room_polygon(room: Row) -> Polygon:
    return Polygon([xy(point) for point in room["polygon"]])


def invalid(reason: str, **details: object) -> None:
    raise DemoError(422, "INVALID_GEOMETRY", reason, details)


def check_revision(plan: Row, submitted: int, *, robot: bool = False) -> None:
    if submitted != plan["plan_revision"]:
        message = "户型图已更新，请重新规划后启动。" if robot else "户型图已更新，请重新加载后保存。"
        raise DemoError(409, "PLAN_REVISION_MISMATCH", message,
                        {"submittedRevision": submitted, "currentRevision": plan["plan_revision"]})


def publish_plan(repo: Repository, plan_id: int, revision: int) -> None:
    repo.emit("plan_changed", str(plan_id), {"floorPlanId": plan_id, "plan_revision": revision}, timestamp())


def check_lock(repo: Repository, plan_id: int) -> None:
    for status in ACTIVE:
        tasks = repo.list("robot_task", floor_plan_id=plan_id, status=status, limit=1)
        if tasks:
            raise DemoError(409, "PLAN_LOCKED", "扫地机器人正在使用此户型。",
                            {"floorPlanId": plan_id, "taskId": tasks[0]["task_id"]})


def furniture_payload(furniture: Row, device_id: str | None) -> Row:
    data = {**furniture}
    data["roomId"] = data.pop("room_id")
    return {**data, "deviceId": device_id}


def room_payload(room: Row) -> Row:
    return {"id": room["id"], "name": room["name"], "polygon": room["polygon_json"], "is_public": room["is_public"]}


def wall_parts(geometry: BaseGeometry) -> Iterator[LineString]:
    if isinstance(geometry, LineString):
        if geometry.length > 1e-6:
            yield geometry
    elif isinstance(geometry, (MultiLineString, GeometryCollection)):
        for part in geometry.geoms:
            yield from wall_parts(part)


def clip_public_walls(data: Row, public_area: BaseGeometry) -> None:
    openings_by_wall: defaultdict[str, list[Row]] = defaultdict(list)
    for opening in data["openings"]:
        openings_by_wall[opening["wallId"]].append(opening)

    occupied_ids = {wall["id"] for wall in data["walls"]}
    extra_ids = (f"guest-wall-{index}" for index in count(1))
    walls: list[Row] = []
    openings: list[Row] = []
    for wall in data["walls"]:
        line = LineString([xy(wall["start"]), xy(wall["end"])])
        segments = []
        for part in wall_parts(line.intersection(public_area)):
            first, last = part.coords[0], part.coords[-1]
            start = line.project(Point(first))
            end = line.project(Point(last))
            if start > end:
                start, end, first, last = end, start, last, first
            segments.append((start, end, first, last))

        for index, (start, end, (x1, y1), (x2, y2)) in enumerate(sorted(segments)):
            wall_id = wall["id"] if index == 0 else next(name for name in extra_ids if name not in occupied_ids)
            segment = {**wall, "id": wall_id, "start": {"x_cm": x1, "y_cm": y1}, "end": {"x_cm": x2, "y_cm": y2}}
            if wall.get("windows") is not None:
                segment["windows"] = [{"start": w["start"] - start, "end": w["end"] - start}
                                      for w in wall["windows"] if start <= w["start"] and w["end"] <= end]
            offset = 0.0
            # Join straight wall runs across room seams, keeping both sets of openings.
            for previous in walls:
                if previous.get("windows") is not None or segment.get("windows") is not None:
                    continue
                if (previous["end"] != segment["start"] or previous["thickness_cm"] != segment["thickness_cm"]
                        or previous.get("kind", "solid") != segment.get("kind", "solid")):
                    continue
                joined = LineString([xy(previous["start"]), xy(segment["end"])])
                joint = Point(xy(segment["start"]))
                if joined.covers(joint):
                    wall_id = previous["id"]
                    offset = joined.project(joint)
                    previous["end"] = segment["end"]
                    break
            else:
                walls.append(segment)

            for opening in openings_by_wall[wall["id"]]:
                first, last = opening["start_offset_cm"], opening["end_offset_cm"]
                if start - 1e-8 <= first and last <= end + 1e-8:
                    openings.append({**opening, "wallId": wall_id,
                                     "start_offset_cm": offset + max(0, first - start),
                                     "end_offset_cm": offset + min(end - start, last - start)})

    data.update(walls=walls, openings=openings)


def snapshot(repo: Repository, plan: Row, *, public_only: bool = False) -> Row:
    return snapshots(repo, [plan], public_only=public_only)[0]


def snapshots(repo: Repository, plans: list[Row], *, public_only: bool) -> list[Row]:
    rooms = defaultdict(dict)
    furniture = defaultdict(list)
    for room, item, device_id in repo.layout_rows([plan["id"] for plan in plans], public_only):
        plan_id = room["floor_plan_id"]
        rooms[plan_id][room["id"]] = room
        if item is not None:
            furniture[plan_id].append(furniture_payload(item, device_id))
    return [assemble_snapshot(plan, list(rooms[plan["id"]].values()), furniture[plan["id"]], public_only)
            for plan in plans]


def assemble_snapshot(plan: Row, rooms: list[Row], furniture: list[Row], public_only: bool) -> Row:
    geometry = plan["walls_and_openings_json"]
    geometry = {
        "walls": [{"kind": "solid", **w} for w in geometry["walls"]],
        "openings": [{"kind": "swing", **o} for o in geometry["openings"]],
    }
    for opening in geometry["openings"]:
        if opening.get("direction") == "auto":
            opening.pop("direction")
    for wall in geometry["walls"]:
        if wall.get("windows") is None:
            wall.pop("windows", None)
    data = {key: value for key, value in plan.items() if key not in {"walls_and_openings_json", "dock_pose_json"}}
    if not public_only and plan["walls_and_openings_json"].get("exclusions"):
        data["exclusions"] = plan["walls_and_openings_json"]["exclusions"]
    data.update(geometry, rooms=[room_payload(room) for room in rooms],
                furniture=sorted(furniture, key=lambda item: item["id"]), dock=plan["dock_pose_json"])
    if public_only:
        public_union = unary_union([room_polygon(room) for room in data["rooms"]])
        clip_public_walls(data, public_union)
        if data["dock"] and not public_union.covers(Point(xy(data["dock"]))):
            data["dock"] = None
    from .staging import decorations
    data["staging"] = decorations(data)
    return data


def unique(rows: list[Row], name: str) -> dict:
    result = {row["id"]: row for row in rows}
    if len(result) != len(rows):
        invalid(f"{name}编号重复。")
    return result


def validate_room(room: Row, bounds: Polygon) -> Polygon:
    polygon = room_polygon(room)
    points = [xy(point) for point in room["polygon"]]
    if len(set(points)) != len(points) or not polygon.is_valid or not polygon.area or not bounds.covers(polygon):
        invalid("房间多边形无效或越出图幅。", roomId=room["id"])
    return polygon


def check_room_overlap(first_id: int, first: Polygon, second_id: int, second: Polygon) -> None:
    if first.intersection(second).area > 1e-8:
        invalid("房间内部重叠。", roomIds=[first_id, second_id])


def validate_geometry(repo: Repository, data: Row) -> None:
    width, height = data["width_cm"], data["height_cm"]
    bounds = box(0, 0, width, height)
    for zone in data.get("exclusions", []):
        shape = box(zone["x"], zone["y"], zone["x"] + zone["width"], zone["y"] + zone["height"])
        if not bounds.covers(shape) or (data["dock"] and shape.distance(Point(xy(data["dock"]))) <= 32):
            invalid("禁扫区不能越界或覆盖充电桩，请离充电桩至少 32 厘米。")
    walls = unique(data["walls"], "墙体")
    unique(data["openings"], "门洞")
    rooms = unique(data["rooms"], "房间")
    unique(data["furniture"], "家具")
    lengths = {}
    for key, wall in walls.items():
        line = LineString([xy(wall["start"]), xy(wall["end"])])
        if not line.length or not bounds.covers(line):
            invalid("墙段长度或边界无效。", wallId=key)
        lengths[key] = line.length
    intervals: dict[str, list[tuple[float, float]]] = {key: [] for key in walls}
    for opening in data["openings"]:
        key = opening["wallId"]
        start, end = opening["start_offset_cm"], opening["end_offset_cm"]
        if key not in walls or not 0 <= start < end <= lengths[key] + 1e-8:
            invalid("门洞偏移量超出墙段。", openingId=opening["id"])
        if walls[key].get("kind") == "railing":
            invalid("阳台护栏不能开门。", openingId=opening["id"])
        if opening.get("kind") == "sliding" and end - start < 60:
            invalid("推拉门宽度至少 60 厘米。", openingId=opening["id"])
        intervals[key].append((start, end))
    for key, wall in walls.items():
        if not wall.get("windows"):
            continue
        if wall.get("kind") == "railing":
            invalid("护栏不能开窗。")
        reserved = list(intervals[key])
        line = LineString([xy(wall["start"]), xy(wall["end"])])
        for item in data["furniture"]:
            point = Point(xy(item))
            if item["type_code"] == "ac" and line.distance(point) <= 80:
                center = line.project(point)
                reserved.append((center - item["w_cm"]/2, center + item["w_cm"]/2))
        for window in wall["windows"]:
            a, z = window["start"], window["end"]
            if a < 8 or z > lengths[key] - 8 or z - a < 30 or any(
                a < hi + 14 - 1e-6 and z > lo - 14 + 1e-6 for lo, hi in reserved
            ):
                invalid("窗户越界或与门窗、空调重叠，请保留 14 厘米间距。", wallId=key)
            reserved.append((a, z))
    for key, values in intervals.items():
        values.sort()
        if any(first[1] > second[0] for first, second in zip(values, values[1:])):
            invalid("同墙门洞区间重叠。", wallId=key)
    polygons = {room_id: validate_room(room, bounds) for room_id, room in rooms.items()}
    for (first_id, first), (second_id, second) in combinations(polygons.items(), 2):
        check_room_overlap(first_id, first, second_id, second)
    if data["dock"] is not None and not bounds.covers(Point(xy(data["dock"]))):
        invalid("充电桩越出图幅。")
    types = {item["type_code"] for item in repo.list("device_type")}
    validate_placement(data["furniture"], polygons, types, data["dock"], wall_obstacles(data["walls"]))


def wall_obstacles(walls: list[Row]):
    return prep(unary_union([
        LineString([xy(w["start"]), xy(w["end"])]).buffer(w["thickness_cm"] / 2)
        for w in walls
    ]))


def validate_placement(items: list[Row], rooms: dict[int, Polygon], types: set[str], dock: Row | None, walls) -> None:
    if len(items) > 200:
        invalid("每个户型最多放置 200 件物品。")
    clearance = None
    if dock is not None:
        x, y = xy(dock)
        clearance = box(x - 40, y - 40, x + 40, y + 40)
    shapes = [footprint(item) for item in items]
    index = STRtree(shapes)
    for i, (item, shape) in enumerate(zip(items, shapes)):
        if item["type_code"] not in types or item["roomId"] not in rooms:
            invalid("家具引用的房间或类型无效。", furnitureId=item["id"])
        if not rooms[item["roomId"]].buffer(1e-8).covers(shape):
            invalid(f"「{item['name']}」超出房间边界。", furnitureId=item["id"])
        if clearance is not None and item["type_code"] != "robot" and shape.intersection(clearance).area > 1e-8:
            invalid(f"「{item['name']}」占用充电桩。", furnitureId=item["id"])
        if walls.intersects(shape.buffer(-1e-8)):
            invalid(f"「{item['name']}」与墙体或门口重叠。", furnitureId=item["id"])
        for j in index.query(shape):
            if j < i and shape.intersection(shapes[j]).area > 1e-8:
                invalid(f"「{item['name']}」与「{items[j]['name']}」位置重叠。",
                        furnitureId=item["id"], otherId=items[j]["id"])


def persist_geometry(repo: Repository, plan_id: int, current: Row, data: Row) -> dict[int, int]:
    existing_rooms = {room["id"]: room for room in current["rooms"]}
    existing_items = {item["id"]: item for item in current["furniture"]}
    room_ids = unique(data["rooms"], "房间")
    item_ids = unique(data["furniture"], "家具")
    for key in room_ids:
        if key >= 0 and key not in existing_rooms:
            invalid("房间不属于此户型，新房间须用负整数临时 ID。", roomId=key)
    for key, item in item_ids.items():
        if key >= 0 and key not in existing_items:
            invalid("家具不属于此户型，新家具须用负整数临时 ID。", furnitureId=key)
        device_id = existing_items[key]["deviceId"] if key >= 0 else None
        if item["deviceId"] is not None and item["deviceId"] != device_id:
            invalid("设备绑定须通过设备接口修改。", furnitureId=key)
        if device_id is not None and item["type_code"] != existing_items[key]["type_code"]:
            invalid("已绑定设备的家具不能更换类型。", furnitureId=key)
    # Moving a bound device can change guest visibility. Discard events under the old permissions.
    if any(item["deviceId"] and item_ids[key]["roomId"] != item["roomId"]
           for key, item in existing_items.items() if key in item_ids):
        repo.invalidate_stream()
    for key in existing_items.keys() - item_ids.keys():
        if existing_items[key]["deviceId"] is not None:
            invalid("请先解除家具的设备绑定。", furnitureId=key)
        repo.delete("furniture_instance", id=key)
    mapped = {}
    for room in data["rooms"]:
        key = room["id"]
        fields = {"name": room["name"], "polygon_json": room["polygon"]}
        if key < 0:
            created = repo.add("room", **fields, floor_plan_id=plan_id, is_public=room["is_public"] is True)
            mapped[key] = created["id"]
        else:
            if room["is_public"] is not None and room["is_public"] != existing_rooms[key]["is_public"]:
                fields["is_public"] = room["is_public"]
                repo.invalidate_stream()
            repo.update("room", key, **fields)
            mapped[key] = key
    created_items = {}
    for item in data["furniture"]:
        key = item["id"]
        fields = {name: value for name, value in item.items() if name not in {"id", "roomId", "deviceId"}}
        fields["room_id"] = mapped[item["roomId"]]
        if key < 0:
            created_items[key] = repo.add("furniture_instance", **fields)["id"]
        else:
            repo.update("furniture_instance", key, **fields)
    for key in existing_rooms.keys() - room_ids.keys():
        sensors = repo.get("demo_context", 1)["sensors"]
        if repo.list("device_instance", room_id=key) or repo.list("scene_rule", room_id=key):
            invalid("房间仍关联独立设备或规则，请先调整。", roomId=key)
        if any(s["room_id"] == key for s in sensors.values()):
            repo.update("demo_context", 1, sensors={k: s for k, s in sensors.items() if s["room_id"] != key})
        if existing_rooms[key]["is_public"]:
            repo.invalidate_stream()
        repo.delete("room", id=key)
    return created_items


class FloorplanService:
    def __init__(self, store: Store, devices: DeviceService, automation: AutomationService):
        self.store = store
        self.devices = devices
        self.automation = automation

    def list(self, role: str) -> list[Row]:
        with self.store.transaction() as repo:
            plans = snapshots(repo, repo.list("floor_plan"), public_only=role == "guest")
            return [plan for plan in plans if role != "guest" or plan["rooms"]]

    def get(self, role: str, plan_id: int) -> Row:
        with self.store.transaction() as repo:
            plan = snapshot(repo, require(repo, "floor_plan", plan_id), public_only=role == "guest")
            if role == "guest" and not plan["rooms"]:
                denied()
            return plan

    def rooms(self, role: str, plan_id: int | None) -> list[Row]:
        with self.store.transaction() as repo:
            if plan_id is not None:
                require(repo, "floor_plan", plan_id)
            filters = {"floor_plan_id": plan_id} if plan_id is not None else {}
            return [
                {**room_payload(room), "floorPlanId": room["floor_plan_id"]}
                for room in repo.list("room", **filters) if role != "guest" or room["is_public"]
            ]

    def create_room(self, actor: Actor, body: RoomCreate) -> Row:
        if actor.role != "admin":
            denied()
        with self.store.transaction(write=True) as repo:
            plan_id = body.floorPlanId
            plan = require(repo, "floor_plan", plan_id)
            check_lock(repo, plan_id)
            check_revision(plan, body.plan_revision)
            polygon = [point.model_dump() for point in body.polygon]
            bounds = box(0, 0, plan["width_cm"], plan["height_cm"])
            shape = validate_room({"id": -1, "polygon": polygon}, bounds)
            for existing in repo.list("room", floor_plan_id=plan_id):
                check_room_overlap(-1, shape, existing["id"], room_polygon(room_payload(existing)))
            room = repo.add("room", floor_plan_id=plan_id, name=body.name,
                            polygon_json=polygon, is_public=body.is_public)
            revision = body.plan_revision + 1
            repo.update("floor_plan", plan_id, plan_revision=revision)
            publish_plan(repo, plan_id, revision)
            record_log(repo, category="floorplan", action="room_create", target=str(room["id"]),
                       detail=f"在户型 {plan_id} 中新建房间「{body.name}」。", actor=actor.identity, role=actor.role)
            return {**room_payload(room), "floorPlanId": plan_id, "plan_revision": revision,
                    "is_public": room["is_public"]}

    def create(self, actor: Actor, body: FloorplanCreate) -> Row:
        if actor.role != "admin":
            denied()
        data = body.model_dump()
        with self.store.transaction(write=True) as repo:
            validate_geometry(repo, data)
            plan = repo.add("floor_plan", plan_revision=1, **self.plan_fields(data))
            persist_geometry(repo, plan["id"], {"rooms": [], "furniture": []}, data)
            publish_plan(repo, plan["id"], plan["plan_revision"])
            record_log(repo, category="floorplan", action="floorplan_create", target=str(plan["id"]),
                       detail=f"新建户型「{body.name}」。", actor=actor.identity, role=actor.role)
            return snapshot(repo, plan)

    @staticmethod
    def plan_fields(data: Row) -> Row:
        return {
            **{key: data[key] for key in ("name", "width_cm", "height_cm", "edit_grid_cm", "robot_grid_cm")},
            "walls_and_openings_json": {"walls": data["walls"], "openings": data["openings"],
                                        "exclusions": data.get("exclusions", [])},
            "dock_pose_json": data["dock"],
        }

    def save(self, actor: Actor, plan_id: int, body: FloorplanSave) -> Row:
        if actor.role != "admin":
            denied()
        if body.id != plan_id:
            invalid("请求体户型 ID 与路径不一致。", floorPlanId=plan_id)
        with self.store.transaction(write=True) as repo:
            plan = require(repo, "floor_plan", plan_id)
            data = body.model_dump(exclude={"newDevices", "detachDeviceIds", "smartSetup", "setupPolicy"})
            current = snapshot(repo, plan)
            self.check_edit(repo, plan, body.plan_revision, data)
            from .archive import serialize_home
            backup = serialize_home(self, repo, plan_id)
            if repo.get("previous_layout", plan_id):
                repo.update("previous_layout", plan_id, archive=backup)
            else:
                repo.add("previous_layout", floor_plan_id=plan_id, archive=backup)
            remaining = {item.id for item in body.furniture}
            removed = {item["deviceId"]: item for item in current["furniture"]
                       if item["deviceId"] and item["id"] not in remaining}
            if set(body.detachDeviceIds) != removed.keys():
                invalid("移除已绑定的家具须明确确认解绑设备。")
            for device_id, item in removed.items():
                if item["type_code"] == "robot":
                    invalid("请保留扫地机器人和充电桩。")
                self.devices.detach(repo, actor, device_id, item["roomId"])
                item["deviceId"] = None
            previous = {item["id"]: item for item in current["furniture"]}
            ids = persist_geometry(repo, plan_id, current, data)
            for item in data["furniture"]:
                if item["id"] < 0:
                    continue
                old = previous[item["id"]]
                if old["deviceId"] and old["name"] != item["name"]:
                    self.devices.rename(repo, old["deviceId"], item["name"])
            for binding in body.newDevices:
                if binding.furnitureId not in ids:
                    invalid("绑定目标须为本次新增的家具。")
                furniture_id = ids[binding.furnitureId]
                item = require(repo, "furniture_instance", furniture_id)
                if binding.reuse:
                    self.devices.reattach(repo, actor, binding.deviceId, item)
                    continue
                self.devices.create_in_transaction(repo, actor, DeviceCreate(
                    deviceId=binding.deviceId, furnitureId=furniture_id, type_code=item["type_code"], name=item["name"],
                ))
            saved = self.finish_edit(repo, plan, data)
            if body.smartSetup:
                self.automation.configure_home(repo, actor, saved, body.setupPolicy)
            record_log(repo, category="floorplan", action="floorplan_save", target=str(plan_id),
                       detail=f"保存户型「{body.name}」的第 {saved['plan_revision']} 版。",
                       actor=actor.identity, role=actor.role)
            return saved

    @staticmethod
    def check_edit(repo: Repository, plan: Row, revision: int, data: Row) -> None:
        check_lock(repo, plan["id"])
        check_revision(plan, revision)
        validate_geometry(repo, data)

    def finish_edit(self, repo: Repository, plan: Row, data: Row) -> Row:
        updated = repo.update("floor_plan", plan["id"], plan_revision=plan["plan_revision"] + 1,
                              **self.plan_fields(data))
        publish_plan(repo, updated["id"], updated["plan_revision"])
        return snapshot(repo, updated)

    def list_furniture(
        self, role: str, plan_id: int | None, room_id: int | None, category: str | None, keyword: str | None,
    ) -> list[Row]:
        with self.store.transaction() as repo:
            plans = [require(repo, "floor_plan", plan_id)] if plan_id is not None else repo.list("floor_plan")
            if room_id is not None:
                room = require(repo, "room", room_id)
                if role == "guest" and not room["is_public"]:
                    denied()
                if plan_id is not None and room["floor_plan_id"] != plan_id:
                    invalid("房间不属于所选户型。", roomId=room_id)
            templates = {item["type_code"]: item["category"] for item in repo.list("device_type")}
            return [
                item for plan in snapshots(repo, plans, public_only=role == "guest") for item in plan["furniture"]
                if (room_id is None or item["roomId"] == room_id)
                and (category is None or templates[item["type_code"]] == category)
                and (keyword is None or keyword.casefold() in item["name"].casefold())
            ]

    def get_furniture(self, role: str, item_id: int) -> Row:
        with self.store.transaction() as repo:
            item = require(repo, "furniture_instance", item_id)
            room = require(repo, "room", item["room_id"])
            if role == "guest" and not room["is_public"]:
                denied()
            devices = repo.list("device_instance", furniture_id=item_id)
            return furniture_payload(item, devices[0]["device_id"] if devices else None)

    def write_furniture(
        self, actor: Actor, body: FurnitureWrite | None, item_id: int | None, revision: int | None = None,
    ) -> Row:
        if actor.role != "admin":
            denied()
        with self.store.transaction(write=True) as repo:
            old = require(repo, "furniture_instance", item_id) if item_id is not None else None
            room_id = old["room_id"] if old is not None else body.roomId
            room = require(repo, "room", room_id)
            plan = require(repo, "floor_plan", room["floor_plan_id"])
            data = snapshot(repo, plan)
            changed = [item for item in data["furniture"] if item["id"] != item_id]
            if body is not None:
                original = next((item for item in data["furniture"] if item["id"] == item_id), None)
                fields = body.model_dump(exclude={"plan_revision"})
                changed.append({**fields, "id": item_id if item_id is not None else -1,
                                "deviceId": original["deviceId"] if original else None})
                revision = body.plan_revision
            previous_ids = {item["id"] for item in data["furniture"]}
            next_plan = {**data, "furniture": changed}
            self.check_edit(repo, plan, revision, next_plan)
            persist_geometry(repo, plan["id"], data, next_plan)
            saved = self.finish_edit(repo, plan, next_plan)
            if body is None:
                record_log(repo, category="floorplan", action="furniture_delete", target=str(item_id),
                           detail=f"删除家具「{old['name']}」。", actor=actor.identity, role=actor.role)
                return {"id": item_id, "plan_revision": saved["plan_revision"]}
            item = next(item for item in saved["furniture"]
                        if item["id"] == item_id or item["id"] not in previous_ids)
            action, verb = ("furniture_place", "放置") if item_id is None else ("furniture_update", "更新")
            record_log(repo, category="floorplan", action=action, target=str(item["id"]),
                       detail=f"{verb}家具「{item['name']}」。", actor=actor.identity, role=actor.role)
            return {**item, "plan_revision": saved["plan_revision"]}

    def import_furniture(self, actor: Actor, body: FurnitureImport) -> Row:
        if actor.role != "admin":
            denied()
        with self.store.transaction(write=True) as repo:
            plan = require(repo, "floor_plan", body.floorPlanId)
            current = snapshot(repo, plan)
            check_lock(repo, body.floorPlanId)
            check_revision(plan, body.plan_revision)
            current_items = current["furniture"]
            incoming = [{**item.model_dump(), "id": -i, "deviceId": None}
                        for i, item in enumerate(body.furniture, 1)]
            polygons = {room["id"]: room_polygon(room) for room in current["rooms"]}
            types = {item["type_code"] for item in repo.list("device_type")}
            walls = wall_obstacles(current["walls"])
            batch = list(current_items)
            added = replaced = skipped = conflicts = 0
            for item in incoming:
                # Validate even skipped rows, but check collisions on the combined layout.
                validate_placement([item], polygons, types, current["dock"], walls)
                matches = [i for i, old in enumerate(batch)
                           if (old["roomId"], old["type_code"], old["name"]) ==
                              (item["roomId"], item["type_code"], item["name"])]
                if any(all(batch[i][k] == item[k] for k in Furniture.model_fields) for i in matches):
                    skipped += 1
                    continue
                if item["type_code"] == "robot" or len(matches) > 1:
                    invalid("机器人请通过智能布置添加，同名物品请先区分名称。")
                if matches:
                    index = matches[0]
                    if batch[index]["id"] < 0:
                        invalid("导入文件中同一房间存在同名同类型物品。")
                    conflicts += 1
                    if body.mode == "append":
                        continue
                    batch[index] = {**item, "id": batch[index]["id"], "deviceId": batch[index]["deviceId"]}
                    replaced += 1
                else:
                    batch.append(item)
                    added += 1
            if body.mode == "preview":
                summary = {"added": added, "skipped": skipped, "conflicts": conflicts, "replaced": 0}
                if not conflicts:
                    validate_placement(batch, polygons, types, current["dock"], walls)
                else:
                    # A replacement can free space required by another incoming item.
                    append = current_items + batch[len(current_items):]
                    for mode, candidate in (("append", append), ("replace", batch)):
                        try:
                            validate_placement(candidate, polygons, types, current["dock"], walls)
                        except DemoError as error:
                            summary[mode + "Error"] = error.body["message"]
                return summary
            validate_placement(batch, polygons, types, current["dock"], walls)
            saved = current
            if added or replaced:
                data = {**current, "furniture": batch}
                ids = persist_geometry(repo, plan["id"], current, data)
                for item_id in ids.values():
                    item = require(repo, "furniture_instance", item_id)
                    if self.devices.specs(repo, item["type_code"]):
                        self.devices.create_in_transaction(repo, actor, DeviceCreate(
                            deviceId=f"dev-{uuid4().hex}", furnitureId=item_id,
                            type_code=item["type_code"], name=item["name"],
                        ))
                saved = self.finish_edit(repo, plan, data)
                record_log(repo, category="floorplan", action="furniture_import", target=str(plan["id"]),
                           detail=f"新增 {added} 件，更新 {replaced} 件。", actor=actor.identity, role=actor.role)
            return {"floorPlanId": plan["id"], "plan_revision": saved["plan_revision"],
                    "furniture": saved["furniture"], "added": added, "replaced": replaced,
                    "skipped": skipped + conflicts - replaced, "conflicts": conflicts}

    def export_furniture(self, actor: Actor, plan_id: int) -> Row:
        if actor.role != "admin":
            denied()
        with self.store.transaction(write=True) as repo:
            plan = snapshot(repo, require(repo, "floor_plan", plan_id))
            items = [{key: value for key, value in item.items() if key in Furniture.model_fields}
                     for item in plan["furniture"]]
            record_log(repo, category="floorplan", action="furniture_export", target=str(plan_id),
                       detail=f"从户型「{plan['name']}」导出 {len(items)} 件家具。", actor=actor.identity, role=actor.role)
            return {"floorPlanId": plan_id, "plan_revision": plan["plan_revision"], "furniture": items}
