/** The browser half's adapter over the host configuration form and status route. */

import type { ModelCatalog } from '../model-catalog'

/** What the page renders from one configuration snapshot. */
export interface SettingsView {
  readonly status: 'loading' | 'ready' | 'unavailable'
  readonly values: Readonly<Record<string, any>> | undefined
  readonly writable: boolean
  readonly revision: number | undefined
}

/** One live connection fact, as the host reports it. */
export interface StatusView {
  readonly transport: 'forward-ws' | 'reverse-ws'
  readonly state: 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed'
  readonly connectedAt: number | undefined
  readonly lastError: { readonly message: string; readonly at: number } | null
  readonly selfId: string | undefined
  readonly sessions: number
  readonly groupContextGroups: number
  readonly groupContextMessages: number
  /** Optional capabilities the host actually provides right now. */
  readonly capabilities: { readonly memory: boolean }
  readonly version: string
}

/** Outcome of one status poll. */
export type StatusResult =
  | { readonly ok: true; readonly value: StatusView }
  | { readonly ok: false; readonly message: string }

/** Outcome of one model-catalog read. */
export type ModelCatalogResult =
  | { readonly ok: true; readonly value: ModelCatalog }
  | { readonly ok: false; readonly message: string }

/** What the slot entry's injection face hands the page. */
export interface SettingsController {
  readonly getSnapshot: () => SettingsView
  readonly subscribe: (listener: () => void) => () => void
  /** Commit staged fields in one revision-fenced write; false means refused. */
  readonly save: (
    ops: readonly { op: 'set'; path: string[]; value: unknown }[],
    revision?: number
  ) => Promise<boolean>
  readonly status: () => Promise<StatusResult>
  /** Model routes the bot can be pinned to, read from the host registry. */
  readonly models: () => Promise<ModelCatalogResult>
}

/** Narrow one host configuration section onto the page's own view. */
function project(snapshot: any): SettingsView {
  return {
    status: snapshot.status,
    values: snapshot.value,
    writable: snapshot.writable === true,
    revision: snapshot.revision
  }
}

/** Read one POST-only host route and unwrap its envelope. */
function reader<T>(
  endpoint: string,
  method: string
): () => Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string }> {
  return async () => {
    try {
      const response = await fetch(`${endpoint}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}'
      })
      const body = (await response.json()) as {
        ok?: boolean
        value?: T
        error?: { message?: string }
      }
      if (!response.ok || body.ok !== true || body.value === undefined)
        return { ok: false, message: body.error?.message ?? `HTTP ${response.status}` }
      return { ok: true, value: body.value }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  }
}

/**
 * Build the page's controller over the shared `onebot` configuration form.
 * @param configForms - the host's shared form service.
 * @param endpoint - path of the read-only status route.
 */
export function createSettingsController(configForms: any, endpoint: string): SettingsController {
  const form = configForms.get('onebot')
  const listeners = new Set<() => void>()
  let view = project(form.getSnapshot())
  form.subscribe(() => {
    view = project(form.getSnapshot())
    for (const listener of listeners) listener()
  })
  return {
    getSnapshot: () => view,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    save: (ops, revision) => form.mutate(ops, revision),
    status: reader<StatusView>(endpoint, 'status'),
    models: reader<ModelCatalog>(endpoint, 'models')
  }
}
