export interface ModelSelection {
  readonly provider: string
  readonly model: string
}

/**
 * Bot-level override for the chat model.
 *
 * A partial pair (only provider or only model) is ignored instead of guessed: the bot keeps
 * inheriting the DSH default, so a half-filled form can never route traffic to an unintended model.
 */
export function resolveModelSelection(
  base: ModelSelection,
  config: { readonly modelProvider: string; readonly model: string }
): ModelSelection {
  if (config.modelProvider === "" || config.model === "") return base
  return { provider: config.modelProvider, model: config.model }
}

/** Route control a live loop Agent carries; the public Agent face types only its id. */
interface MutableRoute {
  current(): ModelSelection | undefined
  select(selection: ModelSelection): void
}

/**
 * Whether the host exposes the per-Agent route that {@link pinModelSelection} writes.
 *
 * Hosts from 0.2.2 keep the session's recorded route and let an agent switch it, so the
 * bot can pin its configured model itself. Hosts up to 0.2.1 have no such route and only
 * accept a mutable reference through `installModelSelection`.
 */
export function hasMutableRoute(agent: unknown): boolean {
  const model = (agent as { readonly model?: Partial<MutableRoute> } | null | undefined)?.model
  return typeof model?.current === "function" && typeof model.select === "function"
}

/**
 * Align a live session with the configured chat model.
 *
 * DSH folds every request header into the session's `modelSelection` projection and
 * `AgentModel.current()` prefers that record over the options handed to create/resume.
 * A session that once ran on another model therefore keeps it forever, so a config
 * change only reaches it through an explicit `model.select()`. Returns whether the
 * session had to be switched.
 */
export function pinModelSelection(agent: unknown, wanted: ModelSelection): boolean {
  const model = (agent as { readonly model?: MutableRoute } | null | undefined)?.model
  if (!hasMutableRoute(agent) || model === undefined) return false
  const current = model.current()
  if (
    current !== undefined &&
    current.provider === wanted.provider &&
    current.model === wanted.model
  )
    return false
  model.select({ provider: wanted.provider, model: wanted.model })
  return true
}
