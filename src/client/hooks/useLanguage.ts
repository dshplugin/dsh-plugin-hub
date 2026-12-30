/**
 * DSH Plugin Hub — the community plugin marketplace for DeepSeek Harness.
 * Website: https://dsh-plugin.org
 * GitHub: https://github.com/dshplugin/dsh-plugin-hub
 *
 * 板块的语言状态：Hub 默认跟随宿主（系统）locale，但头部语言开关只在 Hub 面板内切换，
 * 绝不写回宿主 locale（#1354：此前直接调用 locale.setLocale 会连带改掉整个 Harness）。
 * 对外暴露本地化字典查询 `t()`、zh/en 语言标记与 /zh/ URL 路径前缀。
 */
import { useEffect, useState } from 'react'
import type { LocaleId, SectionProps } from '../types.ts'
import { en, zh } from '../locales.ts'
import { langPathOf } from '../logic/urls.ts'
import { createHubLanguageState, dictKeyOf } from '../logic/locale-key.ts'

/** 本插件自带的字典，按语言标记索引。 */
const DICTS: Record<LocaleId, Record<string, string>> = { en, zh }

export function useLanguage(locale: SectionProps['locale']) {
  // Hub 自己的语言选择：null = 跟随宿主；用户在 Hub 点过开关后就固定为 Hub 内选择。
  // 这个对象只读取宿主 locale 快照，不接收 setLocale —— 从类型上保证切换不会写宿主。
  const [hubLanguage] = useState(() => createHubLanguageState(locale))
  // 宿主语言变化时重渲染：未手动选择过时 Hub 继续跟随，已选择时保持 Hub 自己的语言。
  const [, setRev] = useState(0)
  useEffect(() => locale.subscribe(() => setRev((r) => r + 1)), [locale])
  const lang: LocaleId = hubLanguage.current()
  // 只有本插件自带字典的语言能取到文案：宿主跑在日语、德语等没有字典的语言时
  // 一律回退英文 —— 回退到 zh 会让所有非中文用户看到中文界面。
  const langKey: LocaleId = dictKeyOf(lang)
  // dsh-plugin.org 的 zh 页面挂在 /zh/ 前缀下，en 在根路径。
  const langPath = langPathOf(lang)

  // 基于本地字典自建翻译函数（settings.section 的导航 label 仍在 apply 里用宿主 t()，
  // 它属于宿主设置弹窗的一部分，不随 Hub 内语言开关变化）。
  const dict: Record<string, string> = DICTS[langKey]
  const t = (key: string, params?: Record<string, string | number>): string => {
    const raw = dict[key] ?? key
    return params ? raw.replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? '')) : raw
  }

  return {
    lang,
    langKey,
    langPath,
    t,
    // 只切换 Hub 自己的界面语言；setRev 让组件用新的 Hub 语言重渲染。
    toggleLang: () => {
      hubLanguage.toggle()
      setRev((r) => r + 1)
    },
  }
}
