import { Moon, Sun, Sunrise, Sunset } from 'lucide-react'
import { useSmartHomeStore } from '../stores/useSmartHomeStore'
import type { TimeOfDay } from '../types/smarthome'
import { PHASES } from '../utils/labels'
import { triggerP3RSparks, triggerP3RTransition } from '../utils/p3rMotion'

const icons = { morning: Sunrise, afternoon: Sun, sunset: Sunset, night: Moon }

export function TimeSelector({ className, buttonClass }: { className: string; buttonClass: string }) {
  const time = useSmartHomeStore((s) => s.timeOfDay)
  const select = useSmartHomeStore((s) => s.setTimeOfDay)
  return (
    <div className={className} role="group" aria-label="时段主题">
      {(Object.keys(PHASES) as TimeOfDay[]).map((id) => {
        const Icon = icons[id]
        const { label, word, num } = PHASES[id]
        return (
          <button key={id} type="button" className={buttonClass} aria-label={label} title={label}
            aria-pressed={time === id} onClick={(event) => {
              if (time === id) return
              triggerP3RSparks(event.clientX, event.clientY)
              triggerP3RTransition('arc-wipe', word, label, num)
              select(id)
            }}>
            <Icon size={14} aria-hidden="true" /><span>{label}</span>
          </button>
        )
      })}
    </div>
  )
}
