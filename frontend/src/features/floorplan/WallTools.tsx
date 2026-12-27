import { useEffect, useState, type PointerEvent, type ReactNode } from 'react'
import { X } from 'lucide-react'
import type { FloorPlanSnapshot as Plan, Point, Wall, Opening } from '../../types/smarthome'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import { useModal } from '../../utils/useModal'
import { draw, length, nearest, putDoor, snap } from './wallGeometry'
import type { WallDirection } from './furnitureGeometry'

type DrawMode = 'line' | 'divide' | 'outline' | 'door' | 'erase'
export type WallTool = WallDirection | 'menu' | DrawMode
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
        <button className="glass-btn-primary" onClick={() => choose('line')}>自由画墙</button>
        <button className="glass-btn-secondary" onClick={() => choose('divide')}>折线分房</button>
        <button className="glass-btn-secondary" onClick={() => choose('vertical')}>竖隔墙</button>
        <button className="glass-btn-secondary" onClick={() => choose('horizontal')}>横隔墙</button>
        <button className="glass-btn-secondary" disabled={!canOutline} onClick={() => choose('outline')}>重画外墙</button>
        <button className="glass-btn-secondary" disabled={!plan.walls.some(w => w.id.startsWith('loose-'))}
          onClick={() => choose('erase')}>拆独立墙</button>
      </div>
      <p>自由画墙支持斜线。折线分房可以围出 L 形房间。横、竖隔墙会自动留门。</p>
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
        apply(putDoor(plan, wall, Number(values.get('offset')), Number(values.get('width')), values.has('open'), old))
      } catch (err) { setError((err as Error).message) }
    }}>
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
