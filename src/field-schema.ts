import { CONNECTION_FIELDS } from './connection-fields'

/** How one configuration value is edited and rendered. */
export type FieldKind = 'text' | 'number' | 'boolean' | 'lines' | 'enum' | 'model' | 'paragraph'

/** Connection modes the transport implements. */
export type TransportMode = 'forward-ws' | 'reverse-ws'

export type GroupId = 'connection' | 'bot' | 'reply' | 'access' | 'advanced'

/** A provider/model pair the bot is pinned to; both halves are empty when it inherits. */
export interface ModelSelectionPair {
  readonly provider: string
  readonly model: string
}

/** One editable configuration field. */
export interface FieldSpec {
  readonly key: string
  readonly kind: FieldKind
  /** Smallest accepted integer for {@link FieldKind} `number`. */
  readonly min?: number
  /** Largest accepted integer for {@link FieldKind} `number`. */
  readonly max?: number
  /** Reject a blank value; text fields are otherwise free to be empty. */
  readonly required?: boolean
  /** Accepted ids for {@link FieldKind} `enum`; each id also names its label key. */
  readonly options?: readonly string[]
  /** Mask the value like a password until the reader opts to reveal it. */
  readonly secret?: boolean
  /** Modes this field matters for; absent means every mode. */
  readonly modes?: readonly TransportMode[]
  /** Every configuration key one row writes, when it spans more than one. */
  readonly keys?: readonly string[]
  /**
   * Put the control on the label's right instead of under it. Enums, numbers
   * and the model picker always do; a short single-line text opts in here.
   */
  readonly inline?: boolean
}

/** One collapsible group of fields. */
export interface GroupSpec {
  readonly id: GroupId
  readonly fields: readonly FieldSpec[]
}

const transportOptions = ['forward-ws', 'reverse-ws'] as const
const accessOptions = ['disabled', 'allowlist', 'blocklist'] as const

/** Translation key for one enum id. */
const optionKeys: Readonly<Record<string, string>> = {
  'forward-ws': 'transportForwardWs',
  'reverse-ws': 'transportReverseWs',
  disabled: 'accessDisabled',
  allowlist: 'accessAllowlist',
  blocklist: 'accessBlocklist'
}

/** Key the dictionary stores this enum id's label under. */
export function optionKey(id: string): string {
  return optionKeys[id] ?? id
}

/** Every field the page edits, in reading order. */
export const groups: readonly GroupSpec[] = [
  {
    id: 'connection',
    fields: [
      { key: 'transport', kind: 'enum', options: transportOptions },
      { key: 'url', kind: 'text', required: true, modes: ['forward-ws'] },
      { key: 'listenHost', kind: 'text', required: true, inline: true, modes: ['reverse-ws'] },
      { key: 'listenPort', kind: 'number', min: 1, max: 65535, modes: ['reverse-ws'] },
      { key: 'listenPath', kind: 'text', required: true, inline: true, modes: ['reverse-ws'] },
      { key: 'accessToken', kind: 'text', secret: true, modes: ['forward-ws'] },
      { key: 'reverseAccessToken', kind: 'text', secret: true, modes: ['reverse-ws'] },
      { key: 'heartbeatTimeout', kind: 'number', min: 0 }
    ]
  },
  {
    id: 'bot',
    fields: [
      { key: 'persona', kind: 'paragraph' },
      { key: 'model', kind: 'model', keys: ['modelProvider', 'model'] },
      { key: 'respondToPrivate', kind: 'boolean' },
      { key: 'respondToGroup', kind: 'boolean' },
      { key: 'groupMentionOnly', kind: 'boolean' },
      { key: 'groupKeywords', kind: 'lines' },
      { key: 'timeAwareness', kind: 'boolean' }
    ]
  },
  {
    id: 'reply',
    fields: [
      { key: 'quoteReplies', kind: 'boolean' },
      { key: 'groupContextEnabled', kind: 'boolean' },
      { key: 'commandPrefix', kind: 'text', inline: true },
      { key: 'segmentedReply', kind: 'boolean' },
      { key: 'segmentedReplyPattern', kind: 'text' },
      { key: 'segmentedReplyMaxChars', kind: 'number', min: 0 },
      { key: 'segmentedReplyMinInterval', kind: 'number', min: 0 },
      { key: 'segmentedReplyMaxInterval', kind: 'number', min: 0 }
    ]
  },
  {
    id: 'access',
    fields: [
      { key: 'userAccessMode', kind: 'enum', options: accessOptions },
      { key: 'userIds', kind: 'lines' },
      { key: 'groupAccessMode', kind: 'enum', options: accessOptions },
      { key: 'groupIds', kind: 'lines' }
    ]
  },
  {
    id: 'advanced',
    fields: [
      { key: 'reconnectInterval', kind: 'number', min: 0, modes: ['forward-ws'] },
      { key: 'requestTimeout', kind: 'number', min: 1 },
      { key: 'imageHosts', kind: 'lines' }
    ]
  }
]

const fields = new Map<string, FieldSpec>(
  groups.flatMap((group) => group.fields.map((field) => [field.key, field] as const))
)

/** Look up one field's editing rules. */
export function fieldOf(key: string): FieldSpec | undefined {
  return fields.get(key)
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
  if (field.kind === 'lines') return JSON.stringify(parsed) !== JSON.stringify(stored ?? [])
  return parsed !== stored
}
