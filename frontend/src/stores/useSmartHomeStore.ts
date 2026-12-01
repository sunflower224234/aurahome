import { create } from 'zustand'
import { ApiError, api, openStateSocket, setApiRole } from '../api/client'
import { findFurniturePosition } from '../features/floorplan/furnitureGeometry'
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
  RobotPlanResponse,
  RobotPose,
  RobotTrack,
  Role,
  RuleItem,
  SceneRun,
  Season,
  StateLogItem,
  WsEvent,
} from '../types/smarthome'

export interface ToastMsg {
  id: string
  tone: 'info' | 'success' | 'error'
  text: string
}

interface SmartHomeState {
  role: Role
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
  setRole: (role: Role) => Promise<void>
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
  saveDraftFloorplan: () => Promise<void>
  discardDraft: () => void
  addItemToRoom: (typeCode: string, roomId: number) => Promise<void>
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

function clonePlan(plan: FloorPlanSnapshot | null): FloorPlanSnapshot | null {
  return plan ? JSON.parse(JSON.stringify(plan)) : null
}

function getErrorMsg(err: unknown): string {
  if (err instanceof ApiError && /[\u4e00-\u9fff]/.test(err.message)) return err.message
  return '操作失败，请稍后重试'
}

export const useSmartHomeStore = create<SmartHomeState>((set, get) => {
  let connectionId = 0
  let roleRequest = 0
  let roleLogin = Promise.resolve()
  let socketRole: Role | null = null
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
            set({ seq: snap.seq, devices, envSamples, robotTracks })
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
    role: 'admin',
    soundOn: isSoundEnabled(),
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

    setRole: async (role) => {
      ++roleRequest
      retireSocket()
      bootstrapPromise = null
      setApiRole(role)
      set({
        role, mode: 'monitor', rightTab: 'inspector', loading: true, wsStatus: 'connecting',
        floorplan: null, draftPlan: null, draftHistory: [], dirty: false, devices: {},
        robotPlan: null, robotTracks: {}, robotStarting: false, envSamples: {}, envRules: [], envLogs: [],
        scenes: [], sceneRuns: [], stateLogs: [], lastSceneKey: null, filterRoomId: null,
        selectedDeviceId: null, selectedFurnitureId: null, toasts: [],
      })
      socketRole = null
      const request = roleRequest
      await get().bootstrap()
      if (request === roleRequest && socketRole === role) {
        get().pushToast('info', `已切换角色：${role === 'admin' ? '家庭管理员' : role === 'member' ? '普通家庭成员' : '访客（仅公共区受限）'}`)
      }
    },

    setMode: (mode) => {
      if (mode === 'edit' && get().role !== 'admin') {
        get().pushToast('error', '仅家庭管理员可进入户型编辑模式')
        return
      }
      if (mode === get().mode) return
      if (mode === 'edit' && (get().robotStarting || Object.values(get().robotTracks).some(({ pose }) =>
        pose.plan_revision === get().floorplan?.plan_revision && ['cleaning', 'returning', 'charging'].includes(pose.state),
      ))) {
        get().pushToast('info', '清扫任务结束后可编辑户型')
        return
      }
      set((s) => ({
        mode,
        draftPlan: clonePlan(s.floorplan),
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
      if (bootstrapPromise) return bootstrapPromise
      const request = roleRequest
      const { role } = get()
      const load = async () => {
        retireSocket()
        set({ loading: true, wsStatus: 'connecting' })
        try {
          if (socketRole !== role) {
            const login = roleLogin.then(() => api.login(role))
            roleLogin = login.then(() => undefined, () => undefined)
            await login
            if (request !== roleRequest) return
            socketRole = role
          }
          const [plans, types, deviceList, snap, envLatest] = await Promise.all([
            api.getFloorplans(),
            api.getTypes(),
            api.getDevices(),
            api.getStateSnapshot(),
            api.getEnvLatest(),
          ])
          if (request !== roleRequest) return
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

          if (request !== roleRequest) return
          const firstDevice = Object.values(devices).find((d) => d.type_code === 'lamp') ?? Object.values(devices)[0]
          const selectedDeviceId = get().selectedDeviceId && devices[get().selectedDeviceId!]
            ? get().selectedDeviceId
            : firstDevice?.deviceId ?? null
          const selectedFurnitureId = selectedDeviceId ? devices[selectedDeviceId]?.furnitureId ?? null : null

          set({
            floorplan,
            draftPlan: clonePlan(floorplan),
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
          if (request !== roleRequest) return
          set({ loading: false, wsStatus: 'reconnecting' })
          if (socketRole === role && get().floorplan) connectSocket(get().seq)
          get().pushToast('error', getErrorMsg(err))
        }
      }
      bootstrapPromise = load().finally(() => {
        if (request === roleRequest) bootstrapPromise = null
      })
      return bootstrapPromise
    },

    refreshLogsAndRuns: async () => {
      if (get().role === 'guest') return
      const request = roleRequest
      try {
        const [sceneRuns, envLogs, envRules, envLatest] = await Promise.all([
          api.getSceneRuns(),
          api.getEnvLogs(20),
          api.getEnvRules(),
          api.getEnvLatest(),
        ])
        if (request !== roleRequest) return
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
      const request = roleRequest
      try {
        const logs = await api.getStateLogs(deviceId, 24)
        if (request === roleRequest && get().selectedDeviceId === deviceId) set({ stateLogs: logs })
      } catch {
        if (request === roleRequest && get().selectedDeviceId === deviceId) set({ stateLogs: [] })
      }
    },

    updateDraftFurniture: (id, patch) => {
      set((s) => {
        const draft = s.draftPlan
        if (!draft) return s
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
      if (!previous) return s
      const draftHistory = s.draftHistory.slice(0, -1)
      return { draftPlan: previous, draftHistory, dirty: draftHistory.length > 0 }
    }),

    toggleOpening: async (openingId) => {
      const { mode, draftPlan, floorplan, role } = get()
      const base = mode === 'edit' ? draftPlan : floorplan
      if (!base) return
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
      const request = roleRequest
      try {
        const saved = await api.saveFloorplan(next)
        if (request !== roleRequest) return
        set({ floorplan: saved, draftPlan: clonePlan(saved), draftHistory: [], dirty: false, robotPlan: null })
        get().pushToast('success', `门洞已${isOpen ? '打开' : '关闭'}`)
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    saveDraftFloorplan: async () => {
      const draft = get().draftPlan
      if (!draft) return
      const request = roleRequest
      try {
        const saved = await api.saveFloorplan(draft)
        if (request !== roleRequest) return
        set({ floorplan: saved, draftPlan: clonePlan(saved), draftHistory: [], dirty: false, robotPlan: null })
        get().pushToast('success', '户型已保存')
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    discardDraft: () => set((s) => ({ draftPlan: clonePlan(s.floorplan), draftHistory: [], dirty: false })),

    createBlankRoomIfEmpty: async () => {
      try {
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
        set({ floorplan: created, draftPlan: clonePlan(created), draftHistory: [], dirty: false, mode: 'edit' })
        get().pushToast('success', '已快速建好空白房间，可直接从左侧拖放家具并绑定智能设备')
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    addItemToRoom: async (typeCode, roomId) => {
      const plan = get().floorplan
      const tpl = get().types.find((t) => t.type_code === typeCode)
      if (!plan || !tpl) return
      const room = plan.rooms.find((r) => r.id === roomId)
      if (!room) return

      const position = findFurniturePosition(room, plan.furniture, tpl.default_w_cm, tpl.default_h_cm, plan.dock)
      if (!position) {
        get().pushToast('error', `「${room.name}」没有足够空间放置${tpl.display_name}`)
        return
      }
      const count = plan.furniture.filter((f) => f.type_code === typeCode).length + 1
      const name = `${room.name}${tpl.display_name}${count > 1 ? ` ${count}` : ''}`

      try {
        const placed = await api.placeFurniture({
          plan_revision: plan.plan_revision,
          roomId: room.id,
          type_code: typeCode,
          name,
          ...position,
          w_cm: tpl.default_w_cm,
          h_cm: tpl.default_h_cm,
          rot_deg: 0,
          blocks_robot: tpl.category === 'furniture',
        })
        let createdDevId: string | null = null
        if (tpl.capabilities.length > 0 && typeCode !== 'robot') {
          const devId = `dev-${typeCode}-${Date.now().toString(36)}`
          await api.createDevice({
            deviceId: devId,
            type_code: typeCode,
            name,
            furnitureId: placed.id,
          })
          createdDevId = devId
        }
        await get().bootstrap()
        get().selectItem(placed.id, createdDevId)
        get().pushToast('success', `已布放「${name}」${createdDevId ? '并自动绑定通用模拟设备' : ''}`)
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    removeFurniture: async (itemId) => {
      const plan = get().floorplan
      if (!plan) return
      try {
        await api.deleteFurniture(itemId, plan.plan_revision)
        set({ selectedFurnitureId: null, selectedDeviceId: null })
        await get().bootstrap()
        get().pushToast('success', '家具与关联实例已移除')
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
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
      try {
        const updated = await api.releaseOverride(deviceId)
        set((s) => ({ devices: { ...s.devices, [deviceId]: { ...s.devices[deviceId], ...updated } } }))
        get().pushToast('success', '已提前解除手动接管，恢复环境自动策略')
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    registerDeviceType: async (body) => {
      try {
        await api.createType(body)
        const types = await api.getTypes()
        set({ types })
        get().pushToast('success', `零代码扩展成功！已注册「${body.display_name}」，可直接从左侧家具库拖放控制`)
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
        throw err
      }
    },

    triggerScene: async (sceneId) => {
      if (get().role === 'guest') return
      const request = roleRequest
      playSceneChord()
      try {
        const run = await api.runScene(sceneId)
        const scene = get().scenes.find((s) => s.id === sceneId)
        if (request !== roleRequest) return
        set((s) => ({
          sceneRuns: [run, ...s.sceneRuns],
          lastSceneKey: scene ? sceneKeyFor(scene) : null,
        }))
        get().pushToast('success', `已触发「${scene?.name ?? '场景'}」，正在按策略执行`)
        window.setTimeout(() => void get().refreshLogsAndRuns(), 800)
        window.setTimeout(() => void get().refreshLogsAndRuns(), 3600)
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    updateEnvContext: async (patch) => {
      try {
        const res = await api.updateEnvContext(patch)
        const envSamples: Record<string, EnvSample> = { ...get().envSamples }
        for (const s of res.envSamples) envSamples[s.sensorId] = s
        set({ envSeason: res.season, envOutdoorTemp: res.outdoor_temp, envSamples })
        window.setTimeout(() => void get().refreshLogsAndRuns(), 400)
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    updateEnvRuleThreshold: async (rule, metric, value) => {
      try {
        const updated = await api.updateEnvRule({
          ...rule,
          condition_config: rule.condition_config.map((c) => (c.metric === metric ? { ...c, value } : c)),
        })
        set((s) => ({ envRules: s.envRules.map((r) => (r.id === updated.id ? updated : r)) }))
        get().pushToast('success', `规则「${updated.name}」已热更新，下次采样即刻生效`)
        window.setTimeout(() => void get().refreshLogsAndRuns(), 1200)
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    planRobotClean: async (targetRoomId = null) => {
      if (get().role === 'guest') return
      const plan = get().floorplan
      const robot = Object.values(get().devices).find((d) => d.type_code === 'robot')
      if (!plan || !robot) {
        get().pushToast('error', '当前户型未配置扫地机器人')
        return
      }
      const request = roleRequest
      try {
        const res = await api.planRobot(robot.deviceId, plan.id, plan.plan_revision, targetRoomId)
        if (request !== roleRequest) return
        set({ robotPlan: res, rightTab: 'robot' })
        get().pushToast('success', `路径规划完成，可达目标格 ${res.reachableTargetCellCount} 格`)
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    startRobotClean: async (wholeHome = false) => {
      if (get().role === 'guest' || get().robotStarting) return
      const { floorplan: plan, devices, robotTracks } = get()
      const robot = Object.values(devices).find((device) => device.type_code === 'robot')
      if (!plan || !robot) {
        get().pushToast('error', '当前户型未配置扫地机器人')
        return
      }
      const pose = robotTracks[robot.deviceId]?.pose
      if (pose?.plan_revision === plan.plan_revision && ['cleaning', 'returning', 'charging'].includes(pose.state)) return

      const request = roleRequest
      set({ robotStarting: true })
      playRobotStart()
      try {
        let currentPlan = get().robotPlan
        if (!currentPlan || currentPlan.floorPlanId !== plan.id || currentPlan.plan_revision !== plan.plan_revision
          || (wholeHome && currentPlan.targetRoomId !== null)) {
          currentPlan = await api.planRobot(robot.deviceId, plan.id, plan.plan_revision, null)
          if (request !== roleRequest) return
          set({ robotPlan: currentPlan })
        }
        await api.startRobot(robot.deviceId, currentPlan.taskId, plan.plan_revision)
        if (request !== roleRequest) return
        get().setMode('monitor')
        get().pushToast('success', '扫地机器人已出发，清扫期间锁定户型编辑')
      } catch (err) {
        if (request === roleRequest) get().pushToast('error', getErrorMsg(err))
      } finally {
        if (request === roleRequest) set({ robotStarting: false })
      }
    },

    stopRobotClean: async () => {
      if (get().role === 'guest') return
      const robot = Object.values(get().devices).find((d) => d.type_code === 'robot')
      if (!robot) return
      try {
        await api.stopRobot(robot.deviceId)
        get().pushToast('info', '已终止清扫任务并解锁户型编辑')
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
        get().pushToast('info', '已触发 A* 最短路径自动回充')
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    resetDemoPreset: async (preset) => {
      try {
        await api.resetDemo(preset)
        set({ robotPlan: null, lastSceneKey: null, mode: preset === 'blank' ? 'edit' : 'monitor' })
        await get().bootstrap()
        get().pushToast('success', preset === 'full' ? '已重置为 110㎡ 三口之家完整演示环境' : '已切换为空白演练环境')
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    exportFloorplanJson: async () => {
      const plan = get().floorplan
      if (!plan) return
      try {
        const data = await api.exportFurniture(plan.id)
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = `smarthome-furniture-v${data.plan_revision}.json`
        a.click()
        URL.revokeObjectURL(url)
        get().pushToast('success', `已导出 ${data.furniture.length} 件物品 JSON`)
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    importFloorplanJson: async (raw) => {
      const plan = get().floorplan
      if (!plan) return
      try {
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
        await api.importFurniture({
          floorPlanId: plan.id,
          plan_revision: plan.plan_revision,
          furniture: items,
        })
        await get().bootstrap()
        get().pushToast('success', `已导入 ${items.length} 件家居物品并持久化`)
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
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
