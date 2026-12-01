from __future__ import annotations

from itertools import combinations

from shapely.affinity import rotate
from shapely.geometry import LineString, Point, Polygon, box

from ..control.errors import DemoError
from ..data.repository import Repository, Row, Store
from .contracts import FloorplanCreate, FloorplanSave, Furniture, FurnitureImport, FurnitureWrite
from .errors import denied, require

ACTIVE = ("cleaning", "returning", "charging")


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
    return {"id": room["id"], "name": room["name"], "polygon": room["polygon_json"]}


def snapshot(repo: Repository, plan: Row, *, public_only: bool = False) -> Row:
    rooms = repo.list("room", floor_plan_id=plan["id"])
    if public_only:
        rooms = [room for room in rooms if room["is_public"]]
    devices = {device["furniture_id"]: device["device_id"] for device in repo.list("device_instance")}
    furniture = [
        furniture_payload(item, devices.get(item["id"]))
        for room in rooms for item in repo.list("furniture_instance", room_id=room["id"])
    ]
    geometry = plan["walls_and_openings_json"]
    data = {key: value for key, value in plan.items() if key not in {"walls_and_openings_json", "dock_pose_json"}}
    data.update(geometry, rooms=[room_payload(room) for room in rooms],
                furniture=sorted(furniture, key=lambda item: item["id"]), dock=plan["dock_pose_json"])
    if public_only:
        polygons = [room_polygon(room) for room in data["rooms"]]
        data["walls"] = [
            wall for wall in data["walls"]
            if any(poly.covers(LineString([xy(wall["start"]), xy(wall["end"])])) for poly in polygons)
        ]
        wall_ids = {wall["id"] for wall in data["walls"]}
        data["openings"] = [opening for opening in data["openings"] if opening["wallId"] in wall_ids]
        if data["dock"] and not any(poly.covers(Point(xy(data["dock"]))) for poly in polygons):
            data["dock"] = None
    return data


def unique(rows: list[Row], name: str) -> dict:
    result = {row["id"]: row for row in rows}
    if len(result) != len(rows):
        invalid(f"{name}编号重复。")
    return result


def validate_geometry(repo: Repository, data: Row) -> None:
    width, height = data["width_cm"], data["height_cm"]
    bounds = box(0, 0, width, height)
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
        intervals[key].append((start, end))
    for key, values in intervals.items():
        values.sort()
        if any(first[1] > second[0] for first, second in zip(values, values[1:])):
            invalid("同墙门洞区间重叠。", wallId=key)
    polygons = {}
    for room_id, room in rooms.items():
        polygon = room_polygon(room)
        points = [xy(point) for point in room["polygon"]]
        if len(set(points)) != len(points) or not polygon.is_valid or not polygon.area or not bounds.covers(polygon):
            invalid("房间多边形无效或越出图幅。", roomId=room_id)
        polygons[room_id] = polygon
    for (first_id, first), (second_id, second) in combinations(polygons.items(), 2):
        if first.intersection(second).area > 1e-8:
            invalid("房间内部重叠。", roomIds=[first_id, second_id])
    types = {item["type_code"] for item in repo.list("device_type")}
    for item in data["furniture"]:
        if item["type_code"] not in types or item["roomId"] not in rooms:
            invalid("家具引用的房间或类型无效。", furnitureId=item["id"])
        if not bounds.buffer(1e-8).covers(footprint(item)):
            invalid("旋转后的家具越出图幅。", furnitureId=item["id"])
        if not polygons[item["roomId"]].covers(Point(xy(item))):
            invalid("家具中心须位于所属房间。", furnitureId=item["id"])
    if data["dock"] is not None and not bounds.covers(Point(xy(data["dock"]))):
        invalid("充电桩越出图幅。")


def persist_geometry(repo: Repository, plan_id: int, current: Row, data: Row) -> None:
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
    for key in existing_items.keys() - item_ids.keys():
        if existing_items[key]["deviceId"] is not None:
            invalid("请先解除家具的设备绑定。", furnitureId=key)
        repo.delete("furniture_instance", id=key)
    mapped = {}
    for room in data["rooms"]:
        key = room["id"]
        fields = {"name": room["name"], "polygon_json": room["polygon"]}
        if key < 0:
            created = repo.add("room", **fields, floor_plan_id=plan_id, is_public=room["name"] == "客厅")
            mapped[key] = created["id"]
        else:
            repo.update("room", key, **fields)
            mapped[key] = key
    for item in data["furniture"]:
        key = item["id"]
        fields = {name: value for name, value in item.items() if name not in {"id", "roomId", "deviceId"}}
        fields["room_id"] = mapped[item["roomId"]]
        if key < 0:
            repo.add("furniture_instance", **fields)
        else:
            repo.update("furniture_instance", key, **fields)
    for key in existing_rooms.keys() - room_ids.keys():
        sensors = repo.get("demo_context", 1)["sensors"]
        if (repo.list("device_instance", room_id=key) or repo.list("scene_rule", room_id=key)
                or any(sensor["room_id"] == key for sensor in sensors.values())):
            invalid("房间仍关联设备、传感器或规则。", roomId=key)
        repo.delete("room", id=key)


class FloorplanService:
    def __init__(self, store: Store):
        self.store = store

    def list(self, role: str) -> list[Row]:
        with self.store.transaction() as repo:
            return [snapshot(repo, plan, public_only=role == "guest") for plan in repo.list("floor_plan")]

    def get(self, role: str, plan_id: int) -> Row:
        with self.store.transaction() as repo:
            return snapshot(repo, require(repo, "floor_plan", plan_id), public_only=role == "guest")

    def rooms(self, role: str, plan_id: int | None) -> list[Row]:
        with self.store.transaction() as repo:
            if plan_id is not None:
                require(repo, "floor_plan", plan_id)
            filters = {"floor_plan_id": plan_id} if plan_id is not None else {}
            return [
                {**room_payload(room), "floorPlanId": room["floor_plan_id"]}
                for room in repo.list("room", **filters) if role != "guest" or room["is_public"]
            ]

    def create(self, role: str, body: FloorplanCreate) -> Row:
        if role != "admin":
            denied()
        data = body.model_dump()
        with self.store.transaction(write=True) as repo:
            validate_geometry(repo, data)
            plan = repo.add("floor_plan", plan_revision=1, **self.plan_fields(data))
            persist_geometry(repo, plan["id"], {"rooms": [], "furniture": []}, data)
            return snapshot(repo, plan)

    @staticmethod
    def plan_fields(data: Row) -> Row:
        return {
            **{key: data[key] for key in ("name", "width_cm", "height_cm", "edit_grid_cm", "robot_grid_cm")},
            "walls_and_openings_json": {"walls": data["walls"], "openings": data["openings"]},
            "dock_pose_json": data["dock"],
        }

    def save(self, role: str, plan_id: int, body: FloorplanSave) -> Row:
        if role != "admin":
            denied()
        if body.id != plan_id:
            invalid("请求体户型 ID 与路径不一致。", floorPlanId=plan_id)
        with self.store.transaction(write=True) as repo:
            plan = require(repo, "floor_plan", plan_id)
            return self.commit(repo, plan, body.plan_revision, body.model_dump())

    def commit(self, repo: Repository, plan: Row, revision: int, data: Row) -> Row:
        check_lock(repo, plan["id"])
        check_revision(plan, revision)
        validate_geometry(repo, data)
        persist_geometry(repo, plan["id"], snapshot(repo, plan), data)
        updated = repo.update("floor_plan", plan["id"], plan_revision=revision + 1, **self.plan_fields(data))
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
                item for plan in plans for item in snapshot(repo, plan, public_only=role == "guest")["furniture"]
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
        self, role: str, body: FurnitureWrite | None, item_id: int | None, revision: int | None = None,
    ) -> Row:
        if role != "admin":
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
            saved = self.commit(repo, plan, revision, {**data, "furniture": changed})
            if body is None:
                return {"id": item_id, "plan_revision": saved["plan_revision"]}
            item = next(item for item in saved["furniture"]
                        if item["id"] == item_id or item["id"] not in previous_ids)
            return {**item, "plan_revision": saved["plan_revision"]}

    def import_furniture(self, role: str, body: FurnitureImport) -> Row:
        if role != "admin":
            denied()
        with self.store.transaction(write=True) as repo:
            plan = require(repo, "floor_plan", body.floorPlanId)
            current = snapshot(repo, plan)
            items = [{**item.model_dump(), "id": -index, "deviceId": None}
                     for index, item in enumerate(body.furniture, 1)]
            saved = self.commit(repo, plan, body.plan_revision,
                                {**current, "furniture": [*current["furniture"], *items]})
            return {"floorPlanId": plan["id"], "plan_revision": saved["plan_revision"],
                    "furniture": saved["furniture"]}

    def export_furniture(self, role: str, plan_id: int) -> Row:
        if role != "admin":
            denied()
        plan = self.get(role, plan_id)
        return {"floorPlanId": plan_id, "plan_revision": plan["plan_revision"], "furniture": [
            {key: value for key, value in item.items() if key in Furniture.model_fields}
            for item in plan["furniture"]
        ]}
