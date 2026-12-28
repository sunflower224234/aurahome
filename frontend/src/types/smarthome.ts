export type Role = 'admin' | 'member' | 'guest'
export type Season = 'summer' | 'winter' | 'spring_autumn'
export type TimeOfDay = 'morning' | 'afternoon' | 'sunset' | 'night'
export type CapabilityDataType = 'boolean' | 'integer' | 'number' | 'enum'

export interface UserProfile {
  username: string
  displayName: string
  role: Role
}

export interface AuthSession {
  token: string
  role: Role
  expiresAt: string
  user: UserProfile
}

export interface SystemLogItem {
  id: number
  created_at: string
  category: string
  level: string
  actor: string
  role: string
  action: string
  target: string
  detail: string
  status: string
}

export interface SystemLogFilters {
  category?: string
  level?: string
  q?: string
  limit?: number
}

export interface Point {
  x_cm: number
  y_cm: number
}

export interface Wall {
  windows?: Array<{start:number; end:number}> | null
  kind?: 'solid' | 'railing'
  id: string
  start: Point
  end: Point
  thickness_cm: number
}

export interface Opening {
  direction?: 'auto' | 'left' | 'right'
  kind?: 'swing' | 'sliding'
  id: string
  wallId: string
  start_offset_cm: number
  end_offset_cm: number
  is_open: boolean
}

export interface Room {
  is_public: boolean
  id: number
  name: string
  polygon: Point[]
}

export interface Dock {
  id: string
  x_cm: number
  y_cm: number
  rot_deg: number
}

export interface PlacedFurniture {
  id: number
  roomId: number
  type_code: string
  name: string
  x_cm: number
  y_cm: number
  w_cm: number
  h_cm: number
  rot_deg: number
  blocks_robot: boolean
  deviceId: string | null
}

export interface Zone { x:number; y:number; width:number; height:number }
export interface Selection { area?: Zone | null; roomOrder?: number[] }
export interface FloorPlanSnapshot {
  exclusions?: Zone[]
  staging?: Array<{ id: string; kind: 'plant' | 'tv' | 'cabinet'; x: number; y: number; w: number; h: number; rotation: number }>
  smartSetup?: boolean
  setupPolicy?: 'preserve' | 'rebuild' | 'sensors'
  id: number
  name: string
  plan_revision: number
  width_cm: number
  height_cm: number
  edit_grid_cm: number
  robot_grid_cm: number
  walls: Wall[]
  openings: Opening[]
  rooms: Room[]
  furniture: PlacedFurniture[]
  dock: Dock | null
}

export interface NumericRange {
  min: number
  max: number
  step?: number | null
}

export interface CapabilitySpec {
  cap_key: string
  data_type: CapabilityDataType
  range_or_enum: NumericRange | string[] | null
  default_value: boolean | number | string
  unit: string | null
  writable: boolean
}

export interface DeviceType {
  type_code: string
  display_name: string
  category: string
  icon_url: string | null
  model_url?: string | null
  default_w_cm: number
  default_h_cm: number
  capabilities: CapabilitySpec[]
}

export interface DeviceProjection {
  deviceId: string
  type_code: string
  online_status: 'online' | 'offline'
  current_state: Record<string, boolean | number | string>
  manual_override_until: string | null
  updatedAt: string
  name?: string
  furnitureId?: number | null
  roomId?: number | null
  floorPlanId?: number
  fault?: string | null
}

export interface EnvSample {
  sensorId: string
  roomId: number
  metric: 'temperature' | 'humidity' | 'illuminance' | 'occupancy'
  value: boolean | number
  unit: string | null
  quality: 'valid' | 'stale'
  sampledAt: string
}

export interface RobotPose {
  robotId: string
  taskId: string
  floorPlanId: number
  plan_revision: number
  stepIndex: number
  x: number
  y: number
  theta: number
  battery: number
  state: 'cleaning' | 'returning' | 'charging' | 'paused' | 'cancelled' | 'completed' | 'failed'
  coveredCell: [number, number] | null
}

export interface RobotTrack {
  pose: RobotPose
  cleanedCells: [number, number][]
  trace: [number, number][]
}

export interface RobotPlanResponse {
  selection?: Selection
  taskId: string
  robotId: string
  floorPlanId: number
  plan_revision: number
  targetRoomId: number | null
  grid: {
    rows: number
    cols: number
    cellSizeCm: number
    robotRadiusCm: number
    occupancy: number[][]
    blockedEdges: Array<{ from: [number, number]; to: [number, number] }>
  }
  dockCell: [number, number]
  coveragePath: [number, number][]
  returnPath: [number, number][]
  reachableTargetCellCount: number
}

export interface CommandResult {
  requestId: string
  deviceId: string
  capability: string
  value: boolean | number | string
  source: string
  status: 'accepted' | 'success' | 'failed' | 'timeout'
  finishedAt?: string
  error?: { code: string; message: string; details: Record<string, unknown> } | null
}

export interface StateSnapshot {
  seq: number
  devices: DeviceProjection[]
  envSamples: EnvSample[]
  robotTracks: RobotTrack[]
}

export interface WsEvent {
  type: 'device_state' | 'command_result' | 'env_sample' | 'robot_pose' | 'plan_changed'
  seq: number
  ts: string
  entityId: string
  payload: unknown
}

export interface RuleCondition {
  metric: 'temperature' | 'humidity' | 'illuminance' | 'occupancy'
  op: 'lt' | 'lte' | 'gt' | 'gte' | 'eq' | 'ne'
  value: boolean | number
}

export interface RuleItem {
  id: number
  name: string
  scope: 'room' | 'home'
  roomId: number | null
  priority: number
  revision: number
  trigger_type: 'manual' | 'environment'
  source: string
  condition_config: RuleCondition[]
  actions_config: Array<Record<string, unknown>>
  enabled: boolean
}

export type RuleDraft = Omit<RuleItem, 'id' | 'revision'> & { id?: number; revision?: number }

export interface SceneRun {
  runId: string
  sceneId: number
  revision: number
  status: string
  startedAt: string
  inputs: Record<string, unknown>
  actions: Array<{
    index: number
    deviceId: string
    status: string
    reason: string
    dueAt: string
    commands: string[]
    inputs: Record<string, unknown>
  }>
}

export interface EnvLogItem {
  id: number
  ruleId: number
  roomId: number | null
  revision: number
  loggedAt: string
  status: string
  reason: string
  inputs: Record<string, unknown>
  actions: Array<{
    deviceId: string
    capability?: string
    value?: unknown
    status: string
    reason: string
  }>
}

export interface StateLogItem {
  source?: 'user' | 'scene' | 'automation' | 'safety' | 'sample'
  deviceId: string
  capability: string
  value: boolean | number | string
  sampledAt: string
}
