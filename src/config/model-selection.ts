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
