import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import {
  clearProxyDetectionCache,
  detectProxy,
  parseProxyEndpoint,
  resolveProxyRoute,
} from '../src/server/services/proxy-detect.ts'

test('parseProxyEndpoint: 常见代理写法解析出 host:port，非法地址返回 null', () => {
  assert.deepEqual(parseProxyEndpoint('127.0.0.1:7890'), { host: '127.0.0.1', port: 7890 })
  assert.deepEqual(parseProxyEndpoint('  http://127.0.0.1:7890  '), { host: '127.0.0.1', port: 7890 })
  assert.deepEqual(parseProxyEndpoint('socks5://[::1]:1080'), { host: '::1', port: 1080 })
  assert.deepEqual(parseProxyEndpoint('http://proxy.example'), { host: 'proxy.example', port: 80 })
  assert.deepEqual(parseProxyEndpoint('https://proxy.example'), { host: 'proxy.example', port: 443 })
  assert.equal(parseProxyEndpoint(''), null)
  assert.equal(parseProxyEndpoint('http://'), null)
  assert.equal(parseProxyEndpoint('http://127.0.0.1:99999'), null)
})

test('detectProxy: 端口有人监听判在线，关掉后判离线；结果命中缓存', async () => {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  clearProxyDetectionCache()
  try {
    const alive = await detectProxy(`127.0.0.1:${port}`, { force: true, timeoutMs: 500 })
    assert.equal(alive.supported, true)
    assert.equal(alive.available, true)
    assert.equal(alive.error, null)
    assert.equal(alive.cached, false)
    const cached = await detectProxy(`127.0.0.1:${port}`)
    assert.equal(cached.available, true)
    assert.equal(cached.cached, true)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  const dead = await detectProxy(`127.0.0.1:${port}`, { force: true, timeoutMs: 500 })
  assert.equal(dead.supported, true)
  assert.equal(dead.available, false)
  assert.ok(dead.error !== null)
})

test('resolveProxyRoute: 代理在线走代理；没开自动直连；关闭自动侦测始终用手填代理', async () => {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  clearProxyDetectionCache()
  try {
    const alive = await resolveProxyRoute({ proxy: `127.0.0.1:${port}`, autoDetectProxy: true })
    assert.equal(alive.proxy, `127.0.0.1:${port}`)
    assert.equal(alive.source, 'settings')
    assert.equal(alive.detected?.available, true)

    const autoDirect = await resolveProxyRoute({ proxy: '127.0.0.1:1', autoDetectProxy: true })
    assert.equal(autoDirect.proxy, '')
    assert.equal(autoDirect.source, 'auto-direct')
    assert.equal(autoDirect.detected?.available, false)

    const forced = await resolveProxyRoute({ proxy: '127.0.0.1:1', autoDetectProxy: false })
    assert.equal(forced.proxy, '127.0.0.1:1')
    assert.equal(forced.source, 'settings')
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
