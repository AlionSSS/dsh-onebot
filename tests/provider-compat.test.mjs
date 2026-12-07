import assert from "node:assert/strict"
import { test } from "node:test"
import { ensureSystemRoleDefault } from "../lib/index.js"

/** Minimal stand-in for `ctx.settings`; `ensureSystemRoleDefault` only touches these. */
function settingsOf(entries, { writable = true, fail = false } = {}) {
  const calls = []
  return {
    calls,
    surface: {
      writable,
      describe: () => entries.map((entry) => ({ revision: 7, ...entry })),
      mutate: async (ns, ops, revision) => {
        calls.push({ ns, ops, revision })
        if (fail) throw new Error("write rejected")
      }
    }
  }
}

const providers = (extra = {}) => ({
  "llm-pi-ai": {
    config: {},
    value: { providers: { upstream: { api: "openai-completions", ...extra } } }
  }
})

/** `ensureSystemRoleDefault` reads `ctx.get("settings")` and nothing else. */
const contextOf = (settings) => ({ get: (key) => (key === "settings" ? settings : undefined) })

await test("a route without the switch gets compat.supportsDeveloperRole=false", async () => {
  const { surface, calls } = settingsOf([{ ns: "llm-pi-ai", value: providers()["llm-pi-ai"].value }])
  const outcome = await ensureSystemRoleDefault(contextOf(surface), "upstream")
  assert.equal(outcome, "set")
  assert.deepEqual(calls, [
    {
      ns: "llm-pi-ai",
      revision: 7,
      ops: [{ op: "set", path: ["providers", "upstream", "compat", "supportsDeveloperRole"], value: false }]
    }
  ])
})

await test("an explicit switch is never overwritten", async () => {
  for (const declared of [true, false]) {
    const { surface, calls } = settingsOf([
      {
        ns: "llm-pi-ai",
        value: { providers: { upstream: { compat: { supportsDeveloperRole: declared } } } }
      }
    ])
    assert.equal(await ensureSystemRoleDefault(contextOf(surface), "upstream"), "present")
    assert.equal(calls.length, 0)
  }
})

await test("routes outside the configurable entry, read-only profiles and missing services are skipped", async () => {
  const entry = { ns: "llm-pi-ai", value: providers()["llm-pi-ai"].value }
  assert.equal(await ensureSystemRoleDefault(contextOf(settingsOf([entry]).surface), "other"), "unmatched")
  assert.equal(await ensureSystemRoleDefault(contextOf(settingsOf([entry], { writable: false }).surface), "upstream"), "unavailable")
  assert.equal(await ensureSystemRoleDefault(contextOf(undefined), "upstream"), "unavailable")
})

await test("a rejected write reports failure instead of throwing", async () => {
  const { surface } = settingsOf([{ ns: "llm-pi-ai", value: providers()["llm-pi-ai"].value }], { fail: true })
  assert.equal(await ensureSystemRoleDefault(contextOf(surface), "upstream"), "failed")
})
