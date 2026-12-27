import type { FloorPlanSnapshot as Plan, Point, Wall, Opening } from '../../types/smarthome'
import { dockClearance, furnitureBounds, newLayoutId, segmentIntersectsBounds } from './furnitureGeometry.ts'

const EPS = 1e-6
export const length = (a: Point, b: Point) => Math.hypot(b.x_cm - a.x_cm, b.y_cm - a.y_cm)
const same = (a: Point, b: Point) => length(a, b) < EPS
const cross = (a: Point, b: Point, p: Point) =>
  (b.x_cm - a.x_cm) * (p.y_cm - a.y_cm) - (b.y_cm - a.y_cm) * (p.x_cm - a.x_cm)

function project(p: Point, a: Point, b: Point) {
  const dx = b.x_cm - a.x_cm, dy = b.y_cm - a.y_cm
  const t = Math.max(0, Math.min(1, ((p.x_cm - a.x_cm) * dx + (p.y_cm - a.y_cm) * dy) / (dx * dx + dy * dy || 1)))
  const point = t === 0 ? a : t === 1 ? b : { x_cm: a.x_cm + dx * t, y_cm: a.y_cm + dy * t }
  return { point, gap: length(point, p), offset: t * length(a, b) }
}

export function nearest(plan: Plan, p: Point) {
  return plan.walls.map(wall => ({ wall, ...project(p, wall.start, wall.end) })).sort((a, b) => a.gap - b.gap)[0]
}

export function snap(plan: Plan, p: Point, radius: number, grid: boolean) {
  const step = grid ? plan.edit_grid_cm : 1
  const round = (v: number, max: number) => Math.max(0, Math.min(max, Math.round(v / step) * step))
  const rounded = { x_cm: round(p.x_cm, plan.width_cm), y_cm: round(p.y_cm, plan.height_cm) }
  const hit = nearest(plan, p)
  if (!hit || hit.gap > radius) return rounded
  const corner = plan.walls.flatMap(w => [w.start, w.end]).sort((a, b) => length(p, a) - length(p, b))[0]
  if (length(p, corner) <= radius) return corner
  return project(rounded, hit.wall.start, hit.wall.end).point
}

const on = (p: Point, a: Point, b: Point) => project(p, a, b).gap < EPS
const edges = (points: Point[]) => points.map((a, i) => [a, points[(i + 1) % points.length]] as const)
const boundary = (poly: Point[], p: Point) => edges(poly).some(([a, b]) => on(p, a, b))

function inside(poly: Point[], p: Point) {
  let yes = false
  for (const [a, b] of edges(poly)) {
    if ((a.y_cm > p.y_cm) !== (b.y_cm > p.y_cm) &&
      p.x_cm < a.x_cm + (b.x_cm - a.x_cm) * (p.y_cm - a.y_cm) / (b.y_cm - a.y_cm)) yes = !yes
  }
  return yes
}

// A new wall may end on another wall, but cannot run along it or cross through it.
function conflicts(a: Point, b: Point, c: Point, d: Point) {
  if (on(a, c, d) && on(b, c, d)) return true
  if ([c, d].some(p => on(p, a, b) && !same(p, a) && !same(p, b))) return true
  if (on(a, c, d) || on(b, c, d)) return false
  return cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0
}

function checkSegment(plan: Plan, a: Point, b: Point, walls: Wall[]) {
  if (length(a, b) < 10) throw Error('墙段太短，请拉开两个端点。')
  if (plan.dock && segmentIntersectsBounds(a, b, dockClearance(plan.dock))) throw Error('请避开充电桩。')
  for (const item of plan.furniture) {
    const box = furnitureBounds(item)
    if (segmentIntersectsBounds(a, b, { left: box.left - 5, right: box.right + 5, top: box.top - 5, bottom: box.bottom + 5 }))
      throw Error('墙体碰到「' + item.name + '」，请调整位置。')
  }
  for (const w of walls) {
    if (conflicts(a, b, w.start, w.end)) throw Error('墙段不能交叉或重叠，请在交点处分段。')
    for (const p of [a, b]) {
      const { gap, offset } = project(p, w.start, w.end)
      if (gap < 5 && plan.openings.some(o => o.wallId === w.id && offset >= o.start_offset_cm - 5 && offset <= o.end_offset_cm + 5))
        throw Error('墙端不能落在门洞上。')
    }
  }
}

function area(poly: Point[]) {
  return Math.abs(edges(poly).reduce((sum, [a, b]) => sum + a.x_cm * b.y_cm - b.x_cm * a.y_cm, 0)) / 2
}

// Insert both endpoints in boundary order, then walk the two arcs in opposite rooms.
function divide(poly: Point[], path: Point[]) {
  const start = path[0], end = path.at(-1)!
  const ring = edges(poly).flatMap(([a, b]) => [a, ...[start, end]
    .filter(p => on(p, a, b) && !same(p, a) && !same(p, b))
    .sort((p, q) => length(a, p) - length(a, q))])
  const i = ring.findIndex(p => same(p, start)), j = ring.findIndex(p => same(p, end))
  const arc = (a: number, b: number) => ring.concat(ring).slice(a, (b > a ? b : b + ring.length) + 1)
  const middle = path.slice(1, -1)
  const parts = [[...arc(i, j), ...middle.slice().reverse()], [...arc(j, i), ...middle]]
  if (parts.some(part => area(part) < 1) || Math.abs(area(parts[0]) + area(parts[1]) - area(poly)) > 0.001)
    throw Error('分房线必须位于同一房间内。')
  return parts.sort((a, b) => area(b) - area(a))
}

export function draw(plan: Plan, path: Point[], mode: 'line' | 'divide' | 'outline'): Plan {
  const outline = mode === 'outline'
  if (outline && (plan.rooms.length !== 1 || plan.furniture.length || plan.openings.length))
    throw Error('请在没有家具和门洞的单间户型上绘制外墙。')
  const start = path[0], end = path.at(-1)!
  if (path.length < (outline ? 3 : 2) || same(start, end)) throw Error('请选取不同的端点。')
  if (path.some((p, i) => path.slice(0, i).some(q => same(p, q))))
    throw Error('请勿重复经过同一拐点。')
  const walls = outline ? [] : [...plan.walls]
  const segments = outline ? edges(path) : edges(path).slice(0, -1)
  if (walls.length + segments.length > 200) throw Error('墙段数量超过 200。')
  const room = plan.rooms.find(r => segments.every(([a, b]) => {
    const mid = { x_cm: (a.x_cm + b.x_cm) / 2, y_cm: (a.y_cm + b.y_cm) / 2 }
    return inside(r.polygon, mid) && !boundary(r.polygon, mid)
  }))
  if (!outline && !room) throw Error('请在同一房间内画墙。')
  const split = room && boundary(room.polygon, start) && boundary(room.polygon, end)
  if (mode === 'divide' && !split) throw Error('请从房间边界画到同一房间的另一处边界。')
  if (!outline && path.slice(1, -1).some(p => boundary(room!.polygon, p))) throw Error('拐点应位于房间内部。')
  for (const [a, b] of segments) {
    if (path.some(p => !same(p, a) && !same(p, b) && on(p, a, b))) throw Error('墙段不能穿过其他拐点。')
    checkSegment(plan, a, b, walls)
    walls.push({ id: (outline ? 'outer-' : split ? 'cut-' : 'loose-') + newLayoutId(), start: a, end: b, thickness_cm: 10 })
  }
  if (outline) {
    if (area(path) < 1 || (plan.dock && !inside(path, plan.dock))) throw Error('请画出有效的闭合房间，并将充电桩留在室内。')
    return { ...plan, walls, rooms: [{ ...plan.rooms[0], polygon: path }] }
  }
  if (!split) return { ...plan, walls }
  if (plan.rooms.length >= 200) throw Error('房间数量已达上限。')
  const [original, added] = divide(room.polygon, path)
  const id = Math.min(0, ...plan.rooms.map(r => r.id)) - 1
  let n = plan.rooms.length + 1
  while (plan.rooms.some(r => r.name === '房间 ' + n)) n++
  const rooms = plan.rooms.map(r => r === room ? { ...r, polygon: original } : r)
  rooms.push({ id, name: '房间 ' + n, is_public: false, polygon: added })
  const furniture = plan.furniture.map(item => item.roomId === room.id && inside(added, item) ? { ...item, roomId: id } : item)
  return { ...plan, walls, rooms, furniture }
}

export function putDoor(plan: Plan, wall: Wall, center: number, width: number, open: boolean, old?: Opening): Plan {
  const start = center - width / 2, end = center + width / 2
  if (!Number.isFinite(start + end) || width <= 0 || start < 0 || end > length(wall.start, wall.end))
    throw Error('门洞超出墙段，请调整宽度或中心位置。')
  if (!old && plan.openings.length >= 200) throw Error('门洞数量已达上限。')
  if (plan.openings.some(o => o !== old && o.wallId === wall.id && o.start_offset_cm < end && start < o.end_offset_cm))
    throw Error('门洞与已有门洞重叠。')
  for (const w of plan.walls) {
    if (w === wall) continue
    for (const p of [w.start, w.end]) {
      const { gap, offset } = project(p, wall.start, wall.end)
      if (gap < EPS && offset > EPS && offset < length(wall.start, wall.end) - EPS &&
          offset >= start - w.thickness_cm / 2 && offset <= end + w.thickness_cm / 2)
        throw Error('门洞不能压住另一面墙的连接点。')
    }
  }
  const door = { id: old?.id ?? newLayoutId(), wallId: wall.id, start_offset_cm: start, end_offset_cm: end, is_open: open }
  return { ...plan, openings: old ? plan.openings.map(o => o === old ? door : o) : [...plan.openings, door] }
}
