import { CONNECTION_FIELDS, connectionShape, reconnects } from "./config/connection-fields"
import { registerOneBotStatusGateway } from "./gateway"
import { createModelCatalogReader } from "./config/model-catalog"
import { OneBotClient } from "./conversation/client"
import { OneBotPipelineService } from "./pipeline/service"
import { Config } from "./config/config"
import type { Context, Volatile } from "@deepseek-ai/cordis"
import type {} from "@deepseek-ai/cordis-plugin-loader"
import type {} from "@deepseek-ai/dsh-settings"
import type { OneBotConfig } from "./config/fields"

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
export { FIELD_SPECS, COMMAND_ROLES, defaultSegmentedReplyPattern } from "./config/fields"
export type { CommandRole } from "./config/fields"
export type { OneBotReplyMode, OneBotConfig } from "./config/fields"
export type {
  OneBotCommandReply,
  OneBotConnectionState,
  OneBotForwardNode,
  OneBotId,
  OneBotLocaleLabel,
  OneBotObserver,
  OneBotSegment,
  OneBotSendConfirmation,
  OneBotStatus,
  OneBotTransportMode,
  OneBotTransportStatus
} from "./protocol/types"
export { connectionShape, reconnects } from "./config/connection-fields"
export {
  createModelCatalogReader,
  type ModelCatalog,
  type ModelRoute
} from "./config/model-catalog"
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
} from "./config/field-schema"
export { registerOneBotStatusGateway } from "./gateway"
export { createOneBotTransport } from "./protocol/transport"
export { SerialQueue } from "./conversation/serial-queue"
export { MessagePipeline } from "./pipeline/pipeline"
export { OneBotPipelineService } from "./pipeline/service"
export {
  INBOUND_STAGES,
  OUTBOUND_STAGES,
  createAttrKey,
  type AttrKey,
  type CommandExecutionMode,
  type CommandHandler,
  type CreateTurnContextOptions,
  type ErrorPolicy,
  type InboundHandler,
  type InboundStage,
  type MatchedCommand,
  type Next,
  type OutboundHandler,
  type OutboundInput,
  type OutboundKind,
  type OutboundPayload,
  type OutboundStage,
  type PipelineLogger,
  type PromptState,
  type PromptToolGroup,
  type SessionContextProvider,
  type TurnContext
} from "./pipeline/types"
export { imageAddressAllowed, imageHostAllowed, saveIncomingImages } from "./conversation/images"
export {
  hasMutableRoute,
  pinModelSelection,
  resolveModelSelection,
  type ModelSelection
} from "./config/model-selection"
export { ensureSystemRoleDefault, type SystemRoleOutcome } from "./config/provider-compat"
export {
  replyTriggered,
  commandAllowed,
  commandRoleAllowed,
  keywordMatched,
  mentionsSelf,
  messageContent,
  quotedMessageId,
  repliesToSelf,
  replySegments,
  segmentedReplyParts,
  senderLabel,
  sessionKey
} from "./protocol/protocol"
export {
  sessionControlOf,
  sessionStorageRoot,
  type SessionControlAction
} from "./conversation/session-control"
export { messageEventSeq, type LoggedSessionEvent } from "./conversation/session-surface"
export { groupContextKeyOf } from "./conversation/group-context"
export {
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
} from "./conversation/session-admin"
export {
  SESSION_WORKSPACE_TITLE,
  archiveSessionFromSidebar,
  attachMissingSessions,
  attachSessionToWorkspace,
  detachOrphanedSessions,
  ensureSessionWorkspace,
  sessionTitleOf,
  sessionWorkspaceDirectory,
  type SessionWorkspace,
  type SessionWorkspaceRegistry,
  type StoredConversation
} from "./conversation/session-workspace"

export function apply(ctx: Context, config: Volatile<OneBotConfig>): void {
  const client = new OneBotClient(ctx, () => config.get())
  new OneBotPipelineService(ctx, client.pipeline)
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
  // Stored sessions can be read only once persistence is mounted, and the
  // regroup needs the workspace service; both may appear after this plugin
  // applies, so wait for them instead of racing the startup order.
  ctx.inject(["sessionPersistence", "workspaceRegistry"], () => {
    void client.regroupStoredSessions()
  })
  registerOneBotStatusGateway(ctx, {
    status: () => client.status(),
    models: createModelCatalogReader(ctx),
    tools: async () => client.toolCatalog(),
    sessions: () => client.listSessions(),
    history: (id, before, limit) => client.sessionHistory(id, before, limit),
    action: (id, action) => client.sessionAction(id, action)
  })
  ctx.effect(() => {
    client.start()
    return () => client.stop()
  }, "onebot: WebSocket client")
}
