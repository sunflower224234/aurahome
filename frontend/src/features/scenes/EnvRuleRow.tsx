import { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import { NewRule } from './RuleComposer'
import type { RuleCondition, RuleItem, Room } from '../../types/smarthome'
import { METRIC_LABELS, OP_LABELS } from '../../utils/labels'

const thresholds = {
  illuminance: { min: 0, max: 300, unit: 'lx' },
  temperature: { min: 12, max: 38, unit: '°C' },
  humidity: { min: 0, max: 100, unit: '%' },
}

function conditionLabel({ metric, op, value }: RuleCondition) {
  if (metric === 'occupancy') return (op === 'eq') === value ? '有人' : '无人'
  return `${METRIC_LABELS[metric]} ${OP_LABELS[op]} ${value} ${thresholds[metric].unit}`
}

interface EnvRuleRowProps {
  room: Room
  rule: RuleItem
  editable: boolean
  expanded: boolean
  onExpand: () => void
}

export function EnvRuleRow({ room, rule, editable, expanded, onExpand }: EnvRuleRowProps) {
  const detailsId = useId()
  const saveRule = useSmartHomeStore((s) => s.saveRule)
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<string>()
  const condition = rule.condition_config.find((c) => c.metric !== 'occupancy')
  const range = condition && condition.metric !== 'occupancy' ? thresholds[condition.metric] : undefined
  const value = draft ?? String(condition?.value ?? '')
  const otherConditions = rule.condition_config.filter((c) => !editable || c !== condition)

  async function save(next: RuleItem) {
    setBusy(true)
    const error = await saveRule(next)
    setBusy(false)
    return !error
  }

  return (
    <li className="env-rule">
      <div className="flex items-center gap-2">
        <button className="env-rule-heading" type="button" aria-expanded={expanded}
          aria-controls={detailsId} onClick={onExpand}>
          <ChevronDown size={14} aria-hidden="true" />
          <span>{rule.name}</span>
          {!expanded && condition && range && (
            <span className="ml-auto whitespace-nowrap text-xs font-normal tabular-nums text-(--text-secondary)">
              {OP_LABELS[condition.op]} {String(condition.value)} {range.unit}
            </span>
          )}
        </button>
        {editable ? (
          <button type="button" className="control-switch" role="switch" disabled={busy}
            aria-label={rule.name} aria-checked={rule.enabled} title={rule.enabled ? '停用' : '启用'}
            onClick={() => void save({ ...rule, enabled: !rule.enabled })} />
        ) : (
          <span className="shrink-0 text-xs text-(--text-secondary)">{rule.enabled ? '已启用' : '已停用'}</span>
        )}
      </div>
      <div id={detailsId} hidden={!expanded} className="space-y-2 pb-3 text-xs text-(--text-secondary)">
        <div className="flex flex-wrap justify-between gap-1">
          <span>{[...otherConditions.map(conditionLabel), `${rule.actions_config.length} 个动作`].join(' · ')}</span>
          <span>优先级 {rule.priority}</span>
          {editable && <NewRule rule={rule} room={room} />}
        </div>
        {editable && condition && range && (
          <form className="flex items-center gap-2" onSubmit={async (event) => {
            event.preventDefault()
            const conditions = rule.condition_config.map((c) => c === condition ? { ...c, value: Number(value) } : c)
            if (await save({ ...rule, condition_config: conditions })) setDraft(undefined)
          }}>
            <label className="flex min-w-0 flex-1 items-center gap-2 whitespace-nowrap">
              {METRIC_LABELS[condition.metric]} {OP_LABELS[condition.op]}
              <input aria-label={METRIC_LABELS[condition.metric] + '阈值'} type="number" required
                min={range.min} max={range.max} step="any" className="glass-field w-full px-2 tabular-nums"
                disabled={busy} value={value} onChange={(event) => setDraft(event.target.value)} />
              {range.unit}
            </label>
            <button type="submit" className="glass-btn-secondary"
              disabled={busy || !value || Number(value) === condition.value}>保存</button>
          </form>
        )}
      </div>
    </li>
  )
}
