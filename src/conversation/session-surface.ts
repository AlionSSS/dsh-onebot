/**
 * The stored-session surface, as the transcript sees it.
 *
 * A turn's model-only context (group history, host memory) is written as part of
 * the user message so the agent can read it, but the human transcript must keep
 * only what the sender actually wrote. These helpers find the logged message and
 * replace its content with the visible blocks, leaving the original event intact
 * for the agent's own log.
 */

import type { AgentHandle } from "@deepseek-ai/dsh-agent"
import { createUserMessage, type ContentBlock, type UserMessage } from "@deepseek-ai/dsh-llm"

/** Minimal shape of a logged session event this adapter reads. */
export interface LoggedSessionEvent {
  readonly type: string
  readonly seq: number
  readonly data?: { readonly id?: string } | null
}

/** The part of a live session the surface editor appends a replacement through. */
interface SurfaceSession {
  readonly ownEvents?: () => readonly LoggedSessionEvent[]
  readonly append?: (type: string, data: unknown, opts: unknown) => unknown
}

/**
 * Seq of the logged `user/message` event carrying `messageId`. Surface nodes and
 * `deriveMessages()` are not index-aligned — empty assistant nodes drop out of
 * the derivation — so the durable event log is the only reliable map from a
 * message id to the surface position a replacement must target.
 */
export function messageEventSeq(
  events: readonly LoggedSessionEvent[],
  messageId: string
): number | undefined {
  for (const event of events) {
    if (event.type === "user/message" && event.data?.id === messageId) return event.seq
  }
  return undefined
}

/**
 * Replace the model-only context on the logged user message with the blocks the
 * human should see. A host that does not expose its surface is left untouched.
 *
 * A replacement must cite every shadowed node in `sourceEventSeqs`, and it is
 * written after the assistant reply it belongs to, so it takes the slot of the
 * message it replaced.
 */
export function replaceVisibleContext(
  agent: AgentHandle["agent"],
  message: UserMessage,
  visible: readonly ContentBlock[]
): void {
  const session = agent.session as SurfaceSession | undefined
  if (session?.ownEvents === undefined || session.append === undefined) return
  const seq = messageEventSeq(session.ownEvents(), message.id)
  if (seq === undefined) return
  session.append(
    "user/message",
    createUserMessage({ content: [...visible], source: message.source }),
    { surfaceOp: { op: "replace", startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] }
  )
}
