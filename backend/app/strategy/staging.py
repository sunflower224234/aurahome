"""Floor-standing scene models shared by rendering and robot navigation."""
from math import ceil

from shapely.geometry import LineString, box
from shapely.prepared import prep

from ..data.repository import Row


def decorations(plan: Row) -> list[Row]:
    from .floorplans import footprint, room_polygon, xy

    occupied = [footprint(item).envelope for item in plan["furniture"]]
    walls = {w["id"]: (LineString([xy(w["start"]), xy(w["end"])]), max(14, w["thickness_cm"]) / 2)
             for w in plan["walls"]}

    def reserve(x, y):
        occupied.append(box(x - 40, y - 40, x + 40, y + 40))

    if plan["dock"]:
        reserve(*xy(plan["dock"]))
    for opening in plan["openings"]:
        line, _ = walls[opening["wallId"]]
        point = line.interpolate((opening["start_offset_cm"] + opening["end_offset_cm"]) / 2)
        reserve(point.x, point.y)

    items = []

    def place(room, area, kind, x, y, w, h, rotation, padding):
        dx, dy = (h / 2, w / 2) if rotation else (w / 2, h / 2)
        dx, dy = dx + padding, dy + padding
        body = box(x - dx, y - dy, x + dx, y + dy)
        if not area.covers(body) or any(body.intersects(other) for other in occupied):
            return False
        if any(line.distance(body) < radius for line, radius in walls.values()):
            return False
        occupied.append(body)
        items.append(dict(id=f"decor-{room['id']}-{kind}", kind=kind, x=x, y=y, w=w, h=h, rotation=rotation))
        return True

    living = next((r for r in plan["rooms"] if "客厅" in r["name"]), None)
    if living:
        polygon = room_polygon(living)
        area = prep(polygon)
        left, top, right, bottom = polygon.bounds
        # Limit work even for a large, fully furnished or concave room.
        for i in range(256):
            cols = max(1, ceil((right - left - 83) / 16))
            row, col = divmod(i, cols)
            x, y = left + 47.5 + col * 16, top + 47.5 + row * 16
            if y + 23.5 > bottom - 12:
                break
            if place(living, area, "plant", x, y, 28, 28, 0, 9.5):
                break

    for room in plan["rooms"]:
        tv, bedroom = "客厅" in room["name"], "卧" in room["name"]
        if not (tv or bedroom or "书" in room["name"]):
            continue
        polygon = room_polygon(room)
        area = prep(polygon)
        left, top, right, bottom = polygon.bounds
        if tv:
            for x in (left + 185, (left + right) / 2):
                if place(room, area, "tv", x, bottom - 30, 150, 30, 0, 6):
                    break
        else:
            for y in (bottom - (66 if bedroom else 60), (top + bottom) / 2):
                if place(room, area, "cabinet", left + 30, y, 96 if bedroom else 86, 28, 90, 6):
                    break
    return items
