import json
import os
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from hashlib import sha256
from pathlib import Path
from time import monotonic, sleep
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from starlette.websockets import WebSocketDisconnect

from backend.app.main import create_app
from backend.app.strategy import permissions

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


def login(client, username="admin"):
    return expect(client.post("/api/auth/login", json={"username": username, "password": f"{username}123"}))


def bearer(session):
    return {"Authorization": f"Bearer {session['token']}"}


@pytest.fixture
def database_url(tmp_path):
    server = os.getenv("HOMEWRIGHT_TEST_MYSQL_URL")
    if not server:
        yield f"sqlite:///{(tmp_path / 'demo.sqlite3').as_posix()}"
        return

    url = make_url(server)
    if url.drivername != "mysql+pymysql" or url.database:
        pytest.fail("HOMEWRIGHT_TEST_MYSQL_URL 必须使用 mysql+pymysql 且不能指定已有数据库")
    name = f"homewright_test_{uuid4().hex}"
    admin = create_engine(url)
    try:
        with admin.connect() as conn:
            conn.exec_driver_sql(f"CREATE DATABASE {name} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin")
            try:
                conn.exec_driver_sql(f"USE {name}")
                schema = CONTRACTS.parents[1] / "sql" / "schema.sql"
                for statement in schema.read_text(encoding="utf-8").split(";"):
                    if statement.strip():
                        conn.exec_driver_sql(statement)
                conn.commit()
                yield url.set(database=name).render_as_string(hide_password=False)
            finally:
                conn.exec_driver_sql(f"DROP DATABASE {name}")
    finally:
        admin.dispose()


@pytest.fixture
def client(database_url):
    with TestClient(create_app(database_url)) as connection:
        login(connection)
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
    assert client.delete(f"/api/devices/{device['deviceId']}").status_code == 204
    logs = expect(client.get("/api/logs", params={"category": "device"}))
    actions = {(log["action"], log["target"]) for log in logs}
    assert ("device_type_write", template["type_code"]) in actions
    assert ("device_create", device["deviceId"]) in actions
    assert ("device_delete", device["deviceId"]) in actions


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
    assert served["name"] == "三口之家 68㎡ 演示户型"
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
    assert imported["plan_revision"] == 1 and len(imported["furniture"]) == 1
    fresh = {**exported["furniture"][0], "name": "新增茶几", "type_code": "table",
             "x_cm": 75, "y_cm": 90, "w_cm": 30, "h_cm": 30}
    imported = expect(client.post("/api/furniture/import", json={**exported, "furniture": [fresh]}), 201)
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


def test_blank_room_editor_atomic_binding_and_detach(client):
    expect(client.post("/api/demo/reset", json={"preset": "blank"}))
    polygon = [{"x_cm": x, "y_cm": y} for x, y in [(0, 0), (800, 0), (800, 560), (0, 560)]]
    body = {"name": "新建空白演练户型", "width_cm": 800, "height_cm": 560,
            "rooms": [{"id": 1, "name": "新建客厅", "polygon": polygon}]}
    error(client.post("/api/floorplans", json=body), 422, "INVALID_GEOMETRY")
    body["rooms"][0]["id"] = -1
    plan = expect(client.post("/api/floorplans", json=body), 201)
    path = f"/api/floorplans/{plan['id']}"
    room_id = plan["rooms"][0]["id"]
    assert room_id > 0
    lamp = {"id": -1, "roomId": room_id, "type_code": "lamp", "name": "新灯",
            "x_cm": 120, "y_cm": 120, "w_cm": 24, "h_cm": 24}
    draft = {**plan, "furniture": [lamp, {**lamp, "id": -2, "x_cm": 250}],
             "newDevices": [{"furnitureId": -1, "deviceId": "desk-lamp"},
                            {"furnitureId": -2, "deviceId": "desk-lamp"}]}
    before = expect(client.get("/api/state/snapshot"))
    error(client.put(path, json=draft), 409, "DEVICE_EXISTS")
    assert expect(client.get(path)) == plan
    assert expect(client.get("/api/state/snapshot")) == before
    draft["newDevices"][1]["deviceId"] = "desk-lamp-2"
    saved = expect(client.put(path, json=draft))
    assert saved["plan_revision"] == 2
    assert [item["deviceId"] for item in saved["furniture"]] == ["desk-lamp", "desk-lamp-2"]
    error(client.put(path, json=draft), 409, "PLAN_REVISION_MISMATCH")
    expect(command(client, "desk-lamp", "power", True, "draft-on"), 202)
    assert result(client, "draft-on")["status"] == "success"
    removed = {**saved, "furniture": saved["furniture"][1:]}
    error(client.put(path, json=removed), 422, "INVALID_GEOMETRY")
    assert expect(client.get(path)) == saved
    removed["detachDeviceIds"] = ["desk-lamp"]
    login(client, "member")
    error(client.put(path, json=removed), 403, "FORBIDDEN")
    login(client)
    assert expect(client.put(path, json=removed))["plan_revision"] == 3
    retained = expect(client.get("/api/devices/desk-lamp"))
    assert retained["furnitureId"] is None and retained["roomId"] == room_id
    assert retained["current_state"]["power"] is True
    assert expect(client.get("/api/devices/desk-lamp/state-logs"))[0]["value"] is True
    current = expect(client.get(path))
    restore = {**current, "furniture": [*current["furniture"], lamp],
               "newDevices": [{"furnitureId": -1, "deviceId": "desk-lamp-2", "reuse": True}]}
    error(client.put(path, json=restore), 422, "INVALID_BINDING")
    assert expect(client.get(path)) == current
    restore["newDevices"][0]["deviceId"] = "desk-lamp"
    restored = expect(client.put(path, json=restore))
    assert restored["furniture"][-1]["deviceId"] == "desk-lamp"
    assert expect(client.get("/api/devices/desk-lamp"))["current_state"]["power"] is True


def test_moving_bound_lamp_to_private_room_invalidates_public_view(client):
    plan = expect(client.get("/api/floorplans/1"))
    lamp = next(item for item in plan["furniture"] if item["deviceId"] == LAMP)
    lamp.update(roomId=102, x_cm=650, y_cm=70)
    cursor = expect(client.get("/api/state/snapshot"))["seq"]
    expect(client.put("/api/floorplans/1", json=plan))
    login(client, "guest")
    with pytest.raises(WebSocketDisconnect) as closed:
        with client.websocket_connect(f"/ws/state?afterSeq={cursor}") as socket:
            socket.receive_json()
    assert (closed.value.code, closed.value.reason) == (4409, "SNAPSHOT_REQUIRED")
    refreshed = expect(client.get("/api/state/snapshot"))
    assert all(device["deviceId"] != LAMP for device in refreshed["devices"])
    error(client.get(f"/api/devices/{LAMP}"), 403, "FORBIDDEN")


def test_socket_rejects_invalid_tab_session_even_with_admin_cookie(client):
    login(client)
    with pytest.raises(WebSocketDisconnect) as closed:
        with client.websocket_connect("/ws/state?afterSeq=0", subprotocols=["aurahome", "bearer.invalid"]) as socket:
            socket.receive_json()
    assert closed.value.code == 4401


def test_guest_stream_skips_private_events_and_keeps_public_updates(client):
    guest = login(client, "guest")
    admin = login(client)
    cursor = expect(client.get("/api/state/snapshot"))["seq"]
    protocols = ["aurahome", f"bearer.{guest['token']}"]
    with client.websocket_connect(f"/ws/state?afterSeq={cursor}", subprotocols=protocols) as socket:
        assert socket.accepted_subprotocol == "aurahome"
        for device_id in [BEDROOM_LAMP, LAMP]:
            request_id = f"admin-{device_id}"
            expect(client.post(f"/api/devices/{device_id}/commands", headers=bearer(admin), json={
                "requestId": request_id, "deviceId": device_id, "capability": "power", "value": True,
            }), 202)
            wait_for(lambda: expect(client.get(f"/api/commands/{request_id}", headers=bearer(admin)))["status"] == "success")
        expect(client.post(f"/api/devices/{LAMP}/commands", headers=bearer(guest), json={
            "requestId": "visible-result", "deviceId": LAMP, "capability": "brightness", "value": 80,
        }), 202)
        for _ in range(30):
            frame = socket.receive_json()
            assert frame["seq"] > cursor
            cursor = frame["seq"]
            assert frame["entityId"] != BEDROOM_LAMP
            if frame["type"] == "command_result":
                assert frame["payload"]["requestId"] == "visible-result"
                break
        else:
            pytest.fail("访客未能在同一连接收到自己的命令回执")


def test_guest_login_visibility_and_forbidden_actions(client):
    floor = expect(client.get("/api/floorplans/1"))
    session = login(client, "guest")
    spoof = {"X-Demo-Role": "admin"}
    assert session["role"] == "guest" and session["token"]
    guest_plan = expect(client.get("/api/floorplans/1"))
    assert [room["id"] for room in guest_plan["rooms"]] == [101]
    assert len(guest_plan["walls"]) == 4
    assert all(wall[edge]["x_cm"] <= 600 for wall in guest_plan["walls"] for edge in ("start", "end"))
    guest_openings = {opening["id"]: opening for opening in guest_plan["openings"]}
    assert guest_openings["door-study"]["wallId"] == guest_openings["door-bedroom"]["wallId"]
    assert (guest_openings["door-study"]["start_offset_cm"], guest_openings["door-study"]["end_offset_cm"]) == (460, 580)
    assert BEDROOM_LAMP not in [device["deviceId"] for device in expect(client.get("/api/state/snapshot"))["devices"]]
    error(client.put("/api/floorplans/1", json=floor, headers=spoof), 403, "FORBIDDEN")
    error(command(client, BEDROOM_LAMP, "power", True, "guest-bedroom"), 403, "FORBIDDEN")
    error(command(client, AC, "power", True, "guest-ac"), 403, "FORBIDDEN")
    expect(command(client, LAMP, "power", True, "guest-light"), 202)
    assert result(client, "guest-light")["status"] == "success"
    assert client.post("/api/auth/logout").status_code == 204
    error(client.get("/api/rooms", headers=bearer(session)), 401, "UNAUTHORIZED")
    error(client.get("/api/rooms", headers=spoof), 401, "UNAUTHORIZED")


def test_auth_required_lockout_and_current_user(client, monkeypatch):
    client.cookies.clear()
    error(client.get("/api/auth/me"), 401, "UNAUTHORIZED")
    error(client.get("/api/floorplans"), 401, "UNAUTHORIZED")
    error(client.get("/api/rooms?token=invalid", headers={"Authorization": "Bearer invalid"}), 401, "UNAUTHORIZED")
    with pytest.raises(WebSocketDisconnect) as closed:
        with client.websocket_connect("/ws/state?afterSeq=0") as socket:
            socket.receive_json()
    assert (closed.value.code, closed.value.reason) == (4401, "UNAUTHORIZED")

    now = monotonic()
    monkeypatch.setattr(permissions, "monotonic", lambda: now)
    for _ in range(5):
        error(client.post("/api/auth/login", json={"username": "member", "password": "wrong"}),
              401, "INVALID_CREDENTIALS")
    correct = {"username": "member", "password": "member123"}
    error(client.post("/api/auth/login", json=correct), 429, "TOO_MANY_REQUESTS")
    admin = login(client)
    warnings = expect(client.get("/api/logs", params={"category": "auth", "level": "warning", "q": "member"}))
    assert [log["status"] for log in warnings] == ["locked", *(["failed"] * 5)]

    now += 31
    member = login(client, "member")
    assert expect(client.get("/api/auth/me")) == {
        "authenticated": True, "role": "member", "expiresAt": member["expiresAt"],
        "user": {"username": "member", "displayName": "家庭成员", "role": "member"},
    }
    assert expect(client.get("/api/auth/me", headers=bearer(admin)))["role"] == "admin"
    error(client.get("/api/auth/me", headers={"Authorization": "Bearer invalid"}), 401, "UNAUTHORIZED")
    cursor = expect(client.get("/api/state/snapshot"))["seq"]
    client.cookies.clear()
    error(client.get("/api/auth/me", params={"token": member["token"]}), 401, "UNAUTHORIZED")
    with client.websocket_connect(f"/ws/state?afterSeq={cursor}&token={member['token']}") as socket:
        assert socket.receive_json()["seq"] == cursor + 1
        assert client.post("/api/auth/logout", headers=bearer(member)).status_code == 204
        after_logout = expect(client.get("/api/state/snapshot", headers=bearer(admin)))["seq"]
        with pytest.raises(WebSocketDisconnect) as revoked:
            while True:
                assert socket.receive_json()["seq"] <= after_logout
        assert (revoked.value.code, revoked.value.reason) == (4401, "UNAUTHORIZED")


def test_auth_persistence_and_sqlite_model_column_upgrade(tmp_path):
    database_url = f"sqlite:///{(tmp_path / 'demo.sqlite3').as_posix()}"
    with TestClient(create_app(database_url)) as client:
        session = login(client)
        expect(client.post("/api/demo/reset", json={"preset": "full"}))
        assert expect(client.get("/api/auth/me"))["user"] == session["user"]

    db_path = tmp_path / "demo.sqlite3"
    digest = sha256(session["token"].encode()).hexdigest()
    with sqlite3.connect(db_path) as connection:
        accounts = connection.execute("SELECT username, password_hash FROM user_account ORDER BY username").fetchall()
        assert [username for username, _ in accounts] == ["admin", "guest", "member"]
        assert len({encoded.split("$")[1] for _, encoded in accounts}) == 3
        for username, encoded in accounts:
            scheme, salt, password_hash = encoded.split("$")
            assert scheme == "scrypt" and (len(salt), len(password_hash)) == (32, 128)
            assert permissions.verify_password(f"{username}123", encoded)
        stored_hash, starts_at, expires_at = connection.execute(
            "SELECT token_hash, created_at, expires_at FROM user_session"
        ).fetchone()
        assert stored_hash == digest
        assert datetime.fromisoformat(expires_at) - datetime.fromisoformat(starts_at) == timedelta(hours=24)
        connection.execute("ALTER TABLE device_type DROP COLUMN model_url")

    headers = bearer(session)
    with TestClient(create_app(database_url)) as client:
        assert expect(client.get("/api/auth/me", headers=headers))["user"] == session["user"]
        assert {log["action"] for log in expect(client.get("/api/logs", headers=headers))} >= {"login", "demo_reset"}
        types = expect(client.get("/api/furniture-types", headers=headers))
        assert types and all(item["model_url"] is None for item in types)
        with sqlite3.connect(db_path) as connection:
            connection.execute("UPDATE user_session SET expires_at = ? WHERE token_hash = ?",
                               ("2000-01-01 00:00:00.000", digest))
        error(client.get("/api/auth/me", headers=headers), 401, "UNAUTHORIZED")


def test_room_create_validates_geometry_revision_and_robot_lock(client):
    plan = expect(client.post("/api/floorplans", json={"name": "测试户型", "width_cm": 300, "height_cm": 300}), 201)
    polygon = [{"x_cm": x, "y_cm": y} for x, y in [(10, 10), (100, 10), (100, 100), (10, 100)]]
    body = {"floorPlanId": plan["id"], "plan_revision": 1, "name": "测试书房", "polygon": polygon}
    error(client.post("/api/rooms", json={**body, "polygon": polygon[:2]}), 422, "INVALID_GEOMETRY")
    error(client.post("/api/rooms", json={**body, "polygon": [polygon[i] for i in (0, 2, 1, 3)]}),
          422, "INVALID_GEOMETRY")
    room = expect(client.post("/api/rooms", json=body), 201)
    assert room == {"id": room["id"], **body, "plan_revision": 2, "is_public": False}
    assert expect(client.get("/api/rooms", params={"floorPlanId": plan["id"]}))[0]["id"] == room["id"]
    error(client.post("/api/rooms", json=body), 409, "PLAN_REVISION_MISMATCH")
    error(client.post("/api/rooms", json={**body, "plan_revision": 2}), 422, "INVALID_GEOMETRY")
    assert expect(client.get(f"/api/floorplans/{plan['id']}"))["plan_revision"] == 2

    task = expect(new_plan(client), 201)
    expect(client.post(f"{ROBOT}/tasks", json={"taskId": task["taskId"], "plan_revision": 1}), 202)
    error(client.post("/api/rooms", json={**body, "floorPlanId": 1}), 409, "PLAN_LOCKED")

    admin = login(client)
    login(client, "member")
    error(client.post("/api/rooms", json=body), 403, "FORBIDDEN")
    login(client, "guest")
    assert expect(client.get("/api/rooms", params={"floorPlanId": plan["id"]})) == []
    public_polygon = [{**point, "x_cm": point["x_cm"] + 100} for point in polygon]
    public = expect(client.post("/api/rooms", headers=bearer(admin), json={
        **body, "plan_revision": 2, "polygon": public_polygon, "name": "公共房间", "is_public": True,
    }), 201)
    assert [item["id"] for item in expect(client.get("/api/rooms", params={"floorPlanId": plan["id"]}))] == [public["id"]]


def test_system_logs_filters_export_and_role_isolation(client):
    admin = login(client)
    lamp_path = f"/api/devices/{LAMP}"
    lamp = expect(client.get(lamp_path))
    expect(client.put(lamp_path, json={"name": lamp["name"], "furnitureId": lamp["furnitureId"], "fault": "offline"}))
    request_id = "Audit-Failed-Command"
    expect(command(client, LAMP, "power", True, request_id), 202)
    expect(command(client, LAMP, "power", True, request_id), 202)
    assert result(client, request_id)["status"] == "failed"
    submitted = expect(client.get("/api/logs", params={"category": "device", "q": request_id.lower()}))
    assert [(log["action"], log["status"], log["level"], log["target"], log["actor"], log["role"]) for log in submitted] == [
        ("device_command", "failed", "warning", LAMP, "user:admin", "admin"),
        ("device_command", "accepted", "info", LAMP, "user:admin", "admin"),
    ]
    assert expect(client.get("/api/logs", params={"q": request_id, "limit": 1})) == submitted[:1]
    assert expect(client.get("/api/logs", params={"q": "%"})) == []
    expect(client.delete(f"{lamp_path}/manual-override"))
    expect(client.post("/api/demo/reset", json={"preset": "blank"}))

    login(client, "guest")
    error(client.get("/api/logs"), 403, "FORBIDDEN")
    error(client.get("/api/logs/export"), 403, "FORBIDDEN")
    assert client.post("/api/auth/logout").status_code == 204
    login(client, "member")
    assert expect(client.get("/api/logs", params={"category": "auth"})) == []
    household = expect(client.get("/api/logs"))
    assert {"release_override", "device_command", "demo_reset"} <= {log["action"] for log in household}
    assert all(log["category"] != "auth" for log in household)
    error(client.get("/api/logs/export"), 403, "FORBIDDEN")

    all_logs = expect(client.get("/api/logs", headers=bearer(admin)))
    auth = [log for log in all_logs if log["category"] == "auth"]
    assert ("login", "user:member") in {(log["action"], log["actor"]) for log in auth}
    assert ("logout", "user:guest") in {(log["action"], log["actor"]) for log in auth}
    assert [log for log in all_logs if log["category"] != "auth"] == household
    export = expect(client.get("/api/logs/export", headers=bearer(admin)))
    assert export["exportedAt"].endswith("Z") and export["count"] == len(all_logs)
    assert export["logs"] == all_logs


def test_security_input_bounds_and_model_url(client):
    body = {"name": "测试户型", "width_cm": 100, "height_cm": 100}
    for fields in ({"width_cm": 100_000}, {"robot_grid_cm": 1}, {"rooms": [{}] * 201}):
        error(client.post("/api/floorplans", json={**body, **fields}), 422, "INVALID_GEOMETRY")
    floor = expect(client.get("/api/floorplans/1"))
    error(client.put("/api/floorplans/1", json={**floor, "edit_grid_cm": 201}), 422, "INVALID_GEOMETRY")
    error(client.post("/api/furniture/import", json={"floorPlanId": 1, "plan_revision": 1, "furniture": [{}] * 201}),
          422, "INVALID_GEOMETRY")
    error(client.post("/api/demo/env-context", json={"outdoor_temp": 61}), 422, "VALIDATION_ERROR")
    error(client.post("/api/scenes", json={"name": "延迟过长", "actions_config": [
        {"deviceId": LAMP, "capability": "power", "value": True, "delay_ms": 300_001},
    ]}), 422, "VALIDATION_ERROR")

    endpoint = "/api/furniture-types"
    template = {"type_code": "test-chair", "display_name": "测试椅", "category": "furniture",
                "default_w_cm": 40, "default_h_cm": 40}
    for url in ("javascript:alert(1)", "/models/../chair.glb", "/models/%2e%2e/chair.glb", "http://example.test/chair.glb"):
        error(client.post(endpoint, json={**template, "model_url": url}), 422, "VALIDATION_ERROR")
    created = expect(client.post(endpoint, json={**template, "model_url": "/models/chair.glb"}), 201)
    assert created["model_url"] == "/models/chair.glb"
    remote = "https://example.test/chair.gltf"
    updated = expect(client.put(f"{endpoint}/test-chair", json={**template, "model_url": remote}))
    assert updated["model_url"] == remote
    assert next(item for item in expect(client.get(endpoint)) if item["type_code"] == "test-chair") == updated


def test_unexpected_http_and_background_errors_are_isolated(database_url, monkeypatch, caplog):
    app = create_app(database_url)
    demo = app.state.demo
    due, sample, tick = demo.automation.due_scenes, demo.automation.sample_and_evaluate, demo.robots.tick
    calls = {"command_loop": 0, "environment_loop": 0, "robot_loop": 0}

    def fail_once(callback, worker, fail_on=1):
        def invoke():
            calls[worker] += 1
            if calls[worker] == fail_on:
                raise RuntimeError("内部测试异常")
            callback()
        return invoke

    def fail_request(_role):
        raise RuntimeError("内部测试异常")

    monkeypatch.setattr(demo.automation, "due_scenes", fail_once(due, "command_loop"))
    monkeypatch.setattr(demo.automation, "sample_and_evaluate", fail_once(sample, "environment_loop", fail_on=2))
    monkeypatch.setattr(demo.robots, "tick", fail_once(tick, "robot_loop"))
    monkeypatch.setattr(demo, "get_state_snapshot", fail_request)
    with TestClient(app, raise_server_exceptions=False) as client:
        login(client)
        assert expect(client.get("/api/state/snapshot"), 500) == {"error": {
            "code": "INTERNAL_ERROR", "message": "服务器内部错误，请稍后重试。", "details": {},
        }}
        expect(command(client, LAMP, "power", True, "worker-recovery"), 202)
        assert result(client, "worker-recovery")["status"] == "success"
        wait_for(lambda: calls["robot_loop"] >= 2 and calls["environment_loop"] >= 3)
        assert all(worker in caplog.text for worker in calls)
        assert expect(client.get("/api/health")) == {"status": "ok"}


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
    assert opened["grid"]["robotRadiusCm"] == 16
    validate_routes(opened)
    plan = expect(client.get("/api/floorplans/1"))
    for opening in plan["openings"]:
        opening["is_open"] = False
    changed = expect(client.put("/api/floorplans/1", json=plan))
    assert changed["plan_revision"] == 2
    closed = expect(new_plan(client, 2), 201)
    validate_routes(closed)
    # Check both rooms directly. Cell counts depend on robot dimensions and floor-standing props.
    assert opened["reachableTargetCellCount"] > closed["reachableTargetCellCount"]
    assert any(c >= 15 and r < 9 for r, c in opened["coveragePath"])
    assert any(c >= 15 and r >= 9 for r, c in opened["coveragePath"])
    assert all(c < 15 for r, c in closed["coveragePath"])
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
    assert expect(client.post(f"{ROBOT}/stop"))["pose"]["state"] == "cancelled"
    assert expect(client.put("/api/floorplans/1", json=changed))["plan_revision"] == 3


def test_e2_low_battery_returns_charges_and_unlocks(database_url):
    with TestClient(create_app(database_url, low_battery=100)) as client:
        login(client)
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
                    if seen[-1]["state"] == "cleaning" and any(p["state"] == "charging" for p in seen):
                        break
        assert [pose["stepIndex"] for pose in seen] == list(range(len(seen)))
        assert list(dict.fromkeys(pose["state"] for pose in seen)) == ["cleaning", "returning", "charging"]
        assert seen[-1]["state"] == "cleaning" and seen[-1]["battery"] == 100
        expect(client.post(f"{ROBOT}/stop"))
        track = expect(client.get(f"{ROBOT}/trajectory"))
        assert track["pose"]["state"] == "cancelled" and [60, 60] in track["trace"][1:]
        assert 0 < len(track["cleanedCells"]) < plan["reachableTargetCellCount"]
        assert expect(client.get("/api/state/snapshot"))["robotTracks"] == [track]
        assert expect(client.put("/api/floorplans/1", json=floor))["plan_revision"] == 2


def test_e2_complete_coverage_then_manual_recall(client):
    expect(client.post("/api/demo/reset", json={"preset": "blank"}))
    plan = expect(client.post("/api/floorplans", json={
        "name": "小户型全覆盖", "width_cm": 120, "height_cm": 100,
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
    wait_for(lambda: latest_track()["pose"]["state"] == "cancelled")
    assert latest_track()["trace"][-1] == [20, 20]
    assert len(latest_track()["cleanedCells"]) < 6


def test_robot_return_without_remaining_path_fails_and_unlocks(client):
    task = expect(new_plan(client), 201)
    task_id = task["taskId"]
    expect(client.post(f"{ROBOT}/tasks", json={"taskId": task_id, "plan_revision": 1}), 202)

    def pose():
        return expect(client.get(f"{ROBOT}/trajectory", params={"taskId": task_id}))["pose"]

    wait_for(lambda: pose()["stepIndex"] >= 1)
    with client.app.state.demo.store.transaction(write=True) as repo:
        stored = repo.get("robot_task", task_id)
        repo.update("robot_task", task_id, status="returning", plan={**stored["plan"], "remainingReturn": []})
    wait_for(lambda: pose()["state"] == "failed")
    floor = expect(client.get("/api/floorplans/1"))
    assert expect(client.put("/api/floorplans/1", json=floor))["plan_revision"] == 2


def test_stream_retention_and_interrupted_work_recovery(database_url):
    with TestClient(create_app(database_url, event_limit=4)) as client:
        login(client)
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
        login(client)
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


def test_custom_home_sensors_scenes_robot_and_visibility(client):
    original = expect(client.get("/api/floorplans/1"))
    room = {"id": -1, "name": "客厅", "polygon": [
        {"x_cm": x, "y_cm": y} for x, y in [(0, 0), (800, 0), (800, 560), (0, 560)]]}
    plan = expect(client.post("/api/floorplans", json={
        "name": "新家", "width_cm": 800, "height_cm": 560, "rooms": [room],
        "dock": {"id": "d", "x_cm": 60, "y_cm": 60},
    }), 201)
    path = f"/api/floorplans/{plan['id']}"
    assert not plan["rooms"][0]["is_public"]
    login(client, "guest")
    error(client.get(path), 403, "FORBIDDEN")
    assert plan["id"] not in [p["id"] for p in expect(client.get("/api/floorplans"))]
    login(client, "admin")
    rid = plan["rooms"][0]["id"]
    plan["rooms"][0].update(name="起居室", is_public=True)
    plan["smartSetup"] = True
    plan["newDevices"] = []
    for index, code in enumerate(("robot", "lamp", "ac", "curtain"), 1):
        plan["furniture"].append({"id": -index, "name": code, "type_code": code, "roomId": rid,
                                  "x_cm": 60 + 150 * (index - 1), "y_cm": 60, "w_cm": 30, "h_cm": 30})
        plan["newDevices"].append({"deviceId": f"test-{code}", "furnitureId": -index})
    saved = expect(client.put(path, json=plan))
    assert expect(client.get("/api/floorplans/1")) == original
    assert len(expect(client.get("/api/env/latest", params={"roomId": rid}))["envSamples"]) == 4
    scenes = [s for s in expect(client.get("/api/scenes")) if s["roomId"] == rid]
    assert len(scenes) == 3
    assert all(a["deviceId"].startswith("test-") for s in scenes for a in s["actions_config"])
    rules = [r for r in expect(client.get("/api/env/rules")) if r["roomId"] == rid]
    assert len(rules) == 3
    humidity = next(r for r in rules if r["name"] == "高湿除湿")
    humidity["condition_config"][0]["value"] = 83
    rule_path = f"/api/env/rules/{humidity['id']}"
    updated = expect(client.put(rule_path, json=humidity))
    error(client.post("/api/scenes", json={
        "name": "跨户型", "roomId": rid,
        "actions_config": [{"deviceId": LAMP, "capability": "power", "value": True}],
    }), 422, "CROSS_PLAN_RULE")
    saved["furniture"][1]["name"] = "阅读灯"
    saved = expect(client.put(path, json={**saved, "smartSetup": True}))
    assert len(expect(client.get("/api/scenes"))) == 6
    assert len(expect(client.get("/api/env/rules"))) == 6
    assert expect(client.get(rule_path)) == updated
    assert [s for s in expect(client.get("/api/scenes")) if s["roomId"] == rid] == scenes
    assert expect(client.get("/api/devices/test-lamp"))["name"] == "阅读灯"
    route = expect(client.post("/api/robots/test-robot/plan", json={
        "floorPlanId": saved["id"], "plan_revision": saved["plan_revision"]}), 201)
    assert route["reachableTargetCellCount"] > 1
    login(client, "guest")
    assert expect(client.get(path))["rooms"][0]["name"] == "起居室"
    error(client.put(path, json={**saved, "smartSetup": True}), 403, "FORBIDDEN")


def test_import_preview_duplicate_replace_binding_and_collision(client):
    items = expect(client.get("/api/furniture/export", params={"floorPlanId": 1}))
    url = "/api/furniture/import"
    preview = expect(client.post(url, json={**items, "mode": "preview"}), 201)
    assert preview == {"skipped": 12, "added": 0, "conflicts": 0, "replaced": 0}
    assert expect(client.post(url, json=items), 201)["plan_revision"] == 1
    lamp = items["furniture"][0]
    items["furniture"] = [{**lamp, "x_cm": 350}]
    assert expect(client.post(url, json={**items, "mode": "preview"}), 201)["conflicts"] == 1
    assert expect(client.post(url, json=items), 201)["plan_revision"] == 1
    updated = expect(client.post(url, json={**items, "mode": "replace"}), 201)
    assert updated["replaced"] == 1 and updated["furniture"][0]["deviceId"] == MAIN_LAMP
    items.update(plan_revision=2, furniture=[{**lamp, "name": "重复灯", "x_cm": 350}])
    error(client.post(url, json=items), 422, "INVALID_GEOMETRY")
    assert len(expect(client.get("/api/devices"))) == 8
    assert expect(client.get("/api/floorplans/1"))["plan_revision"] == 2


def another_home(client):
    polygon = [{"x_cm": x, "y_cm": y} for x, y in [(0, 0), (800, 0), (800, 560), (0, 560)]]
    return expect(client.post("/api/floorplans", json={
        "name": "第二套住宅", "width_cm": 800, "height_cm": 560,
        "rooms": [{"id": -1, "name": "客厅", "polygon": polygon}],
    }), 201)


def test_referenced_device_cannot_move_across_homes(client):
    room = another_home(client)["rooms"][0]["id"]
    url = f"/api/devices/{LAMP}"
    old = expect(client.get(url))
    reply = expect(client.put(url, json={"name": "新家灯", "roomId": room}), 409)
    assert reply["error"]["code"] == "DEVICE_IN_USE"
    assert reply["error"]["details"]["ruleId"]
    assert expect(client.get(url)) == old
    expect(client.post("/api/devices", json={
        "name": "独立灯", "type_code": "lamp", "roomId": 101, "deviceId": "independent",
    }), 201)
    moved = expect(client.put("/api/devices/independent", json={"name": "新家灯", "roomId": room}))
    assert moved["roomId"] == room


def test_legacy_cross_plan_rules_are_disabled_on_restart(database_url):
    with TestClient(create_app(database_url)) as client:
        login(client)
        room = another_home(client)["rooms"][0]["id"]
        # Simulate a move already committed by an older version.
        with client.app.state.demo.store.transaction(write=True) as repo:
            repo.update("device_instance", LAMP, room_id=room, furniture_id=None)
    with TestClient(create_app(database_url)) as client:
        login(client)
        error(client.post("/api/scenes/2/runs"), 409, "SCENE_DISABLED")
        assert not expect(client.get("/api/env/rules/4"))["enabled"]
        assert expect(client.get("/api/scenes/1"))["enabled"]


def test_preview_append_and_save_reject_identical_collision(client):
    plan = expect(client.get("/api/floorplans/1"))
    batch = expect(client.get("/api/furniture/export?floorPlanId=1"))
    item = {**batch["furniture"][0], "name": "完全重叠的灯"}
    for mode in ("preview", "append", "replace"):
        error(client.post("/api/furniture/import", json={**batch, "mode": mode, "furniture": [item]}),
              422, "INVALID_GEOMETRY")
    body = {**plan, "furniture": [*plan["furniture"], {**item, "id": -1}]}
    error(client.put("/api/floorplans/1", json=body), 422, "INVALID_GEOMETRY")
    assert expect(client.get("/api/floorplans/1")) == plan


def test_preview_distinguishes_append_and_replace_geometry(client):
    batch = expect(client.get("/api/furniture/export?floorPlanId=1"))
    original = batch["furniture"][0]
    batch["furniture"] = [{**original, "x_cm": 350}, {**original, "name": "新灯"}]
    url = "/api/furniture/import"
    preview = expect(client.post(url, json={**batch, "mode": "preview"}), 201)
    assert "重叠" in preview["appendError"] and "replaceError" not in preview
    error(client.post(url, json={**batch, "mode": "append"}), 422, "INVALID_GEOMETRY")
    saved = expect(client.post(url, json={**batch, "mode": "replace"}), 201)
    assert saved["added"] == saved["replaced"] == 1


def test_setup_keeps_custom_scene_even_when_named_like_a_preset(client):
    plan = another_home(client)
    room = plan["rooms"][0]["id"]
    expect(client.post("/api/devices", json={
        "name": "台灯", "deviceId": "reading-light", "type_code": "lamp", "roomId": room,
    }), 201)
    scene = expect(client.post("/api/scenes", json={
        "name": "回家模式", "roomId": room,
        "actions_config": [{"deviceId": "reading-light", "capability": "brightness", "value": 42}],
    }), 201)
    path = f"/api/floorplans/{plan['id']}"
    for _ in range(2):
        plan = expect(client.put(path, json={**plan, "smartSetup": True}))
    expect(client.put(path, json={**plan, "smartSetup": True, "setupPolicy": "rebuild"}))
    assert expect(client.get(f"/api/scenes/{scene['id']}")) == scene
    assert len([s for s in expect(client.get("/api/scenes")) if s["roomId"] == room]) == 3


def test_plan_changes_replay_only_to_visible_clients(client):
    admin = login(client)
    start = expect(client.get("/api/state/snapshot"))["seq"]
    private = another_home(client)
    public = expect(client.get("/api/floorplans/1"))
    saved = expect(client.put("/api/floorplans/1", json={**public, "name": "更新后的住宅"}))
    guest = login(client, "guest")
    for session, expected in [(admin, [private, saved]), (guest, [saved])]:
        with client.websocket_connect(f"/ws/state?afterSeq={start}",
                                      subprotocols=["aurahome", "bearer." + session["token"]]) as socket:
            events = []
            for _ in range(12):
                frame = socket.receive_json()
                if frame["type"] == "plan_changed":
                    events.append(frame["payload"])
                    if len(events) == len(expected):
                        break
            assert events == [{"floorPlanId": p["id"], "plan_revision": p["plan_revision"]} for p in expected]


def test_layout_list_batches_empty_and_furnished_rooms(client):
    from sqlalchemy import event
    from threading import get_ident

    demo = client.app.state.demo
    for _ in range(4):
        another_home(client)
    statements = []
    thread = get_ident()

    def count(conn, cursor, sql, params, context, many):
        if get_ident() == thread and sql.lstrip().upper().startswith("SELECT"):
            statements.append(sql)

    event.listen(demo.store.engine, "before_cursor_execute", count)
    try:
        plans = demo.floorplans.list("admin")
        assert len(statements) == 2
        assert len(plans) == 5 and len(plans[0]["furniture"]) == 12
        assert all(len(p["rooms"]) == 1 and not p["furniture"] for p in plans[1:])
    finally:
        event.remove(demo.store.engine, "before_cursor_execute", count)


def test_sample_pruning_preserves_latest_and_respects_limit(client):
    with client.app.state.demo.store.transaction(write=True) as repo:
        for day in (1, 2, 3):
            repo.add("env_sample", sensor_id="retired", room_id=101, metric="temperature",
                     value=day, unit="°C", quality="valid", sampled_at=f"2020-01-0{day}T00:00:00Z")
        cutoff = "2020-01-04T00:00:00Z"
        assert repo.prune_samples(cutoff, 1) == 1
        assert repo.prune_samples(cutoff, 500) == 1
        assert repo.prune_samples(cutoff, 500) == 0
        assert [s["value"] for s in repo.list("env_sample", sensor_id="retired")] == [3]


def test_snapshot_and_trajectory_choose_same_latest_started_task(client):
    tasks = [expect(new_plan(client), 201) for _ in range(3)]
    started = "2026-01-01T00:00:00Z"
    with client.app.state.demo.store.transaction(write=True) as repo:
        for task in tasks[:2]:
            repo.update("robot_task", task["taskId"], status="completed", started_at=started,
                        track={"pose": {"taskId": task["taskId"]}, "trace": [], "cleanedCells": []})
    latest = expect(client.get(f"{ROBOT}/trajectory"))
    assert latest["pose"]["taskId"] == max(task["taskId"] for task in tasks[:2])
    assert expect(client.get("/api/state/snapshot"))["robotTracks"] == [latest]
    login(client, "guest")
    assert expect(client.get("/api/state/snapshot"))["robotTracks"] == []


def test_env_log_filter_precedes_limit_and_accepts_multiple_rules(client):
    with client.app.state.demo.store.transaction(write=True) as repo:
        for rule_id in [4, 5, 6, 6, 6]:
            repo.add("env_log", rule_id=rule_id, room_id=101, revision=1,
                     logged_at="2026-01-01T00:00:00Z", decision={"status": "skipped"})
    path = "/api/env/logs?limit=2"
    assert [row["ruleId"] for row in expect(client.get(path + "&ruleId=4&ruleId=5"))] == [5, 4]
    assert all(row["ruleId"] == 4 for row in expect(client.get(path + "&ruleId=4")))
    assert client.get(path + "&ruleId=0").status_code == 422
    login(client, "guest")
    error(client.get(path + "&ruleId=4&ruleId=5"), 403, "FORBIDDEN")


def test_scene_history_filters_before_limit_and_keeps_legacy_listing(client):
    with client.app.state.demo.store.transaction(write=True) as repo:
        for i, scene in enumerate([1, 2, 1, 3, 3]):
            repo.add("scene_run", run_id=f"history-{i}", scene_id=scene, revision=1,
                     status="success", started_at=f"2026-01-01T00:00:0{i}Z", inputs={}, progress=[])
    url = "/api/scene-runs"
    assert len(expect(client.get(url))) == 5
    page = expect(client.get(url + "?sceneId=1&sceneId=2&limit=2"))
    assert [row["runId"] for row in page] == ["history-2", "history-1"]
    assert expect(client.get(url + "/history-0"))["sceneId"] == 1
    assert client.get(url + "?limit=0").status_code == 422
    login(client, "guest")
    error(client.get(url + "?sceneId=1&limit=1"), 403, "FORBIDDEN")


def test_env_logs_use_recorded_room_before_limit_and_keep_global_entries(client):
    with client.app.state.demo.store.transaction(write=True) as repo:
        for room_id in [101, None, 102, 102]:
            repo.add("env_log", rule_id=77, room_id=room_id, revision=1,
                     logged_at="2026-01-01T00:00:00Z", decision={"status": "skipped"})
    path = "/api/env/logs?limit=2&ruleId=77"
    assert [row["roomId"] for row in expect(client.get(path))] == [102, 102]
    assert [row["roomId"] for row in expect(client.get(path + "&roomId=101"))] == [None, 101]
    assert client.get(path + "&roomId=0").status_code == 422


@pytest.mark.parametrize("scene_id,mode", [(2, "离家模式"), (3, "睡眠模式")])
def test_house_mode_persists_until_exit(client, scene_id, mode):
    change_sensor(client, "sensor-lux-living-01", value=30)
    change_sensor(client, "sensor-humidity-living-01", value=82)
    wait_for(lambda: state(client, LAMP)["current_state"]["power"] and state(client, AC)["current_state"]["power"])
    assert wait_scene(client, run_scene(client, scene_id))["status"] == "success"
    assert expect(client.get("/api/floorplans/1/mode"))["mode"] == mode
    for _ in range(3):
        change_sensor(client, "sensor-lux-living-01", value=20)
        sleep(.15)
        assert not state(client, LAMP)["current_state"]["power"]
        if scene_id == 2:
            assert not state(client, AC)["current_state"]["power"]
    expect(client.delete("/api/floorplans/1/mode"))
    wait_for(lambda: state(client, LAMP)["current_state"]["power"])


def test_smart_setup_respects_custom_edits(client):
    edited = expect(client.get("/api/scenes/1"))
    edited["actions_config"][-1]["delay_ms"] = 12345
    edited = expect(client.put("/api/scenes/1", json=edited))
    floor = expect(client.get("/api/floorplans/1"))
    saved = expect(client.put("/api/floorplans/1", json={**floor, "smartSetup": True}))
    assert expect(client.get("/api/scenes/1")) == edited
    expect(client.put("/api/floorplans/1", json={**saved, "smartSetup": True, "setupPolicy": "rebuild"}))
    assert expect(client.get("/api/scenes/1"))["actions_config"][-1]["delay_ms"] != 12345


def test_archive_restores_new_bindings_and_removes_only_copy(client):
    backup = expect(client.get("/api/floorplans/1/backup"))
    original = expect(client.get("/api/floorplans/1"))
    copy = expect(client.post("/api/restore", json=backup), 201)
    assert copy["id"] != 1
    assert len(copy["furniture"]) == len(original["furniture"])
    ids = {i["deviceId"] for i in copy["furniture"] if i["deviceId"]}
    assert ids and not ids.intersection(i["deviceId"] for i in original["furniture"])
    scenes = [r for r in expect(client.get("/api/scenes")) if r["id"] > 3]
    assert len(scenes) == 3 and all(a["deviceId"] in ids for r in scenes for a in r["actions_config"])
    assert client.delete(f"/api/floorplans/{copy['id']}?plan_revision=1").status_code == 204
    assert expect(client.get("/api/floorplans/1")) == original
    assert len(expect(client.get("/api/scenes"))) == 3


def test_windows_zones_and_room_sequence(client):
    floor = expect(client.get("/api/floorplans/1"))
    wall = next(w for w in floor["walls"] if w["start"]["y_cm"] == w["end"]["y_cm"] == 0)
    wall["windows"] = [{"start": 250, "end": 350}]
    error(client.put("/api/floorplans/1", json=floor), 422, "INVALID_GEOMETRY")
    wall["windows"] = [{"start": 95, "end": 185}]
    zone = {"x": 180, "y": 180, "width": 80, "height": 80}
    floor["exclusions"] = [zone]
    saved = expect(client.put("/api/floorplans/1", json=floor))
    assert saved["exclusions"] == [zone]
    params = {"floorPlanId": 1, "plan_revision": 2}
    route = expect(client.post(ROBOT+"/plan", json={**params, "roomOrder":[103,102]}), 201)
    # Connectors through the living room are transit, not target cells.
    assert route["coveragePath"][0] == route["returnPath"][-1] == route["dockCell"]
    assert route["reachableTargetCellCount"] == len({tuple(c) for c in route["coveragePath"] if c[1] >= 15})
    for path in (route["coveragePath"], route["returnPath"]):
        assert all(route["grid"]["occupancy"][r][c] == 0 for r, c in path)
    assert route["grid"]["occupancy"][5][5] == 1
    error(client.post(ROBOT+"/plan", json={**params, "area":zone}), 422, "NO_REACHABLE_TARGET")
    task = expect(client.post(ROBOT+"/plan", json={**params, "area":{"x":40,"y":40,"width":40,"height":40}}), 201)
    expect(client.post(ROBOT+"/tasks", json={"taskId":task["taskId"], "plan_revision":2}), 202)
    assert expect(client.get(ROBOT+"/history"))[0]["id"] == task["taskId"]


def test_weekly_schedule_and_energy(client):
    from datetime import timezone
    now = datetime.now(timezone(timedelta(hours=8)))
    if now.second >= 56:
        sleep(61-now.second)
        now = datetime.now(timezone(timedelta(hours=8)))
    path = "/api/floorplans/1/jobs"
    job = {"weekdays": [now.weekday()], "clock": now.strftime("%H:%M"), "scene_id": 2}
    error(client.post(path, json={**job, "clock":"25:03"}), 422, "VALIDATION_ERROR")
    expect(client.put(f"/api/devices/{LAMP}/watts", json={"watts":100}))
    configured = expect(client.post(path, json=job))[0]
    wait_for(lambda: expect(client.get(path))[0]["last_day"])
    sleep(1.3)
    assert len([r for r in expect(client.get("/api/scene-runs")) if r["sceneId"] == 2]) == 1
    assert expect(client.delete(path+"/"+str(configured["id"]))) == []
    expect(command(client, LAMP, "power", True, "energy-on"), 202)
    assert result(client, "energy-on")["status"] == "success"
    sleep(.15)
    energy = expect(client.get("/api/floorplans/1/energy"))
    lamp = next(d for d in energy["devices"] if d["id"] == LAMP)
    assert lamp["watts"] == 100 and len(lamp["daily"]) == 7 and lamp["daily"][-1] > 0
    login(client, "guest")
    error(client.get(path), 403, "FORBIDDEN")
    error(client.get("/api/floorplans/1/energy"), 403, "FORBIDDEN")


def test_restore_previous_and_door_swing(client):
    floor = expect(client.get("/api/floorplans/1"))
    floor["openings"][0].update(direction="right", is_open=True)
    saved = expect(client.put("/api/floorplans/1", json=floor))
    assert saved["openings"][0]["direction"] == "right"
    right = expect(new_plan(client, 2), 201)
    saved["openings"][0]["direction"] = "left"
    expect(client.put("/api/floorplans/1", json=saved))
    left = expect(new_plan(client, 3), 201)
    assert left["grid"] != right["grid"]
    previous = expect(client.get("/api/floorplans/1/previous"))
    assert previous["layout"]["openings"][0]["direction"] == "right"
    restored = expect(client.post("/api/restore", json=previous), 201)
    assert restored["openings"][0]["direction"] == "right"


def test_device_blocker_and_detached_reassignment(client):
    path = "/api/devices/spare-light"
    placement = {"roomId":101, "name":"备用灯"}
    expect(client.post("/api/devices", json={**placement, "type_code":"lamp", "deviceId":"spare-light"}), 201)
    assert expect(client.put(path, json={**placement, "roomId":102}))["roomId"] == 102
    rule = expect(client.post("/api/scenes", json={"name":"夜间备用", "enabled":False, "actions_config":[
        {"deviceId":"spare-light","capability":"power","value":True}]}), 201)
    response = expect(client.delete(path), 409)
    assert "夜间备用" in response["error"]["message"]
    assert client.delete("/api/scenes/"+str(rule["id"])).status_code == 204
    assert client.delete(path).status_code == 204
