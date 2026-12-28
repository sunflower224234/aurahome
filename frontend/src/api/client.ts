import { readTabValue, writeTabValue } from '../utils/tabStorage'
import type {
  AuthSession,
  CommandResult,
  DeviceProjection,
  DeviceType,
  EnvLogItem,
  EnvSample,
  FloorPlanSnapshot,
  PlacedFurniture,
  RobotPlanResponse,
  RobotTrack,
  RuleDraft,
  RuleItem,
  SceneRun,
  Season,
  StateLogItem,
  StateSnapshot,
  SystemLogFilters,
  SystemLogItem,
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

const AUTH_TOKEN_KEY = 'aurahome_auth_token'
const LOGIN_PATH = '/api/auth/login'
let authVersion = 0
let unauthorizedHandler: (() => void) | undefined

export function setAuthToken(token: string | null) {
  ++authVersion
  writeTabValue(AUTH_TOKEN_KEY, token)
}

export function getAuthToken() {
  return readTabValue(AUTH_TOKEN_KEY)
}

export function setUnauthorizedHandler(fn: () => void) {
  unauthorizedHandler = fn
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  const version = authVersion
  const token = getAuthToken()
  if (token) headers.set('Authorization', `Bearer ${token}`)
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  const res = await fetch(path, { ...init, headers, credentials: 'include' })
  if (res.status === 401 && path !== LOGIN_PATH && version === authVersion) {
    setAuthToken(null)
    unauthorizedHandler?.()
  }
  if (res.status === 204) {
    return undefined as T
  }
  if (!res.ok) {
    const data = res.headers.get('content-type')?.includes('application/json') ? await res.json() : null
    const err = data?.error
    throw new ApiError(res.status, err?.code ?? 'HTTP_ERROR', err?.message ?? `请求失败 (${res.status})`, err?.details)
  }
  return res.json() as Promise<T>
}

// Keep requests small even for a large set of rules. Select the newest rows across batches.
async function recentHistory<T>(
  path: string, key: 'ruleId' | 'sceneId', ids: number[], limit: number, newest: (a: T, b: T) => number,
  roomId?: number,
): Promise<T[]> {
  const batches: Promise<T[]>[] = []
  for (let start = 0; start < ids.length; start += 100) {
    const params = new URLSearchParams({ limit: String(limit) })
    if (roomId !== undefined) params.set('roomId', String(roomId))
    for (const id of ids.slice(start, start + 100)) params.append(key, String(id))
    batches.push(request<T[]>(`${path}?${params}`))
  }
  return (await Promise.all(batches)).flat().sort(newest).slice(0, limit)
}

export const api = {
  getDatabase: () => request<{ database: { engine: 'mysql' | 'sqlite'; fallback: boolean } }>('/api/health?details=true'),
  me: () => request<Omit<AuthSession, 'token'> & { authenticated: true }>('/api/auth/me'),
  login: (username: string, password: string) =>
    request<AuthSession>(LOGIN_PATH, {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  logout: () => request<void>('/api/auth/logout', { method: 'POST' }),
  getSystemLogs: ({ category, level, q, limit = 100 }: SystemLogFilters = {}) => {
    const params = new URLSearchParams({ limit: String(limit) })
    if (category) params.set('category', category)
    if (level) params.set('level', level)
    if (q) params.set('q', q)
    return request<SystemLogItem[]>(`/api/logs?${params}`)
  },
  exportSystemLogs: () => request<{ exportedAt: string; count: number; logs: SystemLogItem[] }>('/api/logs/export'),
  getHouseMode: (id: number) => request<{ mode: string }>('/api/floorplans/' + id + '/mode'),
  clearHouseMode: (id: number) => request<{ mode: string }>('/api/floorplans/' + id + '/mode', { method: 'DELETE' }),
  getFloorplans: () => request<FloorPlanSnapshot[]>('/api/floorplans'),
  saveFloorplan: (
    plan: FloorPlanSnapshot,
    newDevices: Array<{ furnitureId: number; deviceId: string; reuse: boolean }>,
    detachDeviceIds: string[],
  ) => request<FloorPlanSnapshot>(`/api/floorplans/${plan.id}`, {
    method: 'PUT',
    body: JSON.stringify({
      ...plan, newDevices, detachDeviceIds,
      furniture: plan.furniture.map((f) => f.id < 0 && f.deviceId ? { ...f, deviceId: null } : f),
    }),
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

  exportFurniture: (floorPlanId: number) =>
    request<{ floorPlanId: number; plan_revision: number; furniture: PlacedFurniture[] }>(
      `/api/furniture/export?floorPlanId=${floorPlanId}`,
    ),
  importFurniture: (body: {
    mode: 'preview' | 'append' | 'replace'
    floorPlanId: number
    plan_revision: number
    furniture: Array<Omit<PlacedFurniture, 'id' | 'deviceId'>>
  }) =>
    request<{ added: number; skipped: number; conflicts: number; replaced: number; appendError?: string; replaceError?: string }>('/api/furniture/import', {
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
  getCommand: (requestId: string) => request<CommandResult>(`/api/commands/${encodeURIComponent(requestId)}`),
  releaseOverride: (deviceId: string) =>
    request<DeviceProjection>(`/api/devices/${encodeURIComponent(deviceId)}/manual-override`, {
      method: 'DELETE',
    }),

  getStateSnapshot: () => request<StateSnapshot>('/api/state/snapshot'),

  getScenes: () => request<RuleItem[]>('/api/scenes'),
  runScene: (sceneId: number) =>
    request<SceneRun>(`/api/scenes/${sceneId}/runs`, { method: 'POST' }),
  getSceneRuns: (ids: number[]) => recentHistory<SceneRun>('/api/scene-runs', 'sceneId', ids, 4,
    (a, b) => b.startedAt.localeCompare(a.startedAt) || b.runId.localeCompare(a.runId)),

  getEnvLatest: () =>
    request<{ season: Season; outdoor_temp: number; envSamples: EnvSample[] }>('/api/env/latest'),
  getEnvRules: () => request<RuleItem[]>('/api/env/rules'),
  saveRule: (rule: RuleDraft) => {
    const url = rule.trigger_type === 'manual' ? '/api/scenes' : '/api/env/rules'
    return request<RuleItem>(rule.id ? `${url}/${rule.id}` : url, {
      method: rule.id ? 'PUT' : 'POST', body: JSON.stringify(rule),
    })
  },
  getEnvLogs: (ids: number[], roomId?: number) =>
    recentHistory<EnvLogItem>('/api/env/logs', 'ruleId', ids, 6, (a, b) => b.id - a.id, roomId),

  updateEnvContext: (body: {
    season?: Season
    outdoor_temp?: number
    sensor?: { sensorId: string; value?: boolean | number; offline?: boolean }
  }) =>
    request<{ season: Season; outdoor_temp: number; envSamples: EnvSample[] }>('/api/demo/env-context', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  planRobot: (robotId: string, floorPlanId: number, plan_revision: number, targetRoomId: number | null = null, selection?: import('../types/smarthome').Selection) =>
    request<RobotPlanResponse>(`/api/robots/${encodeURIComponent(robotId)}/plan`, {
      method: 'POST',
      body: JSON.stringify({ floorPlanId, plan_revision, targetRoomId, ...selection }),
    }),
  startRobot: (robotId: string, taskId: string, plan_revision: number) =>
    request<{ taskId: string; status: string }>(`/api/robots/${encodeURIComponent(robotId)}/tasks`, {
      method: 'POST',
      body: JSON.stringify({ taskId, plan_revision }),
    }),
  setRobotPaused: (robotId: string, paused: boolean) =>
    request<RobotTrack>(`/api/robots/${encodeURIComponent(robotId)}/${paused ? 'pause' : 'resume'}`, { method: 'POST' }),
  stopRobot: (robotId: string) =>
    request<RobotTrack>(`/api/robots/${encodeURIComponent(robotId)}/stop`, { method: 'POST' }),
  returnRobot: (robotId: string) =>
    request<RobotTrack>(`/api/robots/${encodeURIComponent(robotId)}/return`, { method: 'POST' }),
}

export function openStateSocket(
  afterSeq: number,
  onEvent: (ev: WsEvent) => void,
  onClose: (code: number) => void,
  onOpen: () => void,
): WebSocket {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const token = getAuthToken()
  const url = `${proto}//${window.location.host}/ws/state?afterSeq=${afterSeq}`
  const ws = new WebSocket(url, token ? ['aurahome', `bearer.${token}`] : [])
  ws.onopen = onOpen
  ws.onmessage = (msg) => {
    onEvent(JSON.parse(msg.data) as WsEvent)
  }
  ws.onclose = (ev) => onClose(ev.code)
  return ws
}
