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

/**
 * 上界表达式，两段式按 npm 的展开规则补齐。
 *
 * `<0.3` 不是 `<0.3.0`：semver 把它展开成 `<0.3.0-0`，也就是连 0.3 线的 prerelease
 * 一起排除（`0.3.0-rc.4` 在 `<0.3` 之外，却满足 `<0.3.0`）。`<=X.Y` 同理展开成
 * `<X.(Y+1).0-0`。两段式在真实声明里很常见（88 个版本行），按三段式硬解析会让它们
 * 整条落在上界之外却判成「无上界」。
 */
function ceilingOf(match: RegExpExecArray): { triple: [number, number, number]; pre: string | null; inclusive: boolean } {
  const inclusive = match[1] === '='
  const [major, minor, patch] = [Number(match[2]), match[3] === undefined ? null : Number(match[3]), match[4] === undefined ? null : Number(match[4])]
  const pre = match[5] ?? null
  if (patch !== null) return { triple: [major, minor ?? 0, patch], pre, inclusive }
  if (inclusive) {
    return minor === null
      ? { triple: [major + 1, 0, 0], pre: '0', inclusive: false }
      : { triple: [major, minor + 1, 0], pre: '0', inclusive: false }
  }
  return { triple: [major, minor ?? 0, 0], pre: '0', inclusive: false }
}

function shapeOf(range: string): RangeShape {
  const ceilingMatch = /<\s*(=?)\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/.exec(range)
  const trimmed = range.trim()
  // npm 允许带 `=` 前缀的精确版本（`=0.1.7-rc.1`），枚举分支里很常见；
  // 不认它的话，那一支既没有下限失败也没有上界判定，整支被当成「接受」。
  const exactMatch = /^=?(?:v)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(trimmed)
  const exact = exactMatch === null ? null : exactMatch[1]!

  // `^` / `~` 的上界是隐式的，现有实现只取第一个三段版本当下限，等于把它当成「无上界」。
  // caret：`^0.2.2` → <0.3.0（0.x 只放行同 minor）；`^1.2.3` → <2.0.0。
  // tilde：`~0.2.3` → <0.3.0。这条同样会让「宿主比下限高」的插件被判成版本够高。
  let implicit: { triple: [number, number, number]; pre: string | null; inclusive: boolean } | null = null
  if (ceilingMatch === null) {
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
    ceiling: ceilingMatch !== null ? ceilingOf(ceilingMatch) : implicit,
    exact,
  }
}

/**
 * range 里真正的下限（`>=` / `>` / `^` / `~` / 裸版本）。
 *
 * 不能用「第一个三段版本」当阈值：`<0.2.4` 这种只写上界的声明，第一个三段版本是
 * **上界**。拿它当下限，宿主 `0.2.2-rc.5`（本来就在 `<0.2.4` 范围内）会被判成
 * 「低于下限、请升级 DSH」—— 结论方向反了，升级只会让它更远。
 */
function lowerBoundOf(branch: string): { text: string, strict: boolean, triple: [number, number, number], pre: string | null } | null {
  let best: { text: string, strict: boolean, triple: [number, number, number], pre: string | null } | null = null
  for (const token of branch.trim().split(/\s+/)) {
    if (token === '') continue
    // 上界/排除式不是下限
    if (token.startsWith('<')) continue
    const match = /^(?:\^|~|>=|>|=)?\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$/.exec(token)
    if (match === null) continue
    // 两段式下限按 npm 补齐：`>=0.2` 即 `>=0.2.0`
    const parsed = parseVersion(`${match[1]}.${match[2] ?? '0'}.${match[3] ?? '0'}${match[4] === undefined ? '' : '-' + match[4]}`)
    if (parsed === null) continue
    // 同一分支写多个下限时，真正生效的是最大的那个
    const strict = token.startsWith('>') && !token.startsWith('>=')
    if (best === null || compareVersion(parsed.triple, parsed.pre, best.triple, best.pre) > 0) {
      best = { text: token, strict, triple: parsed.triple, pre: parsed.pre }
    }
  }
  return best
}

/** 一个分支被排除的方向：低于下限（升级可解）还是被上界/精确版本挡在外面（升级无解）。 */
interface Exclusion {
  kind: 'floor' | 'ceiling'
  detail: string
}

function wildcardFloor(branch: string): [number, number | null] | null {
  const match = /^v?(\d+)(?:\.(\d+))?\.[xX*]$/.exec(branch.trim())
  return match === null ? null : [Number(match[1]), match[2] === undefined ? null : Number(match[2])]
}

/** 宿主是否被 range 的上界或精确版本排除；返回说明片段，没被排除返回 null。 */
function ceilingVerdictOf(range: string, current: string): string | null {
  const currentParsed = parseVersion(current)
  if (currentParsed === null) return null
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

/**
 * 单个分支的判定：先看下限，再看上界与精确版本。
 *
 * 下限比较必须带 prerelease（`0.3.0-rc.1` 低于 `0.3.0-rc.3`，也低于 `0.3.0`），
 * 否则 0.3.0 的 rc 系列（作者最常用的声明形态）拿不到解释。
 */
function branchVerdict(branch: string, current: string): Exclusion | null {
  const currentParsed = parseVersion(current)
  if (currentParsed === null) return null
  // 按宿主包含预发布版本的规则展开通配区间。
  const wildcard = wildcardFloor(branch)
  if (wildcard !== null) {
    const [major, minor] = wildcard
    branch = minor === null
      ? `>=${major}.0.0-0 <${major + 1}.0.0-0`
      : `>=${major}.${minor}.0-0 <${major}.${minor + 1}.0-0`
  }
  // 比较符与版本之间允许空格。连字符区间的右端是闭上界。
  branch = branch.trim().replace(/^(\S+)\s+-\s+(\S+)$/, '>=$1 <=$2').replace(/([<>]=?|[=^~])\s+/g, '$1')
  const bound = lowerBoundOf(branch)
  if (bound !== null) {
    // `>x` 与 `>=x` 的区别只在「宿主正好等于 x」这一格：严格式把它也算作低于下限。
    const cmp = compareVersion(currentParsed.triple, currentParsed.pre, bound.triple, bound.pre)
    if (cmp < 0 || (bound.strict && cmp === 0)) {
      return { kind: 'floor', detail: `the declared range starts at ${bound.text}, above this host` }
    }
  }
  const ceiling = ceilingVerdictOf(branch, current)
  return ceiling === null ? null : { kind: 'ceiling', detail: ceiling }
}

/**
 * 整段声明的判定，`||` 按析取处理。
 *
 * 逐分支判定是必须的：`||` 里只要有一个分支接受宿主就装得上，报任何一侧都会把
 * 能装的插件挡在门外；反过来，只有一个分支都不接受才算排除。判不出来（分支里
 * 有解析不出的版本）同样保持静默 —— 与运行时「装得上却被挡」相比，漏一个提示代价更小。
 */
function rangeVerdict(range: string, current: string): Exclusion | null {
  if (!range.includes('||')) return branchVerdict(range, current)
  const branches = range.split('||').map(branch => branch.trim())
  if (branches.includes('')) return null
  const verdicts = branches.map(branch => branchVerdict(branch, current))
  if (verdicts.some(verdict => verdict === null)) return null
  return verdicts.find(verdict => verdict?.kind === 'floor') ?? verdicts[0] ?? null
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
    // 通配写法（`0.2.x` / `0.2.*`）按 npm 展开成 `0.2.0` 参与比较：否则它解析不出三段，
    // 整条声明被跳过，`dshTooOldMarker` 连分支判定都走不到，运行时拒了也没有解释。
    let triple = versionTriple(range)
    if (triple === null) {
      for (const branch of range.split('||')) {
        const wildcard = wildcardFloor(branch)
        if (wildcard === null) continue
        const candidate: [number, number, number] = [wildcard[0], wildcard[1] ?? 0, 0]
        if (triple === null || compareTriple(candidate, triple) < 0) triple = candidate
      }
    }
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
  if (parseVersion(current) === null) return null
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
  if (floor === null) return null

  // 一个判定：`||` 逐分支取析取，单分支就是它自己。方向决定提示怎么说 ——
  // 被下限挡在外面时升级可解，被上界/精确版本挡在外面时升级帮不上忙。
  const verdict = rangeVerdict(floor, current)
  if (verdict === null) return null
  const head = `[dsh-too-old] ${name} requires DSH >= ${floor} (declared in engines / peerDependencies), but this host runs ${current} — ${verdict.detail}. `
  return head + (verdict.kind === 'ceiling'
    ? 'Upgrading DSH will not help; the plugin has not declared support for this release yet'
    : 'upgrade DSH before installing')
}
