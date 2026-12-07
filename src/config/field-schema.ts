import { CONNECTION_FIELDS } from './connection-fields'
import type { FieldSpec, TransportMode } from './fields'

export {
  FIELD_SPECS,
  fieldOf,
  groups,
  type FieldKey,
  type FieldKind,
  type FieldSpec,
  type FieldType,
  type GroupId,
  type GroupSpec,
  type OneBotReplyMode,
  type OneBotConfig,
  type OneBotConfigPatch,
  type OneBotEditableConfig,
  type OneBotTransportMode,
  type TransportMode
} from './fields'

/** A provider/model pair the bot is pinned to; both halves are empty when it inherits. */
export interface ModelSelectionPair {
  readonly provider: string
  readonly model: string
}

/** Translation key for one enum id. */
const optionKeys: Readonly<Record<string, string>> = {
  'forward-ws': 'transportForwardWs',
  'reverse-ws': 'transportReverseWs',
  disabled: 'replyDisabled',
  allowlist: 'replyAllowlist',
  blocklist: 'replyBlocklist'
}

/** Key the dictionary stores this enum id's label under. */
export function optionKey(id: string): string {
  return optionKeys[id] ?? id
}

/** True when saving this field rebuilds the transport. */
export function isConnectionField(key: string): boolean {
  return (CONNECTION_FIELDS as readonly string[]).includes(key)
}

/** True when the field carries meaning in the given connection mode. */
export function appliesToMode(field: FieldSpec, mode: TransportMode): boolean {
  return field.modes === undefined || field.modes.includes(mode)
}

/**
 * Whether the outbound address is a WebSocket URL the forward transport can dial.
 */
export function urlSchemeOk(value: string): boolean {
  try {
    const { protocol } = new URL(value)
    return protocol === 'ws:' || protocol === 'wss:'
  } catch {
    return false
  }
}

/**
 * Encode one provider/model pair as the picker's single value.
 *
 * The pair is stored in two configuration keys; the row shows them joined at the
 * first `/`, which is unambiguous because a provider route key never contains one.
 * Either half blank means the row carries no pin at all.
 */
export function modelRoute(provider: string, model: string): string {
  return provider === '' || model === '' ? '' : `${provider}/${model}`
}

/** Decode a picker value; `undefined` when only one half is filled. */
export function parseModelRoute(route: string): ModelSelectionPair | undefined {
  if (route === '') return { provider: '', model: '' }
  const at = route.indexOf('/')
  if (at <= 0 || at === route.length - 1) return undefined
  return { provider: route.slice(0, at), model: route.slice(at + 1) }
}

/** Text a field shows for one configuration value. */
export function formatValue(field: FieldSpec, value: unknown): string | boolean {
  if (field.kind === 'boolean') return value === true
  if (field.kind === 'lines') return Array.isArray(value) ? value.join('\n') : ''
  if (field.kind === 'roles') return Array.isArray(value) ? value.join(',') : ''
  if (field.kind === 'tools') return Array.isArray(value) ? value.join(',') : ''
  if (field.kind === 'model') {
    const pair = (value ?? {}) as Partial<ModelSelectionPair>
    return modelRoute(pair.provider ?? '', pair.model ?? '')
  }
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  return ''
}

/** Shape a draft string, or `undefined` when the draft cannot be stored. */
export function parseValue(field: FieldSpec, draft: string | boolean): unknown {
  if (field.kind === 'boolean') return draft === true
  if (typeof draft !== 'string') return undefined
  if (field.kind === 'model') return parseModelRoute(draft)
  if (field.kind === 'lines')
    return [...new Set(draft.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))]
  if (field.kind === 'roles')
    return [...new Set(draft.split(',').map((id) => id.trim()).filter((id) => field.options?.includes(id)))]
  if (field.kind === 'tools')
    return [...new Set(draft.split(',').map((name) => name.trim()).filter(Boolean))]
  if (field.kind === 'enum') return field.options?.includes(draft) ? draft : undefined
  if (field.kind === 'paragraph') return draft
  if (field.kind === 'text')
    return field.required === true && draft.trim() === '' ? undefined : draft
  const number = Number(draft.trim())
  if (!draft.trim() || !Number.isSafeInteger(number)) return undefined
  if (number < (field.min ?? 0)) return undefined
  if (field.max !== undefined && number > field.max) return undefined
  return number
}

/** Compare a draft against the stored value it would replace. */
export function changed(field: FieldSpec, draft: string | boolean, stored: unknown): boolean {
  if (field.kind === 'model') {
    const parsed = parseModelRoute(typeof draft === 'string' ? draft : '')
    if (parsed === undefined) return true
    const pair = (stored ?? {}) as Partial<ModelSelectionPair>
    return parsed.provider !== (pair.provider ?? '') || parsed.model !== (pair.model ?? '')
  }
  const parsed = parseValue(field, draft)
  if (parsed === undefined) return true
  if (field.kind === 'roles' || field.kind === 'tools') {
    const order = (left: string, right: string) => left.localeCompare(right)
    const next = Array.isArray(parsed) ? parsed.map(String).sort(order) : []
    const previous = Array.isArray(stored) ? stored.map(String).sort(order) : []
    return JSON.stringify(next) !== JSON.stringify(previous)
  }
  if (field.kind === 'lines') return JSON.stringify(parsed) !== JSON.stringify(stored ?? [])
  return parsed !== stored
}
