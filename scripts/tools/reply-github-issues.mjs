#!/usr/bin/env node
/**
 * scripts/reply-github-issues.mjs
 *
 * 用「用户真实 Chrome」批量回复并关闭 dsh-plugin-hub 的 GitHub Issue。
 *
 * 背景：chrome-devtools MCP 的 --autoConnect 连不上真实 Chrome 时会自己拉起
 * Chrome for Testing（新 profile、未登录 GitHub），导致评论发不出去。本脚本直接
 * 读默认 profile 的 DevToolsActivePort，用 Node 内置 WebSocket 连 CDP，复用真实
 * Chrome 里已有的标签页，不会启动任何新浏览器。
 *
 * 前置（用户手动一次）：
 *   真实 Chrome 地址栏打开 chrome://inspect/#remote-debugging → 点「开启远程调试」，
 *   监听 127.0.0.1:9222；macOS 首次弹权限时点一次「允许」。
 *
 * 用法：
 *   node scripts/reply-github-issues.mjs jobs.json
 *   node scripts/reply-github-issues.mjs jobs.json --dry-run
 *
 * jobs.json（回复正文建议放 /tmp，不入库）：
 *   [
 *     { "issue": 918, "text": "Thanks for the detailed report!..." },
 *     { "issue": 916, "text": "感谢提交！..." }
 *   ]
 *
 * 行为：逐条打开 Issue → 校验已登录 → 滚到底 → 填入正文 → 点 Close with comment
 *      → 等 3 秒确认出现 Reopen issue（即已关闭）→ 下一条。结束时还原原标签页。
 *      已关闭的 Issue 会跳过，不会重复评论。
 *
 * 环境变量：
 *   CHROME_PROFILE_DIR  覆盖 Chrome 默认 profile 目录（默认 macOS 的
 *                       ~/Library/Application Support/Google/Chrome）
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HUB_REPO = 'dshplugin/dsh-plugin-hub'
const PROFILE_DIR =
  process.env.CHROME_PROFILE_DIR ||
  path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome')

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const jobsFile = args.find((a) => !a.startsWith('--'))
if (!jobsFile) {
  console.error('用法: node scripts/reply-github-issues.mjs <jobs.json> [--dry-run]')
  process.exit(1)
}

const jobs = JSON.parse(fs.readFileSync(jobsFile, 'utf8'))
if (!Array.isArray(jobs) || jobs.length === 0) {
  console.error('jobs.json 必须是非空数组：[{ "issue": 123, "text": "..." }]')
  process.exit(1)
}

const portFile = path.join(PROFILE_DIR, 'DevToolsActivePort')
if (!fs.existsSync(portFile)) {
  console.error(
    `找不到 ${portFile}\n` +
      '请先在真实 Chrome 打开 chrome://inspect/#remote-debugging 并点「开启远程调试」。'
  )
  process.exit(1)
}

const [port, wsPath] = fs.readFileSync(portFile, 'utf8').trim().split('\n')
const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`)

let id = 0
const pending = new Map()

function send(method, params = {}, sessionId) {
  const msgId = ++id
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(msgId)
      reject(new Error(`${method} 超时`))
    }, 30_000)
    pending.set(msgId, {
      resolve: (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      reject: (e) => {
        clearTimeout(timer)
        reject(e)
      },
    })
    const msg = { id: msgId, method, params }
    if (sessionId) msg.sessionId = sessionId
    ws.send(JSON.stringify(msg))
  })
}

ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  const p = pending.get(m.id)
  if (!p) return
  pending.delete(m.id)
  m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result)
}

ws.onerror = (e) => {
  console.error('WebSocket 连接失败:', e.message || e.type)
  process.exit(1)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

ws.onopen = async () => {
  const results = []
  let sessionId
  let attachedTargetId
  let createdTarget = false
  let originalUrl = ''

  try {
    const { targetInfos } = await send('Target.getTargets')
    let page = targetInfos.find((t) => t.type === 'page')
    if (!page) {
      const created = await send('Target.createTarget', { url: 'about:blank', background: true })
      attachedTargetId = created.targetId
      createdTarget = true
      page = { targetId: created.targetId, url: 'about:blank' }
    } else {
      attachedTargetId = page.targetId
      originalUrl = page.url
    }
    const attached = await send('Target.attachToTarget', {
      targetId: attachedTargetId,
      flatten: true,
    })
    sessionId = attached.sessionId

    const evaluate = async (expression) => {
      const r = await send(
        'Runtime.evaluate',
        { expression, awaitPromise: true, returnByValue: true },
        sessionId
      )
      if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400))
      return r.result?.value
    }

    for (const job of jobs) {
      const n = Number(job.issue)
      const out = { issue: n, ok: false }
      try {
        if (!Number.isInteger(n) || !job.text) throw new Error('job 缺少 issue 或 text')
        const url = `https://github.com/${HUB_REPO}/issues/${n}`
        await send('Page.navigate', { url }, sessionId)
        await sleep(2500)

        let state = null
        for (let i = 0; i < 20; i++) {
          state = await evaluate(`(() => ({
            ready: document.readyState,
            user: (document.querySelector('meta[name="user-login"]') || {}).content || '',
            textarea: !!document.querySelector('textarea#new_comment_field')
              || !!document.querySelector('textarea[name="comment[body]"]'),
            closed: [...document.querySelectorAll('button')]
              .some(b => (b.textContent || '').trim() === 'Reopen issue')
          }))()`)
          if (state.ready === 'complete' && (state.textarea || state.closed)) break
          await sleep(800)
        }
        out.state = state
        if (!state.user) throw new Error('未登录 GitHub —— 请先在这个 Chrome 里登录')
        if (state.closed) {
          out.ok = true
          out.skipped = 'issue 已关闭，跳过'
          results.push(out)
          continue
        }

        if (dryRun) {
          out.ok = true
          out.dryRun = true
          results.push(out)
          continue
        }

        await evaluate(`(() => { window.scrollTo(0, document.body.scrollHeight); return true })()`)
        await sleep(800)

        const filled = await evaluate(`(() => {
          const ta = document.querySelector('textarea#new_comment_field')
            || document.querySelector('textarea[name="comment[body]"]')
            || [...document.querySelectorAll('textarea')].find(t => t.offsetWidth || t.offsetHeight)
          if (!ta) return false
          const set = Object.getOwnPropertyDescriptor(
            window.HTMLTextAreaElement.prototype, 'value').set
          set.call(ta, ${JSON.stringify(job.text)})
          ta.dispatchEvent(new Event('input', { bubbles: true }))
          ta.dispatchEvent(new Event('change', { bubbles: true }))
          ta.focus()
          return true
        })()`)
        if (!filled) throw new Error('找不到评论框（textarea#new_comment_field）')
        await sleep(700)

        const clicked = await evaluate(`(() => {
          const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim()
          const btn = [...document.querySelectorAll('button')]
            .find(b => norm(b.textContent) === 'Close with comment' && !b.disabled)
          if (!btn) return {
            ok: false,
            buttons: [...document.querySelectorAll('button')]
              .map(b => norm(b.textContent)).filter(Boolean).slice(-15)
          }
          btn.click()
          return { ok: true }
        })()`)
        out.click = clicked
        if (!clicked.ok) throw new Error('找不到 Close with comment 按钮')
        await sleep(3500)

        const after = await evaluate(`(() => ({
          closed: [...document.querySelectorAll('button')]
            .some(b => (b.textContent || '').trim() === 'Reopen issue')
        }))()`)
        out.after = after
        out.ok = !!after.closed
        if (!out.ok) throw new Error('点击后未变成已关闭状态')
      } catch (e) {
        out.error = e.message
      }
      results.push(out)
      console.log(JSON.stringify(out))
    }
  } finally {
    try {
      if (sessionId && originalUrl) await send('Page.navigate', { url: originalUrl }, sessionId)
      if (createdTarget && attachedTargetId) await send('Target.closeTarget', { targetId: attachedTargetId })
    } catch {}
    ws.close()
    const failed = results.filter((r) => !r.ok)
    console.log(JSON.stringify({ total: results.length, failed: failed.length }, null, 2))
    process.exitCode = failed.length ? 1 : 0
  }
}
