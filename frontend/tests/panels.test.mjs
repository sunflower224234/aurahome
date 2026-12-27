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
    floorplan: { rooms: [{ id: 101 }] }, scenes: [scene], pushToast: t.mock.fn(),
  })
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
