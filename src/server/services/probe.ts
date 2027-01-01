/**
 * DSH Plugin Hub — the community plugin marketplace for DeepSeek Harness.
 * Website: https://dsh-plugin.org
 * GitHub: https://github.com/dshplugin/dsh-plugin-hub
 *
 * 连通性探测：对单个 HTTPS 目标发 GET，测速并返回 HTTP 状态码。
 *
 * 实现方式：spawn 系统 curl 子进程并注入代理环境变量（HTTP_PROXY/HTTPS_PROXY），
 * 与安装通道（pnpm/git 子进程）使用同一套代理环境。
 *
 * 代理来源由调用方决定（routes.ts）：设置里的代理 → 系统代理 → 环境变量 → 直连。
 * systemProxy() 读取操作系统级代理（macOS scutil / Windows 注册表），
 * 使系统代理对 Node 进程可见。
 */
import { spawn, spawnSync } from 'node:child_process'

export interface ProbeResult {
  /** 是否可达（HTTP 状态码 100–399） */
  ok: boolean
  /** 毫秒耗时；失败为 null */
  ms: number | null
  /** HTTP 状态码；失败为 null */
  status: number | null
  /** 失败细分原因：仅当能确认为环境侧 TLS 问题时才有值，普通不可达为 null */
  reason?: ProbeFailReason | null
}

/**
 * 不可达的细分原因。把「证书吊销检查被挡」这类本机环境问题与「网络不通」分开，
 * 诊断列表才能给出对症提示，而不是笼统显示不可达。
 */
export type ProbeFailReason = 'tlsRevocation'

const probeFail = (): ProbeResult => ({ ok: false, ms: null, status: null })

/**
 * Windows 的 curl 走 Schannel 做 TLS：握手阶段强制获取证书吊销信息（CRL/OCSP），
 * 代理受限或吊销服务不可达时整个握手直接失败（CRYPT_E_NO_REVOCATION_CHECK），
 * 表现为 `curl: (35) schannel: next InitializeSecurityContext failed` —— 而 Node/npm/
 * 浏览器各有自己的 TLS 实现，照常可用，用户只会看到「插件市场打不开」。
 * --ssl-revoke-best-effort（curl ≥ 7.70）把吊销检查降级为尽力而为，避免它拦死握手；
 * 其它平台后端（SecureTransport / OpenSSL）没有这个强制行为，不加参数。
 * 运行时读 process.platform（而非模块级常量），便于测试覆盖两条分支。
 */
export function curlTlsArgs(): string[] {
  return process.platform === 'win32' ? ['--ssl-revoke-best-effort'] : []
}

/** 本机 curl 太老、不认识 --ssl-revoke-best-effort（curl < 7.70）：退出码 2 + stderr 指向该参数。 */
export function curlRevokeFlagUnsupported(code: number | null, stderr: string): boolean {
  return code === 2 && /ssl-revoke-best-effort/i.test(stderr) && /unknown|unrecognized/i.test(stderr)
}

/** curl 对某个可选参数报「不认识 / 不支持」：退出码 2 且 stderr 指向该参数。 */
function curlOptionUnsupported(code: number | null, stderr: string, option: string): boolean {
  return code === 2 && stderr.includes(option) && /unknown|unrecognized|support/i.test(stderr)
}

/**
 * 本机 curl 未编入 zlib：连 --compressed 这个选项都不认识，参数解析阶段即以退出码 2
 * 结束（stderr 形如 `curl: option --compressed: the installed libcurl version doesn't
 * support this`）。必须整组去掉压缩协商后重跑，否则目录拉取每次都失败、市场 502。
 */
export function curlCompressedUnsupported(code: number | null, stderr: string): boolean {
  return curlOptionUnsupported(code, stderr, '--compressed')
}

/** 彻底关闭证书吊销检查的保底参数（curl ≥ 7.19），比降级参数覆盖更老的 Windows curl。 */
const NO_REVOKE_ARG = '--ssl-no-revoke'

/** stderr 是否指向 Schannel 取不到证书吊销信息（据此归因为环境 TLS 问题，而非网络不通）。 */
export function tlsRevocationBlocked(stderr: string): boolean {
  return /CRYPT_E_NO_REVOCATION_CHECK|CRYPT_E_REVOCATION_OFFLINE|0x80092012/i.test(stderr)
}

/** 宿主环境里可能影响子进程走代理的变量（curl / git / npm / pnpm 各读各的写法）。 */
const PROXY_ENV_KEYS = [
  'HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy',
  'npm_config_proxy', 'npm_config_https_proxy', 'NPM_CONFIG_PROXY', 'NPM_CONFIG_HTTPS_PROXY',
] as const

/**
 * 把代理决策写进子进程环境：proxy 为空串 = 明确直连 —— 必须删掉宿主继承来的代理变量，
 * 否则 curl/git/pnpm 仍会读环境里的旧代理，「代理侦测到没开就自动直连」会失效。
 */
export function applyProxyEnv(env: NodeJS.ProcessEnv, proxy: string): NodeJS.ProcessEnv {
  for (const key of PROXY_ENV_KEYS) delete env[key]
  if (proxy === '') return env
  return {
    ...env,
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    http_proxy: proxy,
    https_proxy: proxy,
  }
}

/** 探测/安装同一套代理规则：curl 与 git 子进程都读 HTTP(S)_PROXY 环境变量。 */
function proxyEnv(proxy: string): NodeJS.ProcessEnv {
  return applyProxyEnv({ ...process.env }, proxy)
}

/** macOS 系统代理：scutil --proxy 输出里的 HTTP(S) 代理；未开启返回 null。 */
function macSystemProxy(): string | null {
  try {
    const out = spawnSync('scutil', ['--proxy'], { encoding: 'utf8', timeout: 1500 })
    if (out.status !== 0) return null
    const txt = out.stdout ?? ''
    const val = (key: string): string | undefined => {
      const m = new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, 'm').exec(txt)
      const v = m?.[1]?.trim()
      return v !== undefined && v !== '' ? v : undefined
    }
    const enabled = (val('HTTPSEnable') ?? val('HTTPEnable')) === '1'
    const host = val('HTTPSProxy') ?? val('HTTPProxy')
    if (!enabled || host === undefined) return null
    const port = val('HTTPSPort') ?? val('HTTPPort') ?? '80'
    if (!/^\d+$/.test(port)) return null
    return `http://${host}:${port}`
  } catch {
    return null
  }
}

/**
 * 从 `reg query … /v ProxyServer` 的输出里解析出 `http://host:port`；解析不出返回 null。
 * 注册表里的值常见三种写法：`http://127.0.0.1:10793`（带 scheme）、`127.0.0.1:10793`、
 * `http=host:port;https=host:port`（按协议分别配置）。
 * 字符类必须同时排除 `/` 与 `=`：只排除 `=` 时，带 scheme 的值会让「主机名」吞掉 `//`，
 * 拼出 `http:////127.0.0.1:10793` 这种立刻失败的非法地址 —— 代理本来是通的，却把诊断、
 * 目录拉取、安装前网络探测全判成「不可达」。
 */
export function parseWinProxyServer(stdout: string): string | null {
  const m = /([^:\s=/]+):(\d+)/.exec(stdout)
  if (m === null) return null
  return `http://${m[1]}:${m[2]}`
}

/** Windows 系统代理：WinINET Internet 设置注册表；未开启返回 null。 */
function winSystemProxy(): string | null {
  try {
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
    const enable = spawnSync('reg', ['query', key, '/v', 'ProxyEnable'], { encoding: 'utf8', timeout: 1500 })
    const server = spawnSync('reg', ['query', key, '/v', 'ProxyServer'], { encoding: 'utf8', timeout: 1500 })
    if (!/0x1/i.test(enable.stdout ?? '')) return null
    return parseWinProxyServer(server.stdout ?? '')
  } catch {
    return null
  }
}

/**
 * 操作系统级代理（macOS 系统网络设置 / Windows Internet 设置）。
 * Node 内置 http(s) 不读系统代理，浏览器挂的代理 Node 看不见 —— 这里读出来
 * 作为默认代理，保证「浏览器能开、安装/诊断就能通」。
 * Linux 没有统一的系统代理入口，返回 null（交给环境变量 / 设置里的代理）。
 */
export function systemProxy(): string | null {
  if (process.platform === 'darwin') return macSystemProxy()
  if (process.platform === 'win32') return winSystemProxy()
  return null
}

/** curl 一次调用的原始结果：退出码（进程没起来 / 超时被杀为 null）+ 两路输出。 */
interface CurlRun {
  code: number | null
  stdout: string
  stderr: string
}

/** 跑一次 curl 子进程，收集 stdout 与 stderr（stderr 是识别 Schannel 类 TLS 失败的唯一线索）。 */
function runCurl(args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<CurlRun> {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let done = false
    const finish = (code: number | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    }
    const child = spawn('curl', args, { env })
    child.stdout.on('data', (c: Buffer) => { stdout += c.toString() })
    child.stderr.on('data', (c: Buffer) => { stderr += c.toString() })
    child.on('error', () => finish(null))
    child.on('close', (code) => finish(code))
    // 超时保护：curl --max-time 到点自行退出，此处再设一个进程级超时防止悬挂
    const timer = setTimeout(() => { child.kill(); finish(null) }, timeoutMs + 1000)
  })
}

/** 带 TLS 重试的 curl 调用：先按平台参数跑（Windows 带吊销检查降级），
 *  若本机 curl 不认这个参数（curl < 7.70）则去掉参数重跑一次，保证老版本不因此直接失败；
 *  降级后仍被吊销检查拦死（CRYPT_E_NO_REVOCATION_CHECK）时，再用 --ssl-no-revoke
 *  彻底关掉吊销检查跑一次 —— 该参数 curl ≥ 7.19 即存在，覆盖面比降级参数更广，
 *  否则「能上网但取不到 CRL」的 Windows 机器会把所有通道误报成不可达。
 *  吊销检查只影响本次探测自身的信任判断，不改变系统 TLS 配置。 */
async function curlWithTlsFallback(args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<CurlRun> {
  const tlsArgs = curlTlsArgs()
  let run = await runCurl([...tlsArgs, ...args], env, timeoutMs)
  if (tlsArgs.length > 0 && curlRevokeFlagUnsupported(run.code, run.stderr)) {
    run = await runCurl(args, env, timeoutMs)
  }
  if (tlsArgs.length > 0 && tlsRevocationBlocked(run.stderr)) {
    const retry = await runCurl([NO_REVOKE_ARG, ...args], env, timeoutMs)
    // 只在重试本身跑起来（非「不认识该参数」）时采用其结果，否则保留原始失败线索
    if (retry.code !== null && !curlRevokeFlagUnsupported(retry.code, retry.stderr)) run = retry
  }
  return run
}

/**
 * curl 子进程探测：spawn curl -s -w '%{http_code}' 并注入代理 env。
 * curl 读 HTTP_PROXY/HTTPS_PROXY 是原生行为，与 pnpm/git 安装通道同一套代理规则；
 * 失败（curl 不存在 / 连接失败 / 超时）都归为不可达，全程不抛错。
 * 证书吊销检查受阻（Windows Schannel）另记 reason，供诊断给出对症提示。
 */
async function curlProbe(url: string, proxy: string, timeoutMs: number, range?: string): Promise<ProbeResult> {
  const started = Date.now()
  const discard = process.platform === 'win32' ? 'NUL' : '/dev/null'
  // -sS（而非仅 -s）：silent 会把连接/TLS 错误一并吞掉，而识别证书吊销受阻正需要 stderr；
  // 子进程 stderr 由我们收集、不会回显给用户，所以补 -S 不产生噪音。
  // range：目录通道路由探真实的 plugins.zh.json，但只取前 1KB（-r 0-1023，返回 206 即视为可达），
  // 避免诊断把 3.6MB 全量目录下载一遍。
  const r = await curlWithTlsFallback([
    '-sS', '-o', discard, '-w', '%{http_code}',
    ...(range !== undefined ? ['-r', range] : []),
    '--max-time', String(Math.max(1, Math.round(timeoutMs / 1000))),
    url,
  ], proxyEnv(proxy), timeoutMs)
  // 子进程没起来 / 超时被杀：没有任何可诊断信息，按不可达处理
  if (r.code === null) return probeFail()
  const status = /^\d+$/.test(r.stdout.trim()) ? Number(r.stdout.trim()) : null
  const ok = status !== null && status >= 100 && status < 400
  return {
    ok,
    ms: Date.now() - started,
    status,
    reason: !ok && tlsRevocationBlocked(r.stderr) ? 'tlsRevocation' : null,
  }
}

/**
 * 探测一个 HTTPS 目标：proxy 非空注入给 curl 子进程走代理，否则直连。
 * 供系统诊断 /diagnostics 使用；目标 URL 非法返回不可达。
 * range（如 '0-1023'）只取前 N 字节，用于探大文件端点而不下载全量。
 */
export function probeUrl(url: string, proxy: string, timeoutMs: number, range?: string): Promise<ProbeResult> {
  let target: URL
  try { target = new URL(url) } catch { return Promise.resolve(probeFail()) }
  return curlProbe(target.href, proxy, timeoutMs, range)
}

/**
 * git 真实克隆握手探测：spawn git ls-remote（https 传输，与 pnpm 克隆前的
 * ref 握手一致），注入代理 env，GIT_TERMINAL_PROMPT=0 防凭据提示挂起。
 *
 * 为什么要真实 git 而非 curl 打网页：网页「能打开」和 git「能克隆」是两码事 ——
 * 防火墙/代理常按端口与协议区分，HTTP 页可达不代表 git 传输可达。这里测的就是
 * 克隆握手本身，回答「能不能连上 github.com」。
 * 供系统诊断 GitHub 可达性使用；探测目标用 dshplugin/hello-dsh 小仓库（秒级完成，
 * 不打 17MB 的 dsh-plugin-hub 主页）。
 */
export function gitLsRemote(url: string, proxy: string, timeoutMs: number): Promise<ProbeResult> {
  return new Promise((resolve) => {
    const started = Date.now()
    const env: NodeJS.ProcessEnv = { ...proxyEnv(proxy), GIT_TERMINAL_PROMPT: '0' }
    const child = spawn('git', ['ls-remote', '--exit-code', url, 'HEAD'], { env })
    let out = ''
    child.stdout.on('data', (c: Buffer) => { out += c.toString() })
    // git 的报错不原样传递给终端：结果以退出码 + HEAD ref 是否返回为准
    child.stderr.on('data', () => {})
    let done = false
    const finish = (r: ProbeResult) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(r)
    }
    child.on('error', () => finish(probeFail()))
    child.on('close', (code) => {
      const ok = code === 0 && out.trim() !== ''
      // status 复用为 git 退出码（0 = 克隆握手成功）；客户端 git 行不把它显示成 HTTP 码
      finish({ ok, ms: Date.now() - started, status: code })
    })
    // 超时保护：与 curlProbe 同一套规则，防止 git 挂起
    const timer = setTimeout(() => { child.kill(); finish(probeFail()) }, timeoutMs + 1000)
  })
}

/**
 * 请求一个 URL 并返回重定向后的最终地址（curl -I -L -w %{url_effective}）。
 * 供 GitHub 仓库改名解析使用：对已改名仓库 GitHub 回 301，跟随跳转后的最终地址
 * 即规范地址。与其它 GitHub 访问同一套规则 —— curl 子进程注入代理 env（Node 内置
 * http(s) 读不到系统代理，直连在部分网络下不可达）。
 * 未发生跳转（200/404）、网络失败或 curl 不可用都返回 null，调用方保留原始地址。
 */
export async function finalUrl(url: string, proxy: string, timeoutMs: number): Promise<string | null> {
  const discard = process.platform === 'win32' ? 'NUL' : '/dev/null'
  const r = await curlWithTlsFallback([
    '-sS', '-I', '-L', '-o', discard, '-w', '%{url_effective}',
    '--max-time', String(Math.max(1, Math.round(timeoutMs / 1000))),
    url,
  ], proxyEnv(proxy), timeoutMs)
  const final = r.stdout.trim()
  return r.code === 0 && final !== '' ? final : null
}

/**
 * curl 子进程抓取响应体（与 probeUrl 同一套代理 env 注入与 TLS 参数重试）。
 * 供服务端 /catalog 代理路由使用：目录/统计数据经此拉到服务端再转给浏览器，
 * 使「目录数据请求走设置里的代理」与 npm / git 安装通道规则一致。
 * 失败（curl 不存在 / 连接失败 / 超时 / 非零退出）时 ok=false，全程不抛错；
 * reason 区分「证书吊销受阻」这类环境 TLS 问题，供调用方决定备用策略。
 */
export function fetchViaCurl(
  url: string, proxy: string, timeoutMs: number,
): Promise<{ ok: boolean; body: string; reason: ProbeFailReason | null; detail: string | null }> {
  // 同样用 -sS：正文之外还要 stderr 里的 TLS 失败线索（被 stderr 收集，不外泄给用户）。
  // 编码不用 --compressed 的自动协商，而是明确只接受 gzip：协商会让服务端按本机 curl 声明的
  // 能力回 br / zstd，解不开时 curl 非零退出且正文为空，目录拉取直接失败；而 gzip 的解码器
  // 每个 curl 都有，对 JSON 的压缩率也够。
  const gzip = ['-H', 'Accept-Encoding: gzip', '--compressed']
  const attempt = (compressed: boolean, extra: string[]): string[] => [
    '-sS', ...(compressed ? gzip : []), ...extra,
    '--max-time', String(Math.max(1, Math.round(timeoutMs / 1000))), url,
  ]
  const run = (compressed: boolean, extra: string[] = []): Promise<CurlRun> =>
    curlWithTlsFallback(attempt(compressed, extra), proxyEnv(proxy), timeoutMs)
  return run(true).then(async (first) => {
    // 本机 curl 未编入 zlib 时不认识 --compressed（参数解析阶段就退出码 2，见
    // curlCompressedUnsupported）：整组去掉压缩协商重跑。只删 --compressed 而保留
    // Accept-Encoding 会让服务端回 gzip 二进制，curl 不解压 → JSON 照样解析失败。
    const compressed = !curlCompressedUnsupported(first.code, first.stderr)
    const primary = compressed ? first : await run(false)
    // 仍失败（连接被重置 / HTTP/2 流异常）时退到 HTTP/1.1 再试一次：
    // Windows 自带 curl 与大响应 + HTTP/2 的组合偶发流级失败，换协议版本代价最小；
    // 沿用已经验证可用的压缩模式，只在真失败时才多一次请求。
    let r = primary
    if (primary.code !== 0) {
      const retry = await run(compressed, ['--http1.1'])
      // 极老的 curl 不认识 --http1.1：保留首轮的真实失败线索，不拿这个不相干的参数错误顶替
      if (!curlOptionUnsupported(retry.code, retry.stderr, '--http1.1')) r = retry
    }
    const failed = r.code !== 0 || r.stdout === ''
    return {
      ok: !failed,
      body: r.stdout,
      reason: failed && tlsRevocationBlocked(r.stderr) ? 'tlsRevocation' : null,
      // 只留退出码与 stderr 末行：正文不进错误详情，且要够短才能在界面上完整显示
      detail: failed ? `curl exit ${r.code ?? 'null'}: ${r.stderr.trim().split('\n').slice(-1)[0] ?? ''}`.slice(0, 300) : null,
    }
  })
}
