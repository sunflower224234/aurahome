import { create } from 'zustand'
import { ApiError, api, openStateSocket, setAuthToken, setUnauthorizedHandler } from '../api/client'
import { findFurniturePosition, placementRoom, furnitureBounds, newLayoutId } from '../features/floorplan/furnitureGeometry'
import { triggerP3RTransition } from '../utils/p3rMotion'
import { sceneKeyFor, type SceneKey } from '../utils/sceneShortcuts'
import { isSoundEnabled, playDoorSound, playDropSound, playRobotStart, playSceneChord, playToggleSound, setSoundEnabled } from '../utils/sound'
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
  StateSnapshot,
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
  loadFailed: boolean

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
  updateDraftFurniture: (id: number, patch: Partial<Pick<PlacedFurniture, 'x_cm' | 'y_cm' | 'rot_deg'>>) => boolean
  addPartition: (next: FloorPlanSnapshot) => void
  undoDraft: () => void
  toggleOpening: (openingId: string) => Promise<void>
  saveDraftFloorplan: () => Promise<boolean>
  finishEditing: (save: boolean) => Promise<void>
  addItemToRoom: (typeCode: string, roomId: number, dropPos?: Point) => void
  removeFurniture: (itemId: number) => void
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
    loadFailed: false,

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

function projectSnapshot(snap: StateSnapshot) {
  return {
    seq: snap.seq,
    devices: Object.fromEntries(snap.devices.map((device) => [device.deviceId, device])),
    envSamples: Object.fromEntries(snap.envSamples.map((sample) => [sample.sensorId, sample])),
    robotTracks: Object.fromEntries(snap.robotTracks.map((track) => [track.pose.robotId, track])),
  }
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
  let panelRequest = 0
  let historyRequest = 0
  let stalePlan = false
  const pending = new Map<string, 'sending' | 'accepted'>()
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
    stalePlan = false
    pending.clear()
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

  const stageDraft = (next: FloorPlanSnapshot) => {
    set((s) => ({
      draftPlan: next,
      draftHistory: [...s.draftHistory.slice(-19), s.draftPlan!],
      dirty: true,
    }))
  }

  const savePlan = async (plan: FloorPlanSnapshot, version: number) => {
    const { floorplan, types, selectedFurnitureId } = get()
    const remaining = new Set(plan.furniture.map((item) => item.id))
    const detach = floorplan!.furniture.flatMap((item) =>
      item.deviceId && !remaining.has(item.id) ? [item.deviceId] : [],
    )
    const controllable = new Set(types.filter((type) => type.capabilities.length).map((type) => type.type_code))
    const bindings = plan.furniture
      .filter((item) => item.id < 0 && controllable.has(item.type_code))
      .map((item) => ({ furnitureId: item.id, deviceId: `dev-${newLayoutId()}` }))
    const saved = await api.saveFloorplan(plan, bindings, detach)
    if (version !== sessionVersion) return false
    const binding = bindings.find((b) => b.furnitureId === selectedFurnitureId)
    const selected = saved.furniture.find((item) =>
      binding ? item.deviceId === binding.deviceId : item.id === selectedFurnitureId,
    )
    stalePlan = false
    set({ floorplan: saved, draftPlan: saved, draftHistory: [], dirty: false, robotPlan: null })
    if (selectedFurnitureId !== null) get().selectItem(selected?.id ?? null, selected?.deviceId ?? null)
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
      if (version !== sessionVersion) return false
      if (err instanceof ApiError && err.code === 'PLAN_REVISION_MISMATCH') {
        stalePlan = get().dirty
        if (!stalePlan) await get().bootstrap()
        if (version !== sessionVersion || get().loadFailed) return false
        get().pushToast('error', stalePlan ? `${err.message} 草稿已保留，放弃后加载新版。` : '已加载新版户型，请重新操作')
      } else {
        get().pushToast('error', getErrorMsg(err))
      }
      return false
    } finally {
      if (version === sessionVersion) set({ planSaving: false })
    }
  }

  const finishCommand = (res: CommandResult) => {
    if (res.status === 'accepted' || !pending.delete(res.requestId)) return
    if (res.status === 'success') {
      const { devices, types } = get()
      const device = devices[res.deviceId]
      const type = types.find((item) => item.type_code === device?.type_code)
      const spec = type?.capabilities.find((item) => item.cap_key === res.capability)
      const label = Object.hasOwn(CAP_LABELS, res.capability) ? CAP_LABELS[res.capability] : '自定义能力'
      const value = formatCapabilityValue(res.capability, res.value, spec?.unit)
      get().pushToast('success', `已控制「${device?.name ?? type?.display_name ?? '设备'}」：${label} → ${value}`)
    } else {
      get().pushToast('error', res.error?.message ?? (res.status === 'timeout' ? '命令执行超时' : '命令执行失败'))
    }
  }

  const recoverCommand = async (requestId: string) => {
    try {
      finishCommand(await api.getCommand(requestId))
    } catch (err) {
      if (pending.delete(requestId)) get().pushToast('error', getErrorMsg(err))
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
            const [snap, plans, types] = await Promise.all([
              api.getStateSnapshot(), api.getFloorplans(), api.getTypes(),
            ])
            if (id !== connectionId) return
            const snapshot = projectSnapshot(snap)
            const followRobot = get().followRobot && snap.robotTracks.some(({ pose }) =>
              pose.state === 'cleaning' || pose.state === 'returning',
            )
            const floorplan = plans[0] ?? null
            const { dirty, planSaving, selectedDeviceId } = get()
            set({
              ...snapshot, followRobot, types,
              ...(!dirty && !planSaving && { floorplan, draftPlan: floorplan }),
            })
            if (selectedDeviceId && snapshot.devices[selectedDeviceId]) void get().loadStateLogs(selectedDeviceId)
            else if (selectedDeviceId) get().selectItem(null, null)
            connectSocket(snap.seq)
          } catch (err) {
            if (id !== connectionId) return
            get().pushToast('error', getErrorMsg(err))
            connectSocket(get().seq)
          }
        }, code === 4409 ? 300 : 1800)
      },
      () => {
        if (id !== connectionId) return
        set({ wsStatus: 'connected' })
        for (const [requestId, status] of pending) {
          if (status === 'accepted') void recoverCommand(requestId)
        }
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
      if (mode === 'monitor' && (get().dirty || stalePlan)) {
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
        set({ loading: true, loadFailed: false, wsStatus: 'connecting' })
        try {
          const [plans, types, snap, envLatest, scenes, envRules] = await Promise.all([
            api.getFloorplans(),
            api.getTypes(),
            api.getStateSnapshot(),
            api.getEnvLatest(),
            role === 'guest' ? [] : api.getScenes(),
            role === 'guest' ? [] : api.getEnvRules(),
          ])
          if (request !== sessionVersion) return
          stalePlan = false
          const floorplan = plans[0] ?? null
          const snapshot = projectSnapshot(snap)
          const { devices } = snapshot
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
            ...snapshot,
            envSeason: envLatest.season,
            envOutdoorTemp: envLatest.outdoor_temp,
            scenes,
            sceneRuns: [],
            envRules,
            envLogs: [],
            filterRoomId: null,
            searchQuery: '',
            selectedDeviceId,
            selectedFurnitureId,
            stateLogs: [],
            loading: false,
          })

          if (selectedDeviceId) {
            void get().loadStateLogs(selectedDeviceId)
          }
          connectSocket(snap.seq)
          void get().refreshLogsAndRuns()

          if (!pollTimer) {
            pollTimer = window.setInterval(() => {
              if (get().role !== 'guest' && (get().rightTab === 'scenes' || get().rightTab === 'env')) {
                void get().refreshLogsAndRuns()
              }
            }, 2500)
          }
        } catch (err) {
          if (request !== sessionVersion) return
          set({ loading: false, loadFailed: true, wsStatus: 'reconnecting' })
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
      const { rightTab } = get()
      if (rightTab !== 'scenes' && rightTab !== 'env') return
      const request = ++panelRequest
      const session = sessionVersion
      try {
        if (rightTab === 'scenes') {
          const [sceneRuns, climate] = await Promise.all([api.getSceneRuns(), api.getEnvLatest()])
          if (session !== sessionVersion || request !== panelRequest) return
          set({ sceneRuns, envSeason: climate.season, envOutdoorTemp: climate.outdoor_temp })
        } else {
          const [envLogs, envRules] = await Promise.all([api.getEnvLogs(20), api.getEnvRules()])
          if (session !== sessionVersion || request !== panelRequest) return
          set({ envLogs, envRules })
        }
      } catch (err) {
        if (session === sessionVersion && request === panelRequest) console.error('面板刷新失败', err)
      }
    },

    loadStateLogs: async (deviceId) => {
      const session = sessionVersion
      const request = ++historyRequest
      try {
        const logs = await api.getStateLogs(deviceId, 24)
        if (session === sessionVersion && request === historyRequest && get().selectedDeviceId === deviceId) {
          set({ stateLogs: logs })
        }
      } catch (err) {
        if (session === sessionVersion && request === historyRequest) console.error('设备历史读取失败', err)
      }
    },

    updateDraftFurniture: (id, patch) => {
      const { draftPlan, mode, planSaving } = get()
      if (mode !== 'edit' || !draftPlan || planSaving) return false
      const current = draftPlan.furniture.find((item) => item.id === id)!
      if (Object.entries(patch).every(([key, value]) => current[key as keyof PlacedFurniture] === value)) return false
      const next = { ...current, ...patch }
      let room = placementRoom(draftPlan, next)
      if (!room && patch.rot_deg !== undefined) {
        const original = draftPlan.rooms.find((r) => r.id === current.roomId)!
        const box = furnitureBounds(next)
        const position = findFurniturePosition(
          original, draftPlan.furniture.filter((item) => item.id !== id),
          box.right - box.left, box.bottom - box.top, draftPlan.dock, draftPlan.edit_grid_cm, current,
        )
        if (position) {
          Object.assign(next, position)
          room = original
        }
      }
      if (!room) {
        get().pushToast('error', '位置重叠或超出房间，请选择空位')
        return false
      }
      stageDraft({
        ...draftPlan,
        furniture: draftPlan.furniture.map((item) => item === current ? { ...next, roomId: room.id } : item),
      })
      return true
    },

    addPartition: stageDraft,

    undoDraft: () => set((s) => {
      const previous = s.draftHistory.at(-1)
      if (!previous || s.planSaving) return s
      const draftHistory = s.draftHistory.slice(0, -1)
      const removed = s.selectedFurnitureId !== null && !previous.furniture.some((item) => item.id === s.selectedFurnitureId)
      return { draftPlan: previous, draftHistory, dirty: previous !== s.floorplan,
        ...(removed && { selectedFurnitureId: null, selectedDeviceId: null, stateLogs: [] }) }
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
        stageDraft(next)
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
      triggerP3RTransition('slash-ribbon', 'SAVED')
      get().pushToast('success', '房间布置已保存')
      return true
    }),

    finishEditing: async (save) => {
      if (get().mode !== 'edit' || get().planSaving) return
      if (save && get().dirty && !await get().saveDraftFloorplan()) return
      if (stalePlan) {
        set({ mode: 'monitor', draftHistory: [], dirty: false, draftPlan: null, floorplan: null })
        await get().bootstrap()
        return
      }
      const selected = get().selectedFurnitureId
      if (!save && selected !== null && selected < 0) get().selectItem(null, null)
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
              id: -1,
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

    addItemToRoom: (typeCode, roomId, dropPos) => {
      const { mode, draftPlan: plan, types, planSaving } = get()
      if (mode !== 'edit' || !plan || planSaving) return
      const type = types.find((item) => item.type_code === typeCode)!
      const room = plan.rooms.find((item) => item.id === roomId)!
      const { default_w_cm: w_cm, default_h_cm: h_cm } = type
      const position = findFurniturePosition(room, plan.furniture, w_cm, h_cm, plan.dock, plan.edit_grid_cm, dropPos)
      if (!position) {
        get().pushToast('error', `「${room.name}」没有足够空间放置${type.display_name}`)
        return
      }
      const id = Math.min(0, ...plan.furniture.map((item) => item.id)) - 1
      const names = new Set(plan.furniture.map((item) => item.name))
      const base = room.name + type.display_name
      let name = base
      for (let n = 2; names.has(name); n++) name = `${base} ${n}`
      const item = { id, roomId, type_code: typeCode, name, ...position, w_cm, h_cm,
        rot_deg: 0, blocks_robot: type.category === 'furniture', deviceId: null }
      stageDraft({ ...plan, furniture: [...plan.furniture, item] })
      get().selectItem(id, null)
      playDropSound()
    },

    removeFurniture: (itemId) => {
      const { draftPlan: plan, mode, planSaving } = get()
      if (mode !== 'edit' || !plan || planSaving) return
      const item = plan.furniture.find((f) => f.id === itemId)!
      if (item.type_code === 'robot') return
      if (item.deviceId && !window.confirm(`从图上移除「${item.name}」？保存后设备仍在原房间，可从设备列表控制。`)) return
      stageDraft({ ...plan, furniture: plan.furniture.filter((f) => f.id !== itemId) })
      get().selectItem(null, null)
    },

    sendDeviceCommand: async (deviceId, capability, value) => {
      const { role, devices, types } = get()
      if (role === 'guest' && !types.some((type) =>
        type.type_code === devices[deviceId].type_code && type.category === 'lighting',
      )) return
      if (capability === 'power' && typeof value === 'boolean') playToggleSound(value)
      const requestId = `ui-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      try {
        const connection = connectionId
        pending.set(requestId, 'sending')
        const result = await api.sendCommand(deviceId, capability, value, requestId)
        if (!pending.has(requestId)) return
        if (result.status !== 'accepted') return finishCommand(result)
        pending.set(requestId, 'accepted')
        if (connection !== connectionId && get().wsStatus === 'connected') void recoverCommand(requestId)
      } catch (err) {
        if (pending.delete(requestId)) get().pushToast('error', getErrorMsg(err))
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
        const created = await api.createType(body)
        if (version !== sessionVersion) return
        set((s) => ({ types: [...s.types, created] }))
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
      } catch (err) {
        get().pushToast('error', getErrorMsg(err))
      }
    },

    updateEnvContext: async (patch) => {
      const version = sessionVersion
      try {
        const res = await api.updateEnvContext(patch)
        if (version !== sessionVersion) return
        ++panelRequest
        set({ envSeason: res.season, envOutdoorTemp: res.outdoor_temp })
        if (get().rightTab === 'env') void get().refreshLogsAndRuns()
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
        ++panelRequest
        set((s) => ({ envRules: s.envRules.map((r) => (r.id === updated.id ? updated : r)) }))
        get().pushToast('success', `规则「${updated.name}」已更新`)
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
      const version = sessionVersion
      try {
        const { pose } = await api.returnRobot(robot.deviceId)
        if (version !== sessionVersion) return
        if (pose.state === 'failed') get().pushToast('error', '没有可达的回充路线')
        else get().pushToast('info', '扫地机器人正在回充')
      } catch (err) {
        if (version === sessionVersion) get().pushToast('error', getErrorMsg(err))
      }
    },

    resetDemoPreset: async (preset) => {
      await runPlanMutation(async (version) => {
        await api.resetDemo(preset)
        if (version !== sessionVersion) return
        pending.clear()
        ++panelRequest
        ++historyRequest
        set({ ...emptyWorkspace(), timeOfDay: get().timeOfDay, planSaving: true, mode: preset === 'blank' ? 'edit' : 'monitor' })
        await get().bootstrap()
        if (version === sessionVersion && !get().loadFailed) get().pushToast('success', preset === 'full' ? '已恢复完整演示' : '已切换到空白房间')
      })
    },

    exportFloorplanJson: async () => {
      const { floorplan: plan, dirty } = get()
      if (!plan) return
      if (dirty) {
        get().pushToast('info', '请先保存或放弃当前布置，再导出家具')
        return
      }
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
        const { floorplan, dirty } = get()
        if (!floorplan) {
          get().pushToast('info', '请先新建房间')
          return false
        }
        if (dirty) {
          get().pushToast('info', '请先保存或放弃当前布置，再导入家具')
          return false
        }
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
        const imported = await api.importFurniture({
          floorPlanId: floorplan.id,
          plan_revision: floorplan.plan_revision,
          furniture: items,
        })
        if (version !== sessionVersion) return
        const saved = { ...floorplan, furniture: imported.furniture, plan_revision: imported.plan_revision }
        set({ floorplan: saved, draftPlan: saved, robotPlan: null })
        get().pushToast('success', `已导入 ${items.length} 件家具`)
      })
    },

    applyWsEvent: (ev) => {
      if (ev.seq <= get().seq) return

      if (ev.type === 'device_state') {
        const d = ev.payload as DeviceProjection
        set((s) => ({
          seq: ev.seq,
          devices: {
            ...s.devices,
            [d.deviceId]: { ...s.devices[d.deviceId], ...d },
          },
        }))
        if (d.type_code !== 'robot' && get().selectedDeviceId === d.deviceId) {
          void get().loadStateLogs(d.deviceId)
        }
      } else if (ev.type === 'command_result') {
        set({ seq: ev.seq })
        const res = ev.payload as CommandResult
        finishCommand(res)
      } else if (ev.type === 'env_sample') {
        const sample = ev.payload as EnvSample
        set((s) => ({
          seq: ev.seq,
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
            seq: ev.seq,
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
