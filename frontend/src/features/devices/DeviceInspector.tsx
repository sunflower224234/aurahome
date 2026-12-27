import { request } from '../../api/client'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Clock, ShieldAlert, Sliders, Unlock } from 'lucide-react'
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { RangeSlider } from './RangeSlider'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { CapabilitySpec } from '../../types/smarthome'
import { CAP_LABELS, formatCapabilityValue } from '../../utils/labels'
import { useNow } from '../../utils/useNow'

const chartTime = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

function NumberField({
  label, value, min, max, step = 'any', onCommit,
}: {
  label: string
  value: number
  min?: number
  max?: number
  step?: number | 'any'
  onCommit: (value: number) => void
}) {
  const [input, setInput] = useState<string | null>(null)
  return (
    <input
      aria-label={label}
      type="number"
      min={min}
      max={max}
      step={step}
      value={input ?? value}
      onChange={(e) => setInput(e.currentTarget.value)}
      onBlur={(e) => {
        const { valueAsNumber, validity } = e.currentTarget
        if (input !== null && validity.valid && Number.isFinite(valueAsNumber) && valueAsNumber !== value) {
          onCommit(valueAsNumber)
        }
        setInput(null)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
      className="w-full bg-transparent font-semibold text-(--text-primary) outline-none"
    />
  )
}

function CapabilityRange({ label, spec, value, min, max, step, disabled, onCommit }: {
  label: string
  spec: CapabilitySpec
  value: number
  min: number
  max: number
  step: number | 'any'
  disabled: boolean
  onCommit: (value: number) => void
}) {
  const inputId = useId()
  const dragging = useRef(false)
  const [draft, setDraft] = useState<number | null>(null)
  const shown = draft ?? value

  return (
    <div className="space-y-1 py-2">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={inputId} className="text-[13px] font-medium text-(--text-secondary)">{label}</label>
        <output htmlFor={inputId} className="p3-metric-readout">
          {formatCapabilityValue(spec.cap_key, shown, spec.unit)}
        </output>
      </div>
      <RangeSlider
        id={inputId}
        min={min}
        max={max}
        step={step}
        value={shown}
        disabled={disabled}
        aria-valuetext={formatCapabilityValue(spec.cap_key, shown, spec.unit)}
        onPointerDown={(event) => {
          dragging.current = true
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerUp={(event) => {
          dragging.current = false
          const selected = event.currentTarget.valueAsNumber
          if (selected !== value) onCommit(selected)
          setDraft(null)
        }}
        onLostPointerCapture={() => {
          dragging.current = false
          setDraft(null)
        }}
        onChange={(event) => {
          const selected = event.currentTarget.valueAsNumber
          if (dragging.current) setDraft(selected)
          else onCommit(selected)
        }}
      />
    </div>
  )
}

function OverrideRemaining({ until }: { until: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 10000)
    return () => window.clearInterval(timer)
  }, [])
  return <span>手动接管 · {Math.max(1, Math.ceil((Date.parse(until) - now) / 60000))} 分钟</span>
}

export function DeviceInspector() {
  const floorplan = useSmartHomeStore((s) => s.floorplan)
  const role = useSmartHomeStore((s) => s.role)
  const draftPlan = useSmartHomeStore((s) => s.draftPlan)
  const mode = useSmartHomeStore((s) => s.mode)
  const types = useSmartHomeStore((s) => s.types)
  const devices = useSmartHomeStore((s) => s.devices)
  const selectedFurnitureId = useSmartHomeStore((s) => s.selectedFurnitureId)
  const selectedDeviceId = useSmartHomeStore((s) => s.selectedDeviceId)
  const stateLogs = useSmartHomeStore((s) => s.stateLogs)
  const { sendDeviceCommand, releaseManualOverride, updateDraftFurniture } = useSmartHomeStore.getState()

  const plan = mode === 'edit' ? draftPlan : floorplan
  const furniture = plan?.furniture.find((f) => f.id === selectedFurnitureId) ?? null
  const device = selectedDeviceId ? devices[selectedDeviceId] : null
  const deviceType = types.find((t) => t.type_code === (device?.type_code ?? furniture?.type_code)) ?? null

  const gradientId = useId()
  const now = useNow(devices)
  const canControl = role !== 'guest' || deviceType?.category === 'lighting'
  const [metric, setMetric] = useState('')
  const metrics = [...new Set(stateLogs.filter((l) => typeof l.value === 'number').map((l) => l.capability))]
  const chartData = useMemo(() => {
    const numericLogs = stateLogs.filter((l) => typeof l.value === 'number')
    if (numericLogs.length === 0) return []
    const primaryCap = numericLogs.some((l) => l.capability === metric) ? metric : numericLogs[numericLogs.length - 1].capability
    return numericLogs
      .filter((l) => l.capability === primaryCap)
      .slice(-16)
      .map((l) => ({
        time: chartTime.format(new Date(l.sampledAt)),
        value: Number(l.value),
        cap: CAP_LABELS[l.capability] ?? l.capability,
      }))
  }, [stateLogs, metric])

  if (!device && !furniture) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2.5 p-6 text-center text-[13px] font-semibold text-(--text-secondary)">
        <div className="glass-medallion grid size-11 place-items-center">
          <Sliders className="h-4 w-4 text-(--accent-primary)" />
        </div>
        {mode === 'edit' ? <>
          <strong className="text-(--accent-primary)">{plan?.smartSetup ? '全屋感知与联动待保存' : '开始布置新家'}</strong>
          <div className="space-y-2 text-left text-xs leading-relaxed">
            <p>1 · 在 2D 蓝图中画墙，再点墙段开门洞。</p>
            <p>2 · 在下方选择目标房间，拖入家具或使用智能布置。</p>
            <p>3 · 选中物品调整位置，保存后即可控制设备。</p>
          </div>
        </> : <span>选择设备或家具查看详情</span>}
      </div>
    )
  }

  const isOverride = Boolean(device?.manual_override_until && Date.parse(device.manual_override_until) > now)

  const renderCapabilityControl = (spec: CapabilitySpec) => {
    if (!device) return null
    const val = device.current_state[spec.cap_key]
    const label = CAP_LABELS[spec.cap_key] ?? spec.cap_key

    if (!spec.writable || !canControl) {
      return (
        <div key={spec.cap_key} className="flex items-center justify-between py-2">
          <span className="text-[13px] text-(--text-secondary)">{label}</span>
          <span className="text-[13px] font-bold tabular-nums text-(--text-primary)">
            {val === undefined ? '—' : formatCapabilityValue(spec.cap_key, val, spec.unit)}
          </span>
        </div>
      )
    }

    if (spec.data_type === 'boolean') {
      const checked = val === true
      return (
        <div key={spec.cap_key} className="flex items-center justify-between py-2">
          <span className="text-[13px] font-semibold text-(--text-primary)">{label}</span>
          <button
            type="button"
            onClick={() => void sendDeviceCommand(device.deviceId, spec.cap_key, !checked)}
            className="device-switch"
            data-lamp={device.type_code === 'lamp'}
            role="switch"
            aria-label={label}
            aria-checked={checked}
          >
            <i className="device-switch-thumb" aria-hidden="true" />
            <span className="device-switch-on" aria-hidden="true">ON</span>
            <span className="device-switch-off" aria-hidden="true">OFF</span>
          </button>
        </div>
      )
    }

    if (spec.data_type === 'integer' || spec.data_type === 'number') {
      const range = Array.isArray(spec.range_or_enum) ? null : spec.range_or_enum
      const numVal = typeof val === 'number' ? val : Number(spec.default_value)
      const setValue = (value: number) => void sendDeviceCommand(device.deviceId, spec.cap_key, value)
      const step = range?.step ?? (spec.data_type === 'integer' ? 1 : 'any')
      if (!range) {
        return (
          <div key={spec.cap_key} className="flex items-center justify-between gap-3 py-2 text-[13px]">
            <span className="font-semibold text-(--text-primary)">{label}</span>
            <div className="glass-well flex w-28 items-center gap-1 px-2 py-1">
              <NumberField key={device.deviceId} label={label} value={numVal} step={step} onCommit={setValue} />
              {spec.unit && <span className="text-(--text-secondary)">{spec.unit}</span>}
            </div>
          </div>
        )
      }
      return (
        <CapabilityRange
          key={device.deviceId + ':' + spec.cap_key}
          label={label}
          spec={spec}
          value={numVal}
          min={range.min}
          max={range.max}
          step={step}
          disabled={range.max === range.min}
          onCommit={setValue}
        />
      )
    }

    if (spec.data_type === 'enum' && Array.isArray(spec.range_or_enum)) {
      return (
        <div key={spec.cap_key} className="space-y-2 py-2">
          <span className="text-[13px] font-semibold text-(--text-primary)">{label}</span>
          <div className="flex flex-wrap gap-1.5">
            {spec.range_or_enum.map((opt) => (
              <button
                key={opt}
                type="button"
                aria-pressed={val === opt}
                onClick={() => void sendDeviceCommand(device.deviceId, spec.cap_key, opt)}
                className="glass-choice"
              >
                {formatCapabilityValue(spec.cap_key, opt)}
              </button>
            ))}
          </div>
        </div>
      )
    }

    return null
  }

  return (
    <div key={device?.deviceId ?? furniture?.id ?? 'none'} className="p3-cascade-root flex min-h-full flex-col gap-4 p-4">
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="truncate text-[17px] font-bold tracking-tight text-(--text-primary)">
            {mode === 'edit' && furniture ? (
              <input key={furniture.name} className="glass-field w-full px-2 py-1 text-sm" aria-label="物品名称"
                maxLength={100} defaultValue={furniture.name} onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }} onBlur={(e) => {
                  const name = e.currentTarget.value.trim()
                  if (name) useSmartHomeStore.getState().renameItem(furniture.id, name)
                  else e.currentTarget.value = furniture.name
                }} />
            ) : device?.name ?? furniture?.name}
          </h3>
          {device && (
            <span className="glass-status" data-online={device.online_status === 'online'}>
              {device.online_status === 'online' ? '在线' : '离线'}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 text-[11px] text-(--text-secondary)" title={device?.deviceId}>
          {furniture && furniture.id < 0 && <span>待保存</span>}
          <span>{deviceType?.display_name ?? '家具'}</span>
          {device?.updatedAt && (
            <>
              <span>·</span>
              <span className="inline-flex items-center gap-1 tabular-nums">
                <Clock className="h-3 w-3" />
                {new Date(device.updatedAt).toLocaleTimeString('zh-CN')}
              </span>
            </>
          )}
        </div>
      </div>

      {device && !device.furnitureId && !plan?.furniture.some((f) => f.deviceId === device.deviceId) && role === 'admin' && (
        <button type="button" className="glass-btn-secondary" onClick={() => {
          const store = useSmartHomeStore.getState()
          if (mode !== 'edit') store.setMode('edit')
          if (useSmartHomeStore.getState().mode === 'edit') store.restoreDevice(device)
        }}>放回原房间</button>
      )}

      {device && mode !== 'edit' && role === 'admin' && device.type_code !== 'robot' && (
        <div className="flex flex-wrap gap-2">
          {!device.furnitureId && <select className="glass-field" value={device.roomId ?? ''} aria-label="调整所属房间" onChange={async e => {
            const store = useSmartHomeStore.getState()
            try {
              await request('/api/devices/' + encodeURIComponent(device.deviceId), {method:'PUT',
                body:JSON.stringify({name:device.name,roomId:Number(e.target.value),fault:device.fault ?? null})})
              await store.bootstrap()
            } catch(e) { store.pushToast('error', String(e)) }
          }}>{plan?.rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select>}
          <button type="button" className="glass-btn-secondary" onClick={async () => {
            const store = useSmartHomeStore.getState()
            if (store.dirty) return store.pushToast('info','请先保存户型')
            const refs = [...store.scenes, ...store.envRules].filter(r => r.actions_config.some(a => a.deviceId === device.deviceId))
            if (refs.length) return window.alert('请先编辑或删除以下规则中的设备动作，停用仍保留引用。\n' + refs.map(r => r.name).join('、'))
            if (!window.confirm('永久删除「'+device.name+'」和设备历史？已放置的家具将保留。')) return
            try {
              await request('/api/devices/'+encodeURIComponent(device.deviceId),{method:'DELETE'})
              await store.bootstrap()
              store.pushToast('success','设备已删除')
            } catch(e) { store.pushToast('error',String(e)) }
          }}>彻底删除设备</button>
        </div>
      )}

      {device && isOverride && (
        <div className="override-banner">
          <div className="flex items-center gap-1.5 font-semibold">
            <ShieldAlert className="h-4 w-4 shrink-0 text-(--warning)" />
            <OverrideRemaining until={device.manual_override_until!} />
          </div>
          <button
            type="button"
            disabled={!canControl}
            onClick={() => void releaseManualOverride(device.deviceId)}
            className="glass-btn-secondary"
          >
            <Unlock className="h-3 w-3" /> 恢复自动
          </button>
        </div>
      )}

      {device && deviceType && deviceType.capabilities.length > 0 && (
        <div className="space-y-1">
          {deviceType.capabilities.map(renderCapabilityControl)}
        </div>
      )}

      {furniture && (
        <details className="glass-disclosure" open={mode === 'edit'}>
          <summary>位置与朝向</summary>
          <div className="grid grid-cols-3 gap-2 text-[12px] tabular-nums">
            <div className="glass-well min-w-0 p-2">
              <div className="text-[10px] text-(--text-secondary)">X (cm)</div>
              {mode === 'edit' && furniture.type_code !== 'robot' ? (
                <NumberField
                  key={furniture.id}
                  label="X"
                  value={furniture.x_cm}
                  min={0}
                  max={plan?.width_cm}
                  onCommit={(x_cm) => updateDraftFurniture(furniture.id, { x_cm })}
                />
              ) : (
                <div className="font-bold text-(--text-primary)">{Math.round(furniture.x_cm)}</div>
              )}
            </div>
            <div className="glass-well min-w-0 p-2">
              <div className="text-[10px] text-(--text-secondary)">Y (cm)</div>
              {mode === 'edit' && furniture.type_code !== 'robot' ? (
                <NumberField
                  key={furniture.id}
                  label="Y"
                  value={furniture.y_cm}
                  min={0}
                  max={plan?.height_cm}
                  onCommit={(y_cm) => updateDraftFurniture(furniture.id, { y_cm })}
                />
              ) : (
                <div className="font-bold text-(--text-primary)">{Math.round(furniture.y_cm)}</div>
              )}
            </div>
            <div className="glass-well min-w-0 p-2">
              <div className="text-[10px] text-(--text-secondary)">朝向</div>
              <div className="font-bold text-(--text-primary)">{furniture.rot_deg}°</div>
            </div>
          </div>
        </details>
      )}

      {furniture && deviceType?.category === 'furniture' && (
        <div className="glass-well space-y-2 p-3 text-xs">
          <div className="p3-section-title">家具尺寸</div>
          <div className="grid grid-cols-2 gap-3">
            {(['w_cm', 'h_cm'] as const).map((key) => {
              const label = key === 'w_cm' ? '家具宽度' : '家具进深'
              return <div key={key} className="glass-card p-2">
                <span className="text-(--text-secondary)">{label} (cm)</span>
                {mode === 'edit' ? <NumberField label={label} value={furniture[key]} min={1}
                  onCommit={(value) => updateDraftFurniture(furniture.id, { [key]: value })} />
                  : <div className="font-bold">{furniture[key]}</div>}
              </div>
            })}
          </div>
          <p>{furniture.blocks_robot ? '清扫时机器人会绕开此家具。' : '此物品不占用清扫路径。'}</p>
        </div>
      )}

      {device && <details className="glass-well p-3 text-xs">
        <summary className="cursor-pointer">最近状态记录 · {stateLogs.length}</summary>
        {!stateLogs.length && <p>操作设备后会显示记录</p>}
        {[...stateLogs].reverse().map((l,i) => <div key={i} className="mt-2 flex flex-wrap justify-between gap-1">
          <span>{new Date(l.sampledAt).toLocaleString('zh-CN')}</span>
          <span>{CAP_LABELS[l.capability] ?? l.capability} · {formatCapabilityValue(l.capability,l.value)}</span>
          <span>{{user:'手动',scene:'场景',automation:'自动联动',safety:'安全保护',sample:'采样'}[l.source ?? 'sample']}</span>
        </div>)}
      </details>}
      {device && chartData.length > 0 && (
        <section className="glass-card mt-auto space-y-2 p-3" aria-label="趋势">
          {metrics.length > 1 ? (
            <select className="glass-field w-full px-2 py-1 text-xs" aria-label="历史指标"
              value={metrics.includes(metric) ? metric : metrics.at(-1)} onChange={(e) => setMetric(e.target.value)}>
              {metrics.map((m) => <option key={m} value={m}>{CAP_LABELS[m] ?? m}</option>)}
            </select>
          ) : <h4 className="p3-section-title">{chartData[0].cap}</h4>}
          <div className="h-28 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 6, right: 4, left: 4, bottom: 3 }}>
                <defs>
                  <linearGradient id={gradientId} x1="0" x2="0" y1="0%" y2="100%">
                    <stop offset="0%" stopColor="var(--p3-accent)" stopOpacity={0.36} />
                    <stop offset="100%" stopColor="var(--p3-accent)" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="time" hide />
                <YAxis hide domain={['auto', 'auto']} />
                <Tooltip
                  cursor={{ stroke: 'var(--p3-accent)', strokeOpacity: 0.45 }}
                  contentStyle={{
                    background: 'var(--p3-surface-solid)',
                    color: 'var(--text-primary)',
                    borderRadius: 6,
                    border: '1px solid var(--p3-accent)',
                    fontSize: 12,
                  }}
                  itemStyle={{ color: 'var(--text-primary)' }}
                  isAnimationActive={false}
                />
                <Area
                  type="monotone"
                  dataKey="value"
                  name={chartData[0].cap}
                  stroke="var(--p3-accent)"
                  strokeWidth={2.2}
                  fill={`url(#${gradientId})`}
                  dot={chartData.length === 1}
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}
    </div>
  )
}
