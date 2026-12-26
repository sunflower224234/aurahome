import { useState } from 'react'
import { useModal } from '../../utils/useModal'
import { AirVent, Blinds, Bot, Lamp, LockKeyhole, X } from 'lucide-react'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { Room } from '../../types/smarthome'
import { partitions } from './furnitureGeometry'

const KIT = [
  ['lamp', '智能灯', Lamp], ['ac', '空调', AirVent],
  ['curtain', '智能窗帘', Blinds], ['robot', '扫地机器人', Bot],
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
        <label className="block">户型名称<input required className="glass-field" maxLength={64} value={name} onChange={(e) => setName(e.target.value)} /></label>
        {duplicate && <p role="alert">户型名称已存在</p>}
        <div className="grid grid-cols-2 gap-3">
          <label>宽度 (cm)<input required type="number" className="glass-field" min="240" max="5000" step="40"
            value={width || ''} onChange={(e) => setWidth(Number(e.target.value))} /></label>
          <label>进深 (cm)<input required type="number" className="glass-field" min="240" max="5000" step="40"
            value={height || ''} onChange={(e) => setHeight(Number(e.target.value))} /></label>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-(--text-secondary)">
          <span><strong className="text-(--text-primary)">{width && height ? width * height / 10000 : '—'} ㎡</strong> · 40 cm 网格</span>
          <span className="inline-flex items-center gap-1"><LockKeyhole size={13} /> 默认私密</span>
        </div>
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
  const { prepareHome, addPartition, envSamples, scenes, envRules, devices } = useSmartHomeStore.getState()
  const dialog = useModal()
  const [error, setError] = useState('')
  const [allRooms, setAllRooms] = useState(false)
  const targets = allRooms ? plan.rooms : [room]
  const smart = panel === 'smart'
  const walls = partitions(plan).filter((w) => w.left.id === room.id || w.right.id === room.id)
  const [index, setIndex] = useState(0)
  const wall = walls[index]
  const linked = wall && (Object.values(envSamples).some((s) => s.roomId === wall.right.id)
    || [...scenes, ...envRules].some((r) => r.roomId === wall.right.id)
    || Object.values(devices).some((d) => !d.furnitureId && d.roomId === wall.right.id))

  return (
    <dialog ref={dialog} className="island device-type-sheet layout-settings" data-time={time}
      aria-label={smart ? '智能布置' : '房间设置'} onCancel={close}>
      <header className="device-type-sheet-header flex items-center justify-between px-5 py-3">
        <h2 className="truncate font-bold">{smart ? '智能布置' : '房间设置'} · {allRooms ? '全屋' : room.name}</h2>
        <button type="button" className="glass-btn-secondary glass-icon-button" aria-label="关闭" onClick={close}><X size={16} /></button>
      </header>
      <form className="min-h-0 space-y-4 overflow-y-auto p-5 text-[13px]" onSubmit={(event) => {
        event.preventDefault()
        const values = new FormData(event.currentTarget)
        if (smart) {
          const codes = values.getAll('kit').map(String)
          const message = prepareHome({ ...plan, smartSetup: values.has('setup') }, targets.map((r) => r.id), codes)
          if (message) {
            setError(message)
            return
          }
        } else {
          const name = String(values.get('room')).trim()
          const title = String(values.get('title')).trim()
          if (!name || !title || plan.rooms.some((r) => r !== room && r.name === name)) {
            setError(!name || !title ? '请填写户型和房间名称' : '房间名称已存在')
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">补齐设备</h3>
            {plan.rooms.length > 1 && <div className="segments" role="group" aria-label="布置范围">
              <button type="button" aria-pressed={!allRooms} onClick={() => setAllRooms(false)}>当前房间</button>
              <button type="button" aria-pressed={allRooms} onClick={() => setAllRooms(true)}>全屋</button>
            </div>}
          </div>
          <div className="kit-grid">
            {KIT.map(([code, label, Icon]) => {
              const exists = targets.every((r) => plan.furniture.some((f) => f.type_code === code && (code === 'robot' || f.roomId === r.id)))
              const missingDock = code === 'robot' && !plan.dock
              return <label className="kit-item" key={code}>
                <Icon size={16} aria-hidden="true" /> {label}
                <input type="checkbox" name="kit" value={code} disabled={exists || missingDock} defaultChecked={!missingDock} />
                {(exists || missingDock) && <span>{exists ? '已配备' : '缺少充电桩'}</span>}
              </label>
            })}
          </div>
          <label className="flex items-center gap-2 font-semibold"><input name="setup" type="checkbox" defaultChecked />同步配置全屋传感器和联动</label>
          <details className="setup-notes">
            <summary>布置说明</summary>
            <p>优先使用房间内已有设备。全屋共用一台扫地机器人，放在充电桩处。</p>
            <p>勾选全屋联动后，会补齐各房间的温湿度、光照和人体传感器，更新预设场景和规则，保留阈值和自定义规则。</p>
            <p>草稿可撤销，保存后生效。</p>
          </details>
        </> : <>
          <div className="grid grid-cols-2 gap-3">
            <label>户型名称<input required className="glass-field" name="title" maxLength={64} defaultValue={plan.name} /></label>
            <label>房间名称<input required className="glass-field" name="room" maxLength={48} defaultValue={room.name} /></label>
          </div>
          <label className="flex items-center gap-2"><input type="checkbox" name="public" defaultChecked={room.is_public} />允许访客查看房间、控制灯具</label>
          {wall && <div className="glass-well space-y-3 p-3">
            <select aria-label="选择隔墙" className="glass-field" value={index} onChange={(e) => setIndex(Number(e.target.value))}>
              {walls.map((w, i) => <option key={w.id} value={i}>{w.left.name} / {w.right.name}</option>)}
            </select>
            <div key={wall.id} className="grid grid-cols-2 gap-3">
              <label>隔墙坐标 (cm)<input className="glass-field" type="number" name="split" required defaultValue={wall.split} /></label>
              <label>门中心距墙起点 (cm)<input className="glass-field" type="number" name="offset" required defaultValue={wall.offset} /></label>
            </div>
            {linked && <p>「{wall.right.name}」有关联设备或规则，暂不能合并。</p>}
            <button type="button" disabled={linked} className="glass-btn-secondary" data-tone="danger" onClick={async () => {
              const choice = await useSmartHomeStore.getState().ask({
                title: `拆墙并合入「${wall.left.name}」？`,
                detail: '两个房间都公开时，访客才能访问合并后的房间。',
                confirm: '拆墙合并', danger: true,
              })
              if (choice === 'confirm' && useSmartHomeStore.getState().draftPlan === plan) {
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
