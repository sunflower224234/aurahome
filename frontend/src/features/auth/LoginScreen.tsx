import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUpRight, ChevronsRight, Eye, EyeOff, LoaderCircle } from 'lucide-react'
import { P3RBackdrop } from '../../components/P3RBackdrop'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import { TimeSelector } from '../../components/TimeSelector'
import { playDoorSound, playP3RBladeTick } from '../../utils/sound'
import './login.css'

const DEMO_ACCOUNTS = [
  { username: 'admin', password: 'admin123', label: '管理员' },
  { username: 'member', password: 'member123', label: '成员' },
  { username: 'guest', password: 'guest123', label: '访客' },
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

type EntryProps = { entering: boolean; onEntered: () => void }

function HouseEntrance({ entering, onEntered }: EntryProps) {
  const facade = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!entering) return
    const scene = facade.current!
    // In the 1440 × 810 artwork the lintel rises 17 units in 96, the sill rises 2.
    // Rectify both lines as the camera turns to face the door.
    const x = scene.clientWidth / 1440
    const y = scene.clientHeight / 810
    const shear = 9.5 * y / (96 * x)
    const depth = 15 / (121.5 * 96 * x)
    const height = Math.min(innerHeight * .74, innerWidth * 1.23)
    const zoomX = Math.max(3.6, height * .66 / (96 * x))
    const zoomY = height / (121.5 * y)
    const through = Math.max(innerWidth / (85 * x * zoomX), innerHeight / (110 * y * zoomY))
    scene.style.setProperty('--front', `scale(${zoomX}, ${zoomY}) matrix3d(1,${shear},0,${depth}, 0,1,0,0, 0,0,1,0, 0,0,0,1)`)
    scene.style.setProperty('--through', String(through))
  }, [entering])

  return (
    <div className="auth-landscape" ref={facade} aria-hidden="true" onAnimationEnd={(event) => {
      if (event.animationName === 'approach-home') onEntered()
    }}>
      <img src="/breeze-house.svg" alt="" fetchPriority="high" />
      <div className="auth-entrance">
        <svg className="auth-door" viewBox="0 0 96 131" preserveAspectRatio="none"
          onAnimationStart={(event) => { if (event.animationName === 'open-door') playDoorSound(true) }}>
          <defs>
            <linearGradient id="door-glass" x2=".14" y2="1">
              <stop stopColor="#075397" />
              <stop offset=".56" stopColor="#179dd8" />
              <stop offset="1" stopColor="#57dded" />
            </linearGradient>
            <clipPath id="door-pane"><path d="M4 20L69 9V125L4 127Z" /></clipPath>
          </defs>
          <path fill="#083673" d="M0 17L96 0V129L0 131Z" />
          <path fill="#1262a4" d="M2 19L94 3V127L2 129Z" />
          <g clipPath="url(#door-pane)">
            <path fill="url(#door-glass)" d="M0 0H70V131H0Z" />
            <path transform="translate(-124 -547)" fill="#92fbff" opacity=".38"
              d="M0 566L237 521L0 677ZM38 682L284 510L323 506L62 696Z" />
            <path className="auth-glint" fill="#fff" opacity=".3" d="M10 0H34L-13 131H-35Z" />
          </g>
          <path fill="#b7ffff" d="M4 20L5 20V127H4ZM69 9H70V125H69Z" />
          <path fill="#064084" d="M73 6L93 3V127L73 128Z" />
          <path fill="#021f4e" d="M77 50L89 48.5V94L77 95Z" />
          <g transform="matrix(1 -.12 0 1 0 10)">
            <g stroke="#9ef7ff" strokeWidth="1.1" fill="none">
              <path d="M81 56V54.5a2 2 0 0 1 4 0V56" className="auth-latch" />
              <rect x="80" y="56" width="6" height="4.6" rx=".7" />
            </g>
            <path className="auth-led" fill="#90caff" d="M79 63H87V64H79Z" />
          </g>
          <path fill="#488cc5" d="M80 69L83 67H86V90L82 92H80Z" />
          <path fill="white" d="M80 69H83V92H80Z" />
          <path fill="#99e6ff" d="M80 69L83 67H86L83 69Z" />
        </svg>
      </div>
    </div>
  )
}

export function LoginScreen({ entering, opening, onEntered }: EntryProps & { opening: boolean }) {
  const { login, authLoading, authError, timeOfDay } = useSmartHomeStore()
  const [showPassword, setShowPassword] = useState(false)

  useEffect(() => {
    if (!entering) return
    const skip = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopImmediatePropagation()
      onEntered()
    }
    window.addEventListener('keydown', skip, true)
    return () => window.removeEventListener('keydown', skip, true)
  }, [entering, onEntered])

  function navigate(event: React.KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-command]:enabled')]
    const index = items.indexOf(event.target as HTMLElement)
    if (index === -1) return
    event.preventDefault()
    const step = event.key === 'ArrowDown' ? 1 : -1
    items[(index + step + items.length) % items.length].focus()
    playP3RBladeTick()
  }

  return (
    <main className="auth-shell auth-coast" data-time={timeOfDay} data-entering={entering} data-opening={opening}>
      <HouseEntrance entering={opening} onEntered={onEntered} />
      {entering && (
        <button type="button" className="auth-skip" onClick={onEntered} aria-label="跳过进门动画">
          跳过 <ChevronsRight size={16} aria-hidden="true" />
        </button>
      )}
      <div className="auth-controls" inert={entering}>
        <TimeSelector className="auth-phase-bar" buttonClass="auth-phase" />

        <header className="auth-poster">
          <h1 aria-label="AuraHome">AURA<span>HOME</span></h1>
          <div className="auth-caption">智能家居控制系统</div>
        </header>

        <section className="auth-menu" aria-label="账号登录" onKeyDown={navigate}>
          <form
            aria-busy={authLoading}
            onSubmit={(event) => {
              event.preventDefault()
              playP3RBladeTick()
              const data = new FormData(event.currentTarget)
              void login(String(data.get('username')).trim(), String(data.get('password')))
            }}
          >
            <div className="auth-field auth-account">
              <input id="auth-username" name="username" data-command="" aria-label="用户名" placeholder=" "
                autoComplete="username" autoCapitalize="none" spellCheck={false} required />
              <label htmlFor="auth-username"><b lang="en">ACCOUNT</b>用户名</label>
            </div>
            <div className="auth-field auth-password">
              <input id="auth-password" name="password" data-command="" aria-label="密码" placeholder=" "
                type={showPassword ? 'text' : 'password'} autoComplete="current-password" required />
              <label htmlFor="auth-password"><b lang="en">PASSWORD</b>密码</label>
              <button
                type="button" className="auth-eye"
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
                onClick={() => setShowPassword(!showPassword)}
              >
                {showPassword ? <EyeOff size={22} aria-hidden="true" /> : <Eye size={22} aria-hidden="true" />}
              </button>
            </div>
            <button type="submit" data-command="" className="auth-submit" disabled={authLoading || entering}>
              <b aria-hidden="true" lang="en">LOG IN</b>
              <strong>{entering ? '进入中…' : authLoading ? '登录中…' : '登录'}</strong>
              {authLoading || entering ? <LoaderCircle className="auth-spinner" aria-hidden="true" /> : <ArrowUpRight aria-hidden="true" />}
            </button>
            {authError && <p className="auth-error" role="alert">{authError}</p>}
          </form>

          <div className="auth-demo-accounts" role="group" aria-labelledby="demo-title">
            <h2 id="demo-title">一键演示</h2>
            {DEMO_ACCOUNTS.map(({ username, password, label }) => (
              <button key={username} type="button" data-command="" className="auth-demo-account"
                disabled={authLoading}
                onClick={() => {
                  playP3RBladeTick()
                  void login(username, password)
                }}>
                {label}
              </button>
            ))}
          </div>
        </section>

        <footer className="auth-keys" aria-hidden="true">
          <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
          <span><kbd>Enter</kbd> 确认</span>
        </footer>
      </div>
    </main>
  )
}
