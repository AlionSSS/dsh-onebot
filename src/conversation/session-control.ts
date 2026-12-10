import { homedir } from "node:os"
import { join } from "node:path"

/** Local session maintenance commands that never reach the Agent or the memory plugin. */
export type SessionControlAction = "new"

const controlPattern = /^\/new$/iu

/**
 * Recognise `/new` on the message text only: an @ mention or a quote segment is
 * already stripped by `messageText`. This belongs to the adapter (it archives
 * the active conversation so the next message starts fresh), so it stays outside
 * the host's `/imem` memory namespace.
 */
export function sessionControlOf(text: string): SessionControlAction | undefined {
  return controlPattern.test(text.trim()) ? "new" : undefined
}

/** `<DSH_HOME>/sessions`, falling back to the default home when the host did not set one. */
export function sessionStorageRoot(): string {
  const home = process.env.DSH_HOME?.trim()
  return join(home !== undefined && home !== "" ? home : join(homedir(), ".dsh"), "sessions")
}
