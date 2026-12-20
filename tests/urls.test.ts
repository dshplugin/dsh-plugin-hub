/**
 * 单测：官网链接必须全小写。
 *
 * 官网静态导出只生成小写 owner/slug 路径，repo 原样拼接会让混合大小写仓库
 * （如 HuaGuoXingKong/dsh-prompt-rewriter）的详情链接和失败报告里的 Catalog 链接落到 404。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { HubPlugin } from '../src/client/types.ts'
import { hubIssueUrl, pluginDetailUrl, pluginSiteUrl } from '../src/client/logic/urls.ts'

test('pluginSiteUrl: 混合大小写的 repo 归一为小写', () => {
  assert.equal(
    pluginSiteUrl('HuaGuoXingKong/dsh-prompt-rewriter'),
    'https://dsh-plugin.org/plugins/huaguoxingkong/dsh-prompt-rewriter?ref=hub'
  )
})

test('pluginDetailUrl: ownerSlug 缺省时按小写 owner 推导', () => {
  const plugin = {
    slug: 'dsh-prompt-rewriter',
    source: { repo: 'HuaGuoXingKong/dsh-prompt-rewriter' },
  } as unknown as HubPlugin
  assert.equal(
    pluginDetailUrl(plugin, 'zh/'),
    'https://dsh-plugin.org/zh/plugins/huaguoxingkong/dsh-prompt-rewriter?ref=hub'
  )
})

test('hubIssueUrl: #1192 桌面引导缺失且静默退出时保留回退线索', () => {
  const marker = '[desktop-cli-fallback] running inside Electron but no desktop CLI bootstrap was found'
  const silent = '[exit 1] (no output captured)\n[no-output] the dsh CLI exited with code 1'
  const report = (log: string) => new URL(hubIssueUrl('dshplugin/dsh-plugin-hub', log)).searchParams
  const params = report(`${marker}\n${silent}`)
  for (const key of ['title', 'body']) {
    assert.match(params.get(key)!, /desktop CLI bootstrap not found/)
    assert.doesNotMatch(params.get(key)!, /cause unclassified/)
  }
  assert.match(report(silent).get('title')!, /exited with code 1 without diagnostic output/)
  assert.match(report(`${marker}\nerror: profile "desktop" is managed exclusively by the Electron application`).get('title')!, /managed only/)
})

test('hubIssueUrl: Windows Web 静默退出码 5 保留事实，明确根因未定', () => {
  const silent = '[exit 5] (no output captured)\n[no-output] the update command exited with code 5 and printed nothing but its wrapper line | registry: registry.npmmirror.com'
  const report = (log: string) => new URL(hubIssueUrl('example/plugin', log, null, undefined, undefined, 'triage', 'update')).searchParams
  assert.match(report(silent).get('title')!, /update command exited with code 5 without diagnostic output/i)
  assert.match(report(silent).get('body')!, /underlying cause is still unknown/)
  assert.doesNotMatch(report(silent).get('title')!, /access denied|cause unclassified/i)
  assert.doesNotMatch(report(silent + '\nError: EACCES: permission denied').get('title')!, /without diagnostic output/)
  assert.match(report('[no-output] the update command timed out').get('title')!, /cause unclassified/)
})
