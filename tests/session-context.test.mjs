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

  let sessionEvents = []
  const capturedSystemText = []
  const capturedBriefing = []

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
      const ownSections = []
      agentCtx.provide("systemPrompt", {
        context() {},
        section(sec) {
          ownSections.push(sec)
        }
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
            const memSec = ownSections.find((s) => s.name === "onebot:session-memory")
            const briefSec = ownSections.find((s) => s.name === "onebot:message-source")
            capturedSystemText.push(memSec ? memSec.text() : "")
            capturedBriefing.push(briefSec ? briefSec.text() : "")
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
        if (frame.action === "send_private_msg" || frame.action === "send_group_msg") {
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

  const sendMsg = (id, text, nickname = "Alice") => {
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
      sender: { user_id: 7, nickname },
      message: [{ type: "text", data: { text } }],
      raw_message: text
    }))
    return replied
  }

  const sendGroupMsg = (id, text, group) => {
    const replied = new Promise((resolve) => {
      const onMessage = (raw) => {
        const frame = JSON.parse(Buffer.from(raw).toString("utf8"))
        if (frame.action === "send_group_msg") {
          socket.off("message", onMessage)
          resolve()
        }
      }
      socket.on("message", onMessage)
    })
    socket.send(JSON.stringify({
      post_type: "message",
      message_type: "group",
      sub_type: "normal",
      self_id: 42,
      group_id: group.groupId,
      ...(group.groupName === undefined ? {} : { group_name: group.groupName }),
      user_id: 9,
      message_id: id,
      time: Math.floor(Date.now() / 1000),
      sender: { user_id: 9, nickname: "新月", card: "", role: "member" },
      message: [{ type: "at", data: { qq: "42" } }, { type: "text", data: { text } }],
      raw_message: text
    }))
    return replied
  }

  // Turn 1: lazily fetches sessionContext once
  await sendMsg(1, "hello")
  assert.equal(sessionContextCalls, 1)
  assert.equal(capturedSystemText[0], "pinned-memory-v1")
  assert.match(
    capturedBriefing[0],
    /private chat with "Alice" \(user id 7\)/,
    "the briefing names the peer from the opening message"
  )

  // Turn 2: reuses pinned sessionContext without calling hook again, while the
  // briefing picks the renamed peer up on this very turn.
  await sendMsg(2, "second turn", "Alicia")
  assert.equal(sessionContextCalls, 1)
  assert.equal(capturedSystemText[1], "pinned-memory-v1")
  assert.match(capturedBriefing[1], /private chat with "Alicia" \(user id 7\)/)

  // Simulate compaction/end in session log; Turn 3 re-fetches latest snapshot
  sessionEvents = [...sessionEvents, { type: "compaction/end", seq: 100 }]
  await sendMsg(3, "after compaction", "Alicia")
  assert.equal(sessionContextCalls, 2)
  assert.equal(capturedSystemText[2], "pinned-memory-v2")
  assert.match(capturedBriefing[2], /private chat with "Alicia" \(user id 7\)/)

  // A group session names the group; a gateway that sends no group_name falls
  // back to the bare id instead of rendering an empty name.
  await sendGroupMsg(4, " group hello", { groupId: 8, groupName: "摸鱼研究所" })
  assert.match(capturedBriefing[3], /the group "摸鱼研究所" \(group id 8\)/)

  await sendGroupMsg(5, " group hello again", { groupId: 9 })
  assert.match(capturedBriefing[4], /^You are in group 9, shared by every member/)

  // A rename is picked up on the next turn of the same group conversation.
  await sendGroupMsg(6, " group renamed", { groupId: 8, groupName: "摸鱼研究所（改名）" })
  assert.match(capturedBriefing[5], /the group "摸鱼研究所（改名）" \(group id 8\)/)

  // A message that omits the name keeps the one already known.
  await sendGroupMsg(7, " group unnamed", { groupId: 8 })
  assert.match(capturedBriefing[6], /the group "摸鱼研究所（改名）" \(group id 8\)/)
})

await test("a conversation borrowed from the DSH surface gets the OneBot prompt", async (t) => {
  const ctx = new Context()
  const upstream = new WebSocketServer({ port: 0, host: "127.0.0.1" })
  t.after(async () => {
    await ctx.fiber.dispose()
    upstream.close()
  })
  await once(upstream, "listening")

  const sessionKey = "onebot:42:onebot-v11:private:-:-:7"
  const sections = new Map()
  let sectionsDuringBusy = -1
  // The Agent the DSH web UI built for this conversation: its own scope, its own
  // prompt registry, none of the OneBot sections. Rejects duplicate names and
  // returns real disposers, matching DSH's ScopedLayers behavior.
  const liveCtx = new Context()
  liveCtx.provide("systemPrompt", {
    context() {},
    section(sec) {
      if (sections.has(sec.name)) throw new Error(`duplicate section ${sec.name}`)
      sections.set(sec.name, sec)
      return () => {
        sections.delete(sec.name)
      }
    }
  })
  liveCtx.provide("tools", { register() { return () => {} } })
  let events = []
  let followups = 0
  const liveAgent = {
    ctx: liveCtx,
    get session() {
      return { seq: events.length, snapshotEvents: () => events }
    },
    async whenIdle() {
      if (sectionsDuringBusy < 0) sectionsDuringBusy = sections.size
    },
    followup() {
      followups += 1
      events = [
        ...events,
        { type: "assistant/message", seq: events.length + 1, data: { message: { content: [{ type: "text", text: "ok" }] } } }
      ]
    }
  }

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
  ctx.provide("sessionPersistence", {
    async list() { return [{ header: { id: sessionKey } }] }
  })
  ctx.provide("agents", {
    get(id) { return String(id) === sessionKey ? liveAgent : undefined },
    async create() { throw new Error("an adopted conversation must not be re-created") }
  })

  ctx.plugin({
    name: "test-session-context-provider",
    inject: ["onebotPipeline"],
    apply(pctx) {
      pctx.onebotPipeline.useSessionContext({
        name: "test:memory",
        async provide() { return "adopted-memory" }
      })
    }
  })

  const { port } = upstream.address()
  let socket
  const waitConnection = () =>
    new Promise((resolve) => {
      upstream.once("connection", (ws) => {
        socket = ws
        ws.on("message", (raw) => {
          const frame = JSON.parse(Buffer.from(raw).toString("utf8"))
          if (frame.action === "send_private_msg") {
            ws.send(JSON.stringify({ status: "ok", retcode: 0, data: { message_id: 900 }, echo: frame.echo }))
          }
        })
        resolve()
      })
    })
  const connected = waitConnection()

  const pluginConfig = {
    transport: "forward-ws",
    url: `ws://127.0.0.1:${port}`,
    privateAccessMode: "disabled",
    groupAccessMode: "disabled"
  }
  const firstMount = ctx.plugin(plugin, pluginConfig)
  await connected

  const sendMsg = (id, text, nickname = "Alice") => {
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
      sender: { user_id: 7, nickname },
      message: [{ type: "text", data: { text } }],
      raw_message: text
    }))
    return replied
  }

  await sendMsg(1, "hello")
  assert.equal(followups, 1, "the borrowed agent runs the turn")
  assert.equal(
    sectionsDuringBusy,
    0,
    "prompt installation waits until any in-flight UI turn becomes idle"
  )
  assert.deepEqual(
    [...sections.keys()],
    ["onebot:persona", "onebot:message-source", "onebot:session-memory"],
    "the borrowed scope gains the same sections an owned agent gets"
  )
  assert.equal(
    sections.get("onebot:session-memory").text(),
    "adopted-memory",
    "the cached memory reaches the borrowed agent's prompt"
  )
  assert.match(
    sections.get("onebot:message-source").text(),
    /private chat with "Alice" \(user id 7\)/
  )

  // The filter installed with the sections hides the host's own prompt, which is
  // what an adopted turn used to show instead of the persona.
  const assembly = {
    sections: [
      { name: "onebot:persona", text: "persona" },
      { name: "system-prompt.harness-identity", text: "harness" }
    ],
    contexts: [],
    tools: [],
    variables: {}
  }
  const filtered = await liveCtx.waterfall(
    "system-prompt/assemble",
    assembly,
    {},
    () => Promise.resolve(assembly)
  )
  assert.deepEqual(filtered.sections.map((section) => section.name), ["onebot:persona"])

  // A second turn reuses the cached entry, so the sections are not registered
  // again (a duplicate name in one scope throws).
  await sendMsg(2, "again")
  assert.equal(sections.size, 3)

  // Unloading the plugin removes the sections and assembly filter from the
  // host-owned agent, so a reloaded instance can adopt the same live agent
  // without hitting duplicate-section errors.
  await firstMount.dispose()
  assert.equal(sections.size, 0, "unloading removes adopted prompt sections")
  const afterUnload = await liveCtx.waterfall(
    "system-prompt/assemble",
    assembly,
    {},
    () => Promise.resolve(assembly)
  )
  assert.deepEqual(
    afterUnload.sections.map((section) => section.name),
    ["onebot:persona", "system-prompt.harness-identity"],
    "unloading removes the adopted assembly filter"
  )

  const reconnected = waitConnection()
  ctx.plugin(plugin, pluginConfig)
  await reconnected
  await sendMsg(3, "after reload")
  assert.equal(followups, 3, "a reloaded plugin re-adopts the same live agent cleanly")
  assert.equal(sections.size, 3)
})
