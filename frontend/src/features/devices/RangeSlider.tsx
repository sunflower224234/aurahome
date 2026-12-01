import type { CSSProperties, ComponentProps } from 'react'

type RangeSliderProps = Omit<ComponentProps<'input'>, 'type' | 'min' | 'max' | 'value'> & {
  min: number
  max: number
  value: number
}

export function RangeSlider({ min, max, value, style, ...input }: RangeSliderProps) {
  const progress = max > min ? Math.min(100, Math.max(0, (value - min) / (max - min) * 100)) : 0
  return (
    <input
      {...input}
      type="range"
      min={min}
      max={max}
      value={value}
      style={{ ...style, '--range-progress': progress + '%' } as CSSProperties}
    />
  )
}
