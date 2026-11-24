import { randomUUID } from "node:crypto"
import type { Context } from "@deepseek-ai/cordis"
import { credentialRef } from "@deepseek-ai/dsh-credentials"
import {
  installModelSelection,
  type AgentHandle,
  type AgentSetup,
  type ModelSelectionRef
} from "@deepseek-ai/dsh-agent"
import type {} from "@deepseek-ai/dsh-agent-default-model"
import { createUserMessage, type ContentBlock } from "@deepseek-ai/dsh-llm"
import { SessionId } from "@deepseek-ai/dsh-session"
import type {} from "@deepseek-ai/dsh-session-persistence"
import { defineTool } from "@deepseek-ai/dsh-tools"
import type {} from "@deepseek-ai/dsh-system-prompt"
import type {} from "@deepseek-ai/dsh-attachment"
import {
  accessAllowed,
  isId,
  isMessageEvent,
  mentionsSelf,
  messageContent,
  messageSegments,
  parseEvent,
  replyAllowed,
  sessionKey,
  type OneBotMessageEvent
} from "./protocol"
import { saveIncomingImages } from "./images"
import { createOneBotTransport, type OneBotTransport } from "./transport"
import type { OneBotConfig, OneBotObserver, OneBotSegment, OneBotTurn } from "./types"

declare module "@deepseek-ai/dsh-llm" {
  interface MessageSourceMap {
    onebot: {
      kind: "onebot"
      form: "notice"
      summary: string
    }
  }
}

interface ReplyCandidate {
  text?: string
  images: string[]
  quote: boolean
}

interface ReplyState {
  active: boolean
  sourceMessageId?: string | number
  candidate?: ReplyCandidate
}

interface SessionEntry {
  handle: AgentHandle
  reply: ReplyState
}

interface AssistantEvent {
  type: string
  data?: {
    message?: {
      content?: readonly { type?: string; text?: string }[]
    }
  }
}

function finalAssistantText(agent: AgentHandle["agent"], fromSeq: number): string | undefined {
  const session = agent.session as
    | { snapshotEvents?: (from?: number) => readonly AssistantEvent[] }
    | undefined
  if (session?.snapshotEvents === undefined) return undefined
  const events = session.snapshotEvents(fromSeq)
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event.type !== "assistant/message") continue
    const content = event.data?.message?.content
    if (!Array.isArray(content) || content.some((block) => block.type === "tool-call")) continue
    const text = content
      .filter((block) => block.type === "text" && typeof block.text === "string")
      .map((block) => block.text)
      .join("")
      .trim()
    if (text !== "") return text
  }
  return undefined
}

export class OneBotClient {
  private readonly transport: OneBotTransport
  private readonly sessions = new Map<string, SessionEntry>()
  private readonly sessionPromises = new Map<string, Promise<SessionEntry>>()
  private readonly queues = new Map<string, Promise<void>>()
  private readonly activeTurns = new Set<OneBotTurn>()
  private readonly seenMessageIds = new Set<string>()
  private readonly seenMessageOrder: string[] = []
  private readonly sentMessageIds = new Set<string>()
  private readonly sentMessageOrder: string[] = []
  private stopped = true

  constructor(
    private readonly ctx: Context,
    private readonly source: () => OneBotConfig
  ) {
    const resolveCredential = async (ref: string): Promise<string | undefined> => {
      const credential = await ctx.get("credentials")?.resolve(credentialRef(ref))
      return credential?.value
    }
    this.transport = createOneBotTransport(
      source,
      (value) => this.receive(value),
      {
        accessToken: () => resolveCredential(source().accessTokenRef),
        webhookSecret: () => resolveCredential(source().webhookSecretRef)
      },
      ctx.logger
    )
  }

  start(): void {
    this.stopped = false
    this.transport.start()
  }

  restart(): void {
    if (!this.stopped) this.transport.restart()
  }

  async stop(): Promise<void> {
    this.stopped = true
    for (const turn of this.activeTurns) this.closeTurn(turn)
    await this.transport.stop()
    await Promise.allSettled(this.queues.values())
    await Promise.allSettled([...this.sessions.values()].map((entry) => entry.handle.dispose()))
    this.sessions.clear()
    this.sessionPromises.clear()
  }

  private async notifyObserver(invoke: (observer: OneBotObserver) => unknown): Promise<void> {
    try {
      const observer: OneBotObserver | undefined = this.ctx.get("onebotObserver")
      if (observer !== undefined) await invoke(observer)
    } catch {
      this.ctx.logger.warn("onebot: observer callback failed")
    }
  }

  private receive(value: unknown): void {
    if (this.stopped) return
    const event = parseEvent(value)
    if (event === undefined) {
      this.ctx.logger.warn("onebot: ignored malformed event")
      return
    }
    const observed = structuredClone(event.raw)
    void this.notifyObserver((observer) => observer.onEvent?.(observed))
    if (!isMessageEvent(event) || event.post_type !== "message") return
    const config = this.source()
    if (!replyAllowed(event, config)) return
    const key = sessionKey(event)
    const interaction = this.ctx.get("onebotInteraction")
    let command
    try {
      command = interaction?.command?.(observed)
    } catch {
      this.ctx.logger.warn("onebot: interaction command classification failed")
      return
    }
    if (command !== undefined) {
      if (event.message_type === "private" && event.sub_type !== "friend") return
      if (!replyAllowed(event, config)) return
      // Group commands must address the bot; private commands are direct by nature.
      if (event.message_type === "group" && !mentionsSelf(event)) return
      if (event.message_id === undefined || this.duplicate(event)) return
      // Start the command in ingress order; only its delivery waits on earlier Agent replies.
      const response = this.runCommand(command)
      this.enqueue(key, async () => {
        const text = await response
        if (
          text &&
          !this.stopped &&
          this.ctx.get("onebotInteraction") === interaction &&
          replyAllowed(event, this.source())
        ) {
          await this.sendReply(event, [{ type: "text", data: { text } }], false)
        }
      })
      return
    }
    if (!accessAllowed(event, config, this.sentMessageIds) || this.duplicate(event)) return
    const text = messageContent(event, config.commandPrefix)
    const imageSources = messageSegments(event)
      .filter((segment) => segment.type === "image")
      .map((segment) =>
        typeof segment.data.url === "string" ? segment.data.url : segment.data.file
      )
      .filter(
        (source): source is string =>
          typeof source === "string" && /^(?:https?:|data:|base64:\/\/)/i.test(source)
      )
    if (text === "" && imageSources.length === 0) return
    this.enqueue(key, async () => {
      if (!accessAllowed(event, this.source(), this.sentMessageIds)) return
      // Persistent host history can retain rendered tool results after the current turn.
      const selection = this.ctx.agentDefaultModel.currentSelection()
      const hooks = this.ctx.get("onebotInteraction")
      const turn =
        this.ctx.get("sessionPersistence") === undefined
          ? await hooks?.openTurn?.(observed, selection)
          : undefined
      if (turn === undefined) {
        if (!this.stopped) await this.run(await this.session(key, event), event, text, imageSources)
        return
      }
      this.activeTurns.add(turn)
      let entry: SessionEntry | undefined
      try {
        if (
          this.stopped ||
          turn.invalidated?.aborted ||
          this.ctx.get("onebotInteraction") !== hooks ||
          this.ctx.get("sessionPersistence") !== undefined
        )
          return
        entry = await this.createSession(`${key}:turn:${randomUUID()}`, event, { turn, selection })
        if (this.ctx.get("onebotInteraction") === hooks) {
          await this.run(entry, event, text, imageSources, turn)
        }
      } finally {
        this.closeTurn(turn)
        await entry?.handle.dispose()
      }
    })
  }

  private async runCommand(
    command: () => Promise<string | undefined>
  ): Promise<string | undefined> {
    try {
      return await command()
    } catch {
      this.ctx.logger.warn("onebot: interaction command failed")
      return undefined
    }
  }

  private closeTurn(turn: OneBotTurn): void {
    if (!this.activeTurns.delete(turn)) return
    try {
      turn.close()
    } catch {
      this.ctx.logger.warn("onebot: interaction turn cleanup failed")
    }
  }

  private duplicate(event: OneBotMessageEvent): boolean {
    if (event.message_id === undefined) return false
    const key = JSON.stringify([
      String(event.self_id),
      event.message_type,
      String(event.message_type === "group" ? event.group_id : event.user_id),
        event.message_type === "private" && event.sub_type === "group" ? String(event.target_id) : null,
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

  private rememberSent(id: string | number): void {
    const key = String(id)
    if (this.sentMessageIds.has(key)) return
    this.sentMessageIds.add(key)
    this.sentMessageOrder.push(key)
    if (this.sentMessageOrder.length > 4096) {
      const oldest = this.sentMessageOrder.shift()
      if (oldest !== undefined) this.sentMessageIds.delete(oldest)
    }
  }

  private enqueue(key: string, execute: () => Promise<void>): void {
    const pending = (this.queues.get(key) ?? Promise.resolve())
      .then(async () => {
        if (!this.stopped) await execute()
      })
      .catch(() => {
        this.ctx.logger.warn("onebot: message handling failed")
      })
      .finally(() => {
        if (this.queues.get(key) === pending) this.queues.delete(key)
      })
    this.queues.set(key, pending)
  }

  private session(key: string, event: OneBotMessageEvent): Promise<SessionEntry> {
    const existing = this.sessions.get(key)
    if (existing !== undefined) return Promise.resolve(existing)
    const pending = this.sessionPromises.get(key)
    if (pending !== undefined) return pending
    const creation = this.createSession(key, event).finally(() => this.sessionPromises.delete(key))
    this.sessionPromises.set(key, creation)
    return creation
  }

  private async createSession(
    key: string,
    event: OneBotMessageEvent,
    isolated?: {
      turn: OneBotTurn
      selection: ReturnType<Context["agentDefaultModel"]["currentSelection"]>
    }
  ): Promise<SessionEntry> {
    if (this.stopped) throw new Error("onebot: client is stopped")
    const selection = isolated?.selection ?? this.ctx.agentDefaultModel.currentSelection()
    const sessionId = SessionId(key)
    const reply: ReplyState = { active: false }
    const setup: AgentSetup = (agentCtx, agent) => {
      const selected: ModelSelectionRef = { current: selection, assembled: undefined }
      installModelSelection(agentCtx, selected)
      const temporaryTarget =
        event.message_type === "private" && event.sub_type === "group"
          ? `, temporary_group_id=${String(event.target_id)}`
          : ""
      agentCtx.systemPrompt.context({
        name: "onebot:message-source",
        order: 100,
        text: `OneBot v11 message source: self_id=${String(event.self_id)}, message_type=${event.message_type}, sub_type=${event.sub_type ?? "unknown"}, user_id=${String(event.user_id)}${event.group_id === undefined ? "" : `, group_id=${String(event.group_id)}`}${temporaryTarget}. Answer normally: the final assistant text is sent once this turn is idle. Call onebot_reply only to add a quote, images, or replace that text.`
      })
      agentCtx.tools.register(this.replyTool(reply))
      if (isolated) {
        if (agentCtx.get("sessionPersistence") !== undefined)
          throw new Error("onebot: isolated turn requires a non-persistent host")
        const { turn } = isolated
        for (const tool of turn.tools)
          agentCtx.tools.register({
            ...tool,
            execute: async (args, exec) => {
              if (!reply.active || turn.invalidated?.aborted || !this.activeTurns.has(turn) || exec.agent !== agent)
                throw new Error("onebot: tool is unavailable outside the owning inbound turn")
              return tool.execute(args, exec)
            }
          })
      }
    }
    const options = {
      agentOptions: { provider: selection.provider, model: selection.model },
      setup
    }
    const persistence = isolated ? undefined : this.ctx.get("sessionPersistence")
    const exists =
      persistence === undefined
        ? false
        : (await persistence.list()).some((snapshot) => snapshot.header.id === sessionId)
    const handle = exists
      ? await this.ctx.agents.resume({ resumeSessionId: sessionId, ...options })
      : await this.ctx.agents.create({ sessionId, meta: { cwd: process.cwd() }, ...options })
    if (this.stopped) {
      await handle.dispose()
      throw new Error("onebot: client is stopped")
    }
    const entry = { handle, reply }
    if (!isolated) this.sessions.set(key, entry)
    return entry
  }

  private replyTool(state: ReplyState) {
    return defineTool({
      name: "onebot_reply",
      description:
        "Set the final reply for the current OneBot turn. Later calls replace the earlier candidate.",
      parameters: {
        text: { type: "string", description: "Reply text. Omit when sending only images." },
        images: {
          type: "array",
          items: { type: "string" },
          description: "Optional image sources accepted by the OneBot implementation."
        },
        quote: {
          type: "boolean",
          description: "Quote the inbound message in the reply. Defaults to true when it has an ID."
        }
      },
      output: {
        schema: { type: "string" },
        render: (_args, value) => [{ type: "text", text: value }]
      },
      execute: async (args) => {
        if (!state.active)
          throw new Error(
            "onebot_reply is only available while processing an inbound OneBot message"
          )
        const images = args.images ?? []
        if ((args.text === undefined || args.text === "") && images.length === 0) {
          throw new Error("onebot_reply requires text or at least one image")
        }
        state.candidate = {
          text: args.text,
          images,
          quote: args.quote !== false && state.sourceMessageId !== undefined
        }
        return "Final OneBot reply queued; a later onebot_reply call in this turn replaces it."
      }
    })
  }

  private async run(
    entry: SessionEntry,
    event: OneBotMessageEvent,
    text: string,
    imageSources: string[],
    turn?: OneBotTurn
  ): Promise<void> {
    const { agent } = entry.handle
    const invalidated = turn?.invalidated
    await agent.whenIdle()
    if (this.stopped) throw new Error("onebot: client is stopped")
    if (invalidated?.aborted) return
    const content: ContentBlock[] = []
    if (text !== "") content.push({ type: "text", text })
    content.push(
      ...(await saveIncomingImages(this.ctx, imageSources, this.source().requestTimeout))
    )
    const memory = turn?.context?.()
    if (memory !== undefined && memory.trim() !== "")
      content.push({ type: "text", text: memory })
    if (this.stopped || invalidated?.aborted) return
    entry.reply.active = true
    entry.reply.candidate = undefined
    entry.reply.sourceMessageId = event.message_id
    const cancel = () => {
      entry.reply.active = false
      entry.reply.candidate = undefined
      agent.cancel({ kind: "hook", reason: "OneBot interaction turn invalidated" })
    }
    invalidated?.addEventListener("abort", cancel, { once: true })
    const fromSeq = agent.session?.seq ?? 0
    try {
      agent.followup(
        createUserMessage({
          content,
          source: {
            kind: "onebot",
            form: "notice",
            summary: `OneBot ${event.message_type} message from ${String(event.user_id)}`
          }
        })
      )
      await agent.whenIdle()
    } finally {
      entry.reply.active = false
      entry.reply.sourceMessageId = undefined
      invalidated?.removeEventListener("abort", cancel)
    }
    const candidate = entry.reply.candidate as ReplyCandidate | undefined
    entry.reply.candidate = undefined
    if (this.stopped || invalidated?.aborted) return
    const fallback =
      candidate === undefined ? finalAssistantText(agent, fromSeq) : undefined
    const reply =
      candidate ??
      (fallback === undefined
        ? undefined
        : { text: fallback, images: [], quote: event.message_id !== undefined })
    if (reply === undefined) return
    const segments: OneBotSegment[] = []
    if (reply.quote && event.message_id !== undefined)
      segments.push({ type: "reply", data: { id: String(event.message_id) } })
    if (reply.text !== undefined && reply.text !== "")
      segments.push({ type: "text", data: { text: reply.text } })
    for (const image of reply.images) segments.push({ type: "image", data: { file: image } })
    await this.sendReply(event, segments, true, turn)
  }

  private async sendReply(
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
    const result = await this.transport.request(send.action, send.params, turn?.invalidated)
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
    void this.notifyObserver((observer) =>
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
}
