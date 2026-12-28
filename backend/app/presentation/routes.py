from typing import Annotated

from anyio import create_task_group
from fastapi import APIRouter, Depends, Query, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, PositiveInt
from starlette.exceptions import HTTPException
from starlette.requests import HTTPConnection

from ..strategy.contracts import (
    Command, DeviceCreate, DevicePlacement, DeviceTypeInput, EnvContext, EnvRule, FloorplanCreate,
    FloorplanSave, FurnitureImport, FurnitureWrite, Login, ResetDemo, RobotPlan, RobotStart, RoomCreate, SceneRule,
)
from ..strategy.demo import Demo
from ..strategy import archive, household
from ..strategy.errors import DemoError
from ..strategy.permissions import Actor, unauthorized

http = APIRouter(prefix="/api")
ws = APIRouter()
COOKIE = "smart_home_demo"
PositiveFilter = Annotated[int | None, Query(gt=0)]
IdFilters = Annotated[list[PositiveInt] | None, Query(max_length=500)]
Limit = Annotated[int, Query(ge=1, le=1000)]


async def demo(connection: HTTPConnection) -> Demo:
    return connection.app.state.demo


App = Annotated[Demo, Depends(demo)]


def token(connection: HTTPConnection) -> str | None:
    auth = connection.headers.get("authorization")
    if auth is not None:
        scheme, _, value = auth.partition(" ")
        if scheme.lower() != "bearer" or not value:
            raise unauthorized()
        return value
    cookie = connection.cookies.get(COOKIE)
    if cookie is None and connection.scope["type"] == "websocket":
        return connection.query_params.get("token")
    return cookie


async def identity(connection: HTTPConnection, app: App) -> Actor:
    return app.auth.authenticate(token(connection))


Current = Annotated[Actor, Depends(identity)]


async def demo_error(_: Request, error: DemoError) -> JSONResponse:
    return JSONResponse({"error": error.body}, status_code=error.status)


async def request_error(request: Request, error: RequestValidationError) -> JSONResponse:
    fields = [{"field": list(item["loc"]), "message": item["msg"]} for item in error.errors()]
    geometry = request.url.path.split("/")[2:3] in (["floorplans"], ["furniture"], ["rooms"])
    code = "INVALID_GEOMETRY" if geometry and "/jobs" not in request.url.path and request.method in ("POST", "PUT") else "VALIDATION_ERROR"
    return JSONResponse({"error": {"code": code, "message": "请求字段不符合接口契约。",
                                   "details": {"fields": fields}}}, status_code=422)


async def http_error(_: Request, error: HTTPException) -> JSONResponse:
    return JSONResponse({"error": {"code": "NOT_FOUND" if error.status_code == 404 else "HTTP_ERROR",
                                   "message": str(error.detail), "details": {}}}, status_code=error.status_code)


@http.get("/health")
async def health(request: Request, details: bool = False) -> dict:
    if details:
        return {"status": "ok", "database": request.app.state.database}
    return {"status": "ok"}


@http.post("/auth/login")
async def login(body: Login, request: Request, response: Response, app: App) -> dict:
    session = app.auth.login(body.username, body.password)
    response.set_cookie(COOKIE, session["token"], max_age=86400, httponly=True, samesite="lax",
                        secure=request.url.scheme == "https")
    return session


@http.get("/auth/me")
async def me(app: App, actor: Current) -> dict:
    return app.auth.me(actor)


@http.post("/auth/logout", status_code=204)
async def logout(request: Request, app: App) -> Response:
    app.auth.logout(token(request))
    response = Response(status_code=204)
    response.delete_cookie(COOKIE, httponly=True, secure=request.url.scheme == "https")
    return response


@http.get("/logs")
async def logs(
    app: App, actor: Current, category: str | None = None, level: str | None = None,
    q: str | None = None, limit: Limit = 100,
) -> list:
    return app.audit.logs(actor, category, level, q, limit)


@http.get("/logs/export")
async def export_logs(app: App, actor: Current) -> dict:
    return app.audit.export(actor)


@http.post("/demo/reset")
async def reset(body: ResetDemo, app: App, actor: Current) -> dict:
    return app.reset(actor, body.preset)


@http.post("/demo/env-context")
async def env_context(body: EnvContext, app: App, actor: Current) -> dict:
    return app.automation.change_context(actor, body)


@http.get("/floorplans")
async def floorplans(app: App, actor: Current) -> list:
    return app.floorplans.list(actor.role)


@http.post("/floorplans", status_code=201)
async def create_floorplan(body: FloorplanCreate, app: App, actor: Current) -> dict:
    return app.floorplans.create(actor, body)


@http.get("/floorplans/{plan_id}")
async def floorplan(plan_id: int, app: App, actor: Current) -> dict:
    return app.floorplans.get(actor.role, plan_id)


@http.put("/floorplans/{plan_id}")
async def save_floorplan(plan_id: int, body: FloorplanSave, app: App, actor: Current) -> dict:
    return app.floorplans.save(actor, plan_id, body)


@http.get("/rooms")
async def rooms(app: App, actor: Current, floorPlanId: PositiveFilter = None) -> list:
    return app.floorplans.rooms(actor.role, floorPlanId)


@http.post("/rooms", status_code=201)
async def create_room(body: RoomCreate, app: App, actor: Current) -> dict:
    return app.floorplans.create_room(actor, body)


@http.get("/furniture-types")
async def types(app: App, actor: Current) -> list:
    return app.devices.get_types()


@http.post("/furniture-types", status_code=201)
async def create_type(body: DeviceTypeInput, app: App, actor: Current) -> dict:
    return app.devices.write_type(actor, body, update=False)


@http.put("/furniture-types/{type_code}")
async def update_type(type_code: str, body: DeviceTypeInput, app: App, actor: Current) -> dict:
    return app.devices.write_type(actor, body, update=True, path_code=type_code)


@http.get("/furniture")
async def furniture(
    app: App, actor: Current, floorPlanId: PositiveFilter = None, roomId: PositiveFilter = None,
    category: str | None = None, q: str | None = None,
) -> list:
    return app.floorplans.list_furniture(actor.role, floorPlanId, roomId, category, q)


@http.post("/furniture", status_code=201)
async def place_furniture(body: FurnitureWrite, app: App, actor: Current) -> dict:
    return app.floorplans.write_furniture(actor, body, None)


@http.get("/furniture/export")
async def export_furniture(floorPlanId: Annotated[int, Query(gt=0)], app: App, actor: Current) -> dict:
    return app.floorplans.export_furniture(actor, floorPlanId)


@http.post("/furniture/import", status_code=201)
async def import_furniture(body: FurnitureImport, app: App, actor: Current) -> dict:
    return app.floorplans.import_furniture(actor, body)


@http.get("/furniture/{item_id}")
async def furniture_item(item_id: int, app: App, actor: Current) -> dict:
    return app.floorplans.get_furniture(actor.role, item_id)


@http.put("/furniture/{item_id}")
async def update_furniture(item_id: int, body: FurnitureWrite, app: App, actor: Current) -> dict:
    return app.floorplans.write_furniture(actor, body, item_id)


@http.delete("/furniture/{item_id}")
async def delete_furniture(
    item_id: int, plan_revision: Annotated[int, Query(gt=0)], app: App, actor: Current,
) -> dict:
    return app.floorplans.write_furniture(actor, None, item_id, plan_revision)


@http.get("/devices")
async def devices(
    app: App, actor: Current, roomId: PositiveFilter = None, category: str | None = None,
    q: str | None = None, floorPlanId: PositiveFilter = None,
) -> list:
    return app.devices.list(actor.role, roomId, category, q, floorPlanId)


@http.post("/devices", status_code=201)
async def create_device(body: DeviceCreate, app: App, actor: Current) -> dict:
    return app.devices.create(actor, body)


@http.get("/devices/{device_id}")
async def device(device_id: str, app: App, actor: Current) -> dict:
    return app.devices.get(actor.role, device_id)


@http.put("/devices/{device_id}")
async def update_device(device_id: str, body: DevicePlacement, app: App, actor: Current) -> dict:
    return app.devices.update(actor.role, device_id, body)


@http.delete("/devices/{device_id}", status_code=204)
async def delete_device(device_id: str, app: App, actor: Current) -> None:
    app.devices.delete(actor, device_id)


@http.get("/devices/{device_id}/state-logs")
async def state_logs(
    device_id: str, app: App, actor: Current, capability: str | None = None, limit: Limit = 100,
    after: AwareDatetime | None = None, before: AwareDatetime | None = None,
) -> list:
    return app.devices.logs(actor.role, device_id, capability, limit, after, before)


@http.post("/devices/{device_id}/commands", status_code=202)
async def command(device_id: str, body: Command, app: App, actor: Current) -> dict:
    return app.submit_device_command(actor, device_id, body)


@http.delete("/devices/{device_id}/manual-override")
async def release_override(device_id: str, app: App, actor: Current) -> dict:
    return app.release_override(actor, device_id)


@http.get("/commands/{request_id}")
async def command_result(request_id: str, app: App, actor: Current) -> dict:
    return app.command_result(actor, request_id)


@http.get("/state/snapshot")
async def state_snapshot(app: App, actor: Current) -> dict:
    return app.get_state_snapshot(actor.role)


@ws.websocket("/ws/state")
async def state_updates(websocket: WebSocket, app: App, afterSeq: int) -> None:
    # A tab's bearer must take precedence over the browser-wide cookie, as it does for HTTP.
    protocols = websocket.scope["subprotocols"]
    tab_auth = "aurahome" in protocols
    await websocket.accept(subprotocol="aurahome" if tab_auth else None)
    try:
        if tab_auth:
            session = next((p.removeprefix("bearer.") for p in protocols if p.startswith("bearer.")), None)
        else:
            session = token(websocket)
        app.auth.authenticate(session)
    except DemoError as error:
        await websocket.close(code=4401, reason=error.body["code"])
        return

    async def send() -> None:
        try:
            async for item in app.subscribe_state(session, afterSeq):
                await websocket.send_json(item)
        except DemoError as error:
            await websocket.close(code=4401 if error.status == 401 else 4409, reason=error.body["code"])
        except WebSocketDisconnect:
            return
        finally:
            group.cancel_scope.cancel()

    async with create_task_group() as group:
        group.start_soon(send)
        while (await websocket.receive())["type"] != "websocket.disconnect":
            pass
        group.cancel_scope.cancel()


@http.get("/scenes")
async def scenes(app: App, actor: Current) -> list:
    return app.automation.rules(actor.role, "manual")


@http.post("/scenes", status_code=201)
async def create_scene(body: SceneRule, app: App, actor: Current) -> dict:
    return app.automation.write_rule(actor, "manual", body)


@http.get("/scenes/{scene_id}")
async def scene(scene_id: int, app: App, actor: Current) -> dict:
    return app.automation.read_rule(actor.role, "manual", scene_id)


@http.put("/scenes/{scene_id}")
async def update_scene(scene_id: int, body: SceneRule, app: App, actor: Current) -> dict:
    return app.automation.write_rule(actor, "manual", body, scene_id)


@http.delete("/scenes/{scene_id}", status_code=204)
async def delete_scene(scene_id: int, app: App, actor: Current) -> None:
    app.automation.delete_rule(actor, "manual", scene_id)


@http.post("/scenes/{scene_id}/runs", status_code=202)
async def new_run(scene_id: int, app: App, actor: Current) -> dict:
    return app.automation.run_scene(actor, scene_id)


@http.get("/scene-runs")
async def runs(app: App, actor: Current, sceneId: IdFilters = None,
               limit: Annotated[int | None, Query(ge=1, le=1000)] = None) -> list:
    return app.automation.runs(actor.role, scene_ids=sceneId, limit=limit)


@http.get("/scene-runs/{run_id}")
async def run(run_id: str, app: App, actor: Current) -> dict:
    return app.automation.runs(actor.role, run_id)


@http.get("/env/latest")
async def latest_env(app: App, actor: Current, roomId: PositiveFilter = None) -> dict:
    return app.automation.latest_environment(actor.role, roomId)


@http.get("/env/rules")
async def env_rules(app: App, actor: Current) -> list:
    return app.automation.rules(actor.role, "environment")


@http.post("/env/rules", status_code=201)
async def create_env_rule(body: EnvRule, app: App, actor: Current) -> dict:
    return app.automation.write_rule(actor, "environment", body)


@http.get("/env/rules/{rule_id}")
async def env_rule(rule_id: int, app: App, actor: Current) -> dict:
    return app.automation.read_rule(actor.role, "environment", rule_id)


@http.put("/env/rules/{rule_id}")
async def update_env_rule(rule_id: int, body: EnvRule, app: App, actor: Current) -> dict:
    return app.automation.write_rule(actor, "environment", body, rule_id)


@http.delete("/env/rules/{rule_id}", status_code=204)
async def delete_env_rule(rule_id: int, app: App, actor: Current) -> None:
    app.automation.delete_rule(actor, "environment", rule_id)


@http.get("/env/logs")
async def env_logs(
    app: App, actor: Current, ruleId: IdFilters = None, limit: Limit = 100, roomId: PositiveFilter = None,
) -> list:
    return app.automation.environment_logs(actor.role, ruleId, limit, roomId)


@http.post("/robots/{robot_id}/plan", status_code=201)
async def plan_task(robot_id: str, body: RobotPlan, app: App, actor: Current) -> dict:
    return app.robots.plan(actor, robot_id, body)


@http.post("/robots/{robot_id}/tasks", status_code=202)
async def start_task(robot_id: str, body: RobotStart, app: App, actor: Current) -> dict:
    return app.robots.start(actor, robot_id, body)


@http.post("/robots/{robot_id}/pause")
async def pause_task(robot_id: str, app: App, actor: Current) -> dict:
    return app.robots.set_paused(actor, robot_id, True)


@http.post("/robots/{robot_id}/resume")
async def resume_task(robot_id: str, app: App, actor: Current) -> dict:
    return app.robots.set_paused(actor, robot_id, False)


@http.post("/robots/{robot_id}/stop")
async def stop_task(robot_id: str, app: App, actor: Current) -> dict:
    return app.robots.stop(actor, robot_id)


@http.post("/robots/{robot_id}/return", status_code=202)
async def return_task(robot_id: str, app: App, actor: Current) -> dict:
    return app.robots.recall(actor, robot_id)


@http.get("/robots/{robot_id}/trajectory")
async def trajectory(robot_id: str, app: App, actor: Current, taskId: str | None = None) -> dict:
    return app.robots.trajectory(actor.role, robot_id, taskId)


@http.get("/floorplans/{plan_id}/mode")
async def current_mode(plan_id: int, app: App, actor: Current) -> dict:
    return app.automation.mode(actor, plan_id)


@http.delete("/floorplans/{plan_id}/mode")
async def exit_mode(plan_id: int, app: App, actor: Current) -> dict:
    return app.automation.mode(actor, plan_id, clear=True)


@http.get("/floorplans/{plan_id}/backup")
async def backup(plan_id: int, app: App, actor: Current) -> dict:
    return archive.export_home(app, actor, plan_id)


@http.post("/restore", status_code=201)
async def restore(body: archive.Archive, app: App, actor: Current) -> dict:
    return archive.restore_home(app, actor, body)


@http.delete("/floorplans/{plan_id}", status_code=204)
async def remove_home(plan_id: int, plan_revision: int, app: App, actor: Current) -> None:
    archive.delete_home(app, actor, plan_id, plan_revision)


@http.delete("/furniture-types/{code}", status_code=204)
async def remove_type(code: str, app: App, actor: Current) -> None:
    app.devices.delete_type(actor, code)


@http.get("/robots/{robot_id}/history")
async def cleaning_history(robot_id: str, app: App, actor: Current) -> list:
    return app.robots.history(actor.role, robot_id)


@http.get("/floorplans/{plan_id}/jobs")
async def list_jobs(plan_id: int, app: App, actor: Current) -> list:
    return household.manage_jobs(app, actor, plan_id)


@http.post("/floorplans/{plan_id}/jobs")
async def add_job(plan_id: int, body: household.Job, app: App, actor: Current) -> list:
    return household.manage_jobs(app, actor, plan_id, body)


@http.put("/floorplans/{plan_id}/jobs/{job_id}")
async def update_job(plan_id: int, job_id: int, body: household.Job, app: App, actor: Current) -> list:
    return household.manage_jobs(app, actor, plan_id, body, job_id)


@http.delete("/floorplans/{plan_id}/jobs/{job_id}")
async def delete_job(plan_id: int, job_id: int, app: App, actor: Current) -> list:
    return household.manage_jobs(app, actor, plan_id, job_id=job_id)


@http.get("/floorplans/{plan_id}/energy")
async def consumption(plan_id: int, app: App, actor: Current) -> dict:
    return household.energy(app, actor, plan_id)


@http.put("/devices/{device_id}/watts")
async def watts(device_id: str, body: household.Rating, app: App, actor: Current) -> dict:
    return household.set_rating(app, actor, device_id, body.watts)


@http.get("/floorplans/{plan_id}/previous")
async def previous_layout(plan_id: int, app: App, actor: Current) -> dict:
    if actor.role != "admin":
        archive.denied()
    with app.store.transaction() as repo:
        last = repo.get("previous_layout", plan_id)
        if not last:
            raise DemoError(404, "NO_HISTORY", "尚未保存过户型修改。")
        return last["archive"]
