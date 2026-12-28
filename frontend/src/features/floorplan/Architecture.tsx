import { Circle, Group, Line, Rect, Shape, Text } from 'react-konva'
import type { FloorPlanSnapshot, Opening, TimeOfDay, Wall } from '../../types/smarthome'
import { designWindows, roomClip } from './furnitureGeometry'
import type { WallSpan } from './furnitureGeometry'
import { BLUEPRINT_THEMES } from '../floorplan3d/blueprintCanvas3d'

function wallGeometry(wall: Wall) {
  const dx = wall.end.x_cm - wall.start.x_cm
  const dy = wall.end.y_cm - wall.start.y_cm
  return {
    length: Math.hypot(dx, dy),
    angle: Math.atan2(dy, dx) * 180 / Math.PI,
    width: Math.max(wall.thickness_cm, 15),
  }
}

function uniqueSorted(values: number[], tol = 12): number[] {
  const sorted = [...values].sort((a, b) => a - b)
  const out: number[] = []
  for (const v of sorted) {
    if (out.length === 0 || Math.abs(v - out[out.length - 1]) > tol) out.push(v)
  }
  return out
}

export function Floors({
  plan,
  width,
  height,
  timeOfDay = 'afternoon',
}: {
  plan: FloorPlanSnapshot
  width: number
  height: number
  timeOfDay?: TimeOfDay
}) {
  const theme = BLUEPRINT_THEMES[timeOfDay]
  const xMinor = Math.floor(width / 20)
  const yMinor = Math.floor(height / 20)

  return (
    <>
      {/* 统一蓝底建筑图纸底板 */}
      <Rect
        x={-6}
        y={-6}
        width={width + 12}
        height={height + 16}
        cornerRadius={4}
        fill={theme.paper}
        stroke={theme.axisLine}
        strokeWidth={1.6}
        shadowColor="rgba(0, 6, 24, 0.56)"
        shadowBlur={36}
        shadowOffsetY={12}
      />
      <Rect width={width} height={height} fill={theme.paper} />

      {plan.rooms.map((room) => (
        <Group key={room.id} clipFunc={roomClip(room.polygon)}>
          <Line
            points={room.polygon.flatMap(({ x_cm, y_cm }) => [x_cm, y_cm])}
            closed
            fill="rgba(255, 255, 255, 0.032)"
          />
        </Group>
      ))}

      {/* 20cm 细网格 + 100cm 主网格（与 3D 蓝图平面 1:1 一致） */}
      {Array.from({ length: xMinor + 1 }, (_, i) => (
        <Line key={`bx-${i}`} points={[i * 20, 0, i * 20, height]} stroke={i % 5 === 0 ? theme.gridMajor : theme.gridMinor} strokeWidth={1} />
      ))}
      {Array.from({ length: yMinor + 1 }, (_, i) => (
        <Line key={`by-${i}`} points={[0, i * 20, width, i * 20]} stroke={i % 5 === 0 ? theme.gridMajor : theme.gridMinor} strokeWidth={1} />
      ))}
    </>
  )
}

export function BlueprintAnnotations({
  plan,
  width,
  height,
  timeOfDay = 'afternoon',
}: {
  plan: FloorPlanSnapshot
  width: number
  height: number
  timeOfDay?: TimeOfDay
}) {
  const theme = BLUEPRINT_THEMES[timeOfDay]
  const xCoords = uniqueSorted([
    0, width,
    ...plan.walls.filter((w) => Math.abs(w.start.x_cm - w.end.x_cm) < 8 && w.start.x_cm <= width + 2).map((w) => w.start.x_cm),
  ])
  const yCoords = uniqueSorted([
    0, height,
    ...plan.walls.filter((w) => Math.abs(w.start.y_cm - w.end.y_cm) < 8 && w.start.y_cm <= height + 2).map((w) => w.start.y_cm),
  ])

  const dimY = -26
  const axisY = -56
  const dimX = -26
  const axisX = -56

  return (
    <Group listening={false}>
      {/* X 轴网（A, B, C...）与顶边尺寸链 */}
      {xCoords.map((x, idx) => (
        <Group key={`ax-${x}`}>
          <Line points={[x, axisY + 13, x, height + 14]} stroke={theme.axisLine} strokeWidth={1} dash={[10, 6, 3, 6]} />
          <Circle x={x} y={axisY} radius={13} fill={theme.axisBubbleFill} stroke={idx === 0 || idx === xCoords.length - 1 ? theme.accent : theme.ink} strokeWidth={1.6} />
          <Text x={x - 13} y={axisY - 7} width={26} align="center" text={String.fromCharCode(65 + idx)} fontSize={12} fontStyle="bold" fill={theme.ink} />
          <Line points={[x - 5, dimY + 5, x + 5, dimY - 5]} stroke={theme.accent} strokeWidth={1.6} />
          {idx > 0 && (
            <Text
              x={(xCoords[idx - 1] + x) / 2 - 36}
              y={dimY - 17}
              width={72}
              align="center"
              text={`${((x - xCoords[idx - 1]) / 100).toFixed(2)}m`}
              fontSize={12}
              fontStyle="bold"
              fill={theme.ink}
            />
          )}
        </Group>
      ))}
      <Line points={[-6, dimY, width + 6, dimY]} stroke={theme.accent} strokeWidth={1.4} />

      {/* Y 轴网（1, 2, 3...）与左侧尺寸链 */}
      {yCoords.map((y, idx) => (
        <Group key={`ay-${y}`}>
          <Line points={[axisX + 13, y, width + 14, y]} stroke={theme.axisLine} strokeWidth={1} dash={[10, 6, 3, 6]} />
          <Circle x={axisX} y={y} radius={13} fill={theme.axisBubbleFill} stroke={idx === 0 || idx === yCoords.length - 1 ? theme.accent : theme.ink} strokeWidth={1.6} />
          <Text x={axisX - 13} y={y - 7} width={26} align="center" text={String(idx + 1)} fontSize={12} fontStyle="bold" fill={theme.ink} />
          <Line points={[dimX - 5, y + 5, dimX + 5, y - 5]} stroke={theme.accent} strokeWidth={1.6} />
          {idx > 0 && (
            <Group x={dimX - 18} y={(yCoords[idx - 1] + y) / 2} rotation={-90}>
              <Text x={-36} y={-6} width={72} align="center" text={`${((y - yCoords[idx - 1]) / 100).toFixed(2)}m`} fontSize={12} fontStyle="bold" fill={theme.ink} />
            </Group>
          )}
        </Group>
      ))}
      <Line points={[dimX, -6, dimX, height + 6]} stroke={theme.accent} strokeWidth={1.4} />

      {/* 右下角建筑图纸角签 */}
      <Text
        x={width - 280}
        y={height + 16}
        width={280}
        align="right"
        text={`AURAHOME // PLAN 1:50 · ${(width / 100).toFixed(1)}×${(height / 100).toFixed(1)}M`}
        fontSize={12}
        fontStyle="bold"
        fill={theme.inkMuted}
      />
    </Group>
  )
}

function WallRail({ start, end, width, timeOfDay }: WallSpan & { width: number; timeOfDay: TimeOfDay }) {
  const half = width / 2
  const theme = BLUEPRINT_THEMES[timeOfDay]
  return (
    <>
      <Line
        points={[start, 0, end, 0]}
        stroke={theme.wallFill}
        strokeWidth={width}
        lineCap="butt"
        shadowColor={theme.lightSheet ? 'rgba(20,18,16,0.22)' : 'rgba(0,0,0,0.45)'}
        shadowBlur={10}
        shadowOffsetY={4}
      />
      <Line points={[start, -half + 1.2, end, -half + 1.2]} stroke={theme.wallStroke} strokeWidth={2} />
      <Line points={[start, half - 1.2, end, half - 1.2]} stroke={theme.wallStroke} strokeWidth={2} />
    </>
  )
}

function WindowFrame({ start, end, width, timeOfDay }: WallSpan & { width: number; timeOfDay: TimeOfDay }) {
  const half = width / 2
  const theme = BLUEPRINT_THEMES[timeOfDay]
  return (
    <Group x={start}>
      <Rect
        y={-half}
        width={end - start}
        height={width}
        fill={theme.paper}
        stroke={theme.wallStroke}
        strokeWidth={1.6}
      />
      {[-0.22, 0.22].map((offset) => (
        <Line
          key={offset}
          points={[0, width * offset, end - start, width * offset]}
          stroke={theme.ink}
          strokeWidth={1.4}
        />
      ))}
      {[0, 0.5, 1].map((fraction) => (
        <Rect
          key={fraction}
          x={(end - start) * fraction - 2}
          y={-half - 1}
          width={4}
          height={width + 2}
          fill={theme.wallStroke}
        />
      ))}
    </Group>
  )
}

export function Walls({ plan, timeOfDay = 'afternoon' }: { plan: FloorPlanSnapshot; timeOfDay?: TimeOfDay }) {
  const theme = BLUEPRINT_THEMES[timeOfDay]
  return plan.walls.map((wall) => {
    const { length, angle, width } = wallGeometry(wall)
    if (wall.kind === 'railing') return <Group key={wall.id} x={wall.start.x_cm} y={wall.start.y_cm} rotation={angle}>
      <Line points={[0, 0, length, 0]} stroke={theme.wallStroke} strokeWidth={4} />
      <Line points={[0, 0, length, 0]} stroke={theme.accent} strokeWidth={2} dash={[10, 5]} />
    </Group>
    const doors = plan.openings
      .filter((opening) => opening.wallId === wall.id)
      .map((opening) => ({ start: opening.start_offset_cm, end: opening.end_offset_cm }))
    const windows = designWindows(wall, plan, length, doors)
    const gaps = [...doors, ...windows].sort((a, b) => a.start - b.start)
    const rails = gaps.map((gap, index) => ({
      start: index === 0 ? -width / 2 : gaps[index - 1].end,
      end: gap.start,
    }))
    rails.push({ start: gaps.at(-1)?.end ?? -width / 2, end: length + width / 2 })

    return (
      <Group key={wall.id} x={wall.start.x_cm} y={wall.start.y_cm} rotation={angle}>
        {rails
          .filter(({ start, end }) => end > start)
          .map((rail) => (
            <WallRail key={rail.start} {...rail} width={width} timeOfDay={timeOfDay} />
          ))}
        {windows.map((window) => (
          <WindowFrame key={window.start} {...window} width={width} timeOfDay={timeOfDay} />
        ))}
      </Group>
    )
  })
}

export function Door({
  opening,
  wall,
  hovered,
  timeOfDay = 'afternoon',
}: {
  opening: Opening
  wall: Wall
  hovered: boolean
  timeOfDay?: TimeOfDay
}) {
  const { angle, width } = wallGeometry(wall)
  const span = opening.end_offset_cm - opening.start_offset_cm
  const theme = BLUEPRINT_THEMES[timeOfDay]
  const leafInk = hovered ? theme.ink : theme.accent

  return (
    <Group x={wall.start.x_cm} y={wall.start.y_cm} rotation={angle}>
      <Group x={opening.start_offset_cm}>
        <Rect x={-3} y={-17} width={span + 6} height={34} fill="transparent" />
        <Rect y={-width / 2 + 1} width={span} height={width - 2} fill={theme.paper} opacity={0.92} listening={false} />
        <Line
          points={[0, -width / 2, 0, width / 2, span, width / 2, span, -width / 2]}
          stroke={theme.wallStroke}
          strokeWidth={1.3}
          listening={false}
        />
        {opening.kind === 'sliding' ? <>
          <Line points={[span / 2, 3, span, 3]} stroke={leafInk} strokeWidth={3} />
          <Line points={opening.is_open ? [span / 2, -3, span, -3] : [0, -3, span / 2, -3]} stroke={leafInk} strokeWidth={3} />
        </> : <>
        <Shape
          stroke={theme.doorArc}
          strokeWidth={hovered ? 2 : 1.5}
          dash={[6, 4]}
          listening={false}
          sceneFunc={(context, shape) => {
            context.beginPath()
            context.arc(0, 0, span, opening.direction === 'right' ? Math.PI/2 : -Math.PI/2, 0, opening.direction === 'right')
            context.strokeShape(shape)
          }}
        />
        <Shape
          stroke={leafInk}
          strokeWidth={hovered ? 3.2 : 2.5}
          hitStrokeWidth={14}
          sceneFunc={(context, shape) => {
            context.beginPath()
            context.moveTo(0, 0)
            context.lineTo(opening.is_open ? 0 : span, opening.is_open ? (opening.direction === 'right' ? span : -span) : 0)
            context.strokeShape(shape)
          }}
        />
        <Rect x={-2.5} y={-2.5} width={5} height={5} cornerRadius={2.5} fill={leafInk} listening={false} />
        </>}
        {hovered && (
          <Group x={span / 2} rotation={-angle} listening={false}>
            <Rect
              x={-18}
              y={-13}
              width={36}
              height={26}
              cornerRadius={6}
              fill="#ffffff"
              stroke={theme.accent}
              strokeWidth={1.6}
              shadowColor={theme.accent}
              shadowBlur={0}
              shadowOffsetX={3}
              shadowOffsetY={3}
            />
            <Text
              x={-18}
              y={-13}
              width={36}
              height={26}
              align="center"
              verticalAlign="middle"
              text={opening.is_open ? '开' : '关'}
              fontSize={12}
              fontStyle="bold"
              fill="#051133"
            />
          </Group>
        )}
      </Group>
    </Group>
  )
}
