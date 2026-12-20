import assert from 'node:assert/strict'
import { test } from 'node:test'
import { aiDiagnosticPrompt } from '../src/client/logic/ai-diagnostics.ts'

test('AI diagnostic draft keeps actionable facts without forwarding raw logs or private paths', () => {
  const prompt = aiDiagnosticPrompt(key => key, {
    action: 'update',
    repo: 'owner/plugin',
    command: 'dsh plugin --profile web add plugin@latest',
    message: [
      '[exit 5] (no output captured)',
      '[no-output] the update command exited with code 5 and printed nothing but its wrapper line',
      'private-note /Users/alice/.dsh authorization: Bearer internal-value',
    ].join('\n'),
    env: null,
  })
  assert.match(prompt, /Plugin: owner\/plugin/)
  assert.match(prompt, /Process exit code: 5/)
  assert.match(prompt, /Command: dsh plugin --profile web add plugin@latest/)
  assert.doesNotMatch(prompt, /private-note|\/Users\/alice|internal-value/)
})

test('AI diagnostic draft skips unsafe command arguments', () => {
  const prompt = aiDiagnosticPrompt(key => key, {
    action: 'install',
    command: 'dsh plugin --profile web add https://user:secret@example.test/plugin',
    message: 'ERR_PNPM_FETCH_404',
    env: null,
  })
  assert.match(prompt, /Error code: ERR_PNPM_FETCH_404/)
  assert.doesNotMatch(prompt, /Command:|secret|example\.test/)
})
