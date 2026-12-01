import { useId, useMemo, useRef, useState } from 'react'
import { Clock, ShieldAlert, Sliders, Unlock } from 'lucide-react'
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { RangeSlider } from './RangeSlider'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { CapabilitySpec } from '../../types/smarthome'
import { CAP_LABELS, formatCapabilityValue } from '../../utils/labels'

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
      className="w-full rounded-sm bg-transparent font-semibold text-(--text-primary)"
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
        <label htmlFor={inputId} className="text-[13px] font-medium">{label}</label>
        <output htmlFor={inputId} className="text-xl leading-tight font-semibold tabular-nums tracking-tight">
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

export function DeviceInspector() {
  const {
    floorplan,
    role,
    draftPlan,
    mode,
    types,
    devices,
    selectedFurnitureId,
    selectedDeviceId,
    stateLogs,
    sendDeviceCommand,
    releaseManualOverride,
    updateDraftFurniture,
  } = useSmartHomeStore()

  const plan = mode === 'edit' ? draftPlan : floorplan
  const furniture = plan?.furniture.find((f) => f.id === selectedFurnitureId) ?? null
  const device = selectedDeviceId ? devices[selectedDeviceId] : null
  const deviceType = types.find((t) => t.type_code === (device?.type_code ?? furniture?.type_code)) ?? null

  const gradientId = useId()
  const canControl = role !== 'guest' || deviceType?.category === 'lighting'
  const chartData = useMemo(() => {
    const numericLogs = stateLogs.filter((l) => typeof l.value === 'number')
    if (numericLogs.length === 0) return []
    const primaryCap = numericLogs[numericLogs.length - 1].capability
    return numericLogs
      .filter((l) => l.capability === primaryCap)
      .slice(-16)
      .map((l) => ({
        time: chartTime.format(new Date(l.sampledAt)),
        value: Number(l.value),
        cap: CAP_LABELS[l.capability] ?? l.capability,
      }))
  }, [stateLogs])

  if (!device && !furniture) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-6 text-center text-[13px] text-(--text-secondary)">
        <div className="glass-medallion mb-3 grid size-10 place-items-center rounded-full">
          <Sliders className="h-4 w-4 text-(--text-secondary)" />
        </div>
        在左侧列表或户型沙盘中点选任意家具或设备，即可在此查看属性、配置驱动控制与历史曲线。
      </div>
    )
  }

  const nowIso = new Date().toISOString()
  const isOverride = Boolean(device?.manual_override_until && device.manual_override_until > nowIso)

  const renderCapabilityControl = (spec: CapabilitySpec) => {
    if (!device) return null
    const val = device.current_state[spec.cap_key]
    const label = CAP_LABELS[spec.cap_key] ?? spec.cap_key

    if (!spec.writable || !canControl) {
      return (
        <div key={spec.cap_key} className="flex items-center justify-between py-2">
          <span className="text-[13px] text-(--text-secondary)">{label}</span>
          <span className="font-mono text-[13px] font-semibold text-(--text-primary)">
            {val === undefined ? '—' : formatCapabilityValue(spec.cap_key, val, spec.unit)}
          </span>
        </div>
      )
    }

    if (spec.data_type === 'boolean') {
      const checked = val === true
      return (
        <div key={spec.cap_key} className="flex items-center justify-between py-2">
          <span className="text-[13px] font-medium text-(--text-primary)">{label}</span>
          <button
            type="button"
            onClick={() => void sendDeviceCommand(device.deviceId, spec.cap_key, !checked)}
            className="device-switch"
            data-lamp={device.type_code === 'lamp'}
            role="switch"
            aria-label={label}
            aria-checked={checked}
          >
            <span aria-hidden="true" />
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
            <span className="font-medium text-(--text-primary)">{label}</span>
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
          <span className="text-[13px] font-medium text-(--text-primary)">{label}</span>
          <div className="flex flex-wrap gap-1">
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
    <div className="flex min-h-full flex-col gap-4 p-4">
      {/* 设备头部信息 */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="truncate text-[16px] font-semibold text-(--text-primary)">
            {device?.name ?? furniture?.name}
          </h3>
          {device && (
            <span className="glass-status" data-online={device.online_status === 'online'}>
              {device.online_status === 'online' ? '在线' : '离线'}
            </span>
          )}
        </div>
        <div className="text-[11px] text-(--text-secondary)" title={device?.deviceId}>
          类型：{deviceType?.display_name ?? '家居设备'}
        </div>
        {device?.updatedAt && (
          <div className="flex items-center gap-1 text-[11px] text-(--text-secondary)">
            <Clock className="h-3 w-3" />
            最近同步：{new Date(device.updatedAt).toLocaleTimeString('zh-CN')}
          </div>
        )}
      </div>

      {/* 手动接管状态提醒 */}
      {device && isOverride && (
        <div className="override-banner">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0 text-(--warning)" />
            <span>手动接管中，自动规则暂时让位</span>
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

      {/* 配置驱动动态控件区（核心亮点：零硬编码） */}
      {device && deviceType && deviceType.capabilities.length > 0 && (
        <div className="space-y-1">
          {deviceType.capabilities.map(renderCapabilityControl)}
        </div>
      )}

      {/* 空间几何信息（编辑模式可直接微调坐标） */}
      {furniture && (
        <div className="space-y-2">
          <div className="text-[12px] font-medium text-(--text-secondary)">平面图世界坐标 (cm)</div>
          <div className="grid grid-cols-3 gap-2 font-mono text-[12px]">
            <div className="glass-well min-w-0 p-2">
              <div className="text-[10px] text-(--text-secondary)">X</div>
              {mode === 'edit' ? (
                <NumberField
                  key={furniture.id}
                  label="X 坐标"
                  value={furniture.x_cm}
                  min={0}
                  max={plan?.width_cm}
                  onCommit={(x_cm) => updateDraftFurniture(furniture.id, { x_cm })}
                />
              ) : (
                <div className="font-semibold text-(--text-primary)">{Math.round(furniture.x_cm)}</div>
              )}
            </div>
            <div className="glass-well min-w-0 p-2">
              <div className="text-[10px] text-(--text-secondary)">Y</div>
              {mode === 'edit' ? (
                <NumberField
                  key={furniture.id}
                  label="Y 坐标"
                  value={furniture.y_cm}
                  min={0}
                  max={plan?.height_cm}
                  onCommit={(y_cm) => updateDraftFurniture(furniture.id, { y_cm })}
                />
              ) : (
                <div className="font-semibold text-(--text-primary)">{Math.round(furniture.y_cm)}</div>
              )}
            </div>
            <div className="glass-well min-w-0 p-2">
              <div className="text-[10px] text-(--text-secondary)">旋转角</div>
              <div className="font-semibold text-(--text-primary)">{furniture.rot_deg}°</div>
            </div>
          </div>
        </div>
      )}

      {device && (
        <section className="glass-card mt-auto space-y-2 p-3" aria-label="状态历史">
          <h4 className="text-xs font-medium text-(--text-secondary)">
            {chartData.length > 0 ? chartData[0].cap + '趋势' : '状态历史'}
          </h4>
          {chartData.length > 0 ? (
            <div className="h-28 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 6, right: 4, left: 4, bottom: 3 }}>
                  <defs>
                    <linearGradient id={gradientId} x1="0" x2="0" y1="0%" y2="100%">
                      <stop offset="0%" stopColor="var(--accent-primary)" stopOpacity={0.29} />
                      <stop offset="100%" stopColor="var(--accent-primary)" stopOpacity={0.015} />
                    </linearGradient>
                  </defs>
                  <XAxis dataKey="time" hide />
                  <YAxis hide domain={['auto', 'auto']} />
                  <Tooltip
                    cursor={{ stroke: 'var(--glass-chart-guide)' }}
                    contentStyle={{
                      background: 'var(--glass-lens-fill)', color: 'var(--text-primary)',
                      borderRadius: 12, border: '1px solid var(--glass-lens-rim)',
                      boxShadow: 'var(--glass-lens-shadow)', backdropFilter: 'var(--glass-lens-filter)', fontSize: 12,
                    }}
                    itemStyle={{ color: 'var(--text-primary)' }}
                    isAnimationActive={false}
                  />
                  <Area
                    type="monotone"
                    dataKey="value"
                    name={chartData[0].cap}
                    stroke="var(--accent-primary)"
                    strokeWidth={2}
                    fill={`url(#${gradientId})`}
                    dot={chartData.length === 1}
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          ) : <p className="text-[11px] text-(--text-secondary)">设备产生数值记录后显示曲线</p>}
        </section>
      )}
    </div>
  )
}
