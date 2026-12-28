from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager, contextmanager
from datetime import UTC, datetime
from typing import Any, Protocol

from sqlalchemy import create_engine, delete, event, func, or_, select
from sqlalchemy.engine import URL
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from .models import (
    Base, DeviceInstance, EnvLog, EnvSample, FurnitureInstance, RobotTask, Room, SceneRun, StateEvent, StreamHead, SystemLog,
)

Row = dict[str, Any]
TABLES = {model.__tablename__: model for model in Base.__subclasses__()}


def timestamp(at: datetime | None = None) -> str:
    utc = datetime.now(UTC) if at is None else at.astimezone(UTC)
    return utc.isoformat(timespec="milliseconds").replace("+00:00", "Z")


class Repository(Protocol):
    def get(self, table: str, key: int | str) -> Row | None: ...
    def list(
        self, table: str, *, newest: bool = False, limit: int | None = None, **where: Any,
    ) -> list[Row]: ...
    def add(self, table: str, **fields: Any) -> Row: ...
    def update(self, table: str, key: int | str, **fields: Any) -> Row: ...
    def delete(self, table: str, **where: Any) -> None: ...
    def emit(self, kind: str, entity_id: str, payload: Row, ts: str) -> None: ...
    def events_after(self, seq: int) -> list[Row]: ...
    def layout_rows(self, plan_ids: list[int], public_only: bool) -> list[tuple[Row, Row | None, str | None]]: ...
    def latest_robot_tracks(self) -> list[Row]: ...
    def latest_robot_task(self, robot_id: str, statuses: tuple[str, ...] | None) -> Row | None: ...
    def recent_runs(self, scene_ids: list[int] | None, limit: int | None) -> list[Row]: ...
    def environment_logs(self, rule_ids: list[int] | None, limit: int, room_id: int | None = None) -> list[Row]: ...
    def latest_samples(self) -> list[Row]: ...
    def prune_samples(self, before: str, limit: int) -> int: ...
    def system_logs(
        self, *, include_auth: bool, category: str | None = None, level: str | None = None,
        q: str | None = None, limit: int | None = None,
    ) -> list[Row]: ...
    def invalidate_stream(self) -> None: ...


class Store(Protocol):
    def transaction(self, *, write: bool = False) -> AbstractContextManager[Repository]: ...


class SqlRepository:
    def __init__(self, session: Session, event_limit: int):
        self.session = session
        self.event_limit = event_limit
        self.stream_changed = False

    @staticmethod
    def fields(record: Base) -> Row:
        return {column.key: getattr(record, column.key) for column in record.__table__.columns}

    def get(self, table: str, key: int | str) -> Row | None:
        record = self.session.get(TABLES[table], key)
        return self.fields(record) if record is not None else None

    def list(
        self, table: str, *, newest: bool = False, limit: int | None = None, **where: Any,
    ) -> list[Row]:
        model = TABLES[table]
        key = next(iter(model.__table__.primary_key.columns))
        statement = select(model).filter_by(**where).order_by(key.desc() if newest else key)
        if limit is not None:
            statement = statement.limit(limit)
        return [self.fields(record) for record in self.session.scalars(statement)]

    def add(self, table: str, **fields: Any) -> Row:
        record = TABLES[table](**fields)
        self.session.add(record)
        self.session.flush()
        return self.fields(record)

    def update(self, table: str, key: int | str, **fields: Any) -> Row:
        record = self.session.get_one(TABLES[table], key)
        for name, value in fields.items():
            setattr(record, name, value)
        self.session.flush()
        return self.fields(record)

    def delete(self, table: str, **where: Any) -> None:
        self.session.execute(delete(TABLES[table]).filter_by(**where))

    def emit(self, kind: str, entity_id: str, payload: Row, ts: str) -> None:
        self.stream_changed = True
        head = self.session.get_one(StreamHead, 1)
        head.seq += 1
        self.add("state_event", seq=head.seq, type=kind, entity_id=entity_id, payload=payload, ts=ts)
        cutoff = head.seq - self.event_limit
        if cutoff > head.replay_floor:
            self.session.execute(delete(StateEvent).where(StateEvent.seq <= cutoff))
            head.replay_floor = cutoff

    def events_after(self, seq: int) -> list[Row]:
        statement = select(StateEvent).where(StateEvent.seq > seq).order_by(StateEvent.seq).limit(256)
        return [self.fields(record) for record in self.session.scalars(statement)]

    def layout_rows(self, plan_ids: list[int], public_only: bool) -> list[tuple[Row, Row | None, str | None]]:
        query = (select(Room, FurnitureInstance, DeviceInstance.device_id)
                 .outerjoin(FurnitureInstance, FurnitureInstance.room_id == Room.id)
                 .outerjoin(DeviceInstance, DeviceInstance.furniture_id == FurnitureInstance.id)
                 .where(Room.floor_plan_id.in_(plan_ids))
                 .order_by(Room.id, FurnitureInstance.id))
        if public_only:
            query = query.where(Room.is_public.is_(True))
        return [(self.fields(room), self.fields(item) if item is not None else None, device_id)
                for room, item, device_id in self.session.execute(query)]

    def prune_samples(self, before: str, limit: int) -> int:
        # Keep the most recent reading even for a sensor that stopped reporting.
        latest = select(func.max(EnvSample.id)).group_by(EnvSample.sensor_id)
        expired = select(EnvSample.id).where(
            EnvSample.sampled_at < before, EnvSample.id.not_in(latest)
        ).order_by(EnvSample.id).limit(limit)
        ids = list(self.session.scalars(expired))
        if ids:
            self.session.execute(delete(EnvSample).where(EnvSample.id.in_(ids)))
        return len(ids)

    def latest_robot_tracks(self) -> list[Row]:
        # Rank lightweight IDs first. Avoid reading every historical grid and trace on reconnect.
        position = func.row_number().over(
            partition_by=RobotTask.robot_id, order_by=(RobotTask.started_at.desc(), RobotTask.task_id.desc()),
        )
        ranked = select(RobotTask.task_id, position.label("position")).where(RobotTask.track.is_not(None)).subquery()
        query = (select(RobotTask.track).join(ranked, ranked.c.task_id == RobotTask.task_id)
                 .where(ranked.c.position == 1).order_by(RobotTask.robot_id))
        return list(self.session.scalars(query))

    def latest_robot_task(self, robot_id: str, statuses: tuple[str, ...] | None) -> Row | None:
        query = select(RobotTask).where(RobotTask.robot_id == robot_id, RobotTask.track.is_not(None))
        if statuses is not None:
            query = query.where(RobotTask.status.in_(statuses))
        task = self.session.scalar(query.order_by(RobotTask.started_at.desc(), RobotTask.task_id.desc()).limit(1))
        return self.fields(task) if task is not None else None

    def recent_runs(self, scene_ids: list[int] | None, limit: int | None) -> list[Row]:
        query = select(SceneRun).order_by(SceneRun.started_at.desc(), SceneRun.run_id.desc())
        if scene_ids is not None:
            query = query.where(SceneRun.scene_id.in_(scene_ids))
        return [self.fields(row) for row in self.session.scalars(query.limit(limit))]

    def environment_logs(self, rule_ids: list[int] | None, limit: int, room_id: int | None = None) -> list[Row]:
        query = select(EnvLog)
        if room_id is not None:
            query = query.where(or_(EnvLog.room_id == room_id, EnvLog.room_id.is_(None)))
        if rule_ids is not None:
            query = query.where(EnvLog.rule_id.in_(rule_ids))
        return [self.fields(row) for row in self.session.scalars(query.order_by(EnvLog.id.desc()).limit(limit))]

    def latest_samples(self) -> list[Row]:
        ids = select(func.max(EnvSample.id)).group_by(EnvSample.sensor_id)
        statement = select(EnvSample).where(EnvSample.id.in_(ids)).order_by(EnvSample.id)
        return [self.fields(record) for record in self.session.scalars(statement)]

    def system_logs(
        self, *, include_auth: bool, category: str | None = None, level: str | None = None,
        q: str | None = None, limit: int | None = None,
    ) -> list[Row]:
        statement = select(SystemLog).order_by(SystemLog.created_at.desc(), SystemLog.id.desc())
        if not include_auth:
            statement = statement.where(SystemLog.category != "auth")
        if category is not None:
            statement = statement.where(SystemLog.category == category)
        if level is not None:
            statement = statement.where(SystemLog.level == level)
        if q:
            statement = statement.where(or_(*(
                column.icontains(q, autoescape=True)
                for column in (SystemLog.actor, SystemLog.action, SystemLog.target, SystemLog.detail)
            )))
        if limit is not None:
            statement = statement.limit(limit)
        return [self.fields(record) for record in self.session.scalars(statement)]

    def invalidate_stream(self) -> None:
        self.stream_changed = True
        head = self.session.get_one(StreamHead, 1)
        self.delete("state_event")
        head.seq += 1
        head.replay_floor = head.seq


class SqlStore:
    def __init__(self, url: str | URL, event_limit: int = 2048, notify: Callable[[], None] | None = None):
        options = {"poolclass": StaticPool} if url in {"sqlite://", "sqlite:///:memory:"} else {}
        if isinstance(url, URL) and url.drivername == "mysql+pymysql":
            options = {"pool_pre_ping": True, "connect_args": {"connect_timeout": 2, "read_timeout": 5}}
        self.engine = create_engine(url, **options)
        self.sqlite = self.engine.dialect.name == "sqlite"
        self.event_limit = event_limit
        self.notify = notify
        if self.sqlite:
            event.listen(self.engine, "connect", self.configure_sqlite)

    @staticmethod
    def configure_sqlite(connection: Any, _: Any) -> None:
        connection.isolation_level = None
        cursor = connection.cursor()
        cursor.execute("PRAGMA busy_timeout = 5000")
        cursor.execute("PRAGMA journal_mode = WAL")
        cursor.execute("PRAGMA foreign_keys = ON")
        cursor.close()

    def initialize(self) -> None:
        Base.metadata.create_all(self.engine)
        if self.sqlite:
            with self.engine.begin() as connection:
                connection.exec_driver_sql("BEGIN IMMEDIATE")
                columns = connection.exec_driver_sql("PRAGMA table_info(device_type)")
                if "model_url" not in {column.name for column in columns}:
                    connection.exec_driver_sql("ALTER TABLE device_type ADD COLUMN model_url VARCHAR(512)")
        with self.transaction(write=True) as repo:
            if repo.get("stream_head", 1) is None:
                repo.add("stream_head", id=1, seq=0, replay_floor=0)

    @contextmanager
    def transaction(self, *, write: bool = False) -> Iterator[SqlRepository]:
        with Session(self.engine) as session, session.begin():
            if self.sqlite:
                session.connection().exec_driver_sql("BEGIN IMMEDIATE" if write else "BEGIN")
            elif write:
                # One household: serialize mutations with the stream head row.
                session.execute(select(StreamHead).where(StreamHead.id == 1).with_for_update())
            repository = SqlRepository(session, self.event_limit)
            yield repository
        if repository.stream_changed and self.notify is not None:
            self.notify()

    def close(self) -> None:
        self.engine.dispose()
