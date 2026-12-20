import type { EnvInfo, Translate } from '../types.ts'
import { PLUGIN_VERSION } from './constants.ts'
import { classifyFailure, coreErrorCode, silentExitCodeOf } from './failures.ts'
import type { FailureAction } from './failures.ts'

export function aiDiagnosticPrompt(t: Translate, options: {
  action: FailureAction
  repo?: string | null
  message: string
  env: EnvInfo | null
  command?: string
  attempts?: string[]
}): string {
  const { action, repo, message, env, command, attempts } = options
  const kind = classifyFailure(message)
  const errorCode = coreErrorCode(message)
  const exitCode = silentExitCodeOf(message) ?? /^\[exit (\d+)\]/m.exec(message)?.[1]
  // Copy only structured facts. Raw installer output and command arguments can contain secrets.
  const safeCommand = [...(attempts ?? []), command].reverse().find(value =>
    value !== undefined && /^dsh plugin --profile (?:web|desktop(?:-\d+)?) (?:add|remove) (?:@[\w.-]+\/)?[\w.-]+(?:@[\w.+-]+)?$/.test(value))
  const context = [
    repo && /^(?:@[\w.-]+\/|[\w.-]+\/)?[\w.-]+$/.test(repo) ? `Plugin: ${repo}` : '',
    `Operation: ${action}`,
    `Diagnosis: ${t(`failKind_${kind}`, { version: '' })}`,
    errorCode ? `Error code: ${errorCode}` : '',
    exitCode ? `Process exit code: ${exitCode}` : '',
    safeCommand ? `Command: ${safeCommand}` : '',
    `Plugin Hub: ${PLUGIN_VERSION}`,
  ]
  if (env) {
    for (const [label, value] of [
      ['DSH', env.dshVersion], ['Node', env.nodeVersion], ['npm', env.npmVersion], ['pnpm', env.pnpmVersion],
      ['OS', env.platform], ['Architecture', env.arch], ['OS release', env.release],
    ]) {
      if (value && /^[\w.+-]{1,40}$/.test(value)) context.push(`${label}: ${value}`)
    }
  }
  return [t('aiDiagnosticsPrompt'), '', ...context.filter(Boolean)].join('\n')
}
