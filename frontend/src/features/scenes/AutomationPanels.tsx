import { Household } from './Household'
import { CleaningTools } from './CleaningTools'
import { NewRule } from './RuleComposer'
import { request } from '../../api/client'
import { useEffect, useState } from 'react'
import {
  Battery,
  Bot,
  Droplets,
  Home,
  Map as MapIcon,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  Sun,
  Thermometer,
  UserCheck,
  WifiOff,
} from 'lucide-react'
import { RangeSlider } from '../devices/RangeSlider'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { DeviceProjection, RuleItem, Season } from '../../types/smarthome'
import { CAP_LABELS, ENV_LOG_STATUS_LABELS, formatConditionReason, ROBOT_STATE_LABELS, RUN_STATUS_LABELS } from '../../utils/labels'
import { triggerP3RSparks, triggerP3RTransition } from '../../utils/p3rMotion'

const SEASON_LABELS: Record<Season, string> = {
  summer: '夏季',
  winter: '冬季',
  spring_autumn: '春秋',
}

function deviceName(device: DeviceProjection | undefined): string {
  return device?.name ?? '设备'
}

function logReason(reason: string, envRules: RuleItem[]): string {
  return formatConditionReason(reason)
    .replace('设备处于手动接管期，场景动作让位。', '手动接管，已跳过')
    .replace('设备处于手动接管期或正在处理手动指令。', '手动处理中')
    .replace('仲裁通过，已受理指令。', '自动调节')
    .replace(/规则 #([0-9]+)/g, (_, id: string) => {
      const rule = envRules.find((item) => item.id === Number(id))
      return rule ? `「${rule.name}」` : '规则'
    })
    .replace(/\b(\w+)(?= 让位)/g, (capability) => CAP_LABELS[capability] ?? capability)
}

function ModeBar() {
  const id = useSmartHomeStore((s) => s.floorplan?.id)
  const [mode, setMode] = useState('')
  const { pushToast } = useSmartHomeStore.getState()
  useEffect(() => {
    if (!id) return
    let live = true
    const refresh = () => request<{mode: string}>(`/api/floorplans/${id}/mode`)
      .then(r => { if (live) setMode(r.mode) }).catch(() => { if (live) setMode('') })
    void refresh()
    const timer = window.setInterval(refresh, 1500)
    return () => { live = false; clearInterval(timer) }
  }, [id])
  if (!id || !mode) return null
  return <div className="glass-well flex items-center justify-between gap-2 p-3 text-xs">
    当前 · {mode}
    {mode !== '日常模式' && <button className="glass-btn-secondary" onClick={async () => {
      try {
        const data = await request<{mode: string}>(`/api/floorplans/${id}/mode`, { method: 'DELETE' })
        setMode(data.mode)
      } catch (e) { pushToast('error', String(e)) }
    }}>恢复日常</button>}
  </div>
}

export function ScenesPanel() {
  const role = useSmartHomeStore((s) => s.role)
  const devices = useSmartHomeStore((s) => s.devices)
  const envRules = useSmartHomeStore((s) => s.envRules)
  const scenes = useSmartHomeStore((s) => s.scenes)
  const sceneRuns = useSmartHomeStore((s) => s.sceneRuns)
  const envSeason = useSmartHomeStore((s) => s.envSeason)
  const envOutdoorTemp = useSmartHomeStore((s) => s.envOutdoorTemp)
  const { triggerScene, updateEnvContext, saveRule } = useSmartHomeStore.getState()

  if (role === 'guest') {
    return <div className="p-4 text-[13px] font-semibold text-(--text-secondary)">访客受限</div>
  }

  return (
    <div className="automation-panel">
      <div className="glass-card space-y-3 p-3">
        <div className="p3-section-title">气候</div>
        <div className="segments automation-seasons">
          {(['summer', 'winter', 'spring_autumn'] as Season[]).map((s) => (
            <button
              key={s}
              type="button"
              disabled={role !== 'admin'}
              aria-pressed={envSeason === s}
              onClick={() => void updateEnvContext({ season: s })}
            >
              {SEASON_LABELS[s]}
            </button>
          ))}
        </div>
        <div className="flex items-center justify-between text-[12px]">
          <span className="text-(--text-secondary)">室外温度</span>
          <span className="p3-metric-sm">{envOutdoorTemp}°C</span>
        </div>
        <RangeSlider
          disabled={role !== 'admin'}
          aria-label="室外温度"
          min={-5}
          max={42}
          step={1}
          value={envOutdoorTemp}
          onChange={(e) => void updateEnvContext({ outdoor_temp: Number(e.target.value) })}
          className="w-full cursor-pointer"
        />
      </div>

      <div className="space-y-2">
        <div className="p3-section-title">场景</div>
        <ModeBar />
        <Household />
        {role === 'admin' && <NewRule />}
        {!scenes.length && <div className="glass-well p-3 text-xs">暂无场景。请管理员在「布置房间」中选择「智能布置」，配置联动后保存。</div>}
        <div className="space-y-2">
          {scenes.map((sc) => (
            <div key={sc.id} className="glass-card flex flex-wrap items-center justify-between gap-2 p-3">
              <div className="min-w-0">
                <div className="text-[13px] font-bold text-(--text-primary)">{sc.name}</div>
                <div className="text-[11px] tabular-nums text-(--text-secondary)">{sc.condition_config.length} 条件 · {sc.actions_config.length} 动作</div>
                {role === 'admin' && <NewRule rule={sc} />}
              </div>
              {role === 'admin' && <button type="button" className="glass-btn-secondary ml-auto shrink-0"
                onClick={() => void saveRule({ ...sc, enabled: !sc.enabled })}>{sc.enabled ? '停用' : '启用'}</button>}
              <button
                type="button"
                disabled={!sc.enabled}
                onClick={(event) => {
                  triggerP3RSparks(event.clientX, event.clientY)
                  triggerP3RTransition('glass-shatter', sc.name.toUpperCase(), 'SCENE')
                  void triggerScene(sc.id)
                }}
                className="glass-btn-primary shrink-0"
              >
                <Sparkles className="h-3.5 w-3.5" /> 启动
              </button>
            </div>
          ))}
        </div>
      </div>

      {sceneRuns.length > 0 && (
        <div className="space-y-2">
          <div className="p3-section-title">执行记录</div>
          <div className="space-y-2">
            {sceneRuns.slice(0, 4).map((run) => {
              const sc = scenes.find((s) => s.id === run.sceneId)
              const held = [...new Set(run.actions.filter((a) => a.status === 'skipped' && a.reason.includes('手动接管')
                && devices[a.deviceId]?.manual_override_until).map((a) => a.deviceId))]
              return (
                <div key={run.runId} className="glass-well space-y-2 p-3 text-[12px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-(--text-primary)">{sc?.name ?? '场景'}</span>
                    <span className="glass-status text-(--accent-primary)">
                      {RUN_STATUS_LABELS[run.status] ?? run.status}
                    </span>
                  </div>
                  {run === sceneRuns[0] && held.length > 0 && run.status !== 'running' && sc?.enabled && (
                    <button className="glass-btn-secondary w-full" type="button" onClick={() => {
                      const names = held.map((id) => devices[id].name).join('、')
                      if (window.confirm(`解除「${names}」的手动接管，并重新执行整个「${sc.name}」？`)) {
                        void triggerScene(sc.id, held)
                      }
                    }}>恢复自动并重新执行</button>
                  )}
                  {run.actions.map((act) => (
                    <div key={act.index} className="automation-log-entry">
                      <div className="font-semibold text-(--text-primary)">
                        {deviceName(devices[act.deviceId])} · {RUN_STATUS_LABELS[act.status] ?? act.status}
                      </div>
                      {logReason(act.reason, envRules)}
                    </div>
                  ))}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

export function EnvPanel() {
  const role = useSmartHomeStore((s) => s.role)
  const devices = useSmartHomeStore((s) => s.devices)
  const envSamples = useSmartHomeStore((s) => s.envSamples)
  const envRules = useSmartHomeStore((s) => s.envRules)
  const envLogs = useSmartHomeStore((s) => s.envLogs)
  const { updateEnvContext, saveRule } = useSmartHomeStore.getState()
  const rooms = useSmartHomeStore((s) => s.floorplan?.rooms)
  const [roomId, setRoomId] = useState<number>()
  const [draft, setDraft] = useState<Record<number, string>>({})

  if (role === 'guest') return <div>访客受限</div>

  const all = Object.values(envSamples)
  const sensed = rooms?.filter((room) => all.some((s) => s.roomId === room.id)) ?? []
  const active = sensed.find((r) => r.id === roomId) ?? sensed[0]
  const sampleList = all.filter((s) => s.roomId === active?.id)
  const rules = envRules.filter((r) => r.roomId === active?.id || r.roomId === null)
  const operators = { lt: '<', lte: '≤', gt: '>', gte: '≥', eq: '=', ne: '≠' }

  return (
    <div className="automation-panel">
      <div className="space-y-2">
        <div className="p3-section-title">环境传感</div>
        {!active && <div className="glass-well p-3 text-xs">暂无传感器。请在「布置房间 → 智能布置」中配置全屋感知与联动并保存。</div>}
        {active && <select className="glass-field w-full px-2 py-1 text-xs" aria-label="传感房间"
          value={active.id} onChange={(e) => setRoomId(Number(e.target.value))}>
          {sensed.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>}
        <div className="grid grid-cols-1 gap-2">
          {sampleList.map((s) => {
            const stale = s.quality === 'stale'
            return (
              <div key={s.sensorId} className="glass-card space-y-2 p-3">
                <div className="flex flex-wrap items-center justify-between gap-1 text-[12px]">
                  <span className="flex items-center gap-1.5 whitespace-nowrap font-semibold text-(--text-primary)">
                    {s.metric === 'temperature' && <Thermometer className="h-3.5 w-3.5 text-(--accent-primary)" />}
                    {s.metric === 'humidity' && <Droplets className="h-3.5 w-3.5 text-(--accent-primary)" />}
                    {s.metric === 'illuminance' && <Sun className="h-3.5 w-3.5 text-(--accent-primary)" />}
                    {s.metric === 'occupancy' && <UserCheck className="h-3.5 w-3.5 text-(--accent-primary)" />}
                    {s.metric === 'temperature'
                      ? '温度'
                      : s.metric === 'humidity'
                        ? '湿度'
                        : s.metric === 'illuminance'
                          ? '光照'
                          : '人体'}
                  </span>
                  <div className="ml-auto flex items-center gap-1.5">
                    <span className="p3-metric-sm whitespace-nowrap">
                      {typeof s.value === 'boolean' ? (s.value ? '有人' : '无人') : `${s.value} ${s.unit ?? ''}`}
                    </span>
                    <button
                      type="button"
                      disabled={role !== 'admin'}
                      onClick={() => void updateEnvContext({ sensor: { sensorId: s.sensorId, offline: !stale } })}
                      className="glass-btn-secondary sensor-offline"
                      data-tone={stale ? 'danger' : undefined}
                    >
                      <WifiOff className="h-3 w-3" /> {stale ? '恢复' : '断线'}
                    </button>
                  </div>
                </div>
                {typeof s.value === 'boolean' ? (
                  <div className="segments automation-occupancy">
                    <button
                      type="button"
                      aria-pressed={s.value}
                      disabled={role !== 'admin'}
                      onClick={() => void updateEnvContext({ sensor: { sensorId: s.sensorId, value: true } })}
                    >
                      有人
                    </button>
                    <button
                      type="button"
                      aria-pressed={!s.value}
                      disabled={role !== 'admin'}
                      onClick={() => void updateEnvContext({ sensor: { sensorId: s.sensorId, value: false } })}
                    >
                      无人
                    </button>
                  </div>
                ) : (
                  <RangeSlider
                    disabled={role !== 'admin'}
                    aria-label={s.metric}
                    min={s.metric === 'temperature' ? 12 : s.metric === 'humidity' ? 20 : 0}
                    max={s.metric === 'temperature' ? 38 : s.metric === 'humidity' ? 95 : 300}
                    step={s.metric === 'temperature' ? 0.5 : s.metric === 'humidity' ? 1 : 5}
                    value={Number(s.value)}
                    onChange={(e) =>
                      void updateEnvContext({ sensor: { sensorId: s.sensorId, value: Number(e.target.value) } })
                    }
                    className="w-full cursor-pointer"
                  />
                )}
              </div>
            )
          })}
        </div>
      </div>

      {role === 'admin' && active && <NewRule key={active.id} room={active} />}
      {rules.map((rule) => {
        const condition = rule.condition_config.find((c) => c.metric !== 'occupancy')
        const lux = condition?.metric === 'illuminance'
        const temp = condition?.metric === 'temperature'
        const value = draft[rule.id] ?? ''
        return (
          <div key={rule.id} className="glass-well space-y-2 p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold">{rule.name}</span>
              {role === 'admin' && active && rule.source !== 'safety' && <NewRule rule={rule} room={active} />}
              {condition && <span className="text-(--accent-primary)">
                {operators[condition.op]} {String(condition.value)} {lux ? 'lx' : temp ? '°C' : '%'}
              </span>}
            </div>
            <div className="flex items-center justify-between gap-1">
              <span>{rule.condition_config.filter((c) => c.metric === 'occupancy').map((c) =>
                (c.op === 'eq') === c.value ? '有人 · ' : '无人 · ')}{rule.actions_config.length} 动作 · 优先级 {rule.priority}</span>
              {role === 'admin' && rule.source !== 'safety' && <button type="button" className="glass-btn-secondary"
                onClick={() => void saveRule({ ...rule, enabled: !rule.enabled })}>{rule.enabled ? '停用' : '启用'}</button>}
            </div>
            {condition && role === 'admin' && rule.source !== 'safety' && (
              <form className="flex gap-2" onSubmit={(e) => {
                e.preventDefault()
                void saveRule({ ...rule, condition_config: rule.condition_config.map((c) =>
                  c === condition ? { ...c, value: Number(value) } : c) })
              }}>
                <input aria-label={lux ? '光照阈值' : temp ? '温度阈值' : '湿度阈值'} type="number" min={temp ? 12 : 0} max={lux ? 300 : temp ? 38 : 100} step="any" required
                  className="glass-field w-20 px-2 py-1" placeholder={String(condition.value)} value={value}
                  onChange={(e) => setDraft({ ...draft, [rule.id]: e.target.value })} />
                <button type="submit" className="glass-btn-primary" disabled={!value}>{lux ? '应用' : temp ? '应用温度' : '应用湿度'}</button>
              </form>
            )}
          </div>
        )
      })}

      {envLogs.length > 0 && (
        <div className="space-y-2">
          <div className="p3-section-title">调节日志</div>
          <div className="space-y-2">
            {envLogs.filter((log) => log.roomId === active?.id || log.roomId === null).slice(0, 6).map((log) => (
              <div key={log.id} className="glass-well space-y-1 px-3 py-2 text-[11px] leading-relaxed">
                <div className="flex items-start justify-between gap-2 font-semibold text-(--text-primary)">
                  <span>
                    {envRules.find((rule) => rule.id === log.ruleId)?.name ?? '规则'} · {ENV_LOG_STATUS_LABELS[log.status] ?? RUN_STATUS_LABELS[log.status] ?? log.status}
                  </span>
                  <span className="shrink-0 text-[10px] tabular-nums text-(--text-secondary)">
                    {new Date(log.loggedAt).toLocaleTimeString('zh-CN')}
                  </span>
                </div>
                <div className="text-(--text-secondary)">{logReason(log.reason, envRules)}</div>
                {log.actions.map((a, idx) => (
                  <div key={idx} className="automation-log-entry">
                    <div className="font-semibold">
                      {deviceName(devices[a.deviceId])} · {ENV_LOG_STATUS_LABELS[a.status] ?? RUN_STATUS_LABELS[a.status] ?? a.status}
                    </div>
                    {logReason(a.reason, envRules)}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export function RobotPanel() {
  const role = useSmartHomeStore((s) => s.role)
  const devices = useSmartHomeStore((s) => s.devices)
  const floorplan = useSmartHomeStore((s) => s.floorplan)
  const robotPlan = useSmartHomeStore((s) => s.robotPlan)
  const robotTracks = useSmartHomeStore((s) => s.robotTracks)
  const robotStarting = useSmartHomeStore((s) => s.robotStarting)
  const { planRobotClean, startRobotClean, setRobotPaused, stopRobotClean, returnRobotToDock } = useSmartHomeStore.getState()

  if (role === 'guest') return <div className="p-4 text-[13px] font-semibold text-(--text-secondary)">访客受限</div>

  const robotDevice = Object.values(devices).find((device) => device.type_code === 'robot')
  if (!robotDevice || !floorplan) return <div className="p-4 text-[13px] text-(--text-secondary)">当前户型未配置扫地机器人</div>
  const track = robotTracks[robotDevice.deviceId]
  const pose = track?.pose.floorPlanId === floorplan.id && track.pose.plan_revision === floorplan.plan_revision ? track.pose : undefined
  const battery = pose ? pose.battery : robotDevice.current_state.battery
  const isRunning = Boolean(pose && ['cleaning', 'returning', 'charging', 'paused'].includes(pose.state))
  const preview = robotPlan && robotPlan.taskId !== pose?.taskId && !isRunning
  const reachable = robotPlan && (preview || robotPlan.taskId === pose?.taskId) ? robotPlan.reachableTargetCellCount : 0
  const cleanedCount = pose && !preview ? track.cleanedCells.length : 0
  const coveragePct = reachable > 0 ? Math.min(100, Math.floor((cleanedCount / reachable) * 100)) : 0
  const cell = (cm: number) => Math.floor(cm / floorplan.robot_grid_cm)
  const dock = floorplan.dock
  const stoppedAway = (pose?.state === 'completed' || pose?.state === 'cancelled') && dock &&
    (cell(pose.x) !== cell(dock.x_cm) || cell(pose.y) !== cell(dock.y_cm))
  const canRecall = pose?.state === 'cleaning' || pose?.state === 'paused' || stoppedAway

  return (
    <div className="automation-panel">
      <div className="glass-card p-3">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-2 text-[14px] font-bold text-(--text-primary)">
            <Bot className="h-4 w-4 text-(--accent-primary)" /> 扫地机器人
          </span>
          <span className="glass-status text-(--accent-primary)">
            {preview ? '路线预览' : stoppedAway ? '已停止' : ROBOT_STATE_LABELS[pose?.state ?? 'standby']}
          </span>
        </div>

        <div className="mt-3 grid grid-cols-3 gap-2 text-center">
          <div className="glass-well px-1 py-2">
            <div className="flex items-center justify-center gap-1 text-[10px] text-(--text-secondary)">
              <Battery className="h-3 w-3" /> 电量
            </div>
            <div className="p3-metric-sm mt-1">
              {Math.round(Number(battery))}%
            </div>
          </div>
          <div className="glass-well px-1 py-2">
            <div className="text-[10px] text-(--text-secondary)">目标格</div>
            <div className="p3-metric-sm mt-1 text-(--accent-primary)">
              {reachable || '—'}
            </div>
          </div>
          <div className="glass-well px-1 py-2">
            <div className="text-[10px] text-(--text-secondary)">{reachable ? '进度' : '已扫格数'}</div>
            <div className="p3-metric-sm mt-1 text-(--success)">
              {reachable ? `${coveragePct}%` : cleanedCount}
            </div>
          </div>
        </div>
      </div>

      <CleaningTools key={floorplan.id+'-'+floorplan.plan_revision} plan={floorplan} robot={robotDevice.deviceId} locked={isRunning || robotStarting}/>
      <div className="space-y-2">
        <button
          type="button"
          disabled={isRunning || robotStarting}
          onClick={() => void planRobotClean(null)}
          className="glass-btn-secondary w-full"
        >
          <MapIcon className="h-4 w-4" /> 预览路线
        </button>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={isRunning || robotStarting}
            onClick={() => void startRobotClean()}
            className="glass-btn-primary"
          >
            <Play className="h-3.5 w-3.5" /> {robotStarting ? '启动中' : '启动清扫'}
          </button>
          <button
            type="button"
            disabled={!canRecall || robotStarting}
            onClick={() => void returnRobotToDock()}
            className="glass-btn-secondary"
          >
            <RotateCcw className="h-3.5 w-3.5" /> 返回充电
          </button>
        </div>

        {(pose?.state === 'cleaning' || pose?.state === 'paused') && (
          <button
            type="button"
            onClick={() => void setRobotPaused(pose.state === 'cleaning')}
            className="glass-btn-secondary w-full"
          >
            {pose.state === 'paused'
              ? <><Play className="h-3.5 w-3.5" /> 继续清扫</>
              : <><Pause className="h-3.5 w-3.5" /> 暂停清扫</>}
          </button>
        )}
        {isRunning && (
          <button
            type="button"
            onClick={() => void stopRobotClean()}
            className="glass-btn-secondary w-full"
            data-tone="danger"
          >
            <Square className="h-3.5 w-3.5" /> 停止清扫
          </button>
        )}
      </div>

      {floorplan && floorplan.rooms.length > 0 && (
        <div className="space-y-2">
          <div className="p3-section-title">按房间</div>
          <div className="flex flex-wrap gap-1.5">
            {floorplan.rooms.map((r) => (
              <button
                key={r.id}
                type="button"
                disabled={isRunning || robotStarting}
                aria-pressed={robotPlan?.targetRoomId === r.id}
                onClick={() => void planRobotClean(r.id)}
                className="glass-btn-secondary"
              >
                <Home className="h-3 w-3 text-(--accent-primary)" /> {r.name}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
