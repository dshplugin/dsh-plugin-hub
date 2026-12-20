export interface HostAiServices {
  connection: {
    isLoopback: boolean
    state: {
      getSnapshot(): string | undefined
      subscribe(listener: () => void): () => void
    }
  }
  remote: {
    models: {
      catalog(): Promise<{ ok: false } | {
        ok: true
        value: {
          default: { provider: string; model: string }
          groups: readonly { id: string; models: readonly { id: string }[] }[]
        }
      }>
    }
  }
  workspaces: {
    list: {
      getSnapshot(): { items: readonly { workspaceId: string }[] }
      subscribe(listener: () => void): () => void
    }
  }
  sessions: {
    create(options: { workspaceId: string }): Promise<string>
    retain(id: string, options: { source: 'controllerOperation'; connection: false }): {
      binding: { ctx: unknown }
      release(): void
    }
  }
  uiWorkspace: { openSession(id: string): void }
  conversation: { input: { for(ctx: unknown): { setDraft(text: string): void } } }
}

export function createHostAiDiagnostics({ connection, remote, workspaces, sessions, uiWorkspace, conversation }: HostAiServices) {
  const workspaceId = () => workspaces.list.getSnapshot().items[0]?.workspaceId
  const connected = () => workspaceId() !== undefined && connection.isLoopback && connection.state.getSnapshot() === 'connected'
  let checking: Promise<boolean> | undefined
  let opening = false

  async function available(): Promise<boolean> {
    if (!connected()) return false
    // All failure surfaces share the read-only probe. Diagnostics never go into this request.
    if (checking) return checking
    const probe = (async () => {
      let connectionChanged = false
      const unsubscribe = connection.state.subscribe(() => {
        connectionChanged = true
        checking = undefined
      })
      try {
        const result = await remote.models.catalog()
        if (connectionChanged || !connected() || !result.ok) return false
        const model = result.value.default
        return result.value.groups.some(group =>
          group.id === model.provider && group.models.some(item => item.id === model.model))
      } catch {
        return false
      } finally {
        unsubscribe()
      }
    })().finally(() => {
      if (checking === probe) checking = undefined
    })
    checking = probe
    return probe
  }

  return {
    connected,
    subscribe(listener: () => void) {
      const unsubscribeConnection = connection.state.subscribe(listener)
      const unsubscribeWorkspaces = workspaces.list.subscribe(listener)
      return () => { unsubscribeConnection(); unsubscribeWorkspaces() }
    },
    available,
    async openDraft(prompt: string): Promise<boolean> {
      if (opening) return false
      opening = true
      try {
        if (!await available()) return false
        const workspace = workspaceId()
        if (!workspace) return false
        const id = await sessions.create({ workspaceId: workspace })
        if (!connected()) return false
        const ref = sessions.retain(id, { source: 'controllerOperation', connection: false })
        try {
          conversation.input.for(ref.binding.ctx).setDraft(prompt)
          uiWorkspace.openSession(id)
          return true
        } finally {
          ref.release()
        }
      } finally {
        opening = false
      }
    },
  }
}

export type HostAiDiagnostics = ReturnType<typeof createHostAiDiagnostics>
