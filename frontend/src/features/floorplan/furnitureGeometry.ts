import type { FloorPlanSnapshot, PlacedFurniture, Point, Room, Wall } from '../../types/smarthome'

type Footprint = Pick<PlacedFurniture, 'x_cm' | 'y_cm' | 'w_cm' | 'h_cm' | 'rot_deg'>

export interface Bounds {
  left: number
  right: number
  top: number
  bottom: number
}

export type WallSpan = { start: number; end: number }

export function designWindows(wall: Wall, plan: FloorPlanSnapshot, length: number, doors: WallSpan[]): WallSpan[] {
  const { start, end } = wall
  const vertical = start.x_cm === end.x_cm
  const exterior = vertical
    ? start.x_cm === 0 || start.x_cm === plan.width_cm
    : start.y_cm === end.y_cm && (start.y_cm === 0 || start.y_cm === plan.height_cm)
  if (!exterior || length < 145) return []
  const farSide = vertical ? start.x_cm > 0 : start.y_cm > 0
  const centers = vertical && farSide ? [0.275, 0.744] : [farSide ? 0.63 : 0.27]
  const width = Math.min(vertical ? 145 : 214, length * (vertical ? 0.24 : 0.26))
  return centers
    .map((fraction) => ({ start: length * fraction - width / 2, end: length * fraction + width / 2 }))
    .filter((window) => !doors.some((door) => window.start - 14 < door.end && window.end + 14 > door.start))
}

export function furnitureBounds(item: Footprint): Bounds {
  const radians = (item.rot_deg * Math.PI) / 180
  const cos = Math.abs(Math.cos(radians))
  const sin = Math.abs(Math.sin(radians))
  const halfW = (item.w_cm * cos + item.h_cm * sin) / 2
  const halfH = (item.w_cm * sin + item.h_cm * cos) / 2
  return { left: item.x_cm - halfW, right: item.x_cm + halfW, top: item.y_cm - halfH, bottom: item.y_cm + halfH }
}

export function boundsOverlap(a: Bounds, b: Bounds): boolean {
  const tolerance = 1e-6
  return Math.min(a.right, b.right) - Math.max(a.left, b.left) > tolerance
    && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > tolerance
}

export function dockClearance(dock: Point): Bounds {
  return { left: dock.x_cm - 40, right: dock.x_cm + 40, top: dock.y_cm - 40, bottom: dock.y_cm + 40 }
}

export function segmentIntersectsBounds(a: Point, b: Point, { left, right, top, bottom }: Bounds): boolean {
  if (a.x_cm === b.x_cm) {
    return a.x_cm > left && a.x_cm < right && Math.max(a.y_cm, b.y_cm) > top && Math.min(a.y_cm, b.y_cm) < bottom
  }
  const minX = Math.max(Math.min(a.x_cm, b.x_cm), left)
  const maxX = Math.min(Math.max(a.x_cm, b.x_cm), right)
  if (minX > maxX || maxX <= left || minX >= right) return false
  const slope = (b.y_cm - a.y_cm) / (b.x_cm - a.x_cm)
  const y1 = a.y_cm + (minX - a.x_cm) * slope
  const y2 = a.y_cm + (maxX - a.x_cm) * slope
  return Math.max(y1, y2) > top && Math.min(y1, y2) < bottom
}

function polygonEdges(polygon: Point[]) {
  return polygon.map((point, index) => [point, polygon[(index + 1) % polygon.length]] as const)
}

function fitsPolygon(bounds: Bounds, edges: ReturnType<typeof polygonEdges>): boolean {
  const x = (bounds.left + bounds.right) / 2
  const y = (bounds.top + bounds.bottom) / 2
  let inside = false
  for (const [a, b] of edges) {
    if (segmentIntersectsBounds(a, b, bounds)) return false
    if ((a.y_cm > y) !== (b.y_cm > y) && x < a.x_cm + ((b.x_cm - a.x_cm) * (y - a.y_cm)) / (b.y_cm - a.y_cm)) {
      inside = !inside
    }
  }
  return inside
}

export function findFurnitureRoom(rooms: Room[], bounds: Bounds) {
  return rooms.find(({ polygon }) => fitsPolygon(bounds, polygonEdges(polygon)))
}

export function findRoomLabelBounds(room: Room, width: number, height: number, occupied: Bounds[]): Bounds | undefined {
  const left = Math.min(...room.polygon.map((point) => point.x_cm)) + 24
  const top = Math.min(...room.polygon.map((point) => point.y_cm)) + 24
  const right = Math.max(...room.polygon.map((point) => point.x_cm)) - 12
  const bottom = Math.max(...room.polygon.map((point) => point.y_cm)) - 12
  const edges = polygonEdges(room.polygon)
  for (let x = left; x + width <= right; x += 16) {
    for (let y = top; y + height <= bottom; y += 12) {
      const bounds = { left: x, right: x + width, top: y, bottom: y + height }
      if (fitsPolygon(bounds, edges) && !occupied.some((item) => boundsOverlap(bounds, item))) return bounds
    }
  }
  return undefined
}

export function findFurniturePosition(room: Room, furniture: PlacedFurniture[], width: number, height: number, dock?: Point | null) {
  const grid = 20
  const margin = 20
  const { polygon } = room
  const xs = polygon.map((point) => point.x_cm)
  const ys = polygon.map((point) => point.y_cm)
  const halfW = width / 2
  const halfH = height / 2
  const startX = Math.ceil((Math.min(...xs) + halfW + margin) / grid) * grid
  const startY = Math.ceil((Math.min(...ys) + halfH + margin) / grid) * grid
  const endX = Math.max(...xs) - halfW - margin
  const endY = Math.max(...ys) - halfH - margin
  const existing = furniture.filter((item) => item.roomId === room.id).map(furnitureBounds)
  if (dock) existing.push(dockClearance(dock))
  const edges = polygonEdges(polygon)

  for (let y = startY; y <= endY; y += grid) {
    for (let x = startX; x <= endX; x += grid) {
      const bounds = furnitureBounds({ x_cm: x, y_cm: y, w_cm: width, h_cm: height, rot_deg: 0 })
      if (existing.some((other) => boundsOverlap(bounds, other))) continue

      const padded = { left: bounds.left - margin, right: bounds.right + margin, top: bounds.top - margin, bottom: bounds.bottom + margin }
      if (fitsPolygon(padded, edges)) return { x_cm: x, y_cm: y }
    }
  }
  return null
}
