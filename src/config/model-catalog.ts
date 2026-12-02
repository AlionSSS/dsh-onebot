import type { Context } from "@deepseek-ai/cordis"

/** One provider/model pair a bot can be pinned to. */
export interface ModelRoute {
  /** Registered provider route key. */
  readonly provider: string
  /** Human-readable provider name for the picker. */
  readonly providerName: string
  /** Model id the provider accepts. */
  readonly model: string
  /** Human-readable model name, falling back to the id. */
  readonly modelName: string
}

/** What the settings page needs to render the model picker. */
export interface ModelCatalog {
  /** The DSH default the bot inherits when no route is pinned. */
  readonly fallback: { readonly provider: string; readonly model: string }
  /** Every selectable route, grouped by provider in registration order. */
  readonly routes: readonly ModelRoute[]
  /** Providers whose model list could not be read, and why. */
  readonly failures: readonly { readonly provider: string; readonly message: string }[]
}

/** The subset of the host LLM registry this module reads. */
interface LlmCatalog {
  listProviders(): readonly { readonly id: string; readonly name: string }[]
  listModels(provider: string): Promise<readonly { readonly id: string; readonly name: string }[]>
}

/**
 * Serve the host's model catalog to the settings page.
 *
 * The page cannot query the host LLM registry itself, and asking every provider
 * for its models may hit the network, so results are shared for a short window:
 * a page that mounts twice must not make the providers answer twice.
 *
 * @param ctx - host plugin context.
 * @param ttlMs - how long one catalog answer is reused.
 * @returns a reader that resolves the current catalog.
 */
export function createModelCatalogReader(
  ctx: Context,
  ttlMs = 10_000
): () => Promise<ModelCatalog> {
  let cached: { readonly at: number; readonly value: ModelCatalog } | undefined
  return async () => {
    if (cached !== undefined && Date.now() - cached.at < ttlMs) return cached.value
    const value = await readCatalog(ctx)
    cached = { at: Date.now(), value }
    return value
  }
}

async function readCatalog(ctx: Context): Promise<ModelCatalog> {
  const fallback = defaultSelection(ctx)
  const llm = ctx.get("llm") as LlmCatalog | undefined
  if (llm === undefined)
    return { fallback, routes: [], failures: [{ provider: "", message: "llm service unavailable" }] }
  let providers: readonly { readonly id: string; readonly name: string }[]
  try {
    providers = llm.listProviders()
  } catch (error) {
    return { fallback, routes: [], failures: [{ provider: "", message: messageOf(error) }] }
  }
  // One broken provider must not hide the others, and its failure keeps the
  // provider's position so the picker order stays deterministic.
  const answers = await Promise.all(
    providers.map(async (provider) => {
      try {
        const models = await llm.listModels(provider.id)
        const routes = models.map((model) => ({
          provider: provider.id,
          providerName: provider.name || provider.id,
          model: model.id,
          modelName: model.name || model.id
        }))
        return { routes, failure: undefined }
      } catch (error) {
        return { routes: [], failure: { provider: provider.id, message: messageOf(error) } }
      }
    })
  )
  return {
    fallback,
    routes: answers.flatMap((answer) => answer.routes),
    failures: answers.flatMap((answer) => (answer.failure === undefined ? [] : [answer.failure]))
  }
}

function defaultSelection(ctx: Context): ModelCatalog["fallback"] {
  try {
    const selection = ctx.agentDefaultModel.currentSelection()
    return { provider: selection.provider, model: selection.model }
  } catch {
    return { provider: "", model: "" }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
