import { Group, Line, Rect, Shape, Text } from 'react-konva'
import type { FloorPlanSnapshot, Opening, Wall } from '../../types/smarthome'
import type Konva from 'konva'
import { getFloorPattern, materialForRoom } from './floorTextures'
import { roomFloorAssetKey, type PbrAssetKey } from './pbrAssets'
import { designWindows } from './furnitureGeometry'
import type { WallSpan } from './furnitureGeometry'

export function roomClip(polygon: FloorPlanSnapshot['rooms'][number]['polygon']) {
  return (context: Konva.Context) => {
    const [first, ...rest] = polygon
    context.beginPath()
    context.moveTo(first.x_cm, first.y_cm)
    for (const point of rest) context.lineTo(point.x_cm, point.y_cm)
    context.closePath()
  }
}

function wallGeometry(wall: Wall) {
  const dx = wall.end.x_cm - wall.start.x_cm
  const dy = wall.end.y_cm - wall.start.y_cm
  return {
    length: Math.hypot(dx, dy),
    angle: Math.atan2(dy, dx) * 180 / Math.PI,
    width: Math.max(wall.thickness_cm, 15),
  }
}

export function Floors({
  plan,
  width,
  height,
  assets,
}: {
  plan: FloorPlanSnapshot
  width: number
  height: number
  assets: Partial<Record<PbrAssetKey, HTMLImageElement>>
}) {
  return (
    <>
      {/* 建筑微缩沙盘厚底板与真实桌面软投影 */}
      <Rect
        x={-5}
        y={-5}
        width={width + 10}
        height={height + 16}
        cornerRadius={4}
        fill="#c6beb0"
        shadowColor="rgba(22,30,36,0.22)"
        shadowBlur={40}
        shadowOffsetY={14}
      />
      <Rect width={width} height={height} fill="#e6decf" />

      {plan.rooms.map((room, index) => {
        const key = roomFloorAssetKey(room.name, index)
        const pbrImg = assets[key]
        const fallbackImg = getFloorPattern(materialForRoom(room.name, index)) as unknown as HTMLImageElement
        const patternScale = key === 'floor_oak' ? 0.56 : key === 'floor_carpet' ? 0.58 : 0.64

        const xs = room.polygon.map((p) => p.x_cm)
        const ys = room.polygon.map((p) => p.y_cm)
        const minX = Math.min(...xs)
        const maxX = Math.max(...xs)
        const minY = Math.min(...ys)
        const maxY = Math.max(...ys)
        const rw = maxX - minX
        const rh = maxY - minY
        const aoDepth = Math.min(64, Math.min(rw, rh) * 0.24)

        return (
          <Group key={room.id} clipFunc={roomClip(room.polygon)}>
            {/* PBR 真实材质地板贴图 */}
            <Line
              points={room.polygon.flatMap(({ x_cm, y_cm }) => [x_cm, y_cm])}
              closed
              fillPatternImage={pbrImg ?? fallbackImg}
              fillPatternScale={{ x: patternScale, y: patternScale }}
            />

            {/* 房间四面墙脚全局环境光遮蔽（Ambient Occlusion），赋予 V-Ray 级真实空间深邃感 */}
            {/* 北墙 AO（主光源从左上来，北墙与西墙内阴影略深） */}
            <Rect
              x={minX}
              y={minY}
              width={rw}
              height={aoDepth * 1.15}
              fillLinearGradientStartPoint={{ x: 0, y: 0 }}
              fillLinearGradientEndPoint={{ x: 0, y: aoDepth * 1.15 }}
              fillLinearGradientColorStops={[0, 'rgba(34,28,20,0.20)', 0.45, 'rgba(34,28,20,0.07)', 1, 'rgba(34,28,20,0)']}
            />
            {/* 西墙 AO */}
            <Rect
              x={minX}
              y={minY}
              width={aoDepth * 1.05}
              height={rh}
              fillLinearGradientStartPoint={{ x: 0, y: 0 }}
              fillLinearGradientEndPoint={{ x: aoDepth * 1.05, y: 0 }}
              fillLinearGradientColorStops={[0, 'rgba(34,28,20,0.17)', 0.48, 'rgba(34,28,20,0.055)', 1, 'rgba(34,28,20,0)']}
            />
            {/* 南墙 AO */}
            <Rect
              x={minX}
              y={maxY - aoDepth * 0.9}
              width={rw}
              height={aoDepth * 0.9}
              fillLinearGradientStartPoint={{ x: 0, y: aoDepth * 0.9 }}
              fillLinearGradientEndPoint={{ x: 0, y: 0 }}
              fillLinearGradientColorStops={[0, 'rgba(34,28,20,0.13)', 0.5, 'rgba(34,28,20,0.04)', 1, 'rgba(34,28,20,0)']}
            />
            {/* 东墙 AO */}
            <Rect
              x={maxX - aoDepth * 0.9}
              y={minY}
              width={aoDepth * 0.9}
              height={rh}
              fillLinearGradientStartPoint={{ x: aoDepth * 0.9, y: 0 }}
              fillLinearGradientEndPoint={{ x: 0, y: 0 }}
              fillLinearGradientColorStops={[0, 'rgba(34,28,20,0.13)', 0.5, 'rgba(34,28,20,0.04)', 1, 'rgba(34,28,20,0)']}
            />

            {/* 窗边自然天光漫反射高光（柔和提亮室内中央） */}
            <Rect
              x={minX}
              y={minY}
              width={rw}
              height={rh}
              fillRadialGradientStartPoint={{ x: rw * 0.42, y: rh * 0.35 }}
              fillRadialGradientEndPoint={{ x: rw * 0.42, y: rh * 0.35 }}
              fillRadialGradientStartRadius={0}
              fillRadialGradientEndRadius={Math.max(rw, rh) * 0.65}
              fillRadialGradientColorStops={[0, 'rgba(255,252,244,0.16)', 0.65, 'rgba(255,252,244,0.04)', 1, 'rgba(255,252,244,0)']}
            />
          </Group>
        )
      })}
    </>
  )
}

function WallRail({ start, end, width }: WallSpan & { width: number }) {
  const half = width / 2
  return (
    <>
      <Line
        points={[start, 3.5, end, 3.5]}
        stroke="#303f48"
        strokeWidth={width + 3}
        lineCap="butt"
        shadowColor="rgba(16,24,30,0.34)"
        shadowBlur={18}
        shadowOffsetX={4}
        shadowOffsetY={7}
      />
      <Line points={[start, 0, end, 0]} stroke="#455661" strokeWidth={width} lineCap="butt" />
      <Line points={[start, -half + 1.4, end, -half + 1.4]} stroke="#8c9ba3" strokeWidth={1.6} opacity={0.78} />
      <Line points={[start, half - 1.4, end, half - 1.4]} stroke="#27363e" strokeWidth={1.6} opacity={0.62} />
    </>
  )
}

function WindowFrame({ start, end, width }: WallSpan & { width: number }) {
  const half = width / 2
  return (
    <Group x={start}>
      <Rect
        y={-half}
        width={end - start}
        height={width}
        fill="#dce0db"
        stroke="#b4bab5"
        strokeWidth={1.4}
        shadowColor="#4b5148"
        shadowOpacity={0.24}
        shadowBlur={7}
        shadowOffsetY={3}
      />
      {[-0.32, -0.12, 0.12, 0.32].map((offset, index) => (
        <Line
          key={offset}
          points={[0, width * offset, end - start, width * offset]}
          stroke={index % 2 ? '#faf9f3' : '#a8b3b1'}
          strokeWidth={index % 2 ? 2.4 : 1.2}
        />
      ))}
      {[0, 0.5, 1].map((fraction) => (
        <Rect
          key={fraction}
          x={(end - start) * fraction - 2}
          y={-half - 1}
          width={4}
          height={width + 2}
          fill="#f5f3ec"
          stroke="#aeb5af"
          strokeWidth={0.9}
        />
      ))}
    </Group>
  )
}

export function Walls({ plan }: { plan: FloorPlanSnapshot }) {
  return plan.walls.map((wall) => {
    const { length, angle, width } = wallGeometry(wall)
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
            <WallRail key={rail.start} {...rail} width={width} />
          ))}
        {windows.map((window) => (
          <WindowFrame key={window.start} {...window} width={width} />
        ))}
      </Group>
    )
  })
}

export function Door({ opening, wall, hovered }: { opening: Opening; wall: Wall; hovered: boolean }) {
  const { angle, width } = wallGeometry(wall)
  const span = opening.end_offset_cm - opening.start_offset_cm
  const ink = hovered ? '#2c646b' : '#534f46'

  return (
    <Group x={wall.start.x_cm} y={wall.start.y_cm} rotation={angle}>
      <Group x={opening.start_offset_cm}>
        <Rect x={-3} y={-17} width={span + 6} height={34} fill="transparent" />
        <Rect y={-width / 2 + 1} width={span} height={width - 2} fill="#dcd0bc" opacity={0.55} listening={false} />
        <Line
          points={[0, -width / 2, 0, width / 2, span, width / 2, span, -width / 2]}
          stroke="#9e8e78"
          strokeWidth={1.1}
          listening={false}
        />
        <Shape
          stroke={ink}
          strokeWidth={hovered ? 2 : 1.3}
          hitStrokeWidth={12}
          sceneFunc={(context, shape) => {
            context.beginPath()
            context.moveTo(0, 0)
            context.lineTo(opening.is_open ? 0 : span, opening.is_open ? -span : 0)
            context.moveTo(0, -span)
            context.arc(0, 0, span, -Math.PI / 2, 0)
            context.strokeShape(shape)
          }}
        />
        <Rect x={-2} y={-2} width={4} height={4} cornerRadius={2} fill={ink} listening={false} />
        {hovered && (
          <Group x={span / 2} rotation={-angle} listening={false}>
            <Rect
              x={-18}
              y={-13}
              width={36}
              height={26}
              cornerRadius={13}
              fill="#fffdf8"
              stroke="#b6ceca"
              shadowColor="#385957"
              shadowBlur={8}
              shadowOffsetY={2}
              shadowOpacity={0.2}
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
              fill="#2c646b"
            />
          </Group>
        )}
      </Group>
    </Group>
  )
}
