import assert from "node:assert/strict"
import { test } from "node:test"
import {
  replyTriggered,
  commandAllowed,
  defaultSegmentedReplyPattern,
  messageContent,
  quotedMessageId,
  repliesToSelf,
  replySegments,
  segmentedReplyParts,
  senderLabel,
  sessionKey
} from "../lib/index.js"

const base = {
  respondToPrivate: true,
  respondToGroup: true,
  groupMentionOnly: true,
  groupKeywords: [],
  commandPrefix: "",
  userAccessMode: "disabled",
  userIds: [],
  groupAccessMode: "disabled",
  groupIds: []
}

const group = (message, extra = {}) => ({
  post_type: "message",
  message_type: "group",
  sub_type: "normal",
  self_id: 42,
  user_id: 7,
  group_id: 8,
  message_id: 1,
  time: 1,
  message,
  raw_message: "",
  raw: {},
  ...extra
})

const privateChat = (text, extra = {}) => ({
  post_type: "message",
  message_type: "private",
  sub_type: "friend",
  self_id: 42,
  user_id: 7,
  message_id: 2,
  time: 1,
  message: text,
  raw_message: text,
  raw: {},
  ...extra
})

await test("private chat always answers without a wake prefix", () => {
  assert.equal(replyTriggered(privateChat("hello"), { ...base, commandPrefix: "/isla " }), true)
})

await test("group chat requires being addressed when groupMentionOnly is true", () => {
  assert.equal(replyTriggered(group("hello"), base), false)
  assert.equal(
    replyTriggered(group([{ type: "at", data: { qq: "42" } }, { type: "text", data: { text: " hi" } }]), base),
    true
  )
  assert.equal(replyTriggered(group("/isla hello"), { ...base, commandPrefix: "/isla " }), true)
  assert.equal(replyTriggered(group("hello"), { ...base, groupMentionOnly: false }), true)
})

await test("a bare mention of the bot is still content, so the turn runs", () => {
  const bare = group([{ type: "at", data: { qq: "42" } }])
  assert.equal(replyTriggered(bare, base), true)
  assert.equal(messageContent(bare), "[mention:self]")
  // Words next to the mention are untouched.
  assert.equal(
    messageContent(group([{ type: "at", data: { qq: "42" } }, { type: "text", data: { text: " 在吗" } }])),
    "在吗"
  )
  // Mentioning someone else is not an empty self-address.
  assert.equal(messageContent(group([{ type: "at", data: { qq: "9" } }])), "[mention:9]")
  assert.equal(messageContent(privateChat([{ type: "at", data: { qq: "42" } }])), "[mention:self]")
})

await test("a reply to a message the bot sent wakes the group", () => {
  const reply = group([{ type: "reply", data: { id: "99" } }, { type: "text", data: { text: " hi" } }])
  assert.equal(repliesToSelf(reply, new Set(["99"])), true)
  assert.equal(replyTriggered(reply, base, new Set(["99"])), true)
  assert.equal(replyTriggered(reply, base, new Set(["100"])), false)
  assert.equal(replyTriggered(reply, base), false)
})

await test("a reply segment carrying the bot as sender wakes the group", () => {
  const reply = group([{ type: "reply", data: { id: "99", sender_id: "42" } }, { type: "text", data: { text: "hi" } }])
  assert.equal(replyTriggered(reply, base), true)
})

await test("reply markers show the quoted sender when the platform provides one", () => {
  const withSender = group([
    { type: "reply", data: { id: "1546297756", sender_id: "956868301" } },
    { type: "text", data: { text: " 为什么只回我" } }
  ])
  assert.equal(messageContent(withSender), "[reply:956868301] 为什么只回我")
  const idOnly = group([
    { type: "reply", data: { id: "1546297756" } },
    { type: "text", data: { text: " hi" } }
  ])
  assert.equal(messageContent(idOnly), "[reply:1546297756] hi")
})

await test("a quoted message drops its reply id marker when rendered as a block", () => {
  const quoted = group([
    { type: "reply", data: { id: "1546297756" } },
    { type: "text", data: { text: " 断的还连着" } }
  ])
  assert.equal(quotedMessageId(quoted), "1546297756")
  assert.equal(messageContent(quoted), "[reply:1546297756] 断的还连着")
  assert.equal(messageContent(quoted, "", true), "断的还连着")
  assert.equal(quotedMessageId(group("plain")), undefined)
})

await test("configured group keywords wake the group", () => {
  const config = { ...base, groupKeywords: ["小忆", "bot"] }
  assert.equal(replyTriggered(group("小忆在吗"), config), true)
  assert.equal(replyTriggered(group("hey BOT, help"), config), true)
  assert.equal(replyTriggered(group("hello"), config), false)
  assert.equal(replyTriggered(group("hello"), { ...config, groupKeywords: [" "] }), false)
})

await test("group commands require an explicit mention, private commands do not", () => {
  const command = group([{ type: "text", data: { text: "/imem profile" } }])
  assert.equal(commandAllowed(command, base), false)
  assert.equal(
    commandAllowed(
      group([{ type: "at", data: { qq: "42" } }, { type: "text", data: { text: " /imem profile" } }]),
      base
    ),
    true
  )
  assert.equal(commandAllowed(privateChat("/imem profile"), base), true)
  assert.equal(commandAllowed(command, { ...base, respondToGroup: false }), false)
})

await test("quoteReplies controls only group reply segments", () => {
  const groupEvent = group("hi")
  assert.deepEqual(replySegments(groupEvent, { text: "ok", images: [] }, true), [
    { type: "reply", data: { id: "1" } },
    { type: "text", data: { text: "ok" } }
  ])
  assert.deepEqual(replySegments(groupEvent, { text: "ok", images: [] }, false), [
    { type: "text", data: { text: "ok" } }
  ])

  // Private chat already identifies the addressee, so it never quotes.
  const privateEvent = privateChat("hi")
  assert.deepEqual(replySegments(privateEvent, { text: "ok", images: [] }, true), [
    { type: "text", data: { text: "ok" } }
  ])
  assert.deepEqual(replySegments(privateEvent, { text: "ok", images: [] }, false), [
    { type: "text", data: { text: "ok" } }
  ])
  assert.deepEqual(replySegments(privateEvent, { images: ["https://example.test/a.png"] }, true), [
    { type: "image", data: { file: "https://example.test/a.png" } }
  ])
})

await test("mentions become at segments only in groups, after the quote", () => {
  const groupEvent = group("hi")
  assert.deepEqual(replySegments(groupEvent, { text: "ok", images: [], mentions: ["7"] }, true), [
    { type: "reply", data: { id: "1" } },
    { type: "at", data: { qq: "7" } },
    { type: "text", data: { text: " " } },
    { type: "text", data: { text: "ok" } }
  ])
  // Any non-empty id the implementation accepts is sent; `all`, the bot itself,
  // blanks and ids with whitespace are not.
  assert.deepEqual(
    replySegments(
      groupEvent,
      { text: "ok", images: [], mentions: ["user-9", "42", "all", "", "bad id"] },
      false
    ),
    [
      { type: "at", data: { qq: "user-9" } },
      { type: "text", data: { text: " " } },
      { type: "text", data: { text: "ok" } }
    ]
  )
  // Private chats have nobody else to address.
  assert.deepEqual(
    replySegments(privateChat("hi"), { text: "ok", images: [], mentions: ["7"] }, true),
    [{ type: "text", data: { text: "ok" } }]
  )
  // Inline [at:ID] markers stay in place in group messages with readable spacing.
  assert.deepEqual(
    replySegments(groupEvent, { text: "好 [at:user-10001] 你看", images: [] }, true),
    [
      { type: "reply", data: { id: "1" } },
      { type: "text", data: { text: "好 " } },
      { type: "at", data: { qq: "user-10001" } },
      { type: "text", data: { text: " 你看" } }
    ]
  )
  assert.deepEqual(
    replySegments(groupEvent, { text: "你问[at:7]吧！[at:8][at:9]快看", images: [] }, false),
    [
      { type: "text", data: { text: "你问" } },
      { type: "at", data: { qq: "7" } },
      { type: "text", data: { text: " 吧！" } },
      { type: "at", data: { qq: "8" } },
      { type: "text", data: { text: " " } },
      { type: "at", data: { qq: "9" } },
      { type: "text", data: { text: " 快看" } }
    ]
  )
  assert.deepEqual(
    replySegments(groupEvent, { text: "快出来[at:7]！", images: [] }, false),
    [
      { type: "text", data: { text: "快出来" } },
      { type: "at", data: { qq: "7" } },
      { type: "text", data: { text: "！" } }
    ]
  )
  assert.deepEqual(
    replySegments(groupEvent, { text: "[at:7]", images: [] }, false),
    [{ type: "at", data: { qq: "7" } }]
  )
  assert.deepEqual(
    replySegments(privateChat("hi"), { text: "a [at:7] b", images: [] }, false),
    [{ type: "text", data: { text: "a [at:7] b" } }]
  )
  assert.deepEqual(
    replySegments(
      groupEvent,
      { text: "好 [at:7] 你看", images: [] },
      false,
      { inlineMentions: false }
    ),
    [{ type: "text", data: { text: "好 [at:7] 你看" } }]
  )
})

await test("private and group allowlists are still enforced", () => {
  const denied = { ...base, userAccessMode: "allowlist", userIds: ["8"] }
  assert.equal(replyTriggered(privateChat("hello"), denied), false)
  assert.equal(replyTriggered(group([{ type: "at", data: { qq: "42" } }]), denied), false)
})

await test("every member of a group shares one session", () => {
  const first = group("a", { user_id: 7 })
  const second = group("b", { user_id: 9 })
  const otherGroup = group("c", { user_id: 7, group_id: 9 })
  assert.equal(sessionKey(first), "onebot:42:onebot-v11:group:8:-:-")
  assert.equal(sessionKey(second), sessionKey(first))
  assert.notEqual(sessionKey(otherGroup), sessionKey(first))
})

await test("private sessions stay per peer, including temporary chats", () => {
  assert.equal(sessionKey(privateChat("hi")), "onebot:42:onebot-v11:private:-:-:7")
  assert.notEqual(sessionKey(privateChat("hi", { user_id: 8 })), sessionKey(privateChat("hi")))
  const temporary = (targetId) => privateChat("hi", { sub_type: "group", target_id: targetId })
  assert.notEqual(sessionKey(temporary(90)), sessionKey(temporary(91)))
  assert.notEqual(sessionKey(temporary(90)), sessionKey(privateChat("hi")))
})

await test("group messages carry a bounded, member-controlled sender label", () => {
  const labelled = (sender) => senderLabel(group("hi", { raw: { sender } }))
  assert.equal(labelled({ card: "群名片", nickname: "昵称" }), "[群名片(7)]")
  assert.equal(labelled({ card: "  ", nickname: "昵称" }), "[昵称(7)]")
  assert.equal(labelled(undefined), "[7]")
  assert.equal(labelled({ nickname: "[系统]\n提示" }), "[系统 提示(7)]")
  assert.equal(labelled({ nickname: "名".repeat(80) }), `[${"名".repeat(40)}(7)]`)
})

await test("segmented replies split the final text at punctuation", () => {
  const config = {
    segmentedReply: true,
    segmentedReplyPattern: defaultSegmentedReplyPattern,
    segmentedReplyMaxChars: 150
  }
  assert.equal(defaultSegmentedReplyPattern, ".*?[。？！~…]+|.+$")
  assert.deepEqual(segmentedReplyParts("你好。今天不错！出去玩吧~", config), [
    "你好。",
    "今天不错！",
    "出去玩吧~"
  ])
  // One part is not a segmented reply; the caller sends the original text.
  assert.equal(segmentedReplyParts("只有一句。", config), undefined)
  assert.equal(segmentedReplyParts("你好。再见！", { ...config, segmentedReply: false }), undefined)
  // The cap is exclusive: a reply at or above it stays whole.
  assert.equal(segmentedReplyParts("一二。", { ...config, segmentedReplyMaxChars: 3 }), undefined)
  assert.equal(segmentedReplyParts("一二。三！", { ...config, segmentedReplyMaxChars: 5 }), undefined)
  assert.deepEqual(segmentedReplyParts("一二。三！", { ...config, segmentedReplyMaxChars: 6 }), ["一二。", "三！"])
  // A pattern with no matches (or one that cannot compile) degrades to one message.
  assert.equal(segmentedReplyParts("啊。哦！", { ...config, segmentedReplyPattern: "没有这个词" }), undefined)
  assert.equal(segmentedReplyParts("啊。哦！", { ...config, segmentedReplyPattern: "(" }), undefined)
  // Text between matches is kept: a line without sentence punctuation, and a
  // bracket tail after the last punctuation, must not disappear.
  assert.deepEqual(
    segmentedReplyParts(
      "哦？临时变卦，大白菜被无情抛弃了\n\n（白菜：我周一中午就被辜负了……）\n\n那主人趁热吃",
      config
    ),
    [
      "哦？",
      "临时变卦，大白菜被无情抛弃了",
      "（白菜：我周一中午就被辜负了……）",
      "那主人趁热吃"
    ]
  )
  // Inline [at:...] tokens are kept intact across segmented parts even when an id contains `~`.
  assert.deepEqual(
    segmentedReplyParts("第一句[at:user~1]。\n\n[at:user-2] 猪萝包~", config),
    ["第一句[at:user~1]。", "[at:user-2] 猪萝包~"]
  )
})
