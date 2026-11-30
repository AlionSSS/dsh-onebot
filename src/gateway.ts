import type { IncomingMessage, ServerResponse } from "node:http"
import type { Context } from "@deepseek-ai/cordis"
import type { OneBotStatus } from "./types"

/** Read-only endpoint the settings page polls; configuration writes never pass here. */
export const ONEBOT_STATUS_PATH = "/onebot/api"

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
 * Serve the live connection status to the browser half.
 * @param ctx - host plugin context.
 * @param read - current snapshot; called per request, never cached.
 */
export function registerOneBotStatusGateway(ctx: Context, read: () => OneBotStatus): void {
  ctx.inject(["webServer"], (sctx) =>
    sctx.effect(
      () =>
        sctx.webServer.register({
          kind: "prefix",
          path: ONEBOT_STATUS_PATH,
          handler: (request, response) => handleRequest(request, response, read)
        }),
      "onebot: status API"
    )
  )
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  read: () => OneBotStatus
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
  if (method !== "status") {
    writeJson(response, 404, failure("not-found", "unknown OneBot status method"))
    return
  }
  // Drain the (empty) body so the socket can be reused by the next poll.
  request.resume()
  try {
    writeJson(response, 200, success(read()))
  } catch (error) {
    writeJson(
      response,
      500,
      failure("unavailable", error instanceof Error ? error.message : String(error))
    )
  }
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

function writeJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" })
  response.end(JSON.stringify(body))
}
