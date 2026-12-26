import { useRef, type ReactNode } from 'react'
import { Search, X } from 'lucide-react'

type Props = {
  label: string
  value: string
  onChange: (value: string) => void
  children?: ReactNode
}

export function SearchField({ label, value, onChange, children }: Props) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="glass-well catalog-search">
      <Search size={14} className="shrink-0 text-(--text-secondary)" aria-hidden="true" />
      <input ref={input} type="search" aria-label={label} placeholder={label} value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-w-0 w-full bg-transparent text-xs outline-none placeholder:text-(--text-secondary)" />
      {value && <button type="button" aria-label="清空搜索" onClick={() => {
        onChange('')
        input.current?.focus()
      }}>
        <X size={14} aria-hidden="true" />
      </button>}
      {children}
    </div>
  )
}
