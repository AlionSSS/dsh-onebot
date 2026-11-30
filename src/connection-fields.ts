import type { OneBotConfig } from "./types"

/**
 * Fields the transport reads once, when the connection is built. Changing any of
 * them has to rebuild the connection; every other field is read per message, so a
 * save that only touches them must not drop the current one.
 *
 * The browser half imports this list too, so the confirmation it shows cannot
 * drift from the rebuild the host actually performs.
 */
export const CONNECTION_FIELDS = [
  "transport",
  "url",
  "listenHost",
  "listenPort",
  "listenPath",
  "accessToken",
  "reverseAccessToken",
  "webhookSecret",
  "heartbeatTimeout"
] as const

export type OneBotConnectionField = (typeof CONNECTION_FIELDS)[number]

export type OneBotConnectionShape = Pick<OneBotConfig, OneBotConnectionField>

/** Copy the connection-relevant fields out of a configuration. */
export function connectionShape(config: OneBotConfig): OneBotConnectionShape {
  const shape: Record<string, unknown> = {}
  for (const field of CONNECTION_FIELDS) shape[field] = config[field]
  return shape as OneBotConnectionShape
}

/** True when a save would have to rebuild the transport. */
export function reconnects(previous: OneBotConnectionShape, next: OneBotConnectionShape): boolean {
  return CONNECTION_FIELDS.some((field) => previous[field] !== next[field])
}
