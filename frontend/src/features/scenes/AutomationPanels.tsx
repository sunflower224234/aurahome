import { EnvRuleRow } from './EnvRuleRow'
import { Household } from './Household'
import { CleaningTools } from './CleaningTools'
import { NewRule } from './RuleComposer'
import { request } from '../../api/client'
import { useEffect, useState } from 'react'
import {
  Battery,
  Bot,
  ChevronDown,
  Droplets,
  History,
  Map as MapIcon,
  Pause,
  Play,
  RotateCcw,
  Square,
  Sun,
  Thermometer,
  UserCheck,
  Wifi,
  WifiOff,
} from 'lucide-react'
import { RangeSlider } from '../devices/RangeSlider'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { DeviceProjection, RuleItem, Season } from '../../types/smarthome'
import {
  CAP_LABELS, ENV_LOG_STATUS_LABELS, formatCapabilityValue, formatConditionReason,
  METRIC_LABELS, ROBOT_STATE_LABELS, RUN_STATUS_LABELS,
} from '../../utils/labels'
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
  const [saving, setSaving] = useState<number>()
  const { triggerScene, updateEnvContext, saveRule } = useSmartHomeStore.getState()

  if (role === 'guest') {
    return <div className="p-4 text-[13px] font-semibold text-(--text-secondary)">访客受限</div>
  }

  return (
    <div className="automation-panel">
      <ModeBar />
      <Household />
      <section className="space-y-2">
        <h3 className="p3-section-title">室外环境</h3>
        {role === 'admin' ? <>
          <div className="segments automation-seasons">
            {(['summer', 'winter', 'spring_autumn'] as Season[]).map((s) => (
              <button
                key={s}
                type="button"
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
            aria-label="室外温度"
            min={-5}
            max={42}
            step={1}
            value={envOutdoorTemp}
            onChange={(e) => void updateEnvContext({ outdoor_temp: Number(e.target.value) })}
            className="w-full cursor-pointer"
          />
        </> : <div className="flex justify-between text-sm">
          <span>{SEASON_LABELS[envSeason]}</span><span>{envOutdoorTemp}°C</span>
        </div>}
      </section>

      <section className="space-y-2">
        <header className="flex items-center justify-between">
          <h3 className="p3-section-title">场景</h3>
          {role === 'admin' && <NewRule />}
        </header>
        {!scenes.length ? <p className="text-xs text-(--text-secondary)">暂无场景</p> : (
          <ul className="glass-well automation-list">
            {scenes.map((sc) => (
              <li key={sc.id} className="flex items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-semibold">{sc.name}</div>
                  <span className="text-xs text-(--text-secondary)">
                    {sc.enabled ? `${sc.actions_config.length} 个动作` : '已停用'}
                  </span>
                </div>
                {role === 'admin' && <NewRule rule={sc} />}
                {role === 'admin' && <button type="button" className="control-switch" role="switch"
                  aria-label={sc.name} aria-checked={sc.enabled} disabled={saving !== undefined}
                  title={sc.enabled ? '停用' : '启用'}
                  onClick={async () => {
                    setSaving(sc.id)
                    await saveRule({ ...sc, enabled: !sc.enabled })
                    setSaving(undefined)
                  }} />}
                <button
                  type="button"
                  disabled={!sc.enabled || saving === sc.id}
                  aria-label={`启动${sc.name}`}
                  onClick={(event) => {
                    triggerP3RSparks(event.clientX, event.clientY)
                    triggerP3RTransition('glass-shatter', sc.name.toUpperCase(), 'SCENE')
                    void triggerScene(sc.id)
                  }}
                  className="glass-btn-secondary scene-launch"
                >
                  <Play size={13} aria-hidden="true" /> 启动
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {sceneRuns.length > 0 && (
        <div className="space-y-2">
          <h3 className="p3-section-title">执行记录</h3>
          <div className="scene-history">
            {sceneRuns.slice(0, 4).map((run) => {
              const sc = scenes.find((s) => s.id === run.sceneId)
              const held = [...new Set(run.actions.filter((a) => a.status === 'skipped' && a.reason.includes('手动接管')
                && devices[a.deviceId]?.manual_override_until).map((a) => a.deviceId))]
              return (
                <details key={run.runId} className="space-y-2 pb-2 text-xs">
                  <summary>
                    <ChevronDown size={13} aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate font-semibold">{sc?.name ?? '场景'}</span>
                    <span className="text-(--text-secondary)">{RUN_STATUS_LABELS[run.status] ?? run.status}</span>
                    <time dateTime={run.startedAt} className="text-[11px] tabular-nums text-(--text-secondary)">
                      {new Date(run.startedAt).toLocaleTimeString('zh-CN')}
                    </time>
                  </summary>
                  {run === sceneRuns[0] && held.length > 0 && run.status !== 'running' && sc?.enabled && (
                    <button className="glass-btn-secondary w-full" type="button" onClick={async () => {
                      const names = held.map((id) => devices[id].name).join('、')
                      const choice = await useSmartHomeStore.getState().ask({
                        title: `重新执行「${sc.name}」？`,
                        detail: `将解除「${names}」的手动接管，并执行全部场景动作。`,
                        confirm: '恢复自动并执行',
                      })
                      if (choice === 'confirm') {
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
                </details>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

const sensorIcons = { temperature: Thermometer, humidity: Droplets, illuminance: Sun, occupancy: UserCheck }
const sensorRanges = {
  temperature: { min: 12, max: 38, step: 0.5 },
  humidity: { min: 20, max: 95, step: 1 },
  illuminance: { min: 0, max: 300, step: 5 },
}

export function EnvPanel() {
  const role = useSmartHomeStore((s) => s.role)
  const devices = useSmartHomeStore((s) => s.devices)
  const envSamples = useSmartHomeStore((s) => s.envSamples)
  const envRules = useSmartHomeStore((s) => s.envRules)
  const envLogs = useSmartHomeStore((s) => s.envLogs)
  const { updateEnvContext } = useSmartHomeStore.getState()
  const rooms = useSmartHomeStore((s) => s.floorplan?.rooms)
  const roomId = useSmartHomeStore((s) => s.envRoomId)
  const setRoomId = useSmartHomeStore((s) => s.selectEnvRoom)
  const [expandedId, setExpandedId] = useState<number>()

  if (role === 'guest') return <div>访客受限</div>

  const all = Object.values(envSamples)
  const sensed = rooms?.filter((room) => all.some((s) => s.roomId === room.id)) ?? []
  const active = sensed.find((r) => r.id === roomId) ?? sensed[0]
  const sampleList = all.filter((s) => s.roomId === active?.id)
  const rules = envRules.filter((r) => r.roomId === active?.id || r.roomId === null)
  const recentLogs = envLogs.filter((log) => log.roomId === active?.id || log.roomId === null).slice(0, 6)

  return (
    <div className="automation-panel">
      <section className="space-y-2" aria-label="环境传感">
        <header className="flex min-h-7 items-center justify-between gap-2">
          <h3 className="p3-section-title shrink-0">环境传感</h3>
          {active && (sensed.length === 1 ? (
            <span className="truncate text-xs text-(--text-secondary)" title={active.name}>{active.name}</span>
          ) : (
            <select className="glass-field max-w-3/5 px-2 py-1 text-xs" aria-label="传感房间"
              value={active.id} onChange={(e) => { setRoomId(Number(e.target.value)); setExpandedId(undefined) }}>
              {sensed.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          ))}
        </header>
        {!active ? (
          <p className="text-xs text-(--text-secondary)">
            {role === 'admin' ? '暂无传感器，可在「智能布置」中添加。' : '暂无传感器'}
          </p>
        ) : (
          <ul className="glass-well env-sensors">
            {sampleList.map(({ sensorId, metric, quality, value, unit }) => {
              const stale = quality === 'stale'
              const Icon = sensorIcons[metric]
              const label = metric === 'occupancy' ? '人体感应' : METRIC_LABELS[metric]
              const connectionLabel = (stale ? '恢复' : '断开') + label + '传感器'
              return (
                <li key={sensorId}>
                  <div className="flex items-center gap-1.5 text-[13px]">
                    <span className="flex shrink-0 items-center gap-1.5 font-semibold">
                      <Icon size={15} className="text-(--p3-accent)" aria-hidden="true" />{label}
                    </span>
                    {metric === 'occupancy' && role === 'admin' ? (
                      <div className="segments automation-occupancy ml-auto">
                        {[true, false].map((present) => (
                          <button type="button" key={String(present)} aria-pressed={value === present}
                            onClick={() => void updateEnvContext({ sensor: { sensorId, value: present } })}>
                            {present ? '有人' : '无人'}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <span className="ml-auto font-semibold tabular-nums">
                        {formatCapabilityValue(metric, value, unit)}
                      </span>
                    )}
                    {role === 'admin' ? (
                      <button type="button" className="sensor-connection" data-offline={stale}
                        title={connectionLabel} aria-label={connectionLabel}
                        onClick={() => void updateEnvContext({ sensor: { sensorId, offline: !stale } })}>
                        {stale ? <WifiOff size={15} /> : <Wifi size={15} />}
                      </button>
                    ) : stale && <span className="text-xs text-(--warning)">离线</span>}
                  </div>
                  {role === 'admin' && metric !== 'occupancy' && (
                    <RangeSlider aria-label={label} {...sensorRanges[metric]} value={Number(value)}
                      onChange={(event) => void updateEnvContext({ sensor: { sensorId, value: Number(event.target.value) } })} />
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {(active || rules.length > 0) && (
        <section className="space-y-2" aria-label="联动规则">
          <header className="flex items-center justify-between">
            <h3 className="p3-section-title">联动规则</h3>
            {role === 'admin' && active && <NewRule key={active.id} room={active} />}
          </header>
          {rules.length > 0 ? (
            <ul className="glass-well automation-list">
              {rules.map((rule) => (
                <EnvRuleRow room={active} key={rule.id} rule={rule} editable={role === 'admin' && rule.source !== 'safety'}
                  expanded={expandedId === rule.id}
                  onExpand={() => setExpandedId(expandedId === rule.id ? undefined : rule.id)} />
              ))}
            </ul>
          ) : <p className="text-xs text-(--text-secondary)">暂无联动规则</p>}
        </section>
      )}

      {recentLogs.length > 0 && (
        <details className="env-history" key={active?.id}>
          <summary>
            <History size={15} aria-hidden="true" /> 调节日志
            <ChevronDown className="ml-auto" size={15} aria-hidden="true" />
          </summary>
          <ol>
            {recentLogs.map((log) => (
              <li key={log.id} className="space-y-1 py-3 text-xs leading-relaxed">
                <div className="flex items-start justify-between gap-2">
                  <span className="font-semibold">{envRules.find((rule) => rule.id === log.ruleId)?.name ?? '规则'}</span>
                  <time dateTime={log.loggedAt} className="shrink-0 text-[11px] tabular-nums text-(--text-secondary)">
                    {new Date(log.loggedAt).toLocaleTimeString('zh-CN')}
                  </time>
                </div>
                <div className="text-(--text-secondary)">
                  {ENV_LOG_STATUS_LABELS[log.status] ?? RUN_STATUS_LABELS[log.status] ?? log.status}
                  {log.status !== 'matched' && ` · ${logReason(log.reason, envRules)}`}
                </div>
                {log.actions.map((a, idx) => (
                  <div key={idx} className="automation-log-entry">
                    <div className="font-semibold">
                      {deviceName(devices[a.deviceId])} · {ENV_LOG_STATUS_LABELS[a.status] ?? RUN_STATUS_LABELS[a.status] ?? a.status}
                    </div>
                    {logReason(a.reason, envRules)}
                  </div>
                ))}
              </li>
            ))}
          </ol>
        </details>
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
  const [planning, setPlanning] = useState(false)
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

  const target = robotPlan?.targetRoomId ?? null
  const locked = isRunning || robotStarting || planning
  const planRoute = async (roomId: number | null) => {
    setPlanning(true)
    try {
      await planRobotClean(roomId)
    } finally {
      setPlanning(false)
    }
  }

  return (
    <div className="automation-panel">
      <section className="glass-well space-y-3 p-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-bold">
            <Bot size={16} className="shrink-0 text-(--p3-accent)" />{robotDevice.name}
          </h3>
          <span className="flex items-center gap-1 font-semibold tabular-nums" title="剩余电量">
            <Battery size={16} className="text-(--success)" />
            {battery == null ? '—' : `${Math.round(Number(battery))}%`}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 text-(--text-secondary)">
          <span className="font-semibold text-(--p3-accent)" role="status">
            {planning ? '规划中…' : preview ? '路线预览' : stoppedAway ? '已停止' : ROBOT_STATE_LABELS[pose?.state ?? 'standby']}
          </span>
          {reachable > 0 ? (
            <span className="tabular-nums">{preview ? `共 ${reachable} 格` : `${cleanedCount} / ${reachable} 格 · ${coveragePct}%`}</span>
          ) : cleanedCount > 0 && <span>已扫 {cleanedCount} 格</span>}
        </div>
        {!preview && reachable > 0 && (
          <div role="progressbar" aria-label="清扫进度" aria-valuenow={coveragePct}
            className="h-1.5 overflow-hidden rounded-full bg-(--p3-border-subtle)">
            <div className="h-full bg-(--p3-accent)" style={{ width: `${coveragePct}%` }} />
          </div>
        )}
      </section>

      <CleaningTools key={floorplan.id+'-'+floorplan.plan_revision} plan={floorplan} robot={robotDevice.deviceId} locked={isRunning || robotStarting}/>
      <section className="space-y-2">
        <header className="flex items-center justify-between">
          <h3 className="p3-section-title">清扫范围</h3>
          <button type="button" disabled={locked} className="automation-create" onClick={() => void planRoute(target)}>
            <MapIcon size={14} /> 预览路线
          </button>
        </header>
        <div className="flex flex-wrap gap-1.5">
          {[{ id: null, name: '全屋' }, ...floorplan.rooms].map(({ id, name }) => (
            <button key={id ?? 'all'} type="button" className="glass-choice" disabled={locked}
              aria-pressed={target === id} onClick={() => void planRoute(id)}>
              {name}
            </button>
          ))}
        </div>
      </section>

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
      <div className="grid grid-cols-2 gap-2">
        {isRunning ? (
          <button type="button" onClick={() => void stopRobotClean()} className="glass-btn-secondary" data-tone="danger">
            <Square size={14} /> 停止清扫
          </button>
        ) : (
          <button type="button" disabled={locked} onClick={() => void startRobotClean()} className="glass-btn-primary">
            <Play size={14} /> {robotStarting ? '启动中' : '启动清扫'}
          </button>
        )}
        <button type="button" disabled={!canRecall || robotStarting || planning}
          onClick={() => void returnRobotToDock()} className="glass-btn-secondary">
          <RotateCcw size={14} /> 返回充电
        </button>
      </div>
    </div>
  )
}
