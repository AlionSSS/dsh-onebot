import type { Context } from "@deepseek-ai/cordis"
import { createRequire } from "node:module"
import {
  commandAllowed,
  isId,
  isMessageEvent,
  messageContent,
  parseEvent,
  quotedMessageId,
  replyAllowed,
  replyTriggered,
  sessionKey,
  stampedSender,
  type OneBotMessageEvent
} from "../protocol/protocol"
import { saveIncomingImages } from "./images"
import { GroupContext } from "./group-context"
import { OneBotSender } from "./sender"
import { SerialQueue } from "./serial-queue"
import { SessionManager, chatKeyOf } from "./session-manager"
import {
  parseOneBotSessionId,
  type OneBotSessionActionResult,
  type OneBotSessionAdminAction,
  type OneBotSessionHistory,
  type OneBotSessionList
} from "./session-admin"
import { createOneBotTransport, type OneBotTransport } from "../protocol/transport"
import type { OneBotToolCatalog } from "../gateway"
import type { OneBotConfig } from "../config/fields"
import type { OneBotCommandReply, OneBotSegment, OneBotStatus } from "../protocol/types"
import { MessagePipeline } from "../pipeline/pipeline"
import {
  createAgentTerminalHandler,
  createContextEnrichHandler,
  createOneBotDeliverHandler,
  createReplyFormatHandler,
  createSessionControlCommand,
  createTriggerGateHandler,
  describeChat
} from "../pipeline/builtin-handlers"

/** Package version, read from the shipped package.json so the two can never drift. */
const { version: packageVersion } = createRequire(import.meta.url)("../package.json") as {
  version: string
}

export class OneBotClient {
  readonly pipeline: MessagePipeline
  private readonly transport: OneBotTransport
  private readonly queue: SerialQueue
  private readonly groupContext: GroupContext
  private readonly sender: OneBotSender
  private readonly sessionManager: SessionManager
  private readonly seenMessageIds = new Set<string>()
  private readonly seenMessageOrder: string[] = []
  /** Bot account seen on the wire; reverse handshakes and events both carry it. */
  private selfId: string | undefined
  private stopController: AbortController | undefined
  private stopped = true

  constructor(
    private readonly ctx: Context,
    private readonly source: () => OneBotConfig
  ) {
    const warn = (message: string): void => this.warnVisible(message)
    const trace = (message: string): void => this.trace(message)

    this.pipeline = new MessagePipeline({ warn })
    this.transport = createOneBotTransport(
      source,
      (value) => this.receive(value),
      {
        accessToken: async () => source().accessToken.trim() || undefined,
        reverseAccessToken: async () => source().reverseAccessToken.trim() || undefined
      },
      ctx.logger
    )
    this.queue = new SerialQueue(warn)
    this.groupContext = new GroupContext({
      loadImages: async (sources) =>
        (
          await saveIncomingImages(
            ctx,
            sources,
            this.source().requestTimeout,
            this.source().imageHosts
          )
        ).map((block) => block.attachment),
      warn
    })
    this.sender = new OneBotSender({
      request: (action, params, signal) => this.transport.request(action, params, signal),
      warn,
      notify: (invoke) => this.pipeline.notifyObservers(invoke)
    })
    this.sessionManager = new SessionManager({
      ctx,
      source,
      pipeline: this.pipeline,
      warnVisible: warn,
      trace
    })

    const builtinDeps = {
      ctx,
      source,
      sender: this.sender,
      sessionManager: this.sessionManager,
      groupContext: this.groupContext,
      quotedContext: (event: OneBotMessageEvent, signal?: AbortSignal) =>
        this.quotedContext(event, signal),
      trace,
      traceDrop: (event: OneBotMessageEvent, reason: string) => this.traceDrop(event, reason),
      warnVisible: warn
    }

    this.pipeline.useCommand(createSessionControlCommand(builtinDeps))
    this.pipeline.useInbound(createTriggerGateHandler(builtinDeps))
    this.pipeline.useInbound(createContextEnrichHandler(builtinDeps))
    this.pipeline.useInbound(createAgentTerminalHandler(builtinDeps))
    this.pipeline.useOutbound(createReplyFormatHandler(builtinDeps))
    this.pipeline.useOutbound(createOneBotDeliverHandler(builtinDeps))
  }

  start(): void {
    this.stopped = false
    this.stopController = new AbortController()
    this.sender.start()
    this.sessionManager.start()
    this.transport.start()
  }

  restart(): void {
    if (!this.stopped) this.transport.restart()
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.stopController?.abort("onebot: client stopped")
    this.stopController = undefined
    this.sender.stop()
    this.queue.close()
    await this.transport.stop()
    await this.queue.idle()
    await this.sessionManager.stop()
    this.groupContext.clear()
  }

  /** Live facts for the settings page; reading it never changes state. */
  status(): OneBotStatus {
    const transport = this.transport.status()
    const groupContext = this.groupContext.stats()
    return {
      transport: this.source().transport,
      state: transport.state,
      connectedAt: transport.connectedAt,
      lastError: transport.lastError,
      selfId: this.selfId,
      sessions: this.sessionManager.size,
      groupContextGroups: groupContext.groups,
      groupContextMessages: groupContext.messages,
      version: packageVersion
    }
  }

  regroupStoredSessions(): Promise<void> {
    return this.sessionManager.regroupStoredSessions()
  }

  toolCatalog(): OneBotToolCatalog {
    return this.sessionManager.toolCatalog()
  }

  listSessions(): Promise<OneBotSessionList> {
    return this.sessionManager.listSessions()
  }

  sessionHistory(id: string, before?: number, limit = 50): Promise<OneBotSessionHistory> {
    return this.sessionManager.sessionHistory(id, before, limit)
  }

  /** Archive one conversation so the next message starts a fresh session. */
  sessionAction(id: string, action: OneBotSessionAdminAction): Promise<OneBotSessionActionResult> {
    if (parseOneBotSessionId(id) === undefined) {
      return Promise.reject(new Error("unknown OneBot session"))
    }
    return this.queue.serial(chatKeyOf(id), async () => {
      const archived = await this.sessionManager.archiveSession(id)
      return { action, archived }
    })
  }

  /**
   * Report a failure the administrator must be able to read later. The host
   * keeps its logger in a ring buffer that the launcher never sees, so the
   * process stderr carries the same line into the runtime log.
   */
  private warnVisible(message: string): void {
    this.ctx.logger.warn(message)
    console.warn(`[onebot] ${message}`)
  }

  /** One stderr line for a step the host would otherwise keep in memory only. */
  private trace(message: string): void {
    console.warn(`[onebot] ${message}`)
  }

  /**
   * One stderr line per inbound message.
   *
   * Nothing else in the adapter records an event that produced no reply, and
   * the host logger never reaches a file: without this line a swallowed
   * message and a message the platform never forwarded look the same.
   */
  private traceIngress(event: OneBotMessageEvent): void {
    console.warn(`[onebot] ingress ${describeChat(event)} msg=${event.message_id ?? "-"}`)
  }

  /** One stderr line explaining why an inbound message ran no turn. */
  private traceDrop(event: OneBotMessageEvent, reason: string): void {
    console.warn(
      `[onebot] dropped ${describeChat(event)} msg=${event.message_id ?? "-"}: ${reason}`
    )
  }

  private receive(value: unknown): void {
    if (this.stopped) return
    const event = parseEvent(value)
    if (event === undefined) {
      this.warnVisible("onebot: ignored malformed event")
      return
    }
    // Create one canonical rawEvent clone shared across observers, commands, and TurnContext.
    const observed = structuredClone(event.raw)
    void this.pipeline.notifyObservers((observer) => observer.onEvent?.(observed))

    // Every wire event names the account it belongs to.
    if ("self_id" in event && isId(event.self_id)) this.selfId = String(event.self_id)
    if (
      event.post_type === "notice" &&
      event.notice_type === "notify" &&
      event.sub_type === "poke"
    ) {
      const hasGroup = isId(event.group_id)
      const chat = hasGroup
        ? `group ${String(event.group_id)}`
        : `private ${isId(event.user_id) ? String(event.user_id) : "-"}`
      const actorValue = hasGroup
        ? event.user_id
        : isId(event.sender_id)
          ? event.sender_id
          : event.user_id
      const actor = isId(actorValue) ? String(actorValue) : "-"
      const target = isId(event.target_id) ? String(event.target_id) : "-"
      this.trace(`notice poke ${chat} actor=${actor} target=${target}`)
    }
    if (!isMessageEvent(event) || event.post_type !== "message") return
    this.traceIngress(event)

    const config = this.source()
    if (!replyAllowed(event, config)) {
      this.traceDrop(event, "chat is not allowed to talk to this account")
      return
    }

    const key = sessionKey(event)
    const parentSignal = this.stopController?.signal

    // Governance off leaves every slash line to the ordinary chat path.
    if (config.commandGovernance) {
      const matched = this.pipeline.matchCommand(event, observed)
      if (matched !== undefined) {
        if (matched.matchFailed) {
          this.traceDrop(event, `command "${matched.handler.name}" match failed`)
          return
        }
        if (event.message_type === "private" && event.sub_type !== "friend") {
          this.traceDrop(event, "private command outside a friend chat")
          return
        }
        if (!commandAllowed(event, config)) {
          this.traceDrop(event, "command not allowed in this chat")
          return
        }
        // Plugin commands are authorized by the plugin that provides them; the
        // adapter only decides which chats see them at all.
        if (event.message_id === undefined || this.duplicate(event)) {
          this.traceDrop(
            event,
            event.message_id === undefined ? "command without id" : "duplicate id"
          )
          return
        }
        if (matched.handler.execution === "preempt") {
          // Start preemptive commands immediately before queueing so they can abort in-flight turns;
          // only direct control-plane delivery waits in the per-chat queue.
          const response = this.runCommand(matched.handler.name, matched.execute)
          this.queue.enqueue(key, async () => {
            const reply = await response
            if (
              reply !== undefined &&
              !this.stopped &&
              matched.isActive() &&
              replyAllowed(event, this.source())
            ) {
              await this.sender.deliverCommandReply(event, reply, parentSignal)
            }
          })
        } else {
          this.queue.enqueue(key, async () => {
            if (this.stopped || !matched.isActive()) return
            const reply = await this.runCommand(matched.handler.name, matched.execute)
            if (
              reply !== undefined &&
              !this.stopped &&
              matched.isActive() &&
              replyAllowed(event, this.source())
            ) {
              await this.sender.deliverCommandReply(event, reply, parentSignal)
            }
          })
        }
        return
      }
    }

    if (this.duplicate(event)) {
      this.traceDrop(event, "duplicate id")
      return
    }

    const triggered = replyTriggered(event, config, this.sender.sentMessageIds)
    // Unaddressed group messages still enter the queue when groupContextEnabled is on
    // so the gate stage can record them into groupContext in arrival order before returning.
    if (!triggered && !config.groupContextEnabled) return
    // A turn still running at this key means the message waits for it; a stuck
    // predecessor is exactly what makes a reply arrive late or never.
    if (triggered && this.queue.busy(key)) {
      console.warn(`[onebot] queued behind an unfinished turn: ${key}`)
    }

    this.queue.enqueue(key, async () => {
      if (this.stopped) return
      const turnCtx = this.pipeline.createTurnContext({
        sessionKey: key,
        event,
        rawEvent: observed,
        parentSignal
      })
      await this.pipeline.runInbound(turnCtx)
    })
  }

  private async runCommand(
    name: string,
    execute: () => Promise<OneBotCommandReply | undefined>
  ): Promise<OneBotCommandReply | undefined> {
    try {
      return await execute()
    } catch (error) {
      this.ctx.logger.warn(
        `onebot: command "${name}" failed: ${error instanceof Error ? error.message : String(error)}`
      )
      return undefined
    }
  }

  private duplicate(event: OneBotMessageEvent): boolean {
    if (event.message_id === undefined) return false
    const key = JSON.stringify([
      String(event.self_id),
      event.message_type,
      String(event.message_type === "group" ? event.group_id : event.user_id),
      event.message_type === "private" && event.sub_type === "group"
        ? String(event.target_id)
        : null,
      String(event.message_id)
    ])
    if (this.seenMessageIds.has(key)) return true
    this.seenMessageIds.add(key)
    this.seenMessageOrder.push(key)
    if (this.seenMessageOrder.length > 4096) {
      const oldest = this.seenMessageOrder.shift()
      if (oldest !== undefined) this.seenMessageIds.delete(oldest)
    }
    return false
  }

  /**
   * Resolve the message the sender quoted via `get_msg`. Platforms that omit the
   * API or return no usable content leave the `[reply:id]` marker in place.
   */
  private async quotedContext(
    event: OneBotMessageEvent,
    signal?: AbortSignal
  ): Promise<string | undefined> {
    const id = quotedMessageId(event)
    if (id === undefined) return undefined
    try {
      const result = await this.transport.request(
        "get_msg",
        { message_id: id },
        signal ?? this.stopController?.signal
      )
      const data = result?.data
      if (data === null || typeof data !== "object") return undefined
      const record = data as Record<string, unknown>
      const sender =
        record.sender !== null && typeof record.sender === "object"
          ? (record.sender as Record<string, unknown>)
          : undefined
      const senderId = sender?.user_id ?? record.user_id
      if (typeof senderId !== "string" && typeof senderId !== "number") return undefined
      const message = record.message ?? record.raw_message
      if (typeof message !== "string" && !Array.isArray(message)) return undefined
      const quoted: OneBotMessageEvent = {
        post_type: "message",
        message_type: event.message_type,
        self_id: event.self_id,
        user_id: senderId,
        ...(event.group_id === undefined ? {} : { group_id: event.group_id }),
        message: message as string | OneBotSegment[],
        raw_message: "",
        raw: { sender }
      }
      const body = messageContent(quoted)
      if (body === "") return undefined
      const at = typeof record.time === "number" ? record.time * 1000 : Date.now()
      return `\n<Quoted Message>\n${stampedSender(quoted, at)}: ${body}\n</Quoted Message>\n`
    } catch (error) {
      this.ctx.logger.warn(
        `onebot: quoted message unavailable: ${error instanceof Error ? error.message : String(error)}`
      )
      return undefined
    }
  }
}
