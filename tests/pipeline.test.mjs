import assert from "node:assert/strict"
import { test } from "node:test"
import { Context } from "@deepseek-ai/cordis"
import {
  MessagePipeline,
  OneBotPipelineService,
  createAttrKey
} from "../lib/index.js"

function sampleEvent(overrides = {}) {
  const raw = {
    post_type: "message",
    message_type: "group",
    sub_type: "normal",
    self_id: 10001,
    user_id: 20002,
    group_id: 30003,
    message_id: 40004,
    time: 1700000000,
    message: [{ type: "text", data: { text: "hello" } }],
    raw_message: "hello",
    ...overrides
  }
  return {
    event: { ...raw, raw },
    rawEvent: raw
  }
}

function makeTurn(pipeline, extra = {}) {
  const { event, rawEvent } = sampleEvent(extra.event)
  return pipeline.createTurnContext({
    sessionKey: "onebot-group-30003",
    event,
    rawEvent,
    parentSignal: extra.parentSignal
  })
}

await test("inbound and outbound handlers run in stage, order, and registration seq order (onion model)", async () => {
  const pipeline = new MessagePipeline()
  const trace = []

  pipeline.useInbound({
    name: "agent",
    stage: "agent",
    async handle(ctx, next) {
      trace.push("in:agent:pre")
      await ctx.reply({ kind: "agent", text: "hi" })
      await next()
      trace.push("in:agent:post")
    }
  })
  pipeline.useInbound({
    name: "enrich-b",
    stage: "enrich",
    order: 10,
    async handle(_ctx, next) {
      trace.push("in:enrich-b:pre")
      await next()
      trace.push("in:enrich-b:post")
    }
  })
  pipeline.useInbound({
    name: "enrich-a1",
    stage: "enrich",
    order: 0,
    async handle(_ctx, next) {
      trace.push("in:enrich-a1:pre")
      await next()
      trace.push("in:enrich-a1:post")
    }
  })
  pipeline.useInbound({
    name: "enrich-a2",
    stage: "enrich",
    order: 0,
    async handle(_ctx, next) {
      trace.push("in:enrich-a2:pre")
      await next()
      trace.push("in:enrich-a2:post")
    }
  })
  pipeline.useInbound({
    name: "gate",
    stage: "gate",
    async handle(_ctx, next) {
      trace.push("in:gate")
      await next()
    }
  })

  pipeline.useOutbound({
    name: "deliver",
    stage: "deliver",
    async handle(_ctx, payload, next) {
      trace.push(`out:deliver:${payload.text}`)
      await next()
    }
  })
  pipeline.useOutbound({
    name: "format",
    stage: "format",
    async handle(_ctx, payload, next) {
      trace.push("out:format")
      payload.text = `[fmt:${payload.text}]`
      await next()
    }
  })
  pipeline.useOutbound({
    name: "transform",
    stage: "transform",
    async handle(_ctx, payload, next) {
      trace.push("out:transform")
      payload.text = `${payload.text}!`
      await next()
    }
  })

  await pipeline.runInbound(makeTurn(pipeline))

  assert.deepEqual(trace, [
    "in:gate",
    "in:enrich-a1:pre",
    "in:enrich-a2:pre",
    "in:enrich-b:pre",
    "in:agent:pre",
    "out:transform",
    "out:format",
    "out:deliver:[fmt:hi!]",
    "in:agent:post",
    "in:enrich-b:post",
    "in:enrich-a2:post",
    "in:enrich-a1:post"
  ])
})

await test("guard short-circuit skips downstream inbound stages and defaults system reply observe=false", async () => {
  const pipeline = new MessagePipeline()
  const delivered = []
  let agentRan = false

  pipeline.useInbound({
    name: "guard-block",
    stage: "guard",
    async handle(ctx) {
      await ctx.reply({ kind: "system", text: "blocked" })
      // Intentionally do not call next()
    }
  })
  pipeline.useInbound({
    name: "agent",
    stage: "agent",
    async handle() {
      agentRan = true
    }
  })
  pipeline.useOutbound({
    name: "deliver",
    stage: "deliver",
    async handle(_ctx, payload) {
      delivered.push({ kind: payload.kind, text: payload.text, observe: payload.observe })
    }
  })

  await pipeline.runInbound(makeTurn(pipeline))

  assert.equal(agentRan, false)
  assert.deepEqual(delivered, [{ kind: "system", text: "blocked", observe: false }])
})

await test("createAttrKey isolates attributes across plugins even with identical names", async () => {
  const pipeline = new MessagePipeline()
  const keyA = createAttrKey("score")
  const keyB = createAttrKey("score")
  let observed = {}

  pipeline.useInbound({
    name: "writer",
    stage: "enrich",
    async handle(ctx, next) {
      ctx.setAttr(keyA, 10)
      ctx.setAttr(keyB, "high")
      await next()
    }
  })
  pipeline.useInbound({
    name: "reader",
    stage: "agent",
    async handle(ctx) {
      observed = { a: ctx.getAttr(keyA), b: ctx.getAttr(keyB) }
      ctx.deleteAttr(keyA)
      observed.aAfterDelete = ctx.getAttr(keyA)
    }
  })

  await pipeline.runInbound(makeTurn(pipeline))

  assert.deepEqual(observed, { a: 10, b: "high", aAfterDelete: undefined })
})

await test("outbound respects acceptKinds and dynamic skipStages mutation", async () => {
  const pipeline = new MessagePipeline()
  const trace = []

  pipeline.useOutbound({
    name: "agent-only",
    stage: "transform",
    order: 0,
    acceptKinds: ["agent"],
    async handle(_ctx, _payload, next) {
      trace.push("agent-only")
      await next()
    }
  })
  pipeline.useOutbound({
    name: "skip-format-for-system",
    stage: "transform",
    order: 1,
    async handle(_ctx, payload, next) {
      trace.push(`transform:${payload.kind}`)
      if (payload.kind === "system") payload.skipStages.add("format")
      await next()
    }
  })
  pipeline.useOutbound({
    name: "format",
    stage: "format",
    async handle(_ctx, payload, next) {
      trace.push(`format:${payload.kind}`)
      await next()
    }
  })
  pipeline.useOutbound({
    name: "deliver",
    stage: "deliver",
    async handle(_ctx, payload) {
      trace.push(`deliver:${payload.kind}:${payload.observe}`)
    }
  })

  const ctx = makeTurn(pipeline)
  await ctx.reply({ kind: "system", text: "notice" })
  await ctx.reply({ kind: "agent", text: "answer" })

  assert.deepEqual(trace, [
    "transform:system",
    "deliver:system:false",
    "agent-only",
    "transform:agent",
    "format:agent",
    "deliver:agent:true"
  ])
})

await test("fail-open enrich continues on self-failure, but NEVER swallows downstream fail-closed errors", async () => {
  const warnings = []
  const pipeline = new MessagePipeline({ warn: (msg) => warnings.push(msg) })

  // Part 1: enrich throws before next() -> fail-open logs and continues to agent
  let agentRan = false
  const offBrokenEnrich = pipeline.useInbound({
    name: "broken-enrich",
    stage: "enrich",
    async handle() {
      throw new Error("enrich boom")
    }
  })
  const offAgentOk = pipeline.useInbound({
    name: "agent-ok",
    stage: "agent",
    async handle() {
      agentRan = true
    }
  })

  await pipeline.runInbound(makeTurn(pipeline))
  assert.equal(agentRan, true)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /broken-enrich/)
  offBrokenEnrich()
  offAgentOk()

  // Part 2: enrich (fail-open) calls next(), downstream agent (fail-closed) throws -> MUST propagate
  warnings.length = 0
  pipeline.useInbound({
    name: "healthy-enrich",
    stage: "enrich",
    async handle(_ctx, next) {
      await next()
    }
  })
  pipeline.useInbound({
    name: "failing-agent",
    stage: "agent",
    async handle() {
      throw new Error("agent fatal")
    }
  })

  await assert.rejects(() => pipeline.runInbound(makeTurn(pipeline)), /agent fatal/)
  // Upstream fail-open handler must NOT be falsely logged as failed
  assert.equal(warnings.length, 0)
})

await test("outbound transform (fail-open) never swallows downstream deliver (fail-closed) errors", async () => {
  const warnings = []
  const pipeline = new MessagePipeline({ warn: (msg) => warnings.push(msg) })

  pipeline.useOutbound({
    name: "healthy-transform",
    stage: "transform",
    async handle(_ctx, _payload, next) {
      await next()
    }
  })
  pipeline.useOutbound({
    name: "failing-deliver",
    stage: "deliver",
    async handle() {
      throw "transport down"
    }
  })

  const ctx = makeTurn(pipeline)
  await assert.rejects(() => ctx.reply({ kind: "agent", text: "hi" }), (err) => err === "transport down")
  assert.equal(warnings.length, 0)
})

await test("gate defaults to fail-closed and double next() always rejects", async () => {
  const pipeline = new MessagePipeline()

  const offGate = pipeline.useInbound({
    name: "bad-gate",
    stage: "gate",
    async handle() {
      throw new Error("gate failure")
    }
  })
  await assert.rejects(() => pipeline.runInbound(makeTurn(pipeline)), /gate failure/)
  offGate()

  // Double next() inside a fail-open enrich handler must still reject
  pipeline.useInbound({
    name: "double-next",
    stage: "enrich",
    async handle(_ctx, next) {
      await next()
      await next()
    }
  })
  await assert.rejects(
    () => pipeline.runInbound(makeTurn(pipeline)),
    /next\(\) called multiple times/
  )
})

await test("linkAbort cascades external abort and onCleanup executes in LIFO order even on failure", async () => {
  const warnings = []
  const pipeline = new MessagePipeline({ warn: (msg) => warnings.push(msg) })
  const external = new AbortController()
  const order = []
  let seenSignalAborted = false
  let seenConfirmationContext

  const confirmationCtx = { turnId: "t-1" }

  pipeline.useInbound({
    name: "setup",
    stage: "enrich",
    async handle(ctx, next) {
      ctx.linkAbort(external.signal)
      ctx.setConfirmationContext(confirmationCtx)
      ctx.onCleanup(() => {
        order.push("cleanup-1")
      })
      ctx.onCleanup(() => {
        order.push("cleanup-2-throws")
        throw new Error("cleanup boom")
      })
      ctx.onCleanup(async () => {
        order.push("cleanup-3")
      })
      await next()
    }
  })
  pipeline.useInbound({
    name: "agent",
    stage: "agent",
    async handle(ctx) {
      await ctx.reply({ kind: "agent", text: "draft" })
      external.abort("memory-forgotten")
      seenSignalAborted = ctx.signal.aborted
      throw new Error("aborted turn")
    }
  })
  pipeline.useOutbound({
    name: "deliver",
    stage: "deliver",
    async handle(_ctx, payload) {
      seenConfirmationContext = payload.confirmationContext
    }
  })

  await assert.rejects(() => pipeline.runInbound(makeTurn(pipeline)), /aborted turn/)

  assert.equal(seenSignalAborted, true)
  assert.equal(seenConfirmationContext, confirmationCtx)
  assert.deepEqual(order, ["cleanup-3", "cleanup-2-throws", "cleanup-1"])
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /cleanup boom/)
})

await test("matchCommand, notifyObservers, and collectSessionContext preserve ordering and isolate errors", async () => {
  const warnings = []
  const pipeline = new MessagePipeline({ warn: (msg) => warnings.push(msg) })
  const { event, rawEvent } = sampleEvent()

  pipeline.useCommand({
    name: "broken-cmd",
    order: 0,
    execution: "preempt",
    match() {
      throw new Error("match failed")
    }
  })
  pipeline.useCommand({
    name: "imem",
    order: 1,
    execution: "preempt",
    match(_ev, raw) {
      assert.equal(raw, rawEvent)
      return async () => "ok"
    }
  })

  const matched = pipeline.matchCommand(event, rawEvent)
  assert.equal(matched?.handler.name, "imem")
  assert.equal(matched?.isActive(), true)
  assert.equal(matched?.matchFailed, undefined)
  assert.equal(await matched?.execute(), "ok")

  // When a throwing handler is the only (or last unhandled) command, matchCommand returns matchFailed
  const isolatedPipeline = new MessagePipeline({ warn: (msg) => warnings.push(msg) })
  isolatedPipeline.useCommand({
    name: "only-broken",
    execution: "serial",
    match() {
      throw new Error("sole match failure")
    }
  })
  const failedMatch = isolatedPipeline.matchCommand(event, rawEvent)
  assert.equal(failedMatch?.handler.name, "only-broken")
  assert.equal(failedMatch?.matchFailed, true)
  assert.equal(failedMatch?.isActive(), false)

  const seenEvents = []
  let releaseSlowObserver
  const slowObserverGate = new Promise((resolve) => {
    releaseSlowObserver = resolve
  })
  const syncOrder = []
  pipeline.useObserver({
    onEvent() {
      syncOrder.push("sync-throw")
      throw new Error("obs boom")
    }
  })
  pipeline.useObserver({
    async onEvent() {
      syncOrder.push("slow-start")
      await slowObserverGate
      syncOrder.push("slow-end")
      throw new Error("obs async boom")
    }
  })
  pipeline.useObserver({
    onEvent(raw) {
      syncOrder.push("fast")
      seenEvents.push(raw)
    }
  })
  const notifyPromise = pipeline.notifyObservers((obs) => obs.onEvent?.(rawEvent))
  // All observers must have started synchronously without waiting on the slow observer.
  assert.deepEqual(syncOrder, ["sync-throw", "slow-start", "fast"])
  assert.deepEqual(seenEvents, [rawEvent])
  releaseSlowObserver()
  await notifyPromise
  assert.deepEqual(syncOrder, ["sync-throw", "slow-start", "fast", "slow-end"])

  assert.equal(pipeline.sessionContextVersion, 0)
  const offP1 = pipeline.useSessionContext({
    name: "p1",
    order: 2,
    provide: () => "second"
  })
  const offP2 = pipeline.useSessionContext({
    name: "p2",
    order: 1,
    provide: () => "first"
  })
  pipeline.useSessionContext({
    name: "broken",
    order: 0,
    provide() {
      throw new Error("ctx boom")
    }
  })
  assert.equal(pipeline.sessionContextVersion, 3)
  assert.equal(await pipeline.collectSessionContext(event, rawEvent), "first\n\nsecond")

  offP1()
  offP1() // idempotent
  assert.equal(pipeline.sessionContextVersion, 4)
  offP2()
  assert.equal(pipeline.sessionContextVersion, 5)
  assert.equal(await pipeline.collectSessionContext(event, rawEvent), undefined)
  // 2 from broken-cmd/only-broken + 2 from obs boom (sync + async) + 2 calls to broken sessionContext provider
  assert.equal(warnings.length, 6)
})

await test("OneBotPipelineService auto-disposes all caller registrations on Cordis plugin unload / hot reload", async () => {
  const root = new Context()
  const pipeline = new MessagePipeline()
  new OneBotPipelineService(root, pipeline)

  const seen = []

  // Sibling plugin whose registrations must survive child plugin unload
  await root.plugin({
    name: "sibling",
    inject: ["onebotPipeline"],
    apply(ctx) {
      ctx.onebotPipeline.useInbound({
        name: "sibling-in",
        stage: "agent",
        async handle() {
          seen.push("sibling-in")
        }
      })
    }
  })

  const childFork = await root.plugin({
    name: "ephemeral-plugin",
    inject: ["onebotPipeline"],
    apply(ctx) {
      ctx.onebotPipeline.useObserver({
        onEvent() {
          seen.push("child-observer")
        }
      })
      ctx.onebotPipeline.useCommand({
        name: "child-cmd",
        execution: "preempt",
        match() {
          return async () => "child-cmd-reply"
        }
      })
      ctx.onebotPipeline.useInbound({
        name: "child-in",
        stage: "enrich",
        async handle(_turn, next) {
          seen.push("child-in")
          await next()
        }
      })
      ctx.onebotPipeline.useOutbound({
        name: "child-out",
        stage: "transform",
        async handle(_turn, _payload, next) {
          seen.push("child-out")
          await next()
        }
      })
      ctx.onebotPipeline.useSessionContext({
        name: "child-ctx",
        provide: () => "child-memory"
      })
    }
  })

  const { event, rawEvent } = sampleEvent()
  await pipeline.notifyObservers((obs) => obs.onEvent?.(rawEvent))
  assert.equal(pipeline.matchCommand(event, rawEvent)?.handler.name, "child-cmd")
  assert.equal(await pipeline.collectSessionContext(event, rawEvent), "child-memory")
  const turn1 = makeTurn(pipeline)
  await pipeline.runInbound(turn1)
  assert.equal(turn1.signal.aborted, true)
  await makeTurn(pipeline).reply({ kind: "agent", text: "hi" })
  assert.deepEqual(seen, ["child-observer", "child-in", "sibling-in", "child-out"])

  const versionBeforeDispose = pipeline.sessionContextVersion
  await childFork.dispose()
  assert.equal(pipeline.sessionContextVersion, versionBeforeDispose + 1)

  seen.length = 0
  await pipeline.notifyObservers((obs) => obs.onEvent?.(rawEvent))
  assert.equal(pipeline.matchCommand(event, rawEvent), undefined)
  assert.equal(await pipeline.collectSessionContext(event, rawEvent), undefined)
  const turn2 = makeTurn(pipeline)
  await pipeline.runInbound(turn2)
  await makeTurn(pipeline).reply({ kind: "agent", text: "hi" })
  assert.deepEqual(seen, ["sibling-in"])

  await root.fiber.dispose()
})

await test("cleanup aborts ctx.signal, ignores post-cleanup ctx.reply(), and tracks command active state", async () => {
  const warnings = []
  const pipeline = new MessagePipeline({ warn: (msg) => warnings.push(msg) })
  const delivered = []

  pipeline.useInbound({
    name: "agent",
    stage: "agent",
    async handle(ctx) {
      assert.equal(ctx.signal.aborted, false)
    }
  })
  pipeline.useOutbound({
    name: "deliver",
    stage: "deliver",
    async handle(_ctx, payload) {
      delivered.push(payload.text)
    }
  })

  const turn = makeTurn(pipeline)
  await pipeline.runInbound(turn)
  assert.equal(turn.signal.aborted, true)
  await turn.reply({ kind: "system", text: "too late" })
  assert.deepEqual(delivered, [])
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /after turn cleanup/)

  const { event, rawEvent } = sampleEvent()
  const offCmd = pipeline.useCommand({
    name: "disposable-cmd",
    execution: "preempt",
    match: () => async () => "pong"
  })
  const matched = pipeline.matchCommand(event, rawEvent)
  assert.equal(matched?.isActive(), true)
  offCmd()
  assert.equal(matched?.isActive(), false)
})
