import { useState } from 'react'
import { request } from '../../api/client'
import { Plus, X } from 'lucide-react'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { CapabilitySpec, RuleCondition, RuleItem, Room } from '../../types/smarthome'
import { CAP_LABELS, ENUM_LABELS } from '../../utils/labels'
import { SCENE_NAMES } from '../../utils/sceneShortcuts'
import { useModal } from '../../utils/useModal'

const metrics = { temperature: '温度 °C', humidity: '湿度 %', illuminance: '光照 lx', occupancy: '人体' }
const presetNames: string[] = [...Object.values(SCENE_NAMES), '有人且低光补光', '高湿除湿', '无人关闭照明与空调']

function ActionValue({ spec }: { spec: CapabilitySpec }) {
  const range = spec.range_or_enum
  if (spec.data_type === 'boolean') return (
    <select className="glass-field" name="value" defaultValue={String(spec.default_value)}><option value="true">开启</option><option value="false">关闭</option></select>
  )
  if (Array.isArray(range)) return (
    <select className="glass-field" name="value" defaultValue={String(spec.default_value)}>
      {range.map((v) => <option value={v} key={v}>{ENUM_LABELS[v] ?? v}</option>)}
    </select>
  )
  return <input className="glass-field" name="value" type="number" required min={range?.min} max={range?.max}
    step={range?.step ?? (spec.data_type === 'integer' ? 1 : 'any')} defaultValue={Number(spec.default_value)} />
}

type Props = { room?: Room; rule?: RuleItem }
const comparisons = { gt: '高于', lt: '低于', gte: '不低于', lte: '不高于', eq: '等于', ne: '不等于' }

function RuleComposer({ room, rule, close }: Props & { close: () => void }) {
  const dialog = useModal()
  const time = useSmartHomeStore(s => s.timeOfDay)
  const { devices, types, scenes, envRules, envSamples, floorplan, saveRule, bootstrap } = useSmartHomeStore.getState()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const choices = Object.values(devices).filter(d => d.type_code !== 'robot').flatMap(device => {
    const specs = types.find(t => t.type_code === device.type_code)?.capabilities ?? []
    const options = specs.filter(s => s.writable).map(spec => ({ device, spec, dynamic: false }))
    if (device.type_code === 'ac' && options.length) options.push({ ...options[0], dynamic: true })
    return options
  })
  const [rows, setRows] = useState(() => rule?.actions_config.map((a, id) => ({
    id, index: choices.findIndex(c => c.device.deviceId === a.deviceId &&
      (a.calculator ? c.dynamic : !c.dynamic && c.spec.cap_key === a.capability)), initial: a,
  })) ?? [{ id: 0, index: 0, initial: {} as Record<string, unknown> }])
  const rooms = floorplan?.rooms ?? []
  const [source, setSource] = useState(room?.id ?? rule?.roomId ?? rooms[0]?.id)
  const sensors = Object.values(envSamples).filter(s => s.roomId === source)
  const first = sensors[0]?.metric ?? 'temperature'
  const makeCheck = (metric: RuleCondition['metric']): RuleCondition => ({
    metric, op: metric === 'occupancy' ? 'eq' : 'gt',
    value: sensors.find(s => s.metric === metric)?.value ?? (metric === 'occupancy' ? true : 0),
  })
  const [checks, setChecks] = useState<RuleCondition[]>(rule?.condition_config ?? (room ? [makeCheck(first)] : []))
  const change = (i: number, value: RuleCondition) => setChecks(checks.map((c, j) => j === i ? value : c))
  const title = (rule ? '编辑' : '新建') + (room ? '联动 · ' + room.name : '场景')
  const preset = rule && presetNames.includes(rule.name)
  const valid = rows.every(r => choices[r.index])
  return <dialog ref={dialog} className="island device-type-sheet layout-settings composer-sheet" data-time={time} aria-label={title} onCancel={close}>
    <header className="device-type-sheet-header flex items-center justify-between px-5 py-3">
      <h2 className="font-black">{title}</h2>
      <button className="glass-btn-secondary glass-icon-button" aria-label="关闭" onClick={close}><X size={16} /></button>
    </header>
    <form className="min-h-0 space-y-4 overflow-y-auto p-5 text-[13px]" onSubmit={async e => {
      e.preventDefault()
      const form = new FormData(e.currentTarget)
      const name = String(form.get('name')).trim()
      if (!name || (name !== rule?.name && (presetNames.includes(name) || [...scenes, ...envRules].some(r => r.name === name)))) {
        setError('名称不能为空或重复，请避开预设名称。')
        return
      }
      const values = form.getAll('value')
      const delays = form.getAll('delay')
      const commands = rows.map(({ index, initial }, i) => {
        const { device, spec, dynamic } = choices[index]
        const common = { deviceId: device.deviceId, delay_ms: Math.round(Number(delays[i]) * 1000) }
        if (dynamic) return { ...common, calculator: 'comfort_temperature', params: initial.params ?? {} }
        const value = spec.data_type === 'boolean' ? values[i] === 'true'
          : spec.data_type === 'enum' ? String(values[i]) : Number(values[i])
        return { ...common, capability: spec.cap_key, value }
      })
      setBusy(true)
      const failure = await saveRule({
        enabled: true, scope: 'room', trigger_type: room ? 'environment' : 'manual',
        source: room ? 'automation' : 'scene', ...rule,
        name, priority: Number(form.get('priority')), roomId: source ?? null,
        condition_config: checks, actions_config: commands,
      })
      setBusy(false)
      if (failure) setError(failure)
      else close()
    }}>
      <div className="grid grid-cols-[2fr_1fr] gap-2">
        <label>名称<input className="glass-field" name="name" required readOnly={preset} maxLength={120} defaultValue={rule?.name} /></label>
        <label>优先级<input className="glass-field" name="priority" type="number" required defaultValue={rule?.priority ?? 15} /></label>
      </div>
      {!room && <label className="block">感知房间<select className="glass-field" value={source} onChange={e => setSource(Number(e.target.value))}>
        {rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
      </select></label>}
      {checks.length > 0 && <p>以下条件需同时满足</p>}
      {checks.map((c, i) => <div key={i} className="glass-well rule-condition p-3">
        <select className="glass-field min-w-0" aria-label="传感器" value={c.metric} onChange={e => change(i, makeCheck(e.target.value as RuleCondition['metric']))}>
          {Object.entries(metrics).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select className="glass-field min-w-0" aria-label="比较方式" value={c.op} onChange={e => change(i,{...c,op:e.target.value as RuleCondition['op']})}>
          {Object.entries(comparisons).filter(([k]) => c.metric !== 'occupancy' || ['eq','ne'].includes(k)).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {c.metric === 'occupancy' ? <select className="glass-field min-w-0" value={String(c.value)} aria-label="人体状态" onChange={e => change(i,{...c,value:e.target.value === 'true'})}>
          <option value="true">有人</option><option value="false">无人</option>
        </select> : <input className="glass-field min-w-0" aria-label="阈值" type="number" required step="any" key={c.metric + i + checks.length} defaultValue={Number(c.value)}
          onChange={e => change(i,{...c,value:Number(e.target.value)})} />}
        <button type="button" className="glass-btn-secondary" disabled={!!room && checks.length === 1} onClick={() => setChecks(checks.filter((_,k) => k !== i))}>移除</button>
      </div>)}
      <button type="button" className="glass-btn-secondary" onClick={() => setChecks([...checks, makeCheck(first)])}>添加条件</button>
      {checks.some(c => !sensors.some(s => s.metric === c.metric)) && <p>缺少对应传感器，请先在智能布置中补齐，否则会跳过执行。</p>}
      {!valid && <p>请先布置可控制的设备，或重新选择失效动作。</p>}
      {rows.map(({index,id,initial},i) => {
        const choice = choices[index]
        return <div className="glass-well grid grid-cols-2 gap-2 p-3" key={id}>
          <label className="col-span-2">执行动作 {i+1}
            <select className="glass-field" value={index} onChange={e => setRows(rows.map(r => r.id === id ? {...r,index:Number(e.target.value),initial:{}} : r))}>
              {!choice && <option value={-1}>请选择设备</option>}
              {choices.map(({device,spec,dynamic}, k) => <option key={k} value={k}>{device.name} · {dynamic ? '智能温控' : CAP_LABELS[spec.cap_key] ?? spec.cap_key}</option>)}
            </select>
          </label>
          {choice && (choice.dynamic ? <span>按季节和温湿度计算<input name="value" type="hidden" /></span> :
            <label>设置值 <ActionValue key={index} spec={{...choice.spec, default_value:(initial.value ?? choice.spec.default_value) as CapabilitySpec['default_value']}} /></label>)}
          <label>延迟 (秒)<input className="glass-field" required name="delay" type="number" min={0} max={300} step={0.001} defaultValue={Number(initial.delay_ms ?? 0)/1000} /></label>
          {rows.length > 1 && <button type="button" className="glass-btn-secondary" onClick={() => setRows(rows.filter(r => r.id !== id))}>移除此项</button>}
        </div>
      })}
      <button type="button" className="glass-btn-secondary" onClick={() => setRows([...rows,{id:Math.max(...rows.map(r => r.id))+1,index:0,initial:{}}])}><Plus size={14} /> 添加动作</button>
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {rule && <button type="button" className="glass-btn-secondary mr-auto" data-tone="danger" disabled={busy} onClick={async () => {
          const choice = await useSmartHomeStore.getState().ask({
            title: '删除「' + rule.name + '」？',
            detail: room ? '删除后不再按这些条件自动调节设备。' : '关联的定时任务也会被删除。',
            confirm: room ? '删除联动' : '删除场景', danger: true,
          })
          if (choice !== 'confirm') return
          setBusy(true)
          try {
            await request('/api/'+(room ? 'env/rules/' : 'scenes/')+rule.id,{method:'DELETE'})
            close()
            await bootstrap()
          } catch(e) { setBusy(false); setError(String(e)) }
        }}>删除{room ? '联动' : '场景'}</button>}
        <button type="button" className="glass-btn-secondary" onClick={close}>取消</button>
        <button type="submit" className="glass-btn-primary" disabled={!valid || busy}>保存{room ? '联动' : '场景'}</button>
      </div>
    </form>
  </dialog>
}

export function NewRule({ room, rule }: Props) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" aria-label={rule ? '编辑' + rule.name : room ? '新建联动' : '新建场景'}
      className={rule ? 'glass-btn-secondary' : 'glass-btn-secondary automation-create'} onClick={() => setOpen(true)}>
      {rule ? '编辑' : <><Plus size={14} />{room ? '新建联动' : '新建场景'}</>}
    </button>
    {open && <RuleComposer room={room} rule={rule} close={() => setOpen(false)} />}
  </>
}
