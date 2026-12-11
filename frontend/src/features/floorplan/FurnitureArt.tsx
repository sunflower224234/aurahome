import { Circle, Group, Line, Rect } from 'react-konva'
import type { DeviceProjection, PlacedFurniture } from '../../types/smarthome'
import type { PbrAssetKey } from './pbrAssets'

interface FurnitureArtProps {
  item: PlacedFurniture
  state?: DeviceProjection['current_state']
  lifted: boolean
  assets: Partial<Record<PbrAssetKey, HTMLImageElement>>
}

const WHITE_FILL = '#f2f7ff'
const WHITE_SHADE = '#dce8fb'
const INK_STROKE = '#143884'
const INK_DETAIL = '#4f78c4'

function baseShadow(lifted: boolean) {
  return lifted
    ? { shadowColor: 'rgba(0, 8, 34, 0.56)', shadowBlur: 18, shadowOffsetX: 4, shadowOffsetY: 10 }
    : { shadowColor: 'rgba(2, 10, 36, 0.42)', shadowBlur: 8, shadowOffsetX: 1, shadowOffsetY: 4 }
}

/**
 * 蓝底白模（Architectural Blueprint White-Model）2D 家具渲染：
 * 统一采用纯白建筑素模体块 + 深蓝建筑线稿折痕，与 3D 折纸白陶素模一脉相承。
 */
export function FurnitureArt({ item, state, lifted }: FurnitureArtProps) {
  const { w_cm: w, h_cm: h, type_code: code } = item
  const shadow = baseShadow(lifted)

  if (code === 'sofa') {
    const backH = h * 0.24
    const armW = Math.min(20, w * 0.1)
    return (
      <Group x={-w / 2} y={-h / 2}>
        <Rect width={w} height={h} cornerRadius={6} fill={WHITE_FILL} stroke={INK_STROKE} strokeWidth={1.8} {...shadow} />
        <Rect x={2} y={2} width={w - 4} height={backH} cornerRadius={4} fill={WHITE_SHADE} stroke={INK_DETAIL} strokeWidth={1.1} />
        <Rect x={2} y={2} width={armW} height={h - 4} cornerRadius={4} fill={WHITE_SHADE} stroke={INK_DETAIL} strokeWidth={1.1} />
        <Rect x={w - armW - 2} y={2} width={armW} height={h - 4} cornerRadius={4} fill={WHITE_SHADE} stroke={INK_DETAIL} strokeWidth={1.1} />
        <Line points={[armW + (w - armW * 2) / 3, backH + 2, armW + (w - armW * 2) / 3, h - 3]} stroke={INK_DETAIL} strokeWidth={1.15} />
        <Line points={[armW + ((w - armW * 2) * 2) / 3, backH + 2, armW + ((w - armW * 2) * 2) / 3, h - 3]} stroke={INK_DETAIL} strokeWidth={1.15} />
      </Group>
    )
  }

  if (code === 'bed') {
    const pillowW = w * 0.36
    const pillowH = h * 0.14
    const sideW = 28
    const sideH = 34
    return (
      <Group x={-w / 2} y={-h / 2}>
        {/* 两侧极简白模床头柜 */}
        <Rect x={-sideW - 6} y={6} width={sideW} height={sideH} cornerRadius={3} fill={WHITE_SHADE} stroke={INK_STROKE} strokeWidth={1.4} {...shadow} />
        <Rect x={w + 6} y={6} width={sideW} height={sideH} cornerRadius={3} fill={WHITE_SHADE} stroke={INK_STROKE} strokeWidth={1.4} {...shadow} />
        {/* 床体白模 */}
        <Rect width={w} height={h} cornerRadius={6} fill={WHITE_FILL} stroke={INK_STROKE} strokeWidth={1.8} {...shadow} />
        {/* 床头板 */}
        <Rect x={2} y={2} width={w - 4} height={11} cornerRadius={3} fill={WHITE_SHADE} stroke={INK_DETAIL} strokeWidth={1} />
        {/* 双枕头 */}
        <Rect x={w * 0.1} y={18} width={pillowW} height={pillowH} cornerRadius={5} fill="#ffffff" stroke={INK_DETAIL} strokeWidth={1.15} />
        <Rect x={w * 0.54} y={18} width={pillowW} height={pillowH} cornerRadius={5} fill="#ffffff" stroke={INK_DETAIL} strokeWidth={1.15} />
        {/* 翻折被面层次 */}
        <Rect x={3} y={h * 0.34} width={w - 6} height={h * 0.64} cornerRadius={4} fill={WHITE_SHADE} stroke={INK_DETAIL} strokeWidth={1.1} />
        <Line points={[3, h * 0.44, w - 3, h * 0.44]} stroke={INK_STROKE} strokeWidth={1.1} dash={[6, 4]} />
      </Group>
    )
  }

  if (code === 'table') {
    const isDesk = item.name.includes('书桌')
    if (isDesk) {
      return (
        <Group x={-w / 2} y={-h / 2}>
          {/* 弧背白模书椅 */}
          <Circle x={w / 2} y={-16} radius={18} fill={WHITE_SHADE} stroke={INK_STROKE} strokeWidth={1.5} {...shadow} />
          <Rect width={w} height={h} cornerRadius={4} fill={WHITE_FILL} stroke={INK_STROKE} strokeWidth={1.8} {...shadow} />
          <Rect x={6} y={6} width={w - 12} height={h - 12} cornerRadius={2} stroke={INK_DETAIL} strokeWidth={1} />
          {/* 桌面显示器白模 */}
          <Rect x={w * 0.32} y={h * 0.28} width={w * 0.36} height={h * 0.36} cornerRadius={2} fill="#ffffff" stroke={INK_DETAIL} strokeWidth={1.15} />
        </Group>
      )
    }
    return (
      <Group x={-w / 2} y={-h / 2}>
        <Rect width={w} height={h} cornerRadius={5} fill={WHITE_FILL} stroke={INK_STROKE} strokeWidth={1.8} {...shadow} />
        <Rect x={6} y={6} width={w - 12} height={h - 12} cornerRadius={3} stroke={INK_DETAIL} strokeWidth={1.1} />
      </Group>
    )
  }

  if (code === 'ac') {
    const isOn = state?.power === true
    return (
      <Group x={-w / 2} y={-h / 2}>
        <Rect width={w} height={h} cornerRadius={6} fill={WHITE_FILL} stroke={INK_STROKE} strokeWidth={1.8} {...shadow} />
        <Line points={[8, h * 0.66, w - 8, h * 0.66]} stroke={INK_DETAIL} strokeWidth={1.4} />
        <Line points={[12, h * 0.4, w - 12, h * 0.4]} stroke={INK_DETAIL} strokeWidth={0.9} dash={[5, 4]} />
        <Circle
          x={w - 12}
          y={h * 0.34}
          radius={3}
          fill={isOn ? (state?.mode === 'heat' ? '#ff9c38' : '#00e5ff') : '#8aa5d6'}
          listening={false}
        />
      </Group>
    )
  }

  if (code === 'lamp') {
    const r = Math.max(11, Math.min(w, h) * 0.56)
    const isOn = state?.power === true
    return (
      <Group>
        {isOn && (
          <Circle
            radius={r * 2.1}
            fillRadialGradientStartPoint={{ x: 0, y: 0 }}
            fillRadialGradientEndPoint={{ x: 0, y: 0 }}
            fillRadialGradientStartRadius={0}
            fillRadialGradientEndRadius={r * 2.1}
            fillRadialGradientColorStops={[0, 'rgba(255,222,120,0.68)', 0.5, 'rgba(255,196,82,0.24)', 1, 'rgba(255,196,82,0)']}
            listening={false}
          />
        )}
        <Circle radius={r} fill={isOn ? '#fff8df' : WHITE_FILL} stroke={isOn ? '#ffb833' : INK_STROKE} strokeWidth={1.8} {...shadow} />
        <Line points={[-r * 0.55, 0, r * 0.55, 0]} stroke={isOn ? '#d98a00' : INK_DETAIL} strokeWidth={1.2} />
        <Line points={[0, -r * 0.55, 0, r * 0.55]} stroke={isOn ? '#d98a00' : INK_DETAIL} strokeWidth={1.2} />
      </Group>
    )
  }

  if (code === 'curtain') {
    return (
      <Group x={-w / 2} y={-h / 2}>
        <Rect width={w} height={h} cornerRadius={3} fill={WHITE_SHADE} stroke={INK_STROKE} strokeWidth={1.3} {...shadow} />
        <Line points={[3, h * 0.26, w - 3, h * 0.26]} stroke={INK_DETAIL} strokeWidth={1.5} lineCap="round" />
        {[0, 1].map((side) => {
          const width = 9 + (w / 2 - 9) * (1 - Number(state?.open_percent ?? 0) / 100)
          const x = side ? w - width : 0
          return (
            <Group key={side} x={x}>
              <Rect width={width} height={h} cornerRadius={3} fill={WHITE_FILL} stroke={INK_STROKE} strokeWidth={1.2} />
              {Array.from({ length: 6 }, (_, index) => (
                <Line
                  key={index}
                  points={[(width * (index + 0.5)) / 6, 2.5, (width * (index + 0.5)) / 6, h - 2]}
                  stroke={INK_DETAIL}
                  strokeWidth={1}
                  lineCap="round"
                />
              ))}
            </Group>
          )
        })}
      </Group>
    )
  }

  // 零代码配置驱动的新设备类型：统一纯白建筑素模卡片
  return (
    <Group x={-w / 2} y={-h / 2}>
      <Rect width={w} height={h} cornerRadius={7} fill={WHITE_FILL} stroke={INK_STROKE} strokeWidth={1.7} {...shadow} />
      <Circle x={w / 2} y={h / 2} radius={Math.min(w, h) * 0.24} fill={WHITE_SHADE} stroke={INK_DETAIL} strokeWidth={1.2} />
    </Group>
  )
}

export function PlantArt({ x, y }: { x: number; y: number; assets: Partial<Record<PbrAssetKey, HTMLImageElement>> }) {
  return (
    <Group x={x} y={y} listening={false}>
      <Circle radius={18} fill={WHITE_SHADE} stroke={INK_STROKE} strokeWidth={1.5} {...baseShadow(false)} />
      {[0, 60, 120, 180, 240, 300].map((deg) => (
        <Group key={deg} rotation={deg}>
          <Line points={[0, 0, 14, -4, 17, 0, 14, 4, 0, 0]} closed fill={WHITE_FILL} stroke={INK_DETAIL} strokeWidth={1} />
        </Group>
      ))}
      <Circle radius={4} fill={WHITE_FILL} stroke={INK_STROKE} strokeWidth={1.1} />
    </Group>
  )
}

export function ConsoleArt({
  x,
  y,
  w,
  h,
  rotation = 0,
}: {
  x: number
  y: number
  w: number
  h: number
  rotation?: number
  assets: Partial<Record<PbrAssetKey, HTMLImageElement>>
}) {
  return (
    <Group x={x} y={y} rotation={rotation} listening={false}>
      <Rect x={-w / 2} y={-h / 2} width={w} height={h} cornerRadius={3} fill={WHITE_FILL} stroke={INK_STROKE} strokeWidth={1.6} {...baseShadow(false)} />
      <Line points={[-w * 0.36, 0, w * 0.36, 0]} stroke={INK_DETAIL} strokeWidth={1.1} />
    </Group>
  )
}

export function VacuumArt(_props: { assets: Partial<Record<PbrAssetKey, HTMLImageElement>> }) {
  return (
    <Group>
      <Circle radius={19} fill={WHITE_FILL} stroke={INK_STROKE} strokeWidth={1.8} {...baseShadow(false)} />
      <Circle radius={8.5} fill={WHITE_SHADE} stroke={INK_DETAIL} strokeWidth={1.2} />
      <Circle x={8} y={0} radius={2.4} fill="#00e5ff" />
    </Group>
  )
}
