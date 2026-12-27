import type { FloorPlanSnapshot as Plan, Point, Wall, Opening } from '../../types/smarthome'
import { findFurnitureRoom, hitsWall, dockClearance, furnitureBounds, newLayoutId, segmentIntersectsBounds } from './furnitureGeometry.ts'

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

export function putDoor(plan: Plan, wall: Wall, center: number, width: number, open: boolean, old?: Opening, kind: Opening['kind'] = old?.kind ?? 'swing', direction: Opening['direction'] = old?.direction): Plan {
  if (wall.kind === 'railing') throw Error('护栏不能开门，请选择普通墙面。')
  if (kind === 'sliding' && width < 60) throw Error('推拉门宽度至少 60 cm。')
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
  if (wall.windows?.some(w => start < w.end+14 && end > w.start-14)) throw Error('门与自定义窗户至少相距 14 cm。')
  const door = { kind, ...(direction && kind === 'swing' ? {direction} : {}), id: old?.id ?? newLayoutId(), wallId: wall.id, start_offset_cm: start, end_offset_cm: end, is_open: open }
  return { ...plan, openings: old ? plan.openings.map(o => o === old ? door : o) : [...plan.openings, door] }
}

// Each physical junction can occur in multiple room outlines and in the middle of a long wall.
export function junctions(plan: Plan) {
  return plan.walls.flatMap(w => [w.start, w.end]).filter((p, i, all) => all.findIndex(q => same(p, q)) === i)
}

function orientation(poly: Point[]) {
  return edges(poly).reduce((sum, [a, b]) => sum + a.x_cm * b.y_cm - b.x_cm * a.y_cm, 0)
}

function validateShape(before: Plan, plan: Plan) {
  if (plan.walls.length > 200) throw Error('墙段数量超过 200。')
  for (const [i, room] of plan.rooms.entries()) {
    const poly = room.polygon
    if (poly.length > 32) throw Error(room.name + ' 超过 32 个顶点。')
    if (area(poly) < 1 || orientation(poly) * orientation(before.rooms[i].polygon) <= 0)
      throw Error('不能把房间压扁或翻转。')
  }
  const nodes = junctions(plan)
  for (const [i, w] of plan.walls.entries()) {
    const { start, end } = w
    if (length(start, end) < 10) throw Error('墙段至少需要 10 厘米。')
    if ([start, end].some(p => p.x_cm < 0 || p.x_cm > plan.width_cm || p.y_cm < 0 || p.y_cm > plan.height_cm))
      throw Error('超出画布，请先调整画布尺寸。')
    for (const other of plan.walls.slice(i + 1)) {
      const { start: a, end: b } = other
      if ((on(start, a, b) && on(end, a, b)) || (on(a, start, end) && on(b, start, end)) ||
        (conflicts(start, end, a, b) && conflicts(a, b, start, end)))
        throw Error('墙体不能交叉或重叠。')
    }
    if (plan.dock && segmentIntersectsBounds(start, end, dockClearance(plan.dock)))
      throw Error('墙体离充电桩太近。')
  }
  if (plan.dock && !plan.rooms.some(r => inside(r.polygon, plan.dock!))) throw Error('请将充电桩留在室内。')
  for (const item of plan.furniture) {
    const room = plan.rooms.find(r => r.id === item.roomId)
    if (!room || !findFurnitureRoom([room], furnitureBounds(item)) || hitsWall(plan.walls, furnitureBounds(item)))
      throw Error('请先移动「' + item.name + '」，避免家具碰墙或移出房间。')
  }
  for (const o of plan.openings) {
    const w = plan.walls.find(w => w.id === o.wallId)!
    if (o.end_offset_cm > length(w.start, w.end) + EPS) throw Error('墙段太短，放不下原来的门洞。')
    for (const p of nodes) {
      if (same(p, w.start) || same(p, w.end)) continue
      const hit = project(p, w.start, w.end)
      if (hit.gap < EPS && hit.offset >= o.start_offset_cm - 5 && hit.offset <= o.end_offset_cm + 5)
        throw Error('墙角不能移到门洞上。')
    }
  }
  return plan
}

export function resizeCanvas(plan: Plan, width: number, height: number, center: boolean, shiftX = 0, shiftY = 0): Plan {
  if (![width, height].every(v => Number.isInteger(v) && v >= 100 && v <= 5000))
    throw Error('画布长宽应在 100 到 5000 厘米之间。')
  const dx = center ? Math.floor((width - plan.width_cm) / 2) : shiftX
  const dy = center ? Math.floor((height - plan.height_cm) / 2) : shiftY
  const shift = <T extends Point>(p: T) => ({ ...p, x_cm: p.x_cm + dx, y_cm: p.y_cm + dy })
  return validateShape(plan, {
    ...plan, width_cm: width, height_cm: height,
    exclusions: plan.exclusions?.map(z=>({...z,x:z.x+dx,y:z.y+dy})),
    staging: plan.staging?.map(item => ({ ...item, x: item.x + dx, y: item.y + dy })),
    rooms: plan.rooms.map(r => ({ ...r, polygon: r.polygon.map(shift) })),
    walls: plan.walls.map(w => ({ ...w, start: shift(w.start), end: shift(w.end) })),
    furniture: plan.furniture.map(shift), dock: plan.dock && shift(plan.dock),
  })
}

export function reshape(plan: Plan, moving: Point[], dx: number, dy: number): Plan {
  const nodes = junctions(plan)
  const shift = (p: Point) => moving.some(q => same(p, q)) ? { x_cm: p.x_cm + dx, y_cm: p.y_cm + dy } : p
  const control = [...nodes, ...moving.filter(p => !nodes.some(q => same(p, q)))]
  if (control.some((p, i) => control.slice(i + 1).some(q => same(shift(p), shift(q)))))
    throw Error('两个墙角不能合并到同一点。')

  // Keep sliding T-junctions on their original wall. Split only where a straight line bends.
  function bends(a: Point, b: Point) {
    const interior = control.filter(p => !same(p, a) && !same(p, b) && on(p, a, b))
      .sort((p, q) => length(a, p) - length(a, q))
    const points = [a, ...interior, b].map(shift)
    return interior.filter((_, i) => !on(points[i + 1], points[i], points[i + 2]))
  }
  const rooms = plan.rooms.map(room => ({
    ...room, polygon: edges(room.polygon).flatMap(([a, b]) => [a, ...bends(a, b)].map(shift)),
  }))
  const openings: Opening[] = []
  const walls = plan.walls.flatMap(w => {
    const anchors = [w.start, ...bends(w.start, w.end), w.end]
    if (w.windows?.length && anchors.length > 2) throw Error('请先移除自定义窗户再折弯该墙。')
    const parts = anchors.slice(1).map((p, i) => ({
      ...w, id: i ? 'bend-' + newLayoutId() : w.id, start: shift(anchors[i]), end: shift(p),
    }))
    for (const door of plan.openings.filter(o => o.wallId === w.id)) {
      const i = parts.findIndex((_, j) => length(w.start, anchors[j + 1]) >= door.end_offset_cm - EPS)
      const offset = length(w.start, anchors[i])
      if (offset > door.start_offset_cm + EPS) throw Error('不能在门洞中间增加拐点。')
      const width = door.end_offset_cm - door.start_offset_cm
      const oldSpan = length(anchors[i], anchors[i + 1])
      const span = length(parts[i].start, parts[i].end)
      if (span < width - EPS) throw Error('墙段太短，放不下原来的门洞。')
      const start = Math.max(0, Math.min(span - width, door.start_offset_cm - offset))
      if (openings.some(o => o.wallId === parts[i].id && o.end_offset_cm > start && o.start_offset_cm < start + width))
        throw Error('调整后门洞会重叠。')
      openings.push(Math.abs(span - oldSpan) < EPS && !i ? door :
        { ...door, wallId: parts[i].id, start_offset_cm: start, end_offset_cm: start + width })
    }
    return parts
  })
  return validateShape(plan, { ...plan, rooms, walls, openings })
}

// Select the exterior run between adjacent junctions, even on a wall shared by two rooms.
export function exteriorRun(plan: Plan, wall: Wall, offset: number) {
  const { start, end } = wall
  const span = length(start, end)
  const ux = (end.x_cm - start.x_cm) / span, uy = (end.y_cm - start.y_cm) / span
  const at = (s: number, depth = 0) => ({
    x_cm: start.x_cm + ux * s - uy * depth, y_cm: start.y_cm + uy * s + ux * depth,
  })
  const joints = junctions(plan).filter(p => on(p, start, end)).map(p => length(start, p)).sort((a, b) => a - b)
  const index = joints.findIndex(v => v > offset + EPS)
  const last = index < 0 ? joints.length - 1 : index
  const lo = joints[last - 1], hi = joints[last]
  const mid = (lo + hi) / 2
  const side = (sign: number) => plan.rooms.find(r => boundary(r.polygon, at(mid)) && inside(r.polygon, at(mid, sign)))
  const plus = side(1), minus = side(-1)
  if (Boolean(plus) === Boolean(minus)) throw Error('请选择房间朝外的一面墙。')
  const sign = plus ? -1 : 1
  return { wall, room: (plus ?? minus)!, lo, hi, mid, span, at, sign, nx: -uy * sign, ny: ux * sign }
}

type Run = ReturnType<typeof exteriorRun>

function growToFit(plan: Plan, points: Point[]) {
  // Expand on the required side only. Whole grid steps keep an existing dock on the same grid.
  const pad = (v: number) => Math.ceil(Math.max(0, v - EPS) / plan.robot_grid_cm) * plan.robot_grid_cm
  const dx = pad(-Math.min(...points.map(p => p.x_cm))), dy = pad(-Math.min(...points.map(p => p.y_cm)))
  const width = plan.width_cm + dx + Math.ceil(Math.max(0, ...points.map(p => p.x_cm - plan.width_cm - EPS)))
  const height = plan.height_cm + dy + Math.ceil(Math.max(0, ...points.map(p => p.y_cm - plan.height_cm - EPS)))
  const next = resizeCanvas(plan, width, height, false, dx, dy)
  return { next, shift: (p: Point) => ({ x_cm: p.x_cm + dx, y_cm: p.y_cm + dy }) }
}

export function extendWall(plan: Plan, run: Run, depth: number) {
  if (!Number.isFinite(depth) || depth < 1) throw Error('请输入正的扩建距离。')
  const { wall, nx, ny } = run
  const moving = junctions(plan).filter(p => on(p, wall.start, wall.end))
  const dx = depth * nx, dy = depth * ny
  const { next, shift } = growToFit(plan, moving.map(p => ({ x_cm: p.x_cm + dx, y_cm: p.y_cm + dy })))
  return reshape(next, moving.map(shift), dx, dy)
}

export function addBalcony(plan: Plan, run: Run, width: number, depth: number, doorWidth: number) {
  const { mid, hi, lo, sign, at, wall } = run
  if (![width, depth, doorWidth].every(Number.isFinite) || depth < 60 || width > hi - lo + EPS ||
    doorWidth < 100 || doorWidth > width - 20) throw Error('阳台进深至少 60 cm，推拉门至少 100 cm，两端各留 10 cm。')
  if (plan.rooms.length >= 200 || plan.walls.length + 3 > 200) throw Error('房间或墙段数量已达上限。')
  const low = mid - width / 2, high = mid + width / 2
  if (plan.openings.some(o => o.wallId === wall.id && o.end_offset_cm >= low - 5 && o.start_offset_cm <= high + 5))
    throw Error('此处已有门洞，请先移走门洞再加阳台。')
  const corners = [at(low), at(low, depth * sign), at(high, depth * sign), at(high)]
  if (plan.rooms.some(r => r.polygon.some(p => !boundary(corners, p) && inside(corners, p)) ||
    corners.slice(1, 3).some(p => inside(r.polygon, p) || boundary(r.polygon, p))))
    throw Error('阳台会与其他房间重叠。')
  for (const [a, b] of edges(corners).slice(0, 3)) {
    checkSegment(plan, a, b, plan.walls)
  }
  if (plan.walls.some(w => [w.start, w.end].some(p => !boundary(corners, p) && inside(corners, p))))
    throw Error('阳台范围内已有墙体。')
  const { next, shift } = growToFit(plan, corners)
  const polygon = corners.map(shift)
  const id = Math.min(0, ...next.rooms.map(r => r.id)) - 1
  let name = '阳台', n = 1
  while (next.rooms.some(r => r.name === name)) name = '阳台 ' + ++n
  const rails = edges(polygon).slice(0, 3).map(([start, end]) => ({
    id: 'rail-' + newLayoutId(), start, end, thickness_cm: 10, kind: 'railing' as const,
  }))
  const result = { ...next, rooms: [...next.rooms, { id, polygon, is_public: false, name }], walls: [...next.walls, ...rails] }
  return putDoor(result, result.walls.find(w => w.id === wall.id)!, mid, doorWidth, true, undefined, 'sliding')
}

export function removeCorner(plan: Plan, corner: Point): Plan {
  const linked = plan.walls.filter(w => same(corner, w.start) || same(corner, w.end))
  if (linked.length !== 2 || linked.some(w => w.kind === 'railing' || w.windows?.length ||
    plan.openings.some(o => o.wallId === w.id))) throw Error('仅能移除连接两面普通墙且无门和自定义窗的拐点。')
  const [start, end] = linked.map(w => same(w.start, corner) ? w.end : w.start)
  const rooms = plan.rooms.map(r => ({ ...r, polygon: r.polygon.filter(p => !same(p, corner)) }))
  if (rooms.some(r => r.polygon.length < 3)) throw Error('房间至少需要三个顶点。')
  return validateShape(plan, { ...plan, rooms, walls: [...plan.walls.filter(w => !linked.includes(w)), { ...linked[0], start, end }] })
}

export function balconyInfo(plan: Plan, wall: Wall) {
  if (wall.kind !== 'railing') return
  const room = plan.rooms.find(r => r.polygon.length === 4 && [wall.start, wall.end].every(p => r.polygon.some(q => same(p,q))))
  if (!room) return
  const [a,b,c,d] = room.polygon
  const rails = plan.walls.filter(w => w.kind === 'railing' && [w.start,w.end].every(p => room.polygon.some(q => same(p,q))))
  if (rails.length !== 3) return
  const depth = length(a,b)
  return {
    depth,
    resize(value: number) {
      if (value < 60 || !Number.isFinite(value)) throw Error('阳台进深至少 60 厘米。')
      const scale = value / depth - 1
      const dx = (b.x_cm-a.x_cm)*scale, dy = (b.y_cm-a.y_cm)*scale
      const {next,shift} = growToFit(plan, [b,c].map(p => ({x_cm:p.x_cm+dx,y_cm:p.y_cm+dy})))
      return reshape(next,[shift(b),shift(c)],dx,dy)
    },
    remove() {
      if (plan.furniture.some(i=>i.roomId === room.id)) throw Error('请先移走阳台家具。')
      const openings = plan.openings.filter(o=>{
        const w=plan.walls.find(w=>w.id===o.wallId)!
        if (rails.includes(w)) return false
        if (o.kind !== 'sliding' || !on(a,w.start,w.end) || !on(d,w.start,w.end)) return true
        const center=(o.start_offset_cm+o.end_offset_cm)/2
        const offsets=[length(w.start,a),length(w.start,d)]
        return center<Math.min(...offsets) || center>Math.max(...offsets)
      })
      return {...plan, openings, rooms:plan.rooms.filter(r=>r!==room),walls:plan.walls.filter(w=>!rails.includes(w))}
    },
  }
}
