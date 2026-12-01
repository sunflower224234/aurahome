import { useEffect, useRef, useState } from 'react'
import {
  Bot,
  Check,
  ChevronDown,
  CircleAlert,
  Download,
  Home,
  Layers,
  RefreshCw,
  Sliders,
  Sparkles,
  Thermometer,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { AddDeviceTypeModal } from './features/devices/AddDeviceTypeModal'
import { DeviceInspector } from './features/devices/DeviceInspector'
import { SidebarCatalog } from './features/devices/SidebarCatalog'
import { FloorplanCanvas } from './features/floorplan/FloorplanCanvas'
import { EnvPanel, RobotPanel, ScenesPanel } from './features/scenes/AutomationPanels'
import { useSmartHomeStore } from './stores/useSmartHomeStore'
import type { Role } from './types/smarthome'

export default function App() {
  const {
    role,
    soundOn,
    toggleSound,
    mode,
    rightTab,
    wsStatus,
    toasts,
    bootstrap,
    setRole,
    setMode,
    setRightTab,
    resetDemoPreset,
    exportFloorplanJson,
    importFloorplanJson,
    dismissToast,
  } = useSmartHomeStore()

  const [addTypeOpen, setAddTypeOpen] = useState(false)
  const [dataOpen, setDataOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const dataMenuRef = useRef<HTMLDivElement>(null)
  const dataButtonRef = useRef<HTMLButtonElement>(null)
  const toast = toasts.at(-1)

  useEffect(() => {
    void bootstrap()
  }, [bootstrap])

  useEffect(() => {
    if (!dataOpen) return
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !dataMenuRef.current?.contains(event.target)) setDataOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setDataOpen(false)
      dataButtonRef.current?.focus()
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [dataOpen])

  const dataActions = [
    { text: '导出 JSON', icon: Download, action: () => void exportFloorplanJson() },
    { text: '导入 JSON', icon: Upload, action: () => fileInputRef.current?.click() },
    { text: '完整数据', icon: RefreshCw, action: () => void resetDemoPreset('full') },
    { text: '空白环境', icon: Layers, action: () => void resetDemoPreset('blank') },
  ]

  return (
    <div className="home-shell">
      <header className="home-header island">
        <div className="home-identity">
          <span className="home-mark-badge">
            <Home className="home-mark" aria-hidden="true" />
          </span>
          <h1>智能家居</h1>
          <span className="home-connection" data-online={wsStatus === 'connected'} role="status">
            <i aria-hidden="true" />
            {wsStatus === 'connected' ? '在线' : wsStatus === 'connecting' ? '连接中' : '重连中'}
          </span>
        </div>

        <div className="segments home-mode" aria-label="工作模式">
          <button type="button" aria-pressed={mode === 'monitor'} onClick={() => setMode('monitor')}>
            实时监控
          </button>
          <button
            type="button"
            aria-pressed={mode === 'edit'}
            disabled={role !== 'admin'}
            title={role !== 'admin' ? '仅家庭管理员可进入户型编辑模式' : undefined}
            onClick={() => setMode('edit')}
          >
            户型编辑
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
          <label className="role-picker">
            <select
              value={role}
              aria-label="演示角色"
              onChange={(event) => {
                setAddTypeOpen(false)
                setDataOpen(false)
                void setRole(event.target.value as Role)
              }}
              className="header-pill"
            >
              <option value="admin">家庭管理员</option>
              <option value="member">普通成员</option>
              <option value="guest">访客</option>
            </select>
            <ChevronDown size={13} aria-hidden="true" />
          </label>

          {role === 'admin' && (
            <div ref={dataMenuRef} className="relative">
              <button
                ref={dataButtonRef}
                type="button"
                aria-expanded={dataOpen}
                aria-controls="data-actions"
                onClick={() => setDataOpen((open) => !open)}
                className="header-pill"
              >
                数据 <ChevronDown className="h-3 w-3" />
              </button>
              {dataOpen && (
                <div id="data-actions" className="data-menu">
                  {dataActions.map(({ text, icon: Icon, action }) => (
                    <button
                      key={text}
                      type="button"
                      onClick={() => {
                        setDataOpen(false)
                        dataButtonRef.current?.focus()
                        action()
                      }}
                    >
                      <Icon className="h-3.5 w-3.5 text-(--accent-primary)" /> {text}
                    </button>
                  ))}
                </div>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0]
                  if (!file) return
                  const text = await file.text()
                  await importFloorplanJson(text)
                  e.target.value = ''
                }}
              />
            </div>
          )}
        </div>
      </header>

      <div className="home-workspace">
        <SidebarCatalog onOpenAddType={() => setAddTypeOpen(true)} />

        <main className="home-center" aria-label="户型沙盘">
          <FloorplanCanvas />
        </main>

        <aside className="island home-inspector" aria-label="设备与自动化">
          <div className="segments inspector-tabs" aria-label="控制面板">
            {([
              { id: 'inspector', label: '控制', icon: Sliders },
              { id: 'scenes', label: '场景', icon: Sparkles },
              { id: 'env', label: '环境', icon: Thermometer },
              { id: 'robot', label: '机器人', icon: Bot },
            ] as const).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setRightTab(id)}
                aria-pressed={rightTab === id}
              >
                <Icon size={14} aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>
          <div className="inspector-scroll">
            {rightTab === 'inspector' && <DeviceInspector />}
            {rightTab === 'scenes' && <ScenesPanel />}
            {rightTab === 'env' && <EnvPanel />}
            {rightTab === 'robot' && <RobotPanel />}
          </div>
        </aside>
      </div>

      {/* 零代码扩展新增设备类型弹窗 */}
      {addTypeOpen && <AddDeviceTypeModal onClose={() => setAddTypeOpen(false)} />}

      {/* 轻量 Toast 通知 */}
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
