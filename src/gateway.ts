import type { IncomingMessage, ServerResponse } from "node:http"
import type { Context } from "@deepseek-ai/cordis"
import type { ModelCatalog } from "./config/model-catalog"
import type {
  OneBotSessionAdminAction,
  OneBotSessionActionResult,
  OneBotSessionHistory,
  OneBotSessionList
} from "./conversation/session-admin"
import type { OneBotStatus } from "./protocol/types"

/** Read-only and administrator endpoints of the settings page. */
export const ONEBOT_STATUS_PATH = "/onebot/api"

/** One tool the settings page can list by name. */
export interface OneBotToolInfo {
  readonly name: string
  readonly description: string
}

/** A locale entry a plugin registered, resolved by the browser half. */
export interface OneBotLocaleLabel {
  readonly namespace: string
  readonly key: string
}

/** One plugin-contributed group of builtin tools in the settings catalog. */
export interface OneBotBuiltinToolGroup {
  readonly plugin?: string
  readonly label?: OneBotLocaleLabel
  readonly tools: readonly OneBotToolInfo[]
}

/** Host globals the allowlist can mask, plus adapter-builtin tools it cannot. */
export interface OneBotToolCatalog {
  readonly tools: readonly OneBotToolInfo[]
  readonly builtin: readonly OneBotToolInfo[]
  /** Display name of the plugin that provides the builtin tools, when known. */
  readonly builtinPlugin?: string
  /** Sidebar label of that plugin, so both surfaces show the same localized name. */
  readonly builtinPluginLabel?: OneBotLocaleLabel
  /** Per-plugin grouped builtin tools observed across turns. */
  readonly builtinGroups?: readonly OneBotBuiltinToolGroup[]
}

/** Facts and administrator actions the browser half asks for. */
export interface OneBotGatewayReaders {
  /** Live connection snapshot; called per request, never cached here. */
  readonly status: () => OneBotStatus
  /** Model routes the bot can be pinned to. */
  readonly models: () => Promise<ModelCatalog>
  /** Tool catalog the allowlist picker renders. */
  readonly tools: () => Promise<OneBotToolCatalog>
  /** Stored OneBot conversations, newest first. */
  readonly sessions: () => Promise<OneBotSessionList>
  /** One page of a stored conversation. */
  readonly history: (id: string, before?: number, limit?: number) => Promise<OneBotSessionHistory>
  /** Destroy or rebuild one conversation. */
  readonly action: (id: string, action: OneBotSessionAdminAction) => Promise<OneBotSessionActionResult>
}

interface WebServer {
  register(route: {
    kind: "prefix"
    path: string
    handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>
  }): () => void
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    webServer: WebServer
  }
}

/**
 * Serve the live connection status and model catalog to the browser half.
 * @param ctx - host plugin context.
 * @param readers - the read-only facts this route exposes.
 */
export function registerOneBotStatusGateway(ctx: Context, readers: OneBotGatewayReaders): void {
  ctx.inject(["webServer"], (sctx) =>
    sctx.effect(
      () =>
        sctx.webServer.register({
          kind: "prefix",
          path: ONEBOT_STATUS_PATH,
          handler: (request, response) => handleRequest(request, response, readers)
        }),
      "onebot: status API"
    )
  )
}

const maxBodyBytes = 32 * 1024
const readMethods = new Set(["status", "models", "tools"])
const writeMethods = new Set(["sessions", "history", "session-action"])

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  readers: OneBotGatewayReaders
): Promise<void> {
  if (request.method !== "POST")
    return writeJson(response, 405, failure("method-not-allowed", "POST only"))
  const contentType = request.headers["content-type"]
  if (
    typeof contentType !== "string" ||
    !contentType.toLowerCase().startsWith("application/json")
  ) {
    return writeJson(response, 415, failure("unsupported-media-type", "application/json required"))
  }
  if (!trusted(request)) {
    return writeJson(
      response,
      403,
      failure("forbidden-origin", "trusted same-origin request required")
    )
  }
  const pathname = new URL(request.url ?? "/", "http://dsh.internal").pathname
  const method = pathname.startsWith(`${ONEBOT_STATUS_PATH}/`)
    ? pathname.slice(ONEBOT_STATUS_PATH.length + 1)
    : ""
  if (!readMethods.has(method) && !writeMethods.has(method)) {
    writeJson(response, 404, failure("not-found", "unknown OneBot method"))
    return
  }
  if (readMethods.has(method)) {
    // Drain the (empty) body so the socket can be reused by the next poll.
    request.resume()
    try {
      writeJson(
        response,
        200,
        success(
          method === "status"
            ? readers.status()
            : method === "models"
              ? await readers.models()
              : await readers.tools()
        )
      )
    } catch (error) {
      writeJson(
        response,
        500,
        failure("unavailable", error instanceof Error ? error.message : String(error))
      )
    }
    return
  }
  let payload: unknown
  try {
    payload = await readJsonBody(request)
  } catch (error) {
    writeJson(response, 400, failure("invalid-request", error instanceof Error ? error.message : String(error)))
    return
  }
  const fields = payload !== null && typeof payload === "object" ? (payload as Record<string, unknown>) : {}
  if (method === "sessions") {
    try {
      writeJson(response, 200, success(await readers.sessions()))
    } catch (error) {
      writeJson(response, 500, failure("unavailable", errorText(error)))
    }
    return
  }
  let requestBody:
    | { readonly kind: "history"; readonly id: string; readonly before?: number; readonly limit?: number }
    | { readonly kind: "action"; readonly id: string; readonly action: OneBotSessionAdminAction }
  try {
    if (typeof fields.id !== "string" || fields.id === "") throw new Error("id is required")
    if (method === "history") {
      const before = optionalInteger(fields.before, "before")
      const limit = optionalInteger(fields.limit, "limit")
      requestBody = {
        kind: "history",
        id: fields.id,
        ...(before === undefined ? {} : { before }),
        ...(limit === undefined ? {} : { limit })
      }
    } else {
      if (fields.action !== "new") throw new Error("action must be new")
      requestBody = { kind: "action", id: fields.id, action: fields.action }
    }
  } catch (error) {
    writeJson(response, 400, failure("invalid-request", errorText(error)))
    return
  }
  try {
    writeJson(
      response,
      200,
      success(
        requestBody.kind === "history"
          ? await readers.history(requestBody.id, requestBody.before, requestBody.limit)
          : await readers.action(requestBody.id, requestBody.action)
      )
    )
  } catch (error) {
    writeJson(response, 500, failure("unavailable", errorText(error)))
  }
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.byteLength
    if (size > maxBodyBytes) throw new Error("request body too large")
    chunks.push(buffer)
  }
  if (size === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown
  } catch {
    throw new Error("invalid JSON body")
  }
}

function optionalInteger(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error(`${name} must be a non-negative integer`)
  return value
}

function trusted(request: IncomingMessage): boolean {
  const host = request.headers.host
  const origin = request.headers.origin
  return (
    host !== undefined &&
    isLoopbackHost(host) &&
    request.headers["sec-fetch-site"] !== "cross-site" &&
    (origin === undefined || new URL(origin).host === host)
  )
}

function isLoopbackHost(authority: string): boolean {
  try {
    const hostname = new URL(`http://${authority}`).hostname
    if (hostname === "localhost" || hostname === "[::1]") return true
    const parts = hostname.split(".")
    return (
      parts.length === 4 &&
      parts[0] === "127" &&
      parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
    )
  } catch {
    return false
  }
}

function success(value: unknown): { ok: true; value: unknown } {
  return { ok: true, value }
}

function failure(
  code: string,
  message: string
): { ok: false; error: { code: string; message: string } } {
  return { ok: false, error: { code, message } }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function writeJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" })
  response.end(JSON.stringify(body))
}
