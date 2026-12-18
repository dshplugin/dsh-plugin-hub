/**
 * DSH Plugin Hub — the community plugin marketplace for DeepSeek Harness.
 * Website: https://dsh-plugin.org
 * GitHub: https://github.com/dshplugin/dsh-plugin-hub
 *
 * `issueRepoOf`（src/client/logic/installed.ts）的反查：失败弹窗只有反查到仓库身份
 * 才显示「一键提 Issue」，反查不到就隐藏（避免提到错误仓库）。所以这里漏掉的每一种
 * 写法，都等于让用户少一个可以上报的入口。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { issueRepoOf, packageNameOf } from '../src/client/logic/installed.ts'

const catalog = [
  { slug: 'pkg', source: { npmPackage: '@scope/pkg', repo: 'foo/bar' } },
  { slug: 'plain', source: { npmPackage: 'plain-pkg', repo: 'acme/plain' } },
] as never

test('issueRepoOf: 带版本与不带版本都要反查到仓库', () => {
  assert.equal(issueRepoOf('@scope/pkg@1.2.3', [], catalog), 'foo/bar')
  // 带 scope 但不带版本：唯一的 `@` 是开头那个，按「剥掉最后一个 @ 之后」的写法会把
  // 整串删空，于是包名匹配不上、按钮消失。
  assert.equal(issueRepoOf('@scope/pkg', [], catalog), 'foo/bar')
  assert.equal(issueRepoOf('plain-pkg', [], catalog), 'acme/plain')
  assert.equal(issueRepoOf('plain-pkg@0.1.0', [], catalog), 'acme/plain')
})

test('issueRepoOf: owner/repo 形式的输入原样返回', () => {
  assert.equal(issueRepoOf('foo/bar', [], catalog), 'foo/bar')
})

test('issueRepoOf: 已安装表命中时用表里的仓库身份', () => {
  const installed = [
    { name: '@scope/pkg', spec: '@scope/pkg@1.2.3', repo: 'foo/bar' },
    { name: 'plain-pkg', spec: 'github:acme/plain' },
  ] as never
  assert.equal(issueRepoOf('@scope/pkg', installed, null), 'foo/bar')
  assert.equal(issueRepoOf('plain-pkg', installed, null), 'acme/plain')
})

test('issueRepoOf: 查不到就返回 null（不猜仓库）', () => {
  assert.equal(issueRepoOf('@other/unknown', [], catalog), null)
  assert.equal(issueRepoOf('', [], catalog), null)
})

test('packageNameOf: 只剥版本段，scope 的开头 @ 不是分隔符', () => {
  assert.equal(packageNameOf('@scope/pkg'), '@scope/pkg')
  assert.equal(packageNameOf('@scope/pkg@1.2.3'), '@scope/pkg')
  assert.equal(packageNameOf('@scope/pkg@beta'), '@scope/pkg')
  assert.equal(packageNameOf('pkg@1.2.3'), 'pkg')
  assert.equal(packageNameOf('pkg'), 'pkg')
  assert.equal(packageNameOf('  @scope/pkg@1.2.3  '), '@scope/pkg')
  // 与服务器侧 npmNameOf 同一套判断（at > 0 才算版本分隔符）
  assert.equal(packageNameOf('@scope/pkg/nested'), '@scope/pkg/nested')
})
