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

const SEASON_LABELS: Record<Season, string> = {
  summer: '夏季',
  winter: '冬季',
  spring_autumn: '春秋过渡',
}

function deviceName(device: DeviceProjection | undefined): string {
  return device?.name ?? '设备'
}

function logReason(reason: string, envRules: RuleItem[]): string {
  return formatConditionReason(reason)
    .replace(/规则 #([0-9]+)/g, (_, id: string) => {
      const rule = envRules.find((item) => item.id === Number(id))
      return rule ? `规则「${rule.name}」` : '规则'
    })
    .replace(/\b(\w+)(?= 让位)/g, (capability) => CAP_LABELS[capability] ?? '该能力')
}

export function ScenesPanel() {
  const {
    role,
    devices,
    envRules,
    scenes,
    sceneRuns,
    envSeason,
    envOutdoorTemp,
    triggerScene,
    updateEnvContext,
  } = useSmartHomeStore()

  if (role === 'guest') {
    return <div className="p-4 text-[13px] text-(--text-secondary)">访客角色无权触发或查看全屋场景策略。</div>
  }

  return (
    <div className="automation-panel">
      {/* 模拟季节与室外温度调节（演示 F5 动态舒适温控！） */}
      <div className="glass-card space-y-3 p-3">
        <div className="text-[12px] font-medium text-(--text-primary)">环境上下文（动态舒适温控输入）</div>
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
          <span className="text-(--text-secondary)">模拟室外温度</span>
          <span className="font-mono font-semibold text-(--text-primary)">{envOutdoorTemp}°C</span>
        </div>
        <RangeSlider
          aria-label="模拟室外温度"
          min={-5}
          max={42}
          step={1}
          value={envOutdoorTemp}
          onChange={(e) => void updateEnvContext({ outdoor_temp: Number(e.target.value) })}
          className="w-full cursor-pointer"
        />
      </div>

      {/* 一键场景卡片 */}
      <div className="space-y-2">
        <div className="text-[12px] font-medium text-(--text-secondary)">一键场景触发（条件 + 动作 + 延时）</div>
        <div className="space-y-2">
          {scenes.map((sc) => (
            <div
              key={sc.id}
              className="glass-card flex items-center justify-between gap-2 p-3"
            >
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-(--text-primary)">{sc.name}</div>
                <div className="text-[11px] text-(--text-secondary)">
                  {sc.actions_config.length} 个联动动作 · 优先级 {sc.priority}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void triggerScene(sc.id)}
                className="glass-btn-primary shrink-0"
              >
                <Sparkles className="h-3.5 w-3.5" /> 执行
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* 最近执行进度与动态温控理由 */}
      <div className="space-y-2">
        <div className="text-[12px] font-medium text-(--text-secondary)">执行进度与调节依据</div>
        {sceneRuns.length === 0 ? (
          <div className="text-[12px] text-(--text-secondary)">点击上方“回家模式”即可看到动态舒适算温、滞回带与延时动作队列。</div>
        ) : (
          <div className="space-y-2">
            {sceneRuns.slice(0, 4).map((run) => {
              const sc = scenes.find((s) => s.id === run.sceneId)
              return (
                <div key={run.runId} className="glass-well space-y-2 p-3 text-[12px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-(--text-primary)">{sc?.name ?? '场景'}</span>
                    <span className="glass-status text-(--accent-primary)">
                      {RUN_STATUS_LABELS[run.status] ?? '状态未知'}
                    </span>
                  </div>
                  {run.actions.map((act) => (
                    <div key={act.index} className="automation-log-entry">
                      <div className="font-semibold text-(--text-primary)">{deviceName(devices[act.deviceId])} · {RUN_STATUS_LABELS[act.status] ?? '状态未知'}</div>
                      {logReason(act.reason, envRules)}
                    </div>
                  ))}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

export function EnvPanel() {
  const { role, devices, envSamples, envRules, envLogs, updateEnvContext, updateEnvRuleThreshold } = useSmartHomeStore()
  const [luxDraft, setLuxDraft] = useState<string>('')

  if (role === 'guest') {
    return <div className="p-4 text-[13px] text-(--text-secondary)">访客角色不可查看或编辑环境自适应规则。</div>
  }

  const sampleList = Object.values(envSamples)
  const luxRule = envRules.find((r) => r.condition_config.some((c) => c.metric === 'illuminance'))
  const currentLuxThreshold = luxRule?.condition_config.find((c) => c.metric === 'illuminance')?.value

  return (
    <div className="automation-panel">
      {/* 四类环境传感器实时模拟 */}
      <div className="space-y-2">
        <div className="text-[12px] font-medium text-(--text-secondary)">客厅四类环境传感器（可拨动模拟）</div>
        <div className="grid grid-cols-1 gap-2">
          {sampleList.map((s) => {
            const stale = s.quality === 'stale'
            return (
              <div key={s.sensorId} className="glass-card space-y-2 p-3">
                <div className="flex flex-wrap items-center justify-between gap-1 text-[12px]">
                  <span className="flex items-center gap-1 whitespace-nowrap font-medium text-(--text-primary)">
                    {s.metric === 'temperature' && <Thermometer className="h-3.5 w-3.5 text-(--accent-primary)" />}
                    {s.metric === 'humidity' && <Droplets className="h-3.5 w-3.5 text-(--accent-primary)" />}
                    {s.metric === 'illuminance' && <Sun className="h-3.5 w-3.5 text-(--accent-primary)" />}
                    {s.metric === 'occupancy' && <UserCheck className="h-3.5 w-3.5 text-(--accent-primary)" />}
                    {s.metric === 'temperature'
                      ? '室内温度'
                      : s.metric === 'humidity'
                        ? '室内湿度'
                        : s.metric === 'illuminance'
                          ? '环境光照'
                          : '人体存在'}
                  </span>
                  <div className="ml-auto flex items-center gap-1">
                    <span className="whitespace-nowrap font-mono font-semibold text-(--text-primary)">
                      {typeof s.value === 'boolean' ? (s.value ? '有人' : '无人') : `${s.value} ${s.unit ?? ''}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => void updateEnvContext({ sensor: { sensorId: s.sensorId, offline: !stale } })}
                      className="glass-btn-secondary sensor-offline"
                      data-tone={stale ? 'danger' : undefined}
                    >
                      <WifiOff className="h-3 w-3" /> {stale ? '离线 · 点击恢复' : '模拟断线'}
                    </button>
                  </div>
                </div>
                {typeof s.value === 'boolean' ? (
                  <div className="segments automation-occupancy">
                    <button
                      type="button"
                      aria-pressed={s.value}
                      onClick={() => void updateEnvContext({ sensor: { sensorId: s.sensorId, value: true } })}
                    >
                      有人
                    </button>
                    <button
                      type="button"
                      aria-pressed={!s.value}
                      onClick={() => void updateEnvContext({ sensor: { sensorId: s.sensorId, value: false } })}
                    >
                      无人（触发节能关闭）
                    </button>
                  </div>
                ) : (
                  <RangeSlider
                    aria-label={'模拟' + s.metric}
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

      {/* 热改配置快捷演练（补光阈值 80 -> 120 lx） */}
      {luxRule && (
        <div className="glass-well space-y-2 p-3">
          <div className="text-[12px] font-semibold text-(--text-primary)">规则阈值实时配置（热更新）</div>
          <div className="text-[11px] text-(--text-secondary)">
            当前规则：光照 &lt; <span className="font-mono font-semibold text-(--accent-primary)">{String(currentLuxThreshold)} lx</span> 自动开客厅落地灯
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              type="number"
              placeholder={String(currentLuxThreshold ?? 80)}
              value={luxDraft}
              onChange={(e) => setLuxDraft(e.target.value)}
              className="glass-field w-24 px-2 py-1 font-mono text-[12px]"
            />
            <button
              type="button"
              onClick={() => {
                const n = Number(luxDraft || 120)
                if (!Number.isNaN(n)) void updateEnvRuleThreshold(luxRule, 'illuminance', n)
              }}
              className="glass-btn-primary"
            >
              热更新阈值
            </button>
            <button
              type="button"
              onClick={() => void updateEnvRuleThreshold(luxRule, 'illuminance', 120)}
              className="glass-btn-secondary"
            >
              一键设 120lx
            </button>
          </div>
        </div>
      )}

      {/* 仲裁与让位日志 */}
      <div className="space-y-2">
        <div className="text-[12px] font-medium text-(--text-secondary)">策略仲裁日志（含手动接管跳过记录）</div>
        <div className="space-y-2">
          {envLogs.slice(0, 6).map((log) => (
            <div key={log.id} className="glass-well space-y-1 px-3 py-2 text-[11px] leading-relaxed">
              <div className="flex items-start justify-between gap-2 font-medium text-(--text-primary)">
                <span>{envRules.find((rule) => rule.id === log.ruleId)?.name ?? '环境规则'} · {ENV_LOG_STATUS_LABELS[log.status] ?? RUN_STATUS_LABELS[log.status] ?? '状态未知'}</span>
                <span className="shrink-0 font-mono text-[10px] text-(--text-secondary)">
                  {new Date(log.loggedAt).toLocaleTimeString('zh-CN')}
                </span>
              </div>
              <div className="text-(--text-secondary)">{logReason(log.reason, envRules)}</div>
              {log.actions.map((a, idx) => (
                <div key={idx} className="automation-log-entry">
                  <div className="font-medium">{deviceName(devices[a.deviceId])} · {ENV_LOG_STATUS_LABELS[a.status] ?? RUN_STATUS_LABELS[a.status] ?? '状态未知'}</div>
                  {logReason(a.reason, envRules)}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export function RobotPanel() {
  const {
    role,
    devices,
    floorplan,
    robotPlan,
    robotTracks,
    robotStarting,
    planRobotClean,
    startRobotClean,
    stopRobotClean,
    returnRobotToDock,
  } = useSmartHomeStore()

  if (role === 'guest') return <div className="p-4 text-[13px] text-(--text-secondary)">访客角色无权操作或查看扫地机器人任务。</div>

  const robotDevice = Object.values(devices).find((device) => device.type_code === 'robot')
  const track = robotDevice ? robotTracks[robotDevice.deviceId] : Object.values(robotTracks)[0]
  const pose = track?.pose.floorPlanId === floorplan?.id && track?.pose.plan_revision === floorplan?.plan_revision ? track?.pose : undefined
  const battery = pose?.battery ?? robotDevice?.current_state?.battery ?? 100
  const reachable = robotPlan?.reachableTargetCellCount ?? 0
  const cleanedCount = robotPlan && pose?.taskId !== robotPlan.taskId ? 0 : track?.cleanedCells.length ?? 0
  const coveragePct = reachable > 0 ? Math.min(100, Math.round((cleanedCount / reachable) * 100)) : 0
  const isRunning = Boolean(pose && ['cleaning', 'returning', 'charging'].includes(pose.state))

  return (
    <div className="automation-panel">
      <div className="glass-card p-3">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-2 text-[14px] font-semibold text-(--text-primary)">
            <Bot className="h-4 w-4 text-(--accent-primary)" /> 扫地机器人
          </span>
          <span className="glass-status text-(--accent-primary)">
            {ROBOT_STATE_LABELS[pose?.state ?? 'standby']}
          </span>
        </div>

        <div className="mt-3 grid grid-cols-3 gap-2 text-center">
          <div className="glass-well px-1 py-2">
            <div className="flex items-center justify-center gap-1 text-[10px] text-(--text-secondary)">
              <Battery className="h-3 w-3" /> 电量
            </div>
            <div className="mt-1 font-mono text-[14px] font-semibold text-(--text-primary)">
              {Math.round(Number(battery))}%
            </div>
          </div>
          <div className="glass-well px-1 py-2">
            <div className="text-[10px] text-(--text-secondary)">可达目标格</div>
            <div className="mt-1 font-mono text-[14px] font-semibold text-(--accent-primary)">
              {robotPlan ? reachable : '—'}
            </div>
          </div>
          <div className="glass-well px-1 py-2">
            <div className="text-[10px] text-(--text-secondary)">已清扫覆盖</div>
            <div className="mt-1 font-mono text-[14px] font-semibold text-(--success)">
              {robotPlan ? (
                <>{coveragePct}% <span className="block text-[10px] text-(--text-secondary)">({cleanedCount}/{reachable})</span></>
              ) : `${cleanedCount} 格`}
            </div>
          </div>
        </div>
      </div>

      {/* 核心动作按钮 */}
      <div className="space-y-2">
        <button
          type="button"
          onClick={() => void planRobotClean(null)}
          className="glass-btn-secondary w-full"
        >
          <MapIcon className="h-4 w-4" /> 计算全屋路线
        </button>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={isRunning || robotStarting || !robotDevice || !floorplan}
            onClick={() => void startRobotClean()}
            className="glass-btn-primary"
          >
            <Play className="h-3.5 w-3.5" /> {robotStarting ? '启动中' : '启动清扫'}
          </button>
          <button
            type="button"
            disabled={!isRunning}
            onClick={() => void returnRobotToDock()}
            className="glass-btn-secondary"
          >
            <RotateCcw className="h-3.5 w-3.5" /> A* 回充
          </button>
        </div>

        {isRunning && (
          <button
            type="button"
            onClick={() => void stopRobotClean()}
            className="glass-btn-secondary w-full"
            data-tone="danger"
          >
            <Square className="h-3.5 w-3.5" /> 停止并解锁户型编辑
          </button>
        )}
      </div>

      {/* 指定房间规划 */}
      {floorplan && floorplan.rooms.length > 0 && (
        <div className="space-y-2">
          <div className="text-[12px] font-medium text-(--text-secondary)">按房间规划验证（配合门洞开关测试）</div>
          <div className="flex flex-wrap gap-1">
            {floorplan.rooms.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => void planRobotClean(r.id)}
                className="glass-btn-secondary"
              >
                <Home className="h-3 w-3 text-(--text-secondary)" /> 仅扫{r.name}
              </button>
            ))}
          </div>
          <p className="text-[11px] leading-relaxed text-(--text-secondary)">
            {role === 'admin'
              ? '操作提示：切换平面图上的门洞开关后，重新计算路径可查看可达区域变化。'
              : '操作提示：选择房间计算路线，再启动清扫。'}
          </p>
        </div>
      )}
    </div>
  )
}
