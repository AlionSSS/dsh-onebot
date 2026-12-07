import assert from "node:assert/strict"
import { test } from "node:test"
import {
  archiveSessionFromSidebar,
  escapeSessionDirectory,
  sessionControlOf,
  unarchiveSessionFromSidebar
} from "../lib/index.js"

void test("sessionControlOf accepts only the two maintenance verbs", () => {
  assert.equal(sessionControlOf("/reset"), "reset")
  assert.equal(sessionControlOf("  /NEW  "), "new")
  assert.equal(sessionControlOf("/reset now"), undefined)
  assert.equal(sessionControlOf("/resetall"), undefined)
  assert.equal(sessionControlOf("/"), undefined)
  assert.equal(sessionControlOf("reset"), undefined)
  // The memory namespace stays with the host plugin.
  assert.equal(sessionControlOf("/imem reset"), undefined)
})

void test("escapeSessionDirectory mirrors the stored layout", () => {
  assert.equal(
    escapeSessionDirectory("onebot:42:onebot-v11:group:8:-:-"),
    "onebot~003A42~003Aonebot-v11~003Agroup~003A8~003A-~003A-"
  )
  assert.equal(escapeSessionDirectory("plain-id_1.2"), "plain-id_1.2")
})

void test("a deleted session is archived instead of detached", async () => {
  const calls = []
  const registry = {
    async create() {
      throw new Error("archive must not resolve the workspace")
    },
    async archiveSession(sessionId, options) {
      calls.push({ archived: sessionId, options })
    },
    async unarchiveSession(sessionId) {
      calls.push({ unarchived: sessionId })
    }
  }
  const ctx = { get: (name) => (name === "workspaceRegistry" ? registry : undefined) }
  await archiveSessionFromSidebar(ctx, "onebot:42:onebot-v11:group:8:-:-")
  await unarchiveSessionFromSidebar(ctx, "onebot:42:onebot-v11:group:8:-:-")
  assert.deepEqual(calls, [
    { archived: "onebot:42:onebot-v11:group:8:-:-", options: { stopActivity: true } },
    { unarchived: "onebot:42:onebot-v11:group:8:-:-" }
  ])
})
