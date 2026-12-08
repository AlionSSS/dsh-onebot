/**
 * How OneBot conversations appear in the host's session surfaces: the workspace
 * that groups them in the sidebar and the deterministic title each session
 * carries instead of the client's "Untitled".
 */

import { mkdir, realpath } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { Context } from "@deepseek-ai/cordis"
import { parseOneBotSessionId } from "./session-admin"
import { sessionStorageRoot } from "./session-control"

/** Workspace title shown in the DSH session list. */
export const SESSION_WORKSPACE_TITLE = "OneBot"

/** Prefix of every adapter-owned session id; see `parseOneBotSessionId`. */
const sessionPrefix = "onebot:"

/** One Workspace entity, as far as the adapter needs it. */
export interface SessionWorkspace {
  /** Header-validated members in display order, filtered by the host's index. */
  readonly sessionIds?: readonly string[]
  attachSession(sessionId: string): Promise<void>
  detachSession?(sessionId: string): Promise<void>
}

/** The host's `workspaceRegistry` service; absent on hosts without a workspace UI. */
export interface SessionWorkspaceRegistry {
  /** Registry-global archive set: sessions hidden from every grouping surface. */
  readonly archivedSessionIds?: readonly string[]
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
 * Record a conversation as a member of the OneBot workspace.
 *
 * A conversation keeps the same deterministic id for its whole life, including
 * across a deletion. The registry only hides a deleted row from the sidebar
 * (archive) and keeps its accounting slot, so re-attaching the recreated id
 * looks already-accounted: the attach skips the cwd check, and the write that
 * follows prunes the slot as a canonical-cwd mismatch, which drops the new row
 * into "ungrouped". Detaching first (when the id is fresh or currently
 * unaccounted) forces the attach through cwd validation and re-indexing, so a
 * session whose stored header points at the workspace is recorded again.
 *
 * @param workspace - Workspace resolved for this host; absent hosts keep the
 *   process cwd and no grouping.
 * @param sessionId - Conversation being opened.
 * @param options.recreated - True when this open created a new log under an id
 *   a deleted predecessor may still own.
 * @returns True when the row is a member afterwards.
 */
export async function attachSessionToWorkspace(
  workspace: SessionWorkspace | undefined,
  sessionId: string,
  options: { readonly recreated?: boolean } = {}
): Promise<boolean> {
  if (workspace === undefined) return false
  const accounted = workspace.sessionIds?.includes(sessionId) === true
  if (!accounted || options.recreated === true) {
    await workspace.detachSession?.(sessionId)
    await workspace.attachSession(sessionId)
  }
  return workspace.sessionIds?.includes(sessionId) !== false
}

/** The header facts regrouping needs from a stored session. */
export interface StoredConversation {
  readonly id: string
  readonly cwd?: string
}

/**
 * Group every stored OneBot conversation whose header cwd is the workspace
 * directory but that the sidebar no longer lists there.
 *
 * Membership survives only in the host's process-local cwd index once a row is
 * filtered out, so the start of a process - when the registry rebuilds that
 * index from the stored headers - is the moment a lost row can be recorded
 * again without waiting for its next message. Best effort: one failure is
 * reported and the rest still run.
 *
 * @param workspace - Resolved OneBot workspace, absent hosts group nothing.
 * @param sessions - Stored session headers to inspect.
 * @param warn - Sink for a conversation that still could not be attached.
 * @returns Number of rows attached by this pass.
 */
export async function attachMissingSessions(
  workspace: SessionWorkspace | undefined,
  sessions: readonly StoredConversation[],
  warn: (message: string) => void
): Promise<number> {
  if (workspace === undefined) return 0
  const directory = await canonicalDirectory(sessionWorkspaceDirectory())
  if (directory === undefined) return 0
  const member = new Set(workspace.sessionIds ?? [])
  let attached = 0
  for (const session of sessions) {
    if (member.has(session.id) || !session.id.startsWith(sessionPrefix)) continue
    if (session.cwd === undefined) continue
    if ((await canonicalDirectory(session.cwd)) !== directory) continue
    try {
      await workspace.attachSession(session.id)
      member.add(session.id)
      attached += 1
    } catch (error) {
      warn(
        `onebot: could not group ${session.id} under the OneBot workspace: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
  }
  return attached
}

/**
 * Hide workspace members that no longer have a stored conversation.
 *
 * A delete removes the log but the registry keeps the accounting slot, and a
 * slot without a log still renders as a row: the sidebar then shows the
 * deleted conversation beside the one that replaced it. The start of a process
 * is the moment the registry rebuilds its index from the store, so orphans are
 * handled there. `hide` is the archive call every host offers; a host that also
 * exposes `detachSession` additionally drops the slot. Best effort: one
 * failure is reported and the rest still run.
 *
 * @param workspace - Resolved OneBot workspace, absent hosts group nothing.
 * @param sessions - Stored session headers that still exist.
 * @param hide - Hides one id in the host's session list.
 * @param warn - Sink for a row that still could not be handled.
 * @returns Number of rows handled by this pass.
 */
export async function detachOrphanedSessions(
  workspace: SessionWorkspace | undefined,
  sessions: readonly StoredConversation[],
  hide: (sessionId: string) => Promise<void>,
  warn: (message: string) => void
): Promise<number> {
  if (workspace === undefined) return 0
  const stored = new Set(sessions.map((session) => session.id))
  let dropped = 0
  for (const id of [...(workspace.sessionIds ?? [])]) {
    if (!id.startsWith(sessionPrefix) || stored.has(id)) continue
    try {
      await hide(id)
      await workspace.detachSession?.(id)
      dropped += 1
    } catch (error) {
      warn(
        `onebot: could not drop the deleted row ${id} from the workspace: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
  }
  return dropped
}

/**
 * Lift archive marks a deleted predecessor left on a conversation that exists.
 *
 * A delete archives the id and removes its log, so the mark is right then: it
 * hides a row with nothing behind it. When a later message recreates the log
 * under that same id, the mark outlives its reason and turns into silence — the
 * host's archived-session gate rejects the pre-step of an archived id, so every
 * turn ends as `blocked` before the model runs. Storage is the proof that the
 * row is a live conversation again, and the start of a process is when the
 * store is authoritative, so that is where the mark is reconciled.
 *
 * @param ctx - Host context carrying the workspace registry.
 * @param sessions - Stored session headers that exist.
 * @param warn - Sink for a mark that could not be lifted.
 * @returns Number of marks lifted.
 */
export async function restoreArchivedSessions(
  ctx: Context,
  sessions: readonly StoredConversation[],
  warn: (message: string) => void
): Promise<number> {
  const registry = ctx.get("workspaceRegistry")
  if (registry === undefined) return 0
  // The archive set lives behind the registry's loaded state; a read that fails
  // must not take the rest of the startup regrouping with it.
  let archived: readonly string[] | undefined
  try {
    archived = registry.archivedSessionIds
  } catch (error) {
    warn(
      `onebot: could not read the archive set: ${
        error instanceof Error ? error.message : String(error)
      }`
    )
    return 0
  }
  if (archived === undefined) return 0
  const marks = new Set<string>(archived)
  let lifted = 0
  for (const session of sessions) {
    if (!session.id.startsWith(sessionPrefix) || !marks.has(session.id)) continue
    try {
      await registry.unarchiveSession(session.id)
      lifted += 1
    } catch (error) {
      warn(
        `onebot: could not lift the archive mark of ${session.id}: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
  }
  return lifted
}

async function canonicalDirectory(path: string): Promise<string | undefined> {
  try {
    return await realpath(path)
  } catch {
    return undefined
  }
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
