import asyncio
import logging
import os
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager
from math import isfinite
from pathlib import Path

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.requests import Request
from starlette.exceptions import HTTPException

from .control.commands import CommandControl
from .control.errors import DemoError
from .control.stream import StateStream, StreamSignal
from .control.telemetry import TelemetryControl
from .data.repository import SqlStore
from .presentation.routes import demo_error, http, http_error, request_error, ws
from .strategy.demo import Demo


async def supervise(worker: Callable[[], Awaitable[None]]) -> None:
    while True:
        try:
            await worker()
        except asyncio.CancelledError:
            raise
        except Exception:
            logging.exception("后台任务 %s 执行失败，稍后重试。", worker.__name__)
            await asyncio.sleep(0.25)
        else:
            return


async def internal_error(_: Request, error: Exception) -> JSONResponse:
    logging.error("请求处理失败。", exc_info=error)
    return JSONResponse({"error": {"code": "INTERNAL_ERROR", "message": "服务器内部错误，请稍后重试。",
                                   "details": {}}}, status_code=500)


def create_app(
    database_url: str | None = None, *, event_limit: int = 2048,
    override_minutes: float | None = None, low_battery: float | None = None,
) -> FastAPI:
    default_db = Path(__file__).resolve().parents[1] / "demo.sqlite3"
    url = database_url or os.getenv("DATABASE_URL", f"sqlite:///{default_db.as_posix()}")
    if override_minutes is None:
        override_minutes = float(os.getenv("DEMO_MANUAL_OVERRIDE_MINUTES", "30"))
    if low_battery is None:
        low_battery = float(os.getenv("DEMO_ROBOT_LOW_BATTERY", "20"))
    if event_limit < 1 or not isfinite(override_minutes) or not 0 < override_minutes or not 0 <= low_battery <= 100:
        raise ValueError("无效的演示运行参数")
    retention_days = int(os.getenv("DEMO_SAMPLE_RETENTION_DAYS", "0"))
    if not 0 <= retention_days <= 36500:
        raise ValueError("DEMO_SAMPLE_RETENTION_DAYS 须为 0 到 36500 的整数")
    signal = StreamSignal()
    store = SqlStore(url, event_limit, signal.notify)
    demo = Demo(store, CommandControl(), TelemetryControl(), StateStream(store, signal),
                override_minutes=override_minutes, low_battery=low_battery)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        try:
            store.initialize()
            demo.initialize()
            demo.automation.sample_and_evaluate()
            async with asyncio.TaskGroup() as group:
                workers = [group.create_task(supervise(loop)) for loop in
                           (demo.command_loop, demo.environment_loop, demo.robot_loop)]
                if retention_days:
                    async def cleanup_samples():
                        await demo.cleanup_samples(retention_days)
                    workers.append(group.create_task(supervise(cleanup_samples)))
                try:
                    yield
                finally:
                    for worker in workers:
                        worker.cancel()
        finally:
            store.close()

    app = FastAPI(title="智能家居 Demo", version="1.0.0", lifespan=lifespan)
    app.state.demo = demo
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[origin.strip() for origin in os.getenv("DEMO_CORS_ORIGINS", "").split(",") if origin.strip()],
        allow_origin_regex=r"http://(?:localhost|127\.0\.0\.1)(?::\d+)?",
        allow_credentials=True, allow_methods=["*"], allow_headers=["*"],
    )
    app.add_exception_handler(DemoError, demo_error)
    app.add_exception_handler(RequestValidationError, request_error)
    app.add_exception_handler(HTTPException, http_error)
    app.add_exception_handler(Exception, internal_error)
    app.include_router(http)
    app.include_router(ws)
    return app


app = create_app()
