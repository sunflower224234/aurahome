import { Circle, Group, Image as KonvaImage, Line, Rect } from 'react-konva'
import type { DeviceProjection, PlacedFurniture } from '../../types/smarthome'
import type { PbrAssetKey } from './pbrAssets'

interface FurnitureArtProps {
  item: PlacedFurniture
  state?: DeviceProjection['current_state']
  lifted: boolean
  assets: Partial<Record<PbrAssetKey, HTMLImageElement>>
}

export function FurnitureArt({ item, state, lifted, assets }: FurnitureArtProps) {
  const { w_cm: w, h_cm: h, type_code: code } = item
  const liftShadow = lifted
    ? { shadowColor: 'rgba(28,22,14,0.34)', shadowBlur: 18, shadowOffsetX: 6, shadowOffsetY: 12 }
    : {}

  // PBR 2.5D 写实俯视贴图渲染（精确补偿烘培软投影留白，使物体实体边缘与 w×h 厘米尺寸 1:1 严格对齐！）
  if (code === 'sofa' && assets.sofa) {
    // sofa.png 560x280, 本体 [42..518]x[42..232] (476x190)
    const sw = w * (560 / 476)
    const sh = h * (280 / 190)
    return (
      <KonvaImage
        image={assets.sofa}
        x={-sw / 2}
        y={-sh / 2}
        width={sw}
        height={sh}
        {...liftShadow}
      />
    )
  }

  if (code === 'bed' && assets.bed) {
    // bed.png 540x540，两侧含原木床头柜，精准留出东墙安全净距避免右床头柜压墙
    const sw = w * (540 / 348)
    const sh = h * (540 / 436)
    return (
      <KonvaImage
        image={assets.bed}
        x={-sw / 2 - 6}
        y={-sh * (259 / 540)}
        width={sw}
        height={sh}
        {...liftShadow}
      />
    )
  }

  if (code === 'table') {
    const isDesk = item.name.includes('书桌')
    if (isDesk && assets.study_desk) {
      // study_desk.png 420x340, 书桌主体 [42..378]x[132..302] (336x170)，上方带原木弧背书椅
      const sw = w * (420 / 336)
      const sh = h * (340 / 170)
      return (
        <KonvaImage
          image={assets.study_desk}
          x={-sw / 2}
          y={-sh * (217 / 340)}
          width={sw}
          height={sh}
          {...liftShadow}
        />
      )
    }
    if (assets.coffee_table) {
      // coffee_table.png 420x260, 本体 [38..382]x[38..222] (344x184)
      const sw = w * (420 / 344)
      const sh = h * (260 / 184)
      return (
        <KonvaImage
          image={assets.coffee_table}
          x={-sw / 2}
          y={-sh / 2}
          width={sw}
          height={sh}
          {...liftShadow}
        />
      )
    }
  }

  if (code === 'ac' && assets.ac) {
    // ac.png 360x160, 本体 [28..332]x[30..130] (304x100)
    const sw = w * (360 / 304)
    const sh = h * (160 / 100)
    const isOn = state?.power === true
    return (
      <Group>
        <KonvaImage
          image={assets.ac}
          x={-sw / 2}
          y={-sh / 2}
          width={sw}
          height={sh}
          {...liftShadow}
        />
        <Circle
          x={w * 0.36}
          y={-h * 0.14}
          radius={2.2}
          fill={isOn ? (state?.mode === 'heat' ? '#e5923c' : '#3ea4b4') : '#b8c2c0'}
          listening={false}
        />
      </Group>
    )
  }

  if (code === 'lamp' && assets.lamp) {
    // lamp.png 160x160, 本体半径 52 (直径 104)
    const size = Math.max(w, h) * (160 / 100)
    const isOn = state?.power === true
    return (
      <Group>
        <KonvaImage
          image={assets.lamp}
          x={-size / 2}
          y={-size / 2}
          width={size}
          height={size}
          {...liftShadow}
        />
        {isOn && (
          <Circle
            radius={Math.max(w, h) * 0.42}
            fillRadialGradientStartPoint={{ x: 0, y: 0 }}
            fillRadialGradientEndPoint={{ x: 0, y: 0 }}
            fillRadialGradientStartRadius={0}
            fillRadialGradientEndRadius={Math.max(w, h) * 0.42}
            fillRadialGradientColorStops={[0, 'rgba(255,252,226,0.95)', 0.55, 'rgba(255,222,135,0.6)', 1, 'rgba(255,205,98,0)']}
            listening={false}
          />
        )}
      </Group>
    )
  }

  if (code === 'curtain') {
    const contact = {
      shadowColor: '#302719',
      shadowOpacity: lifted ? 0.36 : 0.22,
      shadowBlur: lifted ? 16 : 8,
      shadowOffsetY: 4,
    }
    return (
      <Group x={-w / 2} y={-h / 2}>
        <Rect width={w} height={h} cornerRadius={3} fill="#dcd8cf" {...contact} />
        <Line points={[3, h * 0.25, w - 3, h * 0.25]} stroke="#9aa3a0" strokeWidth={2} lineCap="round" />
        {[0, 1].map((side) => {
          const width = 9 + (w / 2 - 9) * (1 - Number(state?.open_percent ?? 0) / 100)
          const x = side ? w - width : 0
          return (
            <Group key={side} x={x}>
              <Rect width={width} height={h} cornerRadius={3} fill="#e7dfd1" stroke="#c4b8a4" strokeWidth={0.8} />
              {Array.from({ length: 7 }, (_, index) => (
                <Line
                  key={index}
                  points={[(width * (index + 0.5)) / 7, 2.5, (width * (index + 0.5)) / 7, h - 2]}
                  stroke={index % 2 ? '#f7f2e7' : '#bfb29c'}
                  strokeWidth={1.15}
                  lineCap="round"
                />
              ))}
            </Group>
          )
        })}
      </Group>
    )
  }

  // 零代码配置驱动的新设备类型（如加湿器等）使用温润立体微缩白电卡片风格
  return (
    <Group x={-w / 2} y={-h / 2}>
      <Rect
        width={w}
        height={h}
        cornerRadius={9}
        fillLinearGradientStartPoint={{ x: 0, y: 0 }}
        fillLinearGradientEndPoint={{ x: w, y: h }}
        fillLinearGradientColorStops={[0, '#fbfcf9', 0.6, '#eef2ef', 1, '#dbe3df']}
        stroke="#9bb0ac"
        strokeWidth={1.2}
        shadowColor="#2e3834"
        shadowOpacity={lifted ? 0.38 : 0.24}
        shadowBlur={lifted ? 18 : 10}
        shadowOffsetX={3}
        shadowOffsetY={6}
      />
      <Circle x={w / 2} y={h / 2} radius={Math.min(w, h) * 0.22} fill="#dfe9e6" stroke="#8ba7a2" strokeWidth={1} />
    </Group>
  )
}

export function PlantArt({
  x,
  y,
  assets,
}: {
  x: number
  y: number
  assets: Partial<Record<PbrAssetKey, HTMLImageElement>>
}) {
  if (!assets.plant) return null
  const size = 68
  return <KonvaImage image={assets.plant} x={x - size / 2} y={y - size / 2} width={size} height={size} listening={false} />
}

export function ConsoleArt({
  x,
  y,
  w,
  h,
  rotation = 0,
  assets,
}: {
  x: number
  y: number
  w: number
  h: number
  rotation?: number
  assets: Partial<Record<PbrAssetKey, HTMLImageElement>>
}) {
  if (!assets.console) return null
  const sw = w * (320 / 272)
  const sh = h * (110 / 62)
  return (
    <Group x={x} y={y} rotation={rotation} listening={false}>
      <KonvaImage image={assets.console} x={-sw / 2} y={-sh / 2} width={sw} height={sh} />
    </Group>
  )
}

export function VacuumArt({ assets }: { assets: Partial<Record<PbrAssetKey, HTMLImageElement>> }) {
  if (assets.robot) {
    const size = 60
    return <KonvaImage image={assets.robot} x={-size / 2} y={-size / 2} width={size} height={size} />
  }
  return <Circle radius={21} fill="#f5f6f3" stroke="#b8c0bc" strokeWidth={1.2} />
}
