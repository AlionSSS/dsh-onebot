import assert from "node:assert/strict"
import { test } from "node:test"
import { createModelCatalogReader } from "../lib/index.js"

const context = (llm, selection = { provider: "deepseek", model: "deepseek-chat" }) => ({
  get: (name) => (name === "llm" ? llm : undefined),
  agentDefaultModel: { currentSelection: () => selection }
})

const routeKeys = (catalog) => catalog.routes.map((route) => `${route.provider}/${route.model}`)

await test("the catalog lists every provider's models in registration order", async () => {
  const llm = {
    listProviders: () => [
      { id: "deepseek", name: "DeepSeek" },
      { id: "openai", name: "OpenAI" }
    ],
    listModels: async (provider) =>
      provider === "deepseek"
        ? [{ id: "deepseek-chat", name: "DeepSeek Chat" }]
        : [{ id: "gpt-5", name: "GPT-5" }]
  }
  const catalog = await createModelCatalogReader(context(llm), 0)()
  assert.deepEqual(catalog.fallback, { provider: "deepseek", model: "deepseek-chat" })
  assert.deepEqual(routeKeys(catalog), ["deepseek/deepseek-chat", "openai/gpt-5"])
  assert.equal(catalog.routes[0].providerName, "DeepSeek")
  assert.equal(catalog.routes[0].modelName, "DeepSeek Chat")
  assert.deepEqual(catalog.failures, [])
})

await test("one provider that cannot list models does not hide the others", async () => {
  const llm = {
    listProviders: () => [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
      { id: "c", name: "C" }
    ],
    listModels: async (provider) => {
      if (provider === "b") throw new Error("boom")
      return [{ id: `${provider}-1`, name: "" }]
    }
  }
  const catalog = await createModelCatalogReader(context(llm), 0)()
  assert.deepEqual(routeKeys(catalog), ["a/a-1", "c/c-1"])
  assert.deepEqual(catalog.failures, [{ provider: "b", message: "boom" }])
  // A provider that names no models still yields a usable label.
  assert.equal(catalog.routes[0].modelName, "a-1")
})

await test("a missing LLM service degrades to an empty catalog", async () => {
  const catalog = await createModelCatalogReader(context(undefined), 0)()
  assert.deepEqual(catalog.routes, [])
  assert.deepEqual(catalog.fallback, { provider: "deepseek", model: "deepseek-chat" })
  assert.equal(catalog.failures.length, 1)
})

await test("an unreadable default selection leaves the fallback blank", async () => {
  const llm = { listProviders: () => [], listModels: async () => [] }
  const ctx = {
    get: () => llm,
    agentDefaultModel: {
      currentSelection: () => {
        throw new Error("not ready")
      }
    }
  }
  const catalog = await createModelCatalogReader(ctx, 0)()
  assert.deepEqual(catalog.fallback, { provider: "", model: "" })
})

await test("answers are shared for the cache window", async () => {
  let calls = 0
  const llm = {
    listProviders: () => [{ id: "a", name: "A" }],
    listModels: async () => {
      calls += 1
      return [{ id: "m", name: "M" }]
    }
  }
  const shared = createModelCatalogReader(context(llm), 60_000)
  await shared()
  await shared()
  assert.equal(calls, 1)
  const fresh = createModelCatalogReader(context(llm), 0)
  await fresh()
  await fresh()
  assert.equal(calls, 3)
})
