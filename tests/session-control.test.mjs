import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { Context } from "@deepseek-ai/cordis"
import { WebSocketServer } from "ws"
import * as plugin from "../lib/index.js"
import {
  archiveSessionFromSidebar,
  attachMissingSessions,
  attachSessionToWorkspace,
  detachOrphanedSessions,
  sessionControlOf
} from "../lib/index.js"

void test("sessionControlOf accepts only /new", () => {
  assert.equal(sessionControlOf("  /NEW  "), "new")
  assert.equal(sessionControlOf("/new"), "new")
  assert.equal(sessionControlOf("/reset"), undefined)
  assert.equal(sessionControlOf("/new now"), undefined)
  assert.equal(sessionControlOf("/newall"), undefined)
  assert.equal(sessionControlOf("/"), undefined)
  assert.equal(sessionControlOf("new"), undefined)
  // The memory namespace stays with the host plugin.
  assert.equal(sessionControlOf("/imem reset"), undefined)
})

void test("archiveSessionFromSidebar delegates to workspaceRegistry with stopActivity", async () => {
  const calls = []
  const registry = {
    async create() {
      throw new Error("archive must not resolve the workspace")
    },
    async archiveSession(sessionId, options) {
      calls.push({ archived: sessionId, options })
    },
    async unarchiveSession() {}
  }
  const ctx = { get: (name) => (name === "workspaceRegistry" ? registry : undefined) }
  await archiveSessionFromSidebar(ctx, "onebot:42:onebot-v11:group:8:-:-")
  assert.deepEqual(calls, [
    { archived: "onebot:42:onebot-v11:group:8:-:-", options: { stopActivity: true } }
  ])
})

void test("a recreated session drops the deleted predecessor's slot before attaching", async () => {
  const calls = []
  const members = ["onebot:42:onebot-v11:private:-:-:7"]
  const workspace = {
    get sessionIds() {
      return [...members]
    },
    async attachSession(sessionId) {
      calls.push({ attach: sessionId })
      members.unshift(sessionId)
    },
    async detachSession(sessionId) {
      calls.push({ detach: sessionId })
      const at = members.indexOf(sessionId)
      if (at !== -1) members.splice(at, 1)
    }
  }
  const grouped = await attachSessionToWorkspace(workspace, "onebot:42:onebot-v11:private:-:-:7", {
    recreated: true
  })
  assert.equal(grouped, true)
  assert.deepEqual(calls, [
    { detach: "onebot:42:onebot-v11:private:-:-:7" },
    { attach: "onebot:42:onebot-v11:private:-:-:7" }
  ])
})

void test("an accounted session is left alone", async () => {
  const calls = []
  const workspace = {
    sessionIds: ["onebot:42:onebot-v11:private:-:-:7"],
    async attachSession(sessionId) {
      calls.push({ attach: sessionId })
    },
    async detachSession(sessionId) {
      calls.push({ detach: sessionId })
    }
  }
  assert.equal(await attachSessionToWorkspace(workspace, "onebot:42:onebot-v11:private:-:-:7"), true)
  assert.deepEqual(calls, [])
  assert.equal(await attachSessionToWorkspace(undefined, "onebot:42:onebot-v11:private:-:-:7"), false)
})

void test("startup regrouping attaches only stored conversations under the workspace directory", async () => {
  const home = await mkdtemp(join(tmpdir(), "onebot-workspace-"))
  await mkdir(join(home, "onebot"))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const calls = []
    const warnings = []
    const workspace = {
      sessionIds: ["onebot:42:onebot-v11:group:8:-:-"],
      async attachSession(sessionId) {
        calls.push(sessionId)
      }
    }
    const attached = await attachMissingSessions(
      workspace,
      [
        { id: "onebot:42:onebot-v11:group:8:-:-", cwd: join(home, "onebot") },
        { id: "onebot:42:onebot-v11:private:-:-:7", cwd: join(home, "onebot") },
        { id: "onebot:42:onebot-v11:private:-:-:9", cwd: join(home, "onebot") },
        { id: "onebot:42:onebot-v11:private:-:-:8", cwd: join(home, "somewhere-else") },
        { id: "session-abc", cwd: join(home, "onebot") }
      ],
      (message) => warnings.push(message),
      new Set(["onebot:42:onebot-v11:private:-:-:9"])
    )
    assert.equal(attached, 1)
    assert.deepEqual(calls, ["onebot:42:onebot-v11:private:-:-:7"])
    assert.deepEqual(warnings, [])
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})

void test("startup regrouping reports a refusal and keeps going", async () => {
  const home = await mkdtemp(join(tmpdir(), "onebot-workspace-"))
  await mkdir(join(home, "onebot"))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const warnings = []
    const workspace = {
      sessionIds: [],
      async attachSession(sessionId) {
        if (sessionId.endsWith(":7")) throw new Error("cwd resolves elsewhere")
      }
    }
    const attached = await attachMissingSessions(
      workspace,
      [
        { id: "onebot:42:onebot-v11:private:-:-:7", cwd: join(home, "onebot") },
        { id: "onebot:42:onebot-v11:private:-:-:8", cwd: join(home, "onebot") }
      ],
      (message) => warnings.push(message)
    )
    assert.equal(attached, 1)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /could not group onebot:42:onebot-v11:private:-:-:7/)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})

void test("startup drops the workspace rows whose conversation is gone", async () => {
  const calls = []
  const members = [
    "onebot:42:onebot-v11:private:-:-:7",
    "onebot:42:onebot-v11:private:-:-:7~1",
    "session-abc"
  ]
  const workspace = {
    get sessionIds() {
      return [...members]
    },
    async attachSession(sessionId) {
      calls.push({ attach: sessionId })
    },
    async detachSession(sessionId) {
      calls.push({ detach: sessionId })
      const at = members.indexOf(sessionId)
      if (at !== -1) members.splice(at, 1)
    }
  }
  const dropped = await detachOrphanedSessions(
    workspace,
    [{ id: "onebot:42:onebot-v11:private:-:-:7~1" }],
    async (sessionId) => calls.push({ hidden: sessionId }),
    (message) => calls.push({ warned: message })
  )
  assert.equal(dropped, 1)
  assert.deepEqual(calls, [
    { hidden: "onebot:42:onebot-v11:private:-:-:7" },
    { detach: "onebot:42:onebot-v11:private:-:-:7" }
  ])
  assert.deepEqual(members, ["onebot:42:onebot-v11:private:-:-:7~1", "session-abc"])
})

void test("/new archives the current conversation and the next message opens a derived id", async (t) => {
  const ctx = new Context()
  const upstream = new WebSocketServer({ port: 0, host: "127.0.0.1" })
  t.after(async () => {
    await ctx.fiber.dispose()
    upstream.close()
  })
  await once(upstream, "listening")

  const createdIds = []
  const stored = []
  const archived = []
  const sentReplies = []

  ctx.provide("agentDefaultModel", {
    currentSelection: () => ({ provider: "test", model: "test" })
  })
  ctx.provide("systemPrompt", {})
  ctx.provide("tools", {})
  ctx.provide("attachments", {
    imageLimits: {
      maxImagesPerMessage: 4,
      maxImageBytes: 1024 * 1024,
      maxMessageImageBytes: 4 * 1024 * 1024
    },
    async validateImage() {},
    async saveImage() {
      return { attachmentId: "sha256:test", mediaType: "image/png", width: 1, height: 1, bytes: 1 }
    }
  })
  ctx.provide("webServer", { register() { return () => {} } })
  ctx.provide("sessionPersistence", {
    async list() {
      return stored.map((id, index) => ({
        header: { id, createdAt: 1000 + index },
        eventCount: 1,
        sizeBytes: 64
      }))
    }
  })
  ctx.provide("workspaceRegistry", {
    get archivedSessionIds() {
      return [...archived]
    },
    async create() {
      return {
        sessionIds: [],
        async attachSession() {},
        async detachSession() {}
      }
    },
    async archiveSession(sessionId) {
      if (!archived.includes(sessionId)) archived.push(sessionId)
    },
    async unarchiveSession() {
      throw new Error("archived sessions must not be unarchived")
    }
  })
  ctx.provide("agents", {
    async create(options) {
      const id = String(options.sessionId)
      createdIds.push(id)
      stored.push(id)
      let events = []
      const agentCtx = new Context()
      agentCtx.provide("systemPrompt", { context() {}, section() {} })
      agentCtx.provide("tools", { register() { return () => {} } })
      options.setup(agentCtx)
      return {
        agent: {
          get session() {
            return { seq: events.length, snapshotEvents: () => events }
          },
          async whenIdle() {},
          followup() {
            events = [
              ...events,
              {
                type: "assistant/message",
                seq: events.length + 1,
                data: { message: { content: [{ type: "text", text: `reply:${id}` }] } }
              }
            ]
          }
        },
        async dispose() {}
      }
    }
  })

  const { port } = upstream.address()
  let socket
  const replyWaiters = []
  const connected = new Promise((resolve) => {
    upstream.once("connection", (ws) => {
      socket = ws
      ws.on("message", (raw) => {
        const frame = JSON.parse(Buffer.from(raw).toString("utf8"))
        if (frame.action === "send_private_msg") {
          const text = frame.params.message.map((segment) => segment.data.text).join("")
          sentReplies.push(text)
          ws.send(
            JSON.stringify({
              status: "ok",
              retcode: 0,
              data: { message_id: 900 + sentReplies.length },
              echo: frame.echo
            })
          )
          replyWaiters.shift()?.(text)
        }
      })
      resolve()
    })
  })

  ctx.plugin(plugin, {
    transport: "forward-ws",
    url: `ws://127.0.0.1:${port}`,
    respondToPrivate: true,
    respondToGroup: false,
    commandGovernance: true
  })
  await connected

  const sendMessage = (messageId, text) => {
    const waiter = new Promise((resolve) => replyWaiters.push(resolve))
    socket.send(
      JSON.stringify({
        post_type: "message",
        message_type: "private",
        sub_type: "friend",
        self_id: 42,
        user_id: 7,
        message_id: messageId,
        raw_message: text,
        message: [{ type: "text", data: { text } }],
        time: 1700000000 + messageId
      })
    )
    return waiter
  }

  const firstReply = await sendMessage(1, "hello")
  assert.equal(firstReply, "reply:onebot:42:onebot-v11:private:-:-:7")

  const newReply = await sendMessage(2, "/new")
  assert.match(newReply, /已归档/)
  assert.deepEqual(archived, ["onebot:42:onebot-v11:private:-:-:7"])

  const secondReply = await sendMessage(3, "again")
  assert.equal(secondReply, "reply:onebot:42:onebot-v11:private:-:-:7~1")
  assert.deepEqual(createdIds, [
    "onebot:42:onebot-v11:private:-:-:7",
    "onebot:42:onebot-v11:private:-:-:7~1"
  ])
})
