from typing import Annotated, Literal, Self
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, JsonValue, model_validator

Name = Annotated[str, Field(min_length=1, max_length=120)]
Key = Annotated[str, Field(min_length=1, max_length=64)]
DeviceId = Annotated[str, Field(min_length=1, max_length=96)]
RequestId = Annotated[str, Field(min_length=1, max_length=128)]
Positive = Annotated[int, Field(gt=0)]
PlanSize = Annotated[int, Field(ge=100, le=5000)]
GridSize = Annotated[int, Field(ge=10, le=200)]
Length = Annotated[float, Field(gt=0)]
Angle = Annotated[float, Field(ge=0, lt=360)]
Value = bool | int | float | str
Metric = Literal["temperature", "humidity", "illuminance", "occupancy"]
ACTIVE = ("cleaning", "returning", "charging", "paused")
Fault = Literal["offline", "timeout", "timeout_once"]


class Input(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)


class Point(Input):
    x_cm: float
    y_cm: float


class WindowSpan(Input):
    start: float
    end: float


class Wall(Input):
    windows: Annotated[list[WindowSpan], Field(max_length=40)] | None = None
    kind: Literal["solid", "railing"] = "solid"
    id: Key
    start: Point
    end: Point
    thickness_cm: Length


class Opening(Input):
    direction: Literal["auto", "left", "right"] = "auto"
    kind: Literal["swing", "sliding"] = "swing"
    id: Key
    wallId: Key
    start_offset_cm: Annotated[float, Field(ge=0)]
    end_offset_cm: Length
    is_open: bool


class Room(Input):
    id: int
    is_public: bool | None = None
    name: Name
    polygon: Annotated[list[Point], Field(min_length=3)]


class RoomCreate(Input):
    floorPlanId: Positive
    plan_revision: Positive
    name: Name
    polygon: Annotated[list[Point], Field(min_length=3, max_length=32)]
    is_public: bool = False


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


class Zone(Input):
    x: Annotated[float, Field(ge=0)]
    y: Annotated[float, Field(ge=0)]
    width: Length
    height: Length


class FloorplanCreate(Input):
    exclusions: Annotated[list[Zone], Field(max_length=24)] = Field(default_factory=list)
    # Server-generated scene objects may round-trip on create/save but are always recomputed.
    staging: list[dict[str, JsonValue]] = Field(default_factory=list, max_length=201, exclude=True)
    name: Name
    width_cm: PlanSize
    height_cm: PlanSize
    edit_grid_cm: GridSize = 20
    robot_grid_cm: GridSize = 40
    walls: Annotated[list[Wall], Field(max_length=200)] = Field(default_factory=list)
    openings: Annotated[list[Opening], Field(max_length=200)] = Field(default_factory=list)
    rooms: Annotated[list[Room], Field(max_length=200)] = Field(default_factory=list)
    furniture: Annotated[list[PlacedFurniture], Field(max_length=200)] = Field(default_factory=list)
    dock: Dock | None = None


class NewDeviceBinding(Input):
    reuse: bool = False
    furnitureId: Annotated[int, Field(lt=0)]
    deviceId: DeviceId


class FloorplanSave(FloorplanCreate):
    smartSetup: bool = False
    setupPolicy: Literal["preserve", "rebuild", "sensors"] = "preserve"
    newDevices: Annotated[list[NewDeviceBinding], Field(max_length=200)] = Field(default_factory=list)
    detachDeviceIds: Annotated[list[DeviceId], Field(max_length=200)] = Field(default_factory=list)
    id: Positive
    plan_revision: Positive
    edit_grid_cm: GridSize
    robot_grid_cm: GridSize
    walls: Annotated[list[Wall], Field(max_length=200)]
    openings: Annotated[list[Opening], Field(max_length=200)]
    rooms: Annotated[list[Room], Field(max_length=200)]
    furniture: Annotated[list[PlacedFurniture], Field(max_length=200)]
    dock: Dock | None


class FurnitureWrite(Furniture):
    plan_revision: Positive


class FurnitureImport(Input):
    mode: Literal["preview", "append", "replace"] = "append"
    floorPlanId: Positive
    plan_revision: Positive
    furniture: Annotated[list[Furniture], Field(max_length=200)]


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
    model_url: Annotated[str, Field(max_length=512)] | None = None
    default_w_cm: Length
    default_h_cm: Length
    capabilities: Annotated[list[Capability], Field(max_length=32)] = Field(default_factory=list)

    @model_validator(mode="after")
    def safe_model_url(self) -> Self:
        url = self.model_url
        if url is None:
            return self
        message = "模型地址须为 /models/ 下的安全路径或 HTTPS 地址，且以 .glb 或 .gltf 结尾。"
        if any(char.isspace() or ord(char) < 32 for char in url) or any(char in url for char in "\\?#"):
            raise ValueError(message)
        parsed = urlsplit(url)
        local = url.startswith("/models/") and ".." not in parsed.path and "%" not in parsed.path
        remote = url.startswith("https://") and parsed.hostname and parsed.username is None
        if not (local or remote) or not parsed.path.endswith((".glb", ".gltf")):
            raise ValueError(message)
        return self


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
    delay_ms: Annotated[int, Field(ge=0, le=300_000)] = 0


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
    delay_ms: Annotated[int, Field(ge=0, le=300_000)] = 0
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
    username: Key
    password: Annotated[str, Field(min_length=1, max_length=128)]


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
    outdoor_temp: Annotated[float, Field(ge=-50, le=60)] | None = None
    sensor: SensorChange | None = None


class RobotPlan(Input):
    roomOrder: Annotated[list[Positive], Field(max_length=200)] = Field(default_factory=list)
    area: Zone | None = None
    floorPlanId: Positive
    plan_revision: Positive
    targetRoomId: Positive | None = None


class RobotStart(Input):
    taskId: Key
    plan_revision: Positive
