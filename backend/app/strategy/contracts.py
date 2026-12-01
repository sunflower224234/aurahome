from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, JsonValue, model_validator

Name = Annotated[str, Field(min_length=1, max_length=120)]
Key = Annotated[str, Field(min_length=1, max_length=64)]
DeviceId = Annotated[str, Field(min_length=1, max_length=96)]
RequestId = Annotated[str, Field(min_length=1, max_length=128)]
Positive = Annotated[int, Field(gt=0)]
Length = Annotated[float, Field(gt=0)]
Angle = Annotated[float, Field(ge=0, lt=360)]
Value = bool | int | float | str
Metric = Literal["temperature", "humidity", "illuminance", "occupancy"]
Role = Literal["admin", "member", "guest"]
Fault = Literal["offline", "timeout", "timeout_once"]


class Input(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)


class Point(Input):
    x_cm: float
    y_cm: float


class Wall(Input):
    id: Key
    start: Point
    end: Point
    thickness_cm: Length


class Opening(Input):
    id: Key
    wallId: Key
    start_offset_cm: Annotated[float, Field(ge=0)]
    end_offset_cm: Length
    is_open: bool


class Room(Input):
    id: int
    name: Name
    polygon: Annotated[list[Point], Field(min_length=3)]


class Dock(Point):
    id: Key
    rot_deg: Angle = 0


class Furniture(Point):
    roomId: int
    type_code: Key
    name: Name
    w_cm: Length
    h_cm: Length
    rot_deg: Angle = 0
    blocks_robot: bool = False


class PlacedFurniture(Furniture):
    id: int
    deviceId: DeviceId | None = None


class FloorplanCreate(Input):
    name: Name
    width_cm: Positive
    height_cm: Positive
    edit_grid_cm: Positive = 20
    robot_grid_cm: Positive = 40
    walls: list[Wall] = Field(default_factory=list)
    openings: list[Opening] = Field(default_factory=list)
    rooms: list[Room] = Field(default_factory=list)
    furniture: list[PlacedFurniture] = Field(default_factory=list)
    dock: Dock | None = None


class FloorplanSave(FloorplanCreate):
    id: Positive
    plan_revision: Positive
    edit_grid_cm: Positive
    robot_grid_cm: Positive
    walls: list[Wall]
    openings: list[Opening]
    rooms: list[Room]
    furniture: list[PlacedFurniture]
    dock: Dock | None


class FurnitureWrite(Furniture):
    plan_revision: Positive


class FurnitureImport(Input):
    floorPlanId: Positive
    plan_revision: Positive
    furniture: list[Furniture]


class NumericRange(Input):
    min: float
    max: float
    step: Length | None = None


class Capability(Input):
    cap_key: Key
    data_type: Literal["boolean", "integer", "number", "enum"]
    range_or_enum: NumericRange | list[str] | None = None
    default_value: Value
    unit: Annotated[str, Field(max_length=24)] | None = None
    writable: bool = True


class DeviceTypeInput(Input):
    type_code: Key
    display_name: Name
    category: Key
    icon_url: Annotated[str, Field(max_length=512)] | None = None
    default_w_cm: Length
    default_h_cm: Length
    capabilities: list[Capability] = Field(default_factory=list)


class DevicePlacement(Input):
    name: Name
    furnitureId: Positive | None = None
    roomId: Positive | None = None
    fault: Fault | None = None

    @model_validator(mode="after")
    def one_location(self) -> Self:
        if (self.furnitureId is None) == (self.roomId is None):
            raise ValueError("设备须绑定一件家具或直接关联一个房间")
        return self


class DeviceCreate(DevicePlacement):
    deviceId: DeviceId
    type_code: Key


class Command(Input):
    requestId: RequestId
    deviceId: DeviceId
    capability: Key
    value: JsonValue


class Condition(Input):
    metric: Metric
    op: Literal["lt", "lte", "gt", "gte", "eq", "ne"]
    value: bool | int | float


class DirectAction(Input):
    deviceId: DeviceId
    capability: Key
    value: Value
    delay_ms: Annotated[int, Field(ge=0)] = 0


class ComfortParams(Input):
    summer_base: float = 26
    winter_base: float = 20
    summer_outdoor_reference: float = 34
    winter_outdoor_reference: float = 8
    summer_indoor_reference: float = 30
    winter_indoor_reference: float = 18
    outdoor_coefficient: float = 0.1
    indoor_coefficient: float = -0.2
    humidity_threshold: Annotated[float, Field(ge=0, le=100)] = 70
    humidity_adjustment: Annotated[float, Field(ge=0)] = 1
    high_humidity_action: Literal["lower_target", "dry"] = "lower_target"


class DynamicAction(Input):
    deviceId: DeviceId
    calculator: Literal["comfort_temperature"]
    delay_ms: Annotated[int, Field(ge=0)] = 0
    params: ComfortParams = Field(default_factory=ComfortParams)


class Rule(Input):
    name: Name
    scope: Literal["room", "home"] = "room"
    roomId: Positive | None = None
    priority: int = 0
    enabled: bool = True
    condition_config: list[Condition] = Field(default_factory=list)
    actions_config: Annotated[list[DirectAction | DynamicAction], Field(min_length=1)]
    id: Positive | None = None
    revision: Positive | None = None
    trigger_type: Literal["manual", "environment"] | None = None


class SceneRule(Rule):
    source: Literal["scene"] = "scene"


class EnvRule(Rule):
    source: Literal["automation", "safety"] = "automation"


class Login(Input):
    role: Role


class ResetDemo(Input):
    preset: Literal["full", "blank"] = "full"


class SensorChange(Input):
    sensorId: DeviceId
    value: bool | int | float | None = None
    offline: bool | None = None

    @model_validator(mode="after")
    def has_change(self) -> Self:
        if self.value is None and self.offline is None:
            raise ValueError("请提供传感器数值或离线状态")
        return self


class EnvContext(Input):
    season: Literal["summer", "winter", "spring_autumn"] | None = None
    outdoor_temp: float | None = None
    sensor: SensorChange | None = None


class RobotPlan(Input):
    floorPlanId: Positive
    plan_revision: Positive
    targetRoomId: Positive | None = None


class RobotStart(Input):
    taskId: Key
    plan_revision: Positive
