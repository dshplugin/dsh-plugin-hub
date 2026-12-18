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

test('dshTooOldMarker: reports a multi-branch range only when every branch excludes the host', async () => {
  // `||` 是析取：宿主要被排除，必须每个分支都排除它。早先这里整段跳过，
  // 于是 `>=0.2.0 <0.3.0 || >=0.3.0-0 <0.4.0-0` 在 0.4.0 上被报成兼容。
  const line = await dshTooOldMarker('x', {
    currentVersion: '0.4.0',
    fetchImpl: fetchOf('>=0.2.0 <0.3.0 || >=0.3.0-0 <0.4.0-0'),
  })
  assert.ok(line?.includes('upper bound'), line ?? 'expected a marker')
})

test('dshTooOldMarker: a branch that cannot be read keeps the whole range silent', async () => {
  // 逐分支判定要求「每个分支都排除」才报。分支里出现解析不出的版本时，
  // 那一段既不能算接受也不能算排除 —— 按「判不出来就不报」处理，与上一版一致。
  const line = await dshTooOldMarker('x', {
    currentVersion: '0.4.0',
    fetchImpl: fetchOf('>=0.2.0 <0.3.0 || not-a-version-spec'),
  })
  assert.equal(line, null)
})

test('dshTooOldMarker: a multi-branch range with one accepting branch stays silent', async () => {
  // 同一个 host 落在第二个分支里 —— 装得上就不该提示。
  const line = await dshTooOldMarker('x', {
    currentVersion: '0.3.0',
    fetchImpl: fetchOf('>=0.2.0 <0.3.0 || >=0.3.0-0 <0.4.0-0'),
  })
  assert.equal(line, null)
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

test('dshTooOldMarker: 只有上界的声明不当下限 —— 宿主在范围内时必须静默', async () => {
  // `<0.2.4` 的第一个三段版本是**上界**，早先被当成下限，宿主 0.2.2-rc.5（本来就在
  // 范围内）被判成「低于下限、请升级 DSH」：结论方向反了，升级只会让它更远。
  assert.equal(await dshTooOldMarker('x', { currentVersion: '0.2.2-rc.5', fetchImpl: fetchOf('<0.2.4') }), null)
  // 超出上界时仍要报，且报的是上界（升级无解），不是下限。
  const over = await dshTooOldMarker('x', { currentVersion: '0.3.0-rc.4', fetchImpl: fetchOf('<0.2.4') })
  assert.ok(over?.includes('upper bound'), over ?? '')
})

test('dshTooOldMarker: 两段式上界按 npm 的 -0 展开，与三段式不同', async () => {
  // semver：`<0.3` → `<0.3.0-0`（0.3 线连 prerelease 一起排除）；`<0.3.0` 则放行 rc。
  const partial = await dshTooOldMarker('x', { currentVersion: '0.3.0-rc.4', fetchImpl: fetchOf('>=0.2.2-rc.3 <0.3') })
  assert.ok(partial?.includes('upper bound'), partial ?? 'expected a marker for <0.3')
  assert.equal(await dshTooOldMarker('x', { currentVersion: '0.3.0-rc.4', fetchImpl: fetchOf('>=0.2.2-rc.3 <0.3.0') }), null)
})

test('dshTooOldMarker: 带 `=` 前缀的精确版本要认，否则那一支被当成接受', async () => {
  const line = await dshTooOldMarker('x', {
    currentVersion: '0.3.0-rc.4',
    fetchImpl: fetchOf('=0.1.7-rc.1 || =0.2.1-rc.2'),
  })
  assert.ok(line?.includes('one exact version'), line ?? 'expected a marker')
})

test('dshTooOldMarker: 严格 `>` 与 `>=` 只在「正好等于」这一格不同', async () => {
  assert.ok((await dshTooOldMarker('x', { currentVersion: '0.2.2', fetchImpl: fetchOf('>0.2.2') }))?.includes('starts at'))
  assert.equal(await dshTooOldMarker('x', { currentVersion: '0.2.2', fetchImpl: fetchOf('>=0.2.2') }), null)
})

test('dshTooOldMarker: 多分支里下限也要逐分支判 —— 靠后分支接受时不能报', async () => {
  // 早先只有上界逐分支判，下限仍取「第一个三段版本」，于是这一格被报成
  // 「requires DSH >= 0.3.0-rc.1」，而第二支恰好精确匹配宿主。
  assert.equal(
    await dshTooOldMarker('x', { currentVersion: '0.2.2-rc.5', fetchImpl: fetchOf('0.3.0-rc.1 || 0.2.2-rc.5') }),
    null,
  )
})

test('dshTooOldMarker: 下限与宿主三段相同时，prerelease 决定谁更大', async () => {
  assert.ok((await dshTooOldMarker('x', { currentVersion: '0.3.0-rc.1', fetchImpl: fetchOf('>=0.3.0-rc.3') }))?.includes('starts at'))
  assert.ok((await dshTooOldMarker('x', { currentVersion: '0.3.0-rc.4', fetchImpl: fetchOf('>=0.3.0') }))?.includes('starts at'))
  assert.equal(await dshTooOldMarker('x', { currentVersion: '0.3.0-rc.4', fetchImpl: fetchOf('>=0.3.0-rc.1') }), null)
  assert.equal(await dshTooOldMarker('x', { currentVersion: '0.3.0', fetchImpl: fetchOf('>=0.3.0-rc.9') }), null)
})

test('dshTooOldMarker: 比较符后空格和连字符区间不能让上界变成下限', async () => {
  for (const range of ['>=0.2.0 < 0.3.0', '0.2.0 - 0.3.0']) {
    assert.equal(await dshTooOldMarker('x', { currentVersion: '0.2.2', fetchImpl: fetchOf(range) }), null)
  }
})

test('dshTooOldMarker: 空分支放行，落在两段之间时升级可解', async () => {
  const currentVersion = '0.3.0'
  assert.equal(await dshTooOldMarker('x', { currentVersion, fetchImpl: fetchOf('<0.2.0 ||') }), null)
  const line = await dshTooOldMarker('x', { currentVersion, fetchImpl: fetchOf('<0.2.0 || >=0.4.0') })
  assert.ok(line?.includes('upgrade DSH before installing'))
})

test('dshTooOldMarker: 通配写法按 npm 展开 —— 0.2.x 放行 0.2.0 的 prerelease、排除整个 0.3 线', async () => {
  // semver：`0.2.x` → `>=0.2.0-0 <0.3.0-0`。不展开时它既没有下限也没有上界，判定永远静默。
  const over = await dshTooOldMarker('x', { currentVersion: '0.3.0-rc.4', fetchImpl: fetchOf('0.2.x') })
  assert.ok(over?.includes('upper bound'), over ?? 'expected a marker for 0.2.x')
  const overStar = await dshTooOldMarker('x', { currentVersion: '0.3.0-rc.4', fetchImpl: fetchOf('0.2.*') })
  assert.ok(overStar?.includes('upper bound'), overStar ?? '')
  // 范围内（含 0.2.0 的 prerelease）保持静默
  assert.equal(await dshTooOldMarker('x', { currentVersion: '0.2.5', fetchImpl: fetchOf('0.2.x') }), null)
  assert.equal(await dshTooOldMarker('x', { currentVersion: '0.2.0-rc.1', fetchImpl: fetchOf('0.2.x') }), null)
  // 下限也要按展开值判：1.x 在 0.9.0 之上
  const low = await dshTooOldMarker('x', { currentVersion: '0.9.0', fetchImpl: fetchOf('1.x') })
  assert.ok(low?.includes('starts at'), low ?? 'expected a floor marker for 1.x')
})

test('dshFloorOf: 通配写法参与「取最高下限」的比较', () => {
  assert.equal(dshFloorOf({ engines: { dsh: '0.2.x' } }), '0.2.x')
  // 与普通写法混排时按展开后的三段比大小：0.3.0 > 0.2.x
  assert.equal(dshFloorOf({ engines: { dsh: '0.2.x' }, peerDependencies: { '@deepseek-ai/dsh-llm': '>=0.3.0' } }), '>=0.3.0')
})

test('dshTooOldMarker: 全部为通配符的多分支也要检查', async () => {
  const fetchImpl = fetchOf('0.2.x || 1.*')
  assert.equal(await dshTooOldMarker('x', { currentVersion: '1.3.0', fetchImpl }), null)
  assert.ok(await dshTooOldMarker('x', { currentVersion: '2.0.0', fetchImpl }))
})
