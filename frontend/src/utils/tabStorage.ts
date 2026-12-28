// Some browser policies block even reading window.sessionStorage. Keep fallback
// values private to this page, never in localStorage shared across tabs.
const pending = new Map<string, string | null>()

export function readTabValue(key: string): string | null {
  if (pending.has(key)) return pending.get(key) ?? null
  try {
    return sessionStorage.getItem(key)
  } catch {
    return null
  }
}

export function writeTabValue(key: string, value: string | null): boolean {
  try {
    if (value === null) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, value)
    pending.delete(key)
    return true
  } catch {
    // A failed update must not expose the previous account token or draft.
    pending.set(key, value)
    try {
      sessionStorage.removeItem(key)
      if (value === null) pending.delete(key)
    } catch {
      // A null entry masks an inaccessible value if storage becomes readable again.
    }
    return false
  }
}
