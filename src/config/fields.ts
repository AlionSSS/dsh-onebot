import { TRANSPORT_MODES, type OneBotTransportMode } from "../protocol/types"

export type { OneBotTransportMode }

/** Kept as the settings schema's name for the same union. */
export type TransportMode = OneBotTransportMode

/** Reply-control modes for users and groups. */
export const REPLY_MODES = ["disabled", "allowlist", "blocklist"] as const
export type OneBotReplyMode = (typeof REPLY_MODES)[number]

/** Roles that may run one adapter command. */
export const COMMAND_ROLES = ["owner", "admin", "systemAdmin"] as const
export type CommandRole = (typeof COMMAND_ROLES)[number]

/** Default splitter: each sentence with its trailing punctuation, or the tail. */
export const defaultSegmentedReplyPattern = ".*?[。？！~…]+|.+$"

/** How one configuration value is validated and typed. */
export type FieldType = "string" | "number" | "boolean" | "strings" | "enum"

/** How one configuration value is edited and rendered. */
export type FieldKind =
  | "text"
  | "number"
  | "boolean"
  | "lines"
  | "enum"
  | "model"
  | "paragraph"
  | "roles"
  | "tools"

/** The collapsible sections of the settings page, in reading order. */
export const GROUP_IDS = ["connection", "bot", "tools", "reply", "replyControl", "advanced", "commands"] as const
export type GroupId = (typeof GROUP_IDS)[number]

/**
 * One configuration field, declared once.
 *
 * Everything static about a field lives here: its value type and default (the
 * host schema), its editing rules (the settings page), and the section it sits
 * in. Labels and hints are keyed by convention (`key` / `${key}Hint`) in the
 * locale dictionaries, so adding a field never means editing five lists.
 */
export interface FieldSpec {
  readonly key: string
  readonly type: FieldType
  readonly kind: FieldKind
  readonly group: GroupId
  /** Value used when the configuration omits this key. */
  readonly default: string | number | boolean | readonly string[]
  /** Accepted ids for `enum`; the configuration union is built from them. */
  readonly options?: readonly string[]
  /** Smallest accepted integer for {@link FieldType} `number`. */
  readonly min?: number
  /** Largest accepted integer for {@link FieldType} `number`. */
  readonly max?: number
  /** Numeric increment constraint for {@link FieldType} `number`. */
  readonly step?: number
  /** Reject a blank value; text fields are otherwise free to be empty. */
  readonly required?: boolean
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
  /** Configuration-only key: no row, because another row's `keys` edits it. */
  readonly hidden?: boolean
}

/**
 * Every configuration field the plugin owns, in page reading order.
 *
 * This array is the single source of truth: {@link OneBotConfig}, the host
 * validation schema and {@link groups} are all derived from it. Declare a field
 * once here and the type, default, validation range and page row follow.
 */
export const FIELD_SPECS = [
  // Connection
  {
    key: "transport",
    type: "enum",
    kind: "enum",
    group: "connection",
    options: TRANSPORT_MODES,
    default: "forward-ws"
  },
  {
    key: "url",
    type: "string",
    kind: "text",
    group: "connection",
    default: "ws://127.0.0.1:3001",
    required: true,
    modes: ["forward-ws"]
  },
  {
    key: "listenHost",
    type: "string",
    kind: "text",
    group: "connection",
    default: "127.0.0.1",
    required: true,
    inline: true,
    modes: ["reverse-ws"]
  },
  {
    key: "listenPort",
    type: "number",
    kind: "number",
    group: "connection",
    default: 6199,
    min: 1,
    max: 65535,
    step: 1,
    modes: ["reverse-ws"]
  },
  {
    key: "listenPath",
    type: "string",
    kind: "text",
    group: "connection",
    default: "/ws",
    required: true,
    inline: true,
    modes: ["reverse-ws"]
  },
  {
    key: "accessToken",
    type: "string",
    kind: "text",
    group: "connection",
    default: "",
    secret: true,
    modes: ["forward-ws"]
  },
  {
    key: "reverseAccessToken",
    type: "string",
    kind: "text",
    group: "connection",
    default: "",
    secret: true,
    modes: ["reverse-ws"]
  },
  {
    key: "heartbeatTimeout",
    type: "number",
    kind: "number",
    group: "connection",
    default: 120000,
    min: 0,
    step: 1
  },

  // Bot
  {
    key: "keepDshPrompt",
    type: "boolean",
    kind: "boolean",
    group: "bot",
    default: false
  },
  {
    key: "persona",
    type: "string",
    kind: "paragraph",
    group: "bot",
    default: ""
  },
  {
    key: "model",
    type: "string",
    kind: "model",
    group: "bot",
    default: "",
    keys: ["modelProvider", "model"]
  },
  {
    key: "modelProvider",
    type: "string",
    kind: "text",
    group: "bot",
    default: "",
    hidden: true
  },
  {
    key: "respondToPrivate",
    type: "boolean",
    kind: "boolean",
    group: "bot",
    default: true
  },
  {
    key: "respondToGroup",
    type: "boolean",
    kind: "boolean",
    group: "bot",
    default: true
  },
  {
    key: "groupMentionOnly",
    type: "boolean",
    kind: "boolean",
    group: "bot",
    default: true
  },
  {
    key: "groupKeywords",
    type: "strings",
    kind: "lines",
    group: "bot",
    default: []
  },

  // Tools
  {
    key: "allowedTools",
    type: "strings",
    kind: "tools",
    group: "tools",
    default: []
  },
  {
    key: "disabledBuiltinTools",
    type: "strings",
    kind: "tools",
    group: "tools",
    default: []
  },

  // Reply behaviour
  {
    key: "quoteReplies",
    type: "boolean",
    kind: "boolean",
    group: "reply",
    default: true
  },
  {
    key: "mentionReplies",
    type: "boolean",
    kind: "boolean",
    group: "reply",
    default: false
  },
  {
    key: "modelMentions",
    type: "boolean",
    kind: "boolean",
    group: "reply",
    default: true
  },
  {
    key: "groupContextEnabled",
    type: "boolean",
    kind: "boolean",
    group: "reply",
    default: true
  },
  {
    key: "commandPrefix",
    type: "string",
    kind: "text",
    group: "reply",
    default: "",
    inline: true
  },
  {
    key: "segmentedReply",
    type: "boolean",
    kind: "boolean",
    group: "reply",
    default: false
  },
  {
    key: "segmentedReplyPattern",
    type: "string",
    kind: "text",
    group: "reply",
    default: defaultSegmentedReplyPattern
  },
  {
    key: "segmentedReplyMaxChars",
    type: "number",
    kind: "number",
    group: "reply",
    default: 150,
    min: 0,
    step: 1
  },
  {
    key: "segmentedReplyMinInterval",
    type: "number",
    kind: "number",
    group: "reply",
    default: 1500,
    min: 0,
    step: 1
  },
  {
    key: "segmentedReplyMaxInterval",
    type: "number",
    kind: "number",
    group: "reply",
    default: 3500,
    min: 0,
    step: 1
  },

  // Reply control
  {
    key: "userAccessMode",
    type: "enum",
    kind: "enum",
    group: "replyControl",
    options: REPLY_MODES,
    default: "disabled"
  },
  {
    key: "userIds",
    type: "strings",
    kind: "lines",
    group: "replyControl",
    default: []
  },
  {
    key: "groupAccessMode",
    type: "enum",
    kind: "enum",
    group: "replyControl",
    options: REPLY_MODES,
    default: "disabled"
  },
  {
    key: "groupIds",
    type: "strings",
    kind: "lines",
    group: "replyControl",
    default: []
  },

  // Advanced
  {
    key: "reconnectInterval",
    type: "number",
    kind: "number",
    group: "advanced",
    default: 5000,
    min: 0,
    step: 1,
    modes: ["forward-ws"]
  },
  {
    key: "requestTimeout",
    type: "number",
    kind: "number",
    group: "advanced",
    default: 30000,
    min: 1,
    step: 1
  },
  {
    key: "imageHosts",
    type: "strings",
    kind: "lines",
    group: "advanced",
    default: []
  },

  // Command governance
  {
    key: "commandGovernance",
    type: "boolean",
    kind: "boolean",
    group: "commands",
    default: true
  },
  {
    key: "commandAdminIds",
    type: "strings",
    kind: "lines",
    group: "commands",
    default: []
  },
  {
    key: "commandResetRoles",
    type: "strings",
    kind: "roles",
    group: "commands",
    options: COMMAND_ROLES,
    default: ["systemAdmin"]
  },
  {
    key: "commandNewRoles",
    type: "strings",
    kind: "roles",
    group: "commands",
    options: COMMAND_ROLES,
    default: ["systemAdmin"]
  }
] as const satisfies readonly FieldSpec[]

/** One collapsible group of fields. */
export interface GroupSpec {
  readonly id: GroupId
  readonly fields: readonly FieldSpec[]
}

/** Every field the page edits, in reading order; hidden keys stay out. */
export const groups: readonly GroupSpec[] = GROUP_IDS.map((id) => ({
  id,
  fields: FIELD_SPECS.filter(
    (spec) => spec.group === id && (spec as FieldSpec).hidden !== true
  )
}))

const byKey = new Map<string, FieldSpec>(FIELD_SPECS.map((spec) => [spec.key, spec]))

/** Look up one field's declared facts. */
export function fieldOf(key: string): FieldSpec | undefined {
  return byKey.get(key)
}

type Specs = (typeof FIELD_SPECS)[number]

/** Every configuration key the plugin owns. */
export type FieldKey = Specs["key"]

/** The value a field type validates to. */
type SpecValue<S> = S extends { readonly type: "number" }
  ? number
  : S extends { readonly type: "boolean" }
    ? boolean
    : S extends { readonly type: "strings" }
      ? readonly string[]
      : S extends { readonly type: "enum"; readonly options: readonly (infer Option)[] }
        ? Option
        : string

/**
 * The plugin configuration, derived from {@link FIELD_SPECS}.
 *
 * Deriving it (instead of declaring a parallel interface) is what makes the
 * table the only place a field is defined: a key with no spec cannot exist, and
 * a spec without copy fails the locale check.
 */
export type OneBotConfig = { [S in Specs as S["key"]]: SpecValue<S> }
