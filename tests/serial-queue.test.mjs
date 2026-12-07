import assert from "node:assert/strict"
import { test } from "node:test"
import { SerialQueue } from "../lib/index.js"

void test("a failed task reports its key and stack instead of vanishing", async () => {
  const warnings = []
  const queue = new SerialQueue((message) => warnings.push(message))
  queue.enqueue("onebot:42:private", async () => {
    throw new Error("boom")
  })
  await queue.idle()
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /^onebot: message handling failed at onebot:42:private: /)
  assert.match(warnings[0], /boom/)
})

void test("a failure keeps the line alive for the next message", async () => {
  const ran = []
  const queue = new SerialQueue(() => {})
  queue.enqueue("onebot:42:private", async () => {
    throw new Error("boom")
  })
  queue.enqueue("onebot:42:private", async () => {
    ran.push("next")
  })
  await queue.idle()
  assert.deepEqual(ran, ["next"])
})

void test("busy tracks a running line and clears once it settles", async () => {
  const queue = new SerialQueue(() => {})
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  assert.equal(queue.busy("onebot:42:private"), false)
  queue.enqueue("onebot:42:private", async () => {
    await gate
  })
  assert.equal(queue.busy("onebot:42:private"), true)
  release()
  await queue.idle()
  assert.equal(queue.busy("onebot:42:private"), false)
})

void test("close refuses queued work without running it", async () => {
  const ran = []
  const queue = new SerialQueue(() => {})
  queue.close()
  queue.enqueue("onebot:42:private", async () => {
    ran.push("late")
  })
  await queue.idle()
  assert.deepEqual(ran, [])
})
