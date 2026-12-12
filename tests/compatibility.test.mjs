import assert from "node:assert/strict"
import { EventEmitter, once } from "node:events"
import { createServer } from "node:http"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { Context } from "@deepseek-ai/cordis"
import Loader from "@deepseek-ai/cordis-plugin-loader"
import SettingsForms from "@deepseek-ai/dsh-settings"
import { WebSocketServer } from "ws"

// Exercise the published entry with the real 0.2.1 Loader, volatile config and forms.
await test("DSH settings update reconnects transport and an existing session resumes", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "dsh-onebot-"))
  const ctx = new Context()
  const upstream = new WebSocketServer({ port: 0, host: "127.0.0.1" })
  const replacement = new WebSocketServer({ port: 0, host: "127.0.0.1" })
  const http = createServer()
  t.after(async () => {
    await ctx.fiber.dispose()
    upstream.close()
    replacement.close()
    http.closeAllConnections()
    await new Promise((resolve) => http.close(resolve))
    await rm(home, { recursive: true, force: true })
  })
  await Promise.all([once(upstream, "listening"), once(replacement, "listening")])
  const calls = []
  const promptSections = []
  const agentScopes = []
  let inbound
  let followups = 0
  let replyText = "received"
  let sessionEvents = []
  const offered = new Set()
  let offeredDuringTurn = []
  const sessionId = "onebot:42:onebot-v11:private:-:-:7"
  ctx.provide("agentDefaultModel", {
    currentSelection: () => ({ provider: "test", model: "test" })
  })
  const mount = (options, id) => {
    calls.push(id)
    const agentCtx = new Context()
    agentScopes.push(agentCtx)
    agentCtx.provide("systemPrompt", {
      context() {},
      section(section) {
        promptSections.push(section)
      }
    })
    agentCtx.provide("tools", {
      register(tool) {
        offered.add(tool.name)
        return () => offered.delete(tool.name)
      }
    })
    options.setup(agentCtx)
    return {
      agent: {
        get session() {
          return { seq: 0, snapshotEvents: () => sessionEvents }
        },
        async whenIdle() {},
        followup(message) {
          followups += 1
          inbound = message
          offeredDuringTurn = [...offered]
          // The agent's own final text, exactly what the host would log.
          sessionEvents = [
            {
              type: "assistant/message",
              data: { message: { content: [{ type: "text", text: replyText }] } }
            }
          ]
        }
      },
      async dispose() {}
    }
  }
  ctx.provide("agents", {
    async create(options) {
      // The private session persists; the group session starts from scratch.
      if (options.sessionId !== "onebot:42:onebot-v11:group:8:-:-")
        throw new Error("existing session must not be recreated")
      return mount(options, options.sessionId)
    },
    async resume(options) {
      return mount(options, options.resumeSessionId)
    }
  })
  ctx.provide("sessionPersistence", {
    async list() {
      return [{ header: { id: sessionId } }]
    }
  })
  let savedImages = 0
  ctx.provide("attachments", {
    imageLimits: {
      maxImagesPerMessage: 4,
      maxImageBytes: 1024 * 1024,
      maxMessageImageBytes: 4 * 1024 * 1024
    },
    async validateImage() {},
    async saveImage(input) {
      savedImages += 1
      return {
        attachmentId: `sha256:test-${savedImages}`,
        mediaType: input.mediaType,
        width: 1,
        height: 1,
        bytes: input.data.byteLength
      }
    }
  })
  ctx.provide("systemPrompt", {})
  ctx.provide("tools", {})
  ctx.provide("webServer", {
    register({ handler }) {
      http.on("request", handler)
      return () => http.off("request", handler)
    }
  })
  ctx.provide("profileContext", { home, name: "test", writable: true })
  await ctx.plugin(Loader, { baseUrl: new URL("../", import.meta.url).href })
  let entry
  ctx.provide("configEditor", {
    entries: () => (entry ? [entry] : []),
    configuration: () => (entry ? [{ entry, inherited: {}, override: entry.options.config }] : []),
    async edit(current, change) {
      await current.update({ config: change(current.options.config, {}) })
      await ctx.loader.await()
    }
  })
  await ctx.plugin(SettingsForms)
  const connected = once(upstream, "connection")
  await ctx.loader.create({
    id: "custom-onebot",
    name: "./lib/index.js",
    config: {
      url: `ws://127.0.0.1:${upstream.address().port}`,
      persona: "测试人格",
      keepDshPrompt: false
    }
  })
  await ctx.loader.await()
  entry = [...ctx.loader.entries()].find((row) => row.options.id === "custom-onebot")
  assert.ok(entry)
  const [socket] = await connected
  http.listen(0, "127.0.0.1")
  await once(http, "listening")
  const endpoint = `http://127.0.0.1:${http.address().port}/onebot/api`
  const post = async (method, body = {}) => {
    const response = await fetch(`${endpoint}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  const first = (await post("status")).value
  assert.equal(first.transport, "forward-ws")
  assert.equal(first.state, "open")
  assert.equal(first.sessions, 0)
  assert.equal(typeof first.version, "string")
  const fiber = entry.fiber
  // A field the transport reads per message must not drop the live link.
  let dropped = false
  upstream.once("connection", () => {
    dropped = true
  })
  await ctx.settings.update("custom-onebot", { requestTimeout: 500 })
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(dropped, false, "a per-message field must not rebuild the connection")
  assert.equal(entry.fiber, fiber, "volatile edit must not remount the plugin")
  // The settings page writes `{op:'set', path:[field]}` ops, not patches.
  const descriptor = () => ctx.settings.describe().find((row) => row.ns === "custom-onebot")
  const revision = descriptor().revision
  await ctx.settings.mutate(
    "custom-onebot",
    [{ op: "set", path: ["heartbeatTimeout"], value: 60000 }],
    revision
  )
  assert.equal(descriptor().value.heartbeatTimeout, 60000)
  await assert.rejects(
    ctx.settings.mutate(
      "custom-onebot",
      [{ op: "set", path: ["heartbeatTimeout"], value: 30000 }],
      revision
    ),
    /revision/i,
    "a stale revision must be refused instead of clobbering a newer document"
  )
  // A connection field does: the transport is rebuilt against the new URL.
  const reconnected = once(replacement, "connection")
  await ctx.settings.update("custom-onebot", {
    url: `ws://127.0.0.1:${replacement.address().port}`
  })
  const [newSocket] = await reconnected
  const sendFrame = (frame) => newSocket.send(JSON.stringify(frame))
  const nextReply = async (messageId) => {
    const sent = once(newSocket, "message")
    sendFrame({
      post_type: "message",
      message_type: "private",
      sub_type: "friend",
      self_id: 42,
      user_id: 7,
      message_id: messageId,
      message: "hello"
    })
    const [raw] = await sent
    return JSON.parse(raw.toString())
  }
  const reply = (request, response) => sendFrame({ ...response, echo: request.echo })
  const ok = (messageId) => ({ status: "ok", retcode: 0, data: { message_id: messageId } })

  const events = []
  const confirmations = []
  const observed = new EventEmitter()
  const observerFiber = await ctx.plugin({
    inject: ["onebotPipeline"],
    apply(pluginCtx) {
      pluginCtx.onebotPipeline.useObserver({
        onEvent(event) {
          events.push(structuredClone(event))
          if (event.message === "hello") {
            event.message = "observer mutation"
            event.user_id = 99
            return Promise.reject(new Error("observer failure must not interfere with chat"))
          }
          if (event.post_type === "meta_event") observed.emit("barrier")
        },
        onSendConfirmed(receipt) {
          confirmations.push(receipt)
          observed.emit("confirmation", receipt)
        }
      })
    }
  })
  async function flushFrames() {
    const seen = once(observed, "barrier")
    sendFrame({ post_type: "meta_event", meta_event_type: "heartbeat", self_id: 42 })
    await seen
  }

  await t.test(
    "raw filtered chat and recall notices are observed without waking the agent",
    async () => {
      const rawEvents = [
        {
          post_type: "message",
          message_type: "group",
          self_id: 42,
          group_id: 8,
          user_id: 7,
          message_id: "9007199254740993",
          time: 1,
          message: [{ type: "text", data: { text: "not mentioned" } }]
        },
        {
          post_type: "notice",
          notice_type: "group_recall",
          self_id: 42,
          group_id: 8,
          user_id: 7,
          operator_id: 7,
          message_id: "9007199254740993",
          time: 2
        },
        {
          post_type: "notice",
          notice_type: "friend_recall",
          self_id: 42,
          user_id: 7,
          message_id: 122,
          time: 3
        },
        {
          post_type: "notice",
          notice_type: "notify",
          sub_type: "poke",
          self_id: 42,
          group_id: 8,
          user_id: 7,
          target_id: 42,
          time: 4
        },
        {
          post_type: "notice",
          notice_type: "notify",
          sub_type: "poke",
          self_id: 42,
          user_id: 7,
          sender_id: 7,
          target_id: 42,
          time: 5
        }
      ]
      for (const event of rawEvents) sendFrame(event)
      newSocket.send(
        '{"post_type":"notice","notice_type":"friend_recall","self_id":42,"user_id":7,"message_id":9007199254740993}'
      )
      newSocket.send(
        '{"post_type":"notice","notice_type":"notify","sub_type":"poke","self_id":42,"user_id":7,"sender_id":9007199254740993,"target_id":42}'
      )
      await flushFrames()
      assert.deepEqual(events.slice(0, -1), rawEvents)
      assert.deepEqual(calls, [])
    }
  )

  const action = await nextReply(123)
  assert.deepEqual(calls, [sessionId])
  const persona = promptSections.find((section) => section.name === "onebot:persona")
  assert.ok(persona, "the configured persona is a scoped system prompt section")
  assert.equal(persona.order, 10201)
  assert.equal(persona.interpolate, false)
  assert.equal(persona.text(), "测试人格")
  const briefing = promptSections.find((section) => section.name === "onebot:message-source")
  assert.ok(briefing, "the channel briefing is a scoped system prompt section")
  assert.equal(briefing.order, 10202)
  assert.equal(briefing.interpolate, false)
  assert.match(briefing.text(), /private chat/)
  assert.match(
    briefing.text(),
    /carries a <system_reminder> block with the current time\./,
    "the private briefing promises only the clock, since it names the peer itself"
  )
  const assembly = {
    sections: [
      { name: "harness:identity", text: "You are an AI agent powered by DeepSeek Harness." },
      { name: "tool:read", text: "Use the read tool." },
      { name: "onebot:persona", text: "测试人格" },
      { name: "onebot:message-source", text: "briefing" }
    ],
    contexts: [],
    variables: {}
  }
  const filtered = await agentScopes[0].waterfall(
    agentScopes[0],
    "system-prompt/assemble",
    assembly,
    {},
    () => Promise.resolve(assembly)
  )
  assert.deepEqual(
    filtered.sections.map((section) => section.name),
    ["onebot:persona", "onebot:message-source"],
    "the default prompt keeps only OneBot's own sections"
  )
  assert.equal(inbound.source.kind, "onebot")
  assert.deepEqual(inbound.content[0], { type: "text", text: "hello" })
  assert.equal(inbound.content.length, 2)
  assert.match(
    inbound.content[1].text,
    /^\n<system_reminder>\nCurrent datetime: \d{4}-\d{2}-\d{2} \d{2}:\d{2} \(CST\), Weekday: \w+\n<\/system_reminder>\n$/,
    "a private reminder carries the clock only: the prompt already names the peer"
  )
  assert.equal(action.action, "send_private_msg")
  assert.deepEqual(action.params, {
    user_id: 7,
    message: [{ type: "text", data: { text: "received" } }]
  })
  await t.test(
    "only the matching successful action response confirms the actual send",
    async () => {
      sendFrame({ ...ok(100), echo: "wrong-echo" })
      sendFrame({
        post_type: "message_sent",
        message_type: "private",
        self_id: 42,
        user_id: 7,
        message_id: 456,
        message: "received"
      })
      await flushFrames()
      assert.deepEqual(confirmations, [])
      assert.equal(events.at(-2).post_type, "message_sent")

      const delivered = once(observed, "confirmation")
      const before = Date.now()
      reply(action, ok(456))
      const [{ confirmed_at, ...receipt }] = await delivered
      assert.ok(confirmed_at >= before && confirmed_at <= Date.now())
      assert.deepEqual(receipt, {
        self_id: 42,
        action: action.action,
        params: action.params,
        message_id: 456,
        source_sub_type: "friend"
      })
      reply(action, ok(456))
      await flushFrames()
      assert.equal(confirmations.length, 1)
    }
  )

  await t.test("failed, async, malformed, legacy and late responses do not confirm", async () => {
    const responses = [
      { status: "failed", retcode: 100, data: { message_id: 1 } },
      { status: "async", retcode: 1, data: { message_id: 2 } },
      { status: "ok", retcode: 0, data: {} },
      { status: "ok", retcode: 0, data: { message_id: 9007199254740992 } },
      { status: "ok", retcode: 0, data: 3 },
      { message_id: 4 },
      { status: "ok", data: { message_id: 5 } }
    ]
    for (const [index, response] of responses.entries()) {
      reply(await nextReply(130 + index), response)
    }
    const timedOut = await nextReply(200)
    const following = await nextReply(201) // Same session: its turn waits for the timeout above.
    reply(timedOut, ok(457))
    const delivered = once(observed, "confirmation")
    reply(following, ok("9007199254740993"))
    await delivered
    assert.deepEqual(
      confirmations.map((receipt) => receipt.message_id),
      [456, "9007199254740993"]
    )
  })

  await t.test("unloading the optional observer leaves normal replies working", async () => {
    const previousCount = events.length
    await observerFiber.dispose()
    const request = await nextReply(300)
    assert.equal(events.length, previousCount)
    assert.equal(request.params.message[0].data.text, "received")
    reply(request, ok(458))
  })

  await t.test("outbound transform handlers rewrite the text and append images", async () => {
    const off = ctx.onebotPipeline.useOutbound({
      name: "test:rewrite-and-image",
      stage: "transform",
      handle(_turnCtx, payload, next) {
        payload.text = `${payload.text}!`
        payload.images.push("https://example.test/sticker.png")
        return next()
      }
    })
    const request = await nextReply(400)
    assert.deepEqual(request.params.message, [
      { type: "text", data: { text: "received!" } },
      { type: "image", data: { file: "https://example.test/sticker.png" } }
    ])
    reply(request, ok(459))
    off()
  })

  await t.test("outbound transform handlers may drop the text and send an image only", async () => {
    const off = ctx.onebotPipeline.useOutbound({
      name: "test:image-only",
      stage: "transform",
      handle(_turnCtx, payload, next) {
        payload.text = "   "
        payload.images.push("https://example.test/a.png", "https://example.test/a.png")
        return next()
      }
    })
    const request = await nextReply(450)
    assert.deepEqual(request.params.message, [
      { type: "image", data: { file: "https://example.test/a.png" } }
    ])
    reply(request, ok(460))
    off()
  })

  await t.test("a throwing outbound transform handler cannot swallow the message", async () => {
    const off = ctx.onebotPipeline.useOutbound({
      name: "test:throwing-transform",
      stage: "transform",
      handle() {
        throw new Error("hook boom")
      }
    })
    const request = await nextReply(451)
    assert.deepEqual(request.params.message, [{ type: "text", data: { text: "received" } }])
    reply(request, ok(461))
    off()
  })

  await t.test("segmented replies send one message per part and quote only the first", async () => {
    await ctx.settings.update("custom-onebot", {
      segmentedReply: true,
      segmentedReplyMinInterval: 0,
      segmentedReplyMaxInterval: 0
    })
    replyText = "第一句。第二句！"
    try {
      const firstFrame = new Promise((resolve) =>
        newSocket.once("message", (raw) => resolve(JSON.parse(raw.toString())))
      )
      sendFrame({
        post_type: "message",
        message_type: "group",
        sub_type: "normal",
        self_id: 42,
        group_id: 8,
        user_id: 7,
        message_id: 800,
        time: 30,
        message: [
          { type: "at", data: { qq: "42" } },
          { type: "text", data: { text: " 你怎么看" } }
        ]
      })
      const first = await firstFrame
      assert.deepEqual(first.params.message, [
        { type: "reply", data: { id: "800" } },
        { type: "text", data: { text: "第一句。" } }
      ])
      const secondFrame = new Promise((resolve) =>
        newSocket.once("message", (raw) => resolve(JSON.parse(raw.toString())))
      )
      reply(first, ok(800))
      const second = await secondFrame
      assert.deepEqual(second.params.message, [{ type: "text", data: { text: "第二句！" } }])
      reply(second, ok(801))
    } finally {
      replyText = "received"
      await ctx.settings.update("custom-onebot", {
        segmentedReply: false,
        segmentedReplyMinInterval: 1500,
        segmentedReplyMaxInterval: 3500
      })
    }
  })

  await t.test("mentionReplies mentions the sender in group replies", async () => {
    await ctx.settings.update("custom-onebot", { mentionReplies: true })
    try {
      const frame = new Promise((resolve) =>
        newSocket.once("message", (raw) => resolve(JSON.parse(raw.toString())))
      )
      sendFrame({
        post_type: "message",
        message_type: "group",
        sub_type: "normal",
        self_id: 42,
        group_id: 8,
        user_id: 7,
        message_id: 810,
        time: 31,
        message: [
          { type: "at", data: { qq: "42" } },
          { type: "text", data: { text: " 在吗" } }
        ]
      })
      const request = await frame
      assert.deepEqual(request.params.message, [
        { type: "reply", data: { id: "810" } },
        { type: "at", data: { qq: "7" } },
        { type: "text", data: { text: " " } },
        { type: "text", data: { text: "received" } }
      ])
      reply(request, ok(810))
    } finally {
      await ctx.settings.update("custom-onebot", { mentionReplies: false })
    }
  })

  await t.test("the model may choose inline mentions with [at:ID] markers", async () => {
    const turn = async (messageId, expected) => {
      const frame = new Promise((resolve) =>
        newSocket.once("message", (raw) => resolve(JSON.parse(raw.toString())))
      )
      sendFrame({
        post_type: "message",
        message_type: "group",
        sub_type: "normal",
        self_id: 42,
        group_id: 8,
        user_id: 7,
        message_id: messageId,
        time: 32,
        message: [
          { type: "at", data: { qq: "42" } },
          { type: "text", data: { text: " 在吗" } }
        ]
      })
      const request = await frame
      assert.deepEqual(request.params.message, expected)
      reply(request, ok(messageId))
    }
    replyText = "好 [at:user-10001] 你看"
    try {
      await turn(811, [
        { type: "reply", data: { id: "811" } },
        { type: "text", data: { text: "好 " } },
        { type: "at", data: { qq: "user-10001" } },
        { type: "text", data: { text: " 你看" } }
      ])
      // Invalid / self markers and markers beyond the 5-mention cap are stripped.
      replyText = "先叫 [at:42] [at:all] [at:1] [at:2] [at:3] [at:4] [at:5] [at:6]"
      await turn(814, [
        { type: "reply", data: { id: "814" } },
        { type: "text", data: { text: "先叫 " } },
        { type: "at", data: { qq: "1" } },
        { type: "text", data: { text: " " } },
        { type: "at", data: { qq: "2" } },
        { type: "text", data: { text: " " } },
        { type: "at", data: { qq: "3" } },
        { type: "text", data: { text: " " } },
        { type: "at", data: { qq: "4" } },
        { type: "text", data: { text: " " } },
        { type: "at", data: { qq: "5" } }
      ])
      // Segmented replies preserve inline [at:ID] in whichever segment wrote them.
      await ctx.settings.update("custom-onebot", {
        segmentedReply: true,
        segmentedReplyMinInterval: 0,
        segmentedReplyMaxInterval: 0
      })
      replyText = "第一段 [at:user-10001] 你看。\n\n[at:user-10002] 第二段！"
      const firstFrame = new Promise((resolve) =>
        newSocket.once("message", (raw) => resolve(JSON.parse(raw.toString())))
      )
      sendFrame({
        post_type: "message",
        message_type: "group",
        sub_type: "normal",
        self_id: 42,
        group_id: 8,
        user_id: 7,
        message_id: 815,
        time: 32,
        message: [
          { type: "at", data: { qq: "42" } },
          { type: "text", data: { text: " 在吗" } }
        ]
      })
      const first = await firstFrame
      assert.deepEqual(first.params.message, [
        { type: "reply", data: { id: "815" } },
        { type: "text", data: { text: "第一段 " } },
        { type: "at", data: { qq: "user-10001" } },
        { type: "text", data: { text: " 你看。" } }
      ])
      const secondFrame = new Promise((resolve) =>
        newSocket.once("message", (raw) => resolve(JSON.parse(raw.toString())))
      )
      reply(first, ok(815))
      const second = await secondFrame
      assert.deepEqual(second.params.message, [
        { type: "at", data: { qq: "user-10002" } },
        { type: "text", data: { text: " 第二段！" } }
      ])
      reply(second, ok(816))
      await ctx.settings.update("custom-onebot", {
        segmentedReply: false,
        segmentedReplyMinInterval: 1500,
        segmentedReplyMaxInterval: 3500
      })
      // A private reply is left untouched: the marker is only parsed in groups.
      replyText = "a [at:user-10001] b"
      const direct = await nextReply(813)
      assert.deepEqual(direct.params.message, [
        { type: "text", data: { text: "a [at:user-10001] b" } }
      ])
      reply(direct, ok(813))
      await ctx.settings.update("custom-onebot", { modelMentions: false })
      replyText = "好 [at:user-10001] 你看"
      await turn(812, [
        { type: "reply", data: { id: "812" } },
        { type: "text", data: { text: "好 你看" } }
      ])
    } finally {
      replyText = "received"
      await ctx.settings.update("custom-onebot", {
        modelMentions: true,
        segmentedReply: false,
        segmentedReplyMinInterval: 1500,
        segmentedReplyMaxInterval: 3500
      })
    }
  })

  await t.test("an unaddressed group message reaches the next member's turn", async () => {
    const before = followups
    const sent = once(newSocket, "message")
    // Member 7 does not address the bot: buffered as context, no Agent turn.
    sendFrame({
      post_type: "message",
      message_type: "group",
      sub_type: "normal",
      self_id: 42,
      group_id: 8,
      user_id: 7,
      message_id: 500,
      time: 10,
      message: [{ type: "text", data: { text: "我先说一句" } }]
    })
    sendFrame({
      post_type: "message",
      message_type: "group",
      sub_type: "normal",
      self_id: 42,
      group_id: 8,
      user_id: 9,
      message_id: 501,
      time: 11,
      message: [
        { type: "at", data: { qq: "42" } },
        { type: "text", data: { text: " 你怎么看" } }
      ]
    })
    const [raw] = await sent
    const request = JSON.parse(raw.toString())
    assert.equal(request.action, "send_group_msg")
    assert.equal(request.params.group_id, 8)
    assert.equal(followups, before + 1)
    assert.match(inbound.content[0].text, /^你怎么看$/)
    assert.match(
      inbound.content[1].text,
      /Current datetime: \d{4}-\d{2}-\d{2} \d{2}:\d{2} \(CST\), Weekday: \w+/
    )
    assert.match(
      inbound.content[2].text,
      /<system_reminder>[\s\S]*\[7\/\d{2}:\d{2}:\d{2}\]: 我先说一句[\s\S]*--- END CONTEXT ---[\s\S]*<\/system_reminder>/
    )
    reply(request, ok(460))
  })

  await t.test("an unaddressed group image reaches the next member's turn", async () => {
    const before = followups
    const sent = once(newSocket, "message")
    // A picture posted without addressing the bot is context, not a turn.
    sendFrame({
      post_type: "message",
      message_type: "group",
      sub_type: "normal",
      self_id: 42,
      group_id: 8,
      user_id: 7,
      message_id: 600,
      time: 20,
      message: [
        {
          type: "image",
          data: {
            url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=="
          }
        }
      ]
    })
    sendFrame({
      post_type: "message",
      message_type: "group",
      sub_type: "normal",
      self_id: 42,
      group_id: 8,
      user_id: 9,
      message_id: 601,
      time: 21,
      message: [
        { type: "at", data: { qq: "42" } },
        { type: "text", data: { text: " 图里是什么" } }
      ]
    })
    const [raw] = await sent
    const request = JSON.parse(raw.toString())
    assert.equal(followups, before + 1)
    assert.match(inbound.content[0].text, /^图里是什么$/)
    assert.match(inbound.content[1].text, /User ID: 9, Nickname: /)
    assert.match(inbound.content[2].text, /\[7\/\d{2}:\d{2}:\d{2}\]: \[image\]/)
    const image = inbound.content.find((block) => block.type === "image")
    assert.ok(image, "the earlier image must reach the model as an image block")
    assert.equal(image.attachment.mediaType, "image/png")
    reply(request, ok(461))
  })

  await t.test("a quoted message sits below the body and above the time reminder", async () => {
    const firstFrame = new Promise((resolve) =>
      newSocket.once("message", (raw) => resolve(JSON.parse(raw.toString())))
    )
    sendFrame({
      post_type: "message",
      message_type: "group",
      sub_type: "normal",
      self_id: 42,
      group_id: 8,
      user_id: 9,
      message_id: 900,
      time: 40,
      message: [
        { type: "reply", data: { id: "850" } },
        { type: "at", data: { qq: "42" } },
        { type: "text", data: { text: " 你说啥" } }
      ],
      sender: { user_id: 9, nickname: "新月" }
    })
    const getMsg = await firstFrame
    assert.equal(getMsg.action, "get_msg")
    assert.deepEqual(getMsg.params, { message_id: "850" })
    const sentFrame = new Promise((resolve) =>
      newSocket.once("message", (raw) => resolve(JSON.parse(raw.toString())))
    )
    reply(getMsg, {
      status: "ok",
      retcode: 0,
      data: {
        message_id: 850,
        sender: { user_id: 7, nickname: "阿来" },
        message: [{ type: "text", data: { text: "富哥不肯请我吃啊" } }],
        time: 25
      }
    })
    const sent = await sentFrame
    assert.equal(inbound.content[0].text, "你说啥")
    assert.match(
      inbound.content[1].text,
      /^\n<Quoted Message>\n\[阿来\(7\)\/\d{2}:\d{2}:\d{2}\]: 富哥不肯请我吃啊\n<\/Quoted Message>\n$/
    )
    assert.match(inbound.content[2].text, /^\n<system_reminder>\nUser ID: 9, Nickname: 新月/)
    reply(sent, ok(901))
  })

  await t.test(
    "host memory context and tools reach the turn when an enrich handler is registered",
    async () => {
      const memoryTool = {
        name: "recall_memory",
        description: "Recall stored memories.",
        parameters: {},
        output: { schema: { type: "string" }, render: () => [] },
        execute: async () => "ok"
      }
      const fiber = await ctx.plugin({
        inject: ["onebotPipeline"],
        apply(pluginCtx) {
          pluginCtx.onebotPipeline.useInbound({
            name: "test:memory-enrich",
            stage: "enrich",
            async handle(turnCtx, next) {
              turnCtx.prompt.ephemeralBlocks.push({ type: "text", text: "\nMEMORY: persona hint" })
              turnCtx.prompt.toolGroups.push({
                plugin: "test-memory",
                tools: [memoryTool]
              })
              await next()
            }
          })
        }
      })

      const on = await nextReply(701)
      assert.ok(
        inbound.content.some(
          (block) => block.type === "text" && block.text === "\nMEMORY: persona hint"
        )
      )
      assert.ok(offeredDuringTurn.includes("recall_memory"))
      reply(on, ok(463))

      // The adapter owns registration, so a disabled memory tool is simply skipped.
      await ctx.settings.update("custom-onebot", { disabledBuiltinTools: ["recall_memory"] })
      const blocked = await nextReply(703)
      assert.equal(offeredDuringTurn.includes("recall_memory"), false)
      reply(blocked, ok(465))
      await ctx.settings.update("custom-onebot", { disabledBuiltinTools: [] })

      await fiber.dispose()
      const after = await nextReply(702)
      assert.equal(
        inbound.content.some(
          (block) => block.type === "text" && block.text === "\nMEMORY: persona hint"
        ),
        false
      )
      assert.equal(offeredDuringTurn.includes("recall_memory"), false)
      reply(after, ok(464))
    }
  )

  await t.test(
    "a host command from an ordinary member bypasses outbound transform handlers",
    async () => {
      let outboundTouched = false
      const offOutbound = ctx.onebotPipeline.useOutbound({
        name: "test:must-not-touch-command",
        stage: "transform",
        handle(_turnCtx, payload, next) {
          outboundTouched = true
          payload.text = `${payload.text} [mutated]`
          return next()
        }
      })
      const fiber = await ctx.plugin({
        inject: ["onebotPipeline"],
        apply(pluginCtx) {
          pluginCtx.onebotPipeline.useCommand({
            name: "test:imem",
            execution: "preempt",
            match(_event, rawEvent) {
              const text = Array.isArray(rawEvent.message)
                ? rawEvent.message.map((segment) => segment.data?.text ?? "").join("")
                : String(rawEvent.message)
              return text.trim() === "/imem me" ? async () => "userId: 9" : undefined
            }
          })
        }
      })
      const sent = once(newSocket, "message")
      sendFrame({
        post_type: "message",
        message_type: "group",
        sub_type: "normal",
        self_id: 42,
        group_id: 8,
        user_id: 9,
        message_id: 1001,
        time: 50,
        message: [
          { type: "at", data: { qq: "42" } },
          { type: "text", data: { text: " /imem me" } }
        ],
        sender: { user_id: 9, nickname: "新月", role: "member" }
      })
      const [raw] = await sent
      const request = JSON.parse(raw.toString())
      assert.equal(request.action, "send_group_msg")
      assert.deepEqual(request.params.message, [{ type: "text", data: { text: "userId: 9" } }])
      assert.equal(outboundTouched, false)
      reply(request, ok(1001))
      await fiber.dispose()
      offOutbound()
    }
  )

  await t.test(
    "a host command can return a merged-forward reply and falls back to plain text on failure",
    async () => {
      const fiber = await ctx.plugin({
        inject: ["onebotPipeline"],
        apply(pluginCtx) {
          pluginCtx.onebotPipeline.useCommand({
            name: "test:imem-forward",
            execution: "preempt",
            match(_event, rawEvent) {
              const text = Array.isArray(rawEvent.message)
                ? rawEvent.message.map((segment) => segment.data?.text ?? "").join("")
                : String(rawEvent.message)
              return text.trim() === "/imem me"
                ? async () => ({
                    type: "forward",
                    nodes: [
                      { nickname: "记忆画像卡", content: "👤 新月（9）" },
                      { userId: "99", nickname: "身份定位", content: "• 测试身份" }
                    ],
                    fallbackText: "👤 新月（9）\n• 测试身份"
                  })
                : undefined
            }
          })
        }
      })

      // 1. Group merged-forward reply (even when server only returns res_id without message_id)
      const groupSent = once(newSocket, "message")
      sendFrame({
        post_type: "message",
        message_type: "group",
        sub_type: "normal",
        self_id: 42,
        group_id: 8,
        user_id: 9,
        message_id: 1002,
        time: 51,
        message: [
          { type: "at", data: { qq: "42" } },
          { type: "text", data: { text: " /imem me" } }
        ],
        sender: { user_id: 9, nickname: "新月", role: "member" }
      })
      const [groupRaw] = await groupSent
      const groupRequest = JSON.parse(groupRaw.toString())
      assert.equal(groupRequest.action, "send_group_forward_msg")
      assert.equal(groupRequest.params.group_id, 8)
      assert.deepEqual(groupRequest.params.messages, [
        {
          type: "node",
          data: {
            user_id: "42",
            nickname: "记忆画像卡",
            content: [{ type: "text", data: { text: "👤 新月（9）" } }]
          }
        },
        {
          type: "node",
          data: {
            user_id: "99",
            nickname: "身份定位",
            content: [{ type: "text", data: { text: "• 测试身份" } }]
          }
        }
      ])
      reply(groupRequest, { status: "ok", retcode: 0, data: { res_id: "forward-res-1" } })

      // 2. Private merged-forward reply
      const privateSent = once(newSocket, "message")
      sendFrame({
        post_type: "message",
        message_type: "private",
        sub_type: "friend",
        self_id: 42,
        user_id: 7,
        message_id: 1003,
        time: 52,
        message: "/imem me"
      })
      const [privateRaw] = await privateSent
      const privateRequest = JSON.parse(privateRaw.toString())
      assert.equal(privateRequest.action, "send_private_forward_msg")
      assert.equal(privateRequest.params.user_id, 7)
      assert.equal(privateRequest.params.messages.length, 2)
      reply(privateRequest, ok(1003))

      // 3. Automatic plain-text fallback when forward API fails
      const failedForwardSent = once(newSocket, "message")
      sendFrame({
        post_type: "message",
        message_type: "group",
        sub_type: "normal",
        self_id: 42,
        group_id: 8,
        user_id: 9,
        message_id: 1004,
        time: 53,
        message: [
          { type: "at", data: { qq: "42" } },
          { type: "text", data: { text: " /imem me" } }
        ],
        sender: { user_id: 9, nickname: "新月", role: "member" }
      })
      const [failedRaw] = await failedForwardSent
      const failedRequest = JSON.parse(failedRaw.toString())
      assert.equal(failedRequest.action, "send_group_forward_msg")
      const fallbackSent = once(newSocket, "message")
      reply(failedRequest, { status: "failed", retcode: 100, wording: "forward disabled" })
      const [fallbackRaw] = await fallbackSent
      const fallbackRequest = JSON.parse(fallbackRaw.toString())
      assert.equal(fallbackRequest.action, "send_group_msg")
      assert.deepEqual(fallbackRequest.params.message, [
        { type: "text", data: { text: "👤 新月（9）\n• 测试身份" } }
      ])
      reply(fallbackRequest, ok(1004))

      await fiber.dispose()
    }
  )

  await t.test(
    "failed command match drops message, disposed preempt command skips delivery, custom parts bypass re-splitting, and multi-plugin tools group cleanly",
    async () => {
      const barrierEmitter = new EventEmitter()
      const barrierFiber = await ctx.plugin({
        inject: ["onebotPipeline"],
        apply(pluginCtx) {
          pluginCtx.onebotPipeline.useObserver({
            onEvent(event) {
              if (event.post_type === "meta_event" && event.meta_event_type === "test-barrier") {
                barrierEmitter.emit("barrier")
              }
            }
          })
        }
      })
      const flushLocalFrames = async () => {
        const seen = once(barrierEmitter, "barrier")
        sendFrame({ post_type: "meta_event", meta_event_type: "test-barrier", self_id: 42 })
        await seen
      }

      // 1. Throwing command match() must drop the message rather than leaking to the Agent
      const followupsBeforeDrop = followups
      const brokenFiber = await ctx.plugin({
        inject: ["onebotPipeline"],
        apply(pluginCtx) {
          pluginCtx.onebotPipeline.useCommand({
            name: "test:broken-match",
            execution: "serial",
            match() {
              throw new Error("bad regex")
            }
          })
        }
      })
      sendFrame({
        post_type: "message",
        message_type: "private",
        sub_type: "friend",
        self_id: 42,
        user_id: 7,
        message_id: 1101,
        message: "/broken"
      })
      await flushLocalFrames()
      assert.equal(followups, followupsBeforeDrop)
      await brokenFiber.dispose()

      // 2. Preempt command whose plugin reloads/disposes before reply resolves must NOT deliver
      let releaseSlowCmd
      let slowCmdReplySent = false
      const onSlowMsg = () => {
        slowCmdReplySent = true
      }
      newSocket.on("message", onSlowMsg)
      const slowCmdFiber = await ctx.plugin({
        inject: ["onebotPipeline"],
        apply(pluginCtx) {
          pluginCtx.onebotPipeline.useCommand({
            name: "test:slow-preempt",
            execution: "preempt",
            match(_event, raw) {
              return raw.message === "/slow"
                ? () =>
                    new Promise((resolve) => {
                      releaseSlowCmd = () => resolve("stale-reply")
                    })
                : undefined
            }
          })
        }
      })
      sendFrame({
        post_type: "message",
        message_type: "private",
        sub_type: "friend",
        self_id: 42,
        user_id: 7,
        message_id: 1102,
        message: "/slow"
      })
      while (releaseSlowCmd === undefined) await new Promise((resolve) => setTimeout(resolve, 10))
      await slowCmdFiber.dispose()
      releaseSlowCmd()
      await flushLocalFrames()
      newSocket.off("message", onSlowMsg)
      assert.equal(slowCmdReplySent, false)
      await barrierFiber.dispose()

      // 3. Guard short-circuit with explicit parts preserves those segments across format
      const customPartsFiber = await ctx.plugin({
        inject: ["onebotPipeline"],
        apply(pluginCtx) {
          pluginCtx.onebotPipeline.useInbound({
            name: "test:guard-custom-parts",
            stage: "guard",
            async handle(turnCtx) {
              if (turnCtx.event.message_id === 1103) {
                await turnCtx.reply({ kind: "system", parts: ["第一段", "第二段"] })
                return
              }
            }
          })
        }
      })
      const part1Promise = once(newSocket, "message")
      sendFrame({
        post_type: "message",
        message_type: "private",
        sub_type: "friend",
        self_id: 42,
        user_id: 7,
        message_id: 1103,
        message: "trigger parts"
      })
      const [rawPart1] = await part1Promise
      const reqPart1 = JSON.parse(rawPart1.toString())
      assert.deepEqual(reqPart1.params.message, [{ type: "text", data: { text: "第一段" } }])
      const part2Promise = once(newSocket, "message")
      reply(reqPart1, ok(1103))
      const [rawPart2] = await part2Promise
      const reqPart2 = JSON.parse(rawPart2.toString())
      assert.deepEqual(reqPart2.params.message, [{ type: "text", data: { text: "第二段" } }])
      reply(reqPart2, ok(1104))
      await customPartsFiber.dispose()

      // 4. Multi-plugin toolGroups stay grouped by plugin across turns without clobbering
      const toolAlpha = {
        name: "alpha_tool",
        description: "Alpha tool.",
        parameters: {},
        output: { schema: { type: "string" }, render: () => [] },
        execute: async () => "a"
      }
      const toolBeta = {
        name: "beta_tool",
        description: "Beta tool.",
        parameters: {},
        output: { schema: { type: "string" }, render: () => [] },
        execute: async () => "b"
      }
      let emitBeta = true
      const multiToolsFiber = await ctx.plugin({
        inject: ["onebotPipeline"],
        apply(pluginCtx) {
          pluginCtx.onebotPipeline.useInbound({
            name: "test:multi-plugin-tools",
            stage: "enrich",
            async handle(turnCtx, next) {
              turnCtx.prompt.toolGroups.push({
                plugin: "plugin-alpha",
                tools: [toolAlpha]
              })
              if (emitBeta) {
                turnCtx.prompt.toolGroups.push({
                  plugin: "plugin-beta",
                  tools: [toolBeta]
                })
              }
              await next()
            }
          })
        }
      })
      const t1 = await nextReply(1105)
      reply(t1, ok(1105))
      emitBeta = false
      const t2 = await nextReply(1106)
      reply(t2, ok(1106))
      const catalogRes = (await post("tools")).value
      assert.ok(Array.isArray(catalogRes.builtinGroups))
      const alphaGroup = catalogRes.builtinGroups.find((g) => g.plugin === "plugin-alpha")
      const betaGroup = catalogRes.builtinGroups.find((g) => g.plugin === "plugin-beta")
      assert.deepEqual(
        alphaGroup?.tools.map((x) => x.name),
        ["alpha_tool"]
      )
      assert.deepEqual(
        betaGroup?.tools.map((x) => x.name),
        ["beta_tool"]
      )
      await multiToolsFiber.dispose()
    }
  )

  socket.close()
})
