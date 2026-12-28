from collections import deque
from collections.abc import Iterator
from dataclasses import dataclass, field
from heapq import heappop, heappush
from math import ceil, cos, radians, sin

from shapely.geometry import LineString, Point, box
from shapely.ops import unary_union
from shapely.prepared import prep

from ..control.errors import DemoError
from ..data.repository import Row
from .floorplans import footprint, room_polygon, xy

Cell = tuple[int, int]
DEFAULT_RADIUS = 10


def center(cell: Cell, size: int) -> tuple[float, float]:
    row, col = cell
    return (col + 0.5) * size, (row + 0.5) * size


def open_leaf(plan: Row, wall: Row, line: LineString, begin: float, end: float, direction: str = "auto") -> LineString:
    # Local +X runs along the wall. Three.js rotates it toward local -Z around +Y.
    (x, y), (ex, ey) = line.coords
    u, v = (ex - x) / line.length, (ey - y) / line.length
    swing = 1
    if (x == ex and x in (0, plan["width_cm"])) or (y == ey and y in (0, plan["height_cm"])):
        swing = -1 if ((plan["width_cm"]/2 - x) * -v + (plan["height_cm"]/2 - y) * u) > 0 else 1
    elif wall["id"].startswith("outer-"):
        mid = line.interpolate(0.5, normalized=True)
        rooms = [room_polygon(room) for room in plan["rooms"]]
        if (any(r.contains(Point(mid.x - 2*v, mid.y + 2*u)) for r in rooms)
                and not any(r.contains(Point(mid.x + 2*v, mid.y - 2*u)) for r in rooms)):
            swing = -1
    swing = {"left": 1, "right": -1}.get(direction, swing)
    jamb = min(3.8, (end - begin) * 0.14)
    hinge = line.interpolate(begin + 1.15 * jamb)
    span, angle = end - begin - 2.3 * jamb, radians(82) * swing
    return LineString([(hinge.x, hinge.y), (hinge.x + span * (u*cos(angle) + v*sin(angle)),
                                           hinge.y + span * (v*cos(angle) - u*sin(angle)))])


def wall_segments(plan: Row) -> Iterator[tuple[LineString, float]]:
    for wall in plan["walls"]:
        line = LineString([xy(wall["start"]), xy(wall["end"])])
        cuts = sorted((o["start_offset_cm"], o["end_offset_cm"], o.get("kind", "swing"), o.get("direction", "auto")) for o in plan["openings"]
                      if o["wallId"] == wall["id"] and o["is_open"])
        half = max(14, wall["thickness_cm"]) / 2
        start = 0.0
        for begin, end, kind, direction in cuts:
            jamb = min(3.8, (end - begin) * 0.14)
            yield LineString([line.interpolate(start), line.interpolate(begin + jamb)]), half + 0.8
            if kind == "sliding":
                # Left panel slides behind the fixed right panel. The second half stays solid.
                start = (begin + end) / 2
            else:
                yield open_leaf(plan, wall, line, begin, end, direction), 3.0
                start = end - jamb
        if start < line.length:
            yield LineString([line.interpolate(start), line.interpolate(line.length)]), half


def robot_radius(plan: Row, robot_id: str | None) -> float:
    return max((max(f["w_cm"], f["h_cm"]) / 2 for f in plan["furniture"]
                if f["type_code"] == "robot" and (not robot_id or f.get("deviceId") == robot_id)),
               default=DEFAULT_RADIUS)


def decor_body(item: Row):
    x, y = item["x"], item["y"]
    if item["kind"] == "plant":
        return Point(x, y).buffer(14)
    w, h = item["w"]/2, item["h"]/2
    if item["rotation"]:
        w, h = h, w
    return box(x-w, y-h, x+w, y+h).buffer(1)


@dataclass
class Grid:
    occupancy: list[list[int]]
    blocked_edges: set[tuple[Cell, Cell]] = field(default_factory=set)

    @classmethod
    def from_payload(cls, grid: Row) -> "Grid":
        return cls(grid["occupancy"], {(tuple(edge["from"]), tuple(edge["to"])) for edge in grid["blockedEdges"]})

    def neighbors(self, cell: Cell) -> Iterator[Cell]:
        row, col = cell
        for adjacent in ((row, col + 1), (row + 1, col), (row, col - 1), (row - 1, col)):
            y, x = adjacent
            edge = (cell, adjacent) if cell < adjacent else (adjacent, cell)
            if (0 <= y < len(self.occupancy) and 0 <= x < len(self.occupancy[0])
                    and self.occupancy[y][x] == 0 and edge not in self.blocked_edges):
                yield adjacent

    def connected(self, start: Cell) -> set[Cell]:
        return set(self.distances(start))

    def distances(self, start: Cell) -> dict[Cell, int]:
        visited, queue = {start: 0}, deque([start])
        while queue:
            current = queue.popleft()
            for adjacent in self.neighbors(current):
                if adjacent not in visited:
                    visited[adjacent] = visited[current] + 1
                    queue.append(adjacent)
        return visited

    def astar(self, start: Cell, goal: Cell) -> list[Cell] | None:
        frontier: list[tuple[int, int, Cell]] = [(0, 0, start)]
        distance = {start: 0}
        parent: dict[Cell, Cell] = {}
        while frontier:
            _, cost, current = heappop(frontier)
            if cost != distance[current]:
                continue
            if current == goal:
                route = [current]
                while current != start:
                    current = parent[current]
                    route.append(current)
                return route[::-1]
            for adjacent in self.neighbors(current):
                new_cost = cost + 1
                if adjacent not in distance or new_cost < distance[adjacent]:
                    distance[adjacent] = new_cost
                    parent[adjacent] = current
                    heuristic = abs(adjacent[0] - goal[0]) + abs(adjacent[1] - goal[1])
                    heappush(frontier, (new_cost + heuristic, new_cost, adjacent))
        return None

    def payload(self, size: int, radius: float) -> Row:
        return {
            "rows": len(self.occupancy), "cols": len(self.occupancy[0]), "cellSizeCm": size,
            "robotRadiusCm": radius, "occupancy": self.occupancy,
            "blockedEdges": [{"from": list(first), "to": list(second)} for first, second in sorted(self.blocked_edges)],
        }


def rasterize(plan: Row, robot_id: str | None = None) -> tuple[Grid, Cell]:
    radius = robot_radius(plan, robot_id)
    size, width, height = plan["robot_grid_cm"], plan["width_cm"], plan["height_cm"]
    rows, cols = ceil(height / size), ceil(width / size)
    if rows * cols > 40_000:
        raise DemoError(422, "GRID_TOO_LARGE", "导航栅格过大，请增大机器人网格尺寸。")
    dock = plan["dock"]
    if dock is None:
        raise DemoError(422, "INVALID_DOCK", "请在户型上放置充电桩。")
    obstacles = prep(unary_union([
        *[box(z["x"], z["y"], z["x"]+z["width"], z["y"]+z["height"]).buffer(radius)
          for z in plan.get("exclusions", [])],
        *[segment.buffer(half_width + radius, quad_segs=16) for segment, half_width in wall_segments(plan)],
        *[decor_body(item).buffer(radius, quad_segs=16) for item in plan.get("staging", [])],
        *[footprint(item).buffer(radius, quad_segs=16) for item in plan["furniture"] if item["blocks_robot"]],
    ]))
    safe = box(radius, radius, width - radius, height - radius)

    # Shared room edges are traversable unless a physical wall blocks them.
    rooms = plan.get("rooms", [])
    if rooms:
        area = unary_union([room_polygon(room) for room in rooms])
        safe = safe.intersection(area.buffer(-radius))
    walkable = prep(safe)

    def open_point(cell: Cell) -> bool:
        point = Point(center(cell, size))
        return (width >= 2 * radius and height >= 2 * radius
                and walkable.covers(point) and not obstacles.intersects(point))

    grid = Grid([[int(not open_point((row, col))) for col in range(cols)] for row in range(rows)])
    for row in range(rows):
        for col in range(cols):
            if grid.occupancy[row][col]:
                continue
            cell = (row, col)
            for adjacent in grid.neighbors(cell):
                if adjacent > cell:
                    edge = LineString([center(cell, size), center(adjacent, size)])
                    if obstacles.intersects(edge) or not walkable.covers(edge):
                        grid.blocked_edges.add((cell, adjacent))
    x, y = xy(dock)
    cell = (int(y // size), int(x // size))
    if (not 0 <= cell[0] < rows or not 0 <= cell[1] < cols or grid.occupancy[cell[0]][cell[1]]
            or not walkable.covers(Point(x, y))
            or (center(cell, size) != (x, y) and not walkable.covers(LineString([(x, y), center(cell, size)])))
            or obstacles.intersects(LineString([(x, y), center(cell, size)]))):
        raise DemoError(422, "INVALID_DOCK", "充电桩或停靠通道被障碍阻挡。")
    return grid, cell


def make_paths(plan: Row, target_room: Row | None, robot_id: str | None = None,
               order: list[int] | None = None, area: Row | None = None) -> Row:
    grid, dock = rasterize(plan, robot_id)
    reachable = grid.connected(dock)
    size = plan["robot_grid_cm"]
    rooms = {r["id"]: r for r in plan["rooms"]}
    if target_room and order or order and len(set(order)) != len(order):
        raise DemoError(422, "INVALID_GEOMETRY", "房间顺序重复或与单间任务冲突。")
    order = order or ([target_room["id"]] if target_room else [])
    candidates = reachable
    if area:
        x, y = area["x"], area["y"]
        bounds = box(x, y, x + area["width"], y + area["height"])
        if not box(0, 0, plan["width_cm"], plan["height_cm"]).covers(bounds):
            raise DemoError(422, "INVALID_GEOMETRY", "清扫区域超出户型。")
        candidates = {cell for cell in reachable if bounds.covers(Point(center(cell, size)))}
    groups = []
    for rid in order:
        if rid not in rooms:
            raise DemoError(422, "INVALID_GEOMETRY", "目标房间不属于此户型。")
        polygon = prep(room_polygon(rooms[rid]))
        groups.append({cell for cell in candidates if polygon.covers(Point(center(cell, size)))})
    if not groups:
        groups.append(candidates)
    if any(not group for group in groups):
        raise DemoError(422, "NO_REACHABLE_TARGET", "充电桩无法到达一个或多个目标区域。")
    target = set().union(*groups)
    route = [dock]
    visited = set()
    for group in groups:
        if route[-1] in group:
            visited.add(route[-1])
        for cell in sorted(group, key=lambda cell: (cell[0], cell[1] if cell[0] % 2 == 0 else -cell[1])):
            if cell in visited:
                continue
            connector = grid.astar(route[-1], cell)
            route.extend(connector[1:])
            visited.update(group.intersection(connector))
    return {
        "grid": grid.payload(size, robot_radius(plan, robot_id)), "dockCell": list(dock),
        "coveragePath": [list(cell) for cell in route],
        "returnPath": [list(cell) for cell in grid.astar(route[-1], dock)],
        "reachableTargetCellCount": len(target), "targetCells": [list(cell) for cell in sorted(target)],
        "dockTheta": plan["dock"]["rot_deg"],
        **({"targetGroups": [[list(c) for c in sorted(group)] for group in groups]} if len(groups) > 1 else {}),
    }
