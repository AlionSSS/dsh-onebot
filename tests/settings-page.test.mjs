import assert from "node:assert/strict"
import { test } from "node:test"
import {
  CONNECTION_FIELDS,
  Config,
  FIELD_SPECS,
  appliesToMode,
  changed,
  connectionShape,
  fieldOf,
  formatValue,
  groups,
  isConnectionField,
  modelRoute,
  parseModelRoute,
  parseValue,
  reconnects,
  urlSchemeOk
} from "../lib/index.js"

const config = (overrides = {}) => ({
  transport: "forward-ws",
  url: "ws://127.0.0.1:3001",
  listenHost: "127.0.0.1",
  listenPort: 3002,
  listenPath: "/onebot",
  accessToken: "ONEBOT_ACCESS_TOKEN",
  reverseAccessToken: "reverse-secret",
  reconnectInterval: 5000,
  requestTimeout: 30000,
  heartbeatTimeout: 120000,
  commandPrefix: "",
  modelProvider: "",
  model: "",
  respondToPrivate: true,
  respondToGroup: true,
  quoteReplies: true,
  groupMentionOnly: true,
  groupContextEnabled: true,
  imageHosts: [],
  groupKeywords: [],
  userAccessMode: "disabled",
  userIds: [],
  groupAccessMode: "disabled",
  groupIds: [],
  ...overrides
})

await test("connection defaults follow the deployment", () => {
  const defaults = (key) => Config.dict[key].meta.default
  assert.equal(defaults("transport"), "forward-ws")
  assert.equal(defaults("url"), "ws://127.0.0.1:3001")
  assert.equal(defaults("listenHost"), "127.0.0.1")
  assert.equal(defaults("listenPort"), 6199)
  assert.equal(defaults("listenPath"), "/ws")
  assert.equal(defaults("accessToken"), "")
  assert.equal(defaults("reverseAccessToken"), "")
})

await test("the page covers every configuration field, and nothing else", () => {
  const order = (a, b) => a.localeCompare(b)
  const shown = groups
    .flatMap((group) => group.fields.flatMap((field) => [...(field.keys ?? [field.key])]))
    .sort(order)
  const declared = Object.keys(Config.dict).sort(order)
  assert.deepEqual(shown, declared)
})

await test("one field table feeds the schema, the defaults and the rows", () => {
  for (const spec of FIELD_SPECS) {
    const schema = Config.dict[spec.key]
    assert.ok(schema, `missing schema for ${spec.key}`)
    assert.deepEqual(schema.meta.default, spec.default, `${spec.key} default`)
    if (spec.min !== undefined) assert.equal(schema.meta.min, spec.min, `${spec.key} min`)
    if (spec.max !== undefined) assert.equal(schema.meta.max, spec.max, `${spec.key} max`)
    if (spec.type === "enum") assert.ok(spec.options.includes(spec.default), `${spec.key} default`)
  }
  const visible = FIELD_SPECS.filter((spec) => spec.hidden !== true).map((spec) => spec.key)
  assert.deepEqual(
    groups.flatMap((group) => group.fields.map((field) => field.key)),
    visible
  )
  // A hidden key still has to be written by some row, or its value would be unreachable.
  const covered = new Set(
    groups.flatMap((group) => group.fields.flatMap((field) => field.keys ?? [field.key]))
  )
  for (const spec of FIELD_SPECS.filter((entry) => entry.hidden === true))
    assert.ok(covered.has(spec.key), `${spec.key} is hidden but no row writes it`)
})

await test("the model row writes one provider/model pair", () => {
  const row = fieldOf("model")
  assert.deepEqual(row.keys, ["modelProvider", "model"])
  assert.equal(modelRoute("deepseek", "deepseek-chat"), "deepseek/deepseek-chat")
  assert.equal(modelRoute("", "deepseek-chat"), "")
  assert.equal(modelRoute("deepseek", ""), "")
  assert.deepEqual(parseModelRoute(""), { provider: "", model: "" })
  assert.deepEqual(parseModelRoute("vendor/qwen/qwen2.5"), {
    provider: "vendor",
    model: "qwen/qwen2.5"
  })
  assert.equal(parseModelRoute("only-provider"), undefined)
  assert.equal(parseModelRoute("/model"), undefined)
  assert.equal(parseModelRoute("provider/"), undefined)
  assert.deepEqual(parseValue(row, ""), { provider: "", model: "" })
  assert.equal(parseValue(row, "provider/"), undefined)
  assert.equal(changed(row, "a/b", { provider: "a", model: "b" }), false)
  assert.equal(changed(row, "a/b", { provider: "a", model: "c" }), true)
  assert.equal(changed(row, "", { provider: "a", model: "b" }), true)
  assert.equal(changed(row, "a/", { provider: "", model: "" }), true)
  assert.equal(formatValue(row, { provider: "a", model: "b" }), "a/b")
  assert.equal(formatValue(row, {}), "")
})

await test("only connection fields rebuild the transport", () => {
  const connectionGroup = groups.find((group) => group.id === "connection")
  assert.deepEqual(
    connectionGroup.fields.map((field) => field.key),
    [...CONNECTION_FIELDS],
    "the connection group is exactly what the host rebuilds on"
  )
  const previous = connectionShape(config())
  assert.equal(reconnects(previous, connectionShape(config({ requestTimeout: 1 }))), false)
  assert.equal(reconnects(previous, connectionShape(config({ respondToGroup: false }))), false)
  assert.equal(reconnects(previous, connectionShape(config({ url: "ws://127.0.0.1:4000" }))), true)
  assert.equal(reconnects(previous, connectionShape(config({ transport: "reverse-ws" }))), true)
  assert.equal(reconnects(previous, connectionShape(config({ heartbeatTimeout: 0 }))), true)
  assert.equal(isConnectionField("model"), false)
  assert.equal(isConnectionField("listenPort"), true)
})

await test("connection fields follow the selected mode", () => {
  const shown = (mode) =>
    groups
      .find((group) => group.id === "connection")
      .fields.filter((field) => appliesToMode(field, mode))
      .map((field) => field.key)
  assert.deepEqual(shown("forward-ws"), [
    "transport",
    "url",
    "accessToken",
    "heartbeatTimeout"
  ])
  assert.deepEqual(shown("reverse-ws"), [
    "transport",
    "listenHost",
    "listenPort",
    "listenPath",
    "reverseAccessToken",
    "heartbeatTimeout"
  ])
  const advanced = groups.find((group) => group.id === "advanced").fields
  assert.equal(appliesToMode(advanced.find((field) => field.key === "reconnectInterval"), "reverse-ws"), false)
  assert.equal(appliesToMode(advanced.find((field) => field.key === "requestTimeout"), "reverse-ws"), true)
})

await test("only short controls sit beside their label", () => {
  const fields = groups.flatMap((group) => group.fields)
  const beside = fields
    .filter(
      (field) =>
        field.inline === true ||
        field.kind === "enum" ||
        field.kind === "number" ||
        field.kind === "model"
    )
    .map((field) => field.key)
  assert.deepEqual(beside, [
    "transport",
    "listenHost",
    "listenPort",
    "listenPath",
    "heartbeatTimeout",
    "model",
    "commandPrefix",
    "segmentedReplyMaxChars",
    "segmentedReplyMinInterval",
    "segmentedReplyMaxInterval",
    "userAccessMode",
    "groupAccessMode",
    "reconnectInterval",
    "requestTimeout"
  ])
  // A masked token or a list would be squeezed unusably into the right column.
  assert.deepEqual(
    fields.filter((field) => field.inline === true && (field.secret === true || field.kind === "lines")),
    []
  )
})

await test("only the token fields start masked", () => {
  const secret = groups
    .flatMap((group) => group.fields)
    .filter((field) => field.secret === true)
    .map((field) => field.key)
  assert.deepEqual(secret, ["accessToken", "reverseAccessToken"])
})

await test("the outbound URL must be a WebSocket address", () => {
  assert.equal(urlSchemeOk("ws://127.0.0.1:3001"), true)
  assert.equal(urlSchemeOk("wss://example.test/ws"), true)
  assert.equal(urlSchemeOk("http://127.0.0.1:3000/"), false)
  assert.equal(urlSchemeOk("not a url"), false)
})

await test("text may be blank unless the field is required", () => {
  assert.equal(parseValue(fieldOf("commandPrefix"), ""), "")
  assert.equal(parseValue(fieldOf("url"), ""), undefined)
  assert.equal(parseValue(fieldOf("url"), "   "), undefined)
  assert.equal(parseValue(fieldOf("url"), "ws://127.0.0.1:3001"), "ws://127.0.0.1:3001")
})

await test("numbers must be integers inside their range", () => {
  assert.equal(parseValue(fieldOf("listenPort"), "3002"), 3002)
  assert.equal(parseValue(fieldOf("listenPort"), "0"), undefined)
  assert.equal(parseValue(fieldOf("listenPort"), "65536"), undefined)
  assert.equal(parseValue(fieldOf("listenPort"), "3002.5"), undefined)
  assert.equal(parseValue(fieldOf("heartbeatTimeout"), "0"), 0)
  assert.equal(parseValue(fieldOf("requestTimeout"), "0"), undefined)
})

await test("line fields trim, drop blanks and deduplicate", () => {
  assert.deepEqual(parseValue(fieldOf("groupKeywords"), " 小忆 \n\n 小忆 \nbot "), ["小忆", "bot"])
  assert.deepEqual(parseValue(fieldOf("imageHosts"), ""), [])
})

await test("the tool picker stores a deduplicated name set", () => {
  const row = fieldOf("allowedTools")
  assert.equal(row.kind, "tools")
  assert.deepEqual(parseValue(row, "edit, grep ,edit"), ["edit", "grep"])
  assert.equal(formatValue(row, ["edit", "grep"]), "edit,grep")
  assert.equal(changed(row, "grep,edit", ["edit", "grep"]), false)
  assert.equal(changed(row, "edit", []), true)
  assert.deepEqual(parseValue(row, ""), [])
  assert.equal(fieldOf("disabledBuiltinTools").kind, "tools")
})

await test("the persona paragraph keeps its text verbatim", () => {
  const row = fieldOf("persona")
  const text = "你是一只鲸鱼娘。\n每次最多说 3 句话。"
  assert.equal(Config.dict.persona.meta.default, "")
  assert.equal(row.kind, "paragraph")
  assert.equal(parseValue(row, text), text)
  assert.equal(parseValue(row, ""), "")
  assert.equal(formatValue(row, text), text)
  assert.equal(changed(row, text, "旧人格"), true)
  assert.equal(changed(row, text, text), false)
})

await test("the keep-DSH switch defaults off and precedes the persona row", () => {
  const row = fieldOf("keepDshPrompt")
  assert.equal(row.kind, "boolean")
  assert.equal(Config.dict.keepDshPrompt.meta.default, false)
  const keys = groups.find((group) => group.id === "bot").fields.map((field) => field.key)
  assert.ok(keys.indexOf("keepDshPrompt") >= 0, "the switch is on the bot page")
  assert.ok(keys.indexOf("keepDshPrompt") < keys.indexOf("persona"), "the switch precedes the persona")
})

await test("enum fields accept only their own ids", () => {
  assert.equal(parseValue(fieldOf("transport"), "reverse-ws"), "reverse-ws")
  assert.equal(parseValue(fieldOf("transport"), "websocket"), undefined)
  assert.equal(parseValue(fieldOf("transport"), "http"), undefined)
  assert.equal(parseValue(fieldOf("groupAccessMode"), "allowlist"), "allowlist")
})

await test("dirtiness compares parsed values, not raw text", () => {
  assert.equal(changed(fieldOf("groupKeywords"), "a\nb", ["a", "b"]), false)
  assert.equal(changed(fieldOf("groupKeywords"), "a", ["a", "b"]), true)
  assert.equal(changed(fieldOf("requestTimeout"), "30000", 30000), false)
  assert.equal(changed(fieldOf("respondToGroup"), false, true), true)
  assert.equal(changed(fieldOf("transport"), "reverse-ws", "forward-ws"), true)
})

await test("values render back into their editable text", () => {
  assert.equal(formatValue(fieldOf("groupKeywords"), ["a", "b"]), "a\nb")
  assert.equal(formatValue(fieldOf("groupKeywords"), undefined), "")
  assert.equal(formatValue(fieldOf("respondToGroup"), true), true)
  assert.equal(formatValue(fieldOf("listenPort"), 3002), "3002")
})
