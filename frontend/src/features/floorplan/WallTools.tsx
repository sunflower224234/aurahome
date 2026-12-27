import { useEffect, useState, type PointerEvent, type ReactNode } from 'react'
import { X } from 'lucide-react'
import type { FloorPlanSnapshot as Plan, Point, Wall, Opening } from '../../types/smarthome'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import { useModal } from '../../utils/useModal'
import { WallDetails } from './WallDetails'
import { addBalcony, extendWall, exteriorRun, junctions, reshape, resizeCanvas, draw, length, nearest, putDoor, snap } from './wallGeometry'
import type { WallDirection } from './furnitureGeometry'

type DrawMode = 'line' | 'divide' | 'outline' | 'door' | 'erase'
export type WallTool = WallDirection | 'extend' | 'balcony' | 'reshape' | 'bend' | 'size' | 'menu' | DrawMode
const tips = {
  line: '点起点和终点，连接两侧边界自动分房。按住 Alt 可取消网格吸附。',
  divide: '从房间边界开始，依次点拐角，点回边界完成分房。退格撤回上一点。',
  outline: '依次点外墙转角，点回起点闭合。请保留充电桩，退格撤回上一点。',
  door: '点击墙面新增门洞，点击已有门洞修改或删除。',
  erase: '点击要移除的独立墙段。分房墙请使用撤销或房间设置。',
}

function Sheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useModal()
  const time = useSmartHomeStore(s => s.timeOfDay)
  return <dialog ref={dialog} className="island device-type-sheet layout-settings" data-time={time}
    aria-label={title} onCancel={close}>
    <header className="device-type-sheet-header flex items-center justify-between px-5 py-3">
      <h2 className="font-black">{title}</h2>
      <button type="button" className="glass-btn-secondary glass-icon-button" aria-label="关闭" onClick={close}><X size={16} /></button>
    </header>
    {children}
  </dialog>
}

export function WallMenu({ plan, choose }: { plan: Plan; choose: (tool: WallTool | null) => void }) {
  const canOutline = plan.rooms.length === 1 && !plan.furniture.length && !plan.openings.length
  return <Sheet title="画墙" close={() => choose(null)}>
    <div className="space-y-4 overflow-y-auto p-5 text-[13px]">
      <div className="grid grid-cols-2 gap-3">
        <button className="glass-btn-primary" onClick={() => choose('reshape')}>调整户型</button>
        <button className="glass-btn-secondary" onClick={() => choose('bend')}>增加拐点</button>
        <button className="glass-btn-secondary" onClick={() => choose('extend')}>向外扩建</button>
        <button className="glass-btn-secondary" onClick={() => choose('balcony')}>添加阳台</button>
        <button className="glass-btn-secondary" onClick={() => choose('size')}>画布尺寸</button>
        <button className="glass-btn-secondary" onClick={() => choose('line')}>自由画墙</button>
        <button className="glass-btn-secondary" onClick={() => choose('divide')}>折线分房</button>
        <button className="glass-btn-secondary" onClick={() => choose('vertical')}>竖隔墙</button>
        <button className="glass-btn-secondary" onClick={() => choose('horizontal')}>横隔墙</button>
        <button className="glass-btn-secondary" disabled={!canOutline} onClick={() => choose('outline')}>重画外墙</button>
        <button className="glass-btn-secondary" disabled={!plan.walls.some(w => w.id.startsWith('loose-'))}
          onClick={() => choose('erase')}>拆独立墙</button>
      </div>
      <WallDetails plan={plan} close={() => choose(null)} />
      <p>已有户型可直接拖墙或增加拐点。扩建和添加阳台时会自动放大画布。横、竖隔墙会自动留门。</p>
      <p>重画外墙将替换单间的原有墙体，仅适用于没有家具和门洞的单间。</p>
    </div>
  </Sheet>
}

interface Selection { wall: Wall; offset: number; old?: Opening }
function DoorSheet({ plan, selection, close, apply }: {
  plan: Plan; selection: Selection; close: () => void; apply: (plan: Plan) => void
}) {
  const { wall, offset, old } = selection
  const span = length(wall.start, wall.end)
  const width = old ? old.end_offset_cm - old.start_offset_cm : Math.min(100, Math.floor(span))
  const center = old ? old.start_offset_cm + width / 2 : Math.max(width / 2, Math.min(Math.floor(span) - width / 2, Math.round(offset)))
  const [error, setError] = useState('')
  return <Sheet title={old ? '编辑门洞' : '新增门洞'} close={close}>
    <form className="min-h-0 space-y-4 overflow-y-auto p-5 text-[13px]" onSubmit={e => {
      e.preventDefault()
      const values = new FormData(e.currentTarget)
      try {
        apply(putDoor(plan, wall, Number(values.get('offset')), Number(values.get('width')), values.has('open'), old, values.get('kind') === 'sliding' ? 'sliding' : 'swing', values.get('direction') as Opening['direction']))
      } catch (err) { setError((err as Error).message) }
    }}>
      <label>门的类型<select name="kind" className="glass-field" defaultValue={old?.kind ?? 'swing'}>
        <option value="swing">平开门</option><option value="sliding">双扇推拉门（打开一半）</option>
      </select></label>
      <label>平开门开启方向<select name="direction" className="glass-field" defaultValue={old?.direction ?? 'auto'}>
        <option value="auto">自动</option><option value="left">沿墙起点看向终点 · 左开</option><option value="right">沿墙起点看向终点 · 右开</option>
      </select></label>
      <p>墙长 {span.toFixed(1)} cm · 从 ({wall.start.x_cm.toFixed(0)}, {wall.start.y_cm.toFixed(0)}) 沿墙测量</p>
      <div className="grid grid-cols-2 gap-3">
        <label>门洞宽度 (cm)<input className="glass-field" type="number" min="1" step="any" name="width" required defaultValue={width} /></label>
        <label>门中心距墙起点 (cm)<input className="glass-field" type="number" min="0" step="any" name="offset" required defaultValue={center} /></label>
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" name="open" defaultChecked={old?.is_open ?? true} />门已打开</label>
      {error && <p role="alert">{error}</p>}
      <div className="flex justify-end gap-2">
        {old && <button type="button" className="glass-btn-secondary" onClick={() => apply({
          ...plan, openings: plan.openings.filter(o => o !== old),
        })}>删除门洞</button>}
        <button type="button" className="glass-btn-secondary" onClick={close}>取消</button>
        <button type="submit" className="glass-btn-primary">应用</button>
      </div>
    </form>
  </Sheet>
}

export function WallGuide({ plan, view, mode, close }: {
  plan: Plan; view: { x: number; y: number; scaleX: number; scaleY: number }; mode: DrawMode; close: () => void
}) {
  const [points, setPoints] = useState<Point[]>([])
  const [cursor, setCursor] = useState<Point>()
  const [selection, setSelection] = useState<Selection>()
  const { addPartition, pushToast } = useSmartHomeStore.getState()
  const radius = Math.min(30, 12 / view.scaleX)
  const picking = mode === 'door' || mode === 'erase'
  const hit = cursor && picking ? nearest(plan, cursor) : null
  const highlighted = hit && hit.gap <= radius ? hit.wall : null
  const apply = (next: Plan) => {
    addPartition(next)
    close()
  }
  useEffect(() => {
    const back = (e: KeyboardEvent) => {
      if (selection || e.key !== 'Backspace') return
      e.preventDefault()
      setPoints(prev => prev.slice(0, -1))
    }
    window.addEventListener('keydown', back)
    return () => window.removeEventListener('keydown', back)
  }, [selection])

  function locate(e: PointerEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    const p = { x_cm: (e.clientX - rect.left - view.x) / view.scaleX, y_cm: (e.clientY - rect.top - view.y) / view.scaleY }
    if (picking) return p
    if (mode === 'outline' && points.length >= 3 && length(p, points[0]) < radius) return points[0]
    return snap(plan, p, radius, !e.altKey)
  }

  function click(p: Point) {
    if (mode === 'door' || mode === 'erase') {
      const target = nearest(plan, p)
      if (!target || target.gap > radius) return pushToast('info', '请点击墙段或门洞。')
      const { wall, offset } = target
      if (mode === 'erase') {
        if (!wall.id.startsWith('loose-')) return pushToast('info', '只能拆除独立墙段。')
        apply({ ...plan, walls: plan.walls.filter(w => w !== wall), openings: plan.openings.filter(o => o.wallId !== wall.id) })
        return
      }
      const old = plan.openings.find(o => o.wallId === wall.id && offset >= o.start_offset_cm && offset <= o.end_offset_cm)
      setSelection({ wall, offset, old })
      return
    }
    const path = [...points, p]
    const atWall = (nearest(plan, p)?.gap ?? Infinity) < 1e-6
    try {
      if (mode === 'outline' && points.length >= 3 && length(points[0], p) < 0.001) {
        apply(draw(plan, points, mode))
      } else if (points.length && (mode === 'line' || (mode === 'divide' && atWall))) {
        apply(draw(plan, path, mode))
      } else if (mode === 'divide' && !points.length && !atWall) {
        pushToast('info', '请在房间边界上选择起点。')
      } else if (!points.length || length(points.at(-1)!, p) >= 10) {
        setPoints(path)
      }
    } catch (err) { pushToast('error', (err as Error).message) }
  }

  return <>
    <svg aria-label="绘制墙与门" className="absolute inset-0 z-3 h-full w-full cursor-crosshair"
      onPointerMove={e => setCursor(locate(e))} onPointerLeave={() => setCursor(undefined)}
      onPointerDown={e => { if (e.button === 0) click(locate(e)) }}>
      <g transform={`translate(${view.x} ${view.y}) scale(${view.scaleX})`} stroke="#00E5FF" fill="none">
        {highlighted && <line x1={highlighted.start.x_cm} y1={highlighted.start.y_cm}
          x2={highlighted.end.x_cm} y2={highlighted.end.y_cm} strokeWidth={10} opacity={0.6} />}
        {!picking && <polyline points={[...points, ...(cursor ? [cursor] : [])].map(p => p.x_cm + ',' + p.y_cm).join(' ')} strokeWidth={10} />}
        {!picking && points.map((p, i) => <circle key={i} cx={p.x_cm} cy={p.y_cm} r={6 / view.scaleX} fill="white" strokeWidth={2 / view.scaleX} />)}
        {cursor && <circle cx={highlighted ? hit!.point.x_cm : cursor.x_cm} cy={highlighted ? hit!.point.y_cm : cursor.y_cm} r={5 / view.scaleX} fill="white" strokeWidth={2 / view.scaleX} />}
      </g>
    </svg>
    <div className="pointer-events-none absolute inset-x-0 bottom-1 z-3 flex justify-center">
      <span className="canvas-capsule text-xs">{tips[mode]} Esc 取消</span>
    </div>
    {selection && <DoorSheet plan={plan} selection={selection} close={close} apply={apply} />}
  </>
}

function CanvasSize({ plan, close }: { plan: Plan; close: () => void }) {
  const [error, setError] = useState('')
  return <Sheet title="画布尺寸" close={close}>
    <form className="space-y-4 overflow-y-auto p-5 text-[13px]" onSubmit={e => {
      e.preventDefault()
      const fields = new FormData(e.currentTarget)
      try {
        const next = resizeCanvas(plan, Number(fields.get('width')), Number(fields.get('height')), fields.has('center'))
        useSmartHomeStore.getState().addPartition(next)
        close()
      } catch (err) { setError((err as Error).message) }
    }}>
      <div className="grid grid-cols-2 gap-3">
        <label>宽度 (cm)<input className="glass-field" type="number" name="width" required min={100} max={5000} defaultValue={plan.width_cm} /></label>
        <label>高度 (cm)<input className="glass-field" type="number" name="height" required min={100} max={5000} defaultValue={plan.height_cm} /></label>
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" name="center" defaultChecked />将原户型放在画布中央</label>
      <p>扩大画布后，用「调整户型」向外拖墙。房间和家具保持原尺寸。</p>
      {error && <p role="alert">{error}</p>}
      <div className="flex justify-end gap-2">
        <button className="glass-btn-secondary" type="button" onClick={close}>取消</button>
        <button className="glass-btn-primary" type="submit">应用到草稿</button>
      </div>
    </form>
  </Sheet>
}

type View = { x: number; y: number; scaleX: number; scaleY: number }
type Drag = { pointer: number; origin: Point; moving: Point[]; dx: number; dy: number }

export function ShapeEditor({ plan, view, mode, close }: {
  plan: Plan; view: View; mode: 'reshape' | 'bend' | 'size'; close: () => void
}) {
  const [drag, setDrag] = useState<Drag>()
  const { addPartition, pushToast } = useSmartHomeStore.getState()
  if (mode === 'size') return <CanvasSize plan={plan} close={close} />
  const nodes = junctions(plan)
  const radius = 11 / view.scaleX
  function locate(e: PointerEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    return { x_cm: (e.clientX - rect.left - view.x) / view.scaleX, y_cm: (e.clientY - rect.top - view.y) / view.scaleY }
  }
  function start(e: PointerEvent<SVGSVGElement>) {
    if (e.button || drag) return
    const origin = locate(e)
    const node = nodes.slice().sort((a, b) => length(a, origin) - length(b, origin))[0]
    const hit = nearest(plan, origin)
    if (!hit || hit.gap > radius) return pushToast('info', '请从墙线上开始拖动。')
    const { wall } = hit
    const corner = length(node, origin) < radius
    if (corner && mode === 'bend') return pushToast('info', '请从两个墙角之间拖出新拐点。')
    const moving = mode === 'bend' ? [hit.point] : corner ? [node] :
      nodes.filter(p => Math.abs(length(wall.start, p) + length(p, wall.end) - length(wall.start, wall.end)) < 1e-6)
    e.currentTarget.setPointerCapture(e.pointerId)
    setDrag({ pointer: e.pointerId, origin, moving, dx: 0, dy: 0 })
  }
  function update(e: PointerEvent<SVGSVGElement>, finish: boolean) {
    if (!drag || drag.pointer !== e.pointerId) return
    const p = locate(e)
    const grid = e.altKey ? 1 : plan.edit_grid_cm
    let dx = Math.round((p.x_cm - drag.origin.x_cm) / grid) * grid
    let dy = Math.round((p.y_cm - drag.origin.y_cm) / grid) * grid
    if (drag.moving.length > 1 && !e.shiftKey) {
      if (drag.moving.every(q => q.x_cm === drag.moving[0].x_cm)) dy = 0
      if (drag.moving.every(q => q.y_cm === drag.moving[0].y_cm)) dx = 0
    }
    if (!finish) return setDrag({ ...drag, dx, dy })
    setDrag(undefined)
    if (!dx && !dy) return
    try {
      addPartition(reshape(plan, drag.moving, dx, dy))
    } catch (err) { pushToast('error', (err as Error).message) }
  }

  const shift = (p: Point) => drag && drag.moving.some(q => length(p, q) < 1e-6)
    ? { x_cm: p.x_cm + drag.dx, y_cm: p.y_cm + drag.dy } : p
  const handles = mode === 'bend' && drag ? [...nodes, ...drag.moving] : nodes
  return <>
    <svg aria-label="调整户型" className="absolute inset-0 z-3 h-full w-full touch-none cursor-move"
      onPointerDown={start} onPointerMove={e => update(e, false)} onPointerUp={e => update(e, true)}
      onPointerCancel={() => setDrag(undefined)} onLostPointerCapture={() => setDrag(undefined)}>
      <g transform={`translate(${view.x} ${view.y}) scale(${view.scaleX})`} stroke="#00E5FF" fill="none">
        {drag && plan.walls.map(w => {
          const points = handles.filter(p => Math.abs(length(w.start, p) + length(p, w.end) - length(w.start, w.end)) < 1e-6)
            .sort((a, b) => length(w.start, a) - length(w.start, b))
          if (!points.some(p => shift(p) !== p)) return null
          return <polyline key={w.id} points={points.map(shift).map(p => p.x_cm + ',' + p.y_cm).join(' ')} strokeWidth={w.thickness_cm} opacity={0.75} />
        })}
        {handles.map(shift).map((p, i) => <circle key={i} cx={p.x_cm} cy={p.y_cm} r={6 / view.scaleX} fill="white" strokeWidth={2 / view.scaleX} />)}
      </g>
    </svg>
    <div className="pointer-events-none absolute inset-x-0 bottom-1 z-3 flex justify-center">
      <span className="canvas-capsule text-xs">{drag ? '横向 ' + drag.dx + ' cm · 纵向 ' + drag.dy + ' cm'
        : mode === 'bend' ? '从墙线中间拖出一个新拐点' : '拖圆点改墙角，拖墙线平移 · Shift 自由拖动'} · Alt 精调 · Esc 退出</span>
    </div>
  </>
}

export function ExtensionEditor({ plan, view, mode, close }: {
  plan: Plan; view: View; mode: 'extend' | 'balcony'; close: () => void
}) {
  const [run, setRun] = useState<ReturnType<typeof exteriorRun>>()
  const [hover, setHover] = useState<Wall>()
  const [error, setError] = useState('')
  const { addPartition, pushToast } = useSmartHomeStore.getState()
  const balcony = mode === 'balcony'
  const title = balcony ? '添加阳台' : '向外扩建'
  function target(e: PointerEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    const hit = nearest(plan, { x_cm: (e.clientX - rect.left - view.x) / view.scaleX,
      y_cm: (e.clientY - rect.top - view.y) / view.scaleY })
    if (hit && hit.gap <= 14 / view.scaleX) return hit
  }
  const maxWidth = run ? Math.floor(run.hi - run.lo + 1e-6) : 0
  return <>
    <svg aria-label={title} className="absolute inset-0 z-3 h-full w-full touch-none cursor-crosshair"
      onPointerMove={e => setHover(target(e)?.wall)} onPointerLeave={() => setHover(undefined)}
      onPointerDown={e => {
        if (e.button) return
        const hit = target(e)
        if (!hit) return pushToast('info', '请点击外墙。')
        try {
          const side = exteriorRun(plan, hit.wall, hit.offset)
          if (balcony && (side.hi - side.lo < 120 || hit.wall.kind === 'railing'))
            throw Error('请选择一段至少 120 cm 长的外墙，护栏不能再接阳台。')
          setError('')
          setRun(side)
        } catch (err) { pushToast('error', (err as Error).message) }
      }}>
      <g transform={`translate(${view.x} ${view.y}) scale(${view.scaleX})`} stroke="#00E5FF" fill="none">
        {hover && <line x1={hover.start.x_cm} y1={hover.start.y_cm} x2={hover.end.x_cm} y2={hover.end.y_cm} strokeWidth={12} opacity={0.75} />}
      </g>
    </svg>
    <div className="pointer-events-none absolute inset-x-0 bottom-1 z-3 flex justify-center">
      <span className="canvas-capsule text-xs">{balcony ? '点击想接阳台的房间外墙' : '点击要向外移动的整面外墙'} · Esc 退出</span>
    </div>
    {run && <Sheet title={title} close={close}>
      <form className="space-y-4 overflow-y-auto p-5 text-[13px]" onSubmit={e => {
        e.preventDefault()
        const values = new FormData(e.currentTarget)
        const depth = Number(values.get('depth'))
        try {
          addPartition(balcony ? addBalcony(plan, run, Number(values.get('span')), depth, Number(values.get('doorWidth')))
            : extendWall(plan, run, depth))
          close()
        } catch (err) { setError((err as Error).message) }
      }}>
        <p>{run.room.name} · {balcony ? '可用墙长 ' + maxWidth : '整面墙长 ' + run.span.toFixed(0)} cm · 自动扩展画布</p>
        <div className="grid grid-cols-2 gap-3">
          <label>{balcony ? '阳台进深' : '外扩距离'} (cm)<input type="number" className="glass-field" name="depth" required min={balcony ? 60 : 1} max={5000} defaultValue={balcony ? 150 : 100} /></label>
          {balcony && <>
            <label>阳台宽度 (cm)<input type="number" className="glass-field" name="span" required min={120} max={maxWidth} defaultValue={Math.min(maxWidth, 300)} /></label>
            <label>推拉门总宽 (cm)<input type="number" className="glass-field" name="doorWidth" required min={100} max={maxWidth - 20} defaultValue={Math.min(180, maxWidth - 20)} /></label>
          </>}
        </div>
        <p>{balcony ? '阳台沿所选墙段居中，自动配三面护栏和双扇推拉门。打开后可通行约一半门宽。' : '整面外墙和相连的隔墙端点会一起移动，家具留在原位。'}</p>
        {error && <p role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="glass-btn-secondary" onClick={() => setRun(undefined)}>重选墙面</button>
          <button type="submit" className="glass-btn-primary">应用到草稿</button>
        </div>
      </form>
    </Sheet>}
  </>
}
