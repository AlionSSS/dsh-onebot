import { Service, type Context } from "@deepseek-ai/cordis"
import type { OneBotObserver } from "../protocol/types"
import type { MessagePipeline } from "./pipeline"
import type {
  CommandHandler,
  InboundHandler,
  OutboundHandler,
  SessionContextProvider
} from "./types"

/**
 * Cordis Service exposing the unified `onebotPipeline` extension surface.
 *
 * Extending `Service` enables Cordis context tracking so `this.ctx` always points
 * to the calling plugin's Context. Every `use*` method binds its cleanup through
 * `this.ctx.effect(...)`, guaranteeing automatic disposal on plugin unload or hot reload.
 */
export class OneBotPipelineService extends Service {
  constructor(
    ctx: Context,
    private readonly pipeline: MessagePipeline
  ) {
    super(ctx, "onebotPipeline")
  }

  /** Register a read-only wire observer (broadcast on every inbound event and confirmed agent send). */
  useObserver(observer: OneBotObserver): () => void {
    const dispose = this.ctx.effect(() => this.pipeline.useObserver(observer), "onebot: observer")
    return () => {
      void dispose()
    }
  }

  /** Register a control-plane command handler (preempt or serial, bypasses outbound pipeline). */
  useCommand(handler: CommandHandler): () => void {
    const dispose = this.ctx.effect(
      () => this.pipeline.useCommand(handler),
      `onebot: command ${handler.name}`
    )
    return () => {
      void dispose()
    }
  }

  /** Register an inbound pipeline handler executed inside SerialQueue. */
  useInbound(handler: InboundHandler): () => void {
    const dispose = this.ctx.effect(
      () => this.pipeline.useInbound(handler),
      `onebot: inbound ${handler.name}`
    )
    return () => {
      void dispose()
    }
  }

  /** Register an outbound pipeline handler for conversational/system replies. */
  useOutbound(handler: OutboundHandler): () => void {
    const dispose = this.ctx.effect(
      () => this.pipeline.useOutbound(handler),
      `onebot: outbound ${handler.name}`
    )
    return () => {
      void dispose()
    }
  }

  /** Register a session-level static System Prompt context provider (preserves KV cache). */
  useSessionContext(provider: SessionContextProvider): () => void {
    const dispose = this.ctx.effect(
      () => this.pipeline.useSessionContext(provider),
      `onebot: session-context ${provider.name}`
    )
    return () => {
      void dispose()
    }
  }
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    onebotPipeline: OneBotPipelineService
  }
}
