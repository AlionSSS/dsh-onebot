/** Minimal shape of a logged session event this adapter reads. */
export interface LoggedSessionEvent {
  readonly type: string
  readonly seq: number
  readonly data?: { readonly id?: string } | null
}

/**
 * Seq of the logged `user/message` event carrying `messageId`. Surface nodes and
 * `deriveMessages()` are not index-aligned — empty assistant nodes drop out of
 * the derivation — so the durable event log is the only reliable map from a
 * message id to the surface position a replacement must target.
 */
export function messageEventSeq(
  events: readonly LoggedSessionEvent[],
  messageId: string
): number | undefined {
  for (const event of events) {
    if (event.type === "user/message" && event.data?.id === messageId) return event.seq
  }
  return undefined
}
