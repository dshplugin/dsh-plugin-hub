/**
 * DSH Plugin Hub — the community plugin marketplace for DeepSeek Harness.
 * Website: https://dsh-plugin.org
 * GitHub: https://github.com/dshplugin/dsh-plugin-hub
 *
 * Unit tests for the catalog normalizer (src/client/logic/normalize.ts), focusing
 * on the short-key payload from dsh-plugin.org/api/plugins.{lang}.json — in
 * particular the `vr` version key added for update detection.
 *
 * Run with the Node built-in test runner: `npm test` (Node >= 22.6 with
 * type stripping). No extra test dependencies required.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installCommandOf, repoFromInstallTarget } from '../src/client/logic/install-command.ts'
import { normalize } from '../src/client/logic/normalize.ts'
import { pickCatalogBody } from '../src/server/http/catalog.ts'
import { pluginIssueUrl } from '../src/client/logic/urls.ts'

test('normalize: parses the vr short key into version', () => {
  const p = normalize({
    s: 'widget',
    o: 'acme',
    n: 'Widget',
    vr: 'v3.22.1',
    c: 'tools',
    v: 'verified',
    u: '2026-08-20T20:05:55Z',
  } as Record<string, unknown>)
  assert.equal(p.version, 'v3.22.1')
  assert.equal(p.slug, 'widget')
  assert.equal(p.category, 'tools')
  assert.equal(p.compatibility?.status, 'verified')
  assert.equal(p.dates?.repoUpdatedAt, '2026-08-20T20:05:55Z')
})

test('normalize: missing vr leaves version undefined', () => {
  const p = normalize({ s: 'x', n: 'X', c: 'tools' } as Record<string, unknown>)
  assert.equal(p.version, undefined)
  assert.equal(p.slug, 'x')
})

test('pluginIssueUrl: 把尝试过的安装方式（实际执行过的命令）贴进 issue 正文', () => {
  const attempts = [
    'npm registry search: `npm search repository:ccch1mneyyy/dsh-tui` → found `@deepseek-harness-tui/dsh-tui`',
    'dsh plugin --profile web add @deepseek-harness-tui/dsh-tui',
  ]
  const url = pluginIssueUrl('ccch1mneyyy/dsh-tui', 'prepare failed', null, 'dsh plugin --profile web add git+https://github.com/ccch1mneyyy/dsh-tui.git', attempts)
  const body = decodeURIComponent(url.split('body=')[1])
  assert.match(body, /## Attempted channels/)
  // 每条尝试都以 markdown 列表项出现在正文里（保留反引号）：作者据此反推正确的 npm 包名
  for (const a of attempts) assert.ok(body.includes(`- ${a}`))
})

test('pluginIssueUrl: 无尝试记录时正文不含该段落', () => {
  const url = pluginIssueUrl('owner/repo', 'error xyz')
  const body = decodeURIComponent(url.split('body=')[1])
  assert.ok(!body.includes('Attempted channels'))
})

test('pluginIssueUrl: 标题点明错误原因，不再用 Install/Remove 动作词', () => {
  // 网络失败 → 标题带 network 原因
  const netUrl = pluginIssueUrl('adoresever/graph-memory', '[ERR_PNPM_GIT_FETCH_FAILED] Failed to connect to github.com port 443 after 21027 ms: Timed out')
  const netTitle = decodeURIComponent(netUrl.split('title=')[1].split('&')[0])
  assert.match(netTitle, /\[dsh-plugin\.org \| dsh-plugin-hub\] network failure on the user side: adoresever\/graph-memory/)
  assert.ok(!netTitle.includes('Install/Remove'))
  // 构建白名单拦截 → 标题带 build scripts blocked 原因
  const buildUrl = pluginIssueUrl('adoresever/graph-memory', '[ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED] needs to execute build scripts but is not in the "allowBuilds" allowlist')
  const buildTitle = decodeURIComponent(buildUrl.split('title=')[1].split('&')[0])
  assert.match(buildTitle, /build scripts blocked by pnpm allowlist: adoresever\/graph-memory/)
})

test('installCommandOf: uses the npm package name', () => {
  const p = normalize({ s: 'aegis', n: 'Aegis', r: { repo: 'ganyuanran/aegis', npmPackage: 'aegis-pkg' } })
  assert.equal(installCommandOf(p), 'dsh plugin add aegis-pkg')
  assert.equal(installCommandOf(p, true), 'dsh plugin --profile web add aegis-pkg')
})

test('repoFromInstallTarget: keeps catalog identity across Git target formats', () => {
  for (const value of [
    'ganyuanran/aegis',
    'github:ganyuanran/aegis',
    'git+https://github.com/ganyuanran/aegis.git',
    'git+ssh://github.com/ganyuanran/aegis.git',
  ]) {
    assert.equal(repoFromInstallTarget(value), 'ganyuanran/aegis')
  }
})

test('pickCatalogBody: 实时正文是合法目录时直接用它，并允许覆盖缓存', () => {
  const chosen = pickCatalogBody('{"plugins":[]}', '{"plugins":[1]}')
  assert.deepEqual(chosen, { payload: { plugins: [] }, fromLive: true })
})

test('pickCatalogBody: 拉回来 200 但正文不是 JSON 时退回旧缓存，而不是整页报错', () => {
  // 代理注入的错误页 / 被截断的响应：这两份都曾经让市场直接打不开
  for (const broken of ['<html>502 Bad Gateway</html>', '{"plugins":[', '']) {
    const chosen = pickCatalogBody(broken, '{"plugins":[{"s":"kept"}]}')
    assert.deepEqual(chosen, { payload: { plugins: [{ s: 'kept' }] }, fromLive: false }, broken)
  }
})

test('pickCatalogBody: 拉取失败时退回旧缓存', () => {
  assert.deepEqual(pickCatalogBody(null, '{"plugins":[]}'), { payload: { plugins: [] }, fromLive: false })
})

test('pickCatalogBody: 两份都不可用时返回 null（调用方据此回 502 并区分两种失败）', () => {
  assert.equal(pickCatalogBody(null, null), null)
  assert.equal(pickCatalogBody('<html>oops</html>', 'not json either'), null)
})
