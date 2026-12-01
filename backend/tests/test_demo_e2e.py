import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from time import monotonic, sleep

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from backend.app.main import create_app

LAMP = "dev-lamp-living-01"
MAIN_LAMP = "dev-lamp-living-main-01"
BEDROOM_LAMP = "dev-lamp-bedroom-01"
AC = "dev-ac-living-01"
ROBOT = "/api/robots/dev-robot-01"
CONTRACTS = Path(__file__).resolve().parents[2] / "docs" / "contracts"


def example(filename):
    return json.loads((CONTRACTS / filename).read_text(encoding="utf-8"))


def expect(response, status=200):
    assert response.status_code == status, response.text
    return response.json()


def error(response, status, code):
    assert expect(response, status)["error"]["code"] == code


def wait_for(check, *, timeout=5):
    deadline = monotonic() + timeout
    while monotonic() < deadline:
        result = check()
        if result:
            return result
        sleep(0.025)
    pytest.fail("后台用例未在时限内达到预期状态")


def command(client, device_id, capability, value, request_id):
    return client.post(f"/api/devices/{device_id}/commands", json={
        "requestId": request_id, "deviceId": device_id, "capability": capability, "value": value,
    })


def result(client, request_id):
    def completed():
        reply = expect(client.get(f"/api/commands/{request_id}"))
        return reply if reply["status"] != "accepted" else None
    return wait_for(completed)


def state(client, device_id):
    snapshot = expect(client.get("/api/state/snapshot"))
    return next(device for device in snapshot["devices"] if device["deviceId"] == device_id)


def new_plan(client, revision=1, target_room=None):
    return client.post(f"{ROBOT}/plan", json={
        "floorPlanId": 1, "plan_revision": revision, "targetRoomId": target_room,
    })


@pytest.fixture
def database_url(tmp_path):
    return f"sqlite:///{(tmp_path / 'demo.sqlite3').as_posix()}"


@pytest.fixture
def client(database_url):
    with TestClient(create_app(database_url)) as connection:
        yield connection


def test_lamp_command_http_ws_snapshot_and_replay(client):
    cmd_example = example("02-command-result.json")["successExample"]
    stream_example = example("03-state-ws-event.json")
    cursor = expect(client.get("/api/state/snapshot"))["seq"]
    assert set(expect(client.get("/api/state/snapshot"))) == set(stream_example["successExample"]["response"])
    assert state(client, LAMP)["current_state"]["power"] is False
    events = []
    with client.websocket_connect(f"/ws/state?afterSeq={cursor}") as socket:
        accepted = expect(client.post(cmd_example["path"], json=cmd_example["request"]), 202)
        assert set(accepted) == set(cmd_example["response"])
        for _ in range(20):
            frame = socket.receive_json()
            assert frame["seq"] == cursor + len(events) + 1
            assert set(frame) == set(stream_example["eventExamples"][0])
            events.append(frame)
            if frame["type"] == "command_result":
                break
    lamp_frame, result_frame = [item for item in events if item["entityId"] == LAMP]
    assert lamp_frame["type"] == "device_state"
    assert lamp_frame["payload"] == state(client, LAMP)
    assert lamp_frame["payload"]["current_state"]["power"] is True
    assert lamp_frame["payload"]["manual_override_until"] > lamp_frame["ts"]
    expected_result = {**cmd_example["terminalResult"], "finishedAt": result_frame["ts"]}
    request_id = cmd_example["request"]["requestId"]
    assert result_frame["payload"] == result(client, request_id) == expected_result
    assert expect(client.post(cmd_example["path"], json=cmd_example["request"]), 202) == accepted
    with client.websocket_connect(f"/ws/state?afterSeq={cursor}") as socket:
        assert [socket.receive_json() for _ in events] == events
    samples = expect(client.get(f"/api/devices/{LAMP}/state-logs", params={"capability": "power"}))
    assert [sample["value"] for sample in samples] == [True]


def test_concurrent_idempotency_and_capability_validation(client):
    with ThreadPoolExecutor(max_workers=4) as pool:
        responses = list(pool.map(lambda _: command(client, LAMP, "brightness", 70, "same-id"), range(4)))
    acknowledgements = [expect(response, 202) for response in responses]
    assert all(ack == acknowledgements[0] for ack in acknowledgements)
    error(command(client, LAMP, "brightness", 101, "same-id"), 409, "REQUEST_ID_CONFLICT")
    error(command(client, LAMP, "brightness", {"percent": 70}, "same-id"), 409, "REQUEST_ID_CONFLICT")
    error(command(client, LAMP, "brightness", True, "bad-boolean"), 422, "INVALID_CAPABILITY_VALUE")
    error(command(client, LAMP, "brightness", None, "bad-null"), 422, "INVALID_CAPABILITY_VALUE")
    error(command(client, LAMP, "brightness", 101, "bad-range"), 422, "INVALID_CAPABILITY_VALUE")
    assert result(client, "same-id")["status"] == "success"
    samples = expect(client.get(f"/api/devices/{LAMP}/state-logs", params={"capability": "brightness"}))
    assert len(samples) == 13
    assert samples[-1]["value"] == 70


def test_configuration_only_humidifier_control(client):
    template = {
        "type_code": "humidifier", "display_name": "加湿器", "category": "appliance",
        "default_w_cm": 30, "default_h_cm": 25,
        "capabilities": [
            {"cap_key": "power", "data_type": "boolean", "default_value": False},
            {"cap_key": "mist_percent", "data_type": "integer", "default_value": 30,
             "range_or_enum": {"min": 0, "max": 100, "step": 5}, "unit": "%"},
        ],
    }
    broken = {**template, "capabilities": [{**template["capabilities"][1], "default_value": 32}]}
    error(client.post("/api/furniture-types", json=broken), 422, "INVALID_CAPABILITY_SPEC")
    expect(client.post("/api/furniture-types", json=template), 201)
    placement = {
        "roomId": 101, "type_code": "humidifier", "name": "客厅加湿器",
        "x_cm": 205, "y_cm": 120, "w_cm": 30, "h_cm": 25, "plan_revision": 1, "blocks_robot": True,
    }
    item = expect(client.post("/api/furniture", json=placement), 201)
    device = expect(client.post("/api/devices", json={
        "deviceId": "dev-humidifier-01", "type_code": "humidifier", "name": item["name"], "furnitureId": item["id"],
    }), 201)
    assert device["current_state"] == {"power": False, "mist_percent": 30}
    error(command(client, device["deviceId"], "mist_percent", 61, "bad-mist"), 422, "INVALID_CAPABILITY_VALUE")
    expect(command(client, device["deviceId"], "mist_percent", 65, "set-mist"), 202)
    assert result(client, "set-mist")["status"] == "success"
    assert state(client, device["deviceId"])["current_state"]["mist_percent"] == 65
    assert expect(client.get(f"/api/furniture/{item['id']}"))["deviceId"] == device["deviceId"]


def test_fault_receipts_timeout_retry_and_override(client):
    path = f"/api/devices/{LAMP}"
    device = expect(client.get(path))
    placement = {"name": device["name"], "furnitureId": device["furnitureId"]}
    for fault, status, expected_error in [
        ("offline", "failed", "DEVICE_OFFLINE"), ("timeout", "timeout", "COMMAND_TIMEOUT"),
    ]:
        expect(client.put(path, json={**placement, "fault": fault}))
        expect(command(client, LAMP, "power", True, f"fault-{fault}"), 202)
        terminal = result(client, f"fault-{fault}")
        assert terminal["status"] == status
        assert terminal["error"]["code"] == expected_error
        assert state(client, LAMP)["manual_override_until"] is None
        assert state(client, LAMP)["current_state"]["power"] is False
    expect(client.put(path, json={**placement, "fault": "timeout_once"}))
    expect(command(client, LAMP, "power", True, "retry"), 202)
    assert result(client, "retry")["status"] == "success"
    assert state(client, LAMP)["manual_override_until"]
    assert len(expect(client.get(f"{path}/state-logs", params={"capability": "power"}))) == 1
    assert expect(client.delete(f"{path}/manual-override"))["manual_override_until"] is None


def test_full_blank_reset_geometry_and_atomic_furniture_import(client):
    served = expect(client.get("/api/floorplans/1"))
    shape = example("01-floorplan-snapshot.json")["successExample"]["response"]
    assert set(served) == set(shape)
    assert served["name"] == "三口之家 110㎡ 演示户型"
    assert [room["id"] for room in served["rooms"]] == [101, 102, 103]
    cursor = expect(client.get("/api/state/snapshot"))["seq"]
    assert expect(client.post("/api/demo/reset", json={"preset": "blank"})) == {"preset": "blank"}
    assert expect(client.get("/api/floorplans")) == []
    assert expect(client.get("/api/furniture-types"))
    assert expect(client.get("/api/state/snapshot")) == {
        "seq": cursor + 1, "devices": [], "envSamples": [], "robotTracks": [],
    }
    with pytest.raises(WebSocketDisconnect) as closed:
        with client.websocket_connect(f"/ws/state?afterSeq={cursor}") as socket:
            socket.receive_json()
    assert (closed.value.code, closed.value.reason) == (4409, "SNAPSHOT_REQUIRED")
    create = {key: value for key, value in shape.items() if key not in {"id", "plan_revision"}}
    create["rooms"] = [{**room, "id": -room["id"]} for room in shape["rooms"]]
    create["furniture"] = [{**shape["furniture"][0], "id": -1, "roomId": -101, "deviceId": None}]
    plan = expect(client.post("/api/floorplans", json=create), 201)
    assert plan["plan_revision"] == 1 and plan["furniture"][0]["id"] > 0
    plan_path = f"/api/floorplans/{plan['id']}"
    assert expect(client.get(plan_path)) == plan
    exported = expect(client.get("/api/furniture/export", params={"floorPlanId": plan["id"]}))
    broken = {**exported, "furniture": [*exported["furniture"], {**exported["furniture"][0], "x_cm": -1}]}
    error(client.post("/api/furniture/import", json=broken), 422, "INVALID_GEOMETRY")
    assert expect(client.get(plan_path)) == plan
    imported = expect(client.post("/api/furniture/import", json=exported), 201)
    assert imported["plan_revision"] == 2 and len(imported["furniture"]) == 2
    mismatch = expect(client.put(plan_path, json=plan), 409)["error"]
    assert mismatch["code"] == "PLAN_REVISION_MISMATCH"
    assert mismatch["details"] == {"submittedRevision": 1, "currentRevision": 2}
    item_path = f"/api/furniture/{imported['furniture'][-1]['id']}"
    updated = expect(client.put(item_path, json={**exported["furniture"][0], "x_cm": 50, "plan_revision": 2}))
    assert updated["x_cm"] == 50 and updated["plan_revision"] == 3
    assert expect(client.delete(item_path, params={"plan_revision": 3}))["plan_revision"] == 4
    expect(client.post("/api/demo/reset", json={"preset": "full"}))
    assert len(expect(client.get("/api/devices"))) == 8


def test_guest_login_visibility_and_forbidden_actions(client):
    floor = expect(client.get("/api/floorplans/1"))
    session = expect(client.post("/api/auth/login", json={"role": "guest"}))
    assert session["role"] == "guest" and session["token"]
    assert [room["id"] for room in expect(client.get("/api/floorplans/1"))["rooms"]] == [101]
    assert BEDROOM_LAMP not in [device["deviceId"] for device in expect(client.get("/api/state/snapshot"))["devices"]]
    error(client.put("/api/floorplans/1", json=floor), 403, "FORBIDDEN")
    error(command(client, BEDROOM_LAMP, "power", True, "guest-bedroom"), 403, "FORBIDDEN")
    error(command(client, AC, "power", True, "guest-ac"), 403, "FORBIDDEN")
    expect(command(client, LAMP, "power", True, "guest-light"), 202)
    assert result(client, "guest-light")["status"] == "success"
    assert client.post("/api/auth/logout").status_code == 204
    assert len(expect(client.get("/api/rooms"))) == 3
    error(client.get("/api/rooms", headers={"Authorization": f"Bearer {session['token']}"}), 401, "UNAUTHORIZED")
    assert len(expect(client.get("/api/rooms", headers={"X-Demo-Role": "guest"}))) == 1


def change_sensor(client, sensor_id, **changes):
    return expect(client.post("/api/demo/env-context", json={"sensor": {"sensorId": sensor_id, **changes}}))


def run_scene(client, scene_id=1):
    return expect(client.post(f"/api/scenes/{scene_id}/runs"), 202)["runId"]


def wait_scene(client, run_id, action_index=None):
    def finished():
        run = expect(client.get(f"/api/scene-runs/{run_id}"))
        if action_index is not None:
            action = run["actions"][action_index]
            return action if action["status"] not in ("pending", "accepted") else None
        return run if run["status"] != "running" else None
    return wait_for(finished)


def test_f5_summer_comfort_hysteresis_and_default_delayed_action(client):
    scene = expect(client.get("/api/scenes/1"))
    assert scene["actions_config"][1]["delay_ms"] == 3000
    expect(client.post("/api/demo/env-context", json={"season": "summer", "outdoor_temp": 35}))
    run = run_scene(client)
    comfort = wait_scene(client, run, 0)
    assert comfort["inputs"]["target_temp"] == 25
    assert comfort["inputs"]["humidityCorrection"] == -1
    assert "夏季制冷" in comfort["reason"] and "1℃ 滞回" in comfort["reason"]
    assert state(client, AC)["current_state"]["mode"] == "cool"
    assert state(client, MAIN_LAMP)["current_state"]["power"] is False
    assert wait_scene(client, run)["status"] == "success"
    assert state(client, MAIN_LAMP)["current_state"]["power"] is True
    scene["actions_config"] = scene["actions_config"][:1]
    expect(client.put("/api/scenes/1", json=scene))
    change_sensor(client, "sensor-temp-living-01", value=26)
    keep = wait_scene(client, run_scene(client), 0)
    assert keep["inputs"]["target_temp"] == 26
    assert "维持上次开启状态" in keep["reason"]
    change_sensor(client, "sensor-temp-living-01", value=24)
    standby = wait_scene(client, run_scene(client), 0)
    assert "待机阈值" in standby["reason"] and state(client, AC)["current_state"]["power"] is False


def test_f5_winter_hysteresis_spring_advice_and_stale_inputs(client):
    scene = expect(client.get("/api/scenes/1"))
    scene["actions_config"] = scene["actions_config"][:1]
    expect(client.put("/api/scenes/1", json=scene))
    expect(client.post("/api/demo/env-context", json={"season": "winter", "outdoor_temp": 8}))
    change_sensor(client, "sensor-temp-living-01", value=18)
    heating = wait_scene(client, run_scene(client), 0)
    assert heating["inputs"]["power"] is True and heating["inputs"]["target_temp"] == 20
    assert "冬季制热" in heating["reason"]
    change_sensor(client, "sensor-temp-living-01", value=20)
    assert "维持上次开启状态" in wait_scene(client, run_scene(client), 0)["reason"]
    change_sensor(client, "sensor-temp-living-01", value=23)
    assert wait_scene(client, run_scene(client), 0)["inputs"]["power"] is False
    change_sensor(client, "sensor-temp-living-01", offline=True)
    assert "已过期" in wait_scene(client, run_scene(client), 0)["reason"]
    expect(client.post("/api/demo/env-context", json={"season": "spring_autumn"}))
    assert "自然通风" in wait_scene(client, run_scene(client), 0)["reason"]


def test_f5_delayed_action_rechecks_manual_override_and_rule_revision(client):
    scene = expect(client.get("/api/scenes/1"))
    scene["actions_config"] = [{**scene["actions_config"][1], "delay_ms": 350}]
    scene = expect(client.put("/api/scenes/1", json=scene))
    first = run_scene(client)
    expect(command(client, MAIN_LAMP, "power", False, "manual-wins"), 202)
    assert result(client, "manual-wins")["status"] == "success"
    action = wait_scene(client, first, 0)
    assert action["status"] == "skipped" and "手动接管" in action["reason"]
    expect(client.delete(f"/api/devices/{MAIN_LAMP}/manual-override"))
    second = run_scene(client)
    expect(client.put("/api/scenes/1", json={**scene, "enabled": False}))
    action = wait_scene(client, second, 0)
    assert action["status"] == "skipped" and "修订" in action["reason"]
    assert state(client, MAIN_LAMP)["current_state"]["power"] is False


def test_e1_live_threshold_manual_takeover_stale_and_safety(client):
    lamp_rule = expect(client.get("/api/env/rules/4"))
    samples = expect(client.get("/api/env/latest"))["envSamples"]
    assert next(sample for sample in samples if sample["metric"] == "illuminance")["value"] == 100
    assert state(client, LAMP)["current_state"]["power"] is False
    lamp_rule["condition_config"][1]["value"] = 120
    expect(client.put("/api/env/rules/4", json=lamp_rule))
    wait_for(lambda: state(client, LAMP)["current_state"]["power"])
    expect(command(client, LAMP, "power", False, "take-over-light"), 202)
    assert result(client, "take-over-light")["status"] == "success"

    def logs(rule_id=4):
        return expect(client.get("/api/env/logs", params={"ruleId": rule_id}))

    wait_for(lambda: any("手动接管" in item["reason"] for item in logs()[0]["actions"]))
    assert state(client, LAMP)["current_state"]["power"] is False
    change_sensor(client, "sensor-lux-living-01", offline=True)
    assert logs()[0]["status"] == "stale"
    expect(client.delete(f"/api/devices/{LAMP}/manual-override"))
    assert state(client, LAMP)["current_state"]["power"] is False
    change_sensor(client, "sensor-lux-living-01", offline=False)
    wait_for(lambda: state(client, LAMP)["current_state"]["power"])
    expect(command(client, LAMP, "power", False, "manual-before-safety"), 202)
    assert result(client, "manual-before-safety")["status"] == "success"
    lamp_rule = expect(client.get("/api/env/rules/4"))
    expect(client.put("/api/env/rules/4", json={**lamp_rule, "source": "safety"}))
    wait_for(lambda: state(client, LAMP)["current_state"]["power"])
    error(command(client, LAMP, "power", False, "safety-conflict"), 409, "SAFETY_PROTECTED")


def test_e1_scene_priority_and_same_priority_rule_order(client):
    lead = expect(client.get("/api/env/rules/4"))
    lead["condition_config"][1]["value"] = 120
    lead["actions_config"] = [{"deviceId": MAIN_LAMP, "capability": "power", "value": False}]
    scene = {
        "name": "照明场景", "roomId": 101,
        "actions_config": [
            {"deviceId": MAIN_LAMP, "capability": "power", "value": True},
            {"deviceId": LAMP, "capability": "brightness", "value": 70, "delay_ms": 750},
        ],
    }
    configured_scene = expect(client.post("/api/scenes", json=scene), 201)
    run = run_scene(client, configured_scene["id"])
    wait_for(lambda: state(client, MAIN_LAMP)["current_state"]["power"])
    expect(client.put("/api/env/rules/4", json=lead))
    rival = expect(client.post("/api/env/rules", json={
        **{key: value for key, value in lead.items() if key not in {"id", "revision", "trigger_type"}},
        "name": "同优先级补光",
        "actions_config": [{"deviceId": MAIN_LAMP, "capability": "power", "value": True}],
    }), 201)
    expect(client.post("/api/demo/env-context", json={}))
    lead_log = expect(client.get("/api/env/logs", params={"ruleId": 4}))[0]
    assert "一键场景" in lead_log["actions"][0]["reason"]
    rival_log = expect(client.get("/api/env/logs", params={"ruleId": rival["id"]}))[0]
    assert "优先规则 #4" in rival_log["actions"][0]["reason"]
    assert wait_scene(client, run)["status"] == "success"
    wait_for(lambda: state(client, MAIN_LAMP)["current_state"]["power"] is False)


def validate_routes(plan):
    grid = plan["grid"]
    blocked = {frozenset((tuple(edge["from"]), tuple(edge["to"]))) for edge in grid["blockedEdges"]}
    for route in (plan["coveragePath"], plan["returnPath"]):
        assert all(grid["occupancy"][row][col] == 0 for row, col in route)
        for first, second in zip(route, route[1:]):
            assert sum(abs(a - b) for a, b in zip(first, second)) == 1
            assert frozenset((tuple(first), tuple(second))) not in blocked
    assert plan["coveragePath"][0] == plan["returnPath"][-1] == plan["dockCell"]
    assert plan["coveragePath"][-1] == plan["returnPath"][0]
    assert len({tuple(cell) for cell in plan["coveragePath"]}) == plan["reachableTargetCellCount"]


def test_e2_open_closed_doors_path_contract_and_active_map_lock(client):
    opened = expect(new_plan(client), 201)
    requested = example("04-robot-plan-pose.json")["successExample"]
    assert set(opened) == set(requested["response"])
    assert opened["grid"]["blockedEdges"]
    validate_routes(opened)
    plan = expect(client.get("/api/floorplans/1"))
    for opening in plan["openings"]:
        opening["is_open"] = False
    changed = expect(client.put("/api/floorplans/1", json=plan))
    assert changed["plan_revision"] == 2
    closed = expect(new_plan(client, 2), 201)
    validate_routes(closed)
    assert opened["reachableTargetCellCount"] - closed["reachableTargetCellCount"] >= 100
    error(new_plan(client, 2, 103), 422, "NO_REACHABLE_TARGET")
    error(client.post(f"{ROBOT}/tasks", json={"taskId": opened["taskId"], "plan_revision": 1}),
          409, "PLAN_REVISION_MISMATCH")
    start = expect(client.post(f"{ROBOT}/tasks", json={"taskId": closed["taskId"], "plan_revision": 2}), 202)
    assert set(start) == set(requested["startExample"]["response"])
    trace = expect(client.get(f"{ROBOT}/trajectory", params={"taskId": closed["taskId"]}))
    assert set(trace["pose"]) == set(requested["pose"])
    assert trace["pose"]["state"] == "cleaning" and trace["pose"]["plan_revision"] == 2
    error(client.put("/api/floorplans/1", json=changed), 409, "PLAN_LOCKED")
    error(client.delete("/api/furniture/209", params={"plan_revision": 2}), 409, "PLAN_LOCKED")
    assert expect(client.post(f"{ROBOT}/stop"))["pose"]["state"] == "completed"
    assert expect(client.put("/api/floorplans/1", json=changed))["plan_revision"] == 3


def test_e2_low_battery_returns_charges_and_unlocks(database_url):
    with TestClient(create_app(database_url, low_battery=100)) as client:
        plan = expect(new_plan(client), 201)
        cursor = expect(client.get("/api/state/snapshot"))["seq"]
        seen = []
        with client.websocket_connect(f"/ws/state?afterSeq={cursor}") as socket:
            expect(client.post(f"{ROBOT}/tasks", json={"taskId": plan["taskId"], "plan_revision": 1}), 202)
            for _ in range(36):
                frame = socket.receive_json()
                if frame["type"] == "robot_pose":
                    seen.append(frame["payload"])
                    if seen[-1]["state"] == "charging":
                        floor = expect(client.get("/api/floorplans/1"))
                        error(client.put("/api/floorplans/1", json=floor), 409, "PLAN_LOCKED")
                    if seen[-1]["state"] == "completed":
                        break
        assert [pose["stepIndex"] for pose in seen] == list(range(len(seen)))
        assert list(dict.fromkeys(pose["state"] for pose in seen)) == ["cleaning", "returning", "charging", "completed"]
        track = expect(client.get(f"{ROBOT}/trajectory"))
        assert track["pose"]["battery"] == 100 and track["trace"][-1] == [60, 60]
        assert 0 < len(track["cleanedCells"]) < plan["reachableTargetCellCount"]
        assert expect(client.get("/api/state/snapshot"))["robotTracks"] == [track]
        assert expect(client.put("/api/floorplans/1", json=floor))["plan_revision"] == 2


def test_e2_complete_coverage_then_manual_recall(client):
    expect(client.post("/api/demo/reset", json={"preset": "blank"}))
    plan = expect(client.post("/api/floorplans", json={
        "name": "小户型全覆盖", "width_cm": 120, "height_cm": 80,
        "rooms": [{"id": -1, "name": "客厅", "polygon": [
            {"x_cm": 0, "y_cm": 0}, {"x_cm": 120, "y_cm": 0},
            {"x_cm": 120, "y_cm": 80}, {"x_cm": 0, "y_cm": 80},
        ]}],
        "dock": {"id": "dock-qa", "x_cm": 20, "y_cm": 20},
    }), 201)
    robot_id = "dev-robot-01"
    expect(client.post("/api/devices", json={
        "deviceId": robot_id, "type_code": "robot", "name": "扫地机器人", "roomId": plan["rooms"][0]["id"],
    }), 201)

    def start():
        route = expect(client.post(f"{ROBOT}/plan", json={
            "floorPlanId": plan["id"], "plan_revision": 1, "targetRoomId": plan["rooms"][0]["id"],
        }), 201)
        expect(client.post(f"{ROBOT}/tasks", json={"taskId": route["taskId"], "plan_revision": 1}), 202)
        return route

    def latest_track():
        return expect(client.get(f"{ROBOT}/trajectory"))

    task = start()
    validate_routes(task)
    wait_for(lambda: latest_track()["pose"]["state"] == "completed")
    track = latest_track()
    assert task["reachableTargetCellCount"] == len(track["cleanedCells"]) == 6
    assert track["trace"][0] == track["trace"][-1] == [20, 20]
    start()
    wait_for(lambda: latest_track()["pose"]["stepIndex"] >= 1)
    recalled = expect(client.post(f"{ROBOT}/return"), 202)
    assert recalled["pose"]["state"] == "returning"
    wait_for(lambda: latest_track()["pose"]["state"] == "completed")
    assert latest_track()["trace"][-1] == [20, 20]
    assert len(latest_track()["cleanedCells"]) < 6


def test_stream_retention_and_interrupted_work_recovery(database_url):
    with TestClient(create_app(database_url, event_limit=4)) as client:
        device = expect(client.get(f"/api/devices/{LAMP}"))
        expect(client.put(f"/api/devices/{LAMP}", json={
            "name": device["name"], "furnitureId": device["furnitureId"], "fault": "timeout",
        }))
        with pytest.raises(WebSocketDisconnect) as expired:
            with client.websocket_connect("/ws/state?afterSeq=0") as socket:
                socket.receive_json()
        assert (expired.value.code, expired.value.reason) == (4409, "SNAPSHOT_REQUIRED")
        plan = expect(new_plan(client), 201)
        expect(client.post(f"{ROBOT}/tasks", json={"taskId": plan["taskId"], "plan_revision": 1}), 202)
        expect(command(client, LAMP, "power", True, "pending-before-restart"), 202)
        assert expect(client.get("/api/commands/pending-before-restart"))["status"] == "accepted"
        cursor = expect(client.get("/api/state/snapshot"))["seq"]
    with TestClient(create_app(database_url)) as client:
        assert result(client, "pending-before-restart")["status"] == "timeout"
        assert expect(client.get(f"{ROBOT}/trajectory"))["pose"]["state"] == "failed"
        snapshot = expect(client.get("/api/state/snapshot"))
        assert snapshot["seq"] > cursor
        floor = expect(client.get("/api/floorplans/1"))
        assert expect(client.put("/api/floorplans/1", json=floor))["plan_revision"] == 2
        with pytest.raises(WebSocketDisconnect) as future:
            with client.websocket_connect(f"/ws/state?afterSeq={snapshot['seq'] + 10_000}") as socket:
                socket.receive_json()
        assert future.value.code == 4409
