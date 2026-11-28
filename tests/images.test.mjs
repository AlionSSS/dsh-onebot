import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { imageAddressAllowed, imageHostAllowed, saveIncomingImages } from "../lib/index.js"

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64"
)

async function harness() {
  const root = await mkdtemp(join(tmpdir(), "dsh-image-store-"))
  const saved = []
  const objects = new Map()
  return {
    root,
    saved,
    ctx: {
      attachments: {
        imageLimits: {
          maxImagesPerMessage: 4,
          maxImageBytes: 1024 * 1024,
          maxMessageImageBytes: 4 * 1024 * 1024
        },
        async validateImage() {},
        async saveImage(input) {
          saved.push(input)
          const digest = createHash("sha256").update(input.data).digest("hex")
          const object = join(root, "attachments", "v1", "objects", digest.slice(0, 2), digest)
          await mkdir(dirname(object), { recursive: true })
          await writeFile(object, input.data)
          objects.set(`sha256:${digest}`, object)
          return {
            attachmentId: `sha256:${digest}`,
            mediaType: input.mediaType,
            width: 1,
            height: 1,
            bytes: input.data.byteLength
          }
        },
        imageHostPath(ref) {
          return objects.get(ref.attachmentId)
        }
      }
    }
  }
}

await test("proxy fake-IP answers are dialled while real private addresses are not", () => {
  assert.equal(imageAddressAllowed("8.8.8.8"), true)
  assert.equal(imageAddressAllowed("198.18.1.72"), true)
  assert.equal(imageAddressAllowed("198.19.255.255"), true)
  assert.equal(imageAddressAllowed("198.20.0.1"), true)
  assert.equal(imageAddressAllowed("192.168.1.5"), false)
  assert.equal(imageAddressAllowed("10.0.0.7"), false)
  assert.equal(imageAddressAllowed("127.0.0.1"), false)
  assert.equal(imageAddressAllowed("169.254.1.1"), false)
  assert.equal(imageAddressAllowed("::1"), false)
  assert.equal(imageAddressAllowed("fd00::1"), false)
  assert.equal(imageAddressAllowed("::ffff:198.18.1.72"), true)
  assert.equal(imageAddressAllowed("::ffff:192.168.1.5"), false)
})

await test("the allowlist matches exact hosts, subdomains and only those", () => {
  assert.equal(imageHostAllowed("gchat.qpic.cn", []), true)
  assert.equal(imageHostAllowed("anything.example", undefined), true)
  assert.equal(imageHostAllowed("gchat.qpic.cn", ["gchat.qpic.cn"]), true)
  assert.equal(imageHostAllowed("a.gchat.qpic.cn", ["gchat.qpic.cn"]), true)
  assert.equal(imageHostAllowed("GCHAT.QPIC.CN", ["gchat.qpic.cn"]), true)
  assert.equal(imageHostAllowed("gchat.qpic.cn.evil.test", ["gchat.qpic.cn"]), false)
  assert.equal(imageHostAllowed("qpic.cn", ["gchat.qpic.cn"]), false)
  assert.equal(imageHostAllowed("gchat.qpic.cn", [" evil.test ", ""]), false)
})

await test("animated sources keep their original bytes for viewing", async (t) => {
  const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64")
  const { ctx, root } = await harness()
  t.after(() => rm(root, { recursive: true, force: true }))
  await saveIncomingImages(ctx, [`data:image/gif;base64,${gif.toString("base64")}`], 3000)
  const originals = (await readdir(join(root, "attachments", "v1", "view", "originals"), {
    recursive: true
  })).filter((name) => name.endsWith(".gif"))
  assert.equal(originals.length, 1)
  assert.deepEqual(await readFile(join(root, "attachments", "v1", "view", "originals", originals[0])), gif)

  // A still image is stored byte-identically, so it needs no second copy.
  const still = await harness()
  t.after(() => rm(still.root, { recursive: true, force: true }))
  await saveIncomingImages(still.ctx, [`data:image/png;base64,${PNG.toString("base64")}`], 3000)
  await assert.rejects(
    readdir(join(still.root, "attachments", "v1", "view", "originals")),
    /ENOENT/
  )
})

await test("inbound image downloads follow the allowlist instead of the address rule", async (t) => {
  const server = createServer((request, response) => {
    if (request.url === "/redirect.png") {
      response.writeHead(302, { location: `http://localhost:${server.address().port}/image.png` })
      response.end()
      return
    }
    response.writeHead(200, { "content-type": "image/png", "content-length": PNG.byteLength })
    response.end(PNG)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const image = `${base}/image.png`
  const roots = []
  const store = async () => {
    const opened = await harness()
    roots.push(opened.root)
    return opened
  }
  t.after(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))))

  // Empty list keeps the public-address rule, so a loopback URL must be refused.
  {
    const { ctx, saved } = await store()
    await assert.rejects(saveIncomingImages(ctx, [image], 3000), /public address/)
    assert.equal(saved.length, 0)
  }

  // A listed host is trusted outright, including the fake-IP range strict mode rejects.
  {
    const { ctx, saved, root } = await store()
    const [block] = await saveIncomingImages(ctx, [image], 3000, ["127.0.0.1"])
    assert.equal(block.type, "image")
    assert.equal(block.attachment.mediaType, "image/png")
    assert.equal(block.attachment.bytes, PNG.byteLength)
    assert.equal(saved.length, 1)

    // The stored object keeps its content-addressed name, and a hard link next to it opens in a viewer.
    const viewRoot = join(root, "attachments", "v1", "view")
    const links = (await readdir(viewRoot, { recursive: true })).filter((name) =>
      name.endsWith(".png")
    )
    assert.equal(links.length, 1)
    assert.match(links[0], /\d{8}[/\\]\d{6}-[0-9a-f]{8}\.png$/)
    assert.deepEqual(await readFile(join(viewRoot, links[0])), PNG)
  }

  // A host outside the list is still refused, so the list stays a boundary.
  {
    const { ctx, saved } = await store()
    await assert.rejects(saveIncomingImages(ctx, [image], 3000, ["gchat.qpic.cn"]), /not allowed/)
    assert.equal(saved.length, 0)
  }

  // Redirect targets must satisfy the same list.
  {
    const { ctx } = await store()
    await assert.rejects(
      saveIncomingImages(ctx, [`${base}/redirect.png`], 3000, ["127.0.0.1"]),
      /not allowed/
    )
  }
})
