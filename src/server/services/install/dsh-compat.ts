/**
 * DSH Plugin Hub — the community plugin marketplace for DeepSeek Harness.
 * Website: https://dsh-plugin.org
 * GitHub: https://github.com/dshplugin/dsh-plugin-hub
 *
 * 插件声明的 DSH 兼容范围不含当前宿主时的判定：安装失败后读一次 npm 元数据，取
 * peerDependencies（@deepseek-ai/dsh-*）与 engines.dsh 声明的最低版本里最高的那个，
 * 与宿主版本比较；宿主低于下限，或高于上界 / 不匹配精确版本，都产出 [dsh-too-old] 标记，
 * 由前端给出对应方向的提示（太旧 → 升级 DSH；太新 / 不匹配 → 等插件适配），
 * 不再把这类失败归成「未分类」丢给用户或插件作者。
 *
 * 只在失败路径调用：peer 不满足本身通常只是警告，成功安装时不该出现这个提示；
 * 任何网络/解析异常都悄悄返回 null，不改变原有失败处理。
 */
import { hostDshVersion } from '../host-version.ts'

/** 从安装目标里取 npm 包名：`@scope/pkg@1.2.3` → `@scope/pkg`。
 *  git / URL / 本地路径等非 npm 目标返回 null。 */
export function npmNameOf(target: string): string | null {
  const raw = target.trim()
  if (raw === '') return null
  if (/^(?:github:|git\+|https?:|file:|link:|\.{0,2}[\\/])/i.test(raw)) return null
  // owner/repo（非 scope）：git 目标的另一种写法，不是包名
  if (!raw.startsWith('@') && /^[^\s@]+\/[^\s]+$/.test(raw)) return null
  const at = raw.lastIndexOf('@')
  const name = at > 0 ? raw.slice(0, at) : raw
  return /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(name) ? name : null
}

/** `0.2.1-rc.1` / `^0.2.1` / `>=0.2.0 <0.3.0` → [0,2,1]；解析不出返回 null。
 *  只取版本三段：DSH 的 prerelease 序号（rc.1）不参与「太低」判断，避免比较误差。 */
export function versionTriple(raw: string): [number, number, number] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(raw)
  return m === null ? null : [Number(m[1]), Number(m[2]), Number(m[3])]
}

function compareTriple(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!
  }
  return 0
}

/**
 * 版本比较，含 prerelease：三段相等时，带 prerelease 的一方更小（`0.3.0-rc.3` < `0.3.0`），
 * 两边都带时按 semver 的标识符规则比（数字 < 字母，`0` < `rc`，数字按数值）。
 *
 * 这里必须比 prerelease，否则 `<0.3.0` 与 `<0.3.0-0` 会被当成同一个上界 —— 实测里两者
 * 差别是整个 `0.3.0-rc.*` 系列：`~` 前者全部放行，后者从 `rc.1` 起就拒。
 */
export function compareVersion(a: [number, number, number], aPre: string | null, b: [number, number, number], bPre: string | null): number {
  const triple = compareTriple(a, b)
  if (triple !== 0) return triple
  if (aPre === null && bPre === null) return 0
  if (aPre === null) return 1
  if (bPre === null) return -1
  const as = aPre.split('.')
  const bs = bPre.split('.')
  for (let i = 0; i < Math.max(as.length, bs.length); i++) {
    const x = as[i]
    const y = bs[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn) {
      const d = Number(x) - Number(y)
      if (d !== 0) return d
      continue
    }
    if (xn !== yn) return xn ? -1 : 1
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

/** 解析三段版本与可选 prerelease：`0.3.0-rc.3` → [[0,3,0], 'rc.3']。 */
function parseVersion(raw: string): { triple: [number, number, number]; pre: string | null } | null {
  const m = /(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(raw)
  if (m === null) return null
  return { triple: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? null }
}

/**
 * range 里看不见的两种形状：上界与精确版本。
 *
 * 现有实现只取第一个三段版本当下限（`>= floor` 就放行），于是「宿主比下限高」被判成
 * 「版本够高」。可 range 还有另一半：`<X.Y.Z` 的上界、以及 `0.3.0-rc.1` 这种精确版本。
 * 这两种决定的是另一个方向的失败 —— 宿主太新或不匹配，运行时会拒，而预检静默。
 */
interface RangeShape {
  /** `<X.Y.Z` / `<=X.Y.Z` 的上界 */
  ceiling: { triple: [number, number, number]; pre: string | null; inclusive: boolean } | null
  /** 整段就是一个版本、没有运算符 */
  exact: string | null
}

function shapeOf(range: string): RangeShape {
  const ceilingMatch = /<\s*(=?)\s*(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(range)
  const parsed = ceilingMatch === null ? null : parseVersion(ceilingMatch[2]!)
  const trimmed = range.trim()
  const exact = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(trimmed) ? trimmed : null

  // `^` / `~` 的上界是隐式的，现有实现只取第一个三段版本当下限，等于把它当成「无上界」。
  // caret：`^0.2.2` → <0.3.0（0.x 只放行同 minor）；`^1.2.3` → <2.0.0。
  // tilde：`~0.2.3` → <0.3.0。这条同样会让「宿主比下限高」的插件被判成版本够高。
  let implicit: { triple: [number, number, number]; pre: string | null; inclusive: boolean } | null = null
  if (parsed === null) {
    const caret = /\^\s*(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?/.exec(range)
    const tilde = /~\s*(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?/.exec(range)
    // semver 把 `^` / `~` 展开成带 `-0` 的上界：`^0.2.2` → `>=0.2.2 <0.3.0-0`，
    // `~1.2.3` → `>=1.2.3 <1.3.0-0`，`^0.0.3` → `<0.0.4-0`。那个 `-0` 不是装饰：
    // 它让 `0.3.0-rc.3` 落在界外，而显式写的 `<0.3.0` 会放行它。两者不能混为一谈。
    if (caret !== null) {
      const [major, minor, patch] = [Number(caret[1]), Number(caret[2]), Number(caret[3])]
      implicit = {
        triple: major > 0 ? [major + 1, 0, 0] : minor > 0 ? [0, minor + 1, 0] : [0, 0, patch + 1],
        pre: '0',
        inclusive: false,
      }
    } else if (tilde !== null) {
      implicit = { triple: [Number(tilde[1]), Number(tilde[2]) + 1, 0], pre: '0', inclusive: false }
    }
  }

  return {
    ceiling: parsed !== null
      ? { triple: parsed.triple, pre: parsed.pre, inclusive: ceilingMatch![1] === '=' }
      : implicit,
    exact,
  }
}

/**
 * 单个分支（不含 `||`）是否排除当前宿主；`null` = 不排除或判不出来。
 *
 * 上下界都要看：下限用 `dshFloorOf` 拿到的那段原始声明（它保留 prerelease，
 * 所以 `>=0.3.0-rc.3` 与 `>=0.3.0` 不会混为一谈），上界与精确版本走 `shapeOf`。
 */
function branchVerdict(branch: string, current: string): string | null {
  const currentParsed = parseVersion(current)
  if (currentParsed === null) return null
  const floor = dshFloorOf({ engines: { dsh: branch } })
  if (floor !== null) {
    const floorParsed = parseVersion(floor)
    if (floorParsed === null) return null
    // `>` 与 `>=` 在这里不区分：按 `>=` 判只会更宽松，不会多报。
    if (compareVersion(currentParsed.triple, currentParsed.pre, floorParsed.triple, floorParsed.pre) < 0) {
      return `the declared range starts at ${floor}, above this host`
    }
  }
  return ceilingVerdict(branch, current)
}

/** 宿主是否被 range 的上界或精确版本排除；返回说明片段，没被排除返回 null。 */
function ceilingVerdict(range: string, current: string): string | null {
  const currentParsed = parseVersion(current)
  if (currentParsed === null) return null
  // 多分支（`a || b`）：`||` 是析取，宿主要被排除必须**每一个**分支都排除它。
  // 早先这里整段跳过，理由是 `dshFloorOf` 取的是各分支 floor 的最大值、和上界不同源；
  // 但那样 `>=0.2.0 <0.3.0 || >=0.3.0-0 <0.4.0-0` 在 0.4.0 上会被判成兼容。
  // 现在逐个分支判，只要有一个分支同时满足下限与上界就保持静默；有分支判不出来也保持静默。
  if (range.includes('||')) {
    const branches = range.split('||').map(branch => branch.trim()).filter(branch => branch !== '')
    if (branches.length === 0) return null
    const verdicts = branches.map(branch => branchVerdict(branch, current))
    // 有一个分支接受，或有一个分支无从判断 → 不报（装得上却被挡，比漏一个提示糟得多）
    if (verdicts.some(verdict => verdict === null)) return null
    return verdicts[0] ?? null
  }
  const shape = shapeOf(range)
  if (shape.exact !== null) {
    const exactParsed = parseVersion(shape.exact)
    if (exactParsed === null) return null
    const same = compareVersion(currentParsed.triple, currentParsed.pre, exactParsed.triple, exactParsed.pre) === 0
    return same ? null : `the declared range names one exact version (${shape.exact}), and this host is not it`
  }
  if (shape.ceiling !== null) {
    const cmp = compareVersion(currentParsed.triple, currentParsed.pre, shape.ceiling.triple, shape.ceiling.pre)
    const outside = shape.ceiling.inclusive ? cmp > 0 : cmp >= 0
    if (outside) {
      return `the declared range has an upper bound (${shape.ceiling.inclusive ? '<=' : '<'} ${(shape.ceiling.triple.join('.') + (shape.ceiling.pre === null ? '' : '-' + shape.ceiling.pre))}) that excludes this host`
    }
  }
  return null
}

/** 插件声明的最低 DSH 版本：engines.dsh 与 peerDependencies 里 @deepseek-ai/dsh-* 的下限取最大。
 *  返回原始声明文本（如 `^0.2.1-rc.1`）供提示直接展示；没有声明返回 null。 */
export function dshFloorOf(manifest: unknown): string | null {
  const m = manifest as { engines?: Record<string, unknown>; peerDependencies?: Record<string, unknown> } | null
  const ranges: string[] = []
  const engineDsh = m?.engines?.dsh
  if (typeof engineDsh === 'string') ranges.push(engineDsh)
  for (const [name, range] of Object.entries(m?.peerDependencies ?? {})) {
    if (/^@deepseek-ai\/dsh(?:-|$)/.test(name) && typeof range === 'string') ranges.push(range)
  }
  let floor: string | null = null
  let floorTriple: [number, number, number] | null = null
  for (const range of ranges) {
    const triple = versionTriple(range)
    if (triple === null) continue
    if (floorTriple === null || compareTriple(triple, floorTriple) > 0) {
      floor = range
      floorTriple = triple
    }
  }
  return floor
}

/**
 * 产出「插件与当前 DSH 版本不兼容」标记行；没有声明、读不到元数据、宿主版本未知或范围内时返回 null。
 * 用版本级 manifest（`/<pkg>/latest`）：packument 的精简形态不带 peerDependencies。
 */
export async function dshTooOldMarker(
  target: string,
  opts: { currentVersion?: string | null; fetchImpl?: typeof fetch; timeoutMs?: number; registry?: string } = {},
): Promise<string | null> {
  const name = npmNameOf(target)
  if (name === null) return null
  const current = opts.currentVersion ?? hostDshVersion()
  if (current === null) return null
  const currentTriple = versionTriple(current)
  if (currentTriple === null) return null
  const base = (opts.registry ?? 'https://registry.npmjs.org').replace(/\/+$/, '')
  // scope 包的路径要编码：`@scope/name` → `%40scope%2Fname`
  const url = `${base}/${name.replace('@', '%40').replace('/', '%2F')}/latest`
  let manifest: unknown
  try {
    const res = await (opts.fetchImpl ?? fetch)(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 4000),
    })
    if (!res.ok) return null
    manifest = await res.json()
  } catch {
    return null
  }
  const floor = dshFloorOf(manifest)
  const floorTriple = floor === null ? null : versionTriple(floor)
  if (floor === null || floorTriple === null) return null

  // 先看宿主是否被上界/精确版本排除：这种情况「升级 DSH」帮不上忙，提示必须说清。
  const ceiling = ceilingVerdict(floor, current)
  if (ceiling !== null) {
    return `[dsh-too-old] ${name} requires DSH >= ${floor} (declared in engines / peerDependencies), but this host runs ${current} — ${ceiling}. Upgrading DSH will not help; the plugin has not declared support for this release yet`
  }

  if (compareTriple(currentTriple, floorTriple) >= 0) return null
  return `[dsh-too-old] ${name} requires DSH >= ${floor} (declared in engines / peerDependencies), but this host runs ${current} — upgrade DSH before installing`
}
