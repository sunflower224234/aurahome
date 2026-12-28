import type { DeviceType, FloorPlanSnapshot, PlacedFurniture, Point, Room, Wall } from '../../types/smarthome'

import type Konva from 'konva'

export function newLayoutId() {
  return crypto.getRandomValues(new Uint32Array(4)).join('-')
}

export const FURNITURE_MIME = 'application/x-aurahome-type'

// Keep the plan and the overhead frame of the 3D transition at the same scale.
export function fitPlanScale(viewWidth: number, viewHeight: number, widthCm: number, heightCm: number) {
  return Math.min(
    (viewWidth - Math.min(148, viewWidth * 0.21)) / widthCm,
    (viewHeight - Math.min(136, viewHeight * 0.24)) / heightCm,
  )
}

export function roomClip(polygon: FloorPlanSnapshot['rooms'][number]['polygon']) {
  return (context: Konva.Context) => {
    const [first, ...rest] = polygon
    context.beginPath()
    context.moveTo(first.x_cm, first.y_cm)
    for (const point of rest) context.lineTo(point.x_cm, point.y_cm)
    context.closePath()
  }
}

type Footprint = Pick<PlacedFurniture, 'x_cm' | 'y_cm' | 'w_cm' | 'h_cm' | 'rot_deg'>

export interface Bounds {
  left: number
  right: number
  top: number
  bottom: number
}

export type WallSpan = { start: number; end: number }

export function designWindows(wall: Wall, plan: FloorPlanSnapshot, length: number, doors: WallSpan[]): WallSpan[] {
  if (wall.windows) return wall.windows
  const { start, end } = wall
  const vertical = start.x_cm === end.x_cm
  const exterior = vertical
    ? start.x_cm === 0 || start.x_cm === plan.width_cm
    : start.y_cm === end.y_cm && (start.y_cm === 0 || start.y_cm === plan.height_cm)
  if (wall.kind === 'railing' || !exterior || length < 145) return []
  const farSide = vertical ? start.x_cm > 0 : start.y_cm > 0
  const centers = vertical && farSide ? [0.275, 0.744] : [farSide ? 0.63 : 0.27]
  const width = Math.min(vertical ? 145 : 214, length * (vertical ? 0.24 : 0.26))
  // Keep a clear span around the full AC case. Shift procedural windows to the nearest
  // available wall space instead of allowing them to cut through an existing appliance.
  const reserved = [...doors]
  for (const item of plan.furniture) {
    if (item.type_code !== 'ac') continue
    const dx = item.x_cm - start.x_cm, dy = item.y_cm - start.y_cm
    if (Math.abs(vertical ? dx : dy) > 80) continue
    const along = (dx * (end.x_cm - start.x_cm) + dy * (end.y_cm - start.y_cm)) / length
    reserved.push({ start: along - item.w_cm / 2, end: along + item.w_cm / 2 })
  }
  const windows: WallSpan[] = []
  for (const fraction of centers) {
    const ideal = length * fraction - width / 2
    const candidates = [ideal, ...reserved.flatMap(r => [r.start - width - 14, r.end + 14])]
    const x = candidates.filter(x => x >= 8 && x + width <= length - 8 &&
      reserved.every(r => x + width + 14 <= r.start + 1e-6 || x - 14 >= r.end - 1e-6))
      .sort((a, b) => Math.abs(a - ideal) - Math.abs(b - ideal))[0]
    if (x === undefined) continue
    const window = { start: x, end: x + width }
    windows.push(window)
    reserved.push(window)
  }
  return windows
}

export function snapCoordinate(position: number, grid: number, halfSize: number, length: number): number {
  const margin = Math.min(12, Math.max(0, length / 2 - halfSize))
  const min = halfSize + margin
  const max = length - halfSize - margin
  return Math.max(min, Math.min(max, Math.round(position / grid) * grid))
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

export function hitsWall(walls: Wall[], box: Bounds) {
  return walls.some(({ start, end, thickness_cm }) => {
    const pad = thickness_cm / 2
    return segmentIntersectsBounds(start, end, {
      left: box.left - pad, right: box.right + pad, top: box.top - pad, bottom: box.bottom + pad,
    })
  })
}

export function placementRoom(plan: FloorPlanSnapshot, item: PlacedFurniture) {
  const bounds = furnitureBounds(item)
  if (hitsWall(plan.walls, bounds) || (plan.dock && boundsOverlap(bounds, dockClearance(plan.dock)))) return
  if (plan.furniture.some((other) => other.id !== item.id && boundsOverlap(bounds, furnitureBounds(other)))) return
  return findFurnitureRoom(plan.rooms, bounds)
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

export function findFurniturePosition(
  room: Room, furniture: PlacedFurniture[], width: number, height: number, dock: Point | null, grid: number, drop?: Point, walls: Wall[] = [],
) {
  const margin = drop ? 0 : 20
  const { polygon } = room
  const xs = polygon.map((point) => point.x_cm)
  const ys = polygon.map((point) => point.y_cm)
  const halfW = width / 2
  const halfH = height / 2
  const startX = Math.ceil((Math.min(...xs) + halfW + margin - 1e-6) / grid) * grid
  const startY = Math.ceil((Math.min(...ys) + halfH + margin - 1e-6) / grid) * grid
  const endX = Math.max(...xs) - halfW - margin + 1e-6
  const endY = Math.max(...ys) - halfH - margin + 1e-6
  const existing = furniture.filter((item) => item.roomId === room.id).map(furnitureBounds)
  if (dock) existing.push(dockClearance(dock))
  const edges = polygonEdges(polygon)

  let best: Point | null = null
  let closest = Infinity
  for (let y = startY; y <= endY; y += grid) {
    for (let x = startX; x <= endX; x += grid) {
      const distance = drop ? (x - drop.x_cm) ** 2 + (y - drop.y_cm) ** 2 : 0
      if (distance >= closest) continue
      const bounds = { left: x - halfW, top: y - halfH, right: x + halfW, bottom: y + halfH }
      if (existing.some((other) => boundsOverlap(bounds, other))) continue

      const padded = { left: bounds.left - margin, right: bounds.right + margin, top: bounds.top - margin, bottom: bounds.bottom + margin }
      if (!fitsPolygon(padded, edges) || hitsWall(walls, bounds)) continue
      best = { x_cm: x, y_cm: y }
      if (distance === 0) return best
      closest = distance
    }
  }
  return best
}

export type WallDirection = 'vertical' | 'horizontal'

export function partitionAt(plan: FloorPlanSnapshot, point: Point, direction: WallDirection) {
  const room = findFurnitureRoom(plan.rooms, {
    left: point.x_cm, right: point.x_cm, top: point.y_cm, bottom: point.y_cm,
  })
  if (!room || room.polygon.length !== 4) return
  const vertical = direction === 'vertical'
  const axis = vertical ? 'x_cm' : 'y_cm'
  const along = vertical ? 'y_cm' : 'x_cm'
  const coords = [...new Set(room.polygon.map((p) => p[axis]))].sort((a, b) => a - b)
  const ends = [...new Set(room.polygon.map((p) => p[along]))].sort((a, b) => a - b)
  if (coords.length !== 2 || ends.length !== 2) return
  const [lo, hi] = coords
  const [a, b] = ends
  const snap = (value: number) => Math.round(value / plan.edit_grid_cm) * plan.edit_grid_cm
  const split = snap(point[axis])
  if (split - lo < 120 || hi - split < 120 || b - a < 140) return
  const at = (u: number, v: number): Point => vertical ? { x_cm: u, y_cm: v } : { x_cm: v, y_cm: u }
  const start = at(split, a)
  const end = at(split, b)
  const crosses = (bounds: Bounds) => segmentIntersectsBounds(start, end, bounds)
  if (plan.furniture.some(item => hitsWall([{ id: 'preview', start, end, thickness_cm: 10 }], furnitureBounds(item)))) return
  if (plan.walls.some(w => Math.min(w.start[axis], w.end[axis]) <= split && Math.max(w.start[axis], w.end[axis]) >= split
      && Math.max(w.start[along], w.end[along]) > a && Math.min(w.start[along], w.end[along]) < b)) return
  if (plan.dock && crosses(dockClearance(plan.dock))) return
  for (const opening of plan.openings) {
    const wall = plan.walls.find((w) => w.id === opening.wallId)!
    if (wall.start[along] !== wall.end[along] || !ends.includes(wall.start[along])) continue
    const offset = (split - wall.start[axis]) * Math.sign(wall.end[axis] - wall.start[axis])
    if (offset >= opening.start_offset_cm && offset <= opening.end_offset_cm) return
  }
  const center = Math.max(a + 70, Math.min(b - 70, snap(point[along])))
  const rectangle = (u: number, v: number) => [at(u, a), at(v, a), at(v, b), at(u, b)]
  const id = Math.min(0, ...plan.rooms.map((r) => r.id)) - 1
  const rooms = plan.rooms.map((r) => r === room ? { ...r, polygon: rectangle(lo, split) } : r)
  rooms.push({ id, is_public: false, name: `房间 ${rooms.length + 1}`, polygon: rectangle(split, hi) })
  const furniture = plan.furniture.map((item) =>
    item.roomId === room.id && item[axis] > split ? { ...item, roomId: id } : item,
  )
  return { start, end, near: at(split, center - 50), far: at(split, center + 50), rooms, furniture,
    start_offset_cm: center - a - 50, end_offset_cm: center - a + 50 }
}


export function placeItem(plan: FloorPlanSnapshot, type: DeviceType, roomId: number, drop?: Point) {
  const room = plan.rooms.find((r) => r.id === roomId)!
  const { default_w_cm: w_cm, default_h_cm: h_cm, type_code } = type
  const robot = type_code === 'robot'
  const position = robot ? plan.dock : findFurniturePosition(
    room, plan.furniture, w_cm, h_cm, plan.dock, plan.edit_grid_cm, drop, plan.walls,
  )
  if (!position) return
  const names = new Set(plan.furniture.map((item) => item.name))
  const base = (room.name + type.display_name).slice(0, 110)
  let name = base
  for (let n = 2; names.has(name); n++) name = base + ' ' + n
  const id = Math.min(0, ...plan.furniture.map((item) => item.id)) - 1
  const item = {
    id, roomId, type_code, name, x_cm: position.x_cm, y_cm: position.y_cm, w_cm, h_cm,
    rot_deg: 0, blocks_robot: type.category === 'furniture', deviceId: null,
  }
  return { ...plan, furniture: [...plan.furniture, item] }
}


// Only full shared edges between two rectangles can be moved or removed independently.
export function partitions(plan: FloorPlanSnapshot) {
  return plan.walls.flatMap((wall) => {
    const door = plan.openings.find((o) => o.wallId === wall.id && o.id === 'door-' + wall.id)
    if (!door && !wall.id.startsWith('partition-')) return []
    const half = door ? (door.end_offset_cm - door.start_offset_cm) / 2 : 0
    const vertical = wall.start.x_cm === wall.end.x_cm
    const axis = vertical ? 'x_cm' : 'y_cm'
    const along = vertical ? 'y_cm' : 'x_cm'
    const split = wall.start[axis]
    const a = wall.start[along], b = wall.end[along]
    const adjacent = plan.rooms.filter(({ polygon }) =>
      polygon.length === 4 && polygon.every((p) => p[along] === a || p[along] === b)
      && polygon.filter((p) => p[axis] === split).length === 2
      && new Set(polygon.map((p) => p[axis])).size === 2)
    if (adjacent.length !== 2) return []
    const [left, right] = adjacent.sort((r, s) => Math.min(...r.polygon.map((p) => p[axis])) - Math.min(...s.polygon.map((p) => p[axis])))
    const lo = Math.min(...left.polygon.map((p) => p[axis]))
    const hi = Math.max(...right.polygon.map((p) => p[axis]))
    const rectangle = left.polygon.map((p) => p[axis] === split ? { ...p, [axis]: hi } : p)
    const merged: FloorPlanSnapshot = {
      ...plan,
      rooms: plan.rooms.filter((r) => r !== right).map((r) => r === left
        ? { ...left, is_public: left.is_public && right.is_public, polygon: rectangle } : r),
      walls: plan.walls.filter((w) => w !== wall),
      openings: plan.openings.filter((o) => o.wallId !== wall.id),
      furniture: plan.furniture.map((f) => f.roomId === right.id ? { ...f, roomId: left.id } : f),
    }
    const move = (value: number, offset: number) => {
      if (value < lo + 120 || value > hi - 120 || offset < half || offset > b - a - half) return
      if (door && plan.openings.some(o => o.wallId === wall.id && o !== door &&
          offset - half < o.end_offset_cm && offset + half > o.start_offset_cm)) return
      const result = partitionAt(merged, vertical ? { x_cm: value, y_cm: a + offset } : { y_cm: value, x_cm: a + offset },
        vertical ? 'vertical' : 'horizontal')
      if (!result) return
      const newRoom = result.rooms.at(-1)!
      return {
        ...plan,
        walls: plan.walls.map((w) => w === wall ? { ...wall, start: result.start, end: result.end } : w),
        openings: plan.openings.map((o) => o === door ? { ...o, start_offset_cm: offset - half, end_offset_cm: offset + half } : o),
        rooms: plan.rooms.map((r) => r === left ? { ...left, polygon: result.rooms.find((s) => s.id === left.id)!.polygon }
          : r === right ? { ...right, polygon: newRoom.polygon } : r),
        furniture: result.furniture.map((f) => f.roomId === newRoom.id ? { ...f, roomId: right.id } : f),
      }
    }
    return [{ id: wall.id, left, right, split, hasDoor: Boolean(door), offset: door ? door.start_offset_cm + half : (b - a) / 2, merged, move }]
  })
}

// Saved scenes use the exact fixtures used by navigation. Suppress stale decorations during edits.
export function sceneDecor(plan: FloorPlanSnapshot, occupied: Bounds[]) {
  const consoles = []
  let plant: Bounds | undefined
  for (const item of plan.staging ?? []) {
    const { x, y, w, h, rotation } = item
    const bounds = furnitureBounds({ x_cm: x, y_cm: y, w_cm: w, h_cm: h, rot_deg: rotation })
    if (!findFurnitureRoom(plan.rooms, bounds) || hitsWall(plan.walls, bounds)
      || occupied.some(other => boundsOverlap(other, bounds))) continue
    occupied.push(bounds)
    if (item.kind === 'plant') plant = bounds
    else consoles.push(item)
  }
  return { plant, decorativeConsoles: consoles }
}
