import pytest

from backend.app.main import create_app
from backend.app.strategy.contracts import FloorplanCreate, FloorplanSave, RobotPlan, RobotStart
from backend.app.strategy.permissions import Actor
from backend.app.strategy.navigation import Grid, make_paths
from backend.tests.test_demo_e2e import client, database_url, error, expect, login, new_plan, ROBOT


def hall(width, room_width):
    return dict(name="走廊", width_cm=width, height_cm=200, robot_grid_cm=20,
                rooms=[dict(id=-1, name="房间", polygon=[dict(x_cm=x, y_cm=y)
                       for x, y in [(0, 0), (room_width, 0), (room_width, 200), (0, 200)]])],
                dock=dict(id="dock", x_cm=10, y_cm=10, rot_deg=0))


def test_only_rooms_and_no_shortcut_across_void():
    floor = FloorplanCreate(**hall(800, 400)).model_dump()
    route = make_paths(floor, None)
    assert route["reachableTargetCellCount"] == 200
    assert max(c for _, c in route["coveragePath"]) == 19


def test_pause_lock_resume_and_cancel(client):
    p = expect(new_plan(client), 201)
    expect(client.post(ROBOT + "/tasks", json=dict(taskId=p["taskId"], plan_revision=1)), 202)
    paused = expect(client.post(ROBOT + "/pause"))
    assert paused["pose"]["state"] == "paused"
    error(client.put("/api/floorplans/1", json=expect(client.get("/api/floorplans/1"))), 409, "PLAN_LOCKED")
    client.app.state.demo.robots.tick()
    assert expect(client.get(ROBOT + "/trajectory")) == paused
    login(client, "guest")
    error(client.post(ROBOT + "/resume"), 403, "FORBIDDEN")
    login(client)
    resumed = expect(client.post(ROBOT + "/resume"))
    assert resumed["pose"]["state"] == "cleaning"
    assert resumed["trace"][-1] == paused["trace"][-1]
    assert resumed["cleanedCells"] == paused["cleanedCells"]
    assert expect(client.post(ROBOT + "/stop"))["pose"]["state"] == "cancelled"
    assert client.post(ROBOT + "/resume").status_code in (404, 409)


def test_placement_and_save_are_atomic(client):
    p = expect(client.post("/api/floorplans", json=hall(800, 400)), 201)
    item = dict(roomId=p["rooms"][0]["id"], name="灯", type_code="lamp", w_cm=80, h_cm=40,
                x_cm=390, y_cm=100, plan_revision=1)
    error(client.post("/api/furniture", json=item), 422, "INVALID_GEOMETRY")
    item.update(x_cm=200)
    expect(client.post("/api/furniture", json=item), 201)
    error(client.post("/api/furniture", json=dict(item, name="第二盏灯", plan_revision=2)), 422, "INVALID_GEOMETRY")
    path = f"/api/floorplans/{p['id']}"
    old = expect(client.get(path))
    wall = dict(id="wall", start=dict(x_cm=200, y_cm=0), end=dict(x_cm=200, y_cm=200), thickness_cm=10)
    error(client.put(path, json=dict(old, walls=[wall])), 422, "INVALID_GEOMETRY")
    assert expect(client.get(path)) == old


@pytest.mark.parametrize("long", [False, True])
def test_full_coverage_with_recharging(long):
    # The larger chassis leaves fewer targets in the demo. Still exercise multiple charge cycles.
    demo = create_app("sqlite://", low_battery=20 if long else 60).state.demo
    demo.store.initialize()
    try:
        demo.initialize()
        admin = Actor("admin", "admin", "admin", "admin", "")
        robot, floor, rev = "dev-robot-01", 1, 1
        if long:
            p = demo.floorplans.create(admin, FloorplanCreate(**hall(2700, 2700)))
            robot = "robot-long"
            p["furniture"] = [dict(id=-1, name="robot", type_code="robot", roomId=p["rooms"][0]["id"],
                                   x_cm=10, y_cm=10, w_cm=20, h_cm=20)]
            p["newDevices"] = [dict(deviceId=robot, furnitureId=-1)]
            saved = demo.floorplans.save(admin, p["id"], FloorplanSave(**p))
            floor, rev = p["id"], saved["plan_revision"]
        service = demo.robots
        plan = service.plan(admin, robot, RobotPlan(floorPlanId=floor, plan_revision=rev))
        service.start(admin, robot, RobotStart(taskId=plan["taskId"], plan_revision=rev))
        grid = Grid.from_payload(plan["grid"])
        prev, last, charges = None, None, 0
        for i in range(4000):
            track = service.trajectory("admin", robot, plan["taskId"])
            pose = track["pose"]
            cell = (int(pose["y"] // plan["grid"]["cellSizeCm"]), int(pose["x"] // plan["grid"]["cellSizeCm"]))
            if cell != prev and prev is not None:
                assert cell in grid.neighbors(prev)
            assert pose["battery"] > 0 and pose["stepIndex"] == i
            if pose["state"] != last and pose["state"] == "charging":
                charges += 1
            prev, last = cell, pose["state"]
            assert last != "failed"
            if last == "completed":
                break
            service.tick()
        cleaned = set(map(tuple, track["cleanedCells"]))
        print(robot, len(cleaned), "charges", charges, "steps", i, last)
        assert last == "completed" and charges >= 2 and pose["battery"] == 100
        assert list(cell) == plan["dockCell"]
        assert len(cleaned) == len(track["cleanedCells"]) == plan["reachableTargetCellCount"]
        assert cleaned == grid.connected(tuple(plan["dockCell"]))
    finally:
        demo.store.close()


def test_paused_restart_and_manual_recall(database_url):
    from fastapi.testclient import TestClient
    from backend.tests.test_demo_e2e import wait_for

    with TestClient(create_app(database_url)) as c:
        login(c)
        p = expect(new_plan(c), 201)
        expect(c.post(ROBOT + "/tasks", json=dict(taskId=p["taskId"], plan_revision=1)), 202)
        wait_for(lambda: expect(c.get(ROBOT + "/trajectory"))["pose"]["stepIndex"] >= 2)
        frozen = expect(c.post(ROBOT + "/pause"))
    with TestClient(create_app(database_url)) as c:
        login(c)
        assert expect(c.get(ROBOT + "/trajectory")) == frozen
        assert expect(c.post(ROBOT + "/resume"))["trace"][-1] == frozen["trace"][-1]
        wait_for(lambda: len(expect(c.get(ROBOT + "/trajectory"))["cleanedCells"]) > len(frozen["cleanedCells"]))
        expect(c.post(ROBOT + "/pause"))
        expect(c.post(ROBOT + "/return"), 202)
        wait_for(lambda: expect(c.get(ROBOT + "/trajectory"))["pose"]["state"] == "cancelled")
        assert expect(c.get(ROBOT + "/trajectory"))["trace"][-1] == [60, 60]


def test_range_limit_rejected_before_lock(client):
    p = expect(client.post("/api/floorplans", json=hall(5000, 5000)), 201)
    robot = "robot-distance"
    expect(client.post("/api/devices", json=dict(deviceId=robot, type_code="robot", name="长廊机器人",
                                                  roomId=p["rooms"][0]["id"])), 201)
    route = "/api/robots/" + robot
    task = expect(client.post(route + "/plan", json=dict(floorPlanId=p["id"], plan_revision=1)), 201)
    error(client.post(route + "/tasks", json=dict(taskId=task["taskId"], plan_revision=1)), 422, "INSUFFICIENT_RANGE")
    expect(client.put("/api/floorplans/" + str(p["id"]), json=p))
