import { Cpu } from 'lucide-react'
import type { DeviceProjection } from '../../types/smarthome'

/** The illustration follows confirmed device state, never a pending command. */
export function DevicePortrait({ device }: { device: DeviceProjection }) {
  const { type_code: kind, current_state: state } = device
  const online = device.online_status === 'online'
  const powered = online && state.power === true
  const lift = kind === 'curtain' ? Number(state.open_percent) / 100 : 0
  const light = powered ? 'var(--beam)' : '#8ba5db'
  return (
    <svg className="device-portrait" viewBox="0 0 120 110" fill="none" aria-hidden="true">
      <circle cx="60" cy="55" r="47" stroke="currentColor" opacity=".46" strokeDasharray="72 5 4 12" />
      <circle cx="60" cy="55" r="39" stroke="currentColor" opacity=".48" strokeDasharray="1 4" />
      <path d="M5 74h11m-5-6v11m90-50h12m-6-6v12" stroke="currentColor" strokeWidth="2" />
      {kind === 'lamp' ? <g transform="rotate(14 60 55)">
        {powered && <g stroke="var(--beam)" strokeWidth="4" strokeLinecap="round">
          <path d="M60 5v6M26 19l6 6M94 19l-6 6M13 48h6M101 48h6M24 75l6-5M96 75l-6-5" />
        </g>}
        <path fill={light} stroke="white" strokeWidth="3"
          d="M48 77c0-11-14-13-14-32a26 26 0 1 1 52 0c0 19-14 21-14 32z" />
        <path d="M43 42q1-10 12-14" stroke="white" strokeWidth="5" strokeLinecap="round" />
        <path d="M56 78V58l-7-10 11 4 11-4-7 10v20" stroke="#0a3176" strokeWidth="2.5" strokeLinejoin="round" />
        <path d="M46 80h28M47 86h26M50 92h20M56 98h8" stroke="white" strokeLinecap="round" strokeWidth="4" />
      </g> : kind === 'ac' ? <g transform="skewY(-10) translate(0 10)">
        <path d="M9 35l14-9h87l-11 9z" fill="#92dfff" />
        <path d="M99 35l11-9v33l-11 9z" fill="#89aaee" />
        <rect x="9" y="35" width="90" height="33" rx="3" fill="white" />
        <path d="M15 64h78l-3-7H18z" fill="#143987" />
        <rect x="78" y="41" width="14" height="5" rx="2" fill={light} />
        {powered && <path d="M32 74q0 11-9 13m28-13q0 16-10 19m30-19q0 10-6 14" stroke={light} strokeWidth="4" strokeLinecap="round" />}
      </g> : kind === 'curtain' ? <g>
        <path d="M24 24h72v61H24z" fill="#043387" stroke="#89e4ff" strokeWidth="4"/>
        <path d="M60 25v59M25 54h71" stroke="#89e4ff" strokeWidth="3"/>
        <circle cx="72" cy="41" r="7" fill="var(--beam)" />
        {[false,true].map((flip) => <g key={String(flip)} transform={flip ? 'translate(120 0) scale(-1 1)' : ''}>
          <g transform={'translate(20 0) scale(' + (1 - .8 * lift) + ' 1)'}>
            <path d="M0 22h40v70l-10-4-10 5-10-5-10 4z" fill="white"/>
            <path d="M10 27v61l10 5V27m10 0v61l8 3V27" fill="#b2d7ff"/>
          </g>
        </g>)}
        <path d="M14 22h92" stroke="white" strokeWidth="5" strokeLinecap="round"/>
      </g> : kind === 'robot' ? <g transform="rotate(-12 60 55)">
        <ellipse cx="60" cy="64" rx="44" ry="26" fill="#94b1ef"/>
        <ellipse cx="60" cy="58" rx="44" ry="26" fill="#0b275d"/>
        <ellipse cx="60" cy="52" rx="44" ry="26" fill="white"/>
        <ellipse cx="65" cy="47" rx="16" ry="10" fill="#849add"/>
        <ellipse cx="65" cy="42" rx="16" ry="10" fill="white" stroke="#467bcc" strokeWidth="2"/>
        <path d="M35 56h10" stroke="#007cca" strokeWidth="4" strokeLinecap="round"/>
      </g> : <Cpu x="29" y="24" width="62" height="62" color="white" />}
    </svg>
  )
}
