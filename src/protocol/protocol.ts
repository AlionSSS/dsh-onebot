import type { OneBotId, OneBotSegment } from './types'

const eventIdFields = ['self_id', 'user_id', 'group_id', 'target_id', 'sender_id', 'message_id', 'operator_id']

interface OneBotEventBase {
  post_type: string
  time?: number
  self_id?: string | number
  raw: Record<string, unknown>
  [key: string]: unknown
}

export interface OneBotMessageEvent extends OneBotEventBase {
  post_type: 'message' | 'message_sent'
  message_type: 'private' | 'group'
  self_id: string | number
  user_id: string | number
  group_id?: string | number
  /**
   * Group name attached by the gateway (SnowLuma and other OneBot v11
   * implementations send it on every group message). Not part of the standard,
   * so it stays optional and callers fall back to the group id.
   */
  group_name?: string
  message_id?: string | number
  message: string | OneBotSegment[]
  raw_message: string
  sub_type?: string
  target_id?: string | number
}

export type OneBotEvent = OneBotMessageEvent | OneBotEventBase

export interface OneBotActionResponse<T = unknown> {
  status: string
  retcode: number
  data: T
  message?: string
  wording?: string
  echo?: unknown
}

/** The reply-control facts the reply gates read; structural, so this module needs no configuration type. */
interface ReplyControlConfig {
  readonly respondToPrivate: boolean
  readonly respondToGroup: boolean
  readonly groupMentionOnly: boolean
  readonly groupKeywords: readonly string[]
  readonly commandPrefix: string
  readonly userAccessMode: 'disabled' | 'allowlist' | 'blocklist'
  readonly userIds: readonly string[]
  readonly groupAccessMode: 'disabled' | 'allowlist' | 'blocklist'
  readonly groupIds: readonly string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isId(value: unknown): value is OneBotId {
  return (typeof value === 'string' && value.trim() !== '') || Number.isSafeInteger(value)
}

function decodeCq(value: string, parameter = false): string {
  const decoded = value.replace(/&#91;/g, '[').replace(/&#93;/g, ']')
  return (parameter ? decoded.replace(/&#44;/g, ',') : decoded).replace(/&amp;/g, '&')
}

function cqSegments(message: string): OneBotSegment[] {
  const segments: OneBotSegment[] = []
  const pattern = /\[CQ:([^,\]]+)((?:,[^,\]]+=[^,\]]*)*)\]/g
  let offset = 0
  for (const match of message.matchAll(pattern)) {
    const index = match.index
    if (index > offset)
      segments.push({ type: 'text', data: { text: decodeCq(message.slice(offset, index)) } })
    const data: Record<string, unknown> = {}
    for (const item of match[2].slice(1).split(',')) {
      if (!item) continue
      const separator = item.indexOf('=')
      if (separator >= 0) data[item.slice(0, separator)] = decodeCq(item.slice(separator + 1), true)
    }
    segments.push({ type: match[1], data })
    offset = index + match[0].length
  }
  if (offset < message.length)
    segments.push({ type: 'text', data: { text: decodeCq(message.slice(offset)) } })
  return segments
}

function normalizeSegments(value: unknown): OneBotSegment[] | undefined {
  if (!Array.isArray(value)) return undefined
  const segments: OneBotSegment[] = []
  for (const valueSegment of value) {
    if (!isRecord(valueSegment) || typeof valueSegment.type !== 'string') return undefined
    if (valueSegment.data !== null && !isRecord(valueSegment.data)) return undefined
    segments.push({ type: valueSegment.type, data: valueSegment.data ?? {} })
  }
  return segments
}

export function parseEvent(value: unknown): OneBotEvent | undefined {
  if (!isRecord(value) || typeof value.post_type !== 'string') return undefined
  // JSON.parse may already have rounded an unsafe numeric identifier. Never dispatch it.
  if (eventIdFields.some((key) => typeof value[key] === 'number' && !isId(value[key]))) return undefined
  const raw = value
  if (value.post_type !== 'message' && value.post_type !== 'message_sent')
    return { ...value, raw } as OneBotEvent
  const temporaryTarget = value.target_id ?? value.group_id
  if (
    (value.message_type !== 'private' && value.message_type !== 'group') ||
    !isId(value.self_id) ||
    !isId(value.user_id) ||
    (value.message_id !== undefined && !isId(value.message_id)) ||
    (value.target_id !== undefined && !isId(value.target_id)) ||
    (value.sub_type !== undefined && typeof value.sub_type !== 'string') ||
    (value.message_type === 'group' && !isId(value.group_id)) ||
    (value.message_type === 'private' && value.sub_type === 'group' && !isId(temporaryTarget))
  )
    return undefined

  const segments = normalizeSegments(value.message)
  if (
    typeof value.message !== 'string' &&
    segments === undefined &&
    typeof value.raw_message !== 'string'
  )
    return undefined
  const message =
    typeof value.message === 'string' ? value.message : (segments ?? (value.raw_message as string))
  const rawMessage =
    typeof value.raw_message === 'string'
      ? value.raw_message
      : typeof message === 'string'
        ? message
        : message
            .map((segment) =>
              segment.type === 'text' && typeof segment.data.text === 'string'
                ? segment.data.text
                : ''
            )
            .join('')
  return {
    ...value,
    ...(value.message_type === 'private' && value.sub_type === 'group'
      ? { target_id: temporaryTarget }
      : {}),
    message,
    raw_message: rawMessage,
    raw
  } as OneBotMessageEvent
}

export function isMessageEvent(event: OneBotEvent): event is OneBotMessageEvent {
  return (
    (event.post_type === 'message' || event.post_type === 'message_sent') &&
    'message_type' in event &&
    'user_id' in event &&
    'message' in event &&
    'raw_message' in event
  )
}

export function messageSegments(event: OneBotMessageEvent): OneBotSegment[] {
  return typeof event.message === 'string' ? cqSegments(event.message) : event.message
}

/** Image sources one message carries, restricted to forms the downloader accepts. */
export function imageSources(event: OneBotMessageEvent): string[] {
  return messageSegments(event)
    .filter((segment) => segment.type === 'image')
    .map((segment) => (typeof segment.data.url === 'string' ? segment.data.url : segment.data.file))
    .filter(
      (source): source is string =>
        typeof source === 'string' && /^(?:https?:|data:|base64:\/\/)/i.test(source)
    )
}

export function mentionsSelf(event: OneBotMessageEvent): boolean {
  const selfId = String(event.self_id)
  return messageSegments(event).some(
    (segment) => segment.type === 'at' && String(segment.data.qq) === selfId
  )
}

function replySenderId(data: Readonly<Record<string, unknown>>): OneBotId | undefined {
  // Implementations attach the quoted sender to the reply segment in different
  // shapes; a bare message id cannot identify who was quoted.
  const sender = data.sender_id ?? data.user_id ?? data.sender ?? data.qq
  const id =
    sender !== null && typeof sender === 'object' && 'user_id' in sender
      ? (sender as { user_id?: unknown }).user_id
      : sender
  return isId(id) ? id : undefined
}

function segmentContent(segment: OneBotSegment, selfId: string): string {
  if (segment.type === 'text' && typeof segment.data.text === 'string') return segment.data.text
  if (segment.type === 'at') {
    const qq = segment.data.qq
    if (!isId(qq) && qq !== 'all') return '[mention]'
    if (String(qq) === selfId) return ''
    return qq === 'all' ? '[mention:all]' : `[mention:${String(qq)}]`
  }
  if (segment.type === 'reply') {
    const sender = replySenderId(segment.data)
    if (sender !== undefined) return `[reply:${String(sender)}]`
    if (isId(segment.data.id)) return `[reply:${String(segment.data.id)}]`
  }
  if (segment.type === 'face' && isId(segment.data.id)) return `[face:${String(segment.data.id)}]`
  if (segment.type === 'record') return '[audio]'
  if (segment.type === 'video') return '[video]'
  if (segment.type === 'file') {
    const name = segment.data.name ?? segment.data.file
    return typeof name === 'string' || typeof name === 'number'
      ? `[file:${String(name)}]`
      : '[file]'
  }
  if (segment.type === 'json' || segment.type === 'xml') return `[${segment.type}]`
  if (segment.type === 'forward') {
    const id = segment.data.id
    return isId(id) ? `[forward:${String(id)}]` : '[forward]'
  }
  return segment.type === 'image' ? '' : `[onebot:${segment.type}]`
}

export function messageText(event: OneBotMessageEvent): string {
  return messageSegments(event)
    .map((segment) =>
      segment.type === 'text' && typeof segment.data.text === 'string' ? segment.data.text : ''
    )
    .join('')
    .trim()
}

export function quotedMessageId(event: OneBotMessageEvent): string | undefined {
  for (const segment of messageSegments(event)) {
    if (segment.type === 'reply' && isId(segment.data.id)) return String(segment.data.id)
  }
  return undefined
}

export function messageContent(event: OneBotMessageEvent, stripPrefix = '', skipReply = false): string {
  const selfId = String(event.self_id)
  let remaining = stripPrefix
  const content = messageSegments(event)
    .map((segment) => {
      // A quoted message is rendered as its own block, so its id marker is dropped here.
      if (segment.type === 'reply' && skipReply) return ''
      if (segment.type !== 'text' || typeof segment.data.text !== 'string')
        return segmentContent(segment, selfId)
      const remove = Math.min(remaining.length, segment.data.text.length)
      remaining = remaining.slice(remove)
      return segment.data.text.slice(remove)
    })
    .join('')
    .trim()
  // A mention of the bot is stripped from the body, so a message that does nothing
  // but mention the bot reads as empty. Keep the mention as a marker: it is the
  // whole message, and the turn still has to answer it.
  if (content === '' && mentionsSelf(event)) return '[mention:self]'
  return content
}

export function repliesToSelf(
  event: OneBotMessageEvent,
  sentMessageIds: ReadonlySet<string> = new Set()
): boolean {
  const selfId = String(event.self_id)
  return messageSegments(event).some((segment) => {
    if (segment.type !== 'reply') return false
    const id = segment.data.id
    if ((typeof id === 'string' || typeof id === 'number') && sentMessageIds.has(String(id)))
      return true
    const sender = replySenderId(segment.data)
    return sender !== undefined && String(sender) === selfId
  })
}

export function keywordMatched(event: OneBotMessageEvent, keywords: readonly string[]): boolean {
  const text = messageText(event).toLocaleLowerCase()
  return keywords.some((keyword) => {
    const needle = keyword.trim().toLocaleLowerCase()
    return needle !== '' && text.includes(needle)
  })
}

function idAllowed(
  id: string | number,
  mode: 'disabled' | 'allowlist' | 'blocklist',
  ids: readonly string[]
): boolean {
  if (mode === 'disabled') return true
  const included = ids.includes(String(id))
  return mode === 'allowlist' ? included : !included
}

export function replyAllowed(event: OneBotMessageEvent, config: ReplyControlConfig): boolean {
  if (event.message_type === 'private') {
    if (!config.respondToPrivate) return false
  } else {
    if (!config.respondToGroup || !isId(event.group_id)) return false
  }
  if (!idAllowed(event.user_id, config.userAccessMode, config.userIds)) return false
  if (event.message_type === 'group') {
    if (!idAllowed(event.group_id as string | number, config.groupAccessMode, config.groupIds))
      return false
  }
  return true
}

/** Group role the platform reported for the sender, when it sent one. */
function senderRole(event: OneBotMessageEvent): 'owner' | 'admin' | 'member' | undefined {
  const sender = event.raw.sender
  const role =
    sender !== null && typeof sender === 'object' ? (sender as { role?: unknown }).role : undefined
  return role === 'owner' || role === 'admin' || role === 'member' ? role : undefined
}

/**
 * Whether the sender holds one of the roles allowed to run a command. Private
 * chats are always allowed; in a group, the system admin role is matched by the
 * configured user id list and the group roles come from the platform.
 */
export function commandRoleAllowed(
  event: OneBotMessageEvent,
  roles: readonly string[],
  adminIds: readonly string[]
): boolean {
  if (event.message_type !== 'group') return true
  if (roles.includes('systemAdmin') && adminIds.includes(String(event.user_id))) return true
  const role = senderRole(event)
  if (role === 'owner') return roles.includes('owner')
  if (role === 'admin') return roles.includes('admin')
  return false
}

/** Commands follow the reply switches and, in a group, must mention the bot. */
export function commandAllowed(event: OneBotMessageEvent, config: ReplyControlConfig): boolean {
  if (!replyAllowed(event, config)) return false
  return event.message_type !== 'group' || mentionsSelf(event)
}

export function replyTriggered(
  event: OneBotMessageEvent,
  config: ReplyControlConfig,
  sentMessageIds?: ReadonlySet<string>
): boolean {
  if (!replyAllowed(event, config)) return false
  // Private chat is always a direct conversation; a prefix only strips itself.
  if (event.message_type === 'private') return true
  if (!config.groupMentionOnly) return true
  return mentionsSelf(event) ||
    repliesToSelf(event, sentMessageIds) ||
    keywordMatched(event, config.groupKeywords) ||
    (config.commandPrefix !== '' && messageText(event).startsWith(config.commandPrefix))
}

/**
 * The payload an `at` segment carries. Implementations disagree on the id shape,
 * so any non-empty token without whitespace or control characters is accepted;
 * `all` is reserved for whole-group mentions and rejected here.
 */
export function mentionIdOf(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const id = String(value).trim()
  if (id === '' || id === 'all' || id.length > 256 || !/^[^\s\p{Cc}]+$/u.test(id))
    return undefined
  return id
}

const INLINE_AT_PATTERN = /\[at:([^\]\n]*)\]/g
const NO_SPACE_AFTER_AT_PATTERN = /^[\s,，.。!！?？;；:：、)）\]】」』~…]/u

function appendInlineMentionText(
  segments: OneBotSegment[],
  text: string,
  selfId: string,
  inlineMentions: boolean
): void {
  if (!inlineMentions) {
    segments.push({ type: 'text', data: { text } })
    return
  }
  let offset = 0
  let pendingSpace = false
  INLINE_AT_PATTERN.lastIndex = 0
  for (const match of text.matchAll(INLINE_AT_PATTERN)) {
    const qq = mentionIdOf(match[1])
    if (qq === undefined || qq === selfId) continue
    const index = match.index ?? offset
    const before = text.slice(offset, index)
    if (before !== '') {
      const piece =
        pendingSpace && !NO_SPACE_AFTER_AT_PATTERN.test(before) ? ` ${before}` : before
      segments.push({ type: 'text', data: { text: piece } })
    } else if (pendingSpace || segments[segments.length - 1]?.type === 'at') {
      // Two adjacent mention pills need a space between them to stay readable.
      segments.push({ type: 'text', data: { text: ' ' } })
    }
    segments.push({ type: 'at', data: { qq } })
    offset = index + match[0].length
    pendingSpace = true
  }
  const tail = text.slice(offset)
  if (tail !== '') {
    const piece = pendingSpace && !NO_SPACE_AFTER_AT_PATTERN.test(tail) ? ` ${tail}` : tail
    segments.push({ type: 'text', data: { text: piece } })
  }
}

export function replySegments(
  event: OneBotMessageEvent,
  reply: { text?: string; images: readonly string[]; mentions?: readonly string[] },
  quoteReplies: boolean,
  options?: { readonly inlineMentions?: boolean }
): OneBotSegment[] {
  const segments: OneBotSegment[] = []
  // Private replies never quote: the private chat already identifies the addressee.
  if (quoteReplies && event.message_type === 'group' && event.message_id !== undefined)
    segments.push({ type: 'reply', data: { id: String(event.message_id) } })
  // A mention only makes sense in a group; the id is whatever the OneBot
  // implementation uses for a member.
  if (event.message_type === 'group') {
    const selfId = String(event.self_id)
    for (const mention of reply.mentions ?? []) {
      const qq = mentionIdOf(mention)
      if (qq === undefined || qq === selfId) continue
      segments.push({ type: 'at', data: { qq } })
      // The text needs a gap after the mention pill to stay readable.
      segments.push({ type: 'text', data: { text: ' ' } })
    }
    if (reply.text !== undefined && reply.text !== '') {
      appendInlineMentionText(
        segments,
        reply.text,
        selfId,
        options?.inlineMentions !== false
      )
    }
  } else if (reply.text !== undefined && reply.text !== '') {
    segments.push({ type: 'text', data: { text: reply.text } })
  }
  for (const image of reply.images) segments.push({ type: 'image', data: { file: image } })
  return segments
}

/**
 * Split one final reply into the parts to send as separate messages.
 *
 * Segmentation is skipped when it is disabled, the text reaches the character
 * cap, the pattern cannot be compiled, or fewer than two parts come out; the
 * caller then sends the reply unchanged. Matches keep their punctuation, so the
 * default pattern reproduces the sentence boundaries the model wrote.
 *
 * `String.match` returns only the matches, so everything a pattern skips must
 * be added back: an unmatched line (for example one without sentence
 * punctuation) becomes its own part instead of vanishing, and a punctuation-only
 * remainder stays with the sentence it follows. That is why this does not rely
 * on `.` or `$` crossing newlines.
 */
export function segmentedReplyParts(
  text: string,
  config: {
    readonly segmentedReply: boolean
    readonly segmentedReplyPattern: string
    readonly segmentedReplyMaxChars: number
  }
): string[] | undefined {
  if (!config.segmentedReply) return undefined
  if (Array.from(text).length >= config.segmentedReplyMaxChars) return undefined
  let pattern: RegExp
  try {
    pattern = new RegExp(config.segmentedReplyPattern, 'g')
  } catch {
    return undefined
  }
  // Protect inline `[at:...]` markers so punctuation or `~` inside a user id
  // never causes a mention tag to be split across two messages.
  const markers: string[] = []
  let sentinel = '\uE000'
  while (text.includes(sentinel)) sentinel += '\uE000'
  const masked = text.replace(INLINE_AT_PATTERN, (marker) => {
    const index = markers.length
    markers.push(marker)
    return `${sentinel}AT${index}${sentinel}`
  })
  const restore = (value: string): string => {
    if (markers.length === 0) return value
    return value.replaceAll(
      new RegExp(`${sentinel}AT(\\d+)${sentinel}`, 'g'),
      (_, index: string) => markers[Number(index)] ?? ''
    )
  }

  const parts: string[] = []
  const push = (segment: string): void => {
    const part = restore(segment).trim()
    if (part === '') return
    const last = parts[parts.length - 1]
    // A closing bracket or emoji left between two sentences belongs to the
    // sentence before it, not to a message of its own.
    if (last !== undefined && !/[\p{L}\p{N}]/u.test(part)) {
      parts[parts.length - 1] = last + part
      return
    }
    parts.push(part)
  }
  let cursor = 0
  for (const match of masked.matchAll(pattern)) {
    if (match[0] === '') continue
    const index = match.index ?? cursor
    push(masked.slice(cursor, index))
    push(match[0])
    cursor = index + match[0].length
  }
  push(masked.slice(cursor))
  return parts.length > 1 ? parts : undefined
}

/**
 * A group is one conversation: every member reads and writes the same session,
 * so one member's turn stays visible to the next. Private chat (including the
 * temporary kind) belongs to a single peer.
 */
export function sessionKey(event: OneBotMessageEvent): string {
  const group = event.message_type === 'group' ? String(event.group_id) : '-'
  const temporaryTarget =
    event.message_type === 'private' && event.sub_type === 'group' && event.target_id !== undefined
      ? String(event.target_id)
      : '-'
  const peer = event.message_type === 'group' ? '-' : String(event.user_id)
  return [
    'onebot',
    event.self_id,
    'onebot-v11',
    event.message_type,
    group,
    temporaryTarget,
    peer
  ]
    .map((part) => encodeURIComponent(String(part)))
    .join(':')
}

const senderLabelMaxChars = 40

/**
 * Member- and group-controlled text: control characters are dropped, the
 * brackets and quotes this module wraps labels with are removed, and the length
 * is capped, so a name can never break the framing around it.
 */
export function sanitizeLabel(raw: unknown, maxChars = senderLabelMaxChars): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/[[\]"`]/g, '')
    .trim()
    .slice(0, maxChars)
}

/**
 * Labels a group message with its sender so a shared group session can still
 * attribute each turn.
 */
export function senderName(event: OneBotMessageEvent): string {
  const sender = event.raw.sender
  const raw =
    isRecord(sender) && typeof sender.card === 'string' && sender.card.trim() !== ''
      ? sender.card
      : isRecord(sender) && typeof sender.nickname === 'string'
        ? sender.nickname
        : ''
  return sanitizeLabel(raw)
}

/**
 * The chat this event belongs to, named for the system prompt: a group's name,
 * or the peer's nickname in a private chat (the sender of a private message is
 * the peer). Empty when the gateway omits it, so callers fall back to the id.
 */
export function chatName(event: OneBotMessageEvent): string {
  return event.message_type === 'group' ? sanitizeLabel(event.group_name) : senderName(event)
}

export function senderLabel(event: OneBotMessageEvent): string {
  const name = senderName(event)
  const userId = String(event.user_id)
  return name === '' ? `[${userId}]` : `[${name}(${userId})]`
}

/** Local wall-clock stamp, matching the `HH:MM:SS` prefix AstrBot puts on group history. */
function clock(at: number): string {
  const date = new Date(at)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** `[nickname(user_id)/HH:MM:SS]`, the per-line header AstrBot writes before each body. */
export function stampedSender(event: OneBotMessageEvent, at: number): string {
  const label = senderLabel(event)
  const head = label.endsWith(']') ? label.slice(0, -1) : label
  return `${head}/${clock(at)}]`
}
