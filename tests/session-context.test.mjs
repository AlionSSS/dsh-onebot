import assert from "node:assert/strict"
import { once } from "node:events"
import { test } from "node:test"
import { Context } from "@deepseek-ai/cordis"
import { WebSocketServer } from "ws"
import * as plugin from "../lib/index.js"

await test("sessionContext is lazily fetched on first user message, cached across turns, and refreshed after compaction", async (t) => {
  const ctx = new Context()
  const upstream = new WebSocketServer({ port: 0, host: "127.0.0.1" })
  t.after(async () => {
    await ctx.fiber.dispose()
    upstream.close()
  })
  await once(upstream, "listening")

  const sections = []
  let sessionEvents = []
  const capturedSystemText = []

  ctx.provide("agentDefaultModel", {
    currentSelection: () => ({ provider: "test", model: "test" })
  })
  ctx.provide("systemPrompt", {})
  ctx.provide("tools", {})
  ctx.provide("attachments", {
    imageLimits: { maxImagesPerMessage: 4, maxImageBytes: 1024 * 1024, maxMessageImageBytes: 4 * 1024 * 1024 },
    async validateImage() {},
    async saveImage() { return { attachmentId: "sha256:test", mediaType: "image/png", width: 1, height: 1, bytes: 1 } }
  })
  ctx.provide("webServer", { register() { return () => {} } })
  ctx.provide("sessionPersistence", { async list() { return [] } })
  ctx.provide("agents", {
    async create(options) {
      const agentCtx = new Context()
      agentCtx.provide("systemPrompt", {
        context() {},
        section(sec) { sections.push(sec) }
      })
      agentCtx.provide("tools", { register() { return () => {} } })
      options.setup(agentCtx)
      return {
        agent: {
          get session() {
            return { seq: sessionEvents.length, snapshotEvents: () => sessionEvents }
          },
          async whenIdle() {},
          followup() {
            const memSec = sections.find((s) => s.name === "onebot:session-memory")
            capturedSystemText.push(memSec ? memSec.text() : "")
            sessionEvents = [
              ...sessionEvents,
              { type: "assistant/message", seq: sessionEvents.length + 1, data: { message: { content: [{ type: "text", text: "ok" }] } } }
            ]
          }
        },
        async dispose() {}
      }
    }
  })

  let sessionContextCalls = 0
  ctx.plugin({
    name: "test-session-context-provider",
    inject: ["onebotPipeline"],
    apply(pctx) {
      pctx.onebotPipeline.useSessionContext({
        name: "test:memory",
        async provide() {
          sessionContextCalls += 1
          return `pinned-memory-v${sessionContextCalls}`
        }
      })
    }
  })

  const { port } = upstream.address()
  let socket
  const connected = new Promise((resolve) => {
    upstream.once("connection", (ws) => {
      socket = ws
      ws.on("message", (raw) => {
        const frame = JSON.parse(Buffer.from(raw).toString("utf8"))
        if (frame.action === "send_private_msg") {
          ws.send(JSON.stringify({ status: "ok", retcode: 0, data: { message_id: 900 + sessionContextCalls }, echo: frame.echo }))
        }
      })
      resolve()
    })
  })

  ctx.plugin(plugin, {
    transport: "forward-ws",
    url: `ws://127.0.0.1:${port}`,
    privateAccessMode: "disabled",
    groupAccessMode: "disabled"
  })
  await connected

  const sendMsg = (id, text) => {
    const replied = new Promise((resolve) => {
      const onMessage = (raw) => {
        const frame = JSON.parse(Buffer.from(raw).toString("utf8"))
        if (frame.action === "send_private_msg") {
          socket.off("message", onMessage)
          resolve()
        }
      }
      socket.on("message", onMessage)
    })
    socket.send(JSON.stringify({
      post_type: "message",
      message_type: "private",
      sub_type: "friend",
      self_id: 42,
      user_id: 7,
      message_id: id,
      time: Math.floor(Date.now() / 1000),
      sender: { user_id: 7, nickname: "Alice" },
      message: [{ type: "text", data: { text } }],
      raw_message: text
    }))
    return replied
  }

  // Turn 1: lazily fetches sessionContext once
  await sendMsg(1, "hello")
  assert.equal(sessionContextCalls, 1)
  assert.equal(capturedSystemText[0], "pinned-memory-v1")

  // Turn 2: reuses pinned sessionContext without calling hook again
  await sendMsg(2, "second turn")
  assert.equal(sessionContextCalls, 1)
  assert.equal(capturedSystemText[1], "pinned-memory-v1")

  // Simulate compaction/end in session log; Turn 3 re-fetches latest snapshot
  sessionEvents = [...sessionEvents, { type: "compaction/end", seq: 100 }]
  await sendMsg(3, "after compaction")
  assert.equal(sessionContextCalls, 2)
  assert.equal(capturedSystemText[2], "pinned-memory-v2")
})
