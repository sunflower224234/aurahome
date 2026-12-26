import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronDown, Plus } from 'lucide-react'
import { useSmartHomeStore } from '../../stores/useSmartHomeStore'
import type { FloorPlanSnapshot } from '../../types/smarthome'

interface CatalogHeadingProps {
  floorplan: FloorPlanSnapshot | null
  runningCount: number
  onNewHome?: () => void
}

export function CatalogHeading({ floorplan, runningCount, onNewHome }: CatalogHeadingProps) {
  const plans = useSmartHomeStore((s) => s.plans)
  const busy = useSmartHomeStore((s) => s.loading || s.planSaving)
  const switchPlan = useSmartHomeStore((s) => s.switchPlan)
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const name = floorplan?.name ?? '暂无户型'
  const disabled = busy || (!plans.length && !onNewHome)

  if (open && disabled) setOpen(false)

  useLayoutEffect(() => {
    if (!open) return
    const list = menu.current!
    const current = list.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? list.querySelector('button')
    current?.focus()

    function closeOutside(event: Event) {
      const target = event.target
      if (target instanceof Node && !list.contains(target) && !trigger.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('focusin', closeOutside)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('focusin', closeOutside)
    }
  }, [open])

  function close() {
    setOpen(false)
    trigger.current?.focus()
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation()
    if (event.key === 'Tab' || event.key === 'Escape') {
      close()
      return
    }
    const items = Array.from(event.currentTarget.querySelectorAll('button'))
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    let next: number
    switch (event.key) {
      case 'ArrowDown': next = (index + 1) % items.length; break
      case 'ArrowUp': next = (index + items.length - 1) % items.length; break
      case 'Home': next = 0; break
      case 'End': next = items.length - 1; break
      default: return
    }
    event.preventDefault()
    items[next].focus()
  }

  return (
    <header className="catalog-heading">
      <h2 id="catalog-title" className="min-w-0 flex-1">
        <button type="button" ref={trigger} className="home-picker" disabled={disabled}
          aria-label={`切换户型，${name}`} aria-haspopup="menu" aria-expanded={open}
          aria-controls={open ? 'floorplan-menu' : undefined}
          onClick={() => setOpen(!open)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              setOpen(true)
            }
          }}>
          <span className="truncate" title={name}>{name}</span>
          <ChevronDown size={15} aria-hidden="true" />
        </button>
      </h2>
      <span className="catalog-running" data-active={runningCount > 0}>{runningCount} 台运行</span>
      {open && (
        <div id="floorplan-menu" ref={menu} role="menu" aria-label="户型" className="floorplan-menu" onKeyDown={navigate}>
          {plans.map((plan) => (
            <button type="button" key={plan.id} role="menuitemradio" tabIndex={-1}
              aria-checked={plan.id === floorplan?.id} onClick={() => {
                close()
                void switchPlan(plan.id)
              }}>
              {plan.name}
              {plan.id === floorplan?.id && <Check size={16} aria-hidden="true" />}
            </button>
          ))}
          {onNewHome && (
            <button type="button" role="menuitem" tabIndex={-1} onClick={() => {
              close()
              onNewHome()
            }}>
              <Plus size={15} aria-hidden="true" /> 新建空白户型
            </button>
          )}
        </div>
      )}
    </header>
  )
}
