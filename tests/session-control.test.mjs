import assert from "node:assert/strict"
import { mkdtemp, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import {
  archiveSessionFromSidebar,
  attachMissingSessions,
  attachSessionToWorkspace,
  detachOrphanedSessions,
  escapeSessionDirectory,
  restoreArchivedSessions,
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

void test("an archived mark is lifted only for a conversation storage still holds", async () => {
  const archived = [
    "onebot:42:onebot-v11:group:8:-:-",
    "onebot:42:onebot-v11:private:-:-:7",
    "session-abc"
  ]
  const lifted = []
  const warnings = []
  const registry = {
    get archivedSessionIds() {
      return [...archived]
    },
    async create() {
      throw new Error("a lift must not resolve the workspace")
    },
    async archiveSession() {},
    async unarchiveSession(sessionId) {
      if (sessionId === "onebot:42:onebot-v11:private:-:-:7") throw new Error("refused")
      lifted.push(sessionId)
    }
  }
  const ctx = { get: (name) => (name === "workspaceRegistry" ? registry : undefined) }
  const count = await restoreArchivedSessions(
    ctx,
    [
      { id: "onebot:42:onebot-v11:group:8:-:-" },
      { id: "onebot:42:onebot-v11:private:-:-:7" },
      { id: "session-abc" }
    ],
    (message) => warnings.push(message)
  )
  assert.equal(count, 1)
  assert.deepEqual(lifted, ["onebot:42:onebot-v11:group:8:-:-"])
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /could not lift the archive mark of onebot:42:onebot-v11:private:-:-:7/)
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
        { id: "onebot:42:onebot-v11:private:-:-:8", cwd: join(home, "somewhere-else") },
        { id: "session-abc", cwd: join(home, "onebot") }
      ],
      (message) => warnings.push(message)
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
