/**
 * Low-level OneBot wire delivery primitive shared by both the control plane
 * (direct command replies, bypassing the outbound pipeline) and the
 * conversational outbound `deliver` stage.
 */

import { isId, type OneBotMessageEvent } from "../protocol/protocol"
import type { OneBotActionResult } from "../protocol/transport"
import type {
  OneBotCommandReply,
  OneBotForwardNode,
  OneBotObserver,
  OneBotSegment
} from "../protocol/types"

export interface OneBotSenderDeps {
  /** Send one OneBot API action; `undefined` means it was abandoned before going out. */
  readonly request: (
    action: string,
    params: Record<string, unknown>,
    signal?: AbortSignal
  ) => Promise<OneBotActionResult | undefined>
  readonly warn: (message: string) => void
  readonly notify: (invoke: (observer: OneBotObserver) => unknown) => Promise<void>
}

export interface SendSegmentsOptions {
  readonly observe: boolean
  readonly confirmationContext?: object
  readonly signal?: AbortSignal
}

export interface SendForwardOptions {
  readonly signal?: AbortSignal
}

export class OneBotSender {
  private readonly sent = new Set<string>()
  private readonly sentOrder: string[] = []
  private stopped = false

  constructor(private readonly deps: OneBotSenderDeps) {}

  /** Message ids this adapter sent; a reply segment naming one means the bot was quoted. */
  get sentMessageIds(): ReadonlySet<string> {
    return this.sent
  }

  /** Allow delivery after a previous stop (or initial start). */
  start(): void {
    this.stopped = false
  }

  /** Stop sending: parts not yet handed to OneBot are dropped. */
  stop(): void {
    this.stopped = true
  }

  get isStopped(): boolean {
    return this.stopped
  }

  /** Send ready-made segments, reporting a confirmed delivery when asked to observe. */
  async sendSegments(
    event: OneBotMessageEvent,
    segments: OneBotSegment[],
    options: SendSegmentsOptions
  ): Promise<void> {
    if (this.stopped || options.signal?.aborted) return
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
    const result = await this.deps.request(send.action, send.params, options.signal)
    if (result === undefined) return
    const { data, confirmed } = result
    const id =
      data !== null && typeof data === "object" && "message_id" in data
        ? data.message_id
        : undefined
    const messageId = isId(id) ? id : data
    if (!isId(messageId)) throw new Error("onebot: send action returned no valid message_id")
    this.rememberSent(messageId)
    if (!options.observe || !confirmed || !isId(id)) return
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
        options.confirmationContext
      )
    )
  }

  /** Send one merged-forward message (`send_group_forward_msg` / `send_private_forward_msg`). */
  async sendForward(
    event: OneBotMessageEvent,
    nodes: readonly OneBotForwardNode[],
    options?: SendForwardOptions
  ): Promise<void> {
    if (nodes.length === 0 || this.stopped || options?.signal?.aborted) return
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
    const result = await this.deps.request(send.action, send.params, options?.signal)
    if (result === undefined) return
    const { data } = result
    const id =
      data !== null && typeof data === "object" && "message_id" in data
        ? data.message_id
        : undefined
    const messageId = isId(id) ? id : isId(data) ? data : undefined
    if (messageId !== undefined) this.rememberSent(messageId)
  }

  /**
   * Deliver a control-plane command reply directly to OneBot, completely bypassing
   * the conversational outbound pipeline (no transform/format/segmentation, observe=false).
   */
  async deliverCommandReply(
    event: OneBotMessageEvent,
    reply: OneBotCommandReply,
    signal?: AbortSignal
  ): Promise<void> {
    if (this.stopped || signal?.aborted) return
    if (typeof reply === "string") {
      if (reply !== "") {
        await this.sendSegments(event, [{ type: "text", data: { text: reply } }], {
          observe: false,
          signal
        })
      }
      return
    }
    if (reply.type === "forward") {
      if (reply.nodes.length > 0) {
        try {
          await this.sendForward(event, reply.nodes, { signal })
          return
        } catch {
          this.deps.warn("onebot: forward command reply failed, falling back to plain text")
        }
      }
      if (reply.fallbackText !== undefined && reply.fallbackText !== "") {
        await this.sendSegments(event, [{ type: "text", data: { text: reply.fallbackText } }], {
          observe: false,
          signal
        })
      }
    }
  }

  /** Wait between reply parts; an aborted signal resolves immediately. */
  pause(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0 || this.stopped || signal?.aborted === true) return Promise.resolve()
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
}
