import z from "@deepseek-ai/schemastery"
import type { Volatile } from "@deepseek-ai/cordis"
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
    memoryEnabled: z
      .boolean()
      .default(true)
      .description("启用记忆能力：每轮注入记忆上下文并暴露记忆检索工具（需安装记忆插件）"),
    replyToolEnabled: z
      .boolean()
      .default(true)
      .description("向模型暴露 onebot_reply 工具：发图或改写本轮回复"),
    inheritHostTools: z
      .boolean()
      .default(true)
      .description("把宿主启用的全局工具交给机器人；关闭后只保留机器人自己注册的工具"),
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
