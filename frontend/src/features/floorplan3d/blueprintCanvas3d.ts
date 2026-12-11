import * as THREE from 'three'
import type { FloorPlanSnapshot, TimeOfDay } from '../../types/smarthome'
import { cmToWorld, designWindows, visibleBounds } from './sceneHelpers'
import { boundsOverlap, dockClearance, findRoomLabelBounds, furnitureBounds } from '../floorplan/furnitureGeometry'

export interface BlueprintTheme {
  paper: string
  paperRgb: [number, number, number]
  gridMinor: string
  gridMajor: string
  axisLine: string
  axisBubbleFill: string
  ink: string
  inkMuted: string
  wallFill: string
  wallStroke: string
  wallHatch: string
  accent: string
  doorArc: string
  furnitureFill: string
  furnitureStroke: string
  furnitureDetail: string
  clayColor: string
  waveInk: string
  waveGlow: string
  creaseInk: string
  meniscus: [number, number, number]
  wash: [number, number, number]
  backrun: [number, number, number]
  lightSheet: boolean
}

/**
 * Unified Blueprint Blue + Architectural White-Model (蓝底白模) palette
 * shared pixel-for-pixel by Konva 2D, the 3D overhead blueprint plate, and the origami clay fold.
 */
export const BLUEPRINT_WHITE_MODEL: BlueprintTheme = {
  paper: '#071a4c',
  paperRgb: [0.027, 0.102, 0.298],
  gridMinor: 'rgba(116, 226, 255, 0.075)',
  gridMajor: 'rgba(116, 226, 255, 0.17)',
  axisLine: 'rgba(138, 232, 255, 0.44)',
  axisBubbleFill: '#0b2566',
  ink: '#eaf6ff',
  inkMuted: 'rgba(182, 224, 255, 0.72)',
  wallFill: '#123a8c',
  wallStroke: '#c6f0ff',
  wallHatch: 'rgba(198, 240, 255, 0.24)',
  accent: '#ff2e58',
  doorArc: 'rgba(255, 78, 114, 0.76)',
  furnitureFill: '#f2f7ff',
  furnitureStroke: '#153a86',
  furnitureDetail: '#4973bd',
  clayColor: '#eef3fb',
  waveInk: '#071b4f',
  waveGlow: '#00e5ff',
  creaseInk: '#163b86',
  meniscus: [0.00, 0.90, 1.00],
  wash: [1.00, 0.18, 0.35],
  backrun: [0.07, 0.28, 0.66],
  lightSheet: false,
}

export const BLUEPRINT_THEMES: Record<TimeOfDay, BlueprintTheme> = {
  morning: BLUEPRINT_WHITE_MODEL,
  afternoon: BLUEPRINT_WHITE_MODEL,
  sunset: BLUEPRINT_WHITE_MODEL,
  night: BLUEPRINT_WHITE_MODEL,
}

function uniqueSorted(values: number[], tol = 12): number[] {
  const sorted = [...values].sort((a, b) => a - b)
  const out: number[] = []
  for (const v of sorted) {
    if (out.length === 0 || Math.abs(v - out[out.length - 1]) > tol) out.push(v)
  }
  return out
}

function drawTick(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x - r, y + r)
  ctx.lineTo(x + r, y - r)
  ctx.stroke()
}

function drawDraftedFurniture(
  ctx: CanvasRenderingContext2D,
  plan: FloorPlanSnapshot,
  theme: BlueprintTheme,
  cm2x: (x: number) => number,
  cm2y: (y: number) => number,
  pxPerCm: number,
  boundsWidthCm: number,
  boundsHeightCm: number,
) {
  const whiteShade = '#dce8fb'
  const footprints = plan.furniture.map((item) => ({ item, box: furnitureBounds(item) }))
  const occupied = footprints.map(({ box }) => box)
  if (plan.dock) occupied.push(dockClearance(plan.dock))
  for (const opening of plan.openings) {
    const wall = plan.walls.find((w) => w.id === opening.wallId)
    if (!wall) continue
    const wlen = Math.max(1, Math.hypot(wall.end.x_cm - wall.start.x_cm, wall.end.y_cm - wall.start.y_cm))
    const mid = (opening.start_offset_cm + opening.end_offset_cm) / (2 * wlen)
    const ox = wall.start.x_cm + (wall.end.x_cm - wall.start.x_cm) * mid
    const oy = wall.start.y_cm + (wall.end.y_cm - wall.start.y_cm) * mid
    occupied.push({ left: ox - 27, right: ox + 27, top: oy - 14, bottom: oy + 14 })
  }

  // Match Konva 2D decorative white-model consoles
  const decorativeConsoles = plan.width_cm < 900 || plan.height_cm < 600
    ? []
    : [
        { x: 185, y: 650, w: 150, h: 30, rotation: 0 },
        { x: 630, y: 294, w: 96, h: 28, rotation: 90 },
        { x: 630, y: 620, w: 86, h: 28, rotation: 90 },
      ].filter((c) => {
        const hw = c.rotation === 90 ? c.h / 2 : c.w / 2
        const hh = c.rotation === 90 ? c.w / 2 : c.h / 2
        const box = { left: c.x - hw - 6, right: c.x + hw + 6, top: c.y - hh - 6, bottom: c.y + hh + 6 }
        if (box.right > boundsWidthCm - 8 || box.bottom > boundsHeightCm - 8) return false
        return !footprints.some((f) => boundsOverlap(box, f.box))
      })

  for (const c of decorativeConsoles) {
    const cw = c.w * pxPerCm
    const ch = c.h * pxPerCm
    ctx.save()
    ctx.translate(cm2x(c.x), cm2y(c.y))
    ctx.rotate((c.rotation * Math.PI) / 180)
    ctx.fillStyle = theme.furnitureFill
    ctx.strokeStyle = theme.furnitureStroke
    ctx.lineWidth = Math.max(1.4, 1.6 * pxPerCm)
    ctx.shadowColor = 'rgba(2, 10, 36, 0.42)'
    ctx.shadowBlur = 8
    ctx.shadowOffsetY = 4
    ctx.fillRect(-cw / 2, -ch / 2, cw, ch)
    ctx.shadowColor = 'transparent'
    ctx.strokeRect(-cw / 2, -ch / 2, cw, ch)
    ctx.strokeStyle = theme.furnitureDetail
    ctx.lineWidth = Math.max(1.0, 1.1 * pxPerCm)
    ctx.beginPath()
    ctx.moveTo(-cw * 0.36, 0)
    ctx.lineTo(cw * 0.36, 0)
    ctx.stroke()
    ctx.restore()
  }

  // Match Konva 2D white-model potted plant in living room
  const livingRoom = plan.rooms.find((r) => r.name.includes('客厅'))
  const plant = livingRoom && findRoomLabelBounds(livingRoom, 47, 47, occupied)
  if (plant) {
    occupied.push(plant)
    const px = cm2x((plant.left + plant.right) / 2)
    const py = cm2y((plant.top + plant.bottom) / 2)
    const pr = 18 * pxPerCm
    ctx.save()
    ctx.translate(px, py)
    ctx.fillStyle = whiteShade
    ctx.strokeStyle = theme.furnitureStroke
    ctx.lineWidth = Math.max(1.3, 1.5 * pxPerCm)
    ctx.shadowColor = 'rgba(2, 10, 36, 0.42)'
    ctx.shadowBlur = 8
    ctx.shadowOffsetY = 4
    ctx.beginPath()
    ctx.arc(0, 0, pr, 0, Math.PI * 2)
    ctx.fill()
    ctx.shadowColor = 'transparent'
    ctx.stroke()
    ctx.fillStyle = theme.furnitureFill
    ctx.strokeStyle = theme.furnitureDetail
    ctx.lineWidth = Math.max(0.9, 1.0 * pxPerCm)
    for (let deg = 0; deg < 360; deg += 60) {
      ctx.save()
      ctx.rotate((deg * Math.PI) / 180)
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(14 * pxPerCm, -4 * pxPerCm)
      ctx.lineTo(17 * pxPerCm, 0)
      ctx.lineTo(14 * pxPerCm, 4 * pxPerCm)
      ctx.closePath()
      ctx.fill()
      ctx.stroke()
      ctx.restore()
    }
    ctx.beginPath()
    ctx.arc(0, 0, 4 * pxPerCm, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = theme.furnitureStroke
    ctx.stroke()
    ctx.restore()
  }

  // Match Konva 2D robot charging dock
  if (plan.dock) {
    const dw = 50 * pxPerCm
    const dh = 38 * pxPerCm
    ctx.save()
    ctx.translate(cm2x(plan.dock.x_cm), cm2y(plan.dock.y_cm))
    ctx.rotate((plan.dock.rot_deg * Math.PI) / 180)
    ctx.fillStyle = whiteShade
    ctx.strokeStyle = theme.furnitureStroke
    ctx.lineWidth = Math.max(1.3, 1.5 * pxPerCm)
    ctx.fillRect(-dw / 2, -dh / 2, dw, dh)
    ctx.strokeRect(-dw / 2, -dh / 2, dw, dh)
    ctx.restore()
  }

  for (const item of plan.furniture) {
    const cx = cm2x(item.x_cm)
    const cy = cm2y(item.y_cm)
    const w = item.w_cm * pxPerCm
    const h = item.h_cm * pxPerCm
    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate((item.rot_deg * Math.PI) / 180)
    ctx.fillStyle = theme.furnitureFill
    ctx.strokeStyle = theme.furnitureStroke
    ctx.lineWidth = Math.max(1.5, 1.8 * pxPerCm)
    ctx.shadowColor = 'rgba(2, 10, 36, 0.42)'
    ctx.shadowBlur = 8
    ctx.shadowOffsetY = 4

    if (item.type_code === 'robot') {
      const r = 19 * pxPerCm
      ctx.beginPath()
      ctx.arc(0, 0, r, 0, Math.PI * 2)
      ctx.fill()
      ctx.shadowColor = 'transparent'
      ctx.stroke()
      ctx.fillStyle = whiteShade
      ctx.strokeStyle = theme.furnitureDetail
      ctx.lineWidth = Math.max(1.0, 1.2 * pxPerCm)
      ctx.beginPath()
      ctx.arc(0, 0, 8.5 * pxPerCm, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = '#00e5ff'
      ctx.beginPath()
      ctx.arc(8 * pxPerCm, 0, 2.4 * pxPerCm, 0, Math.PI * 2)
      ctx.fill()
    } else if (item.type_code === 'lamp') {
      const r = Math.max(11, Math.min(item.w_cm, item.h_cm) * 0.56) * pxPerCm
      ctx.beginPath()
      ctx.arc(0, 0, r, 0, Math.PI * 2)
      ctx.fill()
      ctx.shadowColor = 'transparent'
      ctx.stroke()
      ctx.strokeStyle = theme.furnitureDetail
      ctx.lineWidth = Math.max(1.0, 1.2 * pxPerCm)
      ctx.beginPath()
      ctx.moveTo(-r * 0.55, 0)
      ctx.lineTo(r * 0.55, 0)
      ctx.moveTo(0, -r * 0.55)
      ctx.lineTo(0, r * 0.55)
      ctx.stroke()
    } else if (item.type_code === 'bed') {
      const sideW = 28 * pxPerCm
      const sideH = 34 * pxPerCm
      const gap = 6 * pxPerCm
      // Nightstands
      ctx.fillStyle = whiteShade
      ctx.fillRect(-w / 2 - sideW - gap, -h / 2 + 6 * pxPerCm, sideW, sideH)
      ctx.fillRect(w / 2 + gap, -h / 2 + 6 * pxPerCm, sideW, sideH)
      ctx.shadowColor = 'transparent'
      ctx.strokeRect(-w / 2 - sideW - gap, -h / 2 + 6 * pxPerCm, sideW, sideH)
      ctx.strokeRect(w / 2 + gap, -h / 2 + 6 * pxPerCm, sideW, sideH)
      // Bed body
      ctx.fillStyle = theme.furnitureFill
      ctx.fillRect(-w / 2, -h / 2, w, h)
      ctx.strokeRect(-w / 2, -h / 2, w, h)
      ctx.fillStyle = whiteShade
      ctx.strokeStyle = theme.furnitureDetail
      ctx.lineWidth = Math.max(1.0, 1.1 * pxPerCm)
      ctx.fillRect(-w / 2 + 2 * pxPerCm, -h / 2 + 2 * pxPerCm, w - 4 * pxPerCm, 11 * pxPerCm)
      ctx.strokeRect(-w / 2 + 2 * pxPerCm, -h / 2 + 2 * pxPerCm, w - 4 * pxPerCm, 11 * pxPerCm)
      const pw = w * 0.36
      const ph = h * 0.14
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(-w * 0.4, -h / 2 + 18 * pxPerCm, pw, ph)
      ctx.strokeRect(-w * 0.4, -h / 2 + 18 * pxPerCm, pw, ph)
      ctx.fillRect(w * 0.04, -h / 2 + 18 * pxPerCm, pw, ph)
      ctx.strokeRect(w * 0.04, -h / 2 + 18 * pxPerCm, pw, ph)
      ctx.fillStyle = whiteShade
      ctx.fillRect(-w / 2 + 3 * pxPerCm, -h / 2 + h * 0.34, w - 6 * pxPerCm, h * 0.64)
      ctx.strokeRect(-w / 2 + 3 * pxPerCm, -h / 2 + h * 0.34, w - 6 * pxPerCm, h * 0.64)
      ctx.save()
      ctx.strokeStyle = theme.furnitureStroke
      ctx.setLineDash([6 * pxPerCm, 4 * pxPerCm])
      ctx.beginPath()
      ctx.moveTo(-w / 2 + 3 * pxPerCm, -h / 2 + h * 0.44)
      ctx.lineTo(w / 2 - 3 * pxPerCm, -h / 2 + h * 0.44)
      ctx.stroke()
      ctx.restore()
    } else if (item.type_code === 'table' && item.name.includes('书桌')) {
      // Desk chair
      ctx.fillStyle = whiteShade
      ctx.beginPath()
      ctx.arc(0, -h / 2 - 16 * pxPerCm, 18 * pxPerCm, 0, Math.PI * 2)
      ctx.fill()
      ctx.shadowColor = 'transparent'
      ctx.stroke()
      ctx.fillStyle = theme.furnitureFill
      ctx.fillRect(-w / 2, -h / 2, w, h)
      ctx.strokeRect(-w / 2, -h / 2, w, h)
      ctx.strokeStyle = theme.furnitureDetail
      ctx.lineWidth = Math.max(1.0, 1.1 * pxPerCm)
      ctx.strokeRect(-w / 2 + 6 * pxPerCm, -h / 2 + 6 * pxPerCm, w - 12 * pxPerCm, h - 12 * pxPerCm)
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(-w * 0.18, -h * 0.22, w * 0.36, h * 0.36)
      ctx.strokeRect(-w * 0.18, -h * 0.22, w * 0.36, h * 0.36)
    } else if (item.type_code === 'curtain') {
      ctx.fillStyle = whiteShade
      ctx.fillRect(-w / 2, -h / 2, w, h)
      ctx.shadowColor = 'transparent'
      ctx.strokeRect(-w / 2, -h / 2, w, h)
      const panelW = w / 2
      for (const side of [0, 1]) {
        const px = side ? 0 : -w / 2
        ctx.fillStyle = theme.furnitureFill
        ctx.fillRect(px, -h / 2, panelW, h)
        ctx.strokeStyle = theme.furnitureStroke
        ctx.lineWidth = Math.max(1.0, 1.2 * pxPerCm)
        ctx.strokeRect(px, -h / 2, panelW, h)
        ctx.strokeStyle = theme.furnitureDetail
        ctx.lineWidth = Math.max(0.9, 1.0 * pxPerCm)
        for (let i = 0; i < 6; i++) {
          const lx = px + (panelW * (i + 0.5)) / 6
          ctx.beginPath()
          ctx.moveTo(lx, -h / 2 + 2.5 * pxPerCm)
          ctx.lineTo(lx, h / 2 - 2 * pxPerCm)
          ctx.stroke()
        }
      }
    } else {
      ctx.fillRect(-w / 2, -h / 2, w, h)
      ctx.shadowColor = 'transparent'
      ctx.strokeRect(-w / 2, -h / 2, w, h)
      ctx.strokeStyle = theme.furnitureDetail
      ctx.lineWidth = Math.max(1.0, 1.15 * pxPerCm)

      if (item.type_code === 'sofa') {
        const backH = h * 0.24
        const armW = Math.min(20 * pxPerCm, w * 0.1)
        ctx.fillStyle = whiteShade
        ctx.fillRect(-w / 2 + 2 * pxPerCm, -h / 2 + 2 * pxPerCm, w - 4 * pxPerCm, backH)
        ctx.strokeRect(-w / 2 + 2 * pxPerCm, -h / 2 + 2 * pxPerCm, w - 4 * pxPerCm, backH)
        ctx.fillRect(-w / 2 + 2 * pxPerCm, -h / 2 + 2 * pxPerCm, armW, h - 4 * pxPerCm)
        ctx.strokeRect(-w / 2 + 2 * pxPerCm, -h / 2 + 2 * pxPerCm, armW, h - 4 * pxPerCm)
        ctx.fillRect(w / 2 - armW - 2 * pxPerCm, -h / 2 + 2 * pxPerCm, armW, h - 4 * pxPerCm)
        ctx.strokeRect(w / 2 - armW - 2 * pxPerCm, -h / 2 + 2 * pxPerCm, armW, h - 4 * pxPerCm)
        const c1 = -w / 2 + armW + (w - armW * 2) / 3
        const c2 = -w / 2 + armW + ((w - armW * 2) * 2) / 3
        ctx.beginPath()
        ctx.moveTo(c1, -h / 2 + backH + 2 * pxPerCm)
        ctx.lineTo(c1, h / 2 - 3 * pxPerCm)
        ctx.moveTo(c2, -h / 2 + backH + 2 * pxPerCm)
        ctx.lineTo(c2, h / 2 - 3 * pxPerCm)
        ctx.stroke()
      } else if (item.type_code === 'table') {
        ctx.strokeRect(-w / 2 + 6 * pxPerCm, -h / 2 + 6 * pxPerCm, w - 12 * pxPerCm, h - 12 * pxPerCm)
      } else if (item.type_code === 'ac') {
        ctx.beginPath()
        ctx.moveTo(-w / 2 + 8 * pxPerCm, -h / 2 + h * 0.66)
        ctx.lineTo(w / 2 - 8 * pxPerCm, -h / 2 + h * 0.66)
        ctx.stroke()
        ctx.save()
        ctx.setLineDash([5 * pxPerCm, 4 * pxPerCm])
        ctx.beginPath()
        ctx.moveTo(-w / 2 + 12 * pxPerCm, -h / 2 + h * 0.4)
        ctx.lineTo(w / 2 - 12 * pxPerCm, -h / 2 + h * 0.4)
        ctx.stroke()
        ctx.restore()
      }
    }
    ctx.restore()
  }

  return occupied
}

function drawBlueprintCanvas(
  plan: FloorPlanSnapshot,
  guest: boolean,
  theme: BlueprintTheme,
  sheetW: number,
  sheetH: number,
  centerWorldX: number,
  centerWorldZ: number,
): HTMLCanvasElement {
  const ppm = Math.min(180, Math.floor(2300 / Math.max(sheetW, 1)))
  const texW = Math.max(512, Math.round(sheetW * ppm))
  const texH = Math.max(512, Math.round(sheetH * ppm))
  const canvas = document.createElement('canvas')
  canvas.width = texW
  canvas.height = texH
  const ctx = canvas.getContext('2d')!

  const pxPerCm = ppm / 100
  const worldToPx = (wx: number, wz: number): [number, number] => [
    ((wx - centerWorldX) / sheetW + 0.5) * texW,
    ((wz - centerWorldZ) / sheetH + 0.5) * texH,
  ]
  const cm2x = (x_cm: number) => worldToPx((x_cm - plan.width_cm / 2) / 100, 0)[0]
  const cm2y = (y_cm: number) => worldToPx(0, (y_cm - plan.height_cm / 2) / 100)[1]

  // 1. Keep outer sheet transparent so the live P3R sapphire backdrop never pops/disappears on 3D <-> 2D handoff.
  //    Paint the deep cobalt #071a4c drafting plate & 20cm/100cm grid strictly inside the house footprint (1:1 with Konva 2D).
  ctx.clearRect(0, 0, texW, texH)
  const bounds = visibleBounds(plan, guest)
  const leftPx = cm2x(bounds.left)
  const rightPx = cm2x(bounds.right)
  const topPx = cm2y(bounds.top)
  const bottomPx = cm2y(bounds.bottom)
  const housePxW = rightPx - leftPx
  const housePxH = bottomPx - topPx

  ctx.save()
  ctx.shadowColor = 'rgba(0, 6, 24, 0.56)'
  ctx.shadowBlur = 32
  ctx.shadowOffsetY = 10
  ctx.fillStyle = theme.paper
  ctx.fillRect(leftPx - 6 * pxPerCm, topPx - 6 * pxPerCm, housePxW + 12 * pxPerCm, housePxH + 16 * pxPerCm)
  ctx.shadowColor = 'transparent'
  ctx.strokeStyle = theme.axisLine
  ctx.lineWidth = Math.max(1.4, 1.6 * pxPerCm)
  ctx.strokeRect(leftPx - 6 * pxPerCm, topPx - 6 * pxPerCm, housePxW + 12 * pxPerCm, housePxH + 16 * pxPerCm)
  ctx.restore()

  // 2. 20cm minor + 100cm major drafting grid strictly inside house footprint (1:1 with Konva 2D)
  ctx.save()
  ctx.beginPath()
  ctx.rect(leftPx, topPx, housePxW, housePxH)
  ctx.clip()
  ctx.lineWidth = 1
  for (let gx = Math.ceil(bounds.left / 20) * 20; gx <= bounds.right; gx += 20) {
    const px = cm2x(gx)
    ctx.strokeStyle = gx % 100 === 0 ? theme.gridMajor : theme.gridMinor
    ctx.beginPath()
    ctx.moveTo(px, topPx)
    ctx.lineTo(px, bottomPx)
    ctx.stroke()
  }
  for (let gy = Math.ceil(bounds.top / 20) * 20; gy <= bounds.bottom; gy += 20) {
    const py = cm2y(gy)
    ctx.strokeStyle = gy % 100 === 0 ? theme.gridMajor : theme.gridMinor
    ctx.beginPath()
    ctx.moveTo(leftPx, py)
    ctx.lineTo(rightPx, py)
    ctx.stroke()
  }
  ctx.restore()

  // 3. Structural Axis Grid (A, B, C... & 1, 2, 3...) + Exterior Dimension Chains (1:1 aligned with Konva 2D)
  const xCoords = uniqueSorted([
    bounds.left, bounds.right,
    ...plan.walls.filter((w) => Math.abs(w.start.x_cm - w.end.x_cm) < 8).map((w) => w.start.x_cm),
  ])
  const yCoords = uniqueSorted([
    bounds.top, bounds.bottom,
    ...plan.walls.filter((w) => Math.abs(w.start.y_cm - w.end.y_cm) < 8).map((w) => w.start.y_cm),
  ])

  const axisPad = 56 * pxPerCm
  const dimInner = 26 * pxPerCm
  const bubbleR = 13 * pxPerCm

  ctx.save()
  ctx.setLineDash([10 * pxPerCm, 6 * pxPerCm, 3 * pxPerCm, 6 * pxPerCm])
  ctx.strokeStyle = theme.axisLine
  ctx.lineWidth = Math.max(1.0, 1.0 * pxPerCm)
  xCoords.forEach((xc, idx) => {
    const px = cm2x(xc)
    ctx.beginPath()
    ctx.moveTo(px, topPx - axisPad + bubbleR)
    ctx.lineTo(px, bottomPx + 14 * pxPerCm)
    ctx.stroke()

    ctx.save()
    ctx.setLineDash([])
    ctx.fillStyle = theme.axisBubbleFill
    ctx.strokeStyle = idx === 0 || idx === xCoords.length - 1 ? theme.accent : theme.ink
    ctx.lineWidth = Math.max(1.4, 1.6 * pxPerCm)
    ctx.beginPath()
    ctx.arc(px, topPx - axisPad, bubbleR, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = theme.ink
    ctx.font = `700 ${Math.round(12 * pxPerCm)}px "Montserrat", "Segoe UI", sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(String.fromCharCode(65 + idx), px, topPx - axisPad + 0.5)
    ctx.restore()
  })

  yCoords.forEach((yc, idx) => {
    const py = cm2y(yc)
    ctx.beginPath()
    ctx.moveTo(leftPx - axisPad + bubbleR, py)
    ctx.lineTo(rightPx + 14 * pxPerCm, py)
    ctx.stroke()

    ctx.save()
    ctx.setLineDash([])
    ctx.fillStyle = theme.axisBubbleFill
    ctx.strokeStyle = idx === 0 || idx === yCoords.length - 1 ? theme.accent : theme.ink
    ctx.lineWidth = Math.max(1.4, 1.6 * pxPerCm)
    ctx.beginPath()
    ctx.arc(leftPx - axisPad, py, bubbleR, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = theme.ink
    ctx.font = `700 ${Math.round(12 * pxPerCm)}px "Montserrat", "Segoe UI", sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(String(idx + 1), leftPx - axisPad, py + 0.5)
    ctx.restore()
  })
  ctx.restore()

  ctx.save()
  ctx.strokeStyle = theme.accent
  ctx.fillStyle = theme.ink
  ctx.lineWidth = Math.max(1.3, 1.4 * pxPerCm)
  ctx.font = `700 ${Math.round(12 * pxPerCm)}px "Montserrat", "Segoe UI", sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'bottom'

  if (xCoords.length >= 2) {
    const yDim = topPx - dimInner
    ctx.beginPath()
    ctx.moveTo(leftPx - 6 * pxPerCm, yDim)
    ctx.lineTo(rightPx + 6 * pxPerCm, yDim)
    ctx.stroke()
    for (let i = 0; i < xCoords.length; i++) {
      const px = cm2x(xCoords[i])
      drawTick(ctx, px, yDim, 5 * pxPerCm)
      if (i > 0) {
        const spanM = (xCoords[i] - xCoords[i - 1]) / 100
        const mid = (cm2x(xCoords[i - 1]) + px) / 2
        ctx.fillText(`${spanM.toFixed(2)}m`, mid, yDim - 5 * pxPerCm)
      }
    }
  }

  if (yCoords.length >= 2) {
    const xDim = leftPx - dimInner
    ctx.strokeStyle = theme.accent
    ctx.beginPath()
    ctx.moveTo(xDim, topPx - 6 * pxPerCm)
    ctx.lineTo(xDim, bottomPx + 6 * pxPerCm)
    ctx.stroke()
    for (let i = 0; i < yCoords.length; i++) {
      const py = cm2y(yCoords[i])
      drawTick(ctx, xDim, py, 5 * pxPerCm)
      if (i > 0) {
        const spanM = (yCoords[i] - yCoords[i - 1]) / 100
        const mid = (cm2y(yCoords[i - 1]) + py) / 2
        ctx.save()
        ctx.translate(xDim - 6 * pxPerCm, mid)
        ctx.rotate(-Math.PI / 2)
        ctx.fillStyle = theme.ink
        ctx.textAlign = 'center'
        ctx.textBaseline = 'bottom'
        ctx.fillText(`${spanM.toFixed(2)}m`, 0, 0)
        ctx.restore()
      }
    }
  }
  ctx.restore()

  // 4. Room footprint tint
  for (const room of plan.rooms) {
    ctx.save()
    ctx.beginPath()
    room.polygon.forEach((pt, idx) => {
      const x = cm2x(pt.x_cm)
      const y = cm2y(pt.y_cm)
      if (idx === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.closePath()
    ctx.fillStyle = 'rgba(255, 255, 255, 0.032)'
    ctx.fill()
    ctx.restore()
  }

  // 5. Crisp White-Model furniture, consoles, plant & dock (1:1 twin of Konva 2D!)
  const occupied = drawDraftedFurniture(ctx, plan, theme, cm2x, cm2y, pxPerCm, bounds.right - bounds.left, bounds.bottom - bounds.top)

  // 5b. Room labels placed using the exact same collision-free solver as Konva 2D
  for (const room of plan.rooms) {
    const labelW = Math.max(Array.from(room.name).length * 20 + 6, 60)
    const box = findRoomLabelBounds(room, labelW, 24, occupied)
    if (!box) continue
    occupied.push(box)
    ctx.save()
    ctx.fillStyle = theme.ink
    ctx.globalAlpha = 0.78
    ctx.font = `700 ${Math.round(17 * pxPerCm)}px "PingFang SC", "Microsoft YaHei", sans-serif`
    ctx.textAlign = 'left'
    ctx.textBaseline = 'top'
    ctx.fillText(room.name, cm2x(box.left), cm2y(box.top))
    ctx.restore()
  }

  // 6. Architectural double-lined walls, windows & 90° dashed door swing arcs (matching Konva WallRail 1:1)
  for (const wall of plan.walls) {
    const dx = wall.end.x_cm - wall.start.x_cm
    const dy = wall.end.y_cm - wall.start.y_cm
    const length = Math.hypot(dx, dy)
    if (length < 1) continue
    const angle = Math.atan2(dy, dx)
    const thicknessPx = Math.max(wall.thickness_cm, 15) * pxPerCm
    const wallDoors = plan.openings
      .filter((o) => o.wallId === wall.id)
      .map((o) => ({ start: o.start_offset_cm, end: o.end_offset_cm, opening: o }))
    const windows = designWindows(wall, plan, length, wallDoors).map((w) => ({ ...w, opening: null }))
    const gaps = [...wallDoors, ...windows].sort((a, b) => a.start - b.start)

    ctx.save()
    ctx.translate(cm2x(wall.start.x_cm), cm2y(wall.start.y_cm))
    ctx.rotate(angle)

    const drawWallSegment = (startCm: number, endCm: number) => {
      if (endCm <= startCm) return
      const sx = startCm * pxPerCm
      const sw = (endCm - startCm) * pxPerCm
      const half = thicknessPx / 2
      ctx.fillStyle = theme.wallFill
      ctx.fillRect(sx, -half, sw, thicknessPx)
      ctx.strokeStyle = theme.wallStroke
      ctx.lineWidth = Math.max(1.6, 2.0 * pxPerCm)
      ctx.beginPath()
      ctx.moveTo(sx, -half + 1.2 * pxPerCm)
      ctx.lineTo(sx + sw, -half + 1.2 * pxPerCm)
      ctx.moveTo(sx, half - 1.2 * pxPerCm)
      ctx.lineTo(sx + sw, half - 1.2 * pxPerCm)
      ctx.stroke()
    }

    let cursor = -Math.max(wall.thickness_cm, 14) / 2
    for (const gap of gaps) {
      drawWallSegment(cursor, gap.start)
      cursor = gap.end
      const gx = gap.start * pxPerCm
      const gw = (gap.end - gap.start) * pxPerCm
      if (gap.opening) {
        ctx.save()
        ctx.strokeStyle = theme.doorArc
        ctx.lineWidth = 1.6
        ctx.setLineDash([5, 4])
        ctx.beginPath()
        ctx.arc(gx, 0, gw, -Math.PI / 2, 0)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.strokeStyle = theme.accent
        ctx.lineWidth = 2.4
        ctx.beginPath()
        ctx.moveTo(gx, 0)
        if (gap.opening.is_open) ctx.lineTo(gx, -gw)
        else ctx.lineTo(gx + gw, 0)
        ctx.stroke()
        ctx.restore()
      } else {
        ctx.fillStyle = theme.paper
        ctx.fillRect(gx, -thicknessPx / 2, gw, thicknessPx)
        ctx.strokeStyle = theme.wallStroke
        ctx.lineWidth = 1.5
        ctx.strokeRect(gx, -thicknessPx / 2, gw, thicknessPx)
        ctx.beginPath()
        ctx.moveTo(gx, -thicknessPx * 0.16)
        ctx.lineTo(gx + gw, -thicknessPx * 0.16)
        ctx.moveTo(gx, thicknessPx * 0.16)
        ctx.lineTo(gx + gw, thicknessPx * 0.16)
        ctx.stroke()
      }
    }
    drawWallSegment(cursor, length + Math.max(wall.thickness_cm, 14) / 2)
    ctx.restore()
  }

  // 7. Outer architectural title stamp (1:1 aligned with Konva 2D)
  ctx.save()
  const stampX = rightPx
  const stampY = bottomPx + 22 * pxPerCm
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = theme.inkMuted
  ctx.font = `800 ${Math.round(12 * pxPerCm)}px "Montserrat", "Segoe UI", sans-serif`
  ctx.fillText(`AURAHOME // PLAN 1:50 · ${((bounds.right - bounds.left) / 100).toFixed(1)}×${((bounds.bottom - bounds.top) / 100).toFixed(1)}M`, stampX, stampY)
  ctx.restore()

  return canvas
}

export interface BlueprintSheetHandle {
  mesh: THREE.Mesh
  updateTheme: (timeOfDay: TimeOfDay, plan: FloorPlanSnapshot, guest: boolean) => void
  setState: (draw: number, opacity: number, time: number, exposure?: number) => void
  dispose: () => void
}

export function createBlueprintSheet(
  plan: FloorPlanSnapshot,
  guest: boolean,
  initialTimeOfDay: TimeOfDay,
  maxAnisotropy: number,
): BlueprintSheetHandle {
  const bounds = visibleBounds(plan, guest)
  const center = cmToWorld(plan, (bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2)
  const houseW = (bounds.right - bounds.left) / 100
  const houseH = (bounds.bottom - bounds.top) / 100
  const sheetW = Math.max(houseW + 7.2, (houseH + 5.2) * 1.55)
  const sheetH = Math.max(houseH + 5.2, sheetW / 1.65)

  const makeTexture = (snapshot: FloorPlanSnapshot, isGuest: boolean) => {
    const canvas = drawBlueprintCanvas(snapshot, isGuest, BLUEPRINT_WHITE_MODEL, sheetW, sheetH, center.x, center.z)
    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = Math.min(8, maxAnisotropy)
    tex.needsUpdate = true
    return tex
  }

  let currentTex = makeTexture(plan, guest)
  const theme0 = BLUEPRINT_WHITE_MODEL
  void initialTimeOfDay

  const uniforms = {
    uMap: { value: currentTex },
    uDraw: { value: 1.0 },
    uOpacity: { value: 0.0 },
    uTime: { value: 0.0 },
    uExposure: { value: 1.04 },
    uPaper: { value: new THREE.Color(...theme0.paperRgb) },
    uMeniscus: { value: new THREE.Color(...theme0.meniscus) },
    uWash: { value: new THREE.Color(...theme0.wash) },
    uBackrun: { value: new THREE.Color(...theme0.backrun) },
    uOriginXZ: { value: new THREE.Vector2(center.x - houseW * 0.62, center.z - houseH * 0.62) },
    uSpanXZ: { value: new THREE.Vector2(houseW * 1.24, houseH * 1.24) },
  }

  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      // Exact closed-form inverse of Three.js ACESFilmicToneMapping so blueprint sRGB colors
      // match Konva 2D with 0/255 RGB delta regardless of toneMappingExposure / timeOfDay.
      vec3 inverseACESFilmic(vec3 targetLinear, float exposure) {
        const mat3 INV_ACES_OUT = mat3(
          vec3(0.643038, 0.059269, 0.005962),
          vec3(0.311187, 0.931436, 0.063929),
          vec3(0.045775, 0.009295, 0.930118)
        );
        const mat3 INV_ACES_IN = mat3(
          vec3(1.764741, -0.147028, -0.036337),
          vec3(-0.675778, 1.160252, -0.162436),
          vec3(-0.088963, -0.013224, 1.198773)
        );
        vec3 z = clamp(INV_ACES_OUT * targetLinear, vec3(0.0), vec3(0.992));
        vec3 A = 1.0 - 0.983729 * z;
        vec3 B = 0.0245786 - 0.4329510 * z;
        vec3 C = -0.000090537 - 0.238081 * z;
        vec3 v = (-B + sqrt(max(vec3(0.0), B * B - 4.0 * A * C))) / (2.0 * A);
        return max(vec3(0.0), (INV_ACES_IN * v) * (0.6 / max(exposure, 0.05)));
      }

      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform float uDraw;
      uniform float uOpacity;
      uniform float uTime;
      uniform float uExposure;
      uniform vec3 uPaper;
      uniform vec3 uMeniscus;
      uniform vec3 uWash;
      uniform vec3 uBackrun;
      uniform vec2 uOriginXZ;
      uniform vec2 uSpanXZ;

      varying vec2 vUv;
      varying vec3 vWorldPos;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      float inkFbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 3; i++) {
          v += a * vnoise(p);
          p = p * 2.03 + vec2(17.1, 31.7);
          a *= 0.5;
        }
        return v;
      }

      // Exact closed-form inverse of Three.js ACESFilmicToneMapping so blueprint sRGB colors
      // match Konva 2D with 0/255 RGB delta regardless of toneMappingExposure / timeOfDay.
      vec3 inverseACESFilmic(vec3 targetLinear, float exposure) {
        const mat3 INV_ACES_OUT = mat3(
          vec3(0.643038, 0.059269, 0.005962),
          vec3(0.311187, 0.931436, 0.063929),
          vec3(0.045775, 0.009295, 0.930118)
        );
        const mat3 INV_ACES_IN = mat3(
          vec3(1.764741, -0.147028, -0.036337),
          vec3(-0.675778, 1.160252, -0.162436),
          vec3(-0.088963, -0.013224, 1.198773)
        );
        vec3 z = clamp(INV_ACES_OUT * targetLinear, vec3(0.0), vec3(0.992));
        vec3 A = 1.0 - 0.983729 * z;
        vec3 B = 0.0245786 - 0.4329510 * z;
        vec3 C = -0.000090537 - 0.238081 * z;
        vec3 v = (-B + sqrt(max(vec3(0.0), B * B - 4.0 * A * C))) / (2.0 * A);
        return max(vec3(0.0), (INV_ACES_IN * v) * (0.6 / max(exposure, 0.05)));
      }

      void main() {
        if (uOpacity <= 0.002) discard;

        vec2 wp = vWorldPos.xz;
        float nMacro = inkFbm(wp * 0.44 + vec2(uTime * 0.06, -uTime * 0.08));
        float nMid   = inkFbm(wp * 1.25 + vec2(-uTime * 0.09, uTime * 0.12));
        float nFine  = inkFbm(wp * 3.80 + vec2(uTime * 0.04, 0.0));

        vec2 normP = (wp - uOriginXZ) / max(uSpanXZ, vec2(0.01));
        float diagBase = clamp(normP.x * 0.56 + normP.y * 0.44, -0.22, 1.28);
        float d = diagBase + (nMacro - 0.5) * 0.145 + (nMid - 0.5) * 0.052 + (nFine - 0.5) * 0.018;
        float sweep = mix(-0.10, 1.20, uDraw);
        float reveal = 1.0 - smoothstep(sweep - 0.072, sweep + 0.014, d);

        float activeWin    = smoothstep(0.01, 0.09, uDraw) * (1.0 - smoothstep(0.92, 1.0, uDraw));
        float dampLead     = exp(-pow((d - (sweep + 0.042)) * 13.5, 2.0)) * activeWin * (0.5 + 0.6 * nMid);
        float waterBackrun = exp(-pow((d - (sweep - 0.022)) * 13.0, 2.0)) * activeWin * (0.45 + 0.85 * nMacro);
        float meniscus     = exp(-pow((d - (sweep - 0.004)) * 36.0, 2.0)) * activeWin * (0.45 + 0.72 * nFine);
        float accentWash   = exp(-pow((d - (sweep + 0.012)) * 25.0, 2.0)) * activeWin * (0.42 + 0.68 * nMid);

        vec4 texSample = texture2D(uMap, vUv);
        if (texSample.a <= 0.004) discard;

        vec3 tex = texSample.rgb;
        vec3 col = tex;
        col = mix(col, uBackrun, clamp(waterBackrun * 0.36, 0.0, 0.42));
        col = mix(col, uWash, clamp(accentWash * 0.32, 0.0, 0.36));
        col = mix(col, uMeniscus, clamp(meniscus * 0.44, 0.0, 0.48));

        vec2 sunDir = normalize(vec2(0.66, 0.75));
        vec2 sunPerp = vec2(-sunDir.y, sunDir.x);
        vec2 rel = wp - (uOriginXZ + uSpanXZ * 0.5);
        float perpC = dot(rel, sunPerp);
        float alongC = dot(rel, sunDir);
        float beam = smoothstep(-5.6, -1.6, perpC + sin(uTime * 0.42) * 0.25)
                   * (1.0 - smoothstep(1.9, 5.4, perpC + sin(uTime * 0.42) * 0.25));
        vec2 sway = vec2(sin(uTime * 0.64 + alongC * 0.15) * 0.24, cos(uTime * 0.52 + perpC * 0.16) * 0.16);
        float canopy = inkFbm(vec2(perpC * 0.50, alongC * 0.28) * 1.45 + sway * 0.6);
        float leafShadow = smoothstep(0.42, 0.74, canopy) * 0.22;
        float lit = clamp(beam * (1.0 - leafShadow * 0.55), 0.0, 1.0);
        // Keep interior cobalt & white-model brightness 100% identical to Konva 2D when uDraw = 1
        col *= mix(vec3(1.0), vec3(1.03, 1.04, 1.06), lit * activeWin);
        col = inverseACESFilmic(col, uExposure);

        float revealMask = mix(1.0, max(reveal, dampLead * 0.55), step(uDraw, 0.999));
        float alpha = texSample.a * uOpacity * revealMask;
        if (alpha <= 0.002) discard;
        gl_FragColor = vec4(col, alpha);
        #include <colorspace_fragment>
      }
    `,
  })

  const geometry = new THREE.PlaneGeometry(sheetW, sheetH)
  const mesh = new THREE.Mesh(geometry, material)
  mesh.rotation.x = -Math.PI / 2
  mesh.position.set(center.x, -0.008, center.z)
  mesh.renderOrder = -4
  mesh.visible = false
  mesh.raycast = () => {}

  return {
    mesh,
    updateTheme(_timeOfDay, snapshot, isGuest) {
      const nextTex = makeTexture(snapshot, isGuest)
      currentTex.dispose()
      currentTex = nextTex
      uniforms.uMap.value = currentTex
    },
    setState(draw, opacity, time, exposure = 1.04) {
      uniforms.uDraw.value = draw
      uniforms.uOpacity.value = opacity
      uniforms.uTime.value = time
      uniforms.uExposure.value = exposure
      mesh.visible = opacity > 0.002
    },
    dispose() {
      currentTex.dispose()
      geometry.dispose()
      material.dispose()
    },
  }
}
