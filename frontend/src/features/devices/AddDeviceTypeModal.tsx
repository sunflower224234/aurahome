import { ModelPreview } from './ModelPreview'
import { symbols } from './symbols'
import { useRef, useState } from 'react'
import { useEffect, type FormEvent } from 'react'
import { Plus, X } from 'lucide-react'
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
  ['defaultValue', '默认值'],
] as const

const fieldClass = 'glass-field w-full px-3 py-2 text-[13px]'

function readCapability(row: CapabilityRow): CapabilitySpec | string {
  const cap_key = row.capKey.trim()
  if (!cap_key) return '请输入能力键。'
  const base = { cap_key, data_type: row.dataType, writable: true, unit: null }

  if (row.dataType === 'boolean') {
    return { ...base, range_or_enum: null, default_value: row.defaultValue === 'true' }
  }
  if (row.dataType === 'enum') {
    const options = row.enumValues.split(/[,，]/).map((value) => value.trim()).filter(Boolean)
    const value = row.defaultValue.trim()
    if (new Set(options).size !== options.length || !options.includes(value)) {
      return '每个选项只能写一次，默认值须从这些选项里选。'
    }
    return { ...base, range_or_enum: options, default_value: value }
  }

  const value = Number(row.defaultValue)
  const unit = row.unit.trim() || null
  const min = Number(row.min)
  const max = Number(row.max)
  const step = row.step === '' ? null : Number(row.step)
  const numericValues = step === null ? [min, max, value] : [min, max, value, step]
  if (row.defaultValue === '' || !numericValues.every(Number.isFinite)) return '请输入有效的数值。'
  if (row.dataType === 'integer' && !numericValues.every(Number.isInteger)) return '整数能力的上下限、步长和默认值须为整数。'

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
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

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
      setError('请填写类型编码和显示名称，家具宽高须大于零。')
      return
    }

    const capabilities: CapabilitySpec[] = []
    for (const [index, row] of rows.entries()) {
      const spec = readCapability(row)
      if (typeof spec === 'string') {
        setError(`第 ${index + 1} 条能力：${spec}`)
        return
      }
      if (capabilities.some((capability) => capability.cap_key === spec.cap_key)) {
        setError(`第 ${index + 1} 条能力：能力键不能重复。`)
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
      setError('注册失败，请查看提示后重试。')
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

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-col">
          <div className="space-y-4 overflow-y-auto px-5 py-4">
            <div className="grid grid-cols-2 gap-3 text-[12px]">
              <label className="space-y-1">
                <span>类型编码</span>
                <input name="type_code" defaultValue="humidifier" maxLength={64} required className={fieldClass} />
              </label>
              <label className="space-y-1">
                <span>设备名称</span>
                <input name="display_name" defaultValue="智能加湿器" maxLength={120} required className={fieldClass} />
              </label>
              <label className="space-y-1">
                <span>默认宽度（cm）</span>
                <input name="default_w_cm" type="number" min="0" step="any" defaultValue={40} required className={fieldClass} />
              </label>
              <label className="space-y-1">
                <span>默认进深（cm）</span>
                <input name="default_h_cm" type="number" min="0" step="any" defaultValue={40} required className={fieldClass} />
              </label>
              <label className="space-y-1">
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
              <label className="col-span-full space-y-1">
                <span>3D 模型地址（选填）</span>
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
                <fieldset key={row.id} className="glass-well min-w-0 space-y-2 p-3 text-[12px]">
                  <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
                    <label className="space-y-1">
                      <span>能力键</span>
                      <input value={row.capKey} maxLength={64} required placeholder="例如 target_humidity" onChange={(e) => editRow(row.id, { capKey: e.target.value })} className={fieldClass} />
                    </label>
                    <label className="space-y-1">
                      <span>数据类型</span>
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
                    <button
                      type="button"
                      aria-label={`删除第 ${index + 1} 条能力`}
                      onClick={() => setRows((current) => current.filter((item) => item.id !== row.id))}
                      className="glass-btn-secondary glass-icon-button"
                      data-tone="danger"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  {row.dataType === 'boolean' ? (
                    <label className="block space-y-1">
                      <span>默认值</span>
                      <select value={row.defaultValue} onChange={(e) => editRow(row.id, { defaultValue: e.target.value })} className={fieldClass}>
                        <option value="false">关</option>
                        <option value="true">开</option>
                      </select>
                    </label>
                  ) : row.dataType === 'enum' ? (
                    <div className="grid grid-cols-2 gap-2">
                      <label className="space-y-1">
                        <span>选项（用逗号隔开）</span>
                        <input value={row.enumValues} onChange={(e) => editRow(row.id, { enumValues: e.target.value })} required className={fieldClass} />
                      </label>
                      <label className="space-y-1">
                        <span>默认值</span>
                        <input value={row.defaultValue} onChange={(e) => editRow(row.id, { defaultValue: e.target.value })} required className={fieldClass} />
                      </label>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                      {NUMBER_FIELDS.map(([key, label]) => (
                        <label key={key} className="space-y-1">
                          <span>{label}</span>
                          <input
                            type="number"
                            step={row.dataType === 'integer' ? 1 : 'any'}
                            required={key === 'defaultValue'}
                            value={row[key]}
                            onChange={(e) => editRow(row.id, { [key]: e.target.value })}
                            className={fieldClass}
                          />
                        </label>
                      ))}
                      <label className="space-y-1">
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
            {error && <p role="alert" className="mr-auto text-[12px] text-(--danger)">{error}</p>}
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
