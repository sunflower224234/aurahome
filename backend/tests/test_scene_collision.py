from math import cos, radians, sin

from shapely.geometry import LineString, box

from backend.app.strategy.navigation import center, rasterize
from backend.tests.test_demo_e2e import client, database_url, expect, new_plan


def test_real_scene_body_clears_every_cabinet_and_door(client):
    floor = expect(client.get("/api/floorplans/1"))
    assert len(floor["staging"]) == 4
    plan = expect(new_plan(client), 201)
    radius = plan["grid"]["robotRadiusCm"]
    assert radius == 16
    bodies = []
    for item in floor["staging"]:
        x, y = item["x"], item["y"]
        w, h = item["w"]/2, item["h"]/2
        if item["rotation"] == 90:
            w, h = h, w
        if item["kind"] != "plant":
            bodies.append(box(x-w, y-h, x+w, y+h))
    assert box(616, 246, 644, 342) in bodies
    for y in [100, 460]:
        hinge = y + 3.8 * 1.15
        length = 120 - 3.8 * 2.3
        end = (600 + length * sin(radians(82)), hinge + length * cos(radians(82)))
        bodies.append(LineString([(600, hinge), end]).buffer(2.85))
    for path in ["coveragePath", "returnPath"]:
        route = LineString([center(cell, plan["grid"]["cellSizeCm"]) for cell in plan[path]])
        for body in bodies:
            assert route.distance(body) >= radius
    grid, dock = rasterize(floor, "dev-robot-01")
    for cell in grid.connected(dock):
        for other in grid.neighbors(cell):
            edge = LineString([center(c, 40) for c in [cell, other]])
            assert all(edge.distance(body) >= radius for body in bodies)


def test_thin_obstacle_blocks_between_two_free_centers():
    plan = dict(robot_grid_cm=80, width_cm=240, height_cm=240, dock=dict(x_cm=40, y_cm=40),
                furniture=[], openings=[], rooms=[],
                walls=[dict(id="divider", start=dict(x_cm=80, y_cm=0), end=dict(x_cm=80, y_cm=120), thickness_cm=10)])
    grid, start = rasterize(plan)
    assert not grid.occupancy[0][1] and (start, (0, 1)) in grid.blocked_edges
    assert (0, 1) not in grid.neighbors(start)
    assert (0, 1) in grid.connected(start)


def test_expansion_regenerates_decor_and_does_not_trust_client(client):
    plan = expect(client.get("/api/floorplans/1"))
    plan["width_cm"] += 100
    for wall in plan["walls"]:
        for p in (wall["start"], wall["end"]):
            if p["x_cm"] == 1000:
                p["x_cm"] = 1100
    for room in plan["rooms"]:
        for p in room["polygon"]:
            if p["x_cm"] == 1000:
                p["x_cm"] = 1100
    plan["staging"] = []
    saved = expect(client.put("/api/floorplans/1", json=plan))
    assert len(saved["staging"]) == 4
    route = expect(new_plan(client, 2), 201)
    assert any(center(cell, 40)[0] > 1000 for cell in route["coveragePath"])



def test_sliding_door_only_first_half_is_open(client):
    plan = expect(client.get("/api/floorplans/1"))
    door = plan["openings"][0]
    door.update(kind="sliding", start_offset_cm=60, end_offset_cm=300)
    saved = expect(client.put("/api/floorplans/1", json=plan))
    assert saved["openings"][0]["kind"] == "sliding"
    grid, dock = rasterize(saved, "dev-robot-01")
    assert (3, 15) in grid.neighbors((3, 14))
    assert (5, 15) not in grid.neighbors((5, 14))
    assert (3, 15) in grid.connected(dock)
    saved["openings"][0]["is_open"] = False
    grid, dock = rasterize(saved, "dev-robot-01")
    assert (3, 15) not in grid.connected(dock)
