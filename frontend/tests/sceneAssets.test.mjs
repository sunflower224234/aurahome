import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false },
  optimizeDeps: { noDiscovery: true },
})
after(() => vite.close())
const { SceneAssets } = await vite.ssrLoadModule('/src/features/floorplan3d/sceneHelpers.ts')

test('准备阶段等待贴图和模型，单项加载失败仍可展开', async () => {
  const assets = new SceneAssets()
  const events = []
  assert.equal(assets.waiting, false)
  let rejectModel
  const model = new Promise((_, reject) => { rejectModel = reject })
  assets.load(Promise.resolve('floor'), value => events.push(value), assert.fail)
  assets.load(model, assert.fail, error => events.push(error.message))
  await Promise.resolve()
  assert.deepEqual(events, ['floor'])
  assert.equal(assets.waiting, true)
  rejectModel(new Error('model unavailable'))
  await Promise.resolve()
  assert.equal(assets.waiting, false)
  assert.deepEqual(events, ['floor', 'model unavailable'])
})

test('超时后不阻塞开场，迟到的资源在展开结束后只应用一次', async t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const assets = new SceneAssets()
  const applied = []
  assets.load(Promise.resolve('late'), value => applied.push(value), assert.fail)
  now = 4001
  assert.equal(assets.waiting, false)
  assets.freeze()
  await Promise.resolve()
  assert.deepEqual(applied, [])
  assets.resume()
  assets.freeze()
  assets.resume()
  assert.deepEqual(applied, ['late'])
})
