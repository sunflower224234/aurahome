from uuid import uuid4

from ..control.errors import DemoError
from ..control.telemetry import TelemetryControl
from ..data.repository import Repository, Row, Store, timestamp
from .audit import record_log
from .contracts import RobotPlan, RobotStart
from .errors import denied, require
from .floorplans import ACTIVE, check_lock, check_revision, snapshot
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
            paths = make_paths(data, target)
            task_id = f"task-{uuid4().hex}"
            result = {"taskId": task_id, "robotId": robot_id, **body.model_dump(), **paths}
            repo.add("robot_task", task_id=task_id, robot_id=robot_id, floor_plan_id=plan["id"],
                     plan_revision=body.plan_revision, target_room_id=body.targetRoomId,
                     created_at=timestamp(), started_at=None, status="planned", plan=result, track=None)
            record_log(repo, category="robot", action="robot_plan", target=robot_id,
                       detail=f"规划清扫任务（{task_id}）。", actor=actor.identity, role=actor.role)
            return {key: value for key, value in result.items() if key not in {"targetCells", "dockTheta"}}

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
            cell = plan["dockCell"]
            initial = device["current_state"]["battery"]
            task = repo.update("robot_task", task["task_id"], started_at=timestamp())
            self.telemetry.pose(repo, task, cell, "cleaning", initial_battery=initial,
                                covered=cell if cell in plan["targetCells"] else None)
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

    def stop(self, actor: Actor, robot_id: str) -> Row:
        if actor.role == "guest":
            denied()
        with self.store.transaction(write=True) as repo:
            robot_room(repo, robot_id)
            task = self.latest(repo, robot_id, active=True)
            record_log(repo, category="robot", action="robot_stop", target=robot_id,
                       detail=f"停止清扫任务（{task['task_id']}）。", actor=actor.identity, role=actor.role)
            return self.telemetry.pose(repo, task, current_cell(task), "completed")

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

    def begin_return(self, repo: Repository, task: Row, cell: list[int]) -> Row:
        plan = task["plan"]
        path = Grid.from_payload(plan["grid"]).astar(tuple(cell), tuple(plan["dockCell"]))
        if path is None:
            return self.telemetry.pose(repo, task, cell, "failed")
        updated = repo.update("robot_task", task["task_id"],
                              plan={**plan, "remainingReturn": [list(step) for step in path[1:]]})
        return self.telemetry.pose(repo, updated, cell, "returning")

    def tick(self) -> None:
        with self.store.transaction(write=True) as repo:
            tasks = [task for status in ACTIVE for task in repo.list("robot_task", status=status)]
            for task in tasks:
                self.advance(repo, task)

    def advance(self, repo: Repository, task: Row) -> None:
        cell, plan, pose = current_cell(task), task["plan"], task["track"]["pose"]
        state = task["status"]
        if require(repo, "device_instance", task["robot_id"])["online_status"] == "offline":
            self.telemetry.pose(repo, task, cell, "failed")
        elif state == "cleaning":
            next_index = pose["stepIndex"] + 1
            if pose["battery"] < self.low_battery or next_index == len(plan["coveragePath"]):
                self.begin_return(repo, task, cell)
            else:
                step = plan["coveragePath"][next_index]
                new_cell = step in plan["targetCells"] and step not in task["track"]["cleanedCells"]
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
        else:
            self.telemetry.pose(repo, task, cell, "completed" if pose["battery"] >= 100 else "charging")

    def recover(self, repo: Repository) -> None:
        for status in ACTIVE:
            for task in repo.list("robot_task", status=status):
                self.telemetry.pose(repo, task, current_cell(task), "failed")
