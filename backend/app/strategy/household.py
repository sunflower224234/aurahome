"""Weekly household jobs and estimated energy from recorded switch transitions."""
from datetime import datetime, timedelta, timezone
from typing import Annotated

from pydantic import Field

from ..control.errors import DemoError
from .audit import record_log
from .contracts import DeviceId, Input, Positive, RobotPlan, RobotStart
from .errors import denied, require
from .permissions import Actor, device_room
from .robots import robot_room

LOCAL = timezone(timedelta(hours=8))
BOT = Actor("admin", "scheduler", "scheduler", "定时任务", "")


class Job(Input):
    clock: Annotated[str, Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")]
    weekdays: Annotated[list[Annotated[int, Field(ge=0, le=6)]], Field(min_length=1, max_length=7)]
    scene_id: Positive | None = None
    robot_id: DeviceId | None = None
    enabled: bool = True


class Rating(Input):
    watts: Annotated[float, Field(gt=0, le=100000)]


def manage_jobs(app, actor, plan_id, body=None, job_id=None):
    if actor.role != "admin":
        denied()
    with app.store.transaction(write=body is not None or job_id is not None) as repo:
        require(repo, "floor_plan", plan_id)
        if job_id and require(repo, "home_schedule", job_id)["floor_plan_id"] != plan_id:
            denied()
        if body:
            if bool(body.scene_id) == bool(body.robot_id):
                raise DemoError(422, "INVALID_JOB", "每个任务请选择一个场景或机器人。")
            if body.robot_id:
                room = robot_room(repo, body.robot_id)
            else:
                scene = app.automation.get_rule(repo, "manual", body.scene_id)
                room = device_room(repo, require(repo, "device_instance", scene["actions_config"][0]["deviceId"]))
            if room["floor_plan_id"] != plan_id:
                denied()
            if job_id:
                repo.update("home_schedule", job_id, **body.model_dump())
            else:
                repo.add("home_schedule", floor_plan_id=plan_id, **body.model_dump())
        elif job_id:
            repo.delete("home_schedule", id=job_id)
        return repo.list("home_schedule", floor_plan_id=plan_id)


def run_due(app):
    now = datetime.now(LOCAL)
    date, clock = now.date().isoformat(), now.strftime("%H:%M")
    with app.store.transaction() as repo:
        due = [j["id"] for j in repo.list("home_schedule", clock=clock, enabled=True)
               if now.weekday() in j["weekdays"] and j["last_day"] != date]
    for job_id in due:
        # Claim a calendar occurrence before dispatch, even across service restarts.
        with app.store.transaction(write=True) as repo:
            job = repo.get("home_schedule", job_id)
            if (not job or job["last_day"] == date or not job["enabled"] or job["clock"] != clock
                    or now.weekday() not in job["weekdays"]):
                continue
            plan = require(repo, "floor_plan", job["floor_plan_id"])
            repo.update("home_schedule", job_id, last_day=date, result="已提交")
        try:
            if job["scene_id"]:
                run = app.automation.run_scene(BOT, job["scene_id"])
                message = "条件未满足" if run["status"] == "skipped" else "已触发场景"
            else:
                task = app.robots.plan(BOT, job["robot_id"], RobotPlan(
                    floorPlanId=plan["id"], plan_revision=plan["plan_revision"]))
                app.robots.start(BOT, job["robot_id"], RobotStart(
                    taskId=task["taskId"], plan_revision=plan["plan_revision"]))
                message = "已启动清扫"
        except DemoError as error:
            message = "未执行 · " + str(error)
        with app.store.transaction(write=True) as repo:
            if repo.get("home_schedule", job_id):
                repo.update("home_schedule", job_id, result=message[:256])
                record_log(repo, category="scene", action="schedule", target=str(job_id),
                           detail=message, actor=BOT.identity, role=BOT.role)


def set_rating(app, actor, device_id, watts):
    if actor.role != "admin":
        denied()
    with app.store.transaction(write=True) as repo:
        device = require(repo, "device_instance", device_id)
        if "power" not in device["current_state"]:
            raise DemoError(422, "INVALID_DEVICE", "设备没有电源开关。")
        if repo.get("power_rating", device_id):
            repo.update("power_rating", device_id, watts=watts)
        else:
            repo.add("power_rating", device_id=device_id, watts=watts)
        return {"watts": watts}


def energy(app, actor, plan_id):
    if actor.role == "guest":
        denied()
    now = datetime.now(LOCAL)
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    days = [today - timedelta(days=i) for i in range(6, -1, -1)]
    rows = []
    with app.store.transaction() as repo:
        require(repo, "floor_plan", plan_id)
        mode = repo.get("house_mode", plan_id)
        for device in repo.list("device_instance"):
            room = device_room(repo, device)
            if room["floor_plan_id"] != plan_id or type(device["current_state"].get("power")) is not bool:
                continue
            key = device["device_id"]
            custom = repo.get("power_rating", key)
            watts = custom["watts"] if custom else {"ac": 1200, "lamp": 12}.get(device["type_code"], 50)
            logs = repo.list("state_log", device_id=key, capability="power")
            values = [0.0]*7
            saved = 0
            events = [(datetime.fromisoformat(l["sampled_at"]), l["value"]) for l in logs]
            if not events and device["current_state"]["power"]:
                events.append((datetime.fromisoformat(device["updated_at"]), True))
            for (start, on), (end, _) in zip(events, events[1:] + [(now, False)]):
                if not on or end <= days[0]:
                    continue
                for i, day in enumerate(days):
                    seconds = (min(end, day + timedelta(days=1)) - max(start, day)).total_seconds()
                    values[i] += max(0, seconds) * watts / 3600000
            # Counterfactual only for devices switched off by the current away run.
            if mode and mode["name"] == "离家模式" and len(events) >= 2 and not events[-1][1] and events[-2][1]:
                last = repo.list("command_log", device_id=key, capability="power", status="success", newest=True, limit=1)
                if (last and last[0]["actor"].startswith(f"rule:{mode['scene_id']}:")
                        and last[0]["accepted_at"] >= mode["started_at"]):
                    saved = max(0, (now-events[-1][0]).total_seconds()) * watts / 3600000
            rows.append({"id": key, "name": device["name"], "room": room["name"], "watts": watts,
                         "daily": values, "saved": saved})
    return {"days": [d.strftime("%m/%d") for d in days], "devices": rows}
