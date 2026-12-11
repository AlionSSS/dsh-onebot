import type { ContentBlock } from "@deepseek-ai/dsh-llm"
import type { ToolDefinition } from "@deepseek-ai/dsh-tools"
import type { OneBotMessageEvent } from "../protocol/protocol"
import type {
  OneBotCommandReply,
  OneBotForwardNode,
  OneBotLocaleLabel,
  OneBotObserver
} from "../protocol/types"

/** Inbound pipeline stages executed in fixed order inside SerialQueue. */
export const INBOUND_STAGES = ["gate", "guard", "enrich", "agent"] as const
export type InboundStage = (typeof INBOUND_STAGES)[number]

/** Outbound pipeline stages executed in fixed order for conversational/system replies. */
export const OUTBOUND_STAGES = ["transform", "format", "deliver"] as const
export type OutboundStage = (typeof OUTBOUND_STAGES)[number]

/** Handler failure policy: fail-open logs and continues, fail-closed aborts the chain. */
export type ErrorPolicy = "fail-open" | "fail-closed"

/** Conversational outbound reply kind (control-plane commands bypass the outbound pipeline). */
export type OutboundKind = "agent" | "system"

/** Command scheduling mode relative to the per-chat SerialQueue. */
export type CommandExecutionMode = "preempt" | "serial"

/** Type-safe, symbol-isolated attribute key for cross-stage data sharing on TurnContext. */
export interface AttrKey<T> {
  readonly id: symbol
  readonly name: string
  /** Phantom type carrier for compile-time inference. */
  readonly __type?: T
}

/** Create an isolated attribute key for TurnContext.getAttr / setAttr / deleteAttr. */
export function createAttrKey<T>(name: string): AttrKey<T> {
  return { id: Symbol(name), name }
}

/** Per-turn tool group contributed by an inbound handler, preserving plugin metadata for the UI catalog. */
export interface PromptToolGroup {
  readonly plugin?: string
  readonly label?: OneBotLocaleLabel
  readonly tools: readonly ToolDefinition[]
}

/** Three-tier prompt state assembled during inbound enrich and consumed by the agent terminal stage. */
export interface PromptState {
  /** User original input (text + inbound image attachments); kept in session history after the turn. */
  durableBlocks: ContentBlock[]
  /** Visible turn context (quoted message + sender/time reminder + group backlog); kept after the turn. */
  contextBlocks: ContentBlock[]
  /** Single-turn ephemeral context (e.g. memory recall, temporary hints); stripped after the turn. */
  ephemeralBlocks: ContentBlock[]
  /** Single-turn tool groups temporarily registered for the agent during this turn. */
  toolGroups: PromptToolGroup[]
}

/** Input accepted by `TurnContext.reply()` to trigger the outbound pipeline. */
export interface OutboundInput {
  kind?: OutboundKind
  text?: string
  images?: readonly string[]
  mentions?: readonly string[]
  quote?: boolean
  forwardNodes?: readonly OneBotForwardNode[]
  fallbackText?: string
  parts?: readonly string[]
  /** Defaults to `true` when `kind === "agent"`, `false` otherwise. */
  observe?: boolean
  confirmationContext?: object
  skipStages?: Iterable<OutboundStage>
  meta?: Record<string, unknown>
}

/** Mutable payload flowing through outbound transform -> format -> deliver stages. */
export interface OutboundPayload {
  kind: OutboundKind
  text?: string
  images: string[]
  mentions: string[]
  quote: boolean
  /** Optional merged-forward nodes; when present and non-empty, deliver sends a forward message. */
  forwardNodes?: OneBotForwardNode[]
  /** Plain-text fallback sent if merged-forward delivery fails. */
  fallbackText?: string
  /** Segmented reply parts produced by the format stage and sent by deliver. */
  parts?: string[]
  /** Whether confirmed delivery notifies observers.onSendConfirmed. */
  observe: boolean
  /** Opaque in-process attribution object passed through to observers.onSendConfirmed. */
  confirmationContext?: object
  /** Outbound stages skipped dynamically for this payload. */
  skipStages: Set<OutboundStage>
  /** Free-form metadata shared across outbound handlers. */
  meta: Record<string, unknown>
}

/** Per-turn context carried through inbound and outbound pipeline handlers. */
export interface TurnContext {
  readonly sessionKey: string
  readonly event: OneBotMessageEvent
  /** Exact same raw event object reference passed to observers.onEvent, supporting WeakMap correlation. */
  readonly rawEvent: Readonly<Record<string, unknown>>
  readonly signal: AbortSignal
  readonly prompt: PromptState

  getAttr<T>(key: AttrKey<T>): T | undefined
  setAttr<T>(key: AttrKey<T>, value: T): void
  deleteAttr(key: AttrKey<unknown>): void

  /** Cascade an external AbortSignal (e.g. memory recall invalidation) into `ctx.signal`. */
  linkAbort(external: AbortSignal): () => void
  /** Bind the opaque confirmation context for agent replies in this turn. */
  setConfirmationContext(context: object | undefined): void
  getConfirmationContext(): object | undefined

  /** Trigger the outbound pipeline (supports guard short-circuiting or multiple replies in one turn). */
  reply(input: OutboundInput): Promise<void>
  abort(reason?: string): void
  /** Register a cleanup callback executed in LIFO order when the turn finishes or fails. */
  onCleanup(fn: () => void | Promise<void>): void
}

export type Next = () => Promise<void>

export interface InboundHandler {
  readonly name: string
  readonly stage: InboundStage
  /** Smaller runs first within the same stage; defaults to 0. */
  readonly order?: number
  /** Defaults: enrich -> "fail-open"; gate / guard / agent -> "fail-closed". */
  readonly onError?: ErrorPolicy
  handle(ctx: TurnContext, next: Next): void | Promise<void>
}

export interface OutboundHandler {
  readonly name: string
  readonly stage: OutboundStage
  /** Smaller runs first within the same stage; defaults to 0. */
  readonly order?: number
  /** Defaults: transform -> "fail-open"; format / deliver -> "fail-closed". */
  readonly onError?: ErrorPolicy
  /** If omitted or empty, handles all outbound kinds. */
  readonly acceptKinds?: readonly OutboundKind[]
  handle(ctx: TurnContext, payload: OutboundPayload, next: Next): void | Promise<void>
}

export interface CommandHandler {
  readonly name: string
  /** Smaller runs first; defaults to 0. */
  readonly order?: number
  /**
   * - `"preempt"`: executor starts immediately before SerialQueue (can cancel an in-flight Agent);
   *   only direct reply delivery waits in queue.
   * - `"serial"`: both executor and direct reply delivery run inside SerialQueue.
   */
  readonly execution: CommandExecutionMode
  /**
   * Pure classification without side effects. Return an executor when matched,
   * or `undefined` to fall through to the next CommandHandler.
   */
  match(
    event: OneBotMessageEvent,
    rawEvent: Readonly<Record<string, unknown>>
  ): (() => Promise<OneBotCommandReply | undefined>) | undefined
}

export interface SessionContextProvider {
  readonly name: string
  /** Smaller runs first; defaults to 0. */
  readonly order?: number
  provide(
    event: OneBotMessageEvent,
    rawEvent: Readonly<Record<string, unknown>>
  ): Promise<string | undefined> | string | undefined
}

export interface MatchedCommand {
  readonly handler: CommandHandler
  readonly execute: () => Promise<OneBotCommandReply | undefined>
  /** Whether the matching command handler is still registered (not disposed/reloaded). */
  readonly isActive: () => boolean
  /** True when a command handler threw during `match()` and no later handler matched. */
  readonly matchFailed?: boolean
}

export interface PipelineLogger {
  warn(message: string, ...args: unknown[]): void
}

export interface CreateTurnContextOptions {
  readonly sessionKey: string
  readonly event: OneBotMessageEvent
  readonly rawEvent: Readonly<Record<string, unknown>>
  readonly parentSignal?: AbortSignal
}

export type { OneBotObserver }
