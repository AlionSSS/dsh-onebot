/** The browser half's adapter over the host configuration form and status route. */

import type { ModelCatalog } from '../config/model-catalog'
import type {
  OneBotSessionAdminAction,
  OneBotSessionActionResult,
  OneBotSessionHistory,
  OneBotSessionList
} from '../conversation/session-admin'
import type { OneBotToolCatalog } from '../gateway'
import type { OneBotStatus } from '../protocol/types'

/** What the page renders from one configuration snapshot. */
export interface SettingsView {
  readonly status: 'loading' | 'ready' | 'unavailable'
  readonly values: Readonly<Record<string, any>> | undefined
  readonly writable: boolean
  readonly revision: number | undefined
}

/** One live connection fact, exactly as the host reports it. */
export type StatusView = OneBotStatus

/** Outcome of one status poll. */
export type StatusResult =
  | { readonly ok: true; readonly value: StatusView }
  | { readonly ok: false; readonly message: string }

/** Outcome of one model-catalog read. */
export type ModelCatalogResult =
  | { readonly ok: true; readonly value: ModelCatalog }
  | { readonly ok: false; readonly message: string }

/** Outcome of one administrator request. */
export type Outcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly message: string }

/** Outcome of one tool-catalog read. */
export type ToolCatalogResult =
  | { readonly ok: true; readonly value: OneBotToolCatalog }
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
  /** Global tools the allowlist picker can offer, read from the host registry. */
  readonly tools: () => Promise<ToolCatalogResult>
  /** Stored OneBot conversations, newest first. */
  readonly sessions: () => Promise<Outcome<OneBotSessionList>>
  /** One page of one conversation, ending before `before` when given. */
  readonly history: (id: string, before?: number) => Promise<Outcome<OneBotSessionHistory>>
  /** Apply reset, new or delete to one conversation. */
  readonly sessionAction: (
    id: string,
    action: OneBotSessionAdminAction
  ) => Promise<Outcome<OneBotSessionActionResult>>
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
function poster<T>(endpoint: string, method: string): (body?: unknown) => Promise<Outcome<T>> {
  return async (payload = {}) => {
    try {
      const response = await fetch(`${endpoint}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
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
 * Build the page's controller over the shared `dsh-onebot` configuration form.
 * @param configForms - the host's shared form service.
 * @param endpoint - path of the read-only status route.
 */
export function createSettingsController(configForms: any, endpoint: string): SettingsController {
  const form = configForms.get('dsh-onebot')
  const listeners = new Set<() => void>()
  let view = project(form.getSnapshot())
  form.subscribe(() => {
    view = project(form.getSnapshot())
    for (const listener of listeners) listener()
  })
  const status = poster<StatusView>(endpoint, 'status')
  const models = poster<ModelCatalog>(endpoint, 'models')
  const tools = poster<OneBotToolCatalog>(endpoint, 'tools')
  const sessions = poster<OneBotSessionList>(endpoint, 'sessions')
  const history = poster<OneBotSessionHistory>(endpoint, 'history')
  const action = poster<OneBotSessionActionResult>(endpoint, 'session-action')
  return {
    getSnapshot: () => view,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    save: (ops, revision) => form.mutate(ops, revision),
    status: () => status(),
    models: () => models(),
    tools: () => tools(),
    sessions: () => sessions(),
    history: (id, before) => history(before === undefined ? { id } : { id, before }),
    sessionAction: (id, actionKind) => action({ id, action: actionKind })
  }
}
