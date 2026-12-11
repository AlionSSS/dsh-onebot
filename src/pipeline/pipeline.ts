import type { OneBotMessageEvent } from "../protocol/protocol"
import type { OneBotObserver } from "../protocol/types"
import {
  INBOUND_STAGES,
  OUTBOUND_STAGES,
  type AttrKey,
  type CommandHandler,
  type CreateTurnContextOptions,
  type ErrorPolicy,
  type InboundHandler,
  type InboundStage,
  type MatchedCommand,
  type OutboundHandler,
  type OutboundInput,
  type OutboundKind,
  type OutboundPayload,
  type OutboundStage,
  type PipelineLogger,
  type PromptState,
  type SessionContextProvider,
  type TurnContext
} from "./types"

const INBOUND_STAGE_RANK: Record<InboundStage, number> = {
  gate: 0,
  guard: 1,
  enrich: 2,
  agent: 3
}

const OUTBOUND_STAGE_RANK: Record<OutboundStage, number> = {
  transform: 0,
  format: 1,
  deliver: 2
}

interface RegisteredEntry<T> {
  readonly seq: number
  readonly item: T
  active: boolean
}

interface DownstreamFatalState {
  has: boolean
  error: unknown
}

function defaultInboundErrorPolicy(stage: InboundStage): ErrorPolicy {
  return stage === "enrich" ? "fail-open" : "fail-closed"
}

function defaultOutboundErrorPolicy(stage: OutboundStage): ErrorPolicy {
  return stage === "transform" ? "fail-open" : "fail-closed"
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}

function sortEntryRecords<T extends { readonly order?: number }>(
  entries: readonly RegisteredEntry<T>[],
  stageRank?: (item: T) => number
): RegisteredEntry<T>[] {
  return [...entries].sort((a, b) => {
    if (stageRank !== undefined) {
      const rankDiff = stageRank(a.item) - stageRank(b.item)
      if (rankDiff !== 0) return rankDiff
    }
    const orderDiff = (a.item.order ?? 0) - (b.item.order ?? 0)
    if (orderDiff !== 0) return orderDiff
    return a.seq - b.seq
  })
}

function sortEntries<T extends { readonly order?: number }>(
  entries: readonly RegisteredEntry<T>[],
  stageRank?: (item: T) => number
): T[] {
  return sortEntryRecords(entries, stageRank).map((entry) => entry.item)
}

function createEmptyPrompt(): PromptState {
  return {
    durableBlocks: [],
    contextBlocks: [],
    ephemeralBlocks: [],
    toolGroups: []
  }
}

class TurnContextImpl implements TurnContext {
  readonly sessionKey: string
  readonly event: OneBotMessageEvent
  readonly rawEvent: Readonly<Record<string, unknown>>
  readonly prompt: PromptState = createEmptyPrompt()

  private readonly controller = new AbortController()
  private readonly attrs = new Map<symbol, unknown>()
  private readonly cleanups: Array<() => void | Promise<void>> = []
  private readonly unlinks = new Set<() => void>()
  private confirmationContext: object | undefined
  private cleaned = false

  constructor(
    options: CreateTurnContextOptions,
    private readonly dispatchReply: (ctx: TurnContext, input: OutboundInput) => Promise<void>,
    private readonly warn: (message: string) => void
  ) {
    this.sessionKey = options.sessionKey
    this.event = options.event
    this.rawEvent = options.rawEvent
    if (options.parentSignal !== undefined) this.linkAbort(options.parentSignal)
  }

  get signal(): AbortSignal {
    return this.controller.signal
  }

  getAttr<T>(key: AttrKey<T>): T | undefined {
    return this.attrs.get(key.id) as T | undefined
  }

  setAttr<T>(key: AttrKey<T>, value: T): void {
    this.attrs.set(key.id, value)
  }

  deleteAttr(key: AttrKey<unknown>): void {
    this.attrs.delete(key.id)
  }

  linkAbort(external: AbortSignal): () => void {
    if (external.aborted) {
      if (!this.controller.signal.aborted) this.controller.abort(external.reason)
      return () => {}
    }
    const onAbort = () => {
      this.unlinks.delete(unlink)
      if (!this.controller.signal.aborted) this.controller.abort(external.reason)
    }
    const unlink = () => {
      external.removeEventListener("abort", onAbort)
      this.unlinks.delete(unlink)
    }
    this.unlinks.add(unlink)
    external.addEventListener("abort", onAbort, { once: true })
    return unlink
  }

  setConfirmationContext(context: object | undefined): void {
    this.confirmationContext = context
  }

  getConfirmationContext(): object | undefined {
    return this.confirmationContext
  }

  async reply(input: OutboundInput): Promise<void> {
    if (this.cleaned) {
      this.warn("onebot: ignored ctx.reply() after turn cleanup")
      return
    }
    return this.dispatchReply(this, input)
  }

  abort(reason?: string): void {
    if (!this.controller.signal.aborted) {
      this.controller.abort(reason)
    }
  }

  onCleanup(fn: () => void | Promise<void>): void {
    this.cleanups.push(fn)
  }

  async cleanup(): Promise<void> {
    if (this.cleaned) return
    this.cleaned = true
    for (const unlink of [...this.unlinks]) unlink()
    this.unlinks.clear()
    for (let i = this.cleanups.length - 1; i >= 0; i--) {
      try {
        await this.cleanups[i]()
      } catch (err) {
        this.warn(`onebot: turn cleanup failed: ${errorMessage(err)}`)
      }
    }
    this.cleanups.length = 0
    if (!this.controller.signal.aborted) {
      this.controller.abort("onebot: turn finished")
    }
  }
}

/**
 * Bidirectional Netty-style pipeline scheduler for OneBot turns.
 *
 * Manages sorted inbound/outbound chains, control-plane command matchers,
 * broadcast observers, and session-level system prompt context providers.
 */
export class MessagePipeline {
  private seq = 0
  private contextVersion = 0
  private readonly inboundEntries: RegisteredEntry<InboundHandler>[] = []
  private readonly outboundEntries: RegisteredEntry<OutboundHandler>[] = []
  private readonly commandEntries: RegisteredEntry<CommandHandler>[] = []
  private readonly observerEntries: RegisteredEntry<OneBotObserver>[] = []
  private readonly sessionContextEntries: RegisteredEntry<SessionContextProvider>[] = []

  constructor(private readonly logger?: PipelineLogger) {}

  /** Monotonic version incremented whenever a SessionContextProvider is added or removed. */
  get sessionContextVersion(): number {
    return this.contextVersion
  }

  useInbound(handler: InboundHandler): () => void {
    if (!INBOUND_STAGES.includes(handler.stage)) {
      throw new Error(`onebot: unknown inbound stage "${String(handler.stage)}"`)
    }
    return this.register(this.inboundEntries, handler)
  }

  useOutbound(handler: OutboundHandler): () => void {
    if (!OUTBOUND_STAGES.includes(handler.stage)) {
      throw new Error(`onebot: unknown outbound stage "${String(handler.stage)}"`)
    }
    return this.register(this.outboundEntries, handler)
  }

  useCommand(handler: CommandHandler): () => void {
    return this.register(this.commandEntries, handler)
  }

  useObserver(observer: OneBotObserver): () => void {
    return this.register(this.observerEntries, observer)
  }

  useSessionContext(provider: SessionContextProvider): () => void {
    this.contextVersion += 1
    let active = true
    const dispose = this.register(this.sessionContextEntries, provider)
    return () => {
      if (!active) return
      active = false
      dispose()
      this.contextVersion += 1
    }
  }

  createTurnContext(options: CreateTurnContextOptions): TurnContext {
    return new TurnContextImpl(
      options,
      (ctx, input) => this.runOutbound(ctx, this.createOutboundPayload(ctx, input)),
      (msg) => this.warn(msg)
    )
  }

  /** Execute the inbound chain for a TurnContext and run registered LIFO cleanups on exit. */
  async runInbound(ctx: TurnContext): Promise<void> {
    const handlers = sortEntries(this.inboundEntries, (h) => INBOUND_STAGE_RANK[h.stage])
    const fatal: DownstreamFatalState = { has: false, error: undefined }

    const dispatch = async (index: number): Promise<void> => {
      if (index >= handlers.length) return
      const handler = handlers[index]
      const policy = handler.onError ?? defaultInboundErrorPolicy(handler.stage)
      let nextCalled = false

      const next = async (): Promise<void> => {
        if (nextCalled) {
          const err = new Error(
            `onebot: next() called multiple times in inbound handler "${handler.name}"`
          )
          if (!fatal.has) {
            fatal.has = true
            fatal.error = err
          }
          throw err
        }
        nextCalled = true
        await dispatch(index + 1)
      }

      try {
        await handler.handle(ctx, next)
      } catch (err) {
        if (fatal.has) {
          if (err !== fatal.error) {
            this.warn(
              `onebot: inbound handler "${handler.name}" threw during unwind: ${errorMessage(err)}`
            )
          }
          throw fatal.error
        }
        if (policy === "fail-closed") {
          fatal.has = true
          fatal.error = err
          throw err
        }
        this.warn(
          `onebot: inbound handler "${handler.name}" (${handler.stage}) failed (fail-open): ${errorMessage(err)}`
        )
        if (!nextCalled) {
          await dispatch(index + 1)
        }
      }
    }

    try {
      await dispatch(0)
    } finally {
      if (ctx instanceof TurnContextImpl) {
        await ctx.cleanup()
      }
    }
  }

  /** Execute the outbound chain for a conversational/system payload. */
  async runOutbound(ctx: TurnContext, payload: OutboundPayload): Promise<void> {
    const handlers = sortEntries(this.outboundEntries, (h) => OUTBOUND_STAGE_RANK[h.stage])
    const fatal: DownstreamFatalState = { has: false, error: undefined }

    const dispatch = async (index: number): Promise<void> => {
      if (index >= handlers.length) return
      const handler = handlers[index]

      if (
        payload.skipStages.has(handler.stage) ||
        (handler.acceptKinds !== undefined &&
          handler.acceptKinds.length > 0 &&
          !handler.acceptKinds.includes(payload.kind))
      ) {
        await dispatch(index + 1)
        return
      }

      const policy = handler.onError ?? defaultOutboundErrorPolicy(handler.stage)
      let nextCalled = false

      const next = async (): Promise<void> => {
        if (nextCalled) {
          const err = new Error(
            `onebot: next() called multiple times in outbound handler "${handler.name}"`
          )
          if (!fatal.has) {
            fatal.has = true
            fatal.error = err
          }
          throw err
        }
        nextCalled = true
        await dispatch(index + 1)
      }

      try {
        await handler.handle(ctx, payload, next)
      } catch (err) {
        if (fatal.has) {
          if (err !== fatal.error) {
            this.warn(
              `onebot: outbound handler "${handler.name}" threw during unwind: ${errorMessage(err)}`
            )
          }
          throw fatal.error
        }
        if (policy === "fail-closed") {
          fatal.has = true
          fatal.error = err
          throw err
        }
        this.warn(
          `onebot: outbound handler "${handler.name}" (${handler.stage}) failed (fail-open): ${errorMessage(err)}`
        )
        if (!nextCalled) {
          await dispatch(index + 1)
        }
      }
    }

    await dispatch(0)
  }

  /** Find the first registered CommandHandler matching an inbound message event. */
  matchCommand(
    event: OneBotMessageEvent,
    rawEvent: Readonly<Record<string, unknown>>
  ): MatchedCommand | undefined {
    const entries = sortEntryRecords(this.commandEntries)
    let failedHandler: CommandHandler | undefined
    for (const entry of entries) {
      const handler = entry.item
      try {
        const execute = handler.match(event, rawEvent)
        if (execute !== undefined) {
          return { handler, execute, isActive: () => entry.active }
        }
      } catch (err) {
        failedHandler ??= handler
        this.warn(`onebot: command handler "${handler.name}" match failed: ${errorMessage(err)}`)
      }
    }
    if (failedHandler !== undefined) {
      return {
        handler: failedHandler,
        execute: async () => undefined,
        isActive: () => false,
        matchFailed: true
      }
    }
    return undefined
  }

  /** Broadcast an observer callback to all registered observers, isolating failures. */
  async notifyObservers(invoke: (observer: OneBotObserver) => unknown): Promise<void> {
    const observers = this.observerEntries.map((entry) => entry.item)
    const results = observers.map((observer) => {
      try {
        return Promise.resolve(invoke(observer))
      } catch (err) {
        return Promise.reject(err)
      }
    })
    for (const outcome of await Promise.allSettled(results)) {
      if (outcome.status === "rejected") {
        this.warn(`onebot: observer hook failed: ${errorMessage(outcome.reason)}`)
      }
    }
  }

  /** Collect static session-level context fragments from all registered providers. */
  async collectSessionContext(
    event: OneBotMessageEvent,
    rawEvent: Readonly<Record<string, unknown>>
  ): Promise<string | undefined> {
    const providers = sortEntries(this.sessionContextEntries)
    const parts: string[] = []
    for (const provider of providers) {
      try {
        const text = await provider.provide(event, rawEvent)
        if (typeof text === "string") {
          const trimmed = text.trim()
          if (trimmed !== "") parts.push(trimmed)
        }
      } catch (err) {
        this.warn(
          `onebot: session context provider "${provider.name}" failed: ${errorMessage(err)}`
        )
      }
    }
    return parts.length > 0 ? parts.join("\n\n") : undefined
  }

  createOutboundPayload(ctx: TurnContext, input: OutboundInput): OutboundPayload {
    const kind: OutboundKind = input.kind ?? "agent"
    return {
      kind,
      ...(input.text === undefined ? {} : { text: input.text }),
      images: input.images ? [...input.images] : [],
      mentions: input.mentions ? [...input.mentions] : [],
      quote: input.quote ?? false,
      ...(input.forwardNodes === undefined ? {} : { forwardNodes: [...input.forwardNodes] }),
      ...(input.fallbackText === undefined ? {} : { fallbackText: input.fallbackText }),
      ...(input.parts === undefined ? {} : { parts: [...input.parts] }),
      observe: input.observe ?? kind === "agent",
      confirmationContext:
        input.confirmationContext ?? (kind === "agent" ? ctx.getConfirmationContext() : undefined),
      skipStages: new Set(input.skipStages ?? []),
      meta: input.meta ? { ...input.meta } : {}
    }
  }

  private register<T>(list: RegisteredEntry<T>[], item: T): () => void {
    const entry: RegisteredEntry<T> = { seq: ++this.seq, item, active: true }
    list.push(entry)
    return () => {
      if (!entry.active) return
      entry.active = false
      const idx = list.indexOf(entry)
      if (idx !== -1) list.splice(idx, 1)
    }
  }

  private warn(message: string): void {
    this.logger?.warn(message)
  }
}
