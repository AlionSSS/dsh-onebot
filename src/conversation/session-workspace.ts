/**
 * How OneBot conversations appear in the host's session surfaces: the workspace
 * that groups them in the sidebar and the deterministic title each session
 * carries instead of the client's "Untitled".
 */

import { mkdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { Context } from "@deepseek-ai/cordis"
import { parseOneBotSessionId } from "./session-admin"
import { sessionStorageRoot } from "./session-control"

/** Workspace title shown in the DSH session list. */
export const SESSION_WORKSPACE_TITLE = "OneBot"

/** One Workspace entity, as far as the adapter needs it. */
export interface SessionWorkspace {
  attachSession(sessionId: string): Promise<void>
}

/** The host's `workspaceRegistry` service; absent on hosts without a workspace UI. */
export interface SessionWorkspaceRegistry {
  /** Create or reuse the workspace owning an existing directory. */
  create(path: string, title?: string): Promise<SessionWorkspace>
  /** Hide one live or stored session from every workspace grouping surface. */
  archiveSession(sessionId: string, options?: { readonly stopActivity?: boolean }): Promise<void>
  /** Drop an id from the archive set; an id that is not archived is a no-op. */
  unarchiveSession(sessionId: string): Promise<void>
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    workspaceRegistry?: SessionWorkspaceRegistry
  }
}

/** `<DSH_HOME>/onebot`: the cwd every OneBot session owns. */
export function sessionWorkspaceDirectory(): string {
  return join(dirname(sessionStorageRoot()), "onebot")
}

/** Session title mirroring the settings page's conversation labels. */
export function sessionTitleOf(id: string): string | undefined {
  const target = parseOneBotSessionId(id)
  if (target === undefined) return undefined
  if (target.kind === "group") return `群聊 ${target.groupId ?? ""}`
  if (target.kind === "temporary")
    return `临时 ${target.userId ?? ""}（群聊 ${target.tempGroupId ?? ""}）`
  return `私聊 ${target.userId ?? ""}`
}

/**
 * Resolve the workspace OneBot sessions are accounted to; `undefined` when the
 * host has no registry (the adapter then keeps the process cwd and no grouping).
 * The directory is created first because the registry only accepts real paths.
 */
export async function ensureSessionWorkspace(ctx: Context): Promise<SessionWorkspace | undefined> {
  const registry = ctx.get("workspaceRegistry")
  if (registry === undefined) return undefined
  const directory = sessionWorkspaceDirectory()
  await mkdir(directory, { recursive: true })
  return registry.create(directory, SESSION_WORKSPACE_TITLE)
}

/**
 * Hide a conversation deleted from the settings page in the host's session
 * list. Removing the stored directory is not enough: the workspace row is
 * drawn from the session list, and detaching only moves it to "ungrouped".
 * The registry's archive set is the switch that hides it, matching the host's
 * own archive action. Best effort when the host has no workspace UI.
 */
export async function archiveSessionFromSidebar(ctx: Context, sessionId: string): Promise<void> {
  const registry = ctx.get("workspaceRegistry")
  await registry?.archiveSession(sessionId, { stopActivity: true })
}

/**
 * Restore the id of a conversation that comes back after deletion, so a new
 * session reusing the same deterministic id is visible under its workspace
 * again instead of staying archived.
 */
export async function unarchiveSessionFromSidebar(
  ctx: Context,
  sessionId: string
): Promise<void> {
  const registry = ctx.get("workspaceRegistry")
  await registry?.unarchiveSession(sessionId)
}
