import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false },
  optimizeDeps: { noDiscovery: true },
})
after(() => vite.close())
const { useSmartHomeStore: store } = await vite.ssrLoadModule('/src/stores/useSmartHomeStore.ts')
const { api } = await vite.ssrLoadModule('/src/api/client.ts')
const scene = { id: 1, roomId: 101 }

beforeEach((t) => {
  store.setState({
    ...store.getInitialState(), authStatus: 'authenticated', role: 'admin', rightTab: 'scenes',
    floorplan: { id: 1, rooms: [{ id: 101 }] }, scenes: [scene], pushToast: t.mock.fn(),
  })
  t.mock.method(api, 'getHouseMode', async () => ({ mode: '日常模式' }))
  t.mock.method(api, 'getScenes', async () => [scene])
  t.mock.method(api, 'getEnvLatest', async () => ({ season: 'summer', outdoor_temp: 27 }))
})

test('scene completion reports the real outcome, including skipped and partially completed actions', async (t) => {
  let finished
  t.mock.method(api, 'getSceneRuns', async () => [finished])
  for (const [status, tone, label] of [
    ['failed', 'error', '失败'], ['skipped', 'info', '已跳过'],
    ['partial', 'info', '部分成功'], ['success', 'success', '成功'],
  ]) {
    const run = { runId: 'a', sceneId: 1, status: 'running' }
    store.setState({ sceneRuns: [run] })
    finished = { ...run, status, actions: [{ status, reason: status === 'skipped' ? '手动接管' : '', deviceId: 'lamp' }] }
    await store.getState().refreshLogsAndRuns()
    const [actualTone, message] = store.getState().pushToast.mock.calls.at(-1).arguments
    assert.equal(actualTone, tone)
    assert.ok(message.includes(label), message)
    if (status === 'skipped') assert.match(message, /lamp手动接管/)
  }
})

test('slow background refreshes finish while explicit refreshes supersede stale results', async (t) => {
  const pending = []
  t.mock.method(api, 'getSceneRuns', () => new Promise((resolve) => pending.push(resolve)))
  const refresh = store.getState().refreshLogsAndRuns
  const first = refresh(true)
  await new Promise(setImmediate)
  const tick = refresh(true)
  await new Promise(setImmediate)
  assert.equal(pending.length, 1)
  pending.shift()([{ sceneId: 1, runId: 'first' }])
  await Promise.all([first, tick])
  assert.equal(store.getState().sceneRuns[0].runId, 'first')

  const slow = refresh(true)
  await new Promise(setImmediate)
  const manual = refresh()
  await new Promise(setImmediate)
  pending.pop()([{ sceneId: 1, runId: 'manual' }])
  await manual
  pending.shift()([{ sceneId: 1, runId: 'stale' }])
  await slow
  assert.equal(store.getState().sceneRuns[0].runId, 'manual')
})

test('polling discovers rules changed by another user before requesting history', async (t) => {
  const added = { id: 2, roomId: 101 }
  const otherHome = { id: 3, roomId: 202 }
  api.getScenes.mock.mockImplementation(async () => [added, otherHome])
  const runs = t.mock.method(api, 'getSceneRuns', async () => [])
  await store.getState().refreshLogsAndRuns(true)
  assert.deepEqual(store.getState().scenes, [added])
  assert.deepEqual(runs.mock.calls[0].arguments[0], [2])

  store.setState({ rightTab: 'env', envSamples: { sensor: { roomId: 101 } } })
  t.mock.method(api, 'getEnvRules', async () => [added, otherHome])
  const logs = t.mock.method(api, 'getEnvLogs', async () => [])
  await store.getState().refreshLogsAndRuns(true)
  assert.deepEqual(store.getState().envRules, [added])
  assert.deepEqual(logs.mock.calls[0].arguments, [[2], 101])
})

test('focus uses room IDs after renaming and keeps the current device when it still belongs there', (t) => {
  const loadStateLogs = t.mock.fn()
  store.setState({
    rightTab: 'inspector', followRobot: true, loadStateLogs,
    floorplan: {
      id: 1, rooms: [{ id: 101, name: '绘画工作间' }, { id: 102, name: '阅读角' }],
      furniture: [{ id: 5, roomId: 101 }, { id: 6, roomId: 101, deviceId: 'lamp' }],
    },
    envSamples: { heat: { roomId: 101 } },
  })
  const focus = store.getState().focusView
  focus(101)
  assert.equal(store.getState().selectedDeviceId, 'lamp')
  assert.equal(store.getState().envRoomId, 101)
  assert.equal(store.getState().followRobot, false)
  focus(101)
  assert.equal(loadStateLogs.mock.callCount(), 1)
  focus(102)
  assert.equal(store.getState().selectedFurnitureId, null)
  assert.equal(store.getState().selectedDeviceId, null)
  focus('top')
  assert.equal(store.getState().viewTarget, 'top')
})

test('clearing a house mode beats an older in-flight scene refresh', async (t) => {
  let release
  api.getHouseMode.mock.mockImplementation(async () => ({ mode: '睡眠模式' }))
  t.mock.method(api, 'getSceneRuns', () => new Promise((resolve) => { release = resolve }))
  t.mock.method(api, 'clearHouseMode', async (id) => {
    assert.equal(id, 1)
    return { mode: '日常模式' }
  })
  const pending = store.getState().refreshLogsAndRuns()
  await new Promise(setImmediate)
  await store.getState().clearHouseMode()
  release([])
  await pending
  assert.equal(store.getState().houseMode, '日常模式')
})

test('guests never request household mode changes', async (t) => {
  store.setState({ role: 'guest' })
  const clear = t.mock.method(api, 'clearHouseMode')
  await store.getState().clearHouseMode()
  await store.getState().refreshLogsAndRuns()
  assert.equal(clear.mock.callCount(), 0)
  assert.equal(api.getHouseMode.mock.callCount(), 0)
})
