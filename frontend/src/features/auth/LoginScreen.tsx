import { useState } from 'react'
import { ArrowRight, Eye, EyeOff, KeyRound, LoaderCircle, ShieldCheck, UserRound, Users } from 'lucide-react'
import { P3RBackdrop } from '../../components/P3RBackdrop'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import { TimeSelector } from '../../components/TimeSelector'
import { PHASES } from '../../utils/labels'
import { triggerP3RSparks } from '../../utils/p3rMotion'
import { playP3RBladeTick } from '../../utils/sound'
import './login.css'

const DEMO_ACCOUNTS = [
  { username: 'admin', password: 'admin123', label: '管理员', Icon: ShieldCheck },
  { username: 'member', password: 'member123', label: '成员', Icon: Users },
  { username: 'guest', password: 'guest123', label: '访客', Icon: UserRound },
] as const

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
  const { login, authLoading, authError, timeOfDay } = useSmartHomeStore()
  const [showPassword, setShowPassword] = useState(false)

  return (
    <main className="auth-shell" data-time={timeOfDay}>
      <div className="auth-landscape" aria-hidden="true">
        <img src="/tidal-house.webp" alt="" fetchPriority="high" />
      </div>
      <div className="auth-cut" aria-hidden="true" />

      <TimeSelector className="auth-phase-bar" buttonClass="p3-phase-btn" />

      <header className="auth-poster">
        <h1 aria-label="AuraHome">AURA<span>HOME</span></h1>
        <div className="auth-caption">
          <span>智能家居控制系统</span>
          <b key={timeOfDay} className="p3-enter-blade">{PHASES[timeOfDay].word}</b>
        </div>
      </header>

      <section className="auth-card" aria-labelledby="sign-in-title">
        <header>
          <span aria-hidden="true" className="auth-type">SIGN IN</span>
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
          <div className="auth-field">
            <UserRound aria-hidden="true" size={19} />
            <input id="auth-username" name="username" aria-label="用户名" placeholder="用户名" autoComplete="username" required />
          </div>
          <div className="auth-field">
            <KeyRound aria-hidden="true" size={19} />
            <input
              id="auth-password" name="password" aria-label="密码" placeholder="密码"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password" required
            />
            <button
              type="button" className="auth-eye"
              aria-label={showPassword ? '隐藏密码' : '显示密码'}
              onClick={() => setShowPassword(!showPassword)}
            >
              {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
            </button>
          </div>
          {authError && <p className="auth-error" role="alert">{authError}</p>}
          <button
            type="submit" className="auth-submit" disabled={authLoading}
            onClick={(event) => triggerP3RSparks(event.clientX, event.clientY)}
          >
            {authLoading ? <><LoaderCircle size={18} className="auth-spinner" aria-hidden="true" />登录中…</>
              : <>登录 <ArrowRight size={22} aria-hidden="true" /></>}
          </button>
        </form>

        <div className="auth-demo-accounts" role="group" aria-labelledby="demo-title">
          <h3 id="demo-title">一键演示</h3>
          {DEMO_ACCOUNTS.map(({ username, password, label, Icon }) => (
            <button
              key={username} type="button" className="auth-demo-account"
              disabled={authLoading}
              onClick={(event) => {
                triggerP3RSparks(event.clientX, event.clientY)
                playP3RBladeTick()
                void login(username, password)
              }}
            >
              <Icon size={19} aria-hidden="true" />
              <strong>{label}</strong>
            </button>
          ))}
        </div>
      </section>
    </main>
  )
}
