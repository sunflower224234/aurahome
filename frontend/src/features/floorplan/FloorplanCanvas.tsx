import { useShallow } from 'zustand/react/shallow'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import { Circle, Group, Layer, Line, Rect, Stage, Text } from 'react-konva'
import { Bot, Box, Check, Map, Minus, Moon, Plus, RotateCcw, RotateCw, Sun, Sunrise, Sunset, Trash2, Undo2 } from 'lucide-react'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { DeviceProjection, FloorPlanSnapshot, Opening, PlacedFurniture, TimeOfDay, Wall } from '../../types/smarthome'
import { ENUM_LABELS } from '../../utils/labels'
import { useNow } from '../../utils/useNow'
import { newLayoutId, FURNITURE_MIME, partitionAt, boundsOverlap, dockClearance, findFurnitureRoom, snapCoordinate, findRoomLabelBounds, furnitureBounds, segmentIntersectsBounds } from './furnitureGeometry'
import type { Bounds, WallDirection } from './furnitureGeometry'
import { WallGuide, WallMenu, type WallTool } from './WallTools'
import { BlueprintAnnotations, Door, Floors, Walls } from './Architecture'
import { AirflowLayer, CleaningOverlay, LampGlows } from './CanvasEffects'
import { ConsoleArt, FurnitureArt, PlantArt, VacuumArt } from './FurnitureArt'
import { FurnishTray } from './FurnishTray'
import { SceneDock } from './SceneDock'
import { playDropSound, playP3RBladeTick, playP3RSweep } from '../../utils/sound'
import { triggerP3RSparks, triggerP3RTransition } from '../../utils/p3rMotion'
import { BLUEPRINT_THEMES } from '../floorplan3d/blueprintCanvas3d'
import type { CameraPreset, CameraPresetId, TransitionMode, TransitionRequest } from '../floorplan3d/Floorplan3DCanvas'

const Floorplan3DCanvas = lazy(() => import('../floorplan3d/Floorplan3DCanvas'))

const INK = '#00E5FF'
const PAPER = '#FFFFFF'
const CAPSULE = 'canvas-capsule'
const TOOL = 'canvas-tool'
const BADGE_TONES = {
  cool: { fill: '#08275A', text: '#63EEFF' },
  heat: { fill: '#4D2216', text: '#FFB85C' },
  override: { fill: '#4A360D', text: '#FFE600' },
  offline: { fill: '#1C283B', text: '#9FB3CC' },
}

type CanvasLabel = { box: Bounds; text: string; selected: boolean; tone?: keyof typeof BADGE_TONES }
type ViewMode = '3d' | '2d'
type StagePhase = '3d' | '2d' | 'to-3d' | 'to-2d'
const ATMOSPHERES = [
  ['morning', '晨光', 'MORNING', '07', Sunrise],
  ['afternoon', '午后', 'AFTERNOON', '03', Sun],
  ['sunset', '落日', 'EVENING', '18', Sunset],
  ['night', '夜晚', 'DARK HOUR', '00', Moon],
] as const satisfies ReadonlyArray<readonly [TimeOfDay, string, string, string, typeof Sun]>

function ViewToggle({
  value,
  canReplay,
  onChange,
  onReplay,
}: {
  value: ViewMode
  canReplay: boolean
  onChange: (mode: ViewMode) => void
  onReplay: () => void
}) {
  return (
    <div className={CAPSULE + ' floorplan-view-toggle'} role="group" aria-label="视图">
      <button type="button" className={TOOL} aria-pressed={value === '3d'} onClick={() => { if (value !== '3d') playP3RBladeTick(); onChange('3d') }}>
        <Box size={14} aria-hidden="true" /> 3D
      </button>
      <button type="button" className={TOOL} aria-pressed={value === '2d'} onClick={() => { if (value !== '2d') playP3RBladeTick(); onChange('2d') }}>
        <Map size={14} aria-hidden="true" /> 2D
      </button>
      {canReplay && (
        <button
          type="button"
          className={TOOL + ' floorplan-replay-btn'}
          aria-label="重播展开"
          title="重播 2D→3D 折纸展开"
          onClick={onReplay}
        >
          <RotateCcw size={13} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

function openingGeometry(wall: Wall, opening: Opening) {
  const dx = wall.end.x_cm - wall.start.x_cm
  const dy = wall.end.y_cm - wall.start.y_cm
  const len = Math.hypot(dx, dy) || 1
  const ux = dx / len
  const uy = dy / len
  const sx = wall.start.x_cm + ux * opening.start_offset_cm
  const sy = wall.start.y_cm + uy * opening.start_offset_cm
  const ex = wall.start.x_cm + ux * opening.end_offset_cm
  const ey = wall.start.y_cm + uy * opening.end_offset_cm
  const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI
  return { sx, sy, ex, ey, width: opening.end_offset_cm - opening.start_offset_cm, angleDeg }
}

function furnitureLabels(
  f: PlacedFurniture,
  device: DeviceProjection | undefined,
  selected: boolean,
  now: number,
  place: (width: number, height: number, candidates: Array<[number, number]>) => Bounds | undefined,
): CanvasLabel[] {
  const labels: CanvasLabel[] = []
  const footprint = furnitureBounds(f)
  const { x_cm: x, y_cm: y } = f
  const poweredAc = f.type_code === 'ac' && device?.current_state.power === true
  const add = (text: string, width: number, height: number, candidates: Array<[number, number]>, tone?: CanvasLabel['tone']) => {
    const box = place(width, height, candidates)
    if (box) labels.push({ box, text, tone, selected })
  }
  const centered = (width: number, height: number): Array<[number, number]> => [
    [x - width / 2, footprint.bottom + 7],
    [x - width / 2, footprint.top - height - 7],
    [footprint.right + 6, y - height / 2],
    [footprint.left - width - 6, y - height / 2],
    [footprint.left, footprint.top - height - 7],
    [footprint.right - width, footprint.top - height - 7],
  ]

  if (poweredAc) {
    const { mode, target_temp } = device.current_state
    add(`${ENUM_LABELS[String(mode)] ?? '运行'} ${target_temp}°C`, 84, 19, centered(84, 19), mode === 'heat' ? 'heat' : 'cool')
  } else {
    const width = Math.min(164, Math.max(48, Array.from(f.name).length * 15 + 4))
    add(f.name, width, 17, centered(width, 17))
  }

  if (device?.online_status === 'offline') {
    const [below, above, right, left] = centered(36, 17)
    add('离线', 36, 17, [above, left, right, below], 'offline')
  }
  if (device?.manual_override_until && Date.parse(device.manual_override_until) > now) {
    const [below, above, right, left] = centered(48, 18)
    const topRight: [number, number] = [footprint.right + 6, footprint.top - 12]
    add('接管中', 48, 18, y < 70 ? [right, left, below, above] : [topRight, right, left, above, below], 'override')
  }
  return labels
}

function isBaseFurniture(item: PlacedFurniture): boolean {
  return ['sofa', 'table', 'bed'].includes(item.type_code)
}

function PartitionGuide({ plan, view, direction, onDone }: {
  plan: FloorPlanSnapshot
  view: { x: number; y: number; scaleX: number; scaleY: number }
  direction: WallDirection
  onDone: () => void
}) {
  const [preview, setPreview] = useState<ReturnType<typeof partitionAt>>()
  const addPartition = useSmartHomeStore((s) => s.addPartition)
  const locate = (event: React.PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    return partitionAt(plan, {
      x_cm: (event.clientX - box.left - view.x) / view.scaleX,
      y_cm: (event.clientY - box.top - view.y) / view.scaleY,
    }, direction)
  }
  return (
    <svg
      aria-label="绘制隔墙"
      className="absolute inset-0 z-3 h-full w-full cursor-crosshair"
      onPointerMove={(event) => setPreview(locate(event))}
      onPointerLeave={() => setPreview(undefined)}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        const split = locate(event)
        if (!split) {
          useSmartHomeStore.getState().pushToast('info', '请避开家具和门，两侧各留 1.2 米')
          return
        }
        const { start, end, rooms, furniture, start_offset_cm, end_offset_cm } = split
        const id = 'partition-' + newLayoutId()
        addPartition({
          ...plan, rooms, furniture,
          walls: [...plan.walls, { id, start, end, thickness_cm: 10 }],
          openings: [...plan.openings, { id: 'door-' + id, wallId: id, start_offset_cm, end_offset_cm, is_open: true }],
        })
        onDone()
      }}
    >
      {preview && (
        <g transform={`translate(${view.x} ${view.y}) scale(${view.scaleX})`} stroke={INK} strokeWidth={10}>
          <line x1={preview.start.x_cm} y1={preview.start.y_cm} x2={preview.near.x_cm} y2={preview.near.y_cm} />
          <line x1={preview.far.x_cm} y1={preview.far.y_cm} x2={preview.end.x_cm} y2={preview.end.y_cm} />
          <line x1={preview.near.x_cm} y1={preview.near.y_cm} x2={preview.far.x_cm} y2={preview.far.y_cm}
            stroke={PAPER} strokeDasharray="8 6" strokeWidth={4} />
        </g>
      )}
    </svg>
  )
}

export function FloorplanCanvas({ onOpenAddType, onNewHome }: { onOpenAddType: () => void; onNewHome: () => void }) {
  const floorplan = useSmartHomeStore((s) => s.floorplan)
  const draftPlan = useSmartHomeStore((s) => s.draftPlan)
  const redoHistory = useSmartHomeStore((s) => s.redoHistory)
  const draftHistory = useSmartHomeStore((s) => s.draftHistory)
  const dirty = useSmartHomeStore((s) => s.dirty)
  const mode = useSmartHomeStore((s) => s.mode)
  const role = useSmartHomeStore((s) => s.role)
  const loading = useSmartHomeStore((s) => s.loading)
  const loadFailed = useSmartHomeStore((s) => s.loadFailed)
  const robotStarting = useSmartHomeStore((s) => s.robotStarting)
  const planSaving = useSmartHomeStore((s) => s.planSaving)
  const types = useSmartHomeStore((s) => s.types)
  const timeOfDay = useSmartHomeStore((s) => s.timeOfDay)
  const followRobot = useSmartHomeStore((s) => s.followRobot)
  const devices = useSmartHomeStore((s) => s.devices)
  const roomReadings = useSmartHomeStore(useShallow(({ envSamples }) => {
    const labels: Record<string, string> = {}
    for (const sample of Object.values(envSamples)) {
      if (sample.quality === 'valid' && (sample.metric === 'temperature' || sample.metric === 'humidity')) {
        labels[`${sample.roomId}-${sample.metric}`] = sample.value + (sample.metric === 'temperature' ? '°C' : '%')
      }
    }
    return labels
  }))
  const robotPlan = useSmartHomeStore((s) => s.robotPlan)
  const robotTracks = useSmartHomeStore((s) => s.robotTracks)
  const showRobotOverlay = useSmartHomeStore((s) => s.showRobotOverlay)
  const selectedFurnitureId = useSmartHomeStore((s) => s.selectedFurnitureId)
  const selectedDeviceId = useSmartHomeStore((s) => s.selectedDeviceId)
  const {
    setTimeOfDay, setFollowRobot, setMode, setRightTab, startRobotClean, stopRobotClean, selectItem,
    sendDeviceCommand, updateDraftFurniture, undoDraft, toggleOpening, finishEditing, addItemToRoom,
    removeFurniture, redoDraft, saveDraftFloorplan,
  } = useSmartHomeStore.getState()

  const editing = mode === 'edit'
  const plan = editing ? draftPlan : floorplan
  const hasPlan = plan !== null && (role !== 'guest' || plan.rooms.length > 0)
  const containerRef = useRef<HTMLDivElement>(null)
  const transitionSeqRef = useRef(1)
  const handoffTimerRef = useRef<number | null>(null)
  const [stagePhase, setStagePhase] = useState<StagePhase>('3d')
  const [transition, setTransition] = useState<TransitionRequest | null>({ id: 1, mode: 'intro', durationSec: 3.4 })
  const [handoffState, setHandoffState] = useState<'none' | 'in' | 'out'>('none')
  const [cameraRequest, setCameraRequest] = useState<{ id: CameraPresetId; revision: number }>({ id: 'overview', revision: 0 })
  const viewMode: ViewMode = stagePhase === '2d' || stagePhase === 'to-2d' ? '2d' : '3d'
  const view3d = stagePhase !== '2d'
  const show2DLayer = stagePhase === '2d' || stagePhase === 'to-2d' || (stagePhase === 'to-3d' && handoffState === 'in')
  const show2DVisible = stagePhase === '2d' || handoffState !== 'none'
  const [size, setSize] = useState({ width: 760, height: 540 })
  const [partition, setPartition] = useState<WallTool | null>(null)
  const [zoom, setZoom] = useState(1)
  const [hoveredOpening, setHoveredOpening] = useState<string | null>(null)
  const [hoveredFurnitureId, setHoveredFurnitureId] = useState<number | null>(null)
  const [dragPreview, setDragPreview] = useState<{ id: number; x_cm: number; y_cm: number } | null>(null)
  const now = useNow(devices)
  if (!editing && partition) setPartition(null)

  useEffect(() => () => {
    if (handoffTimerRef.current !== null) window.clearTimeout(handoffTimerRef.current)
  }, [])

  const clearHandoffTimer = () => {
    if (handoffTimerRef.current !== null) {
      window.clearTimeout(handoffTimerRef.current)
      handoffTimerRef.current = null
    }
  }

  const handleViewSwitch = (nextMode: ViewMode) => {
    setPartition(null)
    clearHandoffTimer()
    if (nextMode === '3d') {
      if (stagePhase === '3d') return
      if (stagePhase === 'to-3d' || stagePhase === 'to-2d') {
        setHandoffState('none')
        setTransition(null)
        setStagePhase('3d')
        return
      }
      // 2D -> 3D instant keep-alive origami fold-up (2.0s snappy, zero WebGL rebuild delay!)
      setZoom(1)
      setStagePhase('to-3d')
      setHandoffState('in')
      const id = ++transitionSeqRef.current
      setTransition({ id, mode: 'to-3d', durationSec: 2.0 })
      playP3RSweep('arc')
      handoffTimerRef.current = window.setTimeout(() => {
        handoffTimerRef.current = null
        setHandoffState('none')
      }, 130)
      return
    }

    // Requesting 2D
    if (stagePhase === '2d') return
    if (stagePhase === 'to-2d' || stagePhase === 'to-3d') {
      setHandoffState('none')
      setTransition(null)
      setStagePhase('2d')
      return
    }
    // 3D -> 2D reverse fold-flat (1.85s snappy)
    setZoom(1)
    setStagePhase('to-2d')
    setHandoffState('none')
    const id = ++transitionSeqRef.current
    setTransition({ id, mode: 'to-2d', durationSec: 1.85 })
    playP3RSweep('arc')
  }

  const handleReplayIntro = () => {
    if (stagePhase !== '3d') return
    clearHandoffTimer()
    setHandoffState('none')
    const id = ++transitionSeqRef.current
    setTransition({ id, mode: 'intro', durationSec: 3.4 })
    playP3RSweep('arc')
  }

  const handleTransitionComplete = (mode: TransitionMode, requestId: number) => {
    if (requestId !== transitionSeqRef.current) return
    if (mode === 'to-2d') {
      // Konva 2D is already pre-mounted & painted underneath; velvet-dissolve 3D blueprint out over 260ms
      setHandoffState('out')
      clearHandoffTimer()
      handoffTimerRef.current = window.setTimeout(() => {
        handoffTimerRef.current = null
        setHandoffState('none')
        setTransition(null)
        setStagePhase('2d')
      }, 270)
      return
    }
    setHandoffState('none')
    setTransition(null)
    setStagePhase('3d')
  }

  useEffect(() => {
    if (!editing) return
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || planSaving || document.querySelector('dialog[open]')) return
      if (event.target instanceof HTMLElement && (event.target.closest('input, textarea, select') || event.target.isContentEditable)) return
      const key = event.key.toLowerCase()
      if (key === 'escape' || ((event.ctrlKey || event.metaKey) && ['z', 'y', 's'].includes(key))) setPartition(null)
      if ((event.ctrlKey || event.metaKey) && ['z', 'y', 's'].includes(key)) {
        event.preventDefault()
        if (key === 's') void saveDraftFloorplan()
        else if (key === 'y' || event.shiftKey) redoDraft()
        else undoDraft()
      } else if (key === 'delete' && selectedFurnitureId !== null) {
        event.preventDefault()
        removeFurniture(selectedFurnitureId)
      } else if (!view3d && !event.ctrlKey && !event.metaKey && key === 'r') {
        const selected = plan?.furniture.find((item) => item.id === selectedFurnitureId && item.type_code !== 'robot')
        if (!selected || planSaving) return
        event.preventDefault()
        updateDraftFurniture(selected.id, { rot_deg: (selected.rot_deg + 90) % 360 })
      }
    }
    window.addEventListener('keydown', handleShortcut)
    return () => window.removeEventListener('keydown', handleShortcut)
  }, [editing, plan, planSaving, selectedFurnitureId, undoDraft, redoDraft, saveDraftFloorplan, removeFurniture, updateDraftFurniture, view3d])

  useEffect(() => {
    const element = containerRef.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width > 0 && height > 0) setSize({ width: Math.floor(width), height: Math.floor(height) })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [hasPlan, view3d])

  const furniture = useMemo(() => (plan?.furniture ?? [])
    .filter((item) => item.type_code !== 'robot')
    .sort((a, b) => Number(isBaseFurniture(b)) - Number(isBaseFurniture(a))), [plan])
  const footprints = useMemo(() => furniture.map((item) => {
    const position = editing && dragPreview?.id === item.id ? { ...item, ...dragPreview } : item
    return { item: position, box: furnitureBounds(position) }
  }), [editing, furniture, dragPreview])
  const collisions = useMemo(() => editing ? footprints.filter(({ item, box }) =>
    footprints.some((other) => other.item.id !== item.id && boundsOverlap(box, other.box)),
  ) : [], [editing, footprints])

  if (!hasPlan || !plan) {
    return (
      <div className="sandtable">
        <div className="flex min-h-0 flex-col items-center justify-center gap-4 p-8 text-center">
          <div className="text-base font-bold tracking-tight">{loading ? '载入中…' : loadFailed ? '户型加载失败' : '暂无户型'}</div>
          {loadFailed && (
            <button type="button" className="glass-btn-primary" onClick={() => void useSmartHomeStore.getState().bootstrap()}>
              重新加载
            </button>
          )}
          {!loading && !loadFailed && role === 'admin' && (
            <button type="button" disabled={planSaving} onClick={onNewHome} className="glass-btn-primary">
              <Plus size={15} aria-hidden="true" /> 新建房间
            </button>
          )}
        </div>
        <div className="sandtable-controls">
          <SceneDock hasOverlay={false} showOverlay={false} robotRunning={false} />
        </div>
      </div>
    )
  }

  const activeRobotTrack = Object.values(robotTracks).find(({ pose }) =>
    pose.floorPlanId === plan.id && pose.plan_revision === plan.plan_revision,
  )
  const currentRobotPlan = robotPlan?.floorPlanId === plan.id && robotPlan.plan_revision === plan.plan_revision ? robotPlan : null
  const robotState = activeRobotTrack?.pose.state
  const robotRunning = robotState === 'cleaning' || robotState === 'returning'
  const isRobotLocked = robotStarting || robotRunning || robotState === 'charging' || robotState === 'paused'
  const cleanedCells = activeRobotTrack?.cleanedCells ?? []
  const trace = activeRobotTrack?.trace ?? []
  const hasOverlay = role !== 'guest' && (cleanedCells.length > 0 || trace.length > 1 || currentRobotPlan !== null)
  const showOverlay = hasOverlay && showRobotOverlay

  const presets: Array<CameraPreset & { label: string }> = [{ id: 'overview', label: '全景' }]
  const living = plan.rooms.find(({ name }) => name.includes('客厅'))
  const bedroom = plan.rooms.find(({ name }) => name.includes('主卧')) ?? plan.rooms.find(({ name }) => name.includes('卧'))
  const study = plan.rooms.find(({ name }) => name.includes('书房'))
  if (living) presets.push({ id: 'living', label: '客厅', room: living })
  if (bedroom) presets.push({ id: 'bedroom', label: '主卧', room: bedroom })
  if (study) presets.push({ id: 'study', label: '书房', room: study })
  presets.push({ id: 'top', label: '顶视' })
  const preset = presets.find(({ id }) => id === cameraRequest.id) ?? presets[0]
  const selectedFurniture = plan.furniture.find((item) => item.id === selectedFurnitureId && item.type_code !== 'robot')
  const editLocked = isRobotLocked || planSaving
  const rotateFurniture = (id: number) => {
    const item = plan.furniture.find((furniture) => furniture.id === id)
    if (item) updateDraftFurniture(id, { rot_deg: (item.rot_deg + 90) % 360 })
  }

  const stageToolbar = (
    <div className="stage-toolbar">
      <ViewToggle
        value={viewMode}
        canReplay={stagePhase === '3d'}
        onChange={handleViewSwitch}
        onReplay={handleReplayIntro}
      />
      <div className="stage-toolbar-side">
        <div className={CAPSULE + ' atmosphere-bar'} role="group" aria-label="时段">
          {ATMOSPHERES.map(([id, label, en, code, Icon]) => (
            <button
              key={id}
              type="button"
              className={TOOL}
              aria-pressed={timeOfDay === id}
              onClick={(event) => {
                if (timeOfDay !== id) {
                  triggerP3RSparks(event.clientX, event.clientY)
                  triggerP3RTransition('arc-wipe', en, label, code)
                  setTimeOfDay(id)
                }
              }}
            >
              <Icon size={14} aria-hidden="true" /> {label}
            </button>
          ))}
        </div>
        {stagePhase === '2d' && (
          <div className={CAPSULE + ' zoom-tools'} role="group" aria-label="缩放">
            <button type="button" onClick={() => setZoom((value) => Math.max(0.6, value - 0.15))} className={TOOL} disabled={zoom <= 0.6} aria-label="缩小"><Minus size={13} /></button>
            <button type="button" onClick={() => setZoom(1)} className={TOOL}>{Math.round(zoom * 100)}%</button>
            <button type="button" onClick={() => setZoom((value) => Math.min(1.8, value + 0.15))} className={TOOL} disabled={zoom >= 1.8} aria-label="放大"><Plus size={13} /></button>
          </div>
        )}
        {(isRobotLocked || collisions.length > 0) && (
          <div className="stage-status" role="status">
            {isRobotLocked && <span data-tone="warning">清扫锁定</span>}
            {collisions.length > 0 && <span data-tone="danger">位置重叠</span>}
          </div>
        )}
      </div>
      {editing && (
        <div className={CAPSULE + ' edit-tools'} role="group" aria-label="布置工具">
          {stagePhase === '2d' && <>
            <button type="button" className={TOOL} disabled={editLocked}
              aria-pressed={!!partition && partition !== 'door'} title="自由画墙、折线分房、横竖隔墙与外墙"
              onClick={() => setPartition(partition && partition !== 'door' ? null : 'menu')}>
              {partition && partition !== 'door' ? '取消画墙' : '画墙'}
            </button>
            <button type="button" className={TOOL} disabled={editLocked}
              aria-pressed={partition === 'door'} title="选择墙段开门，或点击已有门洞调整宽度和位置"
              onClick={() => setPartition(partition === 'door' ? null : 'door')}>
              {partition === 'door' ? '取消开门' : '开门洞'}
            </button>
          </>}
          <button type="button" className={TOOL} disabled={!draftHistory.length || editLocked} onClick={undoDraft} title="Ctrl+Z"><Undo2 size={14} aria-hidden="true" /> 撤销</button>
          <button type="button" className={TOOL} disabled={!redoHistory.length || editLocked} onClick={redoDraft} title="Ctrl+Y">重做</button>
          <button type="button" className={TOOL} disabled={!selectedFurniture || editLocked} onClick={() => rotateFurniture(selectedFurniture!.id)} title="R"><RotateCw size={14} aria-hidden="true" /> 旋转</button>
          <button type="button" className={TOOL + ' edit-delete'} disabled={!selectedFurniture || editLocked} onClick={() => void removeFurniture(selectedFurniture!.id)}><Trash2 size={14} aria-hidden="true" /> 删除</button>
          {dirty && <button type="button" className={TOOL} disabled={planSaving} onClick={() => void finishEditing(false)}>放弃</button>}
          <button
            type="button"
            className="glass-btn-primary"
            disabled={editLocked}
            onClick={(event) => {
              triggerP3RSparks(event.clientX, event.clientY)
              void finishEditing(true)
            }}
          >
            <Check size={15} aria-hidden="true" /> {planSaving ? '保存中…' : '保存'}
          </button>
        </div>
      )}
    </div>
  )

  const bottomControls = editing && role === 'admin' ? (
    <FurnishTray rooms={plan.rooms} disabled={editLocked} onOpenAddType={onOpenAddType} />
  ) : (
    <div className="sandtable-controls">
      <SceneDock hasOverlay={hasOverlay} showOverlay={showOverlay} robotRunning={robotRunning || robotState === 'charging' || robotState === 'paused'} />
      {stagePhase === '3d' && (
        <div className={CAPSULE + ' camera-presets'} role="group" aria-label="视角">
          {presets.map(({ id, label }) => (
            <button key={id} type="button" className={TOOL} aria-pressed={!followRobot && id === preset.id} onClick={() => {
              playP3RBladeTick()
              setFollowRobot(false)
              setCameraRequest((request) => ({ id, revision: request.revision + 1 }))
            }}>
              {label}
            </button>
          ))}
          {robotRunning && role !== 'guest' && (
            <button type="button" className={TOOL + ' robot-follow'} aria-pressed={followRobot} onClick={() => setFollowRobot(!followRobot)}>
              <Bot size={14} aria-hidden="true" /> 跟随
            </button>
          )}
        </div>
      )}
    </div>
  )

  const width = role === 'guest' && plan.rooms.length > 0
    ? Math.max(...plan.rooms.flatMap(({ polygon }) => polygon.map(({ x_cm }) => x_cm)))
    : plan.width_cm
  const height = role === 'guest' && plan.rooms.length > 0
    ? Math.max(...plan.rooms.flatMap(({ polygon }) => polygon.map(({ y_cm }) => y_cm)))
    : plan.height_cm
  const fit = Math.min((size.width - 148) / width, (size.height - 136) / height)
  const scale = Math.max(0.06, fit * zoom)
  const view = {
    x: (size.width - width * scale) / 2,
    y: (size.height - height * scale) / 2,
    scaleX: scale,
    scaleY: scale,
  }
  const gridStep = plan.edit_grid_cm
  const robotCell = plan.robot_grid_cm || 40
  const robotDevice = Object.values(devices).find((device) => device.type_code === 'robot')
  const robotFurniture = plan.furniture.find((item) => item.type_code === 'robot')
  const pose = activeRobotTrack?.pose
  const robotPosition = pose ? { x: pose.x, y: pose.y, rotation: pose.theta }
    : plan.dock
      ? { x: plan.dock.x_cm, y: plan.dock.y_cm, rotation: plan.dock.rot_deg }
      : robotFurniture && { x: robotFurniture.x_cm, y: robotFurniture.y_cm, rotation: robotFurniture.rot_deg }
  const blueprintTheme = BLUEPRINT_THEMES[timeOfDay]

  const handle2DDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!editing || role !== 'admin' || editLocked) return
    const typeCode = event.dataTransfer.getData(FURNITURE_MIME) || event.dataTransfer.getData('text/plain')
    if (!typeCode || typeCode === 'robot') return
    event.preventDefault()
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect) return
    const rawX = (event.clientX - rect.left - view.x) / view.scaleX
    const rawY = (event.clientY - rect.top - view.y) / view.scaleY
    const tpl = types.find((t) => t.type_code === typeCode)
    if (!tpl) return
    const { default_w_cm: w, default_h_cm: h } = tpl
    const x = snapCoordinate(rawX, gridStep, w / 2, plan.width_cm)
    const y = snapCoordinate(rawY, gridStep, h / 2, plan.height_cm)
    const targetRoom = findFurnitureRoom(plan.rooms, { left: x, right: x, top: y, bottom: y })
    if (targetRoom) addItemToRoom(typeCode, targetRoom.id, { x_cm: x, y_cm: y })
  }

  const openings = plan.openings.flatMap((opening) => {
    const wall = plan.walls.find((item) => item.id === opening.wallId)
    if (!wall) return []
    const geometry = openingGeometry(wall, opening)
    return [{ opening, wall, x: (geometry.sx + geometry.ex) / 2, y: (geometry.sy + geometry.ey) / 2 }]
  })
  const occupied = footprints.map(({ box }) => box)
  if (plan.dock) occupied.push(dockClearance(plan.dock))
  for (const { x, y } of openings) occupied.push({ left: x - 27, right: x + 27, top: y - 14, bottom: y + 14 })

  const livingRoom = plan.rooms.find((room) => room.name.includes('客厅'))
  const plant = livingRoom && findRoomLabelBounds(livingRoom, 47, 47, occupied)
  if (plant) occupied.push(plant)
  const poweredFixtures = footprints.flatMap(({ item }) => {
    if (item.type_code !== 'ac' && item.type_code !== 'lamp') return []
    const state = item.deviceId ? devices[item.deviceId]?.current_state : undefined
    return state?.power === true ? [{ item, state }] : []
  })
  const lamps = poweredFixtures.filter(({ item }) => item.type_code === 'lamp')
  const airConditioners = poweredFixtures.filter(({ item }) => item.type_code === 'ac')

  const roomLabels = plan.rooms.flatMap((room) => {
    const readings = editing ? '' : [
      roomReadings[`${room.id}-temperature`], roomReadings[`${room.id}-humidity`],
    ].filter(Boolean).join(' · ')
    const labelWidth = Math.max(Array.from(room.name).length * 20 + 6, readings ? 112 : 0)
    const box = findRoomLabelBounds(room, labelWidth, readings ? 38 : 22, occupied)
    if (!box) return []
    occupied.push(box)
    return [{ room, readings, box }]
  })

  const decorativeConsoles = plan.width_cm < 900 || plan.height_cm < 600
    ? []
    : [
        { id: 'dec-living-tv', x: 185, y: 650, w: 150, h: 30, rotation: 0 },
        { id: 'dec-bed-wardrobe', x: 630, y: 294, w: 96, h: 28, rotation: 90 },
        { id: 'dec-study-shelf', x: 630, y: 620, w: 86, h: 28, rotation: 90 },
      ].filter((c) => {
        const hw = c.rotation === 90 ? c.h / 2 : c.w / 2
        const hh = c.rotation === 90 ? c.w / 2 : c.h / 2
        const box = { left: c.x - hw - 6, right: c.x + hw + 6, top: c.y - hh - 6, bottom: c.y + hh + 6 }
        if (box.right > width - 8 || box.bottom > height - 8) return false
        return !footprints.some((f) => boundsOverlap(box, f.box))
      })

  const placeLabel = (w: number, h: number, candidates: Array<[number, number]>) => {
    for (const [x, y] of candidates) {
      const box = { left: x, top: y, right: x + w, bottom: y + h }
      if (box.left < 8 || box.top < 8 || box.right > plan.width_cm - 8 || box.bottom > plan.height_cm - 8) continue
      if (occupied.some((other) => boundsOverlap(box, other))) continue
      const crossesWall = plan.walls.some(({ start, end, thickness_cm }) => {
        const margin = Math.max(thickness_cm, 14) / 2 + 3
        return segmentIntersectsBounds(start, end, {
          left: box.left - margin, top: box.top - margin,
          right: box.right + margin, bottom: box.bottom + margin,
        })
      })
      if (crossesWall) continue
      occupied.push(box)
      return box
    }
  }
  const isSelected = (item: PlacedFurniture) => item.id === selectedFurnitureId
    || (item.deviceId !== null && item.deviceId === selectedDeviceId)
  const labels = footprints.flatMap(({ item }) => {
    const device = item.deviceId ? devices[item.deviceId] : undefined
    const selected = isSelected(item)
    const hovered = hoveredFurnitureId === item.id
    if (!editing && !hovered) return []
    return furnitureLabels(item, device, selected || hovered, now, placeLabel)
      .map((label) => ({ ...label, key: item.id + '-' + (label.tone ?? 'name') }))
  })

  return (
    <div className="sandtable">
      <div className="stage-layout">
        {stageToolbar}
        <div
          ref={containerRef}
          className="sandtable-stage"
          data-atmosphere={timeOfDay}
          onDragOver={(event) => {
            if (stagePhase !== '2d' || !editing || role !== 'admin' || editLocked) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
          }}
          onDrop={stagePhase === '2d' ? handle2DDrop : undefined}
        >
          {show2DLayer && (
          <div className="floorplan-2d-layer" data-visible={show2DVisible}>
          <Stage
            width={size.width}
            height={size.height}
            onPointerDown={(event) => {
              if (event.target === event.target.getStage()) selectItem(null, null)
            }}
          >
            <Layer {...view} listening={false}>
              <Floors plan={plan} width={width} height={height} timeOfDay={timeOfDay} />
              <BlueprintAnnotations plan={plan} width={width} height={height} timeOfDay={timeOfDay} />
              {plan.rooms.map((room) => (
                <LampGlows key={room.id} room={room} lamps={lamps.filter(({ item }) => item.roomId === room.id)} />
              ))}
              {showOverlay && (
                <CleaningOverlay width={width} height={height} cell={robotCell}
                  cleaned={cleanedCells} trace={trace} route={currentRobotPlan} />
              )}
              {editing && (
                <>
                  {Array.from({ length: Math.floor(plan.width_cm / gridStep) + 1 }, (_, index) => (
                    <Line key={'x-' + index} points={[index * gridStep, 0, index * gridStep, plan.height_cm]} stroke={blueprintTheme.gridMajor} strokeWidth={0.8} />
                  ))}
                  {Array.from({ length: Math.floor(plan.height_cm / gridStep) + 1 }, (_, index) => (
                    <Line key={'y-' + index} points={[0, index * gridStep, plan.width_cm, index * gridStep]} stroke={blueprintTheme.gridMajor} strokeWidth={0.8} />
                  ))}
                </>
              )}

              <Walls plan={plan} timeOfDay={timeOfDay} />
              {decorativeConsoles.map((c) => (
                <ConsoleArt key={c.id} x={c.x} y={c.y} w={c.w} h={c.h} rotation={c.rotation} />
              ))}
              {plant && <PlantArt x={(plant.left + plant.right) / 2} y={(plant.top + plant.bottom) / 2} />}
              {plan.dock && (robotDevice || robotFurniture) && (
                <Group x={plan.dock.x_cm} y={plan.dock.y_cm} rotation={plan.dock.rot_deg}>
                  <Rect x={-25} y={-19} width={50} height={38} cornerRadius={6}
                    fill="#dce8fb" stroke="#143884" strokeWidth={1.5}
                    shadowColor="rgba(2,10,36,0.42)" shadowBlur={8} shadowOffsetY={3} />
                  <Rect x={-21} y={-15} width={42} height={8} cornerRadius={2} fill="#f2f7ff" stroke="#4f78c4" strokeWidth={1} />
                </Group>
              )}
            </Layer>

            <AirflowLayer view={view} rooms={plan.rooms} units={airConditioners} />

            <Layer {...view}>
              {openings.map(({ opening, wall }) => (
                <Group
                  key={opening.id}
                  onClick={() => {
                    if (role === 'admin' && !editLocked) void toggleOpening(opening.id)
                  }}
                  onTap={() => {
                    if (role === 'admin' && !editLocked) void toggleOpening(opening.id)
                  }}
                  onMouseEnter={(event) => {
                    setHoveredOpening(opening.id)
                    const stage = event.target.getStage()
                    if (stage && role === 'admin' && !editLocked) stage.container().style.cursor = 'pointer'
                  }}
                  onMouseLeave={(event) => {
                    setHoveredOpening(null)
                    const stage = event.target.getStage()
                    if (stage) stage.container().style.cursor = 'default'
                  }}
                >
                  <Door opening={opening} wall={wall} hovered={hoveredOpening === opening.id} timeOfDay={timeOfDay} />
                </Group>
              ))}
              {furniture.map((item) => {
                const { id, x_cm, y_cm, w_cm, h_cm, type_code, rot_deg, deviceId } = item
                const state = deviceId ? devices[deviceId]?.current_state : undefined
                const box = furnitureBounds(item)
                const lifted = editing && dragPreview?.id === id
                const togglePower = () => {
                  if (editing || !deviceId || typeof state?.power !== 'boolean') return
                  if (role !== 'guest' || types.some((type) => type.type_code === type_code && type.category === 'lighting')) {
                    void sendDeviceCommand(deviceId, 'power', !state.power)
                  }
                }
                return (
                  <Group
                    key={id}
                    x={x_cm}
                    y={y_cm}
                    draggable={editing && role === 'admin' && !editLocked}
                    onClick={() => selectItem(id, deviceId)}
                    onTap={() => selectItem(id, deviceId)}
                    onDblClick={togglePower}
                    onDblTap={togglePower}
                    onMouseEnter={(event) => {
                      setHoveredFurnitureId(id)
                      const stage = event.target.getStage()
                      if (stage) stage.container().style.cursor = editing && !editLocked ? 'move' : 'pointer'
                    }}
                    onMouseLeave={(event) => {
                      setHoveredFurnitureId((prev) => (prev === id ? null : prev))
                      const stage = event.target.getStage()
                      if (stage) stage.container().style.cursor = 'default'
                    }}
                    onDragStart={(event) => {
                      selectItem(id, deviceId)
                      setDragPreview({ id, x_cm: event.target.x(), y_cm: event.target.y() })
                    }}
                    onDragMove={(event) => setDragPreview({ id, x_cm: event.target.x(), y_cm: event.target.y() })}
                    onDragEnd={(event) => {
                      const halfWidth = box.right - x_cm
                      const halfHeight = box.bottom - y_cm
                      const x = snapCoordinate(event.target.x(), gridStep, halfWidth, plan.width_cm)
                      const y = snapCoordinate(event.target.y(), gridStep, halfHeight, plan.height_cm)
                      setDragPreview(null)
                      if (!updateDraftFurniture(id, { x_cm: x, y_cm: y })) {
                        event.target.position({ x: x_cm, y: y_cm })
                        return
                      }
                      event.target.position({ x, y })
                      playDropSound()
                    }}
                  >
                    <Group rotation={rot_deg} scaleX={lifted ? 1.03 : 1} scaleY={lifted ? 1.03 : 1}>
                      <FurnitureArt item={item} state={state} lifted={lifted} />
                      {(editing || hoveredFurnitureId === id) && isSelected(item) && (
                        <Rect x={-w_cm / 2 - 5} y={-h_cm / 2 - 5} width={w_cm + 10} height={h_cm + 10} cornerRadius={6} stroke={INK} strokeWidth={editing ? 2.2 : 1.5} dash={editing ? [6, 4] : undefined} opacity={editing ? 0.95 : 0.65} listening={false} />
                      )}
                      {!['lamp', 'ac', 'curtain'].includes(type_code) && state?.power === true && (
                        <Circle x={w_cm / 2 - 5} y={-h_cm / 2 + 5} radius={4.5} fill="#00E5FF" stroke={PAPER} strokeWidth={1.5} listening={false} />
                      )}
                    </Group>
                  </Group>
                )
              })}
            </Layer>

            {robotPosition && (robotDevice || robotFurniture) && (
              <Layer {...view}>
                <Group {...robotPosition}
                  onClick={() => selectItem(robotFurniture?.id ?? null, robotDevice?.deviceId ?? null)}
                  onTap={() => selectItem(robotFurniture?.id ?? null, robotDevice?.deviceId ?? null)}
                  onMouseEnter={(event) => {
                    const stage = event.target.getStage()
                    if (stage) stage.container().style.cursor = 'pointer'
                  }}
                  onMouseLeave={(event) => {
                    const stage = event.target.getStage()
                    if (stage) stage.container().style.cursor = 'default'
                  }}
                >
                  <VacuumArt />
                </Group>
              </Layer>
            )}

            <Layer {...view} listening={false}>
              {roomLabels.map(({ room, readings, box }) => (
                <Group key={room.id} x={box.left} y={box.top}>
                  <Text text={room.name} fontSize={17} fontStyle="bold" fill={blueprintTheme.ink} opacity={editing ? 0.92 : 0.78} />
                  {readings && <Text y={22} text={readings} fontSize={12.5} fill={blueprintTheme.inkMuted} opacity={0.9} />}
                </Group>
              ))}
              {labels.map(({ key, box, text, selected, tone }) => {
                const colors = tone ? BADGE_TONES[tone] : undefined
                const labelWidth = box.right - box.left
                const labelHeight = box.bottom - box.top
                return (
                  <Group key={key} x={box.left} y={box.top}>
                    {colors && <Rect width={labelWidth} height={labelHeight} cornerRadius={4} fill={colors.fill} />}
                    <Text
                      width={labelWidth}
                      height={labelHeight}
                      align="center"
                      verticalAlign="middle"
                      wrap="none"
                      ellipsis
                      text={text}
                      fontSize={tone === 'override' ? 10 : colors ? 11 : 14}
                      fontStyle={selected || colors ? 'bold' : 'normal'}
                      fill={colors?.text ?? (selected ? blueprintTheme.accent : blueprintTheme.ink)}
                    />
                  </Group>
                )
              })}
              {collisions.map(({ item, box }) => (
                <Rect key={item.id} x={box.left} y={box.top} width={box.right - box.left} height={box.bottom - box.top} stroke="#FF3B5C" strokeWidth={2.5} dash={[7, 5]} />
              ))}
            </Layer>
          </Stage>
          {editing && !editLocked && partition && (
            partition === 'menu' ? <WallMenu plan={plan} choose={setPartition} />
              : partition === 'vertical' || partition === 'horizontal'
                ? <PartitionGuide plan={plan} view={view} direction={partition} onDone={() => setPartition(null)} />
                : <WallGuide key={plan.id + partition + draftHistory.length} plan={plan} view={view} mode={partition} close={() => setPartition(null)} />
          )}
          </div>
          )}

          <div
            className="floorplan-3d-overlay"
            data-active={view3d}
            data-handoff={handoffState}
            aria-hidden={!view3d}
          >
            <Suspense fallback={<p className="floorplan-3d-unavailable" role="status">LOADING 3D…</p>}>
              <Floorplan3DCanvas
                plan={plan} devices={devices} role={role} robotLocked={editLocked}
                robotTrack={activeRobotTrack} robotPlan={currentRobotPlan} showOverlay={showOverlay}
                selectedFurnitureId={selectedFurnitureId} selectedDeviceId={selectedDeviceId}
                preset={preset} presetRequest={cameraRequest.revision}
                selectItem={selectItem} toggleOpening={toggleOpening} sendDeviceCommand={sendDeviceCommand}
                editing={editing} types={types} timeOfDay={timeOfDay} followRobot={followRobot}
                active={view3d}
                transition={transition}
                onTransitionComplete={handleTransitionComplete}
                onMoveFurniture={(id, x_cm, y_cm) => updateDraftFurniture(id, { x_cm, y_cm })}
                onDropNewItem={(typeCode, x_cm, y_cm, roomId) => void addItemToRoom(typeCode, roomId, { x_cm, y_cm })}
                onEnterEdit={() => setMode('edit')}
                onRotateFurniture={rotateFurniture}
                onDeleteFurniture={(id) => void removeFurniture(id)}
                onToggleRobot={() => {
                  setRightTab('robot')
                  if (robotRunning || robotState === 'charging' || robotState === 'paused') void stopRobotClean()
                  else void startRobotClean(true)
                }}
                onFollowRobotChange={setFollowRobot}
              />
            </Suspense>
          </div>
        </div>
      </div>
      {bottomControls}
    </div>
  )
}
