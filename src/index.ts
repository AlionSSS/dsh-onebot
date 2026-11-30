import type { Context, Volatile } from "@deepseek-ai/cordis"
import { Config } from "./config"
import { registerOneBotConfigGateway } from "./gateway"
import { OneBotClient } from "./onebot"
import type { OneBotConfig } from "./types"

export const name = "onebot"
export const inject = [
  "agentDefaultModel",
  "agents",
  "attachments",
  "systemPrompt",
  "tools",
  "webServer"
]
export { Config }
export type {
  OneBotAccessMode,
  OneBotConfig,
  OneBotConfigPatch,
  OneBotEditableConfig,
  OneBotId,
  OneBotInteraction,
  OneBotObserver,
  OneBotSegment,
  OneBotSendConfirmation,
  OneBotTransport,
  OneBotTurn
} from "./types"
export { registerOneBotConfigGateway } from "./gateway"
export { imageAddressAllowed, imageHostAllowed, saveIncomingImages } from "./images"
export { resolveModelSelection, type ModelSelection } from "./model-selection"
export {
  accessAllowed,
  commandAllowed,
  keywordMatched,
  mentionsSelf,
  messageContent,
  repliesToSelf,
  replySegments,
  senderLabel,
  sessionKey
} from "./protocol"
export {
  dropStoredSession,
  escapeSessionDirectory,
  sessionControlOf,
  sessionStorageRoot,
  type DroppedSession,
  type SessionControlAction
} from "./session-control"
export { messageEventSeq, type LoggedSessionEvent } from "./volatile-context"

export function apply(ctx: Context, config: Volatile<OneBotConfig>): void {
  const client = new OneBotClient(ctx, () => config.get())
  ctx.on("loader/volatile-update", () => client.restart())
  ctx.inject(["settings"], (sctx) =>
    sctx.effect(() => sctx.settings.configure({ auto: false }, ctx.fiber))
  )
  registerOneBotConfigGateway(ctx, { source: () => config.get() })
  ctx.effect(() => {
    client.start()
    return () => client.stop()
  }, "onebot: WebSocket client")
}
