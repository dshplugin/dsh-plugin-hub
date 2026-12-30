/**
 * 单测：#1354 —— Hub 语言开关只切换 Hub 自己的界面语言，不得写入宿主 locale。
 *
 * `createHubLanguageState` 只接收宿主 locale 的只读快照接口（getSnapshot），
 * 这里再给假宿主挂一个 setLocale 计数器，证明切换过程中不会调用它。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHubLanguageState } from '../src/client/logic/locale-key.ts'

/** 假宿主 locale：只读快照 + 记录任何 setLocale 调用。 */
function fakeHostLocale(initial: string) {
  let active = initial
  let setLocaleCalls = 0
  return {
    getSnapshot: () => ({ active }),
    setLocale: (_id: string) => { setLocaleCalls += 1 },
    setActive: (next: string) => { active = next },
    setLocaleCalls: () => setLocaleCalls,
  }
}

test('hub-language: 未在 Hub 内选择时跟随宿主语言', () => {
  const host = fakeHostLocale('en')
  const hub = createHubLanguageState(host)
  assert.equal(hub.current(), 'en')
  host.setActive('zh-CN')
  assert.equal(hub.current(), 'zh')
  assert.equal(host.setLocaleCalls(), 0)
})

test('hub-language: 切换只改 Hub 自己的语言，宿主 locale 保持原样', () => {
  const host = fakeHostLocale('en')
  const hub = createHubLanguageState(host)

  hub.toggle()
  assert.equal(hub.current(), 'zh', 'Hub 应切到中文')
  assert.equal(host.getSnapshot().active, 'en', '宿主语言必须保持英文')
  assert.equal(host.setLocaleCalls(), 0, 'toggle 不得调用宿主 setLocale')

  hub.toggle()
  assert.equal(hub.current(), 'en', '再切一次应回到英文')
  assert.equal(host.getSnapshot().active, 'en', '宿主语言仍应保持英文')
  assert.equal(host.setLocaleCalls(), 0, 'toggle 不得调用宿主 setLocale')
})

test('hub-language: Hub 内选择后不被宿主语言变化覆盖', () => {
  const host = fakeHostLocale('en')
  const hub = createHubLanguageState(host)
  hub.toggle()
  host.setActive('ja')
  assert.equal(hub.current(), 'zh', '用户已选 Hub 语言时，宿主切到日语不应重置 Hub')
  assert.equal(host.setLocaleCalls(), 0)
})
