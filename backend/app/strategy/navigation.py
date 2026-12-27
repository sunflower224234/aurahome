from collections import deque
from collections.abc import Iterator
from dataclasses import dataclass, field
from heapq import heappop, heappush
from math import ceil

from shapely.geometry import LineString, Point, box
from shapely.ops import unary_union
from shapely.prepared import prep

from ..control.errors import DemoError
from ..data.repository import Row
from .floorplans import footprint, room_polygon, xy

Cell = tuple[int, int]
ROBOT_RADIUS = 10


def center(cell: Cell, size: int) -> tuple[float, float]:
    row, col = cell
    return (col + 0.5) * size, (row + 0.5) * size


def wall_segments(plan: Row) -> Iterator[tuple[LineString, float]]:
    for wall in plan["walls"]:
        line = LineString([xy(wall["start"]), xy(wall["end"])])
        cuts = sorted(
            (item["start_offset_cm"], item["end_offset_cm"])
            for item in plan["openings"] if item["wallId"] == wall["id"] and item["is_open"]
        )
        start = 0.0
        for end, following in [*cuts, (line.length, line.length)]:
            if end > start:
                yield LineString([line.interpolate(start), line.interpolate(end)]), wall["thickness_cm"] / 2
            start = following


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

    def payload(self, size: int) -> Row:
        return {
            "rows": len(self.occupancy), "cols": len(self.occupancy[0]), "cellSizeCm": size,
            "robotRadiusCm": ROBOT_RADIUS, "occupancy": self.occupancy,
            "blockedEdges": [{"from": list(first), "to": list(second)} for first, second in sorted(self.blocked_edges)],
        }


def rasterize(plan: Row) -> tuple[Grid, Cell]:
    size, width, height = plan["robot_grid_cm"], plan["width_cm"], plan["height_cm"]
    rows, cols = ceil(height / size), ceil(width / size)
    if rows * cols > 40_000:
        raise DemoError(422, "GRID_TOO_LARGE", "导航栅格过大，请增大机器人网格尺寸。")
    dock = plan["dock"]
    if dock is None:
        raise DemoError(422, "INVALID_DOCK", "请在户型上放置充电桩。")
    obstacles = prep(unary_union([
        *[segment.buffer(half_width + ROBOT_RADIUS, quad_segs=16) for segment, half_width in wall_segments(plan)],
        *[footprint(item).buffer(ROBOT_RADIUS, quad_segs=16) for item in plan["furniture"] if item["blocks_robot"]],
    ]))
    safe = box(ROBOT_RADIUS, ROBOT_RADIUS, width - ROBOT_RADIUS, height - ROBOT_RADIUS)

    # Shared room edges are traversable unless a physical wall blocks them.
    rooms = plan.get("rooms", [])
    if rooms:
        area = unary_union([room_polygon(room) for room in rooms])
        safe = safe.intersection(area.buffer(-ROBOT_RADIUS))
    walkable = prep(safe)

    def open_point(cell: Cell) -> bool:
        point = Point(center(cell, size))
        return (width >= 2 * ROBOT_RADIUS and height >= 2 * ROBOT_RADIUS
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


def make_paths(plan: Row, target_room: Row | None) -> Row:
    grid, dock = rasterize(plan)
    reachable = grid.connected(dock)
    target = reachable
    size = plan["robot_grid_cm"]
    if target_room is not None:
        polygon = prep(room_polygon(target_room))
        target = {cell for cell in reachable if polygon.covers(Point(center(cell, size)))}
    if not target:
        raise DemoError(422, "NO_REACHABLE_TARGET", "充电桩无法到达目标区域。")
    route = [dock]
    visited = {dock}
    for cell in sorted(target, key=lambda cell: (cell[0], cell[1] if cell[0] % 2 == 0 else -cell[1])):
        if cell in visited:
            continue
        # Every target and connector comes from the dock's connected component.
        connector = grid.astar(route[-1], cell)
        route.extend(connector[1:])
        visited.update(connector)
    return {
        "grid": grid.payload(size), "dockCell": list(dock),
        "coveragePath": [list(cell) for cell in route],
        "returnPath": [list(cell) for cell in grid.astar(route[-1], dock)],
        "reachableTargetCellCount": len(target), "targetCells": [list(cell) for cell in sorted(target)],
        "dockTheta": plan["dock"]["rot_deg"],
    }
