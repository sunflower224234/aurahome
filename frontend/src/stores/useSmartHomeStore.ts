import { create } from 'zustand'
import { ApiError, api, openStateSocket, setAuthToken, setUnauthorizedHandler } from '../api/client'
import { findFurniturePosition, findFurnitureRoom, furnitureBounds } from '../features/floorplan/furnitureGeometry'
import { sceneKeyFor, type SceneKey } from '../utils/sceneShortcuts'
import { isSoundEnabled, playDoorSound, playRobotStart, playSceneChord, playToggleSound, setSoundEnabled } from '../utils/sound'
import { CAP_LABELS, formatCapabilityValue } from '../utils/labels'
import type {
  CommandResult,
  DeviceProjection,
  DeviceType,
  EnvLogItem,
  EnvSample,
  FloorPlanSnapshot,
  PlacedFurniture,
  Point,
  RobotPlanResponse,
  RobotPose,
  RobotTrack,
  Role,
  RuleItem,
  SceneRun,
  Season,
  StateLogItem,
  SystemLogFilters,
  SystemLogItem,
  TimeOfDay,
  UserProfile,
  WsEvent,
} from '../types/smarthome'

export interface ToastMsg {
  id: string
  tone: 'info' | 'success' | 'error'
  text: string
}

interface SmartHomeState {
  role: Role
  authStatus: 'checking' | 'authenticated' | 'unauthenticated'
  currentUser: UserProfile | null
  authError: string | null
  authLoading: boolean
  timeOfDay: TimeOfDay
  followRobot: boolean
  logsOpen: boolean
  systemLogs: SystemLogItem[]
  logsLoading: boolean
  logsError: string | null
  planSaving: boolean
  soundOn: boolean
  lastSceneKey: SceneKey | null
  robotStarting: boolean
  mode: 'monitor' | 'edit'
  rightTab: 'inspector' | 'scenes' | 'env' | 'robot'
  wsStatus: 'connecting' | 'connected' | 'reconnecting'
  loading: boolean

  seq: number
  floorplan: FloorPlanSnapshot | null
  draftPlan: FloorPlanSnapshot | null
  draftHistory: FloorPlanSnapshot[]
  dirty: boolean

  types: DeviceType[]
  devices: Record<string, DeviceProjection>
  envSeason: Season
  envOutdoorTemp: number
  envSamples: Record<string, EnvSample>
  robotTracks: Record<string, RobotTrack>
  robotPlan: RobotPlanResponse | null
  showRobotOverlay: boolean

  scenes: RuleItem[]
  sceneRuns: SceneRun[]
  envRules: RuleItem[]
  envLogs: EnvLogItem[]
  stateLogs: StateLogItem[]

  selectedFurnitureId: number | null
  selectedDeviceId: string | null
  filterRoomId: number | null
  searchQuery: string
  toasts: ToastMsg[]

  // Actions
  pushToast: (tone: ToastMsg['tone'], text: string) => void
  dismissToast: (id: string) => void
  toggleSound: () => void
  checkSession: () => Promise<void>
  login: (username: string, password: string) => Promise<void>
  logout: () => Promise<void>
  setTimeOfDay: (time: TimeOfDay) => void
  setFollowRobot: (follow: boolean) => void
  setLogsOpen: (open: boolean) => void
  loadSystemLogs: (filters?: SystemLogFilters) => Promise<void>
  exportSystemLogsJson: () => Promise<void>
  setMode: (mode: 'monitor' | 'edit') => void
  setRightTab: (tab: SmartHomeState['rightTab']) => void
  setShowRobotOverlay: (show: boolean) => void
  setFilterRoom: (roomId: number | null) => void
  setSearchQuery: (q: string) => void
  selectItem: (furnitureId: number | null, deviceId: string | null) => void

  bootstrap: () => Promise<void>
  refreshLogsAndRuns: () => Promise<void>
  loadStateLogs: (deviceId: string) => Promise<void>

  // Floorplan editing (Link B)
  updateDraftFurniture: (id: number, patch: Partial<PlacedFurniture>) => void
  undoDraft: () => void
  toggleOpening: (openingId: string) => Promise<void>
  saveDraftFloorplan: () => Promise<boolean>
  finishEditing: (save: boolean) => Promise<void>
  addItemToRoom: (typeCode: string, roomId: number, dropPos?: Point) => Promise<void>
  removeFurniture: (itemId: number) => Promise<void>
  createBlankRoomIfEmpty: () => Promise<void>

  // Device control (Link A)
  sendDeviceCommand: (deviceId: string, capability: string, value: boolean | number | string) => Promise<void>
  releaseManualOverride: (deviceId: string) => Promise<void>
  registerDeviceType: (body: DeviceType) => Promise<void>

  // F5 / E1 / E2 / Demo
  triggerScene: (sceneId: number) => Promise<void>
  updateEnvContext: (patch: {
    season?: Season
    outdoor_temp?: number
    sensor?: { sensorId: string; value?: boolean | number; offline?: boolean }
  }) => Promise<void>
  updateEnvRuleThreshold: (rule: RuleItem, metric: string, value: number) => Promise<void>
  planRobotClean: (targetRoomId?: number | null) => Promise<void>
  startRobotClean: (wholeHome?: boolean) => Promise<void>
  stopRobotClean: () => Promise<void>
  returnRobotToDock: () => Promise<void>
  resetDemoPreset: (preset: 'full' | 'blank') => Promise<void>
  exportFloorplanJson: () => Promise<void>
  importFloorplanJson: (raw: string) => Promise<void>

  // Internal WS
  applyWsEvent: (ev: WsEvent) => void
}

let socketRef: WebSocket | null = null
let reconnectTimer: number | null = null

function getErrorMsg(err: unknown): string {
  if (err instanceof ApiError && /[\u4e00-\u9fff]/.test(err.message)) return err.message
  return '操作失败，请稍后重试'
}

function emptyWorkspace() {
  return {
    lastSceneKey: null,
    robotStarting: false,
    mode: 'monitor',
    rightTab: 'inspector',
    wsStatus: 'connecting',
    loading: false,

    seq: 0,
    floorplan: null,
    draftPlan: null,
    draftHistory: [],
    dirty: false,

    types: [],
    devices: {},
    envSeason: 'summer',
    envOutdoorTemp: 35,
    envSamples: {},
    robotTracks: {},
    robotPlan: null,
    showRobotOverlay: true,

    scenes: [],
    sceneRuns: [],
    envRules: [],
    envLogs: [],
    stateLogs: [],

    selectedFurnitureId: null,
    selectedDeviceId: null,
    filterRoomId: null,
    searchQuery: '',
    toasts: [],
    timeOfDay: 'afternoon',
    followRobot: false,
    logsOpen: false,
    systemLogs: [],
    logsLoading: false,
    logsError: null,
    planSaving: false,
  } satisfies Partial<SmartHomeState>
}

function downloadJson(data: object, filename: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

export const useSmartHomeStore = create<SmartHomeState>((set, get) => {
  let connectionId = 0
  let sessionVersion = 0
  let logRequest = 0
  let bootstrapPromise: Promise<void> | null = null
  let pollTimer: number | null = null

  const retireSocket = () => {
    const id = ++connectionId
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    socketRef?.close()
    socketRef = null
    return id
  }

  const resetWorkspace = () => {
    ++sessionVersion
    retireSocket()
    bootstrapPromise = null
    if (pollTimer !== null) {
      window.clearInterval(pollTimer)
      pollTimer = null
    }
  }

  const expireSession = (authError: string | null = null) => {
    resetWorkspace()
    set({
      ...emptyWorkspace(), authStatus: 'unauthenticated', currentUser: null, role: 'guest',
      authLoading: false, authError,
    })
  }

  setUnauthorizedHandler(() => expireSession())

  const savePlan = async (plan: FloorPlanSnapshot, version: number) => {
    const saved = await api.saveFloorplan(plan)
    if (version !== sessionVersion) return false
    set({ floorplan: saved, draftPlan: saved, draftHistory: [], dirty: false, robotPlan: null })
    return true
  }

  const runPlanMutation = async (action: (version: number) => Promise<boolean | void>) => {
    if (get().planSaving || get().authStatus !== 'authenticated') return false
    const version = sessionVersion
    set({ planSaving: true })
    try {
      const result = await action(version)
      return version === sessionVersion && result !== false
    } catch (err) {
      if (version === sessionVersion) get().pushToast('error', getErrorMsg(err))
      return false
    } finally {
      if (version === sessionVersion) set({ planSaving: false })
    }
  }

  const connectSocket = (afterSeq: number) => {
    const id = retireSocket()
    set({ wsStatus: 'connecting' })
    socketRef = openStateSocket(
      afterSeq,
      (event) => {
        if (id === connectionId) get().applyWsEvent(event)
      },
      (code) => {
        if (id !== connectionId) return
        if (code === 4401) {
          setAuthToken(null)
          expireSession()
          return
        }
        set({ wsStatus: 'reconnecting' })
        reconnectTimer = window.setTimeout(async () => {
          reconnectTimer = null
          try {
            const snap = await api.getStateSnapshot()
            if (id !== connectionId) return
            const devices = { ...get().devices }
            for (const device of snap.devices) devices[device.deviceId] = { ...devices[device.deviceId], ...device }
            const envSamples = Object.fromEntries(snap.envSamples.map((sample) => [sample.sensorId, sample]))
            const robotTracks = Object.fromEntries(snap.robotTracks.map((track) => [track.pose.robotId, track]))
            const followRobot = get().followRobot && snap.robotTracks.some(({ pose }) =>
              pose.state === 'cleaning' || pose.state === 'returning',
            )
            set({ seq: snap.seq, devices, envSamples, robotTracks, followRobot })
            connectSocket(snap.seq)
          } catch {
            if (id === connectionId) connectSocket(get().seq)
          }
        }, code === 4409 ? 300 : 1800)
      },
      () => {
        if (id === connectionId) set({ wsStatus: 'connected' })
      },
    )
  }

  return {
    ...emptyWorkspace(),
    role: 'guest',
    authStatus: 'checking',
    currentUser: null,
    authError: null,
    authLoading: false,
    soundOn: isSoundEnabled(),

    pushToast: (tone, text) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      set({ toasts: [{ id, tone, text }] })
      window.setTimeout(() => get().dismissToast(id), 3600)
    },

    dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

    toggleSound: () => {
      const soundOn = !get().soundOn
      setSoundEnabled(soundOn)
      set({ soundOn })
      if (soundOn) playToggleSound(true)
    },

    checkSession: async () => {
      if (get().authStatus !== 'checking' || get().authLoading) return
      const version = sessionVersion
      set({ authLoading: true })
      try {
        const session = await api.me()
        if (version !== sessionVersion) return
        set({ authStatus: 'authenticated', currentUser: session.user, role: session.role, authLoading: false })
        await get().bootstrap()
      } catch {
        if (version !== sessionVersion) return
        set({
          authStatus: 'unauthenticated', currentUser: null, authLoading: false,
          authError: '暂时连不上家庭服务，请稍后登录。',
        })
      }
    },

    login: async (username, password) => {
      if (get().authStatus !== 'unauthenticated' || get().authLoading) return
      set({ authLoading: true, authError: null })
      try {
        const session = await api.login(username, password)
        setAuthToken(session.token)
        resetWorkspace()
        set({
          ...emptyWorkspace(), authStatus: 'authenticated', currentUser: session.user, role: session.role,
          authLoading: false, authError: null,
        })
        await get().bootstrap()
      } catch (err) {
        let authError = '暂时连不上家庭服务，请稍后重试。'
        if (err instanceof ApiError) {
          if (err.status === 401) authError = '用户名或密码不正确，请重试。'
          if (err.status === 429) authError = '尝试次数过多，请稍后再登录。'
        }
        set({ authError, authLoading: false })
      }
    },

    logout: async () => {
      if (get().authStatus !== 'authenticated' || get().authLoading) return
      resetWorkspace()
      const version = sessionVersion
      set({ authStatus: 'checking', authLoading: true })
      let authError = null
      try {
        await api.logout()
      } catch {
        authError = '暂时连不上家庭服务，请稍后重试。'
      }
      if (version === sessionVersion) {
        setAuthToken(null)
        expireSession(authError)
      }
    },

    setTimeOfDay: (timeOfDay) => set({ timeOfDay }),
    setFollowRobot: (followRobot) => set({ followRobot }),

    setLogsOpen: (logsOpen) => {
      if (get().role === 'guest') return
      ++logRequest
      set({ logsOpen, systemLogs: [], logsLoading: logsOpen, logsError: null })
    },

    loadSystemLogs: async (filters) => {
      if (!get().logsOpen || get().role === 'guest') return
      const version = sessionVersion
      const request = ++logRequest
      set({ logsLoading: true, logsError: null })
      try {
        const systemLogs = await api.getSystemLogs(filters)
        if (version === sessionVersion && request === logRequest) set({ systemLogs })
      } catch {
        if (version === sessionVersion && request === logRequest) {
          set({ systemLogs: [], logsError: '暂时无法读取操作日志，请刷新重试' })
        }
      } finally {
        if (version === sessionVersion && request === logRequest) set({ logsLoading: false })
      }
    },

    exportSystemLogsJson: async () => {
      if (get().role !== 'admin') return
      const version = sessionVersion
      try {
        const data = await api.exportSystemLogs()
        if (version === sessionVersion) downloadJson(data, 'aurahome-system-logs.json')
      } catch (err) {
        if (version === sessionVersion && get().logsOpen) set({ logsError: getErrorMsg(err) })
      }
    },

    setMode: (mode) => {
      if (mode === 'edit' && get().role !== 'admin') {
        get().pushToast('error', '仅家庭管理员可进入户型编辑模式')
        return
      }
      if (mode === get().mode || get().planSaving) return
      if (mode === 'monitor' && get().dirty) {
        void get().finishEditing(true)
        return
      }
      if (mode === 'edit' && (get().robotStarting || Object.values(get().robotTracks).some(({ pose }) =>
        pose.plan_revision === get().floorplan?.plan_revision && ['cleaning', 'returning', 'charging'].includes(pose.state),
      ))) {
        get().pushToast('info', '清扫任务结束后可编辑户型')
        return
      }
      set((s) => ({
        mode,
        draftPlan: s.floorplan,
        draftHistory: [],
        dirty: false,
      }))
    },

    setRightTab: (tab) => {
      set({ rightTab: tab })
      if (tab === 'scenes' || tab === 'env') {
        void get().refreshLogsAndRuns()
      }
    },

    setShowRobotOverlay: (show) => set({ showRobotOverlay: show }),

    setFilterRoom: (roomId) => set({ filterRoomId: roomId }),
    setSearchQuery: (q) => set({ searchQuery: q }),

    selectItem: (furnitureId, deviceId) => {
      set((s) => ({
        selectedFurnitureId: furnitureId,
        selectedDeviceId: deviceId,
        rightTab: 'inspector',
        stateLogs: s.selectedDeviceId === deviceId ? s.stateLogs : [],
      }))
      if (deviceId) {
        void get().loadStateLogs(deviceId)
      }
    },

    bootstrap: () => {
      if (get().authStatus !== 'authenticated' || get().authLoading) return Promise.resolve()
      if (bootstrapPromise) return bootstrapPromise
      const request = sessionVersion
      const { role } = get()
      const load = async () => {
        retireSocket()
        set({ loading: true, wsStatus: 'connecting' })
        try {
          const [plans, types, deviceList, snap, envLatest] = await Promise.all([
            api.getFloorplans(),
            api.getTypes(),
            api.getDevices(),
            api.getStateSnapshot(),
            api.getEnvLatest(),
          ])
          if (request !== sessionVersion) return
          const floorplan = plans[0] ?? null
          const devices: Record<string, DeviceProjection> = {}
          for (const d of deviceList) devices[d.deviceId] = d
          for (const d of snap.devices) {
            devices[d.deviceId] = { ...devices[d.deviceId], ...d }
          }
          const envSamples: Record<string, EnvSample> = {}
          for (const s of envLatest.envSamples) envSamples[s.sensorId] = s
          for (const s of snap.envSamples) envSamples[s.sensorId] = s
          const robotTracks: Record<string, RobotTrack> = {}
          for (const t of snap.robotTracks) robotTracks[t.pose.robotId] = t

          let scenes: RuleItem[] = []
          let sceneRuns: SceneRun[] = []
          let envRules: RuleItem[] = []
          let envLogs: EnvLogItem[] = []
          if (role !== 'guest') {
            ;[scenes, sceneRuns, envRules, envLogs] = await Promise.all([
              api.getScenes(),
              api.getSceneRuns(),
              api.getEnvRules(),
              api.getEnvLogs(20),
            ])
          }

          if (request !== sessionVersion) return
          const firstDevice = Object.values(devices).find((d) => d.type_code === 'lamp') ?? Object.values(devices)[0]
          const selectedDeviceId = get().selectedDeviceId && devices[get().selectedDeviceId!]
            ? get().selectedDeviceId
            : firstDevice?.deviceId ?? null
          const selectedFurnitureId = selectedDeviceId ? devices[selectedDeviceId]?.furnitureId ?? null : null

          set({
            floorplan,
            draftPlan: floorplan,
            draftHistory: [],
            dirty: false,
            types,
            devices,
            seq: snap.seq,
            envSeason: envLatest.season,
            envOutdoorTemp: envLatest.outdoor_temp,
            envSamples,
            robotTracks,
            scenes,
            sceneRuns,
            envRules,
            envLogs,
            selectedDeviceId,
            selectedFurnitureId,
            stateLogs: [],
            loading: false,
          })

          if (selectedDeviceId) {
            void get().loadStateLogs(selectedDeviceId)
          }
          connectSocket(snap.seq)

          if (!pollTimer) {
            pollTimer = window.setInterval(() => {
              if (get().role !== 'guest' && (get().rightTab === 'scenes' || get().rightTab === 'env')) {
                void get().refreshLogsAndRuns()
              }
            }, 2500)
          }
        } catch (err) {
          if (request !== sessionVersion) return
          set({ loading: false, wsStatus: 'reconnecting' })
          if (get().floorplan) connectSocket(get().seq)
          get().pushToast('error', getErrorMsg(err))
        }
      }
      bootstrapPromise = load().finally(() => {
        if (request === sessionVersion) bootstrapPromise = null
      })
      return bootstrapPromise
    },

    refreshLogsAndRuns: async () => {
      if (get().authStatus !== 'authenticated' || get().authLoading || get().role === 'guest') return
      const request = sessionVersion
      try {
        const [sceneRuns, envLogs, envRules, envLatest] = await Promise.all([
          api.getSceneRuns(),
          api.getEnvLogs(20),
          api.getEnvRules(),
          api.getEnvLatest(),
        ])
        if (request !== sessionVersion) return
        const envSamples: Record<string, EnvSample> = { ...get().envSamples }
        for (const s of envLatest.envSamples) envSamples[s.sensorId] = s
        set({
          sceneRuns,
          envLogs,
          envRules,
          envSeason: envLatest.season,
          envOutdoorTemp: envLatest.outdoor_temp,
          envSamples,
        })
      } catch {
        // silent background refresh
      }
    },

    loadStateLogs: async (deviceId) => {
      const request = sessionVersion
      try {
        const logs = await api.getStateLogs(deviceId, 24)
        if (request === sessionVersion && get().selectedDeviceId === deviceId) set({ stateLogs: logs })
      } catch {
        if (request === sessionVersion && get().selectedDeviceId === deviceId) set({ stateLogs: [] })
      }
    },

    updateDraftFurniture: (id, patch) => {
      set((s) => {
        const draft = s.draftPlan
        if (s.mode !== 'edit' || !draft || s.planSaving) return s
        const current = draft.furniture.find((item) => item.id === id)
        if (!current || Object.entries(patch).every(([key, value]) => current[key as keyof PlacedFurniture] === value)) return s
        const furniture = draft.furniture.map((item) => item === current ? { ...item, ...patch } : item)
        return {
          dirty: true,
          draftHistory: [...s.draftHistory.slice(-19), draft],
          draftPlan: { ...draft, furniture },
        }
      })
    },

    undoDraft: () => set((s) => {
      const previous = s.draftHistory.at(-1)
      if (!previous || s.planSaving) return s
      const draftHistory = s.draftHistory.slice(0, -1)
      return { draftPlan: previous, draftHistory, dirty: previous !== s.floorplan }
    }),

    toggleOpening: async (openingId) => {
      const { mode, draftPlan, floorplan, role } = get()
      const base = mode === 'edit' ? draftPlan : floorplan
      if (!base || get().planSaving) return
      if (role !== 'admin') {
        get().pushToast('error', '仅家庭管理员可开合门洞')
        return
      }
      const target = base.openings.find((opening) => opening.id === openingId)!
      const isOpen = !target.is_open
      const next: FloorPlanSnapshot = {
        ...base,
        openings: base.openings.map((opening) => opening === target ? { ...opening, is_open: isOpen } : opening),
      }
      playDoorSound(isOpen)
      if (mode === 'edit') {
        set((state) => ({
          draftPlan: next, dirty: true, draftHistory: [...state.draftHistory.slice(-19), base],
        }))
        return
      }
      await runPlanMutation(async (version) => {
        if (await savePlan(next, version)) get().pushToast('success', isOpen ? '门已打开' : '门已关闭')
      })
    },

    saveDraftFloorplan: () => runPlanMutation(async (version) => {
      const { draftPlan, dirty } = get()
      if (!dirty) return true
      if (!await savePlan(draftPlan!, version)) return false
      get().pushToast('success', '房间布置已保存')
      return true
    }),

    finishEditing: async (save) => {
      if (get().mode !== 'edit' || get().planSaving) return
      if (save && get().dirty && !await get().saveDraftFloorplan()) return
      set((state) => ({ mode: 'monitor', draftPlan: state.floorplan, draftHistory: [], dirty: false }))
    },

    createBlankRoomIfEmpty: async () => {
      await runPlanMutation(async (version) => {
        const created = await api.createFloorplan({
          name: '新建空白演练户型',
          width_cm: 800,
          height_cm: 560,
          edit_grid_cm: 20,
          robot_grid_cm: 40,
          walls: [
            { id: 'w-n', start: { x_cm: 0, y_cm: 0 }, end: { x_cm: 800, y_cm: 0 }, thickness_cm: 10 },
            { id: 'w-e', start: { x_cm: 800, y_cm: 0 }, end: { x_cm: 800, y_cm: 560 }, thickness_cm: 10 },
            { id: 'w-s', start: { x_cm: 800, y_cm: 560 }, end: { x_cm: 0, y_cm: 560 }, thickness_cm: 10 },
            { id: 'w-w', start: { x_cm: 0, y_cm: 560 }, end: { x_cm: 0, y_cm: 0 }, thickness_cm: 10 },
          ],
          openings: [],
          rooms: [
            {
              id: 1,
              name: '新建客厅',
              polygon: [
                { x_cm: 0, y_cm: 0 },
                { x_cm: 800, y_cm: 0 },
                { x_cm: 800, y_cm: 560 },
                { x_cm: 0, y_cm: 560 },
              ],
            },
          ],
          furniture: [],
          dock: { id: 'dock-01', x_cm: 60, y_cm: 60, rot_deg: 0 },
        })
        if (version !== sessionVersion) return
        set({ floorplan: created, draftPlan: created, draftHistory: [], dirty: false, mode: 'edit' })
        get().pushToast('success', '房间已建好，可以开始摆家具了')
      })
    },

    addItemToRoom: async (typeCode, roomId, dropPos) => {
      await runPlanMutation(async (version) => {
        const { mode, floorplan, draftPlan, dirty, types } = get()
        if (!floorplan) return
        const plan = mode === 'edit' ? draftPlan! : floorplan
        const type = types.find((item) => item.type_code === typeCode)!
        const room = plan.rooms.find((item) => item.id === roomId)!
        const { default_w_cm: width, default_h_cm: height } = type
        let position: Point | null = null
        if (dropPos) {
          const xs = room.polygon.map(({ x_cm }) => x_cm)
          const ys = room.polygon.map(({ y_cm }) => y_cm)
          const candidate = {
            x_cm: Math.max(Math.min(...xs) + width / 2, Math.min(Math.max(...xs) - width / 2, dropPos.x_cm)),
            y_cm: Math.max(Math.min(...ys) + height / 2, Math.min(Math.max(...ys) - height / 2, dropPos.y_cm)),
          }
          const footprint = furnitureBounds({ ...candidate, w_cm: width, h_cm: height, rot_deg: 0 })
          if (findFurnitureRoom([room], footprint)) position = candidate
        }
        position ??= findFurniturePosition(room, plan.furniture, width, height, plan.dock)
        if (!position) {
          get().pushToast('error', `「${room.name}」没有足够空间放置${type.display_name}`)
          return
        }
        if (mode === 'edit' && dirty && !await savePlan(plan, version)) return

        const count = plan.furniture.filter((item) => item.type_code === typeCode).length + 1
        const name = `${room.name}${type.display_name}${count > 1 ? ` ${count}` : ''}`
        const placed = await api.placeFurniture({
          plan_revision: get().floorplan!.plan_revision,
          roomId,
          type_code: typeCode,
          name,
          ...position,
          w_cm: width,
          h_cm: height,
          rot_deg: 0,
          blocks_robot: type.category === 'furniture',
        })
        if (version !== sessionVersion) return

        const { plan_revision, ...item } = placed
        const saved = get().floorplan!
        const next = { ...saved, plan_revision, furniture: [...saved.furniture, item] }
        set({ floorplan: next, draftPlan: next, mode: 'edit', robotPlan: null })
        let deviceId = item.deviceId
        get().selectItem(item.id, deviceId)
        try {
          if (type.capabilities.length > 0 && deviceId === null) {
            const device = await api.createDevice({
              deviceId: `dev-${typeCode}-${placed.id}`,
              type_code: typeCode,
              name,
              furnitureId: placed.id,
            })
            deviceId = device.deviceId
          }
        } finally {
          if (version === sessionVersion) {
            await get().bootstrap()
            if (version === sessionVersion) get().selectItem(placed.id, deviceId)
          }
        }
        if (version === sessionVersion) get().pushToast('success', `已把「${type.display_name}」放入${room.name}`)
      })
    },

    removeFurniture: async (itemId) => {
      await runPlanMutation(async (version) => {
        const { mode, floorplan, draftPlan, dirty } = get()
        if (!floorplan) return
        if (mode === 'edit' && dirty && !await savePlan(draftPlan!, version)) return
        await api.deleteFurniture(itemId, get().floorplan!.plan_revision)
        if (version !== sessionVersion) return
        set({ robotPlan: null })
        await get().bootstrap()
        if (version === sessionVersion) {
          get().selectItem(null, null)
          get().pushToast('success', '已移除家具')
        }
      })
    },

    sendDeviceCommand: async (deviceId, capability, value) => {
      const { role, devices, types } = get()
      if (role === 'guest' && !types.some((type) =>
        type.type_code === devices[deviceId].type_code && type.category === 'lighting',
      )) return
      if (capability === 'power' && typeof value === 'boolean') playToggleSound(value)
      const requestId = `ui-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      try {
        await api.sendCommand(deviceId, capability, value, requestId)
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    releaseManualOverride: async (deviceId) => {
      const version = sessionVersion
      try {
        const updated = await api.releaseOverride(deviceId)
        if (version !== sessionVersion) return
        set((s) => ({ devices: { ...s.devices, [deviceId]: { ...s.devices[deviceId], ...updated } } }))
        get().pushToast('success', '设备已恢复自动调节')
      } catch (err) {
        if (version === sessionVersion) get().pushToast('error', getErrorMsg(err))
      }
    },

    registerDeviceType: async (body) => {
      const version = sessionVersion
      try {
        await api.createType(body)
        if (version !== sessionVersion) return
        const types = await api.getTypes()
        if (version !== sessionVersion) return
        set({ types })
        get().pushToast('success', `已添加「${body.display_name}」，现在可以把它放入房间`)
      } catch (err) {
        if (version === sessionVersion) get().pushToast('error', getErrorMsg(err))
        throw err
      }
    },

    triggerScene: async (sceneId) => {
      if (get().role === 'guest') return
      const request = sessionVersion
      playSceneChord()
      try {
        const run = await api.runScene(sceneId)
        const scene = get().scenes.find((s) => s.id === sceneId)
        if (request !== sessionVersion) return
        const key = scene ? sceneKeyFor(scene) : null
        set((s) => ({
          sceneRuns: [run, ...s.sceneRuns],
          lastSceneKey: key,
          timeOfDay: key === 'sleep' ? 'night' : key === 'home' ? 'sunset' : s.timeOfDay,
        }))
        get().pushToast('success', `已触发「${scene?.name ?? '场景'}」`)
        window.setTimeout(() => void get().refreshLogsAndRuns(), 800)
        window.setTimeout(() => void get().refreshLogsAndRuns(), 3600)
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    updateEnvContext: async (patch) => {
      const version = sessionVersion
      try {
        const res = await api.updateEnvContext(patch)
        if (version !== sessionVersion) return
        const envSamples: Record<string, EnvSample> = { ...get().envSamples }
        for (const s of res.envSamples) envSamples[s.sensorId] = s
        set({ envSeason: res.season, envOutdoorTemp: res.outdoor_temp, envSamples })
        window.setTimeout(() => void get().refreshLogsAndRuns(), 400)
      } catch (err) {
        if (version === sessionVersion) get().pushToast('error', getErrorMsg(err))
      }
    },

    updateEnvRuleThreshold: async (rule, metric, value) => {
      const version = sessionVersion
      try {
        const updated = await api.updateEnvRule({
          ...rule,
          condition_config: rule.condition_config.map((c) => (c.metric === metric ? { ...c, value } : c)),
        })
        if (version !== sessionVersion) return
        set((s) => ({ envRules: s.envRules.map((r) => (r.id === updated.id ? updated : r)) }))
        get().pushToast('success', `规则「${updated.name}」已更新`)
        window.setTimeout(() => void get().refreshLogsAndRuns(), 1200)
      } catch (err) {
        if (version === sessionVersion) get().pushToast('error', getErrorMsg(err))
      }
    },

    planRobotClean: async (targetRoomId = null) => {
      if (get().role === 'guest') return
      const plan = get().floorplan
      const robot = Object.values(get().devices).find((d) => d.type_code === 'robot')
      if (!plan || !robot) {
        get().pushToast('error', '家里还没有扫地机器人')
        return
      }
      const request = sessionVersion
      try {
        const res = await api.planRobot(robot.deviceId, plan.id, plan.plan_revision, targetRoomId)
        if (request !== sessionVersion) return
        set({ robotPlan: res, rightTab: 'robot' })
        get().pushToast('success', `清扫路线已准备好`)
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    startRobotClean: async (wholeHome = false) => {
      if (get().role === 'guest' || get().robotStarting || get().planSaving) return
      if (get().mode === 'edit') {
        get().pushToast('info', '请先完成房间布置，再开始清扫')
        return
      }
      const { floorplan: plan, devices, robotTracks } = get()
      const robot = Object.values(devices).find((device) => device.type_code === 'robot')
      if (!plan || !robot) {
        get().pushToast('error', '当前户型未配置扫地机器人')
        return
      }
      const pose = robotTracks[robot.deviceId]?.pose
      if (pose?.plan_revision === plan.plan_revision && ['cleaning', 'returning', 'charging'].includes(pose.state)) return

      const request = sessionVersion
      set({ robotStarting: true })
      playRobotStart()
      try {
        let currentPlan = get().robotPlan
        const usedTask = pose?.taskId !== undefined && pose.taskId === currentPlan?.taskId
        if (!currentPlan || usedTask || currentPlan.floorPlanId !== plan.id || currentPlan.plan_revision !== plan.plan_revision
          || (wholeHome && currentPlan.targetRoomId !== null)) {
          const targetRoomId = wholeHome ? null : currentPlan?.targetRoomId ?? null
          currentPlan = await api.planRobot(robot.deviceId, plan.id, plan.plan_revision, targetRoomId)
          if (request !== sessionVersion) return
          set({ robotPlan: currentPlan })
        }
        await api.startRobot(robot.deviceId, currentPlan.taskId, plan.plan_revision)
        if (request !== sessionVersion) return
        get().setMode('monitor')
        get().pushToast('success', '扫地机器人已出发')
      } catch (err) {
        if (request === sessionVersion) get().pushToast('error', getErrorMsg(err))
      } finally {
        if (request === sessionVersion) set({ robotStarting: false })
      }
    },

    stopRobotClean: async () => {
      if (get().role === 'guest') return
      const robot = Object.values(get().devices).find((d) => d.type_code === 'robot')
      if (!robot) return
      const request = sessionVersion
      try {
        await api.stopRobot(robot.deviceId)
        if (request !== sessionVersion) return
        set({ followRobot: false })
        get().pushToast('info', '已停止清扫')
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    returnRobotToDock: async () => {
      if (get().role === 'guest') return
      const robot = Object.values(get().devices).find((d) => d.type_code === 'robot')
      if (!robot) return
      try {
        await api.returnRobot(robot.deviceId)
        get().pushToast('info', '扫地机器人正在回充')
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    resetDemoPreset: async (preset) => {
      await runPlanMutation(async (version) => {
        await api.resetDemo(preset)
        if (version !== sessionVersion) return
        set({ robotPlan: null, followRobot: false, lastSceneKey: null, mode: preset === 'blank' ? 'edit' : 'monitor' })
        await get().bootstrap()
        if (version === sessionVersion) get().pushToast('success', preset === 'full' ? '已恢复完整演示' : '已切换到空白房间')
      })
    },

    exportFloorplanJson: async () => {
      const plan = get().floorplan
      if (!plan) return
      try {
        const data = await api.exportFurniture(plan.id)
        downloadJson(data, `smarthome-furniture-v${data.plan_revision}.json`)
        get().pushToast('success', `已导出 ${data.furniture.length} 件物品 JSON`)
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    importFloorplanJson: async (raw) => {
      await runPlanMutation(async (version) => {
        const { floorplan, draftPlan, dirty } = get()
        if (!floorplan) return
        const parsed = JSON.parse(raw)
        const items = (parsed.furniture ?? parsed).map((f: PlacedFurniture) => ({
          roomId: f.roomId,
          type_code: f.type_code,
          name: f.name,
          x_cm: f.x_cm,
          y_cm: f.y_cm,
          w_cm: f.w_cm,
          h_cm: f.h_cm,
          rot_deg: f.rot_deg ?? 0,
          blocks_robot: Boolean(f.blocks_robot),
        }))
        if (dirty && !await savePlan(draftPlan!, version)) return
        await api.importFurniture({
          floorPlanId: floorplan.id,
          plan_revision: get().floorplan!.plan_revision,
          furniture: items,
        })
        if (version !== sessionVersion) return
        await get().bootstrap()
        if (version === sessionVersion) get().pushToast('success', `已导入 ${items.length} 件家具`)
      })
    },

    applyWsEvent: (ev) => {
      if (ev.seq <= get().seq) return
      set({ seq: ev.seq })

      if (ev.type === 'device_state') {
        const d = ev.payload as DeviceProjection
        set((s) => ({
          devices: {
            ...s.devices,
            [d.deviceId]: { ...s.devices[d.deviceId], ...d },
          },
        }))
        if (get().selectedDeviceId === d.deviceId) {
          void get().loadStateLogs(d.deviceId)
        }
      } else if (ev.type === 'command_result') {
        const res = ev.payload as CommandResult
        if (res.source === 'user') {
          if (res.status === 'success') {
            const { devices, types } = get()
            const device = devices[res.deviceId]
            const type = types.find((item) => item.type_code === device?.type_code)
            const spec = type?.capabilities.find((item) => item.cap_key === res.capability)
            const label = Object.hasOwn(CAP_LABELS, res.capability) ? CAP_LABELS[res.capability] : '自定义能力'
            const value = formatCapabilityValue(res.capability, res.value, spec?.unit)
            get().pushToast('success', `已控制「${device?.name ?? type?.display_name ?? '设备'}」：${label} → ${value}`)
          } else if (res.status !== 'accepted') {
            get().pushToast('error', res.error?.message ?? (res.status === 'timeout' ? '命令执行超时' : '命令执行失败'))
          }
        }
      } else if (ev.type === 'env_sample') {
        const sample = ev.payload as EnvSample
        set((s) => ({
          envSamples: { ...s.envSamples, [sample.sensorId]: sample },
        }))
      } else if (ev.type === 'robot_pose') {
        const pose = ev.payload as RobotPose
        set((s) => {
          const prev = s.robotTracks[pose.robotId]
          const sameTask = prev && prev.pose.taskId === pose.taskId
          const cleanedCells = sameTask ? [...prev.cleanedCells] : []
          if (pose.coveredCell) {
            const exists = cleanedCells.some(
              (c) => c[0] === pose.coveredCell![0] && c[1] === pose.coveredCell![1],
            )
            if (!exists) cleanedCells.push(pose.coveredCell)
          }
          const trace = sameTask ? [...prev.trace, [pose.x, pose.y] as [number, number]] : [[pose.x, pose.y] as [number, number]]
          return {
            followRobot: s.followRobot && (pose.state === 'cleaning' || pose.state === 'returning'),
            robotTracks: {
              ...s.robotTracks,
              [pose.robotId]: { pose, cleanedCells, trace },
            },
          }
        })
      }
    },
  }
})
