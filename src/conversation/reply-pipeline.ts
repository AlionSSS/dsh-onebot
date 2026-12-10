/**
 * Everything between "the agent produced a final text" and "OneBot accepted the
 * reply": the host rewrite hook, draft normalization, optional segmentation,
 * the pause between parts, the send call and the confirmed-send receipt.
 */

import {
  isId,
  mentionIdOf,
  replySegments,
  segmentedReplyParts,
  type OneBotMessageEvent
} from "../protocol/protocol"
import type { OneBotActionResult } from "../protocol/transport"
import type { OneBotConfig } from "../config/fields"
import type {
  OneBotForwardNode,
  OneBotObserver,
  OneBotReplyDraft,
  OneBotSegment,
  OneBotTurn
} from "../protocol/types"

/** Reply hooks add at most this many images: one message should stay readable. */
const replyMaxImages = 4
/** Reply hooks add at most this many mentions: one message should stay readable. */
const replyMaxMentions = 5

export interface ReplyPipelineDeps {
  /** Send one OneBot API action; `undefined` means it was abandoned before going out. */
  readonly request: (
    action: string,
    params: Record<string, unknown>,
    invalidated?: AbortSignal
  ) => Promise<OneBotActionResult | undefined>
  readonly source: () => OneBotConfig
  readonly warn: (message: string) => void
  /** Run the host's `onebot/reply` hooks over a draft in place. */
  readonly rewrite: (draft: OneBotReplyDraft, event: OneBotMessageEvent) => Promise<void>
  readonly notify: (invoke: (observer: OneBotObserver) => unknown) => Promise<void>
}

/**
 * Member ids from a draft. `all` would wake the whole group, and a malformed id
 * would make OneBot reject the message, so only tokens the protocol accepts stay.
 */
function mentionIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const ids = raw.map((id) => mentionIdOf(id)).filter((id): id is string => id !== undefined)
  return [...new Set(ids)].slice(0, replyMaxMentions)
}

/**
 * Split `[at:ID]` markers out of a model draft. Every marker is removed so the
 * markup never reaches the chat; only ids the protocol accepts become mentions.
 * This is a format check only: whether the account exists or belongs to the
 * group is left to OneBot.
 */
function extractMentions(text: string): { text: string; ids: string[] } {
  const ids: string[] = []
  const stripped = text.replace(/\[at:([^\]\n]*)\]/g, (_, raw: string) => {
    const id = mentionIdOf(raw)
    if (id !== undefined) ids.push(id)
    return ""
  })
  return { text: stripped.replace(/[ \t]{2,}/g, " "), ids }
}

/**
 * Normalize what the hooks left in the draft. A blank text, duplicate or blank
 * image sources and images past the cap are dropped; `undefined` means the
 * hooks removed the whole reply and nothing is sent.
 */
function normalizedReply(
  draft: OneBotReplyDraft
): { text?: string; images: string[]; mentions: string[] } | undefined {
  const text = typeof draft.text === "string" ? draft.text.trim() : ""
  const images = [
    ...new Set(
      (Array.isArray(draft.images) ? draft.images : [])
        .filter((image): image is string => typeof image === "string")
        .map((image) => image.trim())
        .filter((image) => image !== "")
    )
  ].slice(0, replyMaxImages)
  if (text === "" && images.length === 0) return undefined
  return { ...(text === "" ? {} : { text }), images, mentions: mentionIds(draft.mentions) }
}

export class ReplyPipeline {
  private readonly sent = new Set<string>()
  private readonly sentOrder: string[] = []
  private stopped = false

  constructor(private readonly deps: ReplyPipelineDeps) {}

  /** Message ids this adapter sent; a reply segment naming one means the bot was quoted. */
  get sentMessageIds(): ReadonlySet<string> {
    return this.sent
  }

  /** Stop sending: reply parts not yet handed to OneBot are dropped. */
  stop(): void {
    this.stopped = true
  }

  /**
   * Deliver one final assistant text: hooks may rewrite it, then it is split as
   * configured and sent part by part with a randomized pause in between.
   */
  async deliver(event: OneBotMessageEvent, text: string, turn?: OneBotTurn): Promise<void> {
    const config = this.deps.source()
    // Mentioning the sender mirrors quoting: group replies only, seedable by the
    // hook below, and private chats already identify the addressee.
    const mentions =
      config.mentionReplies && event.message_type === "group" && isId(event.user_id)
        ? [String(event.user_id)]
        : []
    const draft: OneBotReplyDraft = {
      text,
      images: [],
      mentions,
      quote: config.quoteReplies
    }
    await this.deps.rewrite(draft, event)
    // Markers are parsed after the hooks: a host plugin may append or rewrite
    // the text, and the conversion is the last step before normalization. Only
    // group replies carry mentions; a private reply keeps its text untouched.
    // The markup is stripped even when the switch is off, so it never reaches chat.
    if (event.message_type === "group" && typeof draft.text === "string") {
      const parsed = extractMentions(draft.text)
      draft.text = parsed.text
      if (config.modelMentions && parsed.ids.length > 0)
        draft.mentions = [...(Array.isArray(draft.mentions) ? draft.mentions : []), ...parsed.ids]
    }
    const reply = normalizedReply(draft)
    if (reply === undefined) return
    const parts = reply.text === undefined ? undefined : segmentedReplyParts(reply.text, config)
    if (parts === undefined) {
      await this.send(event, replySegments(event, reply, draft.quote === true), true, turn)
      return
    }
    for (const [index, part] of parts.entries()) {
      if (this.stopped || turn?.invalidated?.aborted) return
      const last = index === parts.length - 1
      await this.send(
        event,
        replySegments(
          event,
          {
            text: part,
            images: last ? reply.images : [],
            mentions: index === 0 ? reply.mentions : []
          },
          // Only the first part quotes and mentions: later parts continue the reply.
          index === 0 && draft.quote === true
        ),
        true,
        turn
      )
      if (!last) await this.pause(this.interval(), turn?.invalidated)
    }
  }

  /** Send ready-made segments, reporting a confirmed delivery when asked to observe. */
  async send(
    event: OneBotMessageEvent,
    segments: OneBotSegment[],
    observe: boolean,
    turn?: OneBotTurn
  ): Promise<void> {
    const send =
      event.message_type === "private"
        ? ({
            action: "send_private_msg",
            params: { user_id: event.user_id, message: segments }
          } as const)
        : event.group_id !== undefined
          ? ({
              action: "send_group_msg",
              params: { group_id: event.group_id, message: segments }
            } as const)
          : undefined
    if (send === undefined) throw new Error("onebot: group reply has no group_id")
    const result = await this.deps.request(send.action, send.params, turn?.invalidated)
    if (result === undefined) return
    const { data, confirmed } = result
    const id =
      data !== null && typeof data === "object" && "message_id" in data
        ? data.message_id
        : undefined
    const messageId = isId(id) ? id : data
    if (!isId(messageId)) throw new Error("onebot: send action returned no valid message_id")
    this.rememberSent(messageId)
    if (!observe || !confirmed || !isId(id)) return
    const confirmedAt = Date.now()
    void this.deps.notify((observer) =>
      observer.onSendConfirmed?.(
        structuredClone({
          ...send,
          self_id: event.self_id,
          message_id: id,
          ...(event.sub_type === undefined ? {} : { source_sub_type: event.sub_type }),
          confirmed_at: confirmedAt
        }),
        turn?.confirmationContext
      )
    )
  }

  /** Send one merged-forward message (`send_group_forward_msg` / `send_private_forward_msg`). */
  async sendForward(
    event: OneBotMessageEvent,
    nodes: readonly OneBotForwardNode[],
    turn?: OneBotTurn
  ): Promise<void> {
    if (nodes.length === 0) return
    const messages: OneBotSegment[] = nodes.map((node) => ({
      type: "node",
      data: {
        user_id: String(node.userId ?? event.self_id),
        nickname: node.nickname,
        content:
          typeof node.content === "string"
            ? [{ type: "text", data: { text: node.content } }]
            : [...node.content]
      }
    }))
    const send =
      event.message_type === "private"
        ? ({
            action: "send_private_forward_msg",
            params: { user_id: event.user_id, messages }
          } as const)
        : event.group_id !== undefined
          ? ({
              action: "send_group_forward_msg",
              params: { group_id: event.group_id, messages }
            } as const)
          : undefined
    if (send === undefined) throw new Error("onebot: group reply has no group_id")
    const result = await this.deps.request(send.action, send.params, turn?.invalidated)
    if (result === undefined) return
    const { data } = result
    const id =
      data !== null && typeof data === "object" && "message_id" in data
        ? data.message_id
        : undefined
    const messageId = isId(id) ? id : isId(data) ? data : undefined
    if (messageId !== undefined) this.rememberSent(messageId)
  }

  private rememberSent(id: string | number): void {
    const key = String(id)
    if (this.sent.has(key)) return
    this.sent.add(key)
    this.sentOrder.push(key)
    if (this.sentOrder.length > 4096) {
      const oldest = this.sentOrder.shift()
      if (oldest !== undefined) this.sent.delete(oldest)
    }
  }

  /** Randomized wait between two segmented parts, bounded by configuration. */
  private interval(): number {
    const { segmentedReplyMinInterval: min, segmentedReplyMaxInterval: max } = this.deps.source()
    const low = Math.max(0, Math.min(min, max))
    const high = Math.max(0, Math.max(min, max))
    return low + Math.random() * (high - low)
  }

  /** Wait between reply parts; an aborted turn resolves immediately. */
  private pause(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0 || signal?.aborted === true) return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(finish, ms)
      const onAbort = () => {
        clearTimeout(timer)
        finish()
      }
      function finish() {
        signal?.removeEventListener("abort", onAbort)
        resolve()
      }
      signal?.addEventListener("abort", onAbort, { once: true })
    })
  }
}
