import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHostAiDiagnostics } from '../src/client/logic/host-ai-diagnostics.ts'
import type { HostAiServices } from '../src/client/logic/host-ai-diagnostics.ts'

function fixture({ local = true, online = true, hasModel = true, hasWorkspace = true } = {}) {
  const calls: string[] = []
  const services: HostAiServices = {
    connection: {
      isLoopback: local,
      state: { getSnapshot: () => online ? 'connected' : 'disconnected', subscribe: () => () => {} },
    },
    remote: { models: { catalog: async () => {
      calls.push('catalog')
      return {
        ok: true,
        value: {
          default: { provider: 'provider', model: 'default' },
          groups: [{ id: 'provider', models: [{ id: hasModel ? 'default' : 'other' }] }],
        },
      }
    } } },
    workspaces: { list: {
      getSnapshot: () => ({ items: hasWorkspace ? [{ workspaceId: 'test-workspace' }] : [] }),
      subscribe: () => () => {},
    } },
    sessions: {
      create: async ({ workspaceId }) => { calls.push('create:' + workspaceId); return 'new-session' },
      retain: id => {
        calls.push('retain:' + id)
        return { binding: { ctx: id }, release: () => { calls.push('release') } }
      },
    },
    conversation: { input: { for: ctx => ({ setDraft: draft => { calls.push(`draft:${ctx}:${draft}`) } }) } },
    uiWorkspace: { openSession: id => { calls.push('open:' + id) } },
  }
  return { services, calls }
}

test('AI availability never passes a prompt, creates a session, or sends a message', async () => {
  const { services, calls } = fixture()
  const ai = createHostAiDiagnostics(services)
  assert.equal(await ai.available(), true)
  assert.deepEqual(calls, ['catalog'])
  assert.equal(await ai.openDraft('diagnose'), true)
  assert.deepEqual(calls, ['catalog', 'catalog', 'create:test-workspace', 'retain:new-session', 'draft:new-session:diagnose', 'open:new-session', 'release'])
})

test('only local, connected Hosts with a routable default model enable AI diagnostics', async () => {
  for (const options of [{ local: false }, { online: false }, { hasModel: false }, { hasWorkspace: false }]) {
    const { services, calls } = fixture(options)
    const ai = createHostAiDiagnostics(services)
    assert.equal(await ai.available(), false)
    assert.equal(await ai.openDraft('diagnose'), false)
    assert.deepEqual(calls, options.hasModel === false ? ['catalog', 'catalog'] : [])
  }
})

test('failed draft preparation releases the new binding and does not navigate', async () => {
  const { services, calls } = fixture()
  services.conversation.input.for = () => ({ setDraft: () => { throw new Error('composer unavailable') } })
  const ai = createHostAiDiagnostics(services)
  await assert.rejects(ai.openDraft('diagnose'), /composer unavailable/)
  assert.deepEqual(calls, ['catalog', 'create:test-workspace', 'retain:new-session', 'release'])
})

test('a catalog result from a disconnected Host does not enable AI', async () => {
  const { services, calls } = fixture()
  const listeners = new Set<() => void>()
  let online = true
  services.connection.state = {
    getSnapshot: () => online ? 'connected' : 'disconnected',
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  const catalog = services.remote.models.catalog
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  services.remote.models.catalog = async () => {
    await pending
    return catalog()
  }
  const ai = createHostAiDiagnostics(services)
  const availability = ai.available()
  online = false
  for (const listener of listeners) listener()
  finish()
  assert.equal(await availability, false)
  assert.equal(await ai.openDraft('diagnose'), false)
  assert.deepEqual(calls, ['catalog'])
  assert.equal(listeners.size, 0)
})
