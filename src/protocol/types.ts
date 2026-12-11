/** Connection modes the adapter implements. */
export const TRANSPORT_MODES = ["forward-ws", "reverse-ws"] as const
export type OneBotTransportMode = (typeof TRANSPORT_MODES)[number]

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

/** A locale entry a host plugin registered; the browser resolves it in place. */
export interface OneBotLocaleLabel {
  readonly namespace: string
  readonly key: string
}

/** One node inside a OneBot v11 merged-forward message. */
export interface OneBotForwardNode {
  /** QQ account shown as the sender for this node (defaults to bot's `self_id`). */
  readonly userId?: OneBotId
  /** Display nickname shown on this node. */
  readonly nickname: string
  /** Plain text or OneBot segments rendered inside this node. */
  readonly content: string | readonly OneBotSegment[]
}

/** Structured reply a host command can return instead of a plain text string. */
export type OneBotCommandReply =
  | string
  | {
      readonly type: "forward"
      readonly nodes: readonly OneBotForwardNode[]
      /** Optional plain-text fallback sent via `send_*_msg` if forward delivery fails. */
      readonly fallbackText?: string
    }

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
  readonly transport: OneBotTransportMode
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
