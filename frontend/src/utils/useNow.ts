import { useEffect, useState } from 'react'
import type { DeviceProjection } from '../types/smarthome'

// Override badges only change when a deadline passes.
export function useNow(devices: Record<string, DeviceProjection>) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let next = Infinity
    for (const { manual_override_until } of Object.values(devices)) {
      if (!manual_override_until) continue
      const expiry = Date.parse(manual_override_until)
      if (expiry > now) next = Math.min(next, expiry)
    }
    if (next === Infinity) return
    const timer = window.setTimeout(() => setNow(Date.now()), next - Date.now())
    return () => window.clearTimeout(timer)
  }, [devices, now])
  return now
}
