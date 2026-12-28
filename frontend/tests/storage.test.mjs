import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false },
  optimizeDeps: { noDiscovery: true },
})
const storage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
after(() => vite.close())
afterEach(() => {
  if (storage) Object.defineProperty(globalThis, 'sessionStorage', storage)
  else Reflect.deleteProperty(globalThis, 'sessionStorage')
})

const { readTabValue, writeTabValue } = await vite.ssrLoadModule('/src/utils/tabStorage.ts')
const { getAuthToken, setAuthToken } = await vite.ssrLoadModule('/src/api/client.ts')

test('storage policy blocks access during login and logout', () => {
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    get() { throw new DOMException('blocked', 'SecurityError') },
  })
  assert.equal(getAuthToken(), null)
  setAuthToken('temporary-session')
  assert.equal(getAuthToken(), 'temporary-session')
  setAuthToken(null)
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true, value: { getItem: () => 'previous-session' },
  })
  assert.equal(getAuthToken(), null)
})

test('a full tab keeps the new draft in memory and recovers when space is available', () => {
  const cache = new Map([['draft', 'old']])
  let full = true
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (key) => cache.get(key) ?? null,
      removeItem: (key) => cache.delete(key),
      setItem(key, value) {
        if (full) throw new DOMException('full', 'QuotaExceededError')
        cache.set(key, value)
      },
    },
  })
  assert.equal(readTabValue('draft'), 'old')
  assert.equal(writeTabValue('draft', 'edited'), false)
  assert.equal(cache.has('draft'), false)
  assert.equal(readTabValue('draft'), 'edited')
  full = false
  assert.equal(writeTabValue('draft', 'new'), true)
  assert.equal(cache.get('draft'), 'new')
  assert.equal(writeTabValue('draft', null), true)
  assert.equal(readTabValue('draft'), null)
})
