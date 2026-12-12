import { useState } from 'react'
import {
  Battery,
  Bot,
  Droplets,
  Home,
  Map as MapIcon,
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

export function ScenesPanel() {
  const role = useSmartHomeStore((s) => s.role)
  const devices = useSmartHomeStore((s) => s.devices)
  const envRules = useSmartHomeStore((s) => s.envRules)
  const scenes = useSmartHomeStore((s) => s.scenes)
  const sceneRuns = useSmartHomeStore((s) => s.sceneRuns)
  const envSeason = useSmartHomeStore((s) => s.envSeason)
  const envOutdoorTemp = useSmartHomeStore((s) => s.envOutdoorTemp)
  const { triggerScene, updateEnvContext } = useSmartHomeStore.getState()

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
        <div className="space-y-2">
          {scenes.map((sc) => (
            <div key={sc.id} className="glass-card flex items-center justify-between gap-2 p-3">
              <div className="min-w-0">
                <div className="text-[13px] font-bold text-(--text-primary)">{sc.name}</div>
                <div className="text-[11px] tabular-nums text-(--text-secondary)">{sc.actions_config.length} 动作</div>
              </div>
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
              return (
                <div key={run.runId} className="glass-well space-y-2 p-3 text-[12px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-(--text-primary)">{sc?.name ?? '场景'}</span>
                    <span className="glass-status text-(--accent-primary)">
                      {RUN_STATUS_LABELS[run.status] ?? run.status}
                    </span>
                  </div>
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
  const { updateEnvContext, updateEnvRuleThreshold } = useSmartHomeStore.getState()
  const [luxDraft, setLuxDraft] = useState('')
  const [luxId, setLuxId] = useState<number>()

  if (role === 'guest') {
    return <div className="p-4 text-[13px] font-semibold text-(--text-secondary)">访客受限</div>
  }

  const sampleList = Object.values(envSamples)
  const luxRules = envRules.filter((r) => r.condition_config.some((c) => c.metric === 'illuminance'))
  const luxRule = luxRules.find((r) => r.id === luxId) ?? luxRules[0]
  const luxCondition = luxRule?.condition_config.find((c) => c.metric === 'illuminance')
  const operators = { lt: '<', lte: '≤', gt: '>', gte: '≥', eq: '=', ne: '≠' }

  return (
    <div className="automation-panel">
      <div className="space-y-2">
        <div className="p3-section-title">环境传感</div>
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

      {luxCondition && (
        <div className="glass-well space-y-2 p-3">
          <div className="flex items-center justify-between gap-2 text-[12px]">
            {luxRules.length > 1 ? (
              <select aria-label="光照规则" className="glass-field max-w-36" value={luxRule.id}
                onChange={(event) => { setLuxId(Number(event.target.value)); setLuxDraft('') }}>
                {luxRules.map((rule) => <option key={rule.id} value={rule.id}>{rule.name}</option>)}
              </select>
            ) : <span className="p3-section-title">{luxRule.name}</span>}
            <span className="text-[11px] tabular-nums text-(--accent-primary)">
              {operators[luxCondition.op]} {String(luxCondition.value)} lx
            </span>
          </div>
          {role === 'admin' && <div className="flex flex-wrap gap-2">
            <input aria-label="光照阈值"
              type="number"
              placeholder={String(luxCondition.value)}
              min={0}
              value={luxDraft}
              onChange={(e) => setLuxDraft(e.target.value)}
              className="glass-field w-20 px-2 py-1 text-[12px] tabular-nums"
            />
            <button
              type="button"
              disabled={!luxDraft || Number(luxDraft) < 0}
              onClick={() => {
                void updateEnvRuleThreshold(luxRule, 'illuminance', Number(luxDraft))
              }}
              className="glass-btn-primary"
            >
              应用
            </button>
            <button
              type="button"
              onClick={() => { setLuxDraft(''); void updateEnvRuleThreshold(luxRule, 'illuminance', 120) }}
              className="glass-btn-secondary"
            >
              120 lx
            </button>
          </div>}
        </div>
      )}

      {envLogs.length > 0 && (
        <div className="space-y-2">
          <div className="p3-section-title">调节日志</div>
          <div className="space-y-2">
            {envLogs.slice(0, 6).map((log) => (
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
  const { planRobotClean, startRobotClean, stopRobotClean, returnRobotToDock } = useSmartHomeStore.getState()

  if (role === 'guest') return <div className="p-4 text-[13px] font-semibold text-(--text-secondary)">访客受限</div>

  const robotDevice = Object.values(devices).find((device) => device.type_code === 'robot')
  if (!robotDevice || !floorplan) return <div className="p-4 text-[13px] text-(--text-secondary)">当前户型未配置扫地机器人</div>
  const track = robotTracks[robotDevice.deviceId]
  const pose = track?.pose.floorPlanId === floorplan.id && track.pose.plan_revision === floorplan.plan_revision ? track.pose : undefined
  const battery = pose ? pose.battery : robotDevice.current_state.battery
  const isRunning = Boolean(pose && ['cleaning', 'returning', 'charging'].includes(pose.state))
  const preview = robotPlan && robotPlan.taskId !== pose?.taskId && !isRunning
  const reachable = robotPlan && (preview || robotPlan.taskId === pose?.taskId) ? robotPlan.reachableTargetCellCount : 0
  const cleanedCount = pose && !preview ? track.cleanedCells.length : 0
  const coveragePct = reachable > 0 ? Math.min(100, Math.round((cleanedCount / reachable) * 100)) : 0
  const cell = (cm: number) => Math.floor(cm / floorplan.robot_grid_cm)
  const dock = floorplan.dock
  const stoppedAway = pose?.state === 'completed' && dock &&
    (cell(pose.x) !== cell(dock.x_cm) || cell(pose.y) !== cell(dock.y_cm))
  const canRecall = pose?.state === 'cleaning' || stoppedAway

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
