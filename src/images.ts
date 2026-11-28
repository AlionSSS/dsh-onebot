import { copyFile, link, mkdir, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { lookup } from 'node:dns/promises'
import { basename, dirname, join } from 'node:path'
import { Agent, fetch } from 'undici'
import type { Context } from '@deepseek-ai/cordis'
import type { ImageAttachmentRef, ImageMediaType, SaveImageAttachment } from '@deepseek-ai/dsh-attachment'

const IMAGE_MEDIA_TYPES = new Set<ImageMediaType>([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif'
])
const VIEW_EXTENSIONS: Readonly<Record<ImageMediaType, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif'
}
const MAX_REDIRECTS = 5
const PUBLIC_IMAGE_AGENT = new Agent({
  connect: {
    async lookup(hostname, options, callback) {
      try {
        const addresses = await lookup(hostname, { all: true, verbatim: true })
        const publicAddresses = addresses.filter(({ address }) => imageAddressAllowed(address))
        if (publicAddresses.length !== addresses.length || publicAddresses.length === 0) {
          callback(new Error('onebot: image URL resolves to a non-public address'), [])
          return
        }
        if (options.all) callback(null, publicAddresses)
        else callback(null, publicAddresses[0].address, publicAddresses[0].family)
      } catch (error) {
        callback(error as Error, [])
      }
    }
  }
})

function ipv4Value(address: string): number {
  return address.split('.').reduce((result, octet) => result * 256 + Number(octet), 0)
}

function inIpv4Range(value: number, base: number, bits: number): boolean {
  const size = 2 ** (32 - bits)
  return value >= base && value < base + size
}

function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const value = ipv4Value(address)
    return ![
      [0x00000000, 8],
      [0x0a000000, 8],
      [0x64400000, 10],
      [0x7f000000, 8],
      [0xa9fe0000, 16],
      [0xac100000, 12],
      [0xc0000000, 24],
      [0xc0000200, 24],
      [0xc0586300, 24],
      [0xc0a80000, 16],
      [0xc6120000, 15],
      [0xc6336400, 24],
      [0xcb007100, 24],
      [0xe0000000, 4]
    ].some(([base, bits]) => inIpv4Range(value, base, bits))
  }
  const normalized = address.toLowerCase()
  if (normalized === '::' || normalized === '::1') return false
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized)
  if (mapped !== null) return isPublicAddress(mapped[1])
  const first = Number.parseInt(normalized.split(':', 1)[0] || '0', 16)
  return (
    (first & 0xfe00) !== 0xfc00 &&
    (first & 0xffc0) !== 0xfe80 &&
    (first & 0xffc0) !== 0xfec0 &&
    (first & 0xff00) !== 0xff00 &&
    !normalized.startsWith('2001:db8:')
  )
}

/**
 * RFC 2544 benchmark range. Proxy fake-IP DNS answers land here; dialling one only ever opens a
 * connection to the proxy, which maps it back to the hostname and applies its own routing rules.
 */
function isProxyFakeAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)
  const ipv4 = isIP(address) === 4 ? address : mapped?.[1]
  return ipv4 !== undefined && inIpv4Range(ipv4Value(ipv4), 0xc6120000, 15)
}

/** Whether a resolved address may be dialled: publicly routable, or a proxy fake-IP answer. */
export function imageAddressAllowed(address: string): boolean {
  return isPublicAddress(address) || isProxyFakeAddress(address)
}

/**
 * Whether a host may serve an inbound image. An empty list keeps the address rule above; a
 * non-empty list is an explicit trust decision for setups it still rejects.
 */
export function imageHostAllowed(
  hostname: string,
  allowedHosts: readonly string[] | undefined
): boolean {
  if (allowedHosts === undefined || allowedHosts.length === 0) return true
  const host = hostname.toLowerCase()
  return allowedHosts.some((entry) => {
    const allowed = entry.trim().toLowerCase()
    return allowed !== '' && (host === allowed || host.endsWith(`.${allowed}`))
  })
}

async function publicImageUrl(
  source: string,
  allowedHosts: readonly string[] | undefined
): Promise<URL> {
  const url = new URL(source)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('onebot: image URL must use http or https')
  }
  if (url.username !== '' || url.password !== '')
    throw new Error('onebot: image URL must not contain credentials')
  if (allowedHosts !== undefined && allowedHosts.length > 0) {
    // Escape hatch for unusual DNS setups: a listed host is trusted outright, whatever address it
    // resolves to. The normal path needs no configuration because proxy fake-IP answers pass the
    // address rule.
    if (!imageHostAllowed(url.hostname, allowedHosts))
      throw new Error(`onebot: image host ${url.hostname} is not allowed`)
    return url
  }
  if (isIP(url.hostname) !== 0 && !isPublicAddress(url.hostname)) {
    throw new Error('onebot: image URL must use a public address')
  }
  return url
}

function mediaType(value: string | null): ImageMediaType {
  const type = value?.split(';', 1)[0]?.trim().toLowerCase()
  if (type !== undefined && IMAGE_MEDIA_TYPES.has(type as ImageMediaType)) {
    return type as ImageMediaType
  }
  throw new Error(`onebot: unsupported image media type ${type ?? '(missing)'}`)
}

function boundedBase64(value: string, maxBytes: number): Uint8Array {
  const compact = value.replace(/\s/g, '')
  if (compact.length > Math.ceil(maxBytes / 3) * 4 + 4) {
    throw new Error(`onebot: image exceeds ${maxBytes} bytes`)
  }
  const data = Buffer.from(compact, 'base64')
  if (data.byteLength > maxBytes) throw new Error(`onebot: image exceeds ${maxBytes} bytes`)
  return data
}

function dataImage(source: string, maxBytes: number): SaveImageAttachment {
  const match = /^data:([^;,]+);base64,(.*)$/is.exec(source)
  if (match === null) throw new Error('onebot: image data source must be base64 encoded')
  return { data: boundedBase64(match[2], maxBytes), mediaType: mediaType(match[1]) }
}

async function httpImage(
  source: string,
  maxBytes: number,
  timeoutMs: number,
  allowedHosts: readonly string[] | undefined
): Promise<SaveImageAttachment> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  // Only the strict mode needs the pinning lookup: an allowlisted host is trusted regardless of
  // the address its proxy hands back.
  const strict = allowedHosts === undefined || allowedHosts.length === 0
  try {
    let url = await publicImageUrl(source, allowedHosts)
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      const response = await fetch(url, {
        ...(strict ? { dispatcher: PUBLIC_IMAGE_AGENT } : {}),
        redirect: 'manual',
        signal: controller.signal
      })
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        if (location === null) throw new Error('onebot: image redirect has no location')
        url = await publicImageUrl(new URL(location, url).href, allowedHosts)
        continue
      }
      if (!response.ok) throw new Error(`onebot: image download failed (${response.status})`)
      const declaredLength = Number(response.headers.get('content-length'))
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        throw new Error(`onebot: image exceeds ${maxBytes} bytes`)
      }
      const type = mediaType(response.headers.get('content-type'))
      if (response.body === null) throw new Error('onebot: image response has no body')
      const chunks: Uint8Array[] = []
      let length = 0
      for await (const chunk of response.body) {
        length += chunk.byteLength
        if (length > maxBytes) throw new Error(`onebot: image exceeds ${maxBytes} bytes`)
        chunks.push(chunk)
      }
      const data = new Uint8Array(length)
      let offset = 0
      for (const chunk of chunks) {
        data.set(chunk, offset)
        offset += chunk.byteLength
      }
      return { data, mediaType: type }
    }
    throw new Error(`onebot: image exceeded ${MAX_REDIRECTS} redirects`)
  } finally {
    clearTimeout(timer)
  }
}

function storeRoot(objectPath: string): string | undefined {
  let current = dirname(objectPath)
  if (basename(current) !== 'objects') current = dirname(current)
  return basename(current) === 'objects' ? dirname(current) : undefined
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

interface ViewTarget {
  readonly object: string
  readonly view: string
  readonly day: string
  readonly time: string
}

function viewTargetOf(ctx: Context, ref: ImageAttachmentRef): ViewTarget | undefined {
  const object = ctx.attachments.imageHostPath(ref)
  if (object === undefined) return undefined
  const root = storeRoot(object)
  if (root === undefined) return undefined
  const now = new Date()
  return {
    object,
    view: join(root, 'view'),
    day: `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`,
    time: `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  }
}

/**
 * Hard-link one stored object under `view/<day>/<time>-<hash>.<ext>` so the file opens in a
 * viewer straight from the filesystem. The store keeps its extensionless content-addressed
 * names; the link shares the same bytes, so this costs a directory entry, not a copy.
 */
async function publishViewCopy(ctx: Context, ref: ImageAttachmentRef): Promise<void> {
  const target = viewTargetOf(ctx, ref)
  if (target === undefined) return
  const dir = join(target.view, target.day)
  await mkdir(dir, { recursive: true })
  const extension = VIEW_EXTENSIONS[ref.mediaType] ?? 'img'
  const link_ = join(dir, `${target.time}-${String(ref.attachmentId).slice(-8)}.${extension}`)
  try {
    await link(target.object, link_)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return
    // A store on another volume cannot be hard-linked, so fall back to a real copy.
    await copyFile(target.object, link_)
  }
}

/**
 * Whether the source carries more than one frame. The attachment store normalizes every GIF and
 * every animated image to a single 8-bit sRGB frame, so those bytes are kept aside for viewing.
 */
function carriesAnimation(input: SaveImageAttachment): boolean {
  if (input.mediaType === 'image/gif') return true
  const bytes = Buffer.from(input.data.buffer, input.data.byteOffset, input.data.byteLength)
  if (input.mediaType === 'image/webp') return bytes.includes('ANIM')
  if (input.mediaType === 'image/png') return bytes.includes('acTL')
  return false
}

/**
 * Keep the submitted bytes of an animated image under `view/originals/<day>/`. Normalization
 * flattens them, so this is the only copy that still animates when opened.
 */
async function publishOriginal(
  ctx: Context,
  input: SaveImageAttachment,
  ref: ImageAttachmentRef
): Promise<void> {
  if (!carriesAnimation(input)) return
  const target = viewTargetOf(ctx, ref)
  if (target === undefined) return
  const dir = join(target.view, 'originals', target.day)
  await mkdir(dir, { recursive: true })
  const extension = VIEW_EXTENSIONS[input.mediaType] ?? 'img'
  const file = join(dir, `${target.time}-${String(ref.attachmentId).slice(-8)}.${extension}`)
  try {
    await writeFile(file, input.data, { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

export async function saveIncomingImages(
  ctx: Context,
  sources: readonly string[],
  requestTimeout: number,
  allowedHosts?: readonly string[]
): Promise<
  Array<{ type: 'image'; attachment: Awaited<ReturnType<Context['attachments']['saveImage']>> }>
> {
  if (sources.length === 0) return []
  const limits = ctx.attachments.imageLimits
  if (sources.length > limits.maxImagesPerMessage) {
    throw new Error(`onebot: message exceeds ${limits.maxImagesPerMessage} images`)
  }
  const inputs: SaveImageAttachment[] = []
  let total = 0
  for (const source of sources) {
    const input = source.startsWith('data:')
      ? dataImage(source, limits.maxImageBytes)
      : source.startsWith('base64://')
        ? (() => {
            throw new Error('onebot: bare base64 image requires a declared media type')
          })()
        : await httpImage(source, limits.maxImageBytes, requestTimeout, allowedHosts)
    total += input.data.byteLength
    if (total > limits.maxMessageImageBytes) {
      throw new Error(`onebot: message images exceed ${limits.maxMessageImageBytes} bytes`)
    }
    inputs.push(input)
  }
  await Promise.all(inputs.map((input) => ctx.attachments.validateImage(input)))
  const blocks = await Promise.all(
    inputs.map(async (input) => ({
      type: 'image' as const,
      attachment: await ctx.attachments.saveImage(input)
    }))
  )
  // View copies and kept originals are a convenience; they must never fail the message itself.
  const quiet = (promise: Promise<void>): Promise<void> =>
    promise.catch((error: unknown) => {
      ctx.logger?.warn(
        `onebot: image view copy skipped: ${error instanceof Error ? error.message : String(error)}`
      )
    })
  await Promise.all(
    blocks.map((block, index) =>
      Promise.all([
        quiet(publishViewCopy(ctx, block.attachment)),
        quiet(publishOriginal(ctx, inputs[index], block.attachment))
      ])
    )
  )
  return blocks
}
