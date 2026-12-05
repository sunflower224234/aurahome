/**
 * 极简 Web Audio 触觉音效合成器（零外部音频素材，克制温暖，参考 Mini Motorways / Apple 触感反馈）
 */
let audioCtx: AudioContext | null = null
let soundEnabled = true

export function isSoundEnabled(): boolean {
  return soundEnabled
}

export function setSoundEnabled(enabled: boolean): void {
  soundEnabled = enabled
}

function getCtx(): AudioContext | null {
  if (!soundEnabled || typeof window === 'undefined') return null
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  if (!audioCtx) audioCtx = new Ctor()
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume().catch(() => {})
  }
  return audioCtx
}

function tone(freq: number, duration: number, type: OscillatorType = 'sine', gainPeak = 0.045, delay = 0, freqEnd?: number) {
  const ctx = getCtx()
  if (!ctx) return
  const now = ctx.currentTime + delay
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.type = type
  osc.frequency.setValueAtTime(freq, now)
  if (freqEnd !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + duration)
  }
  gain.gain.setValueAtTime(0.0001, now)
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.012)
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration)
  osc.connect(gain)
  gain.connect(ctx.destination)
  osc.start(now)
  osc.stop(now + duration + 0.01)
}

/** 开关设备：开启清脆上扬，关闭柔和沉稳 */
export function playToggleSound(on: boolean): void {
  if (on) {
    tone(520, 0.075, 'triangle', 0.04, 0, 680)
  } else {
    tone(420, 0.07, 'triangle', 0.035, 0, 310)
  }
}

/** 门洞开合：温和木质轻扣 */
export function playDoorSound(open: boolean): void {
  tone(open ? 280 : 210, 0.09, 'sine', 0.045, 0, open ? 360 : 145)
}

/** 家具落位吸附：低沉短促微缩模型落桌感 */
export function playDropSound(): void {
  tone(175, 0.085, 'sine', 0.05, 0, 110)
}

/** 一键场景触发：温和双音柔和弦 */
export function playSceneChord(): void {
  tone(523.25, 0.18, 'sine', 0.032, 0)
  tone(659.25, 0.22, 'sine', 0.032, 0.065)
}

/** 扫地机器人出发：轻快提示音 */
export function playRobotStart(): void {
  tone(440, 0.09, 'triangle', 0.035, 0)
  tone(587.33, 0.13, 'triangle', 0.035, 0.08)
}

/** P3R 刀锋选框轻击：短促清脆水滴玻璃音 */
export function playP3RBladeTick(): void {
  tone(920, 0.045, 'triangle', 0.022, 0, 1280)
}

/** P3R 水波切屏/碎玻璃转场：空灵水流扫频和弦 */
export function playP3RSweep(kind: 'arc' | 'shatter' | 'slash' = 'arc'): void {
  if (kind === 'shatter') {
    tone(740, 0.09, 'triangle', 0.03, 0, 1480)
    tone(1108.73, 0.14, 'sine', 0.026, 0.035, 1661.2)
    tone(554.37, 0.18, 'sine', 0.022, 0.06)
    return
  }
  if (kind === 'slash') {
    tone(660, 0.08, 'triangle', 0.026, 0, 1046.5)
    return
  }
  tone(392, 0.16, 'sine', 0.028, 0, 784)
  tone(587.33, 0.2, 'triangle', 0.02, 0.04, 880)
}
