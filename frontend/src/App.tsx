import { HomeManager } from './features/devices/HomeManager'
import { useEffect, useRef, useState } from 'react'
import {
  Bot,
  Check,
  ChevronDown,
  CircleAlert,
  ClipboardList,
  Download,
  House,
  PencilRuler,
  Layers,
  LogOut,
  Plus,
  Sliders,
  Sparkles,
  Thermometer,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { api } from './api/client'
import { P3RBackdrop } from './components/P3RBackdrop'
import { P3RTransitionStage } from './components/P3RTransitionStage'
import { AuthSplash, LoginScreen } from './features/auth/LoginScreen'
import { AddDeviceTypeModal } from './features/devices/AddDeviceTypeModal'
import { DeviceInspector } from './features/devices/DeviceInspector'
import { NewHome } from './features/floorplan/HomeSetup'
import { SidebarCatalog } from './features/devices/SidebarCatalog'
import { SystemLogsDrawer } from './features/logs/SystemLogsDrawer'
import { FloorplanCanvas } from './features/floorplan/FloorplanCanvas'
import { EnvPanel, RobotPanel, ScenesPanel } from './features/scenes/AutomationPanels'
import { useSmartHomeStore, type ActiveQuestion } from './stores/useSmartHomeStore'
import type { UserProfile } from './types/smarthome'
import { ROLE_LABELS } from './utils/labels'
import { useModal } from './utils/useModal'
import { triggerP3RSparks, triggerP3RTransition } from './utils/p3rMotion'
import { playP3RBladeTick } from './utils/sound'

const ACCOUNT_ACTIONS = [
  { id: 'add', text: '新增设备类型', Icon: Plus },
  { id: 'export', text: '导出家具配置', Icon: Download },
  { id: 'import', text: '导入家具配置', Icon: Upload },
  { id: 'manage', text: '户型与家具库', Icon: Layers },
  { id: 'blank', text: '新建空白户型', Icon: Layers },
] as const

const TAB_WATERMARK = {
  inspector: { word: 'CONTROL', num: '01' },
  scenes: { word: 'SCENE', num: '02' },
  env: { word: 'CLIMATE', num: '03' },
  robot: { word: 'SWEEP', num: '04' },
} as const

type EntryPhase = 'idle' | 'preparing' | 'opening'

export default function App() {
  const authStatus = useSmartHomeStore((s) => s.authStatus)
  const currentUser = useSmartHomeStore((s) => s.currentUser)
  const timeOfDay = useSmartHomeStore((s) => s.timeOfDay)
  const { checkSession } = useSmartHomeStore.getState()
  const [entry, setEntry] = useState<EntryPhase>('idle')
  const entering = entry !== 'idle'
  const openDoor = () => setEntry(phase => phase === 'preparing' ? 'opening' : phase)

  useEffect(() => {
    const unsubscribe = useSmartHomeStore.subscribe((state, previous) => {
      if (state.authStatus === previous.authStatus) return
      const signedIn = previous.authStatus === 'unauthenticated' && state.authStatus === 'authenticated'
      setEntry(signedIn && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'preparing' : 'idle')
    })
    void checkSession()
    return unsubscribe
  }, [checkSession])

  useEffect(() => {
    if (entry !== 'preparing') return
    // Empty homes have no WebGL canvas. Slow connections must not block entry either.
    const timer = window.setTimeout(openDoor, 1500)
    return () => window.clearTimeout(timer)
  }, [entry])

  return (
    <>
      {authStatus === 'checking' && <AuthSplash />}
      {(authStatus === 'unauthenticated' || entering) && (
        <LoginScreen entering={entering} opening={entry === 'opening'} onEntered={() => setEntry('idle')} />
      )}
      {authStatus === 'authenticated' && currentUser && (
        <Workspace user={currentUser} onEntryReady={entering ? openDoor : undefined} />
      )}
      <P3RTransitionStage timeOfDay={timeOfDay} />
    </>
  )
}

function ActionDialog({ question }: { question: ActiveQuestion }) {
  const [typed, setTyped] = useState('')
  const time = useSmartHomeStore((s) => s.timeOfDay)
  const dialog = useModal()
  return (
    <dialog ref={dialog} className="island device-type-sheet action-dialog" data-time={time}
      aria-labelledby="decision-title" aria-describedby="decision-detail"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => { event.preventDefault(); question.finish('cancel') }}>
      <h2 id="decision-title" className="font-bold">{question.title}</h2>
      <p id="decision-detail" className="mt-2 text-[13px] leading-relaxed text-(--text-secondary)">{question.detail}</p>
      {question.matchName && <label className="mt-4 block text-sm">输入「{question.matchName}」确认
        <input autoComplete="off" className="glass-field mt-2 w-full px-3" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </label>}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button className="glass-btn-secondary" type="button" onClick={() => question.finish('cancel')}>
          {question.cancel ?? '取消'}
        </button>
        {question.alternative && <button type="button" className="glass-btn-secondary"
          onClick={() => question.finish('alternative')}>{question.alternative}</button>}
        <button type="button" className={question.danger ? 'glass-btn-secondary' : 'glass-btn-primary'}
          disabled={question.matchName !== undefined && typed !== question.matchName}
          data-tone={question.danger ? 'danger' : undefined} onClick={() => question.finish('confirm')}>
          {question.confirm}
        </button>
      </div>
    </dialog>
  )
}

function Workspace({ user, onEntryReady }: { user: UserProfile; onEntryReady?: () => void }) {
  const role = useSmartHomeStore((s) => s.role)
  const timeOfDay = useSmartHomeStore((s) => s.timeOfDay)
  const soundOn = useSmartHomeStore((s) => s.soundOn)
  const mode = useSmartHomeStore((s) => s.mode)
  const rightTab = useSmartHomeStore((s) => s.rightTab)
  const wsStatus = useSmartHomeStore((s) => s.wsStatus)
  const toasts = useSmartHomeStore((s) => s.toasts)
  const logsOpen = useSmartHomeStore((s) => s.logsOpen)
  const question = useSmartHomeStore((s) => s.question)
  const planSaving = useSmartHomeStore((s) => s.planSaving)
  const {
    toggleSound, logout, setLogsOpen, setMode, setRightTab, exportFloorplanJson,
    importFloorplanJson, dismissToast,
  } = useSmartHomeStore.getState()

  const [newHome, setNewHome] = useState(false)
  const openNewHome = () => setNewHome(true)
  const [manage,setManage] = useState(false)
  const [addTypeOpen, setAddTypeOpen] = useState(false)
  const [accountOpen, setAccountOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const accountMenuRef = useRef<HTMLDivElement>(null)
  const accountButtonRef = useRef<HTMLButtonElement>(null)
  const [database, setDatabase] = useState('')
  useEffect(() => {
    if (wsStatus !== 'connected') return
    let current = true
    api.getDatabase().then(({ database: db }) => {
      if (current) setDatabase(db.engine === 'mysql' ? 'MySQL' : db.fallback ? 'SQLite（备用）' : 'SQLite')
    }).catch(() => { if (current) setDatabase('') })
    return () => { current = false }
  }, [wsStatus])
  const toast = toasts.at(-1)
  const tabMeta = TAB_WATERMARK[rightTab]

  useEffect(() => {
    if (!accountOpen) return
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !accountMenuRef.current?.contains(event.target)) setAccountOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setAccountOpen(false)
      accountButtonRef.current?.focus()
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [accountOpen])

  const switchMode = (nextMode: 'monitor' | 'edit', event: React.MouseEvent<HTMLButtonElement>) => {
    if (nextMode === mode) return
    triggerP3RSparks(event.clientX, event.clientY)
    triggerP3RTransition(
      'arc-wipe',
      nextMode === 'edit' ? 'FURNISH' : 'CONTROL',
      nextMode === 'edit' ? '布置房间' : '居家控制',
      nextMode === 'edit' ? '02' : '01',
    )
    setMode(nextMode)
  }

  return (
    <div className="home-shell" data-time={timeOfDay} data-mode={mode} inert={Boolean(onEntryReady)}>
      <P3RBackdrop timeOfDay={timeOfDay} variant="workspace" />

      <header className="home-header island">
        <div className="home-identity">
          <h1 className="p3-brand-tag" aria-label="AuraHome">AURA<span>HOME</span></h1>
          <span className="home-connection" data-online={wsStatus === 'connected'} role="status">
            <i aria-hidden="true" />
            {wsStatus === 'connected' ? '在线' : wsStatus === 'connecting' ? '连接中' : '重连中'}
          </span>
        </div>

        <div className="segments home-mode" aria-label="工作模式">
          <button
            type="button"
            aria-pressed={mode === 'monitor'}
            disabled={planSaving}
            onClick={(event) => switchMode('monitor', event)}
          >
            <House size={16} aria-hidden="true" /> 居家控制
          </button>
          <button
            type="button"
            aria-pressed={mode === 'edit'}
            disabled={role !== 'admin' || planSaving}
            onClick={(event) => switchMode('edit', event)}
          >
            <PencilRuler size={16} aria-hidden="true" /> 布置房间
          </button>
        </div>

        <div className="home-actions">
          <button
            type="button"
            className="header-pill header-icon"
            aria-label="音效"
            aria-pressed={soundOn}
            title={soundOn ? '关闭音效' : '开启音效'}
            onClick={toggleSound}
          >
            {soundOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </button>
          {role !== 'guest' && (
            <button
              type="button"
              className="header-pill header-logs"
              aria-label="日志"
              title="系统日志"
              aria-haspopup="dialog"
              onClick={(event) => {
                triggerP3RSparks(event.clientX, event.clientY)
                triggerP3RTransition('slash-ribbon', 'SYSTEM LOG')
                setLogsOpen(true)
              }}
            >
              <ClipboardList size={15} aria-hidden="true" /> <span>日志</span>
            </button>
          )}
          <div ref={accountMenuRef} className="relative">
            <button
              ref={accountButtonRef}
              type="button"
              aria-expanded={accountOpen}
              aria-controls={accountOpen ? 'account-actions' : undefined}
              onClick={() => {
                playP3RBladeTick()
                setAccountOpen((open) => !open)
              }}
              className="header-pill"
            >
              {ROLE_LABELS[role]} <ChevronDown size={13} aria-hidden="true" />
            </button>
            {accountOpen && (
              <div id="account-actions" className="account-menu">
                <header>
                  <strong>{user.displayName}</strong>
                  <span>@{user.username}</span>
                  {database && wsStatus === 'connected' && <span>数据库 · {database}</span>}
                </header>
                {role === 'admin' && ACCOUNT_ACTIONS.map(({ id, text, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    disabled={planSaving}
                    onClick={() => {
                      setAccountOpen(false)
                      accountButtonRef.current?.focus()
                      if (id === 'add') setAddTypeOpen(true)
                      else if (id === 'manage') setManage(true)
                      else if (id === 'export') void exportFloorplanJson()
                      else if (id === 'import') fileInputRef.current?.click()
                      else openNewHome()
                    }}
                  >
                    <Icon size={15} aria-hidden="true" /> {text}
                  </button>
                ))}
                <button
                  type="button"
                  className="account-logout"
                  onClick={() => {
                    setAccountOpen(false)
                    triggerP3RTransition('arc-wipe', 'SIGN OUT', '退出系统', '00')
                    void logout()
                  }}
                >
                  <LogOut size={15} aria-hidden="true" /> 退出登录
                </button>
              </div>
            )}
            {role === 'admin' && (
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json"
                className="hidden"
                onChange={async (event) => {
                  const input = event.currentTarget
                  const file = input.files?.[0]
                  if (!file) return
                  try {
                    await importFloorplanJson(await file.text())
                  } catch {
                    useSmartHomeStore.getState().pushToast('error', '无法读取文件')
                  } finally {
                    input.value = ''
                  }
                }}
              />
            )}
          </div>
        </div>
      </header>

      <div className="home-workspace">
        <SidebarCatalog onNewHome={openNewHome} />

        <main className="home-center" aria-label="户型沙盘">
          <FloorplanCanvas onEntryReady={onEntryReady} onNewHome={openNewHome} onOpenAddType={() => setAddTypeOpen(true)} />
        </main>

        <aside className="island home-inspector" aria-label="设备与自动化">
          <div className="p3-panel-bg-layer" aria-hidden="true">
            <div key={rightTab} className="p3-panel-watermark">
              <span>{tabMeta.num}</span>
              <strong>{tabMeta.word}</strong>
            </div>
          </div>

          <div className="inspector-tabs-wrap">
            <i className="p3-wing-tick p3-wing-left" aria-hidden="true" />
            <div className="segments inspector-tabs" aria-label="控制面板">
              {([
                { id: 'inspector', label: '控制', icon: Sliders },
                { id: 'scenes', label: '场景', icon: Sparkles },
                { id: 'env', label: '环境', icon: Thermometer },
                { id: 'robot', label: '清扫', icon: Bot },
              ] as const).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  disabled={role === 'guest' && id !== 'inspector'}
                  title={role === 'guest' && id !== 'inspector' ? '访客仅可控制公共区域的灯具' : undefined}
                  onClick={() => {
                    if (rightTab !== id) playP3RBladeTick()
                    setRightTab(id)
                  }}
                  aria-pressed={rightTab === id}
                >
                  <Icon size={14} aria-hidden="true" />
                  {label}
                </button>
              ))}
            </div>
            <i className="p3-wing-tick p3-wing-right" aria-hidden="true" />
          </div>

          <div key={rightTab} className="inspector-scroll p3-cascade-root">
            {rightTab === 'inspector' && <DeviceInspector />}
            {rightTab === 'scenes' && <ScenesPanel />}
            {rightTab === 'env' && <EnvPanel />}
            {rightTab === 'robot' && <RobotPanel />}
          </div>
        </aside>
      </div>

      {logsOpen && role !== 'guest' && <SystemLogsDrawer />}
      {newHome && <NewHome close={() => setNewHome(false)} />}
      {manage && <HomeManager close={() => setManage(false)} />}
      {addTypeOpen && <AddDeviceTypeModal onClose={() => setAddTypeOpen(false)} />}
      {question && <ActionDialog question={question} />}

      <div role="status" className="home-toast">
        {toast && (
          <button
            key={toast.id}
            type="button"
            onClick={() => dismissToast(toast.id)}
          >
            {toast.tone === 'error' && <CircleAlert className="h-3.5 w-3.5 shrink-0 text-(--danger)" />}
            {toast.tone === 'success' && <Check className="h-3.5 w-3.5 shrink-0 text-(--success)" />}
            {toast.text}
          </button>
        )}
      </div>
    </div>
  )
}
