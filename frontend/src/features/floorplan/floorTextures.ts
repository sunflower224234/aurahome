export type FloorMaterialKind = 'oak' | 'bedroom' | 'tile'

const textureCache = new Map<FloorMaterialKind, HTMLCanvasElement>()

function createCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')!
  return [canvas, ctx]
}

/**
 * 程序化生成高质感建筑俯视地板纹理（离屏 Canvas 缓存）
 * - oak: 客厅温润浅橡木直拼木地板
 * - bedroom: 主卧柔和米驼暖沙地坪/微绒毯
 * - tile: 书房浅灰米色大板微水泥瓷砖
 */
export function getFloorPattern(kind: FloorMaterialKind): HTMLCanvasElement {
  const cached = textureCache.get(kind)
  if (cached) return cached

  let canvas: HTMLCanvasElement

  if (kind === 'oak') {
    const [c, ctx] = createCanvas(160, 240)
    const baseColors = ['#ECE3D5', '#E7DDCD', '#F0E8DC', '#E9DFD0']
    const plankW = 40
    for (let i = 0; i < 4; i++) {
      const x = i * plankW
      ctx.fillStyle = baseColors[i % baseColors.length]
      ctx.fillRect(x, 0, plankW, 240)

      // 细腻纵向木纹纤维
      for (let g = 0; g < 6; g++) {
        ctx.strokeStyle = 'rgba(130,104,74,0.055)'
        ctx.lineWidth = 1
        ctx.beginPath()
        const gx = x + 4 + g * 6
        ctx.moveTo(gx, 0)
        ctx.bezierCurveTo(gx + (g % 2 ? 2 : -2), 80, gx + (g % 2 ? -2 : 2), 160, gx, 240)
        ctx.stroke()
      }

      // 纵向板缝
      ctx.strokeStyle = 'rgba(145,124,98,0.16)'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(x + 0.5, 0)
      ctx.lineTo(x + 0.5, 240)
      ctx.stroke()

      // 错峰横向拼接缝
      const jointY = ((i * 73 + 45) % 210) + 15
      ctx.beginPath()
      ctx.moveTo(x, jointY + 0.5)
      ctx.lineTo(x + plankW, jointY + 0.5)
      ctx.stroke()
    }
    canvas = c
  } else if (kind === 'bedroom') {
    const [c, ctx] = createCanvas(120, 120)
    ctx.fillStyle = '#E3D5C0'
    ctx.fillRect(0, 0, 120, 120)

    // 柔和织物/微绒暖沙颗粒感
    for (let y = 0; y < 120; y += 4) {
      for (let x = 0; x < 120; x += 4) {
        const hash = ((x * 37 + y * 17) ^ (x * y)) & 15
        if (hash < 4) {
          ctx.fillStyle = 'rgba(255,252,245,0.18)'
          ctx.fillRect(x, y, 2, 2)
        } else if (hash > 12) {
          ctx.fillStyle = 'rgba(148,122,88,0.06)'
          ctx.fillRect(x, y, 2, 2)
        }
      }
    }
    canvas = c
  } else {
    // 书房 60x60 大板微水泥瓷砖
    const [c, ctx] = createCanvas(120, 120)
    const tones = ['#EAE6DF', '#E6E2DA', '#EDEAE3', '#E8E4DC']
    for (let r = 0; r < 2; r++) {
      for (let col = 0; col < 2; col++) {
        ctx.fillStyle = tones[r * 2 + col]
        ctx.fillRect(col * 60, r * 60, 60, 60)
      }
    }
    ctx.strokeStyle = 'rgba(138,132,122,0.16)'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(0, 60.5)
    ctx.lineTo(120, 60.5)
    ctx.moveTo(60.5, 0)
    ctx.lineTo(60.5, 120)
    ctx.stroke()
    canvas = c
  }

  textureCache.set(kind, canvas)
  return canvas
}

export function materialForRoom(roomName: string, index: number): FloorMaterialKind {
  if (roomName.includes('客') || roomName.includes('厅')) return 'oak'
  if (roomName.includes('卧') || roomName.includes('床')) return 'bedroom'
  if (roomName.includes('书') || roomName.includes('厨') || roomName.includes('卫')) return 'tile'
  const fallback: FloorMaterialKind[] = ['oak', 'bedroom', 'tile']
  return fallback[index % fallback.length]
}
