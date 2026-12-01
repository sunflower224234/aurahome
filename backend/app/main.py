import asyncio
import os
from contextlib import asynccontextmanager
from math import isfinite
from pathlib import Path

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from starlette.exceptions import HTTPException

from .control.commands import CommandControl
from .control.errors import DemoError
from .control.stream import StateStream, StreamSignal
from .control.telemetry import TelemetryControl
from .data.repository import SqlStore
from .presentation.routes import demo_error, http, http_error, request_error, ws
from .strategy.demo import Demo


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
                workers = [group.create_task(loop()) for loop in
                           (demo.command_loop, demo.environment_loop, demo.robot_loop)]
                try:
                    yield
                finally:
                    for worker in workers:
                        worker.cancel()
        finally:
            store.engine.dispose()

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
    app.include_router(http)
    app.include_router(ws)
    return app


app = create_app()
