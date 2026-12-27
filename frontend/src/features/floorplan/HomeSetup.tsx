import { useState } from 'react'
import { useModal } from '../../utils/useModal'
import { AirVent, Blinds, Bot, Lamp, X } from 'lucide-react'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { Room } from '../../types/smarthome'
import { partitions } from './furnitureGeometry'

const KIT = [
  ['lamp', '智能灯', Lamp], ['ac', '空调', AirVent],
  ['curtain', '智能窗帘', Blinds], ['robot', '机器人与充电桩', Bot],
] as const

export function NewHome({ close }: { close: () => void }) {
  const dialog = useModal()
  const time = useSmartHomeStore((s) => s.timeOfDay)
  const { plans, createBlankRoom } = useSmartHomeStore.getState()
  const [name, setName] = useState('我的新家')
  const duplicate = plans.some((p) => p.name === name.trim())
  const [width, setWidth] = useState(800)
  const [height, setHeight] = useState(560)
  return (
    <dialog ref={dialog} className="island device-type-sheet layout-settings" data-time={time}
      aria-label="新建空白户型" onCancel={close}>
      <header className="device-type-sheet-header flex items-center justify-between px-5 py-3">
        <h2 className="font-black">新建空白户型</h2>
        <button type="button" className="glass-btn-secondary glass-icon-button" aria-label="关闭" onClick={close}><X size={16} /></button>
      </header>
      <form className="space-y-4 overflow-y-auto p-5 text-[13px]" onSubmit={(e) => {
        e.preventDefault()
        close()
        void createBlankRoom(name.trim(), width, height)
      }}>
        <label>户型名称<input required className="glass-field" maxLength={64} value={name} onChange={(e) => setName(e.target.value)} /></label>
        {duplicate && <p role="alert">名称已使用，请为新户型另取一个名称。</p>}
        <div className="grid grid-cols-2 gap-3">
          <label>宽度 (cm)<input required type="number" className="glass-field" min="240" max="5000" step="40"
            value={width || ''} onChange={(e) => setWidth(Number(e.target.value))} /></label>
          <label>进深 (cm)<input required type="number" className="glass-field" min="240" max="5000" step="40"
            value={height || ''} onChange={(e) => setHeight(Number(e.target.value))} /></label>
        </div>
        <p>{(width * height / 10000).toFixed(2)} ㎡ · 按 40 cm 清扫网格设置尺寸。新户型默认私密，保留已有户型和本页草稿。</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="glass-btn-secondary" onClick={close}>取消</button>
          <button type="submit" className="glass-btn-primary" disabled={!name.trim() || duplicate}>创建并布置</button>
        </div>
      </form>
    </dialog>
  )
}

export function HomeSetup({ room, panel, close }: { room: Room; panel: 'room' | 'smart'; close: () => void }) {
  const plan = useSmartHomeStore((s) => s.draftPlan)!
  const time = useSmartHomeStore((s) => s.timeOfDay)
  const { prepareHome, addPartition, scenes, envRules, devices } = useSmartHomeStore.getState()
  const dialog = useModal()
  const [error, setError] = useState('')
  const [allRooms, setAllRooms] = useState(false)
  const targets = allRooms ? plan.rooms : [room]
  const smart = panel === 'smart'
  const walls = partitions(plan).filter((w) => w.left.id === room.id || w.right.id === room.id)
  const [index, setIndex] = useState(0)
  const wall = walls[index]
  const linked = wall && ([...scenes, ...envRules].some((r) => r.roomId === wall.right.id)
    || Object.values(devices).some((d) => !d.furnitureId && d.roomId === wall.right.id))

  return (
    <dialog ref={dialog} className="island device-type-sheet layout-settings" data-time={time}
      aria-label={smart ? '智能布置' : '房间设置'} onCancel={close}>
      <header className="device-type-sheet-header flex items-center justify-between px-5 py-3">
        <h2 className="font-black">{smart ? '智能布置' : '房间设置'} · {room.name}</h2>
        <button type="button" className="glass-btn-secondary glass-icon-button" aria-label="关闭" onClick={close}><X size={16} /></button>
      </header>
      <form className="min-h-0 space-y-4 overflow-y-auto p-5 text-[13px]" onSubmit={(event) => {
        event.preventDefault()
        const values = new FormData(event.currentTarget)
        if (smart) {
          if (values.has('setup') && values.get('policy') === 'rebuild' && !window.confirm('覆盖已有预设的动作和条件？保存户型后生效。')) return
          const codes = values.getAll('kit').map(String)
          const message = prepareHome({ ...plan, smartSetup: values.has('setup'), setupPolicy: values.get('policy') as 'preserve' | 'rebuild' | 'sensors' }, targets.map((r) => r.id), codes)
          if (message) {
            setError(message)
            return
          }
        } else {
          const name = String(values.get('room')).trim()
          const title = String(values.get('title')).trim()
          if (!name || !title || plan.rooms.some((r) => r !== room && r.name === name)) {
            setError('名称不能为空，房间名称不能重复。')
            return
          }
          const moved = wall && (Number(values.get('split')) !== wall.split || Number(values.get('offset')) !== wall.offset)
          const next = moved ? wall.move(Number(values.get('split')), Number(values.get('offset'))) : plan
          if (!next) {
            setError('隔墙或门的位置无效，请避开家具、充电桩和已有门洞，两侧各留 1.2 米。')
            return
          }
          addPartition({ ...next, name: title, rooms: next.rooms.map((r) =>
            r.id === room.id ? { ...r, name, is_public: values.has('public') } : r) })
        }
        close()
      }}>
        {smart ? <>
          <div className="flex items-center justify-between gap-2">
            <div className="p3-section-title">补齐{allRooms ? '全屋' : '当前房间'}的设备</div>
            {plan.rooms.length > 1 && <label className="flex items-center gap-2">
              <input type="checkbox" checked={allRooms} onChange={(e) => setAllRooms(e.target.checked)} />
              全部 {plan.rooms.length} 个房间
            </label>}
          </div>
          <div className="grid grid-cols-2 gap-2">
            {KIT.map(([code, label, Icon]) => {
              const exists = targets.every((r) => plan.furniture.some((f) => f.type_code === code && (code === 'robot' || f.roomId === r.id)))
              const missingDock = code === 'robot' && !plan.dock
              return <label className="glass-card flex items-center gap-2 p-3 font-bold" key={code}>
                <input type="checkbox" name="kit" value={code} disabled={exists || missingDock} defaultChecked={!missingDock} />
                <Icon size={17} /> {label} {exists && '· 已有'} {missingDock && '· 无桩'}
              </label>
            })}
          </div>
          <div className="glass-well space-y-2 p-3">
            <label className="flex items-center gap-2 font-bold"><input name="setup" type="checkbox" defaultChecked />配置全屋感知与联动</label>
            <select className="glass-field w-full" name="policy" aria-label="联动配置策略">
              <option value="preserve">保留已有规则，仅补齐缺失预设</option>
              <option value="sensors">只补齐传感器，不修改规则</option>
              <option value="rebuild">重新生成预设，覆盖预设动作和条件</option>
            </select>
            <p>按全屋现有设备配置。自建规则会保留。</p>
          </div>
          <p>优先放回原房间未上图的同类设备。全屋共用一台机器人，停靠在充电桩。应用后可撤销，保存时生效。</p>
        </> : <>
          <div className="grid grid-cols-2 gap-3">
            <label>户型名称<input required className="glass-field" name="title" maxLength={64} defaultValue={plan.name} /></label>
            <label>房间名称<input required className="glass-field" name="room" maxLength={48} defaultValue={room.name} /></label>
          </div>
          <label className="flex items-center gap-2"><input type="checkbox" name="public" defaultChecked={room.is_public} />允许访客查看本房间及控制灯具</label>
          {wall && <div className="glass-well space-y-3 p-3">
            <select aria-label="选择隔墙" className="glass-field" value={index} onChange={(e) => setIndex(Number(e.target.value))}>
              {walls.map((w, i) => <option key={w.id} value={i}>{w.left.name} / {w.right.name}</option>)}
            </select>
            <div key={wall.id} className="grid grid-cols-2 gap-3">
              <label>隔墙坐标 (cm)<input className="glass-field" type="number" name="split" required defaultValue={wall.split} /></label>
              {wall.hasDoor ? <label>门中心距墙起点 (cm)<input className="glass-field" type="number" name="offset" step="any" required defaultValue={wall.offset} /></label>
                : <input type="hidden" name="offset" value={wall.offset} />}
            </div>
            {linked && <p>「{wall.right.name}」仍关联规则或独立设备。可以移动隔墙，暂不能合并。</p>}
            <button type="button" disabled={linked} className="glass-btn-secondary" onClick={() => {
              if (window.confirm(`拆除隔墙，合并到「${wall.left.name}」？原房间的模拟传感器也会移除。合并后仅在两个房间均公开时允许访客访问。`)) {
                addPartition(wall.merged)
                close()
              }
            }}>拆墙合并</button>
          </div>}
        </>}
        {error && <p role="alert" className="text-(--danger)">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="glass-btn-secondary" onClick={close}>取消</button>
          <button type="submit" className="glass-btn-primary">应用到草稿</button>
        </div>
      </form>
    </dialog>
  )
}
