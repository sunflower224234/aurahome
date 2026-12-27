import test from 'node:test'
import assert from 'node:assert/strict'
import { draw, putDoor, snap } from '../src/features/floorplan/wallGeometry.ts'
import { placementRoom } from '../src/features/floorplan/furnitureGeometry.ts'

const p = (x_cm, y_cm) => ({ x_cm, y_cm })
const box = [p(0, 0), p(800, 0), p(800, 560), p(0, 560)]
const home = draw({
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
