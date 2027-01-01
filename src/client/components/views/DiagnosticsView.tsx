/**
 * DSH Plugin Hub — the community plugin marketplace for DeepSeek Harness.
 * Website: https://dsh-plugin.org
 * GitHub: https://github.com/dshplugin/dsh-plugin-hub
 *
 * 系统诊断列表：每个连通性通道（npm registry / GitHub API / 目录站点）一行，各带实时
 * 状态徽标 —— 200 OK 绿、不可达红、探测中显示「检测中…」。页面打开时自动跑一轮；
 * 每行都是按钮，点击只重测该通道，因此点击总有可见反馈（行脉冲 → 徽标翻转 → 延迟刷新）。
 */
import { createElement as h, useCallback, useEffect, useRef, useState } from 'react'
import styles from '../../styles/DiagnosticsView.module.css'
import type { EnvInfo, Translate } from '../../types.ts'
import { PLUGIN_VERSION } from '../../logic/constants.ts'

type ProbeKey = 'npm' | 'github' | 'catalog' | 'proxy'

/** 系统版本文本：提交 Issue 时粘贴到正文，方便作者复现。 */
function formatEnv(env: EnvInfo): string {
  return [
    `DSH Plugin Hub ${PLUGIN_VERSION}`,
    `DSH ${env.dshVersion ?? 'unknown'}`,
    `Node ${env.nodeVersion}`,
    `${env.platform} ${env.arch} (${env.release})`,
    env.npmRegistry ? `npm registry ${env.npmRegistry}` : '',
    `Profile ${env.profile}`,
    env.dshHome ? `Home ${env.dshHome}` : '',
  ].filter(Boolean).join('\n')
}

interface RowState {
  key: ProbeKey
  /** 目标地址展示（registry 地址 / github.com / dsh-plugin.org） */
  display: string
  nameKey: string
  /** skipped = 服务端告知本次不测该行（如自动侦测到代理未开启，按实际直连通道诊断） */
  status: 'idle' | 'running' | 'ok' | 'fail' | 'skipped'
  ms: number | null
  statusCode: number | null
  /** 失败细分原因：'tlsRevocation' = 证书吊销检查受阻（本机 TLS 环境问题，不是网络不通） */
  reason?: string | null
}

const INITIAL_ROWS: RowState[] = [
  // npm 行 display 初始置空：设置里未配置镜像时显示「未配置（跟随本机）」，探测结果回来再用服务端 display 覆盖
  { key: 'npm', display: '', nameKey: 'diagNpm', status: 'idle', ms: null, statusCode: null },
  { key: 'github', display: 'github.com', nameKey: 'diagGithub', status: 'idle', ms: null, statusCode: null },
  { key: 'catalog', display: '', nameKey: 'diagCatalog', status: 'idle', ms: null, statusCode: null },
]

export function DiagnosticsView({ t, env, proxy, onCopy }: {
  t: Translate
  env: EnvInfo | null
  /** 设置里配置的 HTTP 代理地址；留空（未配置）不显示代理行 */
  proxy: string
  onCopy: (text: string) => void
}) {
  // 代理行仅在配置了 HTTP 代理时出现：用该代理探测 github.com，验证「代理能不能把请求带出去」。
  // 未配置（留空直连）没有可验证的代理，不渲染这一行，避免无意义的诊断项。
  const [rows, setRows] = useState<RowState[]>(() => {
    const base = INITIAL_ROWS.map((r) => ({ ...r }))
    if (proxy.trim() !== '') {
      base.push({ key: 'proxy', display: proxy.trim(), nameKey: 'diagProxy', status: 'idle', ms: null, statusCode: null })
    }
    return base
  })
  /** 当前探测请求：重测/卸载时 abort 旧请求，避免乱序结果覆盖 */
  const runningRef = useRef<AbortController | null>(null)

  const patchRows = (key: ProbeKey | undefined, patch: Partial<RowState>) => {
    setRows((prev) => prev.map((r) => (key === undefined || r.key === key ? { ...r, ...patch } : r)))
  }

  /** 探测：key 缺省 = 全量串行；传 key = 只重测该通道 */
  const run = useCallback((key?: ProbeKey) => {
    runningRef.current?.abort()
    const controller = new AbortController()
    runningRef.current = controller
    patchRows(key, { status: 'running', ms: null, statusCode: null, reason: null })

    void (async () => {
      try {
        const res = await fetch('/dsh-plugin-hub/diagnostics', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: key === undefined ? '{}' : JSON.stringify({ key }),
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!res.ok || res.body === null) throw new Error(`http ${res.status}`)
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buf = ''
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          buf += decoder.decode(value, { stream: true })
          let nl = buf.indexOf('\n')
          while (nl !== -1) {
            const raw = buf.slice(0, nl).trim()
            buf = buf.slice(nl + 1)
            if (raw !== '') {
              const ev = JSON.parse(raw) as { type?: string; key?: string; ms?: number | null; status?: number | null; display?: string; reason?: string | null }
              if (ev.type === 'skip') {
                patchRows(ev.key as ProbeKey, { status: 'skipped' })
              } else if (ev.type === 'ok' || ev.type === 'fail') {
                patchRows(ev.key as ProbeKey, {
                  status: ev.type === 'ok' ? 'ok' : 'fail',
                  ms: typeof ev.ms === 'number' ? ev.ms : null,
                  statusCode: typeof ev.status === 'number' ? ev.status : null,
                  // 服务端带出实际使用的源地址（配置镜像 → 镜像地址；未配置 → 空串）
                  display: typeof ev.display === 'string' ? ev.display : '',
                  // 失败细分原因：证书吊销受阻时给对症提示，而非笼统「不可达」
                  reason: typeof ev.reason === 'string' ? ev.reason : null,
                })
              }
            }
            nl = buf.indexOf('\n')
          }
        }
      } catch {
        // 连接本地服务失败：该项标记失败（被新请求 abort 的旧请求直接忽略）
        if (controller.signal.aborted) return
        patchRows(key, { status: 'fail', ms: null, statusCode: null })
      }
    })()
  }, [])

  // 进入页面自动全量探测一轮；卸载时中断
  useEffect(() => {
    run()
    return () => runningRef.current?.abort()
  }, [run])

  // 被跳过的行（自动侦测代理未开启）不展示、不计入汇总
  const visibleRows = rows.filter((r) => r.status !== 'skipped')
  const anyRunning = visibleRows.some((r) => r.status === 'running')
  const allOk = !anyRunning && visibleRows.every((r) => r.status === 'ok')
  const anyFail = !anyRunning && visibleRows.some((r) => r.status === 'fail')

  return h('div', { className: styles.panel },
    // 最顶部：系统版本 —— 复制当前宿主版本与系统信息，提 Issue 时粘贴到正文便于复现
    h('div', { className: styles.envRow },
      h('div', { className: styles.envLabel },
        h('div', { className: styles.envTitle }, t('settingsEnvSnapshot')),
        h('div', { className: styles.envDesc }, t('settingsEnvSnapshotDesc')),
      ),
      h('button', {
        type: 'button',
        className: styles.envCopyBtn,
        disabled: env === null,
        onClick: () => { if (env) onCopy(formatEnv(env)) },
      }, t('settingsEnvCopy')),
    ),
    // 头部：右侧「立即诊断」按钮，点击全量重测所有通道
    h('div', { className: styles.head },
      h('span', { className: styles.headHint }, t('diagHeadHint', { n: visibleRows.length })),
      h('button', {
        type: 'button',
        className: styles.runBtn,
        disabled: anyRunning,
        onClick: () => run(),
      }, t('diagRunAll')),
    ),
    visibleRows.map((r) => {
      // 证书吊销检查受阻：badge 与悬浮提示都换成对症文案，避免用户朝「网络不通」方向排查
      const revokeBlocked = r.status === 'fail' && r.reason === 'tlsRevocation'
      const badge = r.status === 'running'
        ? h('span', { className: `${styles.badge} ${styles.badgeRunning}` }, t('diagChecking'))
        : r.status === 'ok'
          ? h('span', { className: `${styles.badge} ${styles.badgeOk}` },
            r.statusCode !== null ? `HTTP ${r.statusCode} ${t('diagOk')}` : t('diagOk'))
          : r.status === 'fail'
            ? h('span', { className: `${styles.badge} ${styles.badgeFail}` },
              revokeBlocked ? t('diagFailRevocation') : t('settingsDiagFail'))
            : h('span', { className: `${styles.badge} ${styles.badgeIdle}` }, t('diagIdle'))
      return h('button', {
        key: r.key,
        type: 'button',
        className: styles.row,
        disabled: r.status === 'running',
        onClick: () => run(r.key),
        title: revokeBlocked ? t('diagFailRevocationHint') : t('diagRecheck'),
      },
        h('span', { className: styles.name }, t(r.nameKey)),
        // npm 行未配置镜像：display 为空 → 显示「未配置（跟随本机）」，不误导成官方源；
        // 目录站点行不暴露域名/API 地址，固定显示「插件市场」这一友好称呼
        h('span', { className: styles.display },
          r.key === 'catalog' ? t('diagCatalogTarget') : (r.display !== '' ? r.display : t('diagNpmUnset'))),
        h('span', { className: styles.meta }, r.status === 'ok' && r.ms !== null ? `${r.ms} ms` : ''),
        badge,
      )
    }),
    // 底部总览：全部通过 / 存在异常 / 检测中，汇总整体状态
    h('div', {
      className: `${styles.summary} ${anyRunning ? styles.summaryRunning : allOk ? styles.summaryOk : styles.summaryFail}`,
    }, anyRunning ? t('diagSummaryRunning') : allOk ? t('diagSummaryOk') : t('diagSummaryFail')),
  )
}
