import { useEffect, useRef, useState } from 'react'
import { ChevronRight, Download, RefreshCw, Search, X } from 'lucide-react'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import { ROLE_LABELS, RUN_STATUS_LABELS } from '../../utils/labels'
import { useModal } from '../../utils/useModal'
import { playP3RBladeTick } from '../../utils/sound'
import type { Role, SystemLogItem } from '../../types/smarthome'

const categories: Record<string, string> = {
  device: '设备', scene: '场景', automation: '环境', floorplan: '户型',
  robot: '扫地机', system: '系统', auth: '认证',
}

const actions: Record<string, string> = {
  login: '登录', login_failed: '登录', logout: '退出登录', device_command: '控制设备',
  release_override: '恢复自动', floorplan_save: '保存布置', floorplan_create: '新建户型',
  furniture_place: '放入家具', furniture_update: '调整家具', furniture_delete: '移除家具',
  furniture_import: '导入家具', furniture_export: '导出家具', room_create: '新建房间',
  scene_run: '启动场景', scene_create: '添加场景', scene_update: '更新场景', scene_delete: '删除场景',
  robot_plan: '规划路线', robot_start: '开始清扫', robot_stop: '停止清扫',
  robot_return: '返回充电', robot_recall: '返回充电', demo_reset: '重置演示',
  device_type_create: '新增类型', device_type_write: '保存类型', device_create: '添加设备',
  device_delete: '移除设备', env_context_update: '环境设置', env_rule_update: '更新规则',
  env_rule_create: '添加规则', env_rule_delete: '删除规则',
}

const levels: Record<string, string> = { info: '信息', warning: '警告', error: '错误' }
const statuses: Record<string, string> = {
  ...RUN_STATUS_LABELS, accepted: '已受理', locked: '已锁定', blocked: '已拦截', rejected: '已拒绝',
}
const day = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long' })
const clock = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hourCycle: 'h23' })

function LogEntry({ item, previous }: { item: SystemLogItem; previous?: SystemLogItem }) {
  const category = Object.hasOwn(categories, item.category) ? categories[item.category] : '其他'
  const title = Object.hasOwn(actions, item.action) ? actions[item.action] : '操作'
  const level = Object.hasOwn(levels, item.level) ? levels[item.level] : '信息'
  const role = Object.hasOwn(ROLE_LABELS, item.role) ? ROLE_LABELS[item.role as Role] : item.role === 'system' ? '系统' : '未登录'
  const status = Object.hasOwn(statuses, item.status) ? statuses[item.status] : '已记录'
  const actor = item.actor === 'system' ? '系统' : item.actor.replace(/^user:/, '')
  const date = new Date(item.created_at)
  const dateLabel = day.format(date)
  const startOfDay = !previous || day.format(new Date(previous.created_at)) !== dateLabel

  return (
    <li className="log-entry">
      {startOfDay && <h3>{dateLabel}</h3>}
      <details>
        <summary>
          <time dateTime={item.created_at}>{clock.format(date)}</time>
          <strong>{title}</strong>
          <span className="truncate" title={actor}>{actor}</span>
          <span className="log-state" data-level={item.level}>
            {item.level !== 'info' && level + ' · '}{status}
          </span>
          <ChevronRight size={14} aria-hidden="true" />
        </summary>
        <div className="log-details">
          <div>{category} · {actor === role ? role : `${actor}（${role}）`}</div>
          {item.target && item.target !== actor && <div>对象 · {item.target}</div>}
          {item.detail && <p>{item.detail}</p>}
        </div>
      </details>
    </li>
  )
}

export function SystemLogsDrawer() {
  const role = useSmartHomeStore((s) => s.role)
  const timeOfDay = useSmartHomeStore((s) => s.timeOfDay)
  const systemLogs = useSmartHomeStore((s) => s.systemLogs)
  const logsLoading = useSmartHomeStore((s) => s.logsLoading)
  const logsError = useSmartHomeStore((s) => s.logsError)
  const { setLogsOpen, loadSystemLogs, exportSystemLogsJson } = useSmartHomeStore.getState()
  const [category, setCategory] = useState('')
  const [level, setLevel] = useState('')
  const [query, setQuery] = useState('')
  const dialogRef = useModal()
  const search = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => void loadSystemLogs({ category, level, q: query.trim() }), query ? 200 : 0)
    return () => window.clearTimeout(timer)
  }, [category, level, query, loadSystemLogs])

  return (
    <dialog
      ref={dialogRef}
      className="island logs-drawer"
      data-time={timeOfDay}
      role="dialog"
      aria-modal="true"
      aria-labelledby="system-logs-title"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => { event.preventDefault(); setLogsOpen(false) }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect()
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) setLogsOpen(false)
      }}
    >
      <div className="p3-panel-bg-layer" aria-hidden="true">
        <div className="p3-panel-watermark p3-panel-watermark-logs">
          <span>LOG</span>
          <strong>SYSTEM</strong>
        </div>
      </div>
      <header className="logs-header">
        <div className="logs-heading">
          <h2 id="system-logs-title">系统日志</h2>
          <span className="text-xs tabular-nums text-(--text-secondary)" aria-live="polite">{systemLogs.length} 条</span>
        </div>
        <div className="logs-actions">
          <button
            type="button"
            className="glass-btn-secondary glass-icon-button"
            title="刷新"
            aria-label="刷新"
            disabled={logsLoading}
            onClick={() => void loadSystemLogs({ category, level, q: query.trim() })}
          >
            <RefreshCw size={15} aria-hidden="true" />
          </button>
          {role === 'admin' && (
            <button type="button" className="glass-btn-secondary" onClick={() => void exportSystemLogsJson()}>
              <Download size={15} aria-hidden="true" /> 导出
            </button>
          )}
          <button type="button" className="glass-btn-secondary glass-icon-button" aria-label="关闭日志" onClick={() => setLogsOpen(false)}>
            <X size={17} aria-hidden="true" />
          </button>
        </div>
      </header>
      <div className="logs-filters">
        <div className="logs-categories" role="group" aria-label="类别">
          {[['', '全部'], ...Object.entries(categories)].filter(([id]) => id !== 'auth' || role === 'admin').map(([id, label]) => (
            <button key={id} type="button" className="glass-choice" aria-pressed={category === id} onClick={() => { if (category !== id) playP3RBladeTick(); setCategory(id) }}>{label}</button>
          ))}
        </div>
        <div className="logs-search">
          <div className="glass-well catalog-search">
            <Search size={15} aria-hidden="true" />
            <input ref={search} type="search" aria-label="搜索日志" placeholder="搜索日志" value={query}
              onChange={(event) => setQuery(event.target.value)} />
            {query && <button type="button" aria-label="清空搜索" onClick={() => {
              setQuery('')
              search.current?.focus()
            }}><X size={14} /></button>}
          </div>
          <select className="glass-field" aria-label="级别" value={level} onChange={(event) => setLevel(event.target.value)}>
            <option value="">全部级别</option>
            {Object.entries(levels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </div>
      </div>
      {logsError && <p className="logs-message" role="alert">{logsError}</p>}
      {logsLoading && <p className="logs-message" role="status">读取中…</p>}
      {!logsLoading && !logsError && !systemLogs.length && <p className="logs-message">暂无记录</p>}
      <ol key={`${category}:${level}:${query.trim()}`} className="logs-timeline" aria-busy={logsLoading}>
        {systemLogs.map((item, idx) => <LogEntry key={item.id} item={item} previous={systemLogs[idx - 1]} />)}
      </ol>
    </dialog>
  )
}
