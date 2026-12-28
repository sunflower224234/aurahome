import { useRef, useState, type FormEvent } from 'react'
import { useModal } from '../../utils/useModal'
import { Plus, Trash2, X } from 'lucide-react'
import { ModelPreview } from './ModelPreview'
import { symbols } from './symbols'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { CapabilityDataType, CapabilitySpec } from '../../types/smarthome'

interface Props {
  onClose: () => void
}

interface CapabilityRow {
  id: number
  capKey: string
  dataType: CapabilityDataType
  min: string
  max: string
  step: string
  unit: string
  enumValues: string
  defaultValue: string
}

const EMPTY_ROW = { capKey: '', min: '', max: '', step: '', unit: '', enumValues: '', defaultValue: '' }
const INITIAL_ROWS: CapabilityRow[] = [
  { ...EMPTY_ROW, id: 1, capKey: 'power', dataType: 'boolean', defaultValue: 'false' },
  { ...EMPTY_ROW, id: 2, capKey: 'target_humidity', dataType: 'integer', min: '30', max: '80', step: '1', unit: '%RH', defaultValue: '50' },
  { ...EMPTY_ROW, id: 3, capKey: 'mode', dataType: 'enum', enumValues: 'auto, sleep', defaultValue: 'auto' },
]
const DATA_TYPES: Record<CapabilityDataType, string> = {
  boolean: '开关',
  integer: '整数',
  number: '数值',
  enum: '选项',
}
const NUMBER_FIELDS = [
  ['min', '下限'],
  ['max', '上限'],
  ['step', '步长'],
] as const

const fieldClass = 'glass-field w-full px-2 py-1 text-[13px]'

function enumOptions(text: string) {
  return text.split(/[,，]/).map((value) => value.trim()).filter(Boolean)
}

function readCapability(row: CapabilityRow): CapabilitySpec | string {
  const cap_key = row.capKey.trim()
  if (!cap_key) return '请填写功能标识'
  const base = { cap_key, data_type: row.dataType, writable: true, unit: null }

  if (row.dataType === 'boolean') {
    return { ...base, range_or_enum: null, default_value: row.defaultValue === 'true' }
  }
  if (row.dataType === 'enum') {
    const options = enumOptions(row.enumValues)
    const value = row.defaultValue.trim()
    if (new Set(options).size !== options.length) return '选项不能重复'
    if (!options.includes(value)) return '请选择默认值'
    return { ...base, range_or_enum: options, default_value: value }
  }

  const value = Number(row.defaultValue)
  const unit = row.unit.trim() || null
  const min = Number(row.min)
  const max = Number(row.max)
  const step = row.step === '' ? null : Number(row.step)
  const numericValues = step === null ? [min, max, value] : [min, max, value, step]
  if (row.defaultValue === '' || !numericValues.every(Number.isFinite)) return '请输入有效的数值。'
  if (row.dataType === 'integer' && !numericValues.every(Number.isInteger)) return '范围、步长和默认值须为整数。'

  if (row.min === '' && row.max === '' && step === null) {
    return { ...base, range_or_enum: null, default_value: value, unit }
  }
  if (row.min === '' || row.max === '' || min > max || value < min || value > max) {
    return '请填写有效的上下限，默认值须在范围内。'
  }
  if (step !== null) {
    const steps = (value - min) / step
    if (step <= 0 || Math.abs(steps - Math.round(steps)) > 1e-7) return '步长须大于零，默认值须与下限对齐。'
  }
  return { ...base, range_or_enum: { min, max, step }, default_value: value, unit }
}

export function AddDeviceTypeModal({ onClose }: Props) {
  const registerDeviceType = useSmartHomeStore((s) => s.registerDeviceType)
  const timeOfDay = useSmartHomeStore((s) => s.timeOfDay)
  const [rows, setRows] = useState(INITIAL_ROWS)
  const [preview, setPreview] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const nextId = useRef(INITIAL_ROWS.length + 1)
  const dialogRef = useModal()

  const editRow = (id: number, patch: Partial<CapabilityRow>) => {
    setRows((current) => current.map((row) => row.id === id ? { ...row, ...patch } : row))
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const type_code = String(form.get('type_code')).trim()
    const display_name = String(form.get('display_name')).trim()
    const default_w_cm = Number(form.get('default_w_cm'))
    const default_h_cm = Number(form.get('default_h_cm'))
    if (!type_code || !display_name || !Number.isFinite(default_w_cm) || !Number.isFinite(default_h_cm) || default_w_cm <= 0 || default_h_cm <= 0) {
      setError('请填写编码和名称，宽度和进深须大于零。')
      return
    }

    const capabilities: CapabilitySpec[] = []
    for (const [index, row] of rows.entries()) {
      const spec = readCapability(row)
      if (typeof spec === 'string') {
        setError(`第 ${index + 1} 项功能 · ${spec}`)
        return
      }
      if (capabilities.some((capability) => capability.cap_key === spec.cap_key)) {
        setError(`第 ${index + 1} 项功能的标识重复`)
        return
      }
      capabilities.push(spec)
    }

    setError('')
    setSubmitting(true)
    try {
      await registerDeviceType({
        type_code,
        display_name,
        category: String(form.get('category')),
        icon_url: String(form.get('icon') || '') || null,
        model_url: String(form.get('model_url')).trim() || null,
        default_w_cm,
        default_h_cm,
        capabilities,
      })
      onClose()
    } catch {
      setError('保存失败，请检查设备配置。')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <dialog ref={dialogRef} data-time={timeOfDay} aria-modal="true" aria-labelledby="add-device-type-title" className="island device-type-sheet"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => { event.preventDefault(); if (!submitting) onClose() }}>
        <div className="device-type-sheet-header flex items-center justify-between gap-3 px-5 py-4">
          <h2 id="add-device-type-title" className="text-[20px] font-semibold text-(--text-primary)">新增设备类型</h2>
          <button type="button" aria-label="关闭弹窗" onClick={onClose} disabled={submitting} className="glass-btn-secondary glass-icon-button">
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="device-type-form flex min-h-0 flex-col">
          <div className="space-y-4 overflow-y-auto px-5 py-4">
            <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
              <label>
                <span>类型编码</span>
                <input name="type_code" defaultValue="humidifier" maxLength={64} required className={fieldClass} />
              </label>
              <label>
                <span>设备名称</span>
                <input name="display_name" defaultValue="智能加湿器" maxLength={120} required className={fieldClass} />
              </label>
              <label>
                <span>分类</span>
                <input name="category" required maxLength={64} list="category-options" defaultValue="appliance" className={fieldClass} />
                <datalist id="category-options">
                  <option value="appliance">家电</option>
                  <option value="furniture">家具</option>
                  <option value="lighting">灯具</option>
                  <option value="sensor">传感器</option>
                </datalist>
              </label>
              <label className="col-span-full space-y-1">
                <span>图标</span><select name="icon" className={fieldClass}><option value="">默认</option>{symbols.map(s=><option key={s}>{s}</option>)}</select>
              </label>
              <label>
                <span>宽度 (cm)</span>
                <input name="default_w_cm" type="number" min="0" step="any" defaultValue={40} required className={fieldClass} />
              </label>
              <label>
                <span>进深 (cm)</span>
                <input name="default_h_cm" type="number" min="0" step="any" defaultValue={40} required className={fieldClass} />
              </label>
              <label>
                <span>3D 模型（选填）</span>
                <input name="model_url" maxLength={512} placeholder="/models/chair.glb" className={fieldClass} />
              </label>
              <button type="button" className="glass-btn-secondary" onClick={e=>{
                const path=String(new FormData(e.currentTarget.form!).get('model_url')??'').trim()
                if (!/^(?:\/models\/|https:\/\/).+\.gl(?:b|tf)$/.test(path) || path.includes('..')) {
                  setError('请填写 /models/ 下或 HTTPS 的 .glb 或 .gltf 模型地址')
                  return
                }
                setError('')
                setPreview(path)
              }}>预览模型</button>
              <ModelPreview key={preview} url={preview} />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-[13px] font-semibold">设备功能</h3>
                <button
                  type="button"
                  onClick={() => {
                    const id = nextId.current++
                    setRows((current) => [...current, { ...EMPTY_ROW, id, dataType: 'boolean', defaultValue: 'false' }])
                  }}
                  className="glass-btn-secondary"
                >
                  <Plus className="h-3.5 w-3.5" /> 添加功能
                </button>
              </div>
              {rows.map((row, index) => (
                <fieldset key={row.id} className="capability-fields min-w-0 space-y-2 text-xs">
                  <div className="capability-main">
                    <label>
                      <span>功能标识</span>
                      <input value={row.capKey} maxLength={64} required placeholder="如 power" onChange={(e) => editRow(row.id, { capKey: e.target.value })} className={fieldClass} />
                    </label>
                    <label>
                      <span>类型</span>
                      <select
                        value={row.dataType}
                        onChange={(e) => {
                          const dataType = e.target.value as CapabilityDataType
                          editRow(row.id, { dataType, defaultValue: dataType === 'boolean' ? 'false' : '' })
                        }}
                        className={fieldClass}
                      >
                        {Object.entries(DATA_TYPES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </label>
                    <div className="capability-default">
                      {row.dataType === 'boolean' ? (
                        <div className="flex items-center justify-between gap-2 sm:block">
                          <span>默认值</span>
                          <div role="group" aria-label="默认值" className="segments sm:mt-1">
                            {['false', 'true'].map((v) => (
                              <button type="button" key={v} className="flex-1" aria-pressed={row.defaultValue === v}
                                onClick={() => editRow(row.id, { defaultValue: v })}>{v === 'true' ? '开' : '关'}</button>
                            ))}
                          </div>
                        </div>
                      ) : row.dataType === 'enum' ? (
                        <label>默认值
                          <select required className={fieldClass} value={row.defaultValue}
                            onChange={(event) => editRow(row.id, { defaultValue: event.target.value })}>
                            <option value="" disabled>请选择</option>
                            {[...new Set(enumOptions(row.enumValues))].map((value) =>
                              <option key={value} value={value}>{value}</option>)}
                          </select>
                        </label>
                      ) : (
                        <label>默认值
                          <input type="number" step={row.dataType === 'integer' ? 1 : 'any'} required
                            value={row.defaultValue} onChange={(e) => editRow(row.id, { defaultValue: e.target.value })}
                            className={fieldClass} />
                        </label>
                      )}
                    </div>
                    <button type="button" aria-label={`删除第 ${index + 1} 项功能`} title="删除功能"
                      onClick={() => setRows((current) => current.filter((item) => item.id !== row.id))}
                      className="remove-row">
                      <Trash2 size={15} aria-hidden="true" />
                    </button>
                  </div>

                  {row.dataType === 'enum' ? (
                    <label>选项（逗号分隔）
                      <input value={row.enumValues} onChange={(e) => {
                        const enumValues = e.target.value
                        const options = enumOptions(enumValues)
                        editRow(row.id, { enumValues, defaultValue: options.includes(row.defaultValue) ? row.defaultValue : '' })
                      }} required className={fieldClass} />
                    </label>
                  ) : row.dataType !== 'boolean' && (
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {NUMBER_FIELDS.map(([key, label]) => (
                        <label key={key}>
                          <span>{label}</span>
                          <input
                            type="number"
                            step={row.dataType === 'integer' ? 1 : 'any'}
                            value={row[key]}
                            onChange={(e) => editRow(row.id, { [key]: e.target.value })}
                            className={fieldClass}
                          />
                        </label>
                      ))}
                      <label>
                        <span>单位</span>
                        <input value={row.unit} maxLength={24} onChange={(e) => editRow(row.id, { unit: e.target.value })} className={fieldClass} />
                      </label>
                    </div>
                  )}
                </fieldset>
              ))}
            </div>
          </div>

          <div className="device-type-sheet-footer flex flex-wrap items-center justify-end gap-2 px-5 py-4">
            {error && <p role="alert" className="mr-auto basis-full text-xs text-(--danger) sm:basis-auto">{error}</p>}
            <button type="button" onClick={onClose} disabled={submitting} className="glass-btn-secondary">
              取消
            </button>
            <button type="submit" disabled={submitting} className="glass-btn-primary">
              {submitting ? '保存中…' : '保存类型'}
            </button>
          </div>
        </form>
    </dialog>
  )
}
