import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:net"
import { test } from "node:test"
import WebSocket from "ws"
import { createOneBotTransport } from "../lib/index.js"

const TOKEN = "Hcj7K:8FWBuNr_R"

const config = (port) => ({
  transport: "reverse-ws",
  url: "ws://127.0.0.1:3001",
  listenHost: "127.0.0.1",
  listenPort: port,
  listenPath: "/ws",
  accessToken: "",
  reverseAccessToken: TOKEN,
  webhookSecret: "",
  reconnectInterval: 50,
  requestTimeout: 2000,
  heartbeatTimeout: 0
})

const resolvers = {
  accessToken: async () => undefined,
  reverseAccessToken: async () => TOKEN,
  webhookSecret: async () => undefined
}

async function freePort() {
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve))
  const { port } = probe.address()
  await new Promise((resolve) => probe.close(resolve))
  return port
}

const textOf = (raw) =>
  typeof raw === "string"
    ? raw
    : Array.isArray(raw)
      ? Buffer.concat(raw).toString()
      : Buffer.from(raw).toString()

async function dial(url, headers) {
  let lastError
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const socket = new WebSocket(url, { headers })
      await once(socket, "open")
      return socket
    } catch (error) {
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
  throw lastError
}

await test("a reverse client without role headers can carry events and API calls", async () => {
  const port = await freePort()
  const events = []
  const transport = createOneBotTransport(
    () => config(port),
    (value) => events.push(value),
    resolvers
  )
  transport.start()
  const socket = await dial(`ws://127.0.0.1:${port}/ws`, {
    authorization: `Bearer ${TOKEN}`
  })
  try {
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(transport.status().state, "open")

    socket.send(JSON.stringify({ post_type: "meta_event", meta_event_type: "lifecycle", self_id: 42 }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(events.length, 1)
    assert.equal(events[0].self_id, 42)

    socket.on("message", (raw) => {
      const request = JSON.parse(textOf(raw))
      socket.send(
        JSON.stringify({ status: "ok", retcode: 0, data: { user_id: 42 }, echo: request.echo })
      )
    })
    const result = await transport.request("get_login_info", {})
    assert.deepEqual(result, { data: { user_id: 42 }, confirmed: true })
  } finally {
    socket.close()
    await transport.stop()
  }
})

await test("a bare token header is accepted, a wrong one is rejected", async () => {
  const port = await freePort()
  const transport = createOneBotTransport(
    () => config(port),
    () => {},
    resolvers
  )
  transport.start()
  const url = `ws://127.0.0.1:${port}/ws`
  try {
    const socket = await dial(url, { authorization: TOKEN })
    socket.close()

    const rejected = new WebSocket(url, { headers: { authorization: "Bearer wrong" } })
    const [error] = await once(rejected, "error")
    assert.match(String(error.message), /401/)
    assert.match(transport.status().lastError.message, /access token mismatch/)
  } finally {
    await transport.stop()
  }
})
