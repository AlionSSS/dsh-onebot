import assert from "node:assert/strict"
import { test } from "node:test"
import { resolveModelSelection } from "../lib/index.js"

const base = { provider: "dsh-default-provider", model: "dsh-default-model" }

void test("empty bot-level model keeps the DSH default", () => {
  assert.deepEqual(resolveModelSelection(base, { modelProvider: "", model: "" }), base)
})

void test("a complete bot-level pair overrides the DSH default", () => {
  assert.deepEqual(
    resolveModelSelection(base, { modelProvider: "token-maox", model: "TM ·DeepSeek-V4.1" }),
    { provider: "token-maox", model: "TM ·DeepSeek-V4.1" }
  )
})

void test("a half-filled pair is ignored instead of guessing", () => {
  assert.deepEqual(resolveModelSelection(base, { modelProvider: "only-provider", model: "" }), base)
  assert.deepEqual(resolveModelSelection(base, { modelProvider: "", model: "only-model" }), base)
})
