import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import {
  detachSessionFromWorkspace,
  escapeSessionDirectory,
  sessionControlOf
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

void test("a deleted session is detached from the OneBot workspace", async () => {
  const home = await mkdtemp(join(tmpdir(), "onebot-workspace-"))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const calls = []
  const registry = {
    async create(path, title) {
      calls.push({ path, title })
      return {
        async attachSession() {},
        async detachSession(sessionId) {
          calls.push({ detached: sessionId })
        }
      }
    }
  }
  try {
    await detachSessionFromWorkspace(
      { get: (name) => (name === "workspaceRegistry" ? registry : undefined) },
      "onebot:42:onebot-v11:group:8:-:-"
    )
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
  assert.deepEqual(calls, [
    { path: join(home, "onebot"), title: "OneBot" },
    { detached: "onebot:42:onebot-v11:group:8:-:-" }
  ])
})
