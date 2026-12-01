import { CONNECTION_FIELDS, connectionShape, reconnects } from "./connection-fields"
import { registerOneBotStatusGateway } from "./gateway"
import { createModelCatalogReader } from "./model-catalog"
import { OneBotClient } from "./onebot"
import { Config } from "./config"
import type { Context, Volatile } from "@deepseek-ai/cordis"
import type {} from "@deepseek-ai/cordis-plugin-loader"
import type {} from "@deepseek-ai/dsh-settings"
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
export { Config, CONNECTION_FIELDS }
export type {
  OneBotAccessMode,
  OneBotConfig,
  OneBotConfigPatch,
  OneBotEditableConfig,
  OneBotConnectionState,
  OneBotId,
  OneBotInteraction,
  OneBotObserver,
  OneBotReplyDraft,
  OneBotSegment,
  OneBotSendConfirmation,
  OneBotStatus,
  OneBotTransport,
  OneBotTransportStatus,
  OneBotTurn
} from "./types"
export { connectionShape, reconnects } from "./connection-fields"
export {
  createModelCatalogReader,
  type ModelCatalog,
  type ModelRoute
} from "./model-catalog"
export {
  appliesToMode,
  changed,
  fieldOf,
  formatValue,
  groups,
  isConnectionField,
  modelRoute,
  optionKey,
  parseModelRoute,
  parseValue,
  urlSchemeOk,
  type FieldKind,
  type FieldSpec,
  type GroupId,
  type GroupSpec,
  type ModelSelectionPair,
  type TransportMode
} from "./field-schema"
export { registerOneBotStatusGateway } from "./gateway"
export { createOneBotTransport } from "./transport"
export { imageAddressAllowed, imageHostAllowed, saveIncomingImages } from "./images"
export { resolveModelSelection, type ModelSelection } from "./model-selection"
export {
  accessAllowed,
  commandAllowed,
  defaultSegmentedReplyPattern,
  keywordMatched,
  mentionsSelf,
  messageContent,
  quotedMessageId,
  repliesToSelf,
  replySegments,
  segmentedReplyParts,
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
export {
  groupContextKeyOf,
  pageTranscript,
  parseOneBotSessionId,
  transcriptOf,
  type OneBotSessionAdminAction,
  type OneBotSessionActionResult,
  type OneBotSessionHistory,
  type OneBotSessionKind,
  type OneBotSessionList,
  type OneBotSessionSummary,
  type OneBotSessionTarget,
  type OneBotTranscriptItem,
  type StoredSessionEvent
} from "./session-admin"

export function apply(ctx: Context, config: Volatile<OneBotConfig>): void {
  const client = new OneBotClient(ctx, () => config.get())
  let connection = connectionShape(config.get())
  ctx.on("loader/volatile-update", () => {
    const next = connectionShape(config.get())
    const rebuild = reconnects(connection, next)
    connection = next
    if (rebuild) client.restart()
  })
  ctx.inject(["settings"], (sctx) =>
    sctx.effect(() => sctx.settings.configure({ auto: false }, ctx.fiber))
  )
  registerOneBotStatusGateway(ctx, {
    status: () => client.status(),
    models: createModelCatalogReader(ctx),
    sessions: () => client.listSessions(),
    history: (id, before, limit) => client.sessionHistory(id, before, limit),
    action: (id, action) => client.sessionAction(id, action)
  })
  ctx.effect(() => {
    client.start()
    return () => client.stop()
  }, "onebot: WebSocket client")
}
