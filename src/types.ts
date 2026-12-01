import type { ToolDefinition } from "@deepseek-ai/dsh-tools"

export type OneBotTransport = "forward-ws" | "reverse-ws"
export type OneBotAccessMode = "disabled" | "allowlist" | "blocklist"

export type OneBotId = string | number

export interface OneBotSegment {
  readonly type: string
  readonly data: Readonly<Record<string, unknown>>
}

type OneBotSend =
  | {
      readonly action: "send_private_msg"
      readonly params: { readonly user_id: OneBotId; readonly message: readonly OneBotSegment[] }
    }
  | {
      readonly action: "send_group_msg"
      readonly params: { readonly group_id: OneBotId; readonly message: readonly OneBotSegment[] }
    }

export type OneBotSendConfirmation = OneBotSend & {
  readonly self_id: OneBotId
  readonly message_id: OneBotId
  /** Inbound subtype, when present; distinguishes temporary private conversations. */
  readonly source_sub_type?: string
  /** Local confirmation time, in Unix milliseconds. */
  readonly confirmed_at: number
}

/** Optional, trusted in-process hooks. A return value does not affect the chat flow. */
export interface OneBotObserver {
  onEvent?(event: Readonly<Record<string, unknown>>): unknown
  onSendConfirmed?(confirmation: OneBotSendConfirmation, context?: object): unknown
}

export interface OneBotTurn {
  readonly context?: () => string
  readonly tools: readonly ToolDefinition[]
  /** Abort to cancel the Agent and discard any reply not yet handed to OneBot. Normal close is not cancellation. */
  readonly invalidated?: AbortSignal
  /** Opaque in-process identity echoed to the observer, never serialized or sent over OneBot. */
  readonly confirmationContext?: object
  close(): void
}

/** What `onebot/reply` listeners rewrite before the reply leaves the bot. */
export interface OneBotReplyDraft {
  /** Text to send; empty or absent sends images only. */
  text?: string
  /** Image sources appended after the text; each becomes an OneBot image segment. */
  images: string[]
  /** Quote the inbound message; group replies only, private replies never quote. */
  quote: boolean
}

/** Trusted host hooks; not part of the OneBot wire protocol. */
export interface OneBotInteraction {
  /** Classify without side effects. The adapter calls the returned function only after authorization and deduplication. */
  command?(
    event: Readonly<Record<string, unknown>>
  ): (() => Promise<string | undefined>) | undefined
  openTurn?(
    event: Readonly<Record<string, unknown>>,
    selection: Readonly<{ provider: string; model: string }>
  ): Promise<OneBotTurn | undefined>
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    onebotObserver?: OneBotObserver
    onebotInteraction?: OneBotInteraction
  }

  interface Events {
    /**
     * Rewrite one reply before it is sent. Mutate the draft in place and call
     * `next()`; listeners run in registration order, and the host sends
     * whatever the last one leaves. A throwing listener aborts the rest of the
     * chain and is logged; the reply still goes out.
     * @mode waterfall
     * @param draft - the reply as built so far.
     * @param event - the inbound OneBot event, read-only.
     * @param next - delegate to the remaining listeners.
     */
    "onebot/reply"(
      draft: OneBotReplyDraft,
      event: Readonly<Record<string, unknown>>,
      next: () => void | Promise<void>
    ): void | Promise<void>
  }
}

export interface OneBotConfig {
  transport: OneBotTransport
  url: string
  listenHost: string
  listenPort: number
  listenPath: string
  accessToken: string
  reverseAccessToken: string
  reconnectInterval: number
  requestTimeout: number
  heartbeatTimeout: number
  commandPrefix: string
  /** Persona appended to this bot's system prompt; blank leaves it out. */
  persona: string
  /** Add a system_reminder with the sender identity, current datetime and weekday. */
  timeAwareness: boolean
  /** Send one final reply as several messages split by {@link segmentedReplyPattern}. */
  segmentedReply: boolean
  /** Regex whose matches become the reply parts; text between matches is dropped. */
  segmentedReplyPattern: string
  /** Longest reply (in characters) still eligible for segmentation; at or above it stays whole. */
  segmentedReplyMaxChars: number
  /** Shortest randomized pause between two parts, in milliseconds. */
  segmentedReplyMinInterval: number
  /** Longest randomized pause between two parts, in milliseconds. */
  segmentedReplyMaxInterval: number
  /** DSH provider route for this bot; empty means inherit the current DSH default. */
  modelProvider: string
  /** DSH model id for this bot; empty means inherit the current DSH default. */
  model: string
  respondToPrivate: boolean
  respondToGroup: boolean
  /** Quote the inbound message on group replies; private replies never quote. */
  quoteReplies: boolean
  /** Group chats only answer when addressed: mention, reply to the bot, or a keyword. */
  groupMentionOnly: boolean
  /** Carry unaddressed group messages into the next group turn as earlier context. */
  groupContextEnabled: boolean
  /**
   * Optional escape hatch for inbound images. Leave empty normally: proxy fake-IP answers already
   * pass. Only when a host is still rejected, list it here (exact or subdomain) to trust it
   * outright and skip the address check.
   */
  imageHosts: readonly string[]
  /** Literal keywords that wake a group chat when groupMentionOnly is true. */
  groupKeywords: readonly string[]
  userAccessMode: OneBotAccessMode
  userIds: readonly string[]
  groupAccessMode: OneBotAccessMode
  groupIds: readonly string[]
}

export type OneBotEditableConfig = OneBotConfig
export type OneBotConfigPatch = Partial<OneBotConfig>

/** Where the transport stands right now; `idle` means a server mode is listening. */
export type OneBotConnectionState = "idle" | "connecting" | "open" | "reconnecting" | "closed"

/** Live connection facts the settings page reads, never written back. */
export interface OneBotTransportStatus {
  readonly state: OneBotConnectionState
  /** Unix milliseconds when the current connection opened; absent while not open. */
  readonly connectedAt: number | undefined
  /** Last transport-level failure, cleared once a connection opens again. */
  readonly lastError: { readonly message: string; readonly at: number } | null
}

/** Everything the settings page displays; no configuration values travel back. */
export interface OneBotStatus extends OneBotTransportStatus {
  readonly transport: OneBotTransport
  /** Bot account seen on the wire; absent until the first event or reverse handshake. */
  readonly selfId: string | undefined
  /** Group and private conversations currently held in memory. */
  readonly sessions: number
  /** Groups holding cached unaddressed messages for their next turn. */
  readonly groupContextGroups: number
  /** Cached unaddressed messages across those groups. */
  readonly groupContextMessages: number
  readonly version: string
}
