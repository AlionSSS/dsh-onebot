import assert from "node:assert/strict"
import { test } from "node:test"
import { createModelCatalogReader, hasMutableRoute, pinModelSelection } from "../lib/index.js"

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

await test("a session recorded on another route is switched to the configured one", async () => {
  const selected = []
  const agent = {
    model: {
      current: () => ({ provider: "xiaomi", model: "mimo-v2.6-flash" }),
      select: (selection) => selected.push(selection)
    }
  }
  const switched = pinModelSelection(agent, { provider: "intern-ai", model: "Sage-S2.1-Flash" })
  assert.equal(switched, true)
  assert.deepEqual(selected, [{ provider: "intern-ai", model: "Sage-S2.1-Flash" }])
})

await test("a session already on the configured route is left untouched", async () => {
  const selected = []
  const agent = {
    model: {
      current: () => ({ provider: "intern-ai", model: "Sage-S2.1-Flash" }),
      select: (selection) => selected.push(selection)
    }
  }
  const switched = pinModelSelection(agent, { provider: "intern-ai", model: "Sage-S2.1-Flash" })
  assert.equal(switched, false)
  assert.deepEqual(selected, [])
})

await test("an agent without a mutable route is tolerated", async () => {
  assert.equal(pinModelSelection({ id: "s" }, { provider: "a", model: "b" }), false)
})

await test("only a host with a switchable route is detected", async () => {
  const mutable = { model: { current: () => undefined, select: () => {} } }
  assert.equal(hasMutableRoute(mutable), true)
  assert.equal(hasMutableRoute({ model: { current: () => undefined } }), false)
  assert.equal(hasMutableRoute({ id: "s" }), false)
  assert.equal(hasMutableRoute(undefined), false)
})
