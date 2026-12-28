from datetime import datetime
from typing import Any

from sqlalchemy import JSON, BigInteger, CheckConstraint, DateTime, Double, ForeignKey, Index, Integer, String, UniqueConstraint, false
from sqlalchemy.dialects.mysql import DATETIME, VARCHAR
from sqlalchemy.engine import Dialect
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from sqlalchemy.types import TypeDecorator


class Base(DeclarativeBase):
    type_annotation_map = {float: Double()}


class UtcTimestamp(TypeDecorator[str]):
    impl = DateTime
    cache_ok = True

    def load_dialect_impl(self, dialect: Dialect):
        return dialect.type_descriptor(DATETIME(fsp=3) if dialect.name == "mysql" else DateTime())

    def process_bind_param(self, value: str | None, dialect: Dialect) -> datetime | None:
        return datetime.fromisoformat(value).replace(tzinfo=None) if value is not None else None

    def process_result_value(self, value: datetime | None, dialect: Dialect) -> str | None:
        return value.isoformat(timespec="milliseconds") + "Z" if value is not None else None


def opaque_key(length: int) -> String:
    return String(length).with_variant(VARCHAR(length, collation="utf8mb4_0900_bin"), "mysql")


class UserAccount(Base):
    __tablename__ = "user_account"
    username: Mapped[str] = mapped_column(opaque_key(64), primary_key=True)
    display_name: Mapped[str] = mapped_column(String(120))
    role: Mapped[str] = mapped_column(String(16))
    password_hash: Mapped[str] = mapped_column(String(256))
    is_active: Mapped[bool]
    created_at: Mapped[str] = mapped_column(UtcTimestamp())


class UserSession(Base):
    __tablename__ = "user_session"
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    username: Mapped[str] = mapped_column(ForeignKey("user_account.username", ondelete="CASCADE"))
    role: Mapped[str] = mapped_column(String(16))
    created_at: Mapped[str] = mapped_column(UtcTimestamp())
    expires_at: Mapped[str] = mapped_column(UtcTimestamp())
    revoked: Mapped[bool] = mapped_column(default=False, server_default=false())


class SystemLog(Base):
    __tablename__ = "system_log"
    id: Mapped[int] = mapped_column(primary_key=True)
    created_at: Mapped[str] = mapped_column(UtcTimestamp(), index=True)
    category: Mapped[str] = mapped_column(String(24), index=True)
    level: Mapped[str] = mapped_column(String(12))
    actor: Mapped[str] = mapped_column(String(96))
    role: Mapped[str] = mapped_column(String(16))
    action: Mapped[str] = mapped_column(String(64))
    target: Mapped[str] = mapped_column(String(120))
    detail: Mapped[str] = mapped_column(String(512))
    status: Mapped[str] = mapped_column(String(16))


class DeviceType(Base):
    __tablename__ = "device_type"
    type_code: Mapped[str] = mapped_column(opaque_key(64), primary_key=True)
    display_name: Mapped[str] = mapped_column(String(120))
    category: Mapped[str] = mapped_column(String(64))
    icon_url: Mapped[str | None] = mapped_column(String(512))
    model_url: Mapped[str | None] = mapped_column(String(512), nullable=True)
    default_w_cm: Mapped[float]
    default_h_cm: Mapped[float]


class CapabilitySpec(Base):
    __tablename__ = "capability_spec"
    __table_args__ = (UniqueConstraint("type_code", "cap_key"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    type_code: Mapped[str] = mapped_column(ForeignKey("device_type.type_code", ondelete="CASCADE"))
    cap_key: Mapped[str] = mapped_column(opaque_key(64))
    data_type: Mapped[str] = mapped_column(String(16))
    range_or_enum: Mapped[Any] = mapped_column(JSON(none_as_null=True), nullable=True)
    default_value: Mapped[Any] = mapped_column(JSON, nullable=False)
    unit: Mapped[str | None] = mapped_column(String(24))
    writable: Mapped[bool]


class FloorPlan(Base):
    __tablename__ = "floor_plan"
    __table_args__ = {"sqlite_autoincrement": True}
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    plan_revision: Mapped[int]
    width_cm: Mapped[int]
    height_cm: Mapped[int]
    edit_grid_cm: Mapped[int]
    robot_grid_cm: Mapped[int]
    walls_and_openings_json: Mapped[dict] = mapped_column(JSON)
    dock_pose_json: Mapped[dict | None] = mapped_column(JSON(none_as_null=True))


class Room(Base):
    __tablename__ = "room"
    __table_args__ = {"sqlite_autoincrement": True}
    id: Mapped[int] = mapped_column(primary_key=True)
    floor_plan_id: Mapped[int] = mapped_column(ForeignKey("floor_plan.id"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    polygon_json: Mapped[list] = mapped_column(JSON)
    is_public: Mapped[bool]


class FurnitureInstance(Base):
    __tablename__ = "furniture_instance"
    __table_args__ = {"sqlite_autoincrement": True}
    id: Mapped[int] = mapped_column(primary_key=True)
    room_id: Mapped[int] = mapped_column(ForeignKey("room.id"), index=True)
    type_code: Mapped[str] = mapped_column(ForeignKey("device_type.type_code"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    x_cm: Mapped[float]
    y_cm: Mapped[float]
    w_cm: Mapped[float]
    h_cm: Mapped[float]
    rot_deg: Mapped[float]
    blocks_robot: Mapped[bool]


class DeviceInstance(Base):
    __tablename__ = "device_instance"
    __table_args__ = (CheckConstraint("(furniture_id IS NULL) <> (room_id IS NULL)", name="device_binding"),)
    device_id: Mapped[str] = mapped_column(opaque_key(96), primary_key=True)
    type_code: Mapped[str] = mapped_column(ForeignKey("device_type.type_code"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    furniture_id: Mapped[int | None] = mapped_column(ForeignKey("furniture_instance.id"), unique=True)
    room_id: Mapped[int | None] = mapped_column(ForeignKey("room.id"), index=True)
    online_status: Mapped[str] = mapped_column(String(8))
    current_state: Mapped[dict] = mapped_column(JSON)
    manual_override_until: Mapped[str | None] = mapped_column(UtcTimestamp())
    updated_at: Mapped[str] = mapped_column(UtcTimestamp())
    fault: Mapped[str | None] = mapped_column(String(16))


class StateLog(Base):
    __tablename__ = "state_log"
    __table_args__ = (Index("ix_state_log_device_sample", "device_id", "sampled_at"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    device_id: Mapped[str] = mapped_column(ForeignKey("device_instance.device_id", ondelete="CASCADE"))
    capability: Mapped[str] = mapped_column(opaque_key(64))
    value: Mapped[Any] = mapped_column(JSON, nullable=False)
    sampled_at: Mapped[str] = mapped_column(UtcTimestamp())


class CommandLog(Base):
    __tablename__ = "command_log"
    __table_args__ = (Index("ix_command_pending", "status", "order_id"),)
    order_id: Mapped[int] = mapped_column(primary_key=True)
    request_id: Mapped[str] = mapped_column(opaque_key(128), unique=True)
    device_id: Mapped[str] = mapped_column(ForeignKey("device_instance.device_id", ondelete="CASCADE"), index=True)
    actor: Mapped[str] = mapped_column(String(96))
    fingerprint: Mapped[str] = mapped_column(String(64))
    capability: Mapped[str] = mapped_column(opaque_key(64))
    value: Mapped[Any] = mapped_column(JSON, nullable=False)
    source: Mapped[str] = mapped_column(String(12))
    status: Mapped[str] = mapped_column(String(12))
    accepted_at: Mapped[str] = mapped_column(UtcTimestamp())
    finished_at: Mapped[str | None] = mapped_column(UtcTimestamp())
    error: Mapped[dict | None] = mapped_column(JSON(none_as_null=True))


class SceneRule(Base):
    __tablename__ = "scene_rule"
    __table_args__ = {"sqlite_autoincrement": True}
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    scope: Mapped[str] = mapped_column(String(12))
    room_id: Mapped[int | None] = mapped_column(ForeignKey("room.id"), index=True)
    priority: Mapped[int]
    revision: Mapped[int]
    trigger_type: Mapped[str] = mapped_column(String(16), index=True)
    source: Mapped[str] = mapped_column(String(12))
    condition_config: Mapped[list] = mapped_column(JSON)
    actions_config: Mapped[list] = mapped_column(JSON)
    enabled: Mapped[bool]


class ScenePreset(Base):
    """Only rules installed by the application can be regenerated by smart setup."""
    __tablename__ = "scene_preset"
    rule_id: Mapped[int] = mapped_column(ForeignKey("scene_rule.id", ondelete="CASCADE"), primary_key=True)


class SceneRun(Base):
    __tablename__ = "scene_run"
    run_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    scene_id: Mapped[int | None] = mapped_column(ForeignKey("scene_rule.id", ondelete="SET NULL"), index=True)
    revision: Mapped[int]
    status: Mapped[str] = mapped_column(String(20), index=True)
    started_at: Mapped[str] = mapped_column(UtcTimestamp(), index=True)
    inputs: Mapped[dict] = mapped_column(JSON)
    progress: Mapped[list] = mapped_column(JSON)


class EnvSample(Base):
    __tablename__ = "env_sample"
    __table_args__ = (Index("ix_env_sensor_sample", "sensor_id", "sampled_at"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    sensor_id: Mapped[str] = mapped_column(String(96))
    room_id: Mapped[int] = mapped_column(ForeignKey("room.id", ondelete="CASCADE"), index=True)
    metric: Mapped[str] = mapped_column(String(16))
    value: Mapped[Any] = mapped_column(JSON, nullable=False)
    unit: Mapped[str | None] = mapped_column(String(12))
    quality: Mapped[str] = mapped_column(String(8))
    sampled_at: Mapped[str] = mapped_column(UtcTimestamp())


class EnvLog(Base):
    __tablename__ = "env_log"
    id: Mapped[int] = mapped_column(primary_key=True)
    rule_id: Mapped[int] = mapped_column(Integer, index=True)
    revision: Mapped[int]
    room_id: Mapped[int | None] = mapped_column(Integer)
    logged_at: Mapped[str] = mapped_column(UtcTimestamp())
    decision: Mapped[dict] = mapped_column(JSON)


class RobotTask(Base):
    __tablename__ = "robot_task"
    task_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    robot_id: Mapped[str] = mapped_column(ForeignKey("device_instance.device_id", ondelete="CASCADE"), index=True)
    floor_plan_id: Mapped[int] = mapped_column(ForeignKey("floor_plan.id"), index=True)
    plan_revision: Mapped[int]
    target_room_id: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[str] = mapped_column(UtcTimestamp())
    started_at: Mapped[str | None] = mapped_column(UtcTimestamp())
    status: Mapped[str] = mapped_column(String(16), index=True)
    plan: Mapped[dict] = mapped_column(JSON)
    track: Mapped[dict | None] = mapped_column(JSON(none_as_null=True))


class StateEvent(Base):
    __tablename__ = "state_event"
    seq: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    type: Mapped[str] = mapped_column(String(16))
    ts: Mapped[str] = mapped_column(UtcTimestamp())
    entity_id: Mapped[str] = mapped_column(String(96))
    payload: Mapped[dict] = mapped_column(JSON)


class StreamHead(Base):
    __tablename__ = "stream_head"
    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    seq: Mapped[int] = mapped_column(BigInteger)
    replay_floor: Mapped[int] = mapped_column(BigInteger)


class DemoContext(Base):
    __tablename__ = "demo_context"
    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    preset: Mapped[str] = mapped_column(String(8))
    season: Mapped[str] = mapped_column(String(16))
    outdoor_temp: Mapped[float]
    sensors: Mapped[dict] = mapped_column(JSON)


class HouseMode(Base):
    __tablename__ = "house_mode"
    floor_plan_id: Mapped[int] = mapped_column(ForeignKey("floor_plan.id", ondelete="CASCADE"), primary_key=True)
    scene_id: Mapped[int] = mapped_column(ForeignKey("scene_rule.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(120))
    started_at: Mapped[str] = mapped_column(UtcTimestamp())

class PreviousLayout(Base):
    __tablename__ = "previous_layout"
    floor_plan_id: Mapped[int] = mapped_column(ForeignKey("floor_plan.id", ondelete="CASCADE"), primary_key=True)
    archive: Mapped[dict] = mapped_column(JSON)


class Schedule(Base):
    __tablename__ = "home_schedule"
    __table_args__ = {"sqlite_autoincrement": True}
    id: Mapped[int] = mapped_column(primary_key=True)
    floor_plan_id: Mapped[int] = mapped_column(ForeignKey("floor_plan.id", ondelete="CASCADE"))
    scene_id: Mapped[int | None] = mapped_column(ForeignKey("scene_rule.id", ondelete="CASCADE"))
    robot_id: Mapped[str | None] = mapped_column(ForeignKey("device_instance.device_id", ondelete="CASCADE"))
    weekdays: Mapped[list] = mapped_column(JSON)
    clock: Mapped[str] = mapped_column(String(5))
    enabled: Mapped[bool]
    last_day: Mapped[str | None] = mapped_column(String(10))
    result: Mapped[str | None] = mapped_column(String(256))


class PowerRating(Base):
    __tablename__ = "power_rating"
    device_id: Mapped[str] = mapped_column(ForeignKey("device_instance.device_id", ondelete="CASCADE"), primary_key=True)
    watts: Mapped[float]
