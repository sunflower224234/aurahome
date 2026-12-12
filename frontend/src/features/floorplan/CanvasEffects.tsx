import { useEffect, useRef } from 'react'
import { Circle, Group, Layer, Line, Shape } from 'react-konva'
import type Konva from 'konva'
import type { DeviceProjection, PlacedFurniture, RobotPlanResponse, Room } from '../../types/smarthome'
import { roomClip } from './furnitureGeometry'

export type PoweredFixture = {
  item: PlacedFurniture
  state: DeviceProjection['current_state']
}

export function LampGlows({ room, lamps }: { room: Room; lamps: PoweredFixture[] }) {
  return (
    <Group clipFunc={roomClip(room.polygon)}>
      {lamps.map(({ item, state }) => {
        const brightness = Math.max(0.15, Number(state.brightness ?? 60) / 100)
        const warmth = Math.max(0, Math.min(1, 1 - (Number(state.color_temp ?? 4000) - 2700) / 3800))
        const radius = 92 + 148 * brightness
        const strength = Math.sqrt(brightness)
        const g = Math.round(226 - 30 * warmth)
        const b = Math.round(162 - 72 * warmth)
        const rgba = (a: number) => `rgba(255,${g},${b},${(a * strength).toFixed(3)})`

        return (
          <Group key={item.id} x={item.x_cm} y={item.y_cm}>
            {/* 大范围柔顺漫射光晕（模拟真实暖光洒在橡木地板上的自然衰减） */}
            <Circle
              radius={radius}
              fillRadialGradientStartRadius={0}
              fillRadialGradientEndRadius={radius}
              fillRadialGradientColorStops={[0, rgba(0.56), 0.36, rgba(0.36), 0.72, rgba(0.14), 1, rgba(0)]}
            />
            {/* 中心暖白高光核心 */}
            <Circle
              radius={radius * 0.48}
              fillRadialGradientStartRadius={0}
              fillRadialGradientEndRadius={radius * 0.48}
              fillRadialGradientColorStops={[0, `rgba(255,250,224,${(0.52 * strength).toFixed(3)})`, 0.5, rgba(0.22), 1, rgba(0)]}
            />
          </Group>
        )
      })}
    </Group>
  )
}

interface AirflowLayerProps {
  view: { x: number; y: number; scaleX: number; scaleY: number }
  rooms: Room[]
  units: PoweredFixture[]
}

export function AirflowLayer({ view, rooms, units }: AirflowLayerProps) {
  const layer = useRef<Konva.Layer>(null)
  const time = useRef(0)
  const active = units.length > 0

  useEffect(() => {
    if (!active) return
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    const tick = (now: number) => {
      time.current = now / 1000
      layer.current?.batchDraw()
      frame = requestAnimationFrame(tick)
    }
    const updateMotion = () => {
      cancelAnimationFrame(frame)
      if (motion.matches) {
        time.current = 0
        layer.current?.batchDraw()
      } else {
        frame = requestAnimationFrame(tick)
      }
    }
    updateMotion()
    motion.addEventListener('change', updateMotion)
    return () => {
      cancelAnimationFrame(frame)
      motion.removeEventListener('change', updateMotion)
    }
  }, [active])

  if (!active) return null

  return (
    <Layer ref={layer} {...view} listening={false}>
      {rooms.map((room) => (
        <Group key={room.id} clipFunc={roomClip(room.polygon)}>
          {units
            .filter(({ item }) => item.roomId === room.id)
            .map(({ item, state }) => (
              <Shape
                key={item.id}
                x={item.x_cm}
                y={item.y_cm}
                rotation={item.rot_deg}
                sceneFunc={(context) => {
                  const ctx = context._context
                  const heat = state.mode === 'heat'
                  const y0 = item.h_cm * 0.44
                  const length = Math.min(200, item.w_cm * 1.95)
                  const rgb = heat ? '240,162,72' : '116,184,218'
                  const alphaBase = heat ? 0.34 : 0.38

                  ctx.save()
                  // 羽毛级高斯柔化边缘，告别生硬蓝尺子感！
                  ctx.filter = 'blur(5px)'

                  for (const strand of [-1, 0, 1]) {
                    const phase = time.current * 1.1 + strand * 0.9
                    const sway = Math.sin(phase) * 9
                    const pulse = 0.84 + 0.16 * Math.cos(phase)
                    const endY = y0 + length * (strand === 0 ? 0.96 : 0.90)
                    const rootX = strand * item.w_cm * 0.22
                    const tipX = rootX + strand * length * 0.44 + sway
                    const rootW = item.w_cm * 0.085
                    const midW = item.w_cm * 0.14

                    const grad = ctx.createLinearGradient(rootX, y0, tipX, endY)
                    grad.addColorStop(0, `rgba(${rgb},${(alphaBase * 0.22 * pulse).toFixed(3)})`)
                    grad.addColorStop(0.22, `rgba(${rgb},${(alphaBase * pulse).toFixed(3)})`)
                    grad.addColorStop(0.65, `rgba(${rgb},${(alphaBase * 0.42 * pulse).toFixed(3)})`)
                    grad.addColorStop(1, `rgba(${rgb},0)`)

                    ctx.fillStyle = grad
                    ctx.beginPath()
                    ctx.moveTo(rootX - rootW, y0)
                    ctx.bezierCurveTo(
                      rootX - rootW + strand * 8,
                      y0 + length * 0.36,
                      tipX - midW,
                      endY - length * 0.22,
                      tipX,
                      endY,
                    )
                    ctx.bezierCurveTo(
                      tipX + midW,
                      endY - length * 0.22,
                      rootX + rootW + strand * 8,
                      y0 + length * 0.34,
                      rootX + rootW,
                      y0,
                    )
                    ctx.closePath()
                    ctx.fill()
                  }
                  ctx.restore()
                }}
              />
            ))}
        </Group>
      ))}
    </Layer>
  )
}

export function CleaningOverlay({
  width,
  height,
  cell,
  cleaned,
  trace,
  route,
}: {
  width: number
  height: number
  cell: number
  cleaned: [number, number][]
  trace: [number, number][]
  route: RobotPlanResponse | null
}) {
  const covered = new Set(cleaned.map(([row, col]) => row + ':' + col))

  return (
    <Group clipX={0} clipY={0} clipWidth={width} clipHeight={height}>
      {cleaned.length > 0 && (
        <Shape
          fill="rgba(72,188,150,0.16)"
          sceneFunc={(context, shape) => {
            context.beginPath()
            for (const [row, col] of cleaned) {
              const x = col * cell
              const y = row * cell
              const top = covered.has((row - 1) + ':' + col)
              const bottom = covered.has((row + 1) + ':' + col)
              const left = covered.has(row + ':' + (col - 1))
              const right = covered.has(row + ':' + (col + 1))
              const r = cell * 0.32
              const tl = top || left ? 0 : r
              const tr = top || right ? 0 : r
              const bl = bottom || left ? 0 : r
              const br = bottom || right ? 0 : r
              const endX = x + cell
              const endY = y + cell
              context.moveTo(x + tl, y)
              context.lineTo(endX - tr, y)
              context.quadraticCurveTo(endX, y, endX, y + tr)
              context.lineTo(endX, endY - br)
              context.quadraticCurveTo(endX, endY, endX - br, endY)
              context.lineTo(x + bl, endY)
              context.quadraticCurveTo(x, endY, x, endY - bl)
              context.lineTo(x, y + tl)
              context.quadraticCurveTo(x, y, x + tl, y)
              context.closePath()
            }
            context.fillStrokeShape(shape)
          }}
        />
      )}
      {route &&
        [route.coveragePath, route.returnPath].map((path, index) => (
          <Line
            key={index}
            points={path.flatMap(([row, col]) => [(col + 0.5) * route.grid.cellSizeCm, (row + 0.5) * route.grid.cellSizeCm])}
            stroke={index === 0 ? 'rgba(44,100,107,0.28)' : 'rgba(44,100,107,0.44)'}
            strokeWidth={1.3}
            dash={index === 0 ? [7, 6] : [3, 5]}
          />
        ))}
      {trace.length > 1 && (
        <Line
          points={trace.flat()}
          stroke="rgba(52,158,130,0.62)"
          strokeWidth={1.7}
          tension={0.22}
          lineCap="round"
          lineJoin="round"
        />
      )}
    </Group>
  )
}
