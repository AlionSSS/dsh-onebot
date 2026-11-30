import { CONNECTION_FIELDS } from './connection-fields'

/** How one configuration value is edited and rendered. */
export type FieldKind = 'text' | 'number' | 'boolean' | 'lines' | 'enum'

/** Connection modes the transport implements. */
export type TransportMode = 'forward-ws' | 'reverse-ws' | 'http'

export type GroupId = 'connection' | 'reply' | 'access' | 'advanced'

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
}

/** One collapsible group of fields. */
export interface GroupSpec {
  readonly id: GroupId
  readonly fields: readonly FieldSpec[]
}

const transportOptions = ['forward-ws', 'reverse-ws', 'http'] as const
const accessOptions = ['disabled', 'allowlist', 'blocklist'] as const

/** Translation key for one enum id. */
const optionKeys: Readonly<Record<string, string>> = {
  'forward-ws': 'transportForwardWs',
  'reverse-ws': 'transportReverseWs',
  http: 'transportHttp',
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
      { key: 'url', kind: 'text', required: true, modes: ['forward-ws', 'http'] },
      { key: 'listenHost', kind: 'text', required: true, modes: ['reverse-ws', 'http'] },
      { key: 'listenPort', kind: 'number', min: 1, max: 65535, modes: ['reverse-ws', 'http'] },
      { key: 'listenPath', kind: 'text', required: true, modes: ['reverse-ws', 'http'] },
      { key: 'accessToken', kind: 'text', secret: true, modes: ['forward-ws', 'http'] },
      { key: 'reverseAccessToken', kind: 'text', secret: true, modes: ['reverse-ws'] },
      { key: 'webhookSecret', kind: 'text', secret: true, modes: ['http'] },
      { key: 'heartbeatTimeout', kind: 'number', min: 0 }
    ]
  },
  {
    id: 'reply',
    fields: [
      { key: 'respondToPrivate', kind: 'boolean' },
      { key: 'respondToGroup', kind: 'boolean' },
      { key: 'quoteReplies', kind: 'boolean' },
      { key: 'groupMentionOnly', kind: 'boolean' },
      { key: 'groupContextEnabled', kind: 'boolean' },
      { key: 'commandPrefix', kind: 'text' },
      { key: 'groupKeywords', kind: 'lines' },
      { key: 'modelProvider', kind: 'text' },
      { key: 'model', kind: 'text' }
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
 * Whether the outbound address uses the scheme its mode can dial:
 * forward WebSocket needs `ws(s)://`, the HTTP API needs `http(s)://`.
 */
export function urlSchemeOk(value: string, mode: TransportMode): boolean {
  try {
    const { protocol } = new URL(value)
    return mode === 'http'
      ? protocol === 'http:' || protocol === 'https:'
      : protocol === 'ws:' || protocol === 'wss:'
  } catch {
    return false
  }
}

/** Text a field shows for one configuration value. */
export function formatValue(field: FieldSpec, value: unknown): string | boolean {
  if (field.kind === 'boolean') return value === true
  if (field.kind === 'lines') return Array.isArray(value) ? value.join('\n') : ''
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  return ''
}

/** Shape a draft string, or `undefined` when the draft cannot be stored. */
export function parseValue(field: FieldSpec, draft: string | boolean): unknown {
  if (field.kind === 'boolean') return draft === true
  if (typeof draft !== 'string') return undefined
  if (field.kind === 'lines')
    return [...new Set(draft.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))]
  if (field.kind === 'enum') return field.options?.includes(draft) ? draft : undefined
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
  const parsed = parseValue(field, draft)
  if (parsed === undefined) return true
  if (field.kind === 'lines') return JSON.stringify(parsed) !== JSON.stringify(stored ?? [])
  return parsed !== stored
}
