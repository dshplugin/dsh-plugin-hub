/**
 * DSH Plugin Hub — the community plugin marketplace for DeepSeek Harness.
 * Website: https://dsh-plugin.org
 * GitHub: https://github.com/dshplugin/dsh-plugin-hub
 *
 * 代理自动侦测：对设置里填写的代理做 TCP 连通性探测（host:port 是否有服务在监听），
 * 结果短时缓存，供目录 / 诊断 / 安装与服务端拉取统一决定「走代理还是直连」。
 *
 * 适用场景：代理（本机或远端）只在部分网络环境下可用 ——
 * 探测到端口有人监听就走代理，探测不到就自动直连，不用来回改设置。
 * 端口关闭时 Windows 可能重试 SYN 数秒，所以探测带短超时并缓存结果。
 */
import { connect } from 'node:net'
import { systemProxy } from './probe.ts'
import type { HubSettings } from './settings.ts'

/** 代理在线时缓存久一点；不在线时缓存短一点，开启代理后能尽快自动切回。 */
const ALIVE_TTL_MS = 30_000
const DEAD_TTL_MS = 8_000
/** TCP 建连超时：只判断端口有没有人监听，本机代理正常是毫秒级。 */
const DEFAULT_PROBE_TIMEOUT_MS = 600

export interface ProxyEndpoint {
  host: string
  port: number
}

export interface ProxyDetection {
  /** 代理地址是否能解析出 host:port */
  supported: boolean
  /** 端口是否有人监听（地址解析失败时为 false） */
  available: boolean
  /** TCP 建连耗时（毫秒）；地址解析失败为 null */
  latencyMs: number | null
  /** 失败原因：timeout / 错误码（ECONNREFUSED 等）/ invalid */
  error: string | null
  /** 结果产生时间（毫秒时间戳） */
  checkedAt: number
  /** 是否直接来自缓存（没有重新探测） */
  cached: boolean
}

/** 统一代理决策：实际用哪个代理（空串 = 明确直连），以及为什么。 */
export interface ProxyRoute {
  /** 实际使用的代理地址；空串 = 直连（调用方会清掉从宿主继承的代理环境变量） */
  proxy: string
  /** settings=手填代理；auto-direct=手填代理侦测到未开启而直连；system/env/none=未手填时跟随系统/环境/直连 */
  source: 'settings' | 'auto-direct' | 'system' | 'env' | 'none'
  /** 手填代理的侦测结果（仅在设置里填了代理且启用自动侦测时有值） */
  detected: ProxyDetection | null
}

/**
 * 从设置里的代理地址解析出 host:port。
 * 支持 `127.0.0.1:7890`、`http://127.0.0.1:7890`、`socks5://[::1]:1080` 等写法；
 * 解析不出返回 null（调用方按原样使用该地址，不擅自改走直连）。
 */
export function parseProxyEndpoint(proxy: string): ProxyEndpoint | null {
  const raw = proxy.trim()
  if (raw === '') return null
  let url: URL
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`)
  } catch {
    return null
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (host === '') return null
  const protocol = url.protocol.toLowerCase()
  const fallbackPort = protocol === 'https:'
    ? 443
    : (protocol === 'socks:' || protocol === 'socks4:' || protocol === 'socks4a:' || protocol === 'socks5:' || protocol === 'socks5h:')
      ? 1080
      : 80
  const port = url.port === '' ? fallbackPort : Number(url.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  return { host, port }
}

type ProbeOutcome = Pick<ProxyDetection, 'available' | 'latencyMs' | 'error' | 'checkedAt'>

function tcpProbe(host: string, port: number, timeoutMs: number): Promise<ProbeOutcome> {
  return new Promise((resolve) => {
    const started = Date.now()
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let socket: ReturnType<typeof connect>
    const finish = (available: boolean, error: string | null) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      socket.removeAllListeners()
      socket.destroy()
      resolve({ available, latencyMs: Date.now() - started, error, checkedAt: Date.now() })
    }
    try {
      socket = connect({ host, port })
    } catch (error) {
      resolve({
        available: false,
        latencyMs: Date.now() - started,
        error: (error as NodeJS.ErrnoException).code ?? 'error',
        checkedAt: Date.now(),
      })
      return
    }
    // 显式计时器兜底：socket.setTimeout 只管建连后的空闲，连不上的远端地址要靠它判超时
    timer = setTimeout(() => finish(false, 'timeout'), timeoutMs)
    socket.once('connect', () => finish(true, null))
    socket.once('error', (error: NodeJS.ErrnoException) => finish(false, error.code ?? 'error'))
  })
}

interface CacheEntry {
  at: number
  result: ProxyDetection
  pending?: Promise<ProxyDetection>
}

/** key = host:port（同一端口不同协议写法共享侦测结果）。 */
const cache = new Map<string, CacheEntry>()

/** 设置变更 / 手动重测时清空缓存，下一次请求重新探测。 */
export function clearProxyDetectionCache(): void {
  cache.clear()
}

/**
 * 侦测代理端口是否在监听。
 * - 默认走缓存：在线结果 30s、离线结果 8s；
 * - force=true 跳过缓存强制重测；
 * - 同一地址并发调用共享同一次 TCP 探测，避免重复建连。
 */
export async function detectProxy(
  proxy: string,
  options: { force?: boolean; timeoutMs?: number } = {},
): Promise<ProxyDetection> {
  const parsed = parseProxyEndpoint(proxy)
  if (parsed === null) {
    return {
      supported: false,
      available: false,
      latencyMs: null,
      error: 'invalid',
      checkedAt: Date.now(),
      cached: false,
    }
  }
  const key = `${parsed.host.toLowerCase()}:${parsed.port}`
  const entry = cache.get(key)
  if (options.force !== true && entry !== undefined) {
    if (entry.pending !== undefined) return entry.pending
    const ttl = entry.result.available ? ALIVE_TTL_MS : DEAD_TTL_MS
    if (Date.now() - entry.at < ttl) return { ...entry.result, cached: true }
  }
  // force 只跳过已完成结果的缓存；已有正在进行的探测时仍复用同一次（force 也等它的最新结果）
  if (entry?.pending !== undefined) return entry.pending
  const fallbackResult: ProxyDetection = {
    supported: true,
    available: false,
    latencyMs: null,
    error: null,
    checkedAt: 0,
    cached: false,
  }
  const pending = tcpProbe(parsed.host, parsed.port, options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS)
    .then((outcome) => {
      const result: ProxyDetection = { supported: true, ...outcome, cached: false }
      cache.set(key, { at: result.checkedAt, result })
      return result
    })
  cache.set(key, {
    at: entry?.at ?? 0,
    result: entry?.result ?? fallbackResult,
    pending,
  })
  return pending
}

/**
 * 解析本次请求实际使用的代理：
 * - 设置里填了代理：开启自动侦测（autoDetectProxy=true）时先侦测该地址是否在监听，
 *   在监听就用它，没监听就自动直连；自动侦测关闭（默认）时与旧行为一致，始终使用手填代理；
 * - 设置里没填代理：维持原有优先级 —— 系统代理 → 环境变量 HTTPS_PROXY → 直连。
 */
export async function resolveProxyRoute(
  settings: Pick<HubSettings, 'proxy' | 'autoDetectProxy'>,
): Promise<ProxyRoute> {
  const configured = settings.proxy.trim()
  if (configured !== '') {
    if (settings.autoDetectProxy !== true) {
      return { proxy: configured, source: 'settings', detected: null }
    }
    const detected = await detectProxy(configured)
    // 地址解析不出来时无从判断是否在监听，按原样交给底层（报错信息与以前一致）
    if (detected.supported && !detected.available) {
      return { proxy: '', source: 'auto-direct', detected }
    }
    return { proxy: configured, source: 'settings', detected }
  }
  const sys = systemProxy()
  if (sys !== null && sys !== '') return { proxy: sys, source: 'system', detected: null }
  const envProxy = process.env.HTTPS_PROXY ?? process.env.https_proxy ?? ''
  if (envProxy !== '') return { proxy: envProxy, source: 'env', detected: null }
  return { proxy: '', source: 'none', detected: null }
}

/** resolveProxyRoute 的简写：只要最终代理地址（空串 = 直连）。 */
export async function resolveProxy(
  settings: Pick<HubSettings, 'proxy' | 'autoDetectProxy'>,
): Promise<string> {
  return (await resolveProxyRoute(settings)).proxy
}
