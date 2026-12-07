import assert from "node:assert/strict"
import { test } from "node:test"
import {
  pageTranscript,
  parseOneBotSessionId,
  sessionTitleOf,
  transcriptOf
} from "../lib/index.js"

const groupId = "onebot:2670210348:onebot-v11:group:960524757:-:-"
const privateId = "onebot:2670210348:onebot-v11:private:-:-:444066154"
const temporaryId = "onebot:2670210348:onebot-v11:private:-:755123456:444066154"

await test("session ids split back into their conversation", () => {
  assert.deepEqual(parseOneBotSessionId(groupId), {
    selfId: "2670210348",
    kind: "group",
    groupId: "960524757"
  })
  assert.deepEqual(parseOneBotSessionId(privateId), {
    selfId: "2670210348",
    kind: "private",
    userId: "444066154"
  })
  assert.deepEqual(parseOneBotSessionId(temporaryId), {
    selfId: "2670210348",
    kind: "temporary",
    userId: "444066154",
    tempGroupId: "755123456"
  })
  assert.equal(parseOneBotSessionId("session-08d1f2"), undefined)
  assert.equal(parseOneBotSessionId("onebot:42:other:private:-:-:7"), undefined)
})

await test("a rebuilt conversation keeps its chat when the id carries a counter", () => {
  // A delete can leave the host owning the old id, so the rebuilt log takes a
  // `~n` suffix; the settings page still has to report the same conversation.
  assert.deepEqual(parseOneBotSessionId(`${privateId}~1`), {
    selfId: "2670210348",
    kind: "private",
    userId: "444066154"
  })
  assert.deepEqual(parseOneBotSessionId(`${groupId}~2`), {
    selfId: "2670210348",
    kind: "group",
    groupId: "960524757"
  })
  assert.equal(sessionTitleOf(`${privateId}~1`), "私聊 444066154")
})

await test("session titles mirror the settings page labels", () => {
  assert.equal(sessionTitleOf(groupId), "群聊 960524757")
  assert.equal(sessionTitleOf(privateId), "私聊 444066154")
  assert.equal(sessionTitleOf(temporaryId), "临时 444066154（群聊 755123456）")
  assert.equal(sessionTitleOf("session-08d1f2"), undefined)
})

await test("the transcript hides replaced context and tool-only turns", () => {
  const items = transcriptOf([
    {
      type: "user/message",
      seq: 0,
      time: 1,
      data: { content: [{ type: "text", text: "injected history memory" }] }
    },
    {
      type: "user/message",
      seq: 1,
      time: 2,
      surfaceOp: { op: "replace", startSeq: 0, endSeq: 0 },
      sourceEventSeqs: [0],
      data: { content: [{ type: "text", text: "hello" }] }
    },
    {
      type: "assistant/message",
      seq: 2,
      time: 3,
      data: { message: { content: [{ type: "tool-call", name: "memory" }] } }
    },
    {
      type: "assistant/message",
      seq: 3,
      time: 4,
      data: { message: { content: [{ type: "text", text: "hi" }, { type: "image" }] } }
    }
  ])
  assert.deepEqual(items, [
    { seq: 0, role: "user", time: 1, text: "hello" },
    { seq: 3, role: "assistant", time: 4, text: "hi [图片]" }
  ])
})

await test("context images do not repeat their [image] marker", () => {
  const items = transcriptOf([
    {
      type: "user/message",
      seq: 0,
      time: 1,
      data: {
        content: [
          { type: "text", text: "[9/08:00:21]: 图里是什么" },
          { type: "text", text: "\\n<system_reminder>\\nBelow are earlier messages.\\n--- BEGIN CONTEXT ---\\n[7/08:00:05]: [image]\\n--- END CONTEXT ---\\n</system_reminder>\\n" },
          { type: "image" }
        ]
      }
    }
  ])
  assert.equal(items.length, 1)
  assert.ok(items[0].text.includes("[7/08:00:05]: [image]"))
  assert.equal(items[0].text.includes("[图片]"), false)
})

await test("a rewritten question keeps its place before the answer", () => {
  // The host writes the context-carrying copy of a user message after the reply,
  // so sorting by the raw event seq would put the answer above the question.
  const items = transcriptOf([
    {
      type: "user/message",
      seq: 266,
      time: 1000,
      data: { content: [{ type: "text", text: "[9/23:22:22]: 你怎么叫的？" }] }
    },
    {
      type: "assistant/message",
      seq: 268,
      time: 2000,
      data: { message: { content: [{ type: "text", text: "当然记得啦" }] } }
    },
    {
      type: "user/message",
      seq: 271,
      time: 2000,
      surfaceOp: { op: "replace", startSeq: 266, endSeq: 266 },
      sourceEventSeqs: [266],
      data: { content: [{ type: "text", text: "[9/23:22:22]: 你怎么叫的？" }] }
    },
    {
      type: "user/message",
      seq: 277,
      time: 3000,
      data: { content: [{ type: "text", text: "[9/23:47:46]: 你记得新月吗？" }] }
    },
    {
      type: "assistant/message",
      seq: 279,
      time: 4000,
      data: { message: { content: [{ type: "text", text: "记得" }] } }
    },
    {
      type: "user/message",
      seq: 282,
      time: 4000,
      surfaceOp: { op: "replace", startSeq: 277, endSeq: 277 },
      sourceEventSeqs: [277],
      data: { content: [{ type: "text", text: "[9/23:47:46]: 你记得新月吗？" }] }
    }
  ])
  assert.deepEqual(
    items.map((item) => [item.seq, item.role, item.time]),
    [
      [266, "user", 1000],
      [268, "assistant", 2000],
      [277, "user", 3000],
      [279, "assistant", 4000]
    ]
  )
})

await test("history pages end at the newest messages and walk backwards", () => {
  const items = Array.from({ length: 120 }, (_, seq) => ({
    seq,
    role: "user",
    time: seq,
    text: `m${seq}`
  }))
  const newest = pageTranscript(items, undefined, 50)
  assert.equal(newest.items.length, 50)
  assert.equal(newest.items[0].seq, 70)
  assert.equal(newest.items[49].seq, 119)
  assert.equal(newest.hasMore, true)
  assert.equal(newest.nextBefore, 70)
  assert.equal(newest.total, 120)

  const middle = pageTranscript(items, 70, 50)
  assert.equal(middle.items[0].seq, 20)
  assert.equal(middle.items[49].seq, 69)
  assert.equal(middle.nextBefore, 20)

  const oldest = pageTranscript(items, 20, 50)
  assert.equal(oldest.items[0].seq, 0)
  assert.equal(oldest.items.length, 20)
  assert.equal(oldest.hasMore, false)
  assert.equal(oldest.nextBefore, undefined)
})
