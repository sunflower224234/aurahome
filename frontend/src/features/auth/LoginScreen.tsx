import { useState } from 'react'
import { ArrowRight, Eye, EyeOff, LoaderCircle, Moon, ShieldCheck, Sun, Sunrise, Sunset, UserRound, Users } from 'lucide-react'
import { P3RBackdrop } from '../../components/P3RBackdrop'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { TimeOfDay } from '../../types/smarthome'
import { triggerP3RSparks, triggerP3RTransition } from '../../utils/p3rMotion'
import { playP3RBladeTick } from '../../utils/sound'

const DEMO_ACCOUNTS = [
  { username: 'admin', password: 'admin123', label: '管理员', Icon: ShieldCheck },
  { username: 'member', password: 'member123', label: '成员', Icon: Users },
  { username: 'guest', password: 'guest123', label: '访客', Icon: UserRound },
] as const

const PHASES: ReadonlyArray<readonly [TimeOfDay, string, string, string, typeof Sun]> = [
  ['morning', '晨光', 'MORNING', '07', Sunrise],
  ['afternoon', '午后', 'AFTERNOON', '03', Sun],
  ['sunset', '落日', 'EVENING', '18', Sunset],
  ['night', '夜晚', 'DARK HOUR', '00', Moon],
]

export function AuthSplash() {
  const timeOfDay = useSmartHomeStore((s) => s.timeOfDay)
  return (
    <main className="auth-shell auth-splash" data-time={timeOfDay} aria-label="AuraHome">
      <P3RBackdrop timeOfDay={timeOfDay} variant="auth" />
      <div className="auth-splash-inner">
        <div className="p3-logo-slash">AURAHOME</div>
        <p role="status">
          <LoaderCircle size={16} className="auth-spinner" aria-hidden="true" /> SYNCING
        </p>
      </div>
    </main>
  )
}

export function LoginScreen() {
  const { login, authLoading, authError, timeOfDay, setTimeOfDay } = useSmartHomeStore()
  const [showPassword, setShowPassword] = useState(false)
  const currentPhase = PHASES.find(([id]) => id === timeOfDay) ?? PHASES[1]

  const switchPhase = (
    id: TimeOfDay,
    label: string,
    en: string,
    code: string,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => {
    if (id === timeOfDay) return
    triggerP3RSparks(event.clientX, event.clientY)
    triggerP3RTransition('arc-wipe', en, label, code)
    setTimeOfDay(id)
  }

  return (
    <main className="auth-shell" data-time={timeOfDay}>
      <P3RBackdrop timeOfDay={timeOfDay} variant="auth" />

      <div className="auth-phase-bar" role="group" aria-label="时段主题">
        {PHASES.map(([id, label, en, code, Icon]) => (
          <button
            key={id}
            type="button"
            className="p3-phase-btn"
            aria-label={label}
            title={label}
            aria-pressed={timeOfDay === id}
            onClick={(event) => switchPhase(id, label, en, code, event)}
          >
            <Icon size={14} aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      <div className="auth-layout">
        <section className="auth-poster" aria-label="AuraHome">
          <div key={timeOfDay} className="auth-phase-tag p3-enter-blade">
            <span>{currentPhase[2]}</span>
            <i aria-hidden="true" />
            <span>{currentPhase[1]}</span>
          </div>

          <div className="auth-wordmark">
            <h1>
              <span className="auth-wordmark-top" data-text="AURA">AURA</span>
              <span className="auth-wordmark-accent" data-text="HOME">HOME</span>
            </h1>
            <div className="auth-slash-rule" aria-hidden="true" />
          </div>

          <div className="auth-emblem" aria-hidden="true">
            <svg viewBox="0 0 220 220" className="auth-emblem-svg">
              <circle className="p3-emblem-outer" cx="110" cy="110" r="92" fill="none" stroke="var(--p3-accent)" strokeWidth="2.5" strokeDasharray="34 12" />
              <circle className="p3-emblem-inner" cx="110" cy="110" r="66" fill="none" stroke="var(--p3-accent-2)" strokeWidth="1.6" strokeOpacity="0.85" strokeDasharray="48 16" />
              <polygon className="p3-emblem-tri" points="110,36 168,140 52,140" fill="none" stroke="var(--text-primary)" strokeWidth="2.6" />
              <polygon points="110,64 146,128 74,128" fill="var(--p3-accent)" fillOpacity="0.24" />
              <line x1="22" y1="140" x2="198" y2="82" stroke="var(--p3-crimson)" strokeWidth="3" />
            </svg>
            <span className="auth-emblem-code">{currentPhase[3]}</span>
          </div>
        </section>

        <section className="island auth-card" aria-labelledby="sign-in-title">
          <header className="auth-card-head">
            <h2 id="sign-in-title">账号登录</h2>
          </header>

          <form
            aria-busy={authLoading}
            onSubmit={(event) => {
              event.preventDefault()
              playP3RBladeTick()
              const data = new FormData(event.currentTarget)
              void login(String(data.get('username')).trim(), String(data.get('password')))
            }}
          >
            <label htmlFor="auth-username">用户名</label>
            <input
              id="auth-username"
              className="glass-field auth-input"
              name="username"
              autoComplete="username"
              required
            />

            <label htmlFor="auth-password">密码</label>
            <div className="auth-password">
              <input
                id="auth-password"
                className="glass-field auth-input"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                required
              />
              <button
                type="button"
                className="auth-eye"
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
                onClick={() => setShowPassword(!showPassword)}
              >
                {showPassword ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
              </button>
            </div>

            {authError && (
              <p className="auth-error" role="alert">
                {authError}
              </p>
            )}

            <button
              type="submit"
              className="glass-btn-primary auth-submit"
              disabled={authLoading}
              onClick={(event) => triggerP3RSparks(event.clientX, event.clientY)}
            >
              {authLoading ? (
                <>
                  <LoaderCircle size={16} className="auth-spinner" aria-hidden="true" /> 登录中…
                </>
              ) : (
                <>
                  登录 <ArrowRight size={17} aria-hidden="true" />
                </>
              )}
            </button>
          </form>

          <div className="auth-demo-accounts" role="group" aria-labelledby="demo-title">
            <h3 id="demo-title">演示登录</h3>
            {DEMO_ACCOUNTS.map(({ username, password, label, Icon }) => (
              <button
                key={username}
                type="button"
                className="auth-demo-account"
                disabled={authLoading}
                onClick={(event) => {
                  triggerP3RSparks(event.clientX, event.clientY)
                  playP3RBladeTick()
                  void login(username, password)
                }}
              >
                <Icon size={16} aria-hidden="true" />
                <strong>{label}</strong>
              </button>
            ))}
          </div>
        </section>
      </div>
    </main>
  )
}
