from math import atan2, degrees


def step_pose(
    plan: dict, previous: dict | None, cell: list[int], state: str,
    battery: float, covered: list[int] | None,
) -> dict:
    size = plan["grid"]["cellSizeCm"]
    row, col = cell
    x, y = (col + 0.5) * size, (row + 0.5) * size
    index, theta = 0, plan["dockTheta"]
    if previous is not None:
        index = previous["stepIndex"] + 1
        dx, dy = x - previous["x"], y - previous["y"]
        theta = degrees(atan2(dy, dx)) % 360 if dx or dy else previous["theta"]
    return {
        "robotId": plan["robotId"], "taskId": plan["taskId"], "floorPlanId": plan["floorPlanId"],
        "plan_revision": plan["plan_revision"], "stepIndex": index, "x": x, "y": y,
        "theta": theta, "battery": round(battery, 2), "state": state, "coveredCell": covered,
    }


STEP_COST = 0.2


def move_battery(battery: float, moved: bool, state: str) -> float:
    if state == "charging":
        return min(100, battery + 20)
    return max(0, round(battery - (STEP_COST if moved else 0), 2))
