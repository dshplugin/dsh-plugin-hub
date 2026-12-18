/**
 * 单测：插件声明的 DSH 版本下限 vs 当前宿主（scripts 无关，纯函数 + 注入 fetch）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dshFloorOf, dshTooOldMarker, npmNameOf, versionTriple } from '../src/server/services/install/dsh-compat.ts'

test('npmNameOf: keeps npm names, strips versions, rejects non-npm targets', () => {
  assert.equal(npmNameOf('dsh-better-sidebar'), 'dsh-better-sidebar')
  assert.equal(npmNameOf('@scope/pkg'), '@scope/pkg')
  assert.equal(npmNameOf('@scope/pkg@1.2.3'), '@scope/pkg')
  assert.equal(npmNameOf('dsh-plugin@latest'), 'dsh-plugin')
  // git / URL / 本地路径都不是 npm 包名
  assert.equal(npmNameOf('github:owner/repo'), null)
  assert.equal(npmNameOf('owner/repo'), null)
  assert.equal(npmNameOf('https://github.com/o/r'), null)
  assert.equal(npmNameOf('./local/plugin'), null)
  assert.equal(npmNameOf('file:../x.tgz'), null)
  assert.equal(npmNameOf(''), null)
})

test('versionTriple / dshFloorOf: takes the highest declared floor', () => {
  assert.deepEqual(versionTriple('^0.2.1-rc.1'), [0, 2, 1])
  assert.deepEqual(versionTriple('>=0.2.0-0 <0.3.0'), [0, 2, 0])
  assert.equal(versionTriple('latest'), null)

  const floor = dshFloorOf({
    engines: { dsh: '>=0.2.0-0 <0.3.0' },
    peerDependencies: { '@deepseek-ai/dsh-llm': '^0.2.1-rc.1', react: '^18' },
  })
  assert.equal(floor, '^0.2.1-rc.1')
  // 与 DSH 无关的 peer 不算
  assert.equal(dshFloorOf({ peerDependencies: { react: '^18' } }), null)
})

function manifestResponse(manifest: unknown): typeof fetch {
  return (async () => new Response(JSON.stringify(manifest), { status: 200 })) as unknown as typeof fetch
}

test('dshTooOldMarker: older host than the declared floor produces the marker', async () => {
  const line = await dshTooOldMarker('dsh-better-sidebar', {
    currentVersion: '0.2.0-rc.2',
    fetchImpl: manifestResponse({ peerDependencies: { '@deepseek-ai/dsh-llm': '^0.2.1-rc.1' } }),
  })
  assert.ok(line?.startsWith('[dsh-too-old] dsh-better-sidebar requires DSH >= ^0.2.1-rc.1'), line ?? '')
  assert.ok(line?.includes('0.2.0-rc.2'), line ?? '')
})

test('dshTooOldMarker: 下限与宿主三段相同时，prerelease 决定谁更大', async () => {
  // 作者用 `>=0.3.0-rc.3` 声明、宿主跑 rc.1：运行时 semver 会拒，预检也必须报。
  const older = await dshTooOldMarker('dsh-x', {
    currentVersion: '0.3.0-rc.1',
    fetchImpl: manifestResponse({ engines: { dsh: '>=0.3.0-rc.3' } }),
  })
  assert.ok(older?.includes('0.3.0-rc.1'), older ?? '')

  // `>=0.3.0` 在 `0.3.0-rc.4` 上也不满足：正式版还没发，rc 不是「0.3.0 及以上」。
  const premature = await dshTooOldMarker('dsh-x', {
    currentVersion: '0.3.0-rc.4',
    fetchImpl: manifestResponse({ engines: { dsh: '>=0.3.0' } }),
  })
  assert.ok(premature?.includes('0.3.0-rc.4'), premature ?? '')

  // 反方向不能误报：下限的 prerelease 更小、或两段相等，都应静默。
  assert.equal(
    await dshTooOldMarker('dsh-x', {
      currentVersion: '0.3.0-rc.4',
      fetchImpl: manifestResponse({ engines: { dsh: '>=0.3.0-rc.1' } }),
    }),
    null,
  )
  assert.equal(
    await dshTooOldMarker('dsh-x', {
      currentVersion: '0.3.0-rc.4',
      fetchImpl: manifestResponse({ engines: { dsh: '>=0.3.0-0' } }),
    }),
    null,
  )
  assert.equal(
    await dshTooOldMarker('dsh-x', {
      currentVersion: '0.3.0',
      fetchImpl: manifestResponse({ engines: { dsh: '>=0.3.0-rc.9' } }),
    }),
    null,
  )
})

test('dshTooOldMarker: stays silent when the host satisfies the floor or nothing is declared', async () => {
  assert.equal(
    await dshTooOldMarker('dsh-better-sidebar', {
      currentVersion: '0.2.1',
      fetchImpl: manifestResponse({ peerDependencies: { '@deepseek-ai/dsh-llm': '^0.2.1-rc.1' } }),
    }),
    null,
  )
  assert.equal(
    await dshTooOldMarker('dsh-better-sidebar', {
      currentVersion: '0.2.0',
      fetchImpl: manifestResponse({ peerDependencies: { react: '^18' } }),
    }),
    null,
  )
  const failing = (async () => new Response('nope', { status: 404 })) as unknown as typeof fetch
  // 非 npm 目标、宿主版本未知、元数据拉取失败都不产出标记（不联网：全部注入 fetch）
  assert.equal(await dshTooOldMarker('owner/repo', { currentVersion: '0.2.0', fetchImpl: failing }), null)
  assert.equal(await dshTooOldMarker('dsh-x', { currentVersion: null, fetchImpl: failing }), null)
  assert.equal(await dshTooOldMarker('dsh-x', { currentVersion: '0.2.0', fetchImpl: failing }), null)
})

// 预检只比下限时，这五种形状全部静默；而运行时在这五种里拒四种。
// 案例取自目录已发布 index.json 与真实的 `dsh plugin add` 结果（DSH 0.3.0-rc.3）。
function manifestWith(dsh: string): unknown {
  return { name: 'x', version: '1.0.0', engines: { dsh } }
}
const fetchOf = (dsh: string) => (async () =>
  ({ ok: true, json: async () => manifestWith(dsh) }) as unknown as Response) as unknown as typeof fetch

test('dshTooOldMarker: an upper bound that excludes the host is reported, not silenced', async () => {
  // 运行时：0.3.0 不 < 0.3.0 → 0.3.0 正式版上被拒。预检原实现只说「版本够高」。
  const line = await dshTooOldMarker('x', { currentVersion: '0.3.0', fetchImpl: fetchOf('>=0.2.2-rc.5 <0.3.0') })
  assert.ok(line?.includes('upper bound'), line ?? 'expected a marker')
  assert.ok(line?.includes('Upgrading DSH will not help'), line ?? '')
})

test('dshTooOldMarker: a pre-release host inside the same range stays silent', async () => {
  // 运行时：0.3.0-rc.3 < 0.3.0 → 装上。这一格必须保持安静，否则预检会挡住能装的插件。
  assert.equal(await dshTooOldMarker('x', { currentVersion: '0.3.0-rc.3', fetchImpl: fetchOf('>=0.2.2-rc.5 <0.3.0') }), null)
})

test('dshTooOldMarker: an exact pin that is not the running version is reported', async () => {
  // 运行时：engines.dsh 写 0.3.0-rc.1，宿主是 rc.3 → 拒绝（精确版本不匹配）。
  const line = await dshTooOldMarker('x', { currentVersion: '0.3.0-rc.3', fetchImpl: fetchOf('0.3.0-rc.1') })
  assert.ok(line?.includes('one exact version'), line ?? 'expected a marker')
})

test('dshTooOldMarker: a `-0` ceiling is stricter, and rejects a pre-release host', async () => {
  // 反直觉的一格：`<0.3.0-0` 在 0.3.0-rc.1 上就拒（`rc.1` > `0`），不是「更保险」。
  const line = await dshTooOldMarker('x', { currentVersion: '0.3.0-rc.3', fetchImpl: fetchOf('>=0.2.2-rc.1 <0.3.0-0') })
  assert.ok(line?.includes('upper bound'), line ?? 'expected a marker')
})

test('dshTooOldMarker: caret and tilde carry an implicit ceiling', async () => {
  // `^0.2.2` 只放行 0.2.x；`~0.2.3` 只放行 0.2.x。宿主 0.3.0-rc.3 两者都在界外。
  const caret = await dshTooOldMarker('x', { currentVersion: '0.3.0-rc.3', fetchImpl: fetchOf('^0.2.2-rc.1') })
  assert.ok(caret?.includes('upper bound'), caret ?? 'expected a marker')
  const tilde = await dshTooOldMarker('x', { currentVersion: '0.3.0-rc.3', fetchImpl: fetchOf('~0.2.3') })
  assert.ok(tilde?.includes('upper bound'), tilde ?? 'expected a marker')
})

test('dshTooOldMarker: a multi-branch range is left alone (a host may match another branch)', async () => {
  // `dshFloorOf` 取各分支 floor 的最大值，上界判定看的是另一个分支，两者不同源。
  // 误报「装不上」比漏一个提示更糟，所以多分支保持原来的静默。
  const line = await dshTooOldMarker('x', {
    currentVersion: '0.3.0',
    fetchImpl: fetchOf('>=0.2.2-rc.1 <0.3.0 || >=0.3.0-0 <0.4.0-0'),
  })
  assert.equal(line, null)
})
