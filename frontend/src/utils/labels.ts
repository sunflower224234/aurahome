import type { Role, TimeOfDay } from '../types/smarthome'

export const PHASES: Record<TimeOfDay, { word: string; num: string; label: string }> = {
  morning: { word: 'MORNING', num: '07', label: '晨光' },
  afternoon: { word: 'AFTERNOON', num: '03', label: '午后' },
  sunset: { word: 'EVENING', num: '18', label: '落日' },
  night: { word: 'DARK HOUR', num: '00', label: '夜晚' },
}

export const ROLE_LABELS: Record<Role, string> = {
  admin: '户主管理员',
  member: '家庭成员',
  guest: '访客',
}

export const CAP_LABELS: Record<string, string> = {
  power: '电源',
  brightness: '亮度',
  color_temp: '色温',
  mode: '运行模式',
  target_temp: '目标温度',
  fan_speed: '风速',
  open_percent: '开合度',
  battery: '电量',
  target_humidity: '目标湿度',
}

export const ENUM_LABELS: Record<string, string> = {
  cool: '制冷',
  heat: '制热',
  dry: '除湿',
  fan: '送风',
  auto: '自动',
  low: '低风',
  medium: '中风',
  high: '高风',
  sleep: '睡眠',
}

export const RUN_STATUS_LABELS: Record<string, string> = {
  running: '执行中',
  completed: '已完成',
  success: '成功',
  partial: '部分成功',
  skipped: '已跳过',
  pending: '排队中',
  accepted: '执行中',
  failed: '失败',
  timeout: '超时',
  unchanged: '无变更',
}

export const ENV_LOG_STATUS_LABELS: Record<string, string> = {
  matched: '条件命中',
  condition_not_met: '未命中',
  stale: '传感器离线',
  skipped: '已跳过',
  executed: '已执行',
  partial: '部分执行',
  delayed: '等待延时',
}

export const ROBOT_STATE_LABELS: Record<string, string> = {
  standby: '待命中',
  cleaning: '清扫中',
  returning: '回充中',
  charging: '充电中',
  paused: '已暂停',
  cancelled: '已取消',
  completed: '已完成',
  failed: '异常停止',
}

const VALUE_UNITS: Record<string, string> = {
  brightness: '%',
  color_temp: 'K',
  target_temp: '°C',
  open_percent: '%',
  battery: '%',
  target_humidity: '%RH',
  illuminance: 'lx',
  humidity: '%RH',
  temperature: '°C',
}

export function formatCapabilityValue(cap: string, val: boolean | number | string, unit?: string | null): string {
  if (typeof val === 'boolean') {
    return cap === 'occupancy' ? (val ? '有人' : '无人') : (val ? '开启' : '关闭')
  }
  if (typeof val === 'number') {
    const suffix = unit ?? (Object.hasOwn(VALUE_UNITS, cap) ? VALUE_UNITS[cap] : '')
    const space = suffix && !/^[%°]/.test(suffix) ? ' ' : ''
    return `${val}${space}${suffix}`
  }
  return Object.hasOwn(ENUM_LABELS, val) ? ENUM_LABELS[val] : val
}

export const METRIC_LABELS: Record<string, string> = {
  illuminance: '光照',
  humidity: '湿度',
  temperature: '温度',
  occupancy: '人体存在',
}

export const OP_LABELS: Record<string, string> = {
  lt: '<',
  lte: '≤',
  gt: '>',
  gte: '≥',
  eq: '=',
  ne: '≠',
}

export function formatConditionReason(reason: string): string {
  return reason
    .replace(
      /(?:条件未命中（)?\b(illuminance|humidity|temperature|occupancy)\s*=\s*([^，,\s]+)[，,]\s*要求\s+(lt|lte|gt|gte|eq|ne)\s+([^）。,，\s]+)(?:）。?)?/gi,
      (match: string, metric: string, reading: string, op: string, expected: string) => {
        const key = metric.toLowerCase()
        const operator = op.toLowerCase()
        if (key === 'occupancy') {
          const actual = formatCapabilityValue(key, reading.toLowerCase() === 'true')
          const required = formatCapabilityValue(key, (expected.toLowerCase() === 'true') === (operator === 'eq'))
          return `${METRIC_LABELS[key]} ${actual}，需 ${required}`
        }
        const actual = Number(reading)
        if (!Number.isFinite(actual)) return match
        return `${METRIC_LABELS[key]} ${formatCapabilityValue(key, actual)}，需 ${OP_LABELS[operator]} ${expected}`
      },
    )
    .replace(/\b(illuminance|humidity|temperature|occupancy)\b/g, (metric) => METRIC_LABELS[metric])
}
