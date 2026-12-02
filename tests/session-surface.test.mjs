import assert from "node:assert/strict"
import { test } from "node:test"
import { messageEventSeq } from "../lib/index.js"

const events = [
  { type: "turn/start", seq: 0 },
  { type: "user/message", seq: 1, data: { id: "user-1" } },
  { type: "assistant/message", seq: 2, data: { message: { id: "assistant-1" } } },
  { type: "user/message", seq: 5, data: { id: "user-2" } },
]

void test("messageEventSeq maps a user message id to its log seq", () => {
  assert.equal(messageEventSeq(events, "user-1"), 1)
  assert.equal(messageEventSeq(events, "user-2"), 5)
  assert.equal(messageEventSeq(events, "missing"), undefined)
  assert.equal(messageEventSeq(events, "assistant-1"), undefined)
})

void test("messageEventSeq tolerates gaps between seq numbers", () => {
  // Empty assistant nodes and boundaries leave holes; only the log positions matter.
  assert.equal(messageEventSeq([...events, { type: "user/message", seq: 8, data: { id: "user-3" } }], "user-3"), 8)
})
