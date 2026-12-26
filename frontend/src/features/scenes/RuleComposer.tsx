import { useRef, useState } from 'react'
import { Plus, Trash2, X } from 'lucide-react'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { CapabilitySpec, RuleCondition, Room } from '../../types/smarthome'
import { CAP_LABELS, ENUM_LABELS } from '../../utils/labels'
import { SCENE_NAMES } from '../../utils/sceneShortcuts'
import { useModal } from '../../utils/useModal'

const metrics = { temperature: '温度 °C', humidity: '湿度 %', illuminance: '光照 lx', occupancy: '人体感应' }
const presetNames: string[] = [...Object.values(SCENE_NAMES), '有人且低光补光', '高湿除湿', '无人关闭照明与空调']

function ActionValue({ spec }: { spec: CapabilitySpec }) {
  const range = spec.range_or_enum
  if (spec.data_type === 'boolean') return (
    <select className="glass-field" name="value"><option value="true">开启</option><option value="false">关闭</option></select>
  )
  if (Array.isArray(range)) return (
    <select className="glass-field" name="value" defaultValue={String(spec.default_value)}>
      {range.map((v) => <option value={v} key={v}>{ENUM_LABELS[v] ?? v}</option>)}
    </select>
  )
  return <input className="glass-field" name="value" type="number" required min={range?.min} max={range?.max}
    step={range?.step ?? (spec.data_type === 'integer' ? 1 : 'any')} defaultValue={Number(spec.default_value)} />
}

function RuleComposer({ room, close }: { room?: Room; close: () => void }) {
  const dialog = useModal()
  const time = useSmartHomeStore((s) => s.timeOfDay)
  const { devices, types, scenes, envRules, envSamples, saveRule } = useSmartHomeStore.getState()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [rows, setRows] = useState([{ id: 0, index: 0 }])
  const nextId = useRef(1)
  const [metric, setMetric] = useState<RuleCondition['metric']>()
  const samples = Object.values(envSamples).filter((s) => s.roomId === room?.id)
  const sensor = metric ?? samples[0]?.metric
  const actions = Object.values(devices).filter((d) => d.type_code !== 'robot').flatMap((device) =>
    types.find((t) => t.type_code === device.type_code)!.capabilities.filter((spec) => spec.writable)
      .map((spec) => ({ device, spec })))
  const available = actions.length > 0
  const title = room ? `新建联动 · ${room.name}` : '新建场景'
  return (
    <dialog ref={dialog} className="island device-type-sheet layout-settings" data-time={time} aria-label={title} onCancel={close}>
      <header className="device-type-sheet-header flex items-center justify-between px-5 py-3">
        <h2 className="font-black">{title}</h2>
        <button className="glass-btn-secondary glass-icon-button" aria-label="关闭" onClick={close}><X size={16} /></button>
      </header>
      <form className="min-h-0 space-y-4 overflow-y-auto p-5 text-[13px]" onSubmit={async (e) => {
        e.preventDefault()
        const form = new FormData(e.currentTarget)
        const name = String(form.get('name')).trim()
        if (!name || presetNames.includes(name) || [...scenes, ...envRules].some((r) => r.name === name)) {
          setError('请换一个未使用的名称')
          return
        }
        const values = form.getAll('value')
        const delays = form.getAll('delay')
        const commands = rows.map(({ index }, i) => {
          const { device, spec } = actions[index]
          const value = spec.data_type === 'boolean' ? values[i] === 'true'
            : spec.data_type === 'enum' ? String(values[i]) : Number(values[i])
          return { deviceId: device.deviceId, capability: spec.cap_key, value, delay_ms: Number(delays[i]) * 1000 }
        })
        const occupancy = sensor === 'occupancy'
        setBusy(true)
        const failure = await saveRule({
          name, enabled: true, priority: Number(form.get('priority')), scope: 'room',
          roomId: room ? room.id : null,
          trigger_type: room ? 'environment' : 'manual', source: room ? 'automation' : 'scene',
          condition_config: room ? [{
            metric: sensor, op: occupancy ? 'eq' : form.get('op') as RuleCondition['op'],
            value: occupancy ? form.get('threshold') === 'true' : Number(form.get('threshold')),
          }] : [],
          actions_config: commands,
        })
        setBusy(false)
        if (failure) setError(failure)
        else close()
      }}>
        {!available && <p>请先布置并保存可控制的设备。</p>}
        <div className="grid grid-cols-[2fr_1fr] gap-2">
          <label>名称<input className="glass-field" name="name" required maxLength={48} /></label>
          <label>优先级<input className="glass-field" name="priority" type="number" required defaultValue={15} /></label>
        </div>
        {room && <div className={`glass-well grid gap-2 p-3 ${sensor === 'occupancy' ? 'grid-cols-2' : 'sensor-fields'}`}>
          <label>传感器<select className="glass-field" value={sensor} onChange={(e) => setMetric(e.target.value as RuleCondition['metric'])}>
            {samples.map((s) => <option value={s.metric} key={s.sensorId}>{metrics[s.metric]}</option>)}
          </select></label>
          {sensor !== 'occupancy' && <label>条件<select name="op" className="glass-field">
            <option value="gt">高于</option><option value="lt">低于</option>
          </select></label>}
          <label>触发值{sensor === 'occupancy'
            ? <select name="threshold" className="glass-field"><option value="true">有人</option><option value="false">无人</option></select>
            : <input name="threshold" key={sensor} type="number" className="glass-field" required step="any"
              defaultValue={Number(samples.find((s) => s.metric === sensor)!.value)} />}</label>
        </div>}
        {available && rows.map(({ id, index }, i) => (
          <div key={id} className="glass-well grid grid-cols-2 gap-2 p-3">
            <div className="col-span-2 flex items-end gap-2">
              <label className="min-w-0 flex-1">动作 {i + 1}
                <select className="glass-field" value={index}
                  onChange={(e) => setRows(rows.map((row) => row.id === id ? { id, index: Number(e.target.value) } : row))}>
                  {actions.map(({ device, spec }, k) => (
                    <option key={k} value={k}>{device.name} · {CAP_LABELS[spec.cap_key] ?? spec.cap_key}</option>
                  ))}
                </select>
              </label>
              {rows.length > 1 && <button type="button" className="remove-row" aria-label={`移除动作 ${i + 1}`}
                onClick={() => setRows(rows.filter((row) => row.id !== id))}>
                <Trash2 size={15} aria-hidden="true" />
              </button>}
            </div>
            <label>设置值 <ActionValue key={index} spec={actions[index].spec} /></label>
            <label>延迟 (秒)<input className="glass-field" required name="delay" type="number" min={0} max={300} defaultValue={0} /></label>
          </div>
        ))}
        {available && <button type="button" className="automation-create"
          onClick={() => setRows([...rows, { id: nextId.current++, index: 0 }])}>
          <Plus size={14} /> 添加动作
        </button>}
        {error && <p role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="glass-btn-secondary" onClick={close}>取消</button>
          <button type="submit" className="glass-btn-primary" disabled={!available || busy}>保存{room ? '联动' : '场景'}</button>
        </div>
      </form>
    </dialog>
  )
}

export function NewRule({ room }: { room?: Room }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="automation-create"
      aria-label={room ? '新建联动' : '新建场景'} onClick={() => setOpen(true)}>
      <Plus size={14} aria-hidden="true" />新建
    </button>
    {open && <RuleComposer room={room} close={() => setOpen(false)} />}
  </>
}
