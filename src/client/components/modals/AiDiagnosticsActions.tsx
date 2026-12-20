import { createElement as h, useEffect, useRef, useState } from 'react'
import type { FocusEvent } from 'react'
import type { Translate } from '../../types.ts'
import type { HostAiDiagnostics } from '../../logic/host-ai-diagnostics.ts'
import styles from '../../styles/Modal.module.css'

export function AiDiagnosticsActions({ t, prompt, hostAi, log, onCopy, onAiDraftOpened }: {
  t: Translate
  prompt: () => string
  hostAi?: HostAiDiagnostics
  onAiDraftOpened?: () => void
  log: () => string
  onCopy: (text: string) => Promise<boolean>
}) {
  const [available, setAvailable] = useState(false)
  const [opening, setOpening] = useState(false)
  const [failed, setFailed] = useState(false)
  const openingRef = useRef(false)
  const [manualCopy, setManualCopy] = useState<string | null>(null)

  useEffect(() => {
    setAvailable(false)
    if (!hostAi) return
    let revision = 0
    const check = () => {
      const current = ++revision
      setAvailable(false)
      if (!hostAi.connected()) return
      void hostAi.available().then(ready => {
        if (current === revision) setAvailable(ready)
      })
    }
    const unsubscribe = hostAi.subscribe(check)
    check()
    return () => { revision++; unsubscribe() }
  }, [hostAi])

  return h('div', { className: styles.aiDiagnosticsActions }, [
    available && hostAi?.connected() ? h('button', {
      key: 'open',
      type: 'button',
      className: styles.restartNow,
      title: t('aiDiagnosticsReview'),
      disabled: opening,
      onClick: async () => {
        if (openingRef.current) return
        openingRef.current = true
        setOpening(true)
        setFailed(false)
        try {
          const opened = await hostAi.openDraft(prompt())
          if (opened) onAiDraftOpened?.()
          else {
            setAvailable(false)
            setFailed(true)
          }
        } catch {
          setAvailable(false)
          setFailed(true)
        } finally {
          openingRef.current = false
          setOpening(false)
        }
      },
    }, t(opening ? 'aiDiagnosticsOpening' : 'aiDiagnosticsOpen')) : null,
    h('button', {
      key: 'copy',
      type: 'button',
      className: available ? styles.restartLater : styles.restartNow,
      onClick: async () => {
        const text = log()
        setManualCopy(await onCopy(text) ? null : text)
      },
    }, t('aiDiagnosticsCopy')),
    manualCopy !== null ? h('textarea', {
      key: 'manualCopy',
      className: styles.aiDiagnosticsManualCopy,
      'aria-label': t('aiDiagnosticsManualCopy'),
      readOnly: true,
      rows: 4,
      value: manualCopy,
      onFocus: (event: FocusEvent<HTMLTextAreaElement>) => event.currentTarget.select(),
    }) : null,
    failed ? h('div', { key: 'error', role: 'status', className: styles.failPrepareHint }, t('aiDiagnosticsUnavailable')) : null,
  ])
}
