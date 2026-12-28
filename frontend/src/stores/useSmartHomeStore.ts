import { readTabValue, writeTabValue } from '../utils/tabStorage'
import { create } from 'zustand'
import { ApiError, api, openStateSocket, setAuthToken, setUnauthorizedHandler } from '../api/client'
import { findFurniturePosition, placementRoom, furnitureBounds, newLayoutId, placeItem, findFurnitureRoom } from '../features/floorplan/furnitureGeometry'
import { triggerP3RTransition } from '../utils/p3rMotion'
import { sceneKeyFor } from '../utils/sceneShortcuts'
import { isSoundEnabled, playDoorSound, playDropSound, playRobotStart, playSceneChord, playToggleSound, setSoundEnabled } from '../utils/sound'
import { CAP_LABELS, formatCapabilityValue, RUN_STATUS_LABELS } from '../utils/labels'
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
  RuleDraft,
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

type Decision = 'confirm' | 'alternative' | 'cancel'
interface Question {
  title: string
  detail: string
  confirm: string
  alternative?: string
  cancel?: string
  matchName?: string
  danger?: boolean
}
export interface ActiveQuestion extends Question {
  finish: (result: Decision) => void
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
  houseMode: string | null
  clearHouseMode: () => Promise<void>
  robotStarting: boolean
  mode: 'monitor' | 'edit'
  rightTab: 'inspector' | 'scenes' | 'env' | 'robot'
  wsStatus: 'connecting' | 'connected' | 'reconnecting'
  loading: boolean
  loadFailed: boolean

  seq: number
  floorplan: FloorPlanSnapshot | null
  draftPlan: FloorPlanSnapshot | null
  plans: FloorPlanSnapshot[]
  draftHistory: FloorPlanSnapshot[]
  redoHistory: FloorPlanSnapshot[]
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
  envRoomId: number | null
  selectEnvRoom: (roomId: number) => void
  stateLogs: StateLogItem[]

  selectedFurnitureId: number | null
  selectedDeviceId: string | null
  viewTarget: number | 'overview' | 'top'
  viewRevision: number
  searchQuery: string
  toasts: ToastMsg[]
  question: ActiveQuestion | null

  // Actions
  ask: (options: Question) => Promise<Decision>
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
  focusView: (target: SmartHomeState['viewTarget']) => void
  setSearchQuery: (q: string) => void
  selectItem: (furnitureId: number | null, deviceId: string | null, tab?: SmartHomeState['rightTab']) => void

  bootstrap: () => Promise<void>
  refreshLogsAndRuns: (background?: boolean) => Promise<void>
  loadStateLogs: (deviceId: string) => Promise<void>

  // Floorplan editing (Link B)
  updateDraftFurniture: (id: number, patch: Partial<Pick<PlacedFurniture, 'x_cm' | 'y_cm' | 'rot_deg' | 'w_cm' | 'h_cm'>>) => boolean
  addPartition: (next: FloorPlanSnapshot) => void
  undoDraft: () => void
  redoDraft: () => void
  switchPlan: (id: number) => Promise<void>
  prepareHome: (plan: FloorPlanSnapshot, roomIds: number[], codes: string[]) => string | void
  restoreDevice: (device: DeviceProjection) => void
  renameItem: (id: number, name: string) => void
  toggleOpening: (openingId: string) => Promise<void>
  saveDraftFloorplan: () => Promise<boolean>
  finishEditing: (save: boolean) => Promise<void>
  addItemToRoom: (typeCode: string, roomId: number, dropPos?: Point) => void
  removeFurniture: (itemId: number) => Promise<void>
  createBlankRoom: (name: string, width: number, height: number) => Promise<void>

  // Device control (Link A)
  sendDeviceCommand: (deviceId: string, capability: string, value: boolean | number | string) => Promise<void>
  releaseManualOverride: (deviceId: string) => Promise<void>
  registerDeviceType: (body: DeviceType) => Promise<void>

  // F5 / E1 / E2 / Demo
  triggerScene: (sceneId: number, release?: string[]) => Promise<void>
  updateEnvContext: (patch: {
    season?: Season
    outdoor_temp?: number
    sensor?: { sensorId: string; value?: boolean | number; offline?: boolean }
  }) => Promise<void>
  saveRule: (rule: RuleDraft) => Promise<string | void>
  planRobotClean: (targetRoomId?: number | null, selection?: import('../types/smarthome').Selection) => Promise<void>
  startRobotClean: (wholeHome?: boolean) => Promise<void>
  setRobotPaused: (paused: boolean) => Promise<void>
  stopRobotClean: () => Promise<void>
  returnRobotToDock: () => Promise<void>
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
    houseMode: null,
    robotStarting: false,
    mode: 'monitor',
    rightTab: 'inspector',
    wsStatus: 'connecting',
    loading: false,
    loadFailed: false,

    seq: 0,
    floorplan: null,
    draftPlan: null,
    plans: [], draftHistory: [], redoHistory: [],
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
    envRoomId: null,
    stateLogs: [],

    selectedFurnitureId: null,
    selectedDeviceId: null,
    viewTarget: 'overview', viewRevision: 0,
    searchQuery: '',
    toasts: [],
    followRobot: false,
    logsOpen: false,
    systemLogs: [],
    logsLoading: false,
    logsError: null,
    planSaving: false,
  } satisfies Partial<SmartHomeState>
}

function inPlan(plan: FloorPlanSnapshot, device: DeviceProjection) {
  return device.furnitureId == null
    ? plan.rooms.some((r) => r.id === device.roomId)
    : plan.furniture.some((f) => f.id === device.furnitureId)
}

function rulesFor(plan: FloorPlanSnapshot | null, devices: SmartHomeState['devices'], rules: RuleItem[]) {
  if (!plan) return []
  return rules.filter((rule) => rule.roomId === null
    ? rule.actions_config.every((action) => Object.hasOwn(devices, String(action.deviceId)))
    : plan.rooms.some((r) => r.id === rule.roomId))
}

function projectSnapshot(snap: StateSnapshot, plan: FloorPlanSnapshot | null) {
  const devices = snap.devices.filter((d) => plan && inPlan(plan, d))
  const samples = snap.envSamples.filter((sample) => plan?.rooms.some((r) => r.id === sample.roomId))
  const tracks = snap.robotTracks.filter((track) => track.pose.floorPlanId === plan?.id)
  return {
    seq: snap.seq,
    devices: Object.fromEntries(devices.map((device) => [device.deviceId, device])),
    envSamples: Object.fromEntries(samples.map((sample) => [sample.sensorId, sample])),
    robotTracks: Object.fromEntries(tracks.map((track) => [track.pose.robotId, track])),
  }
}

function draftKey(user: UserProfile, plan: FloorPlanSnapshot) {
  return `aurahome:draft:${user.username}:${plan.id}`
}

async function restoredDraft({ currentUser, ask, pushToast }: SmartHomeState, plan: FloorPlanSnapshot) {
  const key = draftKey(currentUser!, plan)
  const raw = readTabValue(key)
  if (!raw) return
  let draft: FloorPlanSnapshot
  try {
    draft = JSON.parse(raw)
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err
    writeTabValue(key, null)
    pushToast('error', '草稿损坏，已载入上次保存的户型')
    return
  }
  if (draft?.id === plan.id && draft.plan_revision === plan.plan_revision && Array.isArray(draft.rooms)
      && Array.isArray(draft.furniture) && Array.isArray(draft.walls) && Array.isArray(draft.openings)) {
    const choice = await ask({
      title: '发现未保存的布置',
      detail: `「${plan.name}」有一份草稿，丢弃后无法找回。`,
      cancel: '恢复草稿', confirm: '丢弃草稿', danger: true,
    })
    if (choice !== 'confirm') return draft
  } else {
    pushToast('info', '户型已更新，旧草稿不再适用')
  }
  writeTabValue(key, null)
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
  let pendingPanel: number | null = null
  let historyRequest = 0
  let stalePlan = false
  const pending = new Map<string, { status: 'sending' | 'accepted'; deviceId: string; capability: string; value: unknown }>()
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
    get().question?.finish('cancel')
    ++panelRequest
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

  const activeKey = () => 'aurahome:active:' + get().currentUser!.username
  const activePlan = (plans: FloorPlanSnapshot[]) =>
    plans.find((p) => p.id === Number(readTabValue(activeKey()))) ?? plans[0] ?? null

  const stageDraft = (next: FloorPlanSnapshot) => {
    set((s) => ({
      draftPlan: next, redoHistory: [],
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
      .map((item) => ({ furnitureId: item.id, deviceId: item.deviceId ?? `dev-${newLayoutId()}`, reuse: Boolean(item.deviceId) }))
    const saved = await api.saveFloorplan(plan, bindings, detach)
    if (version !== sessionVersion) return false
    const binding = bindings.find((b) => b.furnitureId === selectedFurnitureId)
    const selected = saved.furniture.find((item) =>
      binding ? item.deviceId === binding.deviceId : item.id === selectedFurnitureId,
    )
    stalePlan = false
    set((s) => ({
      plans: s.plans.map((p) => p.id === saved.id ? saved : p),
      floorplan: saved, draftPlan: saved, draftHistory: [], redoHistory: [], dirty: false, robotPlan: null,
      viewTarget: 'overview', viewRevision: 0,
    }))
    if (plan.smartSetup || bindings.length || detach.length || plan.rooms.length !== floorplan!.rooms.length) {
      await get().bootstrap()
      if (version !== sessionVersion || get().loadFailed) return false
    }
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

  // Capture the cursor first so edits during the other reads are replayed by the socket.
  const fetchWorkspace = async () => {
    const { role } = get()
    const snap = await api.getStateSnapshot()
    const [plans, types, envLatest, scenes, envRules] = await Promise.all([
      api.getFloorplans(), api.getTypes(), api.getEnvLatest(),
      role === 'guest' ? [] : api.getScenes(),
      role === 'guest' ? [] : api.getEnvRules(),
    ])
    return { snap, plans, types, envLatest, scenes, envRules }
  }

  const scheduleSync = (delay: number) => {
    const id = retireSocket()
    set({ wsStatus: 'reconnecting' })
    const sync = async () => {
      reconnectTimer = null
      if (get().planSaving) {
        reconnectTimer = window.setTimeout(sync, 150)
        return
      }
      try {
        const { snap, plans, types, envLatest, scenes, envRules } = await fetchWorkspace()
        if (id !== connectionId) return
        if (get().planSaving) return scheduleSync(150)
        const floorplan = activePlan(plans)
        const { dirty, selectedDeviceId, floorplan: previous, followRobot } = get()
        const changed = floorplan?.id !== previous?.id || floorplan?.plan_revision !== previous?.plan_revision
        if (dirty && changed && !stalePlan) {
          stalePlan = true
          get().pushToast('info', '户型已在其他窗口更新，当前草稿已保留。放弃草稿后可加载新版。')
        }
        const snapshot = projectSnapshot(snap, floorplan)
        ++panelRequest
        set({
          ...snapshot, types, plans,
          followRobot: followRobot && Object.values(snapshot.robotTracks).some(({ pose }) =>
            pose.state === 'cleaning' || pose.state === 'returning'),
          envSeason: envLatest.season, envOutdoorTemp: envLatest.outdoor_temp,
          scenes: rulesFor(floorplan, snapshot.devices, scenes),
          envRules: rulesFor(floorplan, snapshot.devices, envRules),
          ...(!dirty && { floorplan, draftPlan: floorplan }),
          ...(changed && { robotPlan: null, viewTarget: 'overview', viewRevision: 0, sceneRuns: [], envLogs: [] }),
        })
        if (selectedDeviceId && snapshot.devices[selectedDeviceId]) void get().loadStateLogs(selectedDeviceId)
        else if (selectedDeviceId && !dirty) get().selectItem(null, null)
        connectSocket(snap.seq)
      } catch (err) {
        if (id !== connectionId) return
        get().pushToast('error', getErrorMsg(err))
        scheduleSync(1800)
      }
    }
    reconnectTimer = window.setTimeout(sync, delay)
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
        scheduleSync(code === 4409 ? 300 : 1800)
      },
      () => {
        if (id !== connectionId) return
        set({ wsStatus: 'connected' })
        for (const [requestId, { status }] of pending) {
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
    timeOfDay: 'afternoon',
    soundOn: isSoundEnabled(),

    question: null,
    ask: (options) => new Promise((resolve) => {
      if (get().question) return resolve('cancel')
      const finish = (choice: Decision) => {
        set({ question: null })
        resolve(choice)
      }
      set({ question: { ...options, finish } })
    }),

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
        pose.plan_revision === get().floorplan?.plan_revision && ['cleaning', 'returning', 'charging', 'paused'].includes(pose.state),
      ))) {
        get().pushToast('info', '清扫任务结束后可编辑户型')
        return
      }
      set((s) => ({
        mode,
        rightTab: mode === 'edit' ? 'inspector' : s.rightTab,
        draftPlan: s.floorplan,
        draftHistory: [], redoHistory: [],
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

    focusView: (viewTarget) => {
      const { mode, floorplan, selectedFurnitureId, selectedDeviceId, devices, envSamples } = get()
      set((s) => ({ viewTarget, viewRevision: s.viewRevision + 1, followRobot: false }))
      if (typeof viewTarget !== 'number' || mode === 'edit') return
      if (Object.values(envSamples).some((sample) => sample.roomId === viewTarget)) {
        get().selectEnvRoom(viewTarget)
      }
      if (!floorplan) return
      const current = floorplan.furniture.find((item) => item.id === selectedFurnitureId)
      const room = current?.roomId ?? (selectedDeviceId && devices[selectedDeviceId].roomId)
      if (room === viewTarget) return
      const items = floorplan.furniture.filter((item) => item.roomId === viewTarget)
      const item = items.find((item) => item.deviceId) ?? items[0]
      const unplaced = !item?.deviceId && Object.values(devices).find((d) => d.roomId === viewTarget)
      const deviceId = unplaced ? unplaced.deviceId : item?.deviceId ?? null
      get().selectItem(unplaced ? null : item?.id ?? null, deviceId, get().rightTab)
    },
    setSearchQuery: (q) => set({ searchQuery: q }),

    selectItem: (furnitureId, deviceId, rightTab = 'inspector') => {
      const { floorplan, viewTarget, mode, selectedDeviceId, stateLogs } = get()
      const roomId = mode === 'monitor' && typeof viewTarget === 'number'
        ? floorplan?.furniture.find((item) => item.id === furnitureId)?.roomId : undefined
      set({
        selectedFurnitureId: furnitureId,
        selectedDeviceId: deviceId,
        rightTab,
        viewTarget: roomId ?? viewTarget,
        stateLogs: selectedDeviceId === deviceId ? stateLogs : [],
      })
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
          const { snap, plans, types, envLatest, scenes, envRules } = await fetchWorkspace()
          if (request !== sessionVersion) return
          stalePlan = false
          const floorplan = activePlan(plans)
          const [house, restored] = await Promise.all([
            floorplan && role !== 'guest' ? api.getHouseMode(floorplan.id) : null,
            floorplan && role === 'admin' ? restoredDraft(get(), floorplan) : undefined,
          ])
          if (request !== sessionVersion) return
          const snapshot = projectSnapshot(snap, floorplan)
          const { devices } = snapshot
          const firstLamp = floorplan?.furniture.find((item) => item.type_code === 'lamp' && item.deviceId)
          const firstDevice = firstLamp ? devices[firstLamp.deviceId!] : Object.values(devices)[0]
          const selectedDeviceId = get().selectedDeviceId && devices[get().selectedDeviceId!]
            ? get().selectedDeviceId
            : firstDevice?.deviceId ?? null
          const selectedFurnitureId = selectedDeviceId ? devices[selectedDeviceId]?.furnitureId ?? null : null

          set({
            plans, floorplan, houseMode: house && house.mode,
            draftPlan: restored ?? floorplan,
            draftHistory: restored ? [floorplan!] : [],
            redoHistory: [],
            dirty: Boolean(restored),
            ...(restored && { mode: 'edit' }),
            types,
            ...snapshot,
            envSeason: envLatest.season,
            envOutdoorTemp: envLatest.outdoor_temp,
            scenes: rulesFor(floorplan, devices, scenes),
            sceneRuns: [],
            envRules: rulesFor(floorplan, devices, envRules),
            envLogs: [],
            viewTarget: 'overview', viewRevision: 0,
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
                void get().refreshLogsAndRuns(true)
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

    selectEnvRoom: (envRoomId) => {
      set({ envRoomId, envLogs: [] })
      if (get().rightTab === 'env') void get().refreshLogsAndRuns()
    },

    refreshLogsAndRuns: async (background = false) => {
      if (get().authStatus !== 'authenticated' || get().authLoading || get().role === 'guest') return
      const { rightTab } = get()
      if (rightTab !== 'scenes' && rightTab !== 'env') return
      // A timer tick must not invalidate a slow response. User actions still take priority.
      if (background && pendingPanel === panelRequest) return
      const request = ++panelRequest
      pendingPanel = request
      const session = sessionVersion
      const current = () => session === sessionVersion && request === panelRequest && rightTab === get().rightTab
      try {
        if (rightTab === 'scenes') {
          const plan = get().floorplan
          if (!plan) return
          const [allScenes, climate, house] = await Promise.all([
            api.getScenes(), api.getEnvLatest(), api.getHouseMode(plan.id),
          ])
          if (!current()) return
          const scenes = rulesFor(get().floorplan, get().devices, allScenes)
          const sceneRuns = await api.getSceneRuns(scenes.map((scene) => scene.id))
          if (!current()) return
          const latest = get().sceneRuns[0]
          const finished = latest?.status === 'running' && sceneRuns.find((r) => r.runId === latest.runId && r.status !== 'running')
          if (finished) {
            const n = finished.actions.filter((a) => a.status === 'success').length
            const manual = finished.actions.filter((a) => a.reason.includes('手动接管'))
            const reason = manual.length ? ` · ${get().devices[manual[0].deviceId]?.name ?? manual[0].deviceId}手动接管` : ''
            const tone = finished.status === 'success' ? 'success' : finished.status === 'failed' ? 'error' : 'info'
            const outcome = RUN_STATUS_LABELS[finished.status] ?? finished.status
            get().pushToast(tone, `场景执行${outcome} · 完成 ${n}/${finished.actions.length}${reason}`)
          }
          set({ scenes, sceneRuns, houseMode: house.mode, envSeason: climate.season, envOutdoorTemp: climate.outdoor_temp })
        } else {
          const allRules = await api.getEnvRules()
          if (!current()) return
          const { floorplan, envSamples, devices, envRoomId } = get()
          const envRules = rulesFor(floorplan, devices, allRules)
          const sensed = new Set(Object.values(envSamples).map((sample) => sample.roomId))
          const active = envRoomId !== null && sensed.has(envRoomId)
            ? envRoomId : floorplan?.rooms.find((room) => sensed.has(room.id))?.id
          const visible = envRules.filter((rule) => rule.roomId === active || rule.roomId === null)
          const envLogs = await api.getEnvLogs(visible.map((r) => r.id), active)
          if (!current()) return
          set({ envLogs, envRules })
        }
      } catch (err) {
        if (session === sessionVersion && request === panelRequest) console.error('面板刷新失败', err)
      } finally {
        if (request === pendingPanel) pendingPanel = null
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
          box.right - box.left, box.bottom - box.top, draftPlan.dock, draftPlan.edit_grid_cm, current, draftPlan.walls,
        )
        if (position) {
          Object.assign(next, position)
          room = original
        }
      }
      if (!room) {
        get().pushToast('error', '物品重叠或超出房间，请调整位置或尺寸')
        return false
      }
      if (current.id < 0 && current.deviceId && room.id !== current.roomId) {
        get().pushToast('info', '请先保存放回的设备，再移动到其他房间。')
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
      return { draftPlan: previous, draftHistory, redoHistory: [...s.redoHistory, s.draftPlan!], dirty: previous !== s.floorplan,
        ...(removed && { selectedFurnitureId: null, selectedDeviceId: null, stateLogs: [] }) }
    }),

    redoDraft: () => set((s) => {
      const next = s.redoHistory.at(-1)
      if (!next || s.planSaving) return s
      return { draftPlan: next, draftHistory: [...s.draftHistory, s.draftPlan!], dirty: true,
        redoHistory: s.redoHistory.slice(0, -1), selectedFurnitureId: null, selectedDeviceId: null, stateLogs: [] }
    }),

    renameItem: (id, name) => {
      const plan = get().draftPlan!
      if (!name || get().planSaving || plan.furniture.find((item) => item.id === id)!.name === name) return
      stageDraft({ ...plan, furniture: plan.furniture.map((item) => item.id === id ? { ...item, name } : item) })
    },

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
        writeTabValue(draftKey(get().currentUser!, get().floorplan!), null)
        set({ mode: 'monitor', draftHistory: [], dirty: false, draftPlan: null, floorplan: null })
        await get().bootstrap()
        return
      }
      const selected = get().selectedFurnitureId
      if (!save && selected !== null && selected < 0) get().selectItem(null, null)
      set((state) => ({ mode: 'monitor', draftPlan: state.floorplan, draftHistory: [], redoHistory: [], dirty: false }))
    },

    switchPlan: async (id) => {
      if (get().planSaving || get().loading || id === get().floorplan?.id) return
      writeTabValue(activeKey(), String(id))
      resetWorkspace()
      set(emptyWorkspace())
      await get().bootstrap()
    },

    createBlankRoom: async (name, width, height) => {
      const polygon = [
        { x_cm: 0, y_cm: 0 }, { x_cm: width, y_cm: 0 },
        { x_cm: width, y_cm: height }, { x_cm: 0, y_cm: height },
      ]
      let created: FloorPlanSnapshot
      const ok = await runPlanMutation(async () => {
        created = await api.createFloorplan({
          name, width_cm: width, height_cm: height, edit_grid_cm: 20, robot_grid_cm: 40,
          walls: polygon.map((start, i) => ({
            id: `w-${i}`, start, end: polygon[(i + 1) % 4], thickness_cm: 10,
          })),
          openings: [], rooms: [{ id: -1, name: '客厅', is_public: false, polygon }], furniture: [],
          dock: { id: 'dock-01', x_cm: 60, y_cm: 60, rot_deg: 0 },
        })
      })
      if (!ok) return
      await get().switchPlan(created!.id)
      if (get().floorplan?.id === created!.id) {
        get().setMode('edit')
        get().pushToast('success', '已创建户型')
      }
    },

    addItemToRoom: (typeCode, roomId, dropPos) => {
      const { mode, draftPlan: plan, types, planSaving } = get()
      if (mode !== 'edit' || !plan || planSaving) return
      const type = types.find((item) => item.type_code === typeCode)!
      const next = placeItem(plan, type, roomId, dropPos)
      if (!next) return get().pushToast('error', `当前房间没有足够空间放置${type.display_name}`)
      stageDraft(next)
      get().selectItem(next.furniture.at(-1)!.id, null)
      playDropSound()
    },

    restoreDevice: (device) => {
      const { draftPlan, types, planSaving } = get()
      if (planSaving) return
      const type = types.find((t) => t.type_code === device.type_code)!
      const next = placeItem(draftPlan!, type, device.roomId!)
      if (!next) return get().pushToast('error', '原房间空间不足，请调整布局后再放回。')
      const item = next.furniture.at(-1)!
      item.deviceId = device.deviceId
      item.name = device.name!
      stageDraft(next)
      get().selectItem(item.id, device.deviceId)
    },

    prepareHome: (plan, roomIds, codes) => {
      const { types, devices } = get()
      let next = plan
      for (const code of codes) {
        const type = types.find((t) => t.type_code === code)!
        let targets = roomIds
        if (code === 'robot') {
          if (Object.values(devices).some((d) => d.type_code === code)) continue
          const { x_cm: x, y_cm: y } = next.dock!
          const dockRoom = findFurnitureRoom(next.rooms, { left: x, right: x, top: y, bottom: y })
          if (!dockRoom) return '请先将充电桩放在房间内。'
          targets = [dockRoom.id]
        }
        for (const target of targets) {
          if (next.furniture.some((f) => f.type_code === code && f.roomId === target)) continue
          const placed = placeItem(next, type, target)
          if (!placed) return `「${plan.rooms.find((r) => r.id === target)!.name}」放不下${type.display_name}，请减少设备或调整布局。`
          const detached = Object.values(devices).find((d) => d.type_code === code && d.roomId === target
            && !d.furnitureId && !next.furniture.some((f) => f.deviceId === d.deviceId))
          if (detached) {
            const item = placed.furniture.at(-1)!
            item.deviceId = detached.deviceId
            item.name = detached.name!
          }
          next = placed
        }
      }
      if (next.furniture.length > 200) return '每个户型最多放置 200 件物品，请减少设备。'
      stageDraft(next)
      get().selectItem(null, null)
    },

    removeFurniture: async (itemId) => {
      const { draftPlan: plan, mode, planSaving } = get()
      if (mode !== 'edit' || !plan || planSaving) return
      const item = plan.furniture.find((f) => f.id === itemId)
      if (!item || item.type_code === 'robot') return
      if (item.id > 0 && item.deviceId) {
        const choice = await get().ask({
          title: `从户型图移除「${item.name}」？`,
          detail: '设备仍在原房间，可从设备列表控制。',
          confirm: '移除', danger: true,
        })
        if (choice !== 'confirm' || get().draftPlan !== plan || get().mode !== 'edit' || get().planSaving) return
      }
      stageDraft({ ...plan, furniture: plan.furniture.filter((f) => f.id !== itemId) })
      get().selectItem(null, null)
    },

    sendDeviceCommand: async (deviceId, capability, value) => {
      const { role, devices, types } = get()
      if (role === 'guest' && !types.some((type) =>
        type.type_code === devices[deviceId].type_code && type.category === 'lighting',
      )) return
      // Ignore only consecutive identical commands while their receipt is outstanding.
      const previous = Array.from(pending.values()).reverse().find(
        (item) => item.deviceId === deviceId && item.capability === capability,
      )
      if (previous && previous.value === value) return
      if (capability === 'power' && typeof value === 'boolean') playToggleSound(value)
      const requestId = `ui-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      try {
        const connection = connectionId
        pending.set(requestId, { status: 'sending', deviceId, capability, value })
        const result = await api.sendCommand(deviceId, capability, value, requestId)
        if (!pending.has(requestId)) return
        if (result.status !== 'accepted') return finishCommand(result)
        pending.set(requestId, { status: 'accepted', deviceId, capability, value })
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
        get().pushToast('success', `已添加「${body.display_name}」`)
      } catch (err) {
        if (version === sessionVersion) get().pushToast('error', getErrorMsg(err))
        throw err
      }
    },

    clearHouseMode: async () => {
      const { floorplan, role } = get()
      if (!floorplan || role === 'guest') return
      const version = sessionVersion
      try {
        const { mode } = await api.clearHouseMode(floorplan.id)
        if (version !== sessionVersion || floorplan.id !== get().floorplan?.id) return
        ++panelRequest
        set({ houseMode: mode })
      } catch (err) {
        if (version === sessionVersion) get().pushToast('error', getErrorMsg(err))
      }
    },

    triggerScene: async (sceneId, release = []) => {
      if (get().role === 'guest') return
      const request = sessionVersion
      playSceneChord()
      try {
        if (release.length) {
          await Promise.all(release.map((id) => api.releaseOverride(id)))
          if (request !== sessionVersion) return
        }
        const run = await api.runScene(sceneId)
        if (request !== sessionVersion) return
        ++panelRequest
        const scene = get().scenes.find((s) => s.id === sceneId)
        const key = scene ? sceneKeyFor(scene) : null
        set((s) => ({
          rightTab: 'scenes',
          sceneRuns: [run, ...s.sceneRuns.filter((r) => r.runId !== run.runId)],
          timeOfDay: key === 'sleep' ? 'night' : key === 'home' ? 'sunset' : s.timeOfDay,
        }))
        void get().refreshLogsAndRuns()
        const result = run.status === 'skipped' ? '已跳过' : '已触发'
        get().pushToast('info', `${result}「${scene?.name ?? '场景'}」`)
      } catch (err) {
        if (request === sessionVersion) get().pushToast('error', getErrorMsg(err))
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

    saveRule: async (rule) => {
      const version = sessionVersion
      try {
        const saved = await api.saveRule(rule)
        if (version !== sessionVersion) return
        ++panelRequest
        const key = saved.trigger_type === 'manual' ? 'scenes' : 'envRules'
        const list = get()[key]
        set({ [key]: rule.id ? list.map((r) => r.id === saved.id ? saved : r) : [...list, saved] })
        get().pushToast('success', `「${saved.name}」已${saved.enabled ? '保存' : '停用'}`)
      } catch (err) {
        if (version !== sessionVersion) return
        const message = getErrorMsg(err)
        get().pushToast('error', message)
        return message
      }
    },

    planRobotClean: async (targetRoomId = null, selection) => {
      if (get().role === 'guest') return
      const plan = get().floorplan
      const robot = Object.values(get().devices).find((d) => d.type_code === 'robot')
      if (!plan || !robot) {
        get().pushToast('error', '家里还没有扫地机器人')
        return
      }
      const request = sessionVersion
      try {
        const res = await api.planRobot(robot.deviceId, plan.id, plan.plan_revision, targetRoomId, selection)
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
      if (pose?.plan_revision === plan.plan_revision && ['cleaning', 'returning', 'charging', 'paused'].includes(pose.state)) return

      const request = sessionVersion
      set({ robotStarting: true })
      playRobotStart()
      try {
        let currentPlan = get().robotPlan
        const usedTask = pose?.taskId !== undefined && pose.taskId === currentPlan?.taskId
        if (!currentPlan || usedTask || currentPlan.floorPlanId !== plan.id || currentPlan.plan_revision !== plan.plan_revision
          || (wholeHome && (currentPlan.targetRoomId !== null || currentPlan.selection))) {
          const targetRoomId = wholeHome ? null : currentPlan?.targetRoomId ?? null
          currentPlan = await api.planRobot(robot.deviceId, plan.id, plan.plan_revision, targetRoomId, wholeHome ? undefined : currentPlan?.selection)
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

    setRobotPaused: async (paused) => {
      const robot = Object.values(get().devices).find((d) => d.type_code === 'robot')
      if (!robot || get().role === 'guest') return
      const version = sessionVersion
      try {
        await api.setRobotPaused(robot.deviceId, paused)
      } catch (err) {
        if (version === sessionVersion) get().pushToast('error', getErrorMsg(err))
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
        const batch = { floorPlanId: floorplan.id, plan_revision: floorplan.plan_revision, furniture: items }
        const preview = await api.importFurniture({ ...batch, mode: 'preview' })
        if (version !== sessionVersion) return
        if (!preview.added && !preview.conflicts) {
          get().pushToast('info', `${preview.skipped} 件物品已存在，无需导入`)
          return
        }
        const { added, skipped, conflicts } = preview
        const canReplace = conflicts > 0 && !preview.replaceError
        const canAppend = added > 0 && !preview.appendError
        if (!canReplace && !canAppend) {
          get().pushToast('error', [preview.appendError, preview.replaceError].filter(Boolean).join('。'))
          return
        }
        const choice = await get().ask({
          title: `导入家具到「${floorplan.name}」`,
          detail: [
            preview.replaceError && '更新不可用：' + preview.replaceError,
            preview.appendError && '仅新增不可用：' + preview.appendError,
            added && `新增 ${added} 件`, skipped && `跳过 ${skipped} 件重复物品`,
            conflicts && `${conflicts} 件同房间同类物品重名。更新时保留设备绑定`,
          ].filter(Boolean).join('，') + '。',
          alternative: canReplace && canAppend ? '仅新增' : undefined,
          confirm: canReplace ? (added ? '新增并更新' : '更新同名项') : conflicts ? '仅新增' : '导入',
        })
        if (choice === 'cancel' || version !== sessionVersion || get().floorplan !== floorplan) return
        const mode = canReplace && choice === 'confirm' ? 'replace' : 'append'
        const result = await api.importFurniture({ ...batch, mode })
        if (version !== sessionVersion) return
        await get().bootstrap()
        if (version === sessionVersion && !get().loadFailed) get().pushToast('success', `新增 ${result.added} 件，更新 ${result.replaced} 件`)
      })
    },

    applyWsEvent: (ev) => {
      if (ev.seq <= get().seq) return

      if (ev.type === 'plan_changed') {
        const { floorPlanId, plan_revision } = ev.payload as { floorPlanId: number; plan_revision: number }
        set({ seq: ev.seq })
        const known = get().plans.find((plan) => plan.id === floorPlanId)
        if (!known || known.plan_revision < plan_revision) scheduleSync(150)
      } else if (ev.type === 'device_state') {
        const d = ev.payload as DeviceProjection
        const plan = get().floorplan
        if (!plan || !inPlan(plan, d)) return set({ seq: ev.seq })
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
        if (!get().floorplan?.rooms.some((r) => r.id === sample.roomId)) return set({ seq: ev.seq })
        set((s) => ({
          seq: ev.seq,
          envSamples: { ...s.envSamples, [sample.sensorId]: sample },
        }))
      } else if (ev.type === 'robot_pose') {
        const pose = ev.payload as RobotPose
        if (get().floorplan?.id !== pose.floorPlanId) return set({ seq: ev.seq })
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


// Tab-local drafts are independent for each account, plan and committed revision.
let warnedDraft: string | null = null
useSmartHomeStore.subscribe((state, previous) => {
  if (state.role !== 'admin' || !state.floorplan || state.draftPlan === previous.draftPlan) return
  const key = draftKey(state.currentUser!, state.floorplan)
  const persisted = writeTabValue(key, state.dirty ? JSON.stringify(state.draftPlan) : null)
  if (persisted || !state.dirty) {
    warnedDraft = null
  } else if (warnedDraft !== key) {
    warnedDraft = key
    state.pushToast('info', '浏览器无法暂存草稿。请在刷新或关闭页面前保存户型。')
  }
})
