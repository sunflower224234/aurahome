import test from 'node:test'
import assert from 'node:assert/strict'
import { balconyInfo, removeCorner, addBalcony, extendWall, exteriorRun, reshape, resizeCanvas, draw, putDoor, snap } from '../src/features/floorplan/wallGeometry.ts'
import { designWindows, placementRoom } from '../src/features/floorplan/furnitureGeometry.ts'

const p = (x_cm, y_cm) => ({ x_cm, y_cm })
const box = [p(0, 0), p(800, 0), p(800, 560), p(0, 560)]
const home = draw({ robot_grid_cm: 40,
  rooms: [{ id: 1, polygon: box }], walls: [], openings: [], furniture: [],
  width_cm: 800, height_cm: 560, edit_grid_cm: 10, dock: p(60, 60),
}, box, 'outline')
const table = { ...p(680, 240), roomId: 1, w_cm: 80, h_cm: 40, rot_deg: 90, name: '餐桌' }

test('折线正反向分房均保留大房间编号，并更新家具归属', () => {
  const path = [p(400, 0), p(400, 200), p(500, 200), p(500, 560)]
  for (const line of [path, [...path].reverse()]) {
    const plan = draw({ ...home, furniture: [table] }, line, 'divide')
    assert.equal(plan.rooms.length, 2)
    assert.equal(plan.rooms[0].id, 1)
    assert.equal(plan.furniture[0].roomId, plan.rooms[1].id)
    assert.equal(table.roomId, 1)
  }
})

test('斜墙吸附与斜墙门洞按墙长计算', () => {
  const plan = draw(home, [p(0, 300), p(400, 0)], 'line')
  const wall = plan.walls.at(-1)
  assert.deepEqual(snap(plan, p(201, 152), 10, true), p(200, 150))
  const next = putDoor(plan, wall, 450, 100, true)
  assert.throws(() => putDoor(plan, wall, 451, 100, true), /超出/)
  assert.throws(() => putDoor(next, wall, 390, 100, true), /重叠/)
  const edited = putDoor(next, wall, 300, 90, false, next.openings[0])
  assert.equal(edited.openings[0].is_open, false)
  assert.equal(edited.openings[0].id, next.openings[0].id)
})

test('墙体与门洞双向检查交点', () => {
  const path = [p(400, 0), p(400, 260)]
  const wall = home.walls[0]
  assert.throws(() => draw(putDoor(home, wall, 400, 100, true), path, 'line'), /门洞/)
  assert.throws(() => putDoor(draw(home, path, 'line'), wall, 400, 100, true), /连接点/)
})

test('拦截交叉、重叠、过短、重复拐点和穿过充电桩的墙段', () => {
  const plan = draw(home, [p(300, 100), p(300, 400)], 'line')
  for (const line of [[p(200, 250), p(400, 250)], [p(300, 200), p(300, 390)]])
    assert.throws(() => draw(plan, line, 'line'), /交叉或重叠/)
  assert.throws(() => draw(home, [p(200, 200), p(204, 200)], 'line'), /太短/)
  assert.throws(() => draw(home, [box[0], box[1], box[0], box[2]], 'outline'), /重复/)
  assert.throws(() => draw(home, [p(0, 60), p(300, 60)], 'line'), /充电桩/)
})

test('独立墙与旋转家具相互避让', () => {
  const path = [p(500, 270), p(730, 270)]
  assert.throws(() => draw({ ...home, furniture: [table] }, path, 'line'), /餐桌/)
  assert.ok(placementRoom(home, table))
  assert.equal(placementRoom(draw(home, path, 'line'), table), undefined)
})

test('共用墙转折会补齐相邻房间的顶点，原门宽和门状态保持不变', () => {
  const split = draw(home, [p(400, 0), p(400, 560)], 'line')
  const plan = putDoor(split, split.walls.at(-1), 420, 96, false)
  const next = reshape(plan, [p(400, 200)], 80, 0)
  assert.equal(next.walls.length, 6)
  for (const room of next.rooms) assert.ok(room.polygon.some(q => q.x_cm === 480 && q.y_cm === 200))
  assert.equal(next.openings[0].wallId, next.walls.at(-1).id)
  assert.equal(next.openings[0].is_open, false)
  assert.equal(next.openings[0].end_offset_cm - next.openings[0].start_offset_cm, 96)
  assert.throws(() => reshape(plan, [p(400, 420)], 20, 0), /门洞/)
  assert.equal(plan.walls.length, 5)
})

test('画布居中扩边时家具、房间和充电桩一起平移，禁止裁掉墙体', () => {
  const next = resizeCanvas({ ...home, furniture: [table] }, 1000, 760, true)
  assert.deepEqual(next.dock, p(160, 160))
  assert.equal(next.furniture[0].x_cm, 780)
  assert.deepEqual(next.rooms[0].polygon[0], p(100, 100))
  assert.throws(() => resizeCanvas(home, 700, 560, true), /画布/)
  assert.throws(() => reshape({ ...home, furniture: [table] }, [box[1], box[2]], -120, 0), /餐桌/)
})

test('沿外墙平移隔墙不会分割外墙', () => {
  const partition = [p(400, 0), p(400, 560)]
  const next = reshape(draw(home, partition, 'line'), partition, 80, 0)
  assert.equal(next.walls.length, 5)
  assert.deepEqual(next.walls.at(-1).start, p(480, 0))
  assert.throws(() => reshape(next, [box[0]], 80, 80), /充电桩/)
})

test('外墙一侧新增拐点后另一侧原有的丁字接点仍然连接', () => {
  const base = draw(home, [p(400, 0), p(400, 560)], 'line')
  const plan = resizeCanvas(base, 1000, 760, true)
  const next = reshape(plan, [p(300, 100)], 0, -60)
  const joints = next.walls.filter(w => [w.start, w.end].some(v => v.x_cm === 500 && v.y_cm === 100))
  assert.equal(joints.length, 3)
  assert.ok(next.rooms.every(r => r.polygon.some(v => v.x_cm === 500 && v.y_cm === 100)))
})

test('右侧扩建一米，隔墙端点联动，新增阳台保存护栏和推拉门', () => {
  const base = draw(home, [p(400, 240), p(800, 240)], 'line')
  const next = extendWall(base, exteriorRun(base, base.walls[1], 120), 100)
  assert.equal(next.width_cm, 900)
  assert.deepEqual(next.walls.at(-1).end, p(900, 240))
  assert.equal(next.dock.x_cm, 60)
  const result = addBalcony(next, exteriorRun(next, next.walls[1], 120), 200, 150, 160)
  assert.equal(result.width_cm, 1050)
  assert.equal(result.rooms.at(-1).name, '阳台')
  assert.equal(result.walls.filter(w => w.kind === 'railing').length, 3)
  const door = result.openings.at(-1)
  assert.equal(door.kind, 'sliding')
  assert.equal(putDoor(result, result.walls[1], 120, 160, false, door).openings[0].kind, 'sliding')
  assert.throws(() => putDoor(result, result.walls.at(-1), 60, 80, true), /护栏/)
  assert.throws(() => exteriorRun(result, result.walls[1], 120), /外/)
})

test('向左加阳台自动扩图，保留家具和充电桩相对坐标，内墙不能加阳台', () => {
  const plan = { ...home, furniture: [table] }
  const result = addBalcony(plan, exteriorRun(plan, plan.walls[3], 240), 300, 140, 180)
  assert.equal(result.furniture[0].x_cm - result.dock.x_cm, table.x_cm - home.dock.x_cm)
  const partitioned = draw(home, [p(400, 0), p(400, 560)], 'line')
  assert.throws(() => exteriorRun(partitioned, partitioned.walls.at(-1), 300), /外/)
})

test('空调和窗户保留间隙，反向墙、竖墙及扩建后的窗户也要避让', () => {
  for (const w of home.walls) {
    const span = Math.hypot(w.end.x_cm - w.start.x_cm, w.end.y_cm - w.start.y_cm)
    const first = designWindows(w, home, span, [])[0]
    const center = (first.start + first.end) / 2
    const x = w.start.x_cm + (w.end.x_cm - w.start.x_cm) * center / span
    const y = w.start.y_cm + (w.end.y_cm - w.start.y_cm) * center / span
    const plan = { ...home, furniture: [{ ...p(x, y), type_code: 'ac', w_cm: 100 }] }
    const windows = designWindows(w, plan, span, [])
    assert.ok(windows.length)
    for (const window of windows)
      assert.ok(window.start >= center + 64 - 1e-6 || window.end <= center - 64 + 1e-6)
  }
})

test('空阳台调整进深与拆除只影响附属结构',()=>{
  const wall=home.walls.find(w=>w.start.y_cm===560 && w.end.y_cm===560)
  const plan=addBalcony(home,exteriorRun(home,wall,400),300,140,160)
  const resized=balconyInfo(plan,plan.walls.at(-1)).resize(180)
  const next=balconyInfo(resized,resized.walls.at(-1))
  assert.equal(next.depth,180)
  const clean=next.remove()
  assert.equal(clean.rooms.length,1)
  assert.equal(clean.openings.length,0)
  assert.equal(clean.walls.length,home.walls.length)
})
test('自定义窗户和无窗墙覆盖自动窗，普通折点可移除',()=>{
  const wall=home.walls[0]
  assert.deepEqual(designWindows({...wall,windows:[]},home,800,[]),[])
  const custom=[{start:70,end:130}]
  assert.deepEqual(designWindows({...wall,windows:custom},home,800,[]),custom)
  const bent=reshape(home,[p(400,0)],0,40)
  assert.equal(removeCorner(bent,p(400,40)).walls.length,home.walls.length)
})
