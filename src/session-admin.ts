/**
 * Administrator-facing session metadata: parse OneBot session ids, rebuild a
 * readable transcript from stored events, and page it without exposing the
 * storage layout or the injected context that only the model sees.
 */

/** How a stored OneBot session was opened. */
export type OneBotSessionKind = "group" | "private" | "temporary"

/** The conversation a session id addresses. */
export interface OneBotSessionTarget {
  readonly selfId: string
  readonly kind: OneBotSessionKind
  readonly groupId?: string
  readonly userId?: string
  /** Group that hosted a temporary private chat. */
  readonly tempGroupId?: string
}

/** One row of the settings page's session table. */
export interface OneBotSessionSummary extends OneBotSessionTarget {
  readonly id: string
  /** Unix epoch milliseconds from the immutable stored header. */
  readonly createdAt: number
  readonly eventCount?: number
  readonly sizeBytes?: number
  /** True while this process still holds the conversation in memory. */
  readonly live: boolean
}

export interface OneBotSessionList {
  readonly sessions: readonly OneBotSessionSummary[]
}

/** One displayed chat message. */
export interface OneBotTranscriptItem {
  readonly seq: number
  readonly role: "user" | "assistant"
  readonly time: number
  readonly text: string
}

export interface OneBotSessionHistory {
  readonly items: readonly OneBotTranscriptItem[]
  readonly total: number
  readonly hasMore: boolean
  /** Pass as `before` to fetch the page just before this one. */
  readonly nextBefore?: number
}

/** A destructive action the administrator can apply to one session. */
export type OneBotSessionAdminAction = "reset" | "new" | "delete"

export interface OneBotSessionActionResult {
  readonly action: OneBotSessionAdminAction
  readonly removed: boolean
  readonly archivedTo?: string
}

/**
 * The subset of a stored event the transcript needs. Kept structural so this
 * module never depends on the storage backend's class instances.
 */
export interface StoredSessionEvent {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data?: unknown
  readonly sourceEventSeqs?: readonly number[]
  readonly surfaceOp?: "append" | { readonly op: "replace"; readonly startSeq: number; readonly endSeq: number }
}

const sessionPrefix = "onebot:"

/**
 * Split a OneBot session id back into its conversation. Every part is
 * `encodeURIComponent`-escaped by `sessionKey`, so `:` only separates parts.
 */
export function parseOneBotSessionId(id: string): OneBotSessionTarget | undefined {
  if (!id.startsWith(sessionPrefix)) return undefined
  const parts = id.split(":")
  if (parts.length !== 7 || parts[0] !== "onebot" || parts[2] !== "onebot-v11") return undefined
  let decoded: string[]
  try {
    decoded = parts.map((part) => decodeURIComponent(part))
  } catch {
    return undefined
  }
  const [, selfId, , messageType, group, temporaryTarget, peer] = decoded
  if (selfId === "" || (messageType !== "group" && messageType !== "private")) return undefined
  if (messageType === "group") {
    if (group === undefined || group === "-") return undefined
    return { selfId, kind: "group", groupId: group }
  }
  if (peer === undefined || peer === "-") return undefined
  return temporaryTarget !== undefined && temporaryTarget !== "-"
    ? { selfId, kind: "temporary", userId: peer, tempGroupId: temporaryTarget }
    : { selfId, kind: "private", userId: peer }
}

/** The group-context bucket a session's reset should forget, when it has one. */
export function groupContextKeyOf(target: OneBotSessionTarget): string | undefined {
  return target.kind === "group"
    ? `onebot:${target.selfId}:group:${target.groupId ?? ""}`
    : undefined
}

interface ContentBlockLike {
  readonly type?: unknown
  readonly text?: unknown
}

function textOfBlocks(blocks: unknown): string {
  if (!Array.isArray(blocks)) return ""
  const parts: string[] = []
  // Group history already lists its images as [image] markers inside the context
  // text, so the matching image blocks must not add a second placeholder.
  let contextImages = 0
  for (const raw of blocks) {
    if (raw === null || typeof raw !== "object") continue
    const block = raw as ContentBlockLike
    if (block.type === "text" && typeof block.text === "string") {
      parts.push(block.text)
      if (block.text.includes("--- BEGIN CONTEXT ---"))
        contextImages = (block.text.match(/\[image\]/g) ?? []).length
    } else if (block.type === "image") {
      if (contextImages > 0) {
        contextImages -= 1
        continue
      }
      parts.push("[图片]")
    } else if (block.type === "file") parts.push("[文件]")
  }
  return parts.join(" ").trim()
}

function messageTextOf(event: StoredSessionEvent): string {
  if (event.data === null || typeof event.data !== "object") return ""
  const data = event.data as { content?: unknown; message?: { content?: unknown } }
  // `user/message` carries the message itself; `assistant/message` nests it.
  return event.type === "assistant/message"
    ? textOfBlocks(data.message?.content)
    : textOfBlocks(data.content)
}

/**
 * Replay the surface: a replacement hides the events it replaced, so context
 * that only existed for the model (history, memory, injected files) never shows
 * up as a second, injected copy of the sender's real message.
 *
 * A replacement is written after the assistant reply it belongs to, so it must
 * take the slot and time of the message it replaced rather than its own seq.
 * Otherwise the user's question would be displayed below the answer.
 */
export function transcriptOf(events: readonly StoredSessionEvent[]): OneBotTranscriptItem[] {
  const bySeq = new Map<number, StoredSessionEvent>()
  for (const event of events) bySeq.set(event.seq, event)
  const hidden = new Set<number>()
  for (const event of events) {
    const op = event.surfaceOp
    if (op === undefined || op === "append" || op.op !== "replace") continue
    for (let seq = op.startSeq; seq <= op.endSeq; seq += 1) hidden.add(seq)
    for (const seq of event.sourceEventSeqs ?? []) hidden.add(seq)
  }
  const items: OneBotTranscriptItem[] = []
  for (const event of events) {
    if (hidden.has(event.seq)) continue
    const role =
      event.type === "user/message"
        ? "user"
        : event.type === "assistant/message"
          ? "assistant"
          : undefined
    if (role === undefined) continue
    const text = messageTextOf(event)
    if (text === "") continue
    const op = event.surfaceOp
    const replaced = op !== undefined && op !== "append" && op.op === "replace" ? op : undefined
    items.push(
      replaced === undefined
        ? { seq: event.seq, role, time: event.time, text }
        : {
            seq: replaced.startSeq,
            role,
            time: bySeq.get(replaced.startSeq)?.time ?? event.time,
            text
          }
    )
  }
  return items.sort((left, right) => left.seq - right.seq)
}

/** The last `limit` items strictly before `before`, oldest first. */
export function pageTranscript(
  items: readonly OneBotTranscriptItem[],
  before: number | undefined,
  limit: number
): OneBotSessionHistory {
  const upper = before === undefined ? items.length : items.findIndex((item) => item.seq >= before)
  const end = upper === -1 ? items.length : upper
  const start = Math.max(0, end - limit)
  const page = items.slice(start, end)
  return {
    items: page,
    total: items.length,
    hasMore: start > 0,
    ...(start > 0 && page.length > 0 ? { nextBefore: page[0]?.seq } : {})
  }
}
