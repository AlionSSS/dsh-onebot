import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { test } from "node:test"
import { imageAddressAllowed, imageHostAllowed, saveIncomingImages } from "../lib/index.js"

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64"
)

function harness() {
  const saved = []
  return {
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
          return {
            attachmentId: `sha256:test-${saved.length}`,
            mediaType: input.mediaType,
            width: 1,
            height: 1,
            bytes: input.data.byteLength
          }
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

  // Empty list keeps the public-address rule, so a loopback URL must be refused.
  {
    const { ctx, saved } = harness()
    await assert.rejects(saveIncomingImages(ctx, [image], 3000), /public address/)
    assert.equal(saved.length, 0)
  }

  // A listed host is trusted outright, including the fake-IP range strict mode rejects.
  {
    const { ctx, saved } = harness()
    const [block] = await saveIncomingImages(ctx, [image], 3000, ["127.0.0.1"])
    assert.equal(block.type, "image")
    assert.equal(block.attachment.mediaType, "image/png")
    assert.equal(block.attachment.bytes, PNG.byteLength)
    assert.equal(saved.length, 1)
  }

  // A host outside the list is still refused, so the list stays a boundary.
  {
    const { ctx, saved } = harness()
    await assert.rejects(saveIncomingImages(ctx, [image], 3000, ["gchat.qpic.cn"]), /not allowed/)
    assert.equal(saved.length, 0)
  }

  // Redirect targets must satisfy the same list.
  {
    const { ctx } = harness()
    await assert.rejects(
      saveIncomingImages(ctx, [`${base}/redirect.png`], 3000, ["127.0.0.1"]),
      /not allowed/
    )
  }
})
