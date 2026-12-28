from datetime import UTC, datetime, timedelta

from .repository import Repository, timestamp


def point(x: float, y: float) -> dict:
    return {"x_cm": x, "y_cm": y}


def rectangle(x1: int, y1: int, x2: int, y2: int) -> list[dict]:
    return [point(x1, y1), point(x2, y1), point(x2, y2), point(x1, y2)]


def wall(name: str, x1: int, y1: int, x2: int, y2: int) -> dict:
    return {"id": name, "start": point(x1, y1), "end": point(x2, y2), "thickness_cm": 10}


def door(name: str, wall_id: str, start: int, end: int) -> dict:
    return {"id": name, "wallId": wall_id, "start_offset_cm": start, "end_offset_cm": end, "is_open": True}


def seed_types(repo: Repository) -> dict:
    types = [
        ("ac", "空调", "appliance", 100, 32, [
            ("power", "boolean", None, False, None),
            ("mode", "enum", ["cool", "heat", "dry", "fan", "auto"], "cool", None),
            ("target_temp", "integer", {"min": 16, "max": 30, "step": 1}, 26, "°C"),
            ("fan_speed", "enum", ["auto", "low", "medium", "high"], "auto", None),
        ]),
        ("lamp", "智能灯", "lighting", 24, 24, [
            ("power", "boolean", None, False, None),
            ("brightness", "integer", {"min": 0, "max": 100, "step": 1}, 60, "%"),
            ("color_temp", "integer", {"min": 2700, "max": 6500, "step": 1}, 4000, "K"),
        ]),
        ("curtain", "智能窗帘", "appliance", 160, 16, [
            ("open_percent", "integer", {"min": 0, "max": 100, "step": 1}, 0, "%"),
        ]),
        ("robot", "扫地机器人", "robot", 32, 32, [
            ("battery", "number", {"min": 0, "max": 100}, 100, "%"),
        ]),
        ("sofa", "沙发", "furniture", 220, 85, []),
        ("table", "桌子", "furniture", 112, 64, []),
        ("bed", "床", "furniture", 164, 204, []),
    ]
    defaults = {}
    for code, name, category, width, height, specs in types:
        repo.add("device_type", type_code=code, display_name=name, category=category,
                 icon_url=None, default_w_cm=width, default_h_cm=height)
        defaults[code] = {}
        for key, kind, bounds, value, unit in specs:
            repo.add("capability_spec", type_code=code, cap_key=key, data_type=kind,
                     range_or_enum=bounds, default_value=value, unit=unit, writable=code != "robot")
            defaults[code][key] = value
    return defaults


def seed_floorplan(repo: Repository, defaults: dict, now: str) -> None:
    walls = [
        wall("wall-north", 0, 0, 1000, 0), wall("wall-east", 1000, 0, 1000, 680),
        wall("wall-south", 1000, 680, 0, 680), wall("wall-west", 0, 680, 0, 0),
        wall("wall-bedroom", 600, 0, 600, 360), wall("wall-study", 600, 360, 600, 680),
        wall("wall-bedroom-study", 600, 360, 1000, 360),
    ]
    openings = [
        door("door-bedroom", "wall-bedroom", 100, 220),
        door("door-study", "wall-study", 100, 220),
    ]
    repo.add("floor_plan", id=1, name="三口之家 110㎡ 演示户型", plan_revision=1,
             width_cm=1000, height_cm=680, edit_grid_cm=20, robot_grid_cm=40,
             walls_and_openings_json={"walls": walls, "openings": openings},
             dock_pose_json={"id": "dock-01", **point(60, 60), "rot_deg": 0})
    for room_id, name, polygon in [
        (101, "客厅", rectangle(0, 0, 600, 680)),
        (102, "主卧", rectangle(600, 0, 1000, 360)),
        (103, "书房", rectangle(600, 360, 1000, 680)),
    ]:
        repo.add("room", id=room_id, name=name, floor_plan_id=1, polygon_json=polygon, is_public=room_id == 101)
    items = [
        (101, "lamp", "客厅主灯", 300, 300, False, "dev-lamp-living-main-01"),
        (101, "lamp", "客厅落地灯", 40, 620, True, "dev-lamp-living-01"),
        (101, "ac", "客厅空调", 300, 40, False, "dev-ac-living-01"),
        (101, "curtain", "客厅窗帘", 420, 654, False, "dev-curtain-living-01"),
        (102, "lamp", "主卧灯", 755, 270, False, "dev-lamp-bedroom-01"),
        (102, "ac", "主卧空调", 800, 40, False, "dev-ac-bedroom-01"),
        (103, "lamp", "书房台灯", 920, 620, True, "dev-lamp-study-01"),
        (101, "robot", "扫地机器人", 60, 60, False, "dev-robot-01"),
        (101, "sofa", "客厅沙发", 175, 480, True, None),
        (101, "table", "客厅茶几", 175, 345, True, None),
        (102, "bed", "主卧床", 870, 230, True, None),
        (103, "table", "书桌", 840, 620, True, None),
    ]
    for item_id, (room_id, code, name, x, y, blocks, device_id) in enumerate(items, 201):
        template = repo.get("device_type", code)
        repo.add("furniture_instance", id=item_id, room_id=room_id, type_code=code, name=name,
                 x_cm=x, y_cm=y, w_cm=template["default_w_cm"], h_cm=template["default_h_cm"],
                 rot_deg=0, blocks_robot=blocks)
        if device_id:
            repo.add("device_instance", device_id=device_id, name=name, type_code=code,
                     furniture_id=item_id, room_id=None, online_status="online",
                     current_state=defaults[code], manual_override_until=None, updated_at=now, fault=None)


def seed_rules(repo: Repository) -> None:
    lamp = "dev-lamp-living-01"
    main = "dev-lamp-living-main-01"
    ac = "dev-ac-living-01"

    def action(device_id: str, capability: str, value: object, delay: int = 0) -> dict:
        return {"deviceId": device_id, "capability": capability, "value": value, "delay_ms": delay}

    def condition(metric: str, op: str, value: object) -> dict:
        return {"metric": metric, "op": op, "value": value}

    def rule(rule_id: int, name: str, trigger: str, priority: int, conditions: list, actions: list) -> None:
        repo.add("scene_rule", id=rule_id, name=name, trigger_type=trigger, scope="room",
                 source="scene" if trigger == "manual" else "automation",
                 room_id=101, priority=priority, revision=1, condition_config=conditions,
                 actions_config=actions, enabled=True)
        repo.add("scene_preset", rule_id=rule_id)

    rule(1, "回家模式", "manual", 30, [], [
        {"deviceId": ac, "calculator": "comfort_temperature", "delay_ms": 0, "params": {}},
        action(main, "power", True, 3000),
    ])
    rule(2, "离家模式", "manual", 40, [], [
        *[action(device_id, "power", False) for device_id in (
            main, lamp, ac, "dev-lamp-bedroom-01", "dev-ac-bedroom-01", "dev-lamp-study-01",
        )],
        action("dev-curtain-living-01", "open_percent", 0),
    ])
    rule(3, "睡眠模式", "manual", 20, [], [
        action(main, "power", False), action(lamp, "brightness", 20),
        action(lamp, "power", False), action("dev-curtain-living-01", "open_percent", 0),
    ])
    rule(4, "有人且低光补光", "environment", 10, [
        condition("occupancy", "eq", True), condition("illuminance", "lt", 80),
    ], [action(lamp, "power", True)])
    rule(5, "高湿除湿", "environment", 20, [
        condition("humidity", "gt", 75),
    ], [action(ac, "mode", "dry"), action(ac, "power", True)])
    rule(6, "无人关闭照明与空调", "environment", 30, [
        condition("occupancy", "eq", False),
    ], [action(device_id, "power", False) for device_id in (main, lamp, ac)])


def reset_demo(repo: Repository, preset: str, *, invalidate: bool = True) -> None:
    if invalidate:
        repo.invalidate_stream()
    # Accounts, sessions and audit logs belong to the household, independently of its demo preset.
    for table in (
        "command_log", "state_log", "env_sample", "env_log", "scene_run", "scene_rule",
        "robot_task", "device_instance", "furniture_instance", "room", "floor_plan",
        "capability_spec", "device_type", "demo_context",
    ):
        repo.delete(table)
    defaults = seed_types(repo)
    sensors = {}
    if preset == "full":
        now = datetime.now(UTC)
        seed_floorplan(repo, defaults, timestamp(now))
        seed_rules(repo)
        for key, metric, value, unit in [
            ("temp", "temperature", 31.5, "°C"), ("humidity", "humidity", 74, "%RH"),
            ("lux", "illuminance", 100, "lx"), ("presence", "occupancy", True, None),
        ]:
            sensor_id = f"sensor-{key}-living-01"
            sensors[sensor_id] = {"room_id": 101, "metric": metric, "value": value,
                                  "unit": unit, "offline": False}
        for offset in range(11, -1, -1):
            at = timestamp(now - timedelta(minutes=5 * offset))
            for device_id, capability, value in [
                ("dev-lamp-living-01", "brightness", 60 - 2 * (offset % 5)),
                ("dev-lamp-living-01", "color_temp", 4000 - 40 * (offset % 5)),
                ("dev-ac-living-01", "target_temp", 26 + offset % 2),
            ]:
                repo.add("state_log", device_id=device_id, capability=capability, value=value, sampled_at=at)
            for sensor_id, sensor in sensors.items():
                value = sensor["value"]
                if sensor["metric"] == "temperature":
                    value = round(value - 0.15 * offset, 2)
                if sensor["metric"] == "illuminance":
                    value += 2 * offset
                repo.add("env_sample", sensor_id=sensor_id, room_id=101, metric=sensor["metric"],
                         value=value, unit=sensor["unit"], quality="valid", sampled_at=at)
    repo.add("demo_context", id=1, preset=preset, season="summer", outdoor_temp=35, sensors=sensors)
