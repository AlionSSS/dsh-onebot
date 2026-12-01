import z from "@deepseek-ai/schemastery"
import type { Volatile } from "@deepseek-ai/cordis"
import { defaultSegmentedReplyPattern } from "./protocol"
import type { OneBotConfig } from "./types"

export const Config: z<Volatile<OneBotConfig>> = z
  .object({
    transport: z
      .union(["forward-ws", "reverse-ws"])
      .default("forward-ws")
      .description("传输模式"),
    url: z
      .string()
      .default("ws://127.0.0.1:3001")
      .description("正向 WebSocket 地址"),
    listenHost: z
      .string()
      .default("127.0.0.1")
      .description("反向 WebSocket 监听地址"),
    listenPort: z.number().default(6199).min(1).max(65535).step(1).description("监听端口"),
    listenPath: z
      .string()
      .default("/ws")
      .description("反向 WebSocket 监听路径"),
    accessToken: z
      .string()
      .default("")
      .description("正向 WebSocket 的出站令牌；留空表示不发送 Authorization"),
    reverseAccessToken: z
      .string()
      .default("")
      .description("反向 WebSocket 的入站令牌，须与 OneBot 客户端填写的 Token 一致；留空表示不校验"),
    reconnectInterval: z.number().default(5000).min(0).step(1).description("断线重连间隔（毫秒）"),
    requestTimeout: z
      .number()
      .default(30000)
      .min(1)
      .step(1)
      .description("OneBot API 请求超时（毫秒）"),
    heartbeatTimeout: z
      .number()
      .default(120000)
      .min(0)
      .step(1)
      .description("心跳超时（毫秒，0 表示禁用）"),
    commandPrefix: z.string().default("").description("命令前缀（留空表示不启用前缀门控）"),
    persona: z
      .string()
      .default("")
      .description("人格提示词（追加到该机器人的系统提示词；留空表示不注入）"),
    timeAwareness: z
      .boolean()
      .default(true)
      .description("在用户消息后附加发送者身份、当前日期时间与星期的 system_reminder"),
    segmentedReply: z.boolean().default(false).description("把最终回复拆成多条消息依次发送"),
    segmentedReplyPattern: z
      .string()
      .default(defaultSegmentedReplyPattern)
      .description("分段正则：匹配到的片段作为每条消息；匹配间的文本会被丢弃"),
    segmentedReplyMaxChars: z
      .number()
      .default(150)
      .min(0)
      .step(1)
      .description("分段字数上限：只有字数小于该值的回复才会分段"),
    segmentedReplyMinInterval: z
      .number()
      .default(1500)
      .min(0)
      .step(1)
      .description("相邻两段随机间隔的下限（毫秒）"),
    segmentedReplyMaxInterval: z
      .number()
      .default(3500)
      .min(0)
      .step(1)
      .description("相邻两段随机间隔的上限（毫秒）"),
    modelProvider: z
      .string()
      .default("")
      .description("机器人级对话模型供应商路由；留空继承 DSH 当前默认模型"),
    model: z
      .string()
      .default("")
      .description("机器人级对话模型 ID；留空继承 DSH 当前默认模型"),
    respondToPrivate: z.boolean().default(true).description("是否响应私聊消息"),
    respondToGroup: z.boolean().default(true).description("是否响应群聊消息"),
    quoteReplies: z
      .boolean()
      .default(true)
      .description("群聊回复是否引用入站消息（私聊始终不引用）"),
    groupMentionOnly: z
      .boolean()
      .default(true)
      .description("群聊仅在叫到机器人时响应：@、引用机器人消息或命中关键词"),
    groupContextEnabled: z
      .boolean()
      .default(true)
      .description("把未被叫到的群聊消息作为前文带入下一次群聊回复"),
    imageHosts: z
      .array(z.string())
      .default([])
      .description(
        "通常留空即可：代理 fake-IP 已自动放行。仅当某些域名仍被拒绝时，才在此列出域名（含子域），非空时只接受这些主机并跳过地址检查"
      ),
    groupKeywords: z
      .array(z.string())
      .default([])
      .description("群聊唤醒关键词；命中任意一个即视为叫到机器人"),
    userAccessMode: z
      .union(["disabled", "allowlist", "blocklist"])
      .default("disabled")
      .description("用户访问控制模式"),
    userIds: z.array(z.string()).default([]).description("用户 ID 列表"),
    groupAccessMode: z
      .union(["disabled", "allowlist", "blocklist"])
      .default("disabled")
      .description("群访问控制模式"),
    groupIds: z.array(z.string()).default([]).description("群 ID 列表")
  })
  .volatile() as z<Volatile<OneBotConfig>>
