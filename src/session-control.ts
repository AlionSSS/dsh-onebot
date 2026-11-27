import { existsSync } from "node:fs"
import { cp, mkdir, readdir, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

/** Local session maintenance commands that never reach the Agent or the memory plugin. */
export type SessionControlAction = "reset" | "new"

const controlPattern = /^\/(reset|new)$/iu

/**
 * Recognise `/reset` and `/new` on the message text only: an @ mention or a
 * quote segment is already stripped by `messageText`. These belong to the
 * adapter (they act on the stored conversation), so they stay outside the
 * host's `/imem` memory namespace.
 */
export function sessionControlOf(text: string): SessionControlAction | undefined {
  const matched = controlPattern.exec(text.trim())
  const action = matched?.[1]?.toLowerCase()
  return action === "reset" || action === "new" ? action : undefined
}

/**
 * Mirrors the session-storage directory escaping: printable ASCII identifiers
 * stay verbatim and everything else becomes `~XXXX` (upper-case hex). A session
 * id only carries `:` beyond `[A-Za-z0-9._-]`, so one pass is enough.
 */
export function escapeSessionDirectory(id: string): string {
  let escaped = ""
  for (const character of id) {
    const code = character.codePointAt(0) ?? 0
    escaped += /[A-Za-z0-9._-]/u.test(character)
      ? character
      : `~${code.toString(16).toUpperCase().padStart(4, "0")}`
  }
  return escaped
}

/** `<DSH_HOME>/sessions`, falling back to the default home when the host did not set one. */
export function sessionStorageRoot(): string {
  const home = process.env.DSH_HOME?.trim()
  return join(home !== undefined && home !== "" ? home : join(homedir(), ".dsh"), "sessions")
}

export interface DroppedSession {
  /** True when at least one stored copy was found and removed. */
  readonly removed: boolean
  /** Archive location when `archive` was requested and a copy existed. */
  readonly archivedTo?: string
}

/**
 * Remove one stored session from every workspace bucket. `archive` first copies
 * it outside the sessions root (so the backend never lists it again) before the
 * original is deleted; `/imem reset` drops it outright.
 *
 * Best effort: a backend that changes its layout only leaves the in-memory
 * session reset, which is still the user-visible contract.
 */
export async function dropStoredSession(
  sessionId: string,
  options: { readonly archive: boolean }
): Promise<DroppedSession> {
  const root = sessionStorageRoot()
  if (!existsSync(root)) return { removed: false }
  const escaped = escapeSessionDirectory(sessionId)
  const stamp = new Date().toISOString().replace(/[:.]/gu, "-")
  const archiveRoot = join(dirname(root), "sessions-archive")
  let removed = false
  let archivedTo: string | undefined
  const buckets = await readdir(root, { withFileTypes: true }).catch(() => [])
  for (const bucket of buckets) {
    if (!bucket.isDirectory()) continue
    const directory = join(root, bucket.name, escaped)
    if (!existsSync(directory)) continue
    if (options.archive) {
      const target = join(archiveRoot, `${bucket.name}-${escaped}-${stamp}`)
      await mkdir(archiveRoot, { recursive: true })
      await cp(directory, target, { recursive: true })
      archivedTo = target
    }
    await rm(directory, { recursive: true, force: true })
    removed = true
  }
  return archivedTo === undefined ? { removed } : { removed, archivedTo }
}
