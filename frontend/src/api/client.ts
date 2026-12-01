import type {
  CommandResult,
  DeviceProjection,
  DeviceType,
  EnvLogItem,
  EnvSample,
  FloorPlanSnapshot,
  PlacedFurniture,
  RobotPlanResponse,
  Role,
  RuleItem,
  SceneRun,
  Season,
  StateLogItem,
  StateSnapshot,
  WsEvent,
} from '../types/smarthome'

export class ApiError extends Error {
  status: number
  code: string
  details: Record<string, unknown>

  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

let activeRole: Role = 'admin'

export function setApiRole(role: Role) {
  activeRole = role
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('X-Demo-Role', activeRole)
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  const res = await fetch(path, { ...init, headers })
  if (res.status === 204) {
    return undefined as T
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = data?.error ?? {}
    throw new ApiError(res.status, err.code ?? 'HTTP_ERROR', err.message ?? `请求失败 (${res.status})`, err.details ?? {})
  }
  return data as T
}

export const api = {
  login: (role: Role) =>
    request<{ token: string; role: Role }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ role }),
    }),
  getFloorplans: () => request<FloorPlanSnapshot[]>('/api/floorplans'),
  getFloorplan: (id: number) => request<FloorPlanSnapshot>(`/api/floorplans/${id}`),
  saveFloorplan: (plan: FloorPlanSnapshot) =>
    request<FloorPlanSnapshot>(`/api/floorplans/${plan.id}`, {
      method: 'PUT',
      body: JSON.stringify(plan),
    }),
  createFloorplan: (body: Omit<FloorPlanSnapshot, 'id' | 'plan_revision'>) =>
    request<FloorPlanSnapshot>('/api/floorplans', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getTypes: () => request<DeviceType[]>('/api/furniture-types'),
  createType: (body: DeviceType) =>
    request<DeviceType>('/api/furniture-types', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  placeFurniture: (body: Omit<PlacedFurniture, 'id' | 'deviceId'> & { plan_revision: number }) =>
    request<PlacedFurniture & { plan_revision: number }>('/api/furniture', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteFurniture: (itemId: number, planRevision: number) =>
    request<{ plan_revision: number }>(`/api/furniture/${itemId}?plan_revision=${planRevision}`, {
      method: 'DELETE',
    }),
  exportFurniture: (floorPlanId: number) =>
    request<{ floorPlanId: number; plan_revision: number; furniture: PlacedFurniture[] }>(
      `/api/furniture/export?floorPlanId=${floorPlanId}`,
    ),
  importFurniture: (body: {
    floorPlanId: number
    plan_revision: number
    furniture: Array<Omit<PlacedFurniture, 'id' | 'deviceId'>>
  }) =>
    request<FloorPlanSnapshot>('/api/furniture/import', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getDevices: () => request<DeviceProjection[]>('/api/devices'),
  createDevice: (body: {
    deviceId: string
    type_code: string
    name: string
    furnitureId?: number | null
    roomId?: number | null
  }) =>
    request<DeviceProjection>('/api/devices', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getStateLogs: (deviceId: string, limit = 30) =>
    request<StateLogItem[]>(`/api/devices/${encodeURIComponent(deviceId)}/state-logs?limit=${limit}`),

  sendCommand: (deviceId: string, capability: string, value: boolean | number | string, requestId: string) =>
    request<CommandResult>(`/api/devices/${encodeURIComponent(deviceId)}/commands`, {
      method: 'POST',
      body: JSON.stringify({ requestId, deviceId, capability, value }),
    }),
  releaseOverride: (deviceId: string) =>
    request<DeviceProjection>(`/api/devices/${encodeURIComponent(deviceId)}/manual-override`, {
      method: 'DELETE',
    }),

  getStateSnapshot: () => request<StateSnapshot>('/api/state/snapshot'),

  getScenes: () => request<RuleItem[]>('/api/scenes'),
  runScene: (sceneId: number) =>
    request<SceneRun>(`/api/scenes/${sceneId}/runs`, { method: 'POST' }),
  getSceneRuns: () => request<SceneRun[]>('/api/scene-runs'),

  getEnvLatest: () =>
    request<{ season: Season; outdoor_temp: number; envSamples: EnvSample[] }>('/api/env/latest'),
  getEnvRules: () => request<RuleItem[]>('/api/env/rules'),
  updateEnvRule: (rule: RuleItem) =>
    request<RuleItem>(`/api/env/rules/${rule.id}`, {
      method: 'PUT',
      body: JSON.stringify(rule),
    }),
  getEnvLogs: (limit = 20) => request<EnvLogItem[]>(`/api/env/logs?limit=${limit}`),

  resetDemo: (preset: 'full' | 'blank') =>
    request<{ preset: string }>('/api/demo/reset', {
      method: 'POST',
      body: JSON.stringify({ preset }),
    }),
  updateEnvContext: (body: {
    season?: Season
    outdoor_temp?: number
    sensor?: { sensorId: string; value?: boolean | number; offline?: boolean }
  }) =>
    request<{ season: Season; outdoor_temp: number; envSamples: EnvSample[] }>('/api/demo/env-context', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  planRobot: (robotId: string, floorPlanId: number, plan_revision: number, targetRoomId: number | null = null) =>
    request<RobotPlanResponse>(`/api/robots/${encodeURIComponent(robotId)}/plan`, {
      method: 'POST',
      body: JSON.stringify({ floorPlanId, plan_revision, targetRoomId }),
    }),
  startRobot: (robotId: string, taskId: string, plan_revision: number) =>
    request<{ taskId: string; status: string }>(`/api/robots/${encodeURIComponent(robotId)}/tasks`, {
      method: 'POST',
      body: JSON.stringify({ taskId, plan_revision }),
    }),
  stopRobot: (robotId: string) =>
    request<{ status: string }>(`/api/robots/${encodeURIComponent(robotId)}/stop`, { method: 'POST' }),
  returnRobot: (robotId: string) =>
    request<{ status: string }>(`/api/robots/${encodeURIComponent(robotId)}/return`, { method: 'POST' }),
}

export function openStateSocket(
  afterSeq: number,
  onEvent: (ev: WsEvent) => void,
  onClose: (code: number) => void,
  onOpen: () => void,
): WebSocket {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const url = `${proto}//${window.location.host}/ws/state?afterSeq=${afterSeq}`
  const ws = new WebSocket(url)
  ws.onopen = onOpen
  ws.onmessage = (msg) => {
    try {
      const parsed = JSON.parse(msg.data) as WsEvent
      onEvent(parsed)
    } catch {
      // ignore malformed frame
    }
  }
  ws.onclose = (ev) => onClose(ev.code)
  return ws
}
