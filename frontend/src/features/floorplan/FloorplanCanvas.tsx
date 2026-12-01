import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Circle, Group, Layer, Line, Rect, Stage, Text } from 'react-konva'
import { Box, Map, Minus, Plus, RotateCw, Save, Trash2, Undo2 } from 'lucide-react'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { DeviceProjection, Opening, PlacedFurniture, Wall } from '../../types/smarthome'
import { ENUM_LABELS } from '../../utils/labels'
import { boundsOverlap, dockClearance, findRoomLabelBounds, furnitureBounds, segmentIntersectsBounds } from './furnitureGeometry'
import type { Bounds } from './furnitureGeometry'
import { Door, Floors, Walls } from './Architecture'
import { AirflowLayer, CleaningOverlay, LampGlows } from './CanvasEffects'
import { ConsoleArt, FurnitureArt, PlantArt, VacuumArt } from './FurnitureArt'
import { usePbrAssets } from './pbrAssets'
import { SceneDock } from './SceneDock'
import { playDropSound } from '../../utils/sound'
import type { CameraPreset, CameraPresetId } from '../floorplan3d/Floorplan3DCanvas'

const Floorplan3DCanvas = lazy(() => import('../floorplan3d/Floorplan3DCanvas'))

const INK = '#2C646B'
const PAPER = '#FFFFFF'
const CAPSULE = 'canvas-capsule'
const TOOL = 'canvas-tool'
const BADGE_TONES = {
  cool: { fill: '#E5F1F5', text: '#23576A' },
  heat: { fill: '#FCEDDC', text: '#855224' },
  override: { fill: '#F8EDD7', text: '#79531D' },
  offline: { fill: '#E8EBEA', text: '#495657' },
}

type CanvasLabel = { box: Bounds; text: string; selected: boolean; tone?: keyof typeof BADGE_TONES }
type ViewMode = '3d' | '2d'

function ViewToggle({ value, onChange }: { value: ViewMode; onChange: (mode: ViewMode) => void }) {
  return (
    <div className={CAPSULE + ' floorplan-view-toggle'} role="group" aria-label="户型视图">
      <button type="button" className={TOOL} aria-pressed={value === '3d'} onClick={() => onChange('3d')}>
        <Box size={14} aria-hidden="true" /> 3D 沙盘
      </button>
      <button type="button" className={TOOL} aria-pressed={value === '2d'} onClick={() => onChange('2d')}>
        <Map size={14} aria-hidden="true" /> 2D 平面
      </button>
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
  nowIso: string,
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
  if (device?.manual_override_until && device.manual_override_until > nowIso) {
    const [below, above, right, left] = centered(48, 18)
    const topRight: [number, number] = [footprint.right + 6, footprint.top - 12]
    add('接管中', 48, 18, y < 70 ? [right, left, below, above] : [topRight, right, left, above, below], 'override')
  }
  return labels
}

function isBaseFurniture(item: PlacedFurniture): boolean {
  return ['sofa', 'table', 'bed'].includes(item.type_code)
}

function snapCoordinate(position: number, grid: number, halfSize: number, length: number): number {
  const margin = Math.min(12, Math.max(0, length / 2 - halfSize))
  const min = halfSize + margin
  const max = length - halfSize - margin
  return Math.max(min, Math.min(max, Math.round(position / grid) * grid))
}

export function FloorplanCanvas() {
  const {
    floorplan,
    draftPlan,
    draftHistory,
    dirty,
    mode,
    role,
    loading,
    robotStarting,
    devices,
    envSamples,
    robotPlan,
    robotTracks,
    showRobotOverlay,
    selectedFurnitureId,
    selectedDeviceId,
    selectItem,
    sendDeviceCommand,
    updateDraftFurniture,
    undoDraft,
    toggleOpening,
    saveDraftFloorplan,
    removeFurniture,
    createBlankRoomIfEmpty,
  } = useSmartHomeStore()

  const editing = mode === 'edit'
  const plan = editing ? draftPlan : floorplan
  const hasPlan = plan !== null && (role !== 'guest' || plan.rooms.length > 0)
  const containerRef = useRef<HTMLDivElement>(null)
  const [viewMode, setViewMode] = useState<ViewMode>('3d')
  const [cameraRequest, setCameraRequest] = useState<{ id: CameraPresetId; revision: number }>({ id: 'overview', revision: 0 })
  const view3d = !editing && viewMode === '3d'
  const [size, setSize] = useState({ width: 760, height: 540 })
  const [zoom, setZoom] = useState(1)
  const [hoveredOpening, setHoveredOpening] = useState<string | null>(null)
  const [hoveredFurnitureId, setHoveredFurnitureId] = useState<number | null>(null)
  const [dragPreview, setDragPreview] = useState<{ id: number; x_cm: number; y_cm: number } | null>(null)
  const assets = usePbrAssets()

  useEffect(() => {
    if (!editing) return
    const handleUndo = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'z') return
      if (event.target instanceof HTMLElement && (event.target.closest('input, textarea, select') || event.target.isContentEditable)) return
      event.preventDefault()
      undoDraft()
    }
    window.addEventListener('keydown', handleUndo)
    return () => window.removeEventListener('keydown', handleUndo)
  }, [editing, undoDraft])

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
  const collisions = editing ? footprints.filter(({ item, box }) =>
    footprints.some((other) => other.item.id !== item.id && boundsOverlap(box, other.box)),
  ) : []

  if (!hasPlan || !plan) {
    return (
      <div className="sandtable">
        <div className="flex min-h-0 flex-col items-center justify-center gap-4 p-8 text-center">
          <div className="text-base font-semibold">{loading ? '正在载入户型…' : '当前没有户型'}</div>
          {!loading && role === 'admin' && (
            <button
              type="button"
              onClick={() => void createBlankRoomIfEmpty()}
              className="rounded-full bg-(--accent-button) px-4 py-2 text-sm font-medium text-(--accent-ink) hover:bg-(--accent-hover)"
            >
              一键新建空白房间
            </button>
          )}
        </div>
        <div className="sandtable-controls">
          <SceneDock hasOverlay={false} showOverlay={false} />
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
  const isRobotLocked = robotStarting || robotRunning || robotState === 'charging'
  const cleanedCells = activeRobotTrack?.cleanedCells ?? []
  const trace = activeRobotTrack?.trace ?? []
  const hasOverlay = role !== 'guest' && (cleanedCells.length > 0 || trace.length > 1 || currentRobotPlan !== null)
  const showOverlay = hasOverlay && showRobotOverlay

  if (view3d) {
    const presets: Array<CameraPreset & { label: string }> = [{ id: 'overview', label: '全景' }]
    const living = plan.rooms.find(({ name }) => name.includes('客厅'))
    const bedroom = plan.rooms.find(({ name }) => name.includes('主卧')) ?? plan.rooms.find(({ name }) => name.includes('卧'))
    const study = plan.rooms.find(({ name }) => name.includes('书房'))
    if (living) presets.push({ id: 'living', label: '客厅', room: living })
    if (bedroom) presets.push({ id: 'bedroom', label: '主卧', room: bedroom })
    if (study) presets.push({ id: 'study', label: '书房', room: study })
    presets.push({ id: 'top', label: '顶视' })
    const preset = presets.find(({ id }) => id === cameraRequest.id) ?? presets[0]

    return (
      <div className="sandtable">
        <div className="sandtable-stage">
          <Suspense fallback={null}>
            <Floorplan3DCanvas
              plan={plan} devices={devices} role={role} robotLocked={isRobotLocked}
              robotTrack={activeRobotTrack} robotPlan={currentRobotPlan} showOverlay={showOverlay}
              selectedFurnitureId={selectedFurnitureId} selectedDeviceId={selectedDeviceId}
              preset={preset} presetRequest={cameraRequest.revision}
              selectItem={selectItem} toggleOpening={toggleOpening} sendDeviceCommand={sendDeviceCommand}
            />
          </Suspense>
          <ViewToggle value={viewMode} onChange={setViewMode} />
          {isRobotLocked && (
            <span className="pointer-events-none absolute right-3 top-2 rounded-full bg-(--warning-bg) px-2.5 py-0.5 text-[11px] font-medium text-(--warning) shadow-xs">清扫锁定</span>
          )}
        </div>
        <div className="sandtable-controls" data-furnished="true">
          <SceneDock hasOverlay={hasOverlay} showOverlay={showOverlay} />
          <div className={CAPSULE + ' camera-presets'} role="group" aria-label="沙盘视角">
            {presets.map(({ id, label }) => (
              <button key={id} type="button" className={TOOL} aria-pressed={id === preset.id}
                onClick={() => setCameraRequest((request) => ({ id, revision: request.revision + 1 }))}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
    )
  }

  const width = role === 'guest' && plan.rooms.length > 0
    ? Math.max(...plan.rooms.flatMap(({ polygon }) => polygon.map(({ x_cm }) => x_cm)))
    : plan.width_cm
  const height = role === 'guest' && plan.rooms.length > 0
    ? Math.max(...plan.rooms.flatMap(({ polygon }) => polygon.map(({ y_cm }) => y_cm)))
    : plan.height_cm
  const topSpace = editing ? 72 : 18
  const bottomSpace = 22
  const fit = Math.min((size.width - 42) / width, (size.height - topSpace - bottomSpace) / height)
  const scale = Math.max(0.06, fit * zoom)
  const view = {
    x: (size.width - width * scale) / 2,
    y: (size.height - height * scale + topSpace - bottomSpace) / 2,
    scaleX: scale,
    scaleY: scale,
  }
  const selectedFurniture = plan.furniture.find((item) => item.id === selectedFurnitureId)
  const gridStep = plan.edit_grid_cm || 20
  const robotCell = plan.robot_grid_cm || 40
  const robotDevice = Object.values(devices).find((device) => device.type_code === 'robot')
  const robotFurniture = plan.furniture.find((item) => item.type_code === 'robot')
  const pose = activeRobotTrack?.pose
  const robotPosition = pose ? { x: pose.x, y: pose.y, rotation: pose.theta }
    : plan.dock
      ? { x: plan.dock.x_cm, y: plan.dock.y_cm, rotation: plan.dock.rot_deg }
      : robotFurniture && { x: robotFurniture.x_cm, y: robotFurniture.y_cm, rotation: robotFurniture.rot_deg }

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

  const samples = Object.values(envSamples).filter((sample) => sample.quality === 'valid')
  const roomLabels = plan.rooms.flatMap((room) => {
    const temperature = samples.find((sample) => sample.roomId === room.id && sample.metric === 'temperature')
    const humidity = samples.find((sample) => sample.roomId === room.id && sample.metric === 'humidity')
    const readings = editing ? '' : [
      temperature && temperature.value + '°C',
      humidity && humidity.value + '%',
    ].filter(Boolean).join(' · ')
    const width = Math.max(Array.from(room.name).length * 20 + 6, readings ? 112 : 0)
    const box = findRoomLabelBounds(room, width, readings ? 38 : 22, occupied)
    if (!box) return []
    occupied.push(box)
    return [{ room, readings, box }]
  })

  // 纯视觉精装边柜/电视柜装饰（仅当该区域空白且非访客裁切态时展示，提升样板房饱满度）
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

  const placeLabel = (width: number, height: number, candidates: Array<[number, number]>) => {
    for (const [x, y] of candidates) {
      const box = { left: x, top: y, right: x + width, bottom: y + height }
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
  const nowIso = new Date().toISOString()
  const labels = footprints.flatMap(({ item }) => {
    const device = item.deviceId ? devices[item.deviceId] : undefined
    const selected = isSelected(item)
    const hovered = hoveredFurnitureId === item.id
    // 监控模式下保持画布极度纯净无文字膏药，仅在悬停某设备或编辑模式下按需浮现标签！
    if (!editing && !hovered) return []
    return furnitureLabels(item, device, selected || hovered, nowIso, placeLabel)
      .map((label) => ({ ...label, key: item.id + '-' + (label.tone ?? 'name') }))
  })

  return (
    <div className="sandtable">
      <div ref={containerRef} className="sandtable-stage">
        <Stage
          width={size.width}
          height={size.height}
          onPointerDown={(event) => {
            if (event.target === event.target.getStage()) selectItem(null, null)
          }}
        >
          <Layer {...view} listening={false}>
            <Floors plan={plan} width={width} height={height} assets={assets} />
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
                  <Line key={'x-' + index} points={[index * gridStep, 0, index * gridStep, plan.height_cm]} stroke="rgba(31,78,95,0.08)" strokeWidth={0.8} />
                ))}
                {Array.from({ length: Math.floor(plan.height_cm / gridStep) + 1 }, (_, index) => (
                  <Line key={'y-' + index} points={[0, index * gridStep, plan.width_cm, index * gridStep]} stroke="rgba(31,78,95,0.08)" strokeWidth={0.8} />
                ))}
              </>
            )}

            <Walls plan={plan} />
            {decorativeConsoles.map((c) => (
              <ConsoleArt key={c.id} x={c.x} y={c.y} w={c.w} h={c.h} rotation={c.rotation} assets={assets} />
            ))}
            {plant && <PlantArt x={(plant.left + plant.right) / 2} y={(plant.top + plant.bottom) / 2} assets={assets} />}
            {plan.dock && robotDevice && (
              <Group x={plan.dock.x_cm} y={plan.dock.y_cm} rotation={plan.dock.rot_deg}>
                <Rect x={-25} y={-19} width={50} height={38} cornerRadius={8}
                  fill="#d4dad5" stroke="#9eaba4" strokeWidth={1.2}
                  shadowColor="#343c31" shadowBlur={6} shadowOffsetY={3} shadowOpacity={.25} />
                <Rect x={-21} y={-15} width={42} height={8} cornerRadius={3} fill="#f1f3ed" />
              </Group>
            )}
          </Layer>

          <AirflowLayer view={view} rooms={plan.rooms} units={airConditioners} />

          <Layer {...view}>
            {openings.map(({ opening, wall }) => (
              <Group
                key={opening.id}
                onClick={() => {
                  if (role === 'admin' && !isRobotLocked) void toggleOpening(opening.id)
                }}
                onTap={() => {
                  if (role === 'admin' && !isRobotLocked) void toggleOpening(opening.id)
                }}
                onMouseEnter={(event) => {
                  setHoveredOpening(opening.id)
                  const stage = event.target.getStage()
                  if (stage && role === 'admin' && !isRobotLocked) stage.container().style.cursor = 'pointer'
                }}
                onMouseLeave={(event) => {
                  setHoveredOpening(null)
                  const stage = event.target.getStage()
                  if (stage) stage.container().style.cursor = 'default'
                }}
              >
                <Door opening={opening} wall={wall} hovered={hoveredOpening === opening.id} />
              </Group>
            ))}
            {furniture.map((item) => {
              const { id, x_cm, y_cm, w_cm, h_cm, type_code, rot_deg, deviceId } = item
              const state = deviceId ? devices[deviceId]?.current_state : undefined
              const box = furnitureBounds(item)
              const lifted = editing && dragPreview?.id === id
              const togglePower = () => {
                if (editing || !deviceId || typeof state?.power !== 'boolean') return
                if (type_code === 'lamp' || (type_code === 'ac' && role !== 'guest')) {
                  void sendDeviceCommand(deviceId, 'power', !state.power)
                }
              }
              return (
                <Group
                  key={id}
                  x={x_cm}
                  y={y_cm}
                  draggable={editing && role === 'admin' && !isRobotLocked}
                  onClick={() => selectItem(id, deviceId)}
                  onTap={() => selectItem(id, deviceId)}
                  onDblClick={togglePower}
                  onDblTap={togglePower}
                  onMouseEnter={(event) => {
                    setHoveredFurnitureId(id)
                    const stage = event.target.getStage()
                    if (stage) stage.container().style.cursor = editing && !isRobotLocked ? 'move' : 'pointer'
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
                    event.target.position({ x, y })
                    setDragPreview(null)
                    updateDraftFurniture(id, { x_cm: x, y_cm: y })
                    playDropSound()
                  }}
                >
                  <Group rotation={rot_deg} scaleX={lifted ? 1.03 : 1} scaleY={lifted ? 1.03 : 1}>
                    <FurnitureArt item={item} state={state} lifted={lifted} assets={assets} />
                    {(editing || hoveredFurnitureId === id) && isSelected(item) && (
                      <Rect x={-w_cm / 2 - 5} y={-h_cm / 2 - 5} width={w_cm + 10} height={h_cm + 10} cornerRadius={8} stroke={INK} strokeWidth={editing ? 1.8 : 1.3} dash={editing ? [5, 4] : undefined} opacity={editing ? 0.9 : 0.45} listening={false} />
                    )}
                    {!['lamp', 'ac', 'curtain'].includes(type_code) && state?.power === true && (
                      <Circle x={w_cm / 2 - 5} y={-h_cm / 2 + 5} radius={4.5} fill="#33957A" stroke={PAPER} strokeWidth={1.5} listening={false} />
                    )}
                  </Group>
                </Group>
              )
            })}
          </Layer>

          {robotPosition && robotDevice && (
            <Layer {...view}>
              <Group {...robotPosition}
                onClick={() => selectItem(robotFurniture?.id ?? null, robotDevice.deviceId)}
                onTap={() => selectItem(robotFurniture?.id ?? null, robotDevice.deviceId)}
                onMouseEnter={(event) => {
                  const stage = event.target.getStage()
                  if (stage) stage.container().style.cursor = 'pointer'
                }}
                onMouseLeave={(event) => {
                  const stage = event.target.getStage()
                  if (stage) stage.container().style.cursor = 'default'
                }}
              >
                <VacuumArt assets={assets} />
              </Group>
            </Layer>
          )}

          <Layer {...view} listening={false}>
            {roomLabels.map(({ room, readings, box }) => (
              <Group key={room.id} x={box.left} y={box.top}>
                <Text text={room.name} fontSize={17} fontStyle="bold" fill="#525C57" opacity={editing ? 0.85 : 0.44} />
                {readings && <Text y={22} text={readings} fontSize={12.5} fill="#66716B" opacity={0.55} />}
              </Group>
            ))}
            {labels.map(({ key, box, text, selected, tone }) => {
              const colors = tone ? BADGE_TONES[tone] : undefined
              const width = box.right - box.left
              const height = box.bottom - box.top
              return (
                <Group key={key} x={box.left} y={box.top}>
                  {colors && <Rect width={width} height={height} cornerRadius={height / 2} fill={colors.fill} />}
                  <Text
                    width={width}
                    height={height}
                    align="center"
                    verticalAlign="middle"
                    wrap="none"
                    ellipsis
                    text={text}
                    fontSize={tone === 'override' ? 10 : colors ? 11 : 14}
                    fontStyle={selected || colors ? 'bold' : 'normal'}
                    fill={colors?.text ?? (selected ? INK : '#515D57')}
                  />
                </Group>
              )
            })}
            {collisions.map(({ item, box }) => (
              <Rect key={item.id} x={box.left} y={box.top} width={box.right - box.left} height={box.bottom - box.top} stroke="#BC514A" strokeWidth={2.5} dash={[7, 5]} />
            ))}

          </Layer>
        </Stage>

        {!editing && <ViewToggle value={viewMode} onChange={setViewMode} />}

        {(isRobotLocked || collisions.length > 0) && (
          <div className="pointer-events-none absolute right-3 top-2 flex shrink-0 gap-1">
            {isRobotLocked && <span className="rounded-full bg-(--warning-bg) px-2.5 py-0.5 text-[11px] font-medium text-(--warning) shadow-xs">清扫锁定</span>}
            {collisions.length > 0 && <span role="status" className="rounded-full bg-(--danger-bg) px-2.5 py-0.5 text-[11px] font-medium text-(--danger) shadow-xs">位置重叠</span>}
          </div>
        )}

        {editing && (
          <div className={CAPSULE + ' edit-tools absolute top-7 left-1/2 -translate-x-1/2 gap-0.5 p-0.5'} aria-label="户型编辑工具">
            <button
              type="button"
              disabled={!selectedFurniture || isRobotLocked}
              onClick={() => {
                if (selectedFurniture) updateDraftFurniture(selectedFurniture.id, { rot_deg: (selectedFurniture.rot_deg + 90) % 360 })
              }}
              className={TOOL}
            >
              <RotateCw className="h-3.5 w-3.5" /> 旋转 90°
            </button>
            <button
              type="button"
              disabled={!selectedFurniture || isRobotLocked}
              onClick={() => {
                if (selectedFurniture) void removeFurniture(selectedFurniture.id)
              }}
              className={TOOL + ' hover:text-(--danger)'}
            >
              <Trash2 className="h-3.5 w-3.5" /> 删除
            </button>
            <button type="button" disabled={draftHistory.length === 0} onClick={undoDraft} className={TOOL} title="撤销（Ctrl+Z / Cmd+Z）">
              <Undo2 className="h-3.5 w-3.5" /> 撤销
            </button>
            <button
              type="button"
              disabled={!dirty || isRobotLocked}
              onClick={() => void saveDraftFloorplan()}
              className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-(--accent-button) px-3 py-1.5 text-[11px] font-medium text-(--accent-ink) hover:bg-(--accent-hover) disabled:opacity-40"
            >
              <Save className="h-3.5 w-3.5" /> 保存户型
            </button>
          </div>
        )}
      </div>
      <div className="sandtable-controls" data-furnished="true">
        <SceneDock hasOverlay={hasOverlay} showOverlay={showOverlay} />
        <div className={CAPSULE + ' zoom-tools'} aria-label="画布缩放">
          <button type="button" onClick={() => setZoom((value) => Math.max(0.6, value - 0.15))} className={TOOL}
            disabled={zoom <= 0.6} aria-label="缩小">
            <Minus size={13} />
          </button>
          <button type="button" onClick={() => setZoom(1)} className={TOOL} title="恢复适应画布">
            {Math.round(zoom * 100)}%
          </button>
          <button type="button" onClick={() => setZoom((value) => Math.min(1.8, value + 0.15))} className={TOOL}
            disabled={zoom >= 1.8} aria-label="放大">
            <Plus size={13} />
          </button>
        </div>
      </div>
    </div>
  )
}

