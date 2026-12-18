/**
 * DSH Plugin Hub — the community plugin marketplace for DeepSeek Harness.
 * Website: https://dsh-plugin.org
 * GitHub: https://github.com/dshplugin/dsh-plugin-hub
 *
 * 「实际执行的命令」在提 Issue 正文里的来源（#1182）。
 *
 * 服务端响应里没有 `attempts` 字段，与 `attempts: []` 是两件事：前者是「没有记录」，
 * 后者是「记录了、但一条都没执行」。客户端早先在两处把缺失兜成 `[]`，于是
 * `executedCommandOf` 的回退失效，上报正文只能写 unknown —— 而那条命令其实是知道的。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { attemptsOf, executedCommandOf } from '../src/client/logic/install-command.ts'

test('attemptsOf: 缺字段保持「没有记录」，不兜成空列表', () => {
  assert.equal(attemptsOf(undefined, undefined), undefined)
  // 轮询合并：服务端这一轮还没给，就沿用上一轮拿到的轨迹
  assert.deepEqual(attemptsOf(undefined, ['dsh plugin --profile web add x']), ['dsh plugin --profile web add x'])
  assert.deepEqual(attemptsOf(['npm install -g y'], ['dsh plugin --profile web add x']), ['npm install -g y'])
  // 服务端明确记录「零条」时保持空列表，不继承上一次的轨迹
  assert.deepEqual(attemptsOf([], ['dsh plugin --profile web add x']), [])
  // 旧服务端的畸形字段按「没有记录」处理
  assert.equal(attemptsOf('dsh plugin add x', undefined), undefined)
})

test('attemptsOf + executedCommandOf: 缺字段时上报正文能回退到展示命令', () => {
  const command = 'dsh plugin --profile web add @scope/pkg'
  // 修复前调用点把缺失兜成 []，这里返回 undefined，正文只能写 unknown
  assert.equal(executedCommandOf(command, attemptsOf(undefined, undefined)), command)
  // 明确记录零条时仍然不外推
  assert.equal(executedCommandOf(command, attemptsOf([], undefined)), undefined)
  // 有真实执行轨迹时以轨迹为准
  assert.equal(
    executedCommandOf(command, attemptsOf(['npm install -g @scope/pkg'], undefined)),
    'npm install -g @scope/pkg',
  )
})
