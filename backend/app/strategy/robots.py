from uuid import uuid4

from ..control.errors import DemoError
from ..control.telemetry import TelemetryControl
from ..data.repository import Repository, Row, Store, timestamp
from .audit import record_log
from .contracts import ACTIVE, RobotPlan, RobotStart
from .errors import denied, require
from .floorplans import check_lock, check_revision, snapshot
from .navigation import Grid, make_paths
from .permissions import Actor, device_room


def current_cell(task: Row) -> list[int]:
    pose, size = task["track"]["pose"], task["plan"]["grid"]["cellSizeCm"]
    return [int(pose["y"] // size), int(pose["x"] // size)]


def robot_room(repo: Repository, robot_id: str) -> Row:
    robot = require(repo, "device_instance", robot_id)
    if robot["type_code"] != "robot":
        raise DemoError(422, "NOT_A_ROBOT", "设备未配置扫地机器人模拟器。")
    return device_room(repo, robot)


# Leave one percentage point for docking, in addition to the exact return cost.
DOCK_RESERVE = 1.0


def active_targets(plan: Row, cleaned: list) -> list:
    if "targetGroups" not in plan:
        return plan["targetCells"]
    done = set(map(tuple, cleaned))
    for group in plan["targetGroups"]:
        if any(tuple(c) not in done for c in group):
            return group
    return []


class RobotService:
    def __init__(self, store: Store, telemetry: TelemetryControl, low_battery: float):
        self.store = store
        self.telemetry = telemetry
        self.low_battery = low_battery

    def plan(self, actor: Actor, robot_id: str, body: RobotPlan) -> Row:
        if actor.role == "guest":
            denied()
        with self.store.transaction(write=True) as repo:
            room = robot_room(repo, robot_id)
            plan = require(repo, "floor_plan", body.floorPlanId)
            check_revision(plan, body.plan_revision, robot=True)
            if room["floor_plan_id"] != plan["id"]:
                raise DemoError(422, "INVALID_GEOMETRY", "机器人不属于此户型。")
            data = snapshot(repo, plan)
            target = None
            if body.targetRoomId is not None:
                target = next((room for room in data["rooms"] if room["id"] == body.targetRoomId), None)
                if target is None:
                    raise DemoError(422, "INVALID_GEOMETRY", "目标房间不属于此户型。")
            paths = make_paths(data, target, robot_id, body.roomOrder, body.area.model_dump() if body.area else None)
            task_id = f"task-{uuid4().hex}"
            result = {"taskId": task_id, "robotId": robot_id, **body.model_dump(exclude={"roomOrder", "area"}), **paths}
            if body.area or body.roomOrder:
                result["selection"] = body.model_dump(include={"area", "roomOrder"})
            repo.add("robot_task", task_id=task_id, robot_id=robot_id, floor_plan_id=plan["id"],
                     plan_revision=body.plan_revision, target_room_id=body.targetRoomId,
                     created_at=timestamp(), started_at=None, status="planned", plan={**result, "sceneCollision": 2}, track=None)
            record_log(repo, category="robot", action="robot_plan", target=robot_id,
                       detail=f"规划清扫任务（{task_id}）。", actor=actor.identity, role=actor.role)
            return {key: value for key, value in result.items() if key not in {"targetCells", "dockTheta", "targetGroups"}}

    def start(self, actor: Actor, robot_id: str, body: RobotStart) -> Row:
        if actor.role == "guest":
            denied()
        with self.store.transaction(write=True) as repo:
            room = robot_room(repo, robot_id)
            task = self.task(repo, robot_id, body.taskId)
            floor = require(repo, "floor_plan", task["floor_plan_id"])
            if room["floor_plan_id"] != floor["id"]:
                raise DemoError(422, "INVALID_GEOMETRY", "机器人不属于规划户型。")
            check_revision(floor, body.plan_revision, robot=True)
            check_revision(floor, task["plan_revision"], robot=True)
            check_lock(repo, floor["id"])
            if task["status"] != "planned":
                raise DemoError(409, "TASK_ALREADY_STARTED", "该机器人任务已经启动。")
            device = require(repo, "device_instance", robot_id)
            if device["online_status"] == "offline":
                raise DemoError(409, "DEVICE_OFFLINE", "机器人离线。")
            plan = task["plan"]
            if plan.get("sceneCollision") != 2:
                raise DemoError(409, "PLAN_REVISION_MISMATCH", "避障地图已更新，请重新规划。")
            cell = plan["dockCell"]
            initial = device["current_state"]["battery"]
            grid = Grid.from_payload(plan["grid"])
            distances = grid.distances(tuple(cell))
            if any(self.telemetry.travel_cost(2 * distances[tuple(c)]) + DOCK_RESERVE > 100
                   for c in plan["targetCells"]):
                raise DemoError(422, "INSUFFICIENT_RANGE", "有目标格超出满电往返距离，请移动充电桩或缩小清扫范围。")
            # Execution cursor is independent of pose stepIndex (pause, charging and transit).
            plan = {**plan, "cursor": 1, "returnSteps": [distances[tuple(c)] for c in plan["coveragePath"]]}
            prior = [t for t in repo.list("robot_task", robot_id=robot_id)
                     if t["track"] and t["floor_plan_id"] == floor["id"] and t["plan_revision"] == floor["plan_revision"]]
            if prior:
                cell = current_cell(max(prior, key=lambda t: (t["started_at"], t["task_id"])))
            if cell != plan["dockCell"]:
                # A stopped robot is still at its last pose. Return before starting the new route.
                if grid.occupancy[cell[0]][cell[1]]:
                    raise DemoError(409, "ROBOT_STRANDED", "当前位置被障碍占用，请调整户型。")
                path = grid.astar(tuple(cell), tuple(plan["dockCell"]))
                if not path or self.telemetry.travel_cost(len(path) - 1) > initial:
                    raise DemoError(409, "ROBOT_STRANDED", "当前位置无法安全回桩，请检查户型与电量。")
                plan.update(remainingReturn=[list(c) for c in path[1:]], resumeAfterCharge=True, cursor=0)
            task = repo.update("robot_task", task["task_id"], started_at=timestamp(), plan=plan)
            state = "returning" if cell != plan["dockCell"] else "cleaning"
            self.telemetry.pose(repo, task, cell, state, initial_battery=initial,
                                covered=cell if state == "cleaning" and cell in active_targets(plan, []) else None)
            record_log(repo, category="robot", action="robot_start", target=robot_id,
                       detail=f"启动清扫任务（{body.taskId}）。", actor=actor.identity, role=actor.role)
            return {"taskId": body.taskId, "plan_revision": body.plan_revision, "status": "accepted"}

    @staticmethod
    def task(repo: Repository, robot_id: str, task_id: str) -> Row:
        task = require(repo, "robot_task", task_id)
        if task["robot_id"] != robot_id:
            raise DemoError(404, "NOT_FOUND", "该机器人没有此任务。")
        return task

    @staticmethod
    def latest(repo: Repository, robot_id: str, *, active: bool = False) -> Row:
        rows = [task for task in repo.list("robot_task", robot_id=robot_id)
                if task["status"] in ACTIVE or (not active and task["track"] is not None)]
        if not rows:
            raise DemoError(404, "NO_ROBOT_TASK", "机器人没有可用的执行轨迹。")
        return max(rows, key=lambda task: (task["started_at"], task["task_id"]))

    def trajectory(self, role: str, robot_id: str, task_id: str | None) -> Row:
        if role == "guest":
            denied()
        with self.store.transaction() as repo:
            robot_room(repo, robot_id)
            task = self.latest(repo, robot_id) if task_id is None else self.task(repo, robot_id, task_id)
            if task["track"] is None:
                return {"pose": None, "cleanedCells": [], "trace": []}
            return task["track"]

    def set_paused(self, actor: Actor, robot_id: str, paused: bool) -> Row:
        if actor.role == "guest":
            denied()
        with self.store.transaction(write=True) as repo:
            room = robot_room(repo, robot_id)
            task = self.latest(repo, robot_id, active=True)
            check_revision(require(repo, "floor_plan", room["floor_plan_id"]), task["plan_revision"], robot=True)
            desired = "paused" if paused else "cleaning"
            if task["status"] not in ("paused", "cleaning"):
                raise DemoError(409, "INVALID_ROBOT_STATE", "回充时不能暂停或继续清扫。")
            if task["status"] == desired:
                return task["track"]
            if not paused and require(repo, "device_instance", robot_id)["online_status"] == "offline":
                raise DemoError(409, "DEVICE_OFFLINE", "机器人离线。")
            record_log(repo, category="robot", action="robot_pause" if paused else "robot_resume",
                       target=robot_id, detail="暂停清扫" if paused else "继续清扫",
                       actor=actor.identity, role=actor.role)
            return self.telemetry.pose(repo, task, current_cell(task), desired)

    def stop(self, actor: Actor, robot_id: str) -> Row:
        if actor.role == "guest":
            denied()
        with self.store.transaction(write=True) as repo:
            robot_room(repo, robot_id)
            task = self.latest(repo, robot_id, active=True)
            record_log(repo, category="robot", action="robot_stop", target=robot_id,
                       detail=f"停止清扫任务（{task['task_id']}）。", actor=actor.identity, role=actor.role)
            return self.telemetry.pose(repo, task, current_cell(task), "cancelled")

    def recall(self, actor: Actor, robot_id: str) -> Row:
        if actor.role == "guest":
            denied()
        with self.store.transaction(write=True) as repo:
            room = robot_room(repo, robot_id)
            task = self.latest(repo, robot_id)
            floor = require(repo, "floor_plan", task["floor_plan_id"])
            check_revision(floor, task["plan_revision"], robot=True)
            if room["floor_plan_id"] != floor["id"]:
                raise DemoError(422, "INVALID_GEOMETRY", "机器人不属于规划户型。")
            if task["status"] not in ACTIVE:
                check_lock(repo, floor["id"])
            if task["plan"].get("resumeAfterCharge"):
                task = repo.update("robot_task", task["task_id"], plan={**task["plan"], "resumeAfterCharge": False})
            if task["status"] in ("returning", "charging") or (
                task["status"] == "completed" and current_cell(task) == task["plan"]["dockCell"]
            ):
                track = task["track"]
            else:
                track = self.begin_return(repo, task, current_cell(task))
            failed = track["pose"]["state"] == "failed"
            record_log(repo, category="robot", action="robot_recall", target=robot_id,
                       detail=f"召回机器人（{task['task_id']}）。", actor=actor.identity, role=actor.role,
                       level="warning" if failed else "info", status="failed" if failed else "success")
            return track

    def begin_return(self, repo: Repository, task: Row, cell: list[int], *, resume: bool = False) -> Row:
        plan = task["plan"]
        path = Grid.from_payload(plan["grid"]).astar(tuple(cell), tuple(plan["dockCell"]))
        if path is None or self.telemetry.travel_cost(len(path) - 1) > task["track"]["pose"]["battery"]:
            return self.telemetry.pose(repo, task, cell, "failed")
        updated = repo.update("robot_task", task["task_id"],
                              plan={**plan, "resumeAfterCharge": resume, "remainingReturn": [list(step) for step in path[1:]]})
        return self.telemetry.pose(repo, updated, cell, "returning")

    def tick(self) -> None:
        with self.store.transaction(write=True) as repo:
            tasks = [task for status in ACTIVE if status != "paused" for task in repo.list("robot_task", status=status)]
            for task in tasks:
                self.advance(repo, task)

    def advance(self, repo: Repository, task: Row) -> None:
        cell, plan, pose = current_cell(task), task["plan"], task["track"]["pose"]
        state = task["status"]
        if require(repo, "device_instance", task["robot_id"])["online_status"] == "offline":
            self.telemetry.pose(repo, task, cell, "failed")
        elif state == "cleaning":
            cursor = plan["cursor"]
            if len(task["track"]["cleanedCells"]) == plan["reachableTargetCellCount"]:
                self.begin_return(repo, task, cell)
                return
            if cursor >= len(plan["coveragePath"]):
                self.telemetry.pose(repo, task, cell, "failed")
                return
            step = plan["coveragePath"][cursor]
            distance = plan["returnSteps"][cursor]
            cost = self.telemetry.travel_cost(1 + distance) + DOCK_RESERVE
            # A freshly charged outbound leg must reach its first pending target
            # even if the configured threshold is high. The hard reserve always applies.
            low = pose["battery"] < self.low_battery and cursor >= plan.get("transitEnd", 0)
            if low or pose["battery"] + 1e-8 < cost:
                self.begin_return(repo, task, cell, resume=True)
                return
            cleaned = task["track"]["cleanedCells"]
            new_cell = step in active_targets(plan, cleaned) and step not in cleaned
            task = repo.update("robot_task", task["task_id"], plan={**plan, "cursor": cursor + 1})
            self.telemetry.pose(repo, task, step, state, covered=step if new_cell else None)
        elif state == "returning":
            if cell == plan["dockCell"]:
                self.telemetry.pose(repo, task, cell, "charging")
            elif pose["battery"] <= 0 or not plan.get("remainingReturn"):
                self.telemetry.pose(repo, task, cell, "failed")
            else:
                step, *remaining = plan["remainingReturn"]
                updated = repo.update("robot_task", task["task_id"], plan={**plan, "remainingReturn": remaining})
                self.telemetry.pose(repo, updated, step, "returning")
        elif state == "charging":
            if pose["battery"] < 100:
                self.telemetry.pose(repo, task, cell, "charging")
            elif len(task["track"]["cleanedCells"]) == plan["reachableTargetCellCount"]:
                self.telemetry.pose(repo, task, cell, "completed")
            elif not plan.get("resumeAfterCharge"):
                self.telemetry.pose(repo, task, cell, "cancelled")
            else:
                self.resume_from_dock(repo, task)

    def resume_from_dock(self, repo: Repository, task: Row) -> None:
        plan = task["plan"]
        dock = plan["dockCell"]
        cleaned = task["track"]["cleanedCells"]
        pending = set(map(tuple, active_targets(plan, cleaned))) - set(map(tuple, cleaned))
        route = plan["coveragePath"]
        index = next((i for i in range(plan["cursor"], len(route)) if tuple(route[i]) in pending), None)
        if index is None:
            self.telemetry.pose(repo, task, dock, "failed")
            return
        # Go straight to the first missing cell, skipping previously swept connectors.
        path = Grid.from_payload(plan["grid"]).astar(tuple(dock), tuple(route[index]))
        if not path:
            self.telemetry.pose(repo, task, dock, "failed")
            return
        updated = {**plan, "cursor": 1, "resumeAfterCharge": False, "transitEnd": len(path),
                   "coveragePath": [list(c) for c in path] + route[index + 1:],
                   "returnSteps": list(range(len(path))) + plan["returnSteps"][index + 1:]}
        task = repo.update("robot_task", task["task_id"], plan=updated)
        self.telemetry.pose(repo, task, dock, "cleaning", covered=dock if tuple(dock) in pending else None)

    def recover(self, repo: Repository) -> None:
        for status in ACTIVE:
            if status == "paused":
                continue
            for task in repo.list("robot_task", status=status):
                self.telemetry.pose(repo, task, current_cell(task), "failed")

    def history(self, role: str, robot_id: str) -> list[Row]:
        if role == "guest":
            denied()
        with self.store.transaction() as repo:
            robot_room(repo, robot_id)
            rows = [t for t in repo.list("robot_task", robot_id=robot_id) if t["track"]]
            return [{"id": t["task_id"], "start": t["started_at"], "status": t["status"],
                     "revision": t["plan_revision"], "count": len(t["track"]["cleanedCells"]),
                     "total": t["plan"]["reachableTargetCellCount"], "step": t["plan"]["grid"]["cellSizeCm"],
                     "battery": t["track"]["pose"]["battery"], "end": t["plan"].get("lastPoseAt")}
                    for t in sorted(rows, key=lambda t: t["started_at"], reverse=True)[:20]]
