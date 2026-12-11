# 扩展接口

[← 返回 README](../README.md)

dsh-onebot 通过统一的 Cordis `Service` —— **`onebotPipeline`** —— 对外提供同进程扩展能力。所有 `use*` 方法均通过调用方插件的 `Context.effect` 自动绑定生命周期，外部插件卸载或热重载时自动注销，不会泄漏或重复注册。

## 目录

- [接入方式](#接入方式)
- [useObserver（线缆级只读观测）](#useobserver线缆级只读观测)
- [useCommand（控制面命令通道）](#usecommand控制面命令通道)
- [useInbound（入站处理链）](#useinbound入站处理链)
- [useOutbound（出站处理链）](#useoutbound出站处理链)
- [useSessionContext（会话级静态上下文）](#usesessioncontext会话级静态上下文)

## 接入方式

```ts
import type { Context } from "@deepseek-ai/cordis"
import type {} from "dsh-onebot"

export function apply(ctx: Context) {
  ctx.inject(["onebotPipeline"], (pctx) => {
    pctx.onebotPipeline.useObserver({ /* ... */ })
    pctx.onebotPipeline.useCommand({ /* ... */ })
    pctx.onebotPipeline.useInbound({ /* ... */ })
    pctx.onebotPipeline.useOutbound({ /* ... */ })
    pctx.onebotPipeline.useSessionContext({ /* ... */ })
  })
}
```

## useObserver（线缆级只读观测）

支持多插件广播：

- `onEvent(rawEvent)`：收到通过解析校验的 JSON 对象副本，早于过滤、去重与排队，因此也能看到未触发消息与 `group_recall` / `friend_recall` / `poke` 等通知。同一条消息的 `rawEvent` 对象引用与 `CommandHandler.match`、`TurnContext.rawEvent` 完全一致，可用于 `WeakMap` 关联。
- `onSendConfirmed(confirmation, confirmationContext?)`：仅当对话回复设置 `observe: true`（`kind: "agent"` 默认开启）且收到 OneBot 成功回执（`status: "ok"`、`retcode: 0`、有效 `data.message_id`）时触发。控制面命令与 `observe: false` 的回复绝不触发。

## useCommand（控制面命令通道）

用于注册受 `commandGovernance` 统一门禁保护的命令：

- `match(event, rawEvent)` 必须无副作用，命中时返回异步执行器，未命中返回 `undefined`。
- 适配器统一执行私聊好友校验、`commandAllowed`（含群聊 @ 前置）、`message_id` 非空与去重。
- `execution` 支持两种调度模式：
  - `"preempt"`：入队前立即启动执行器（可即时中断在途 Agent，如 `/imem forget`），仅结果发送排入会话队列。
  - `"serial"`：执行与发送均在会话 `SerialQueue` 内串行完成（如内置 `/new`）。
- **控制面直发**：命令返回纯文本 `string` 或 `{ type: "forward", nodes, fallbackText? }` 合并转发结构后，直接由底层 `OneBotSender` 发送，**旁路对话 Outbound Pipeline**，不会被出站 `transform` 插件改写或被 `format` 分段，且恒定 `observe = false`。

## useInbound（入站处理链）

在每会话 `SerialQueue` 内按固定阶段顺序执行：`gate` → `guard` → `enrich` → `agent`（同阶段按 `order` 升序、注册顺序稳定排序）。

- 默认错误策略：`gate` / `guard` / `agent` 为 `fail-closed`；仅 `enrich` 为 `fail-open`（且上游 `fail-open` 绝不吞掉下游 `fail-closed` 错误）。
- `TurnContext` 提供：
  - `prompt` 三层结构：`durableBlocks`（用户输入与入站图片，回合后保留）、`contextBlocks`（引用、时间/发言人、群聊积压，回合后保留）、`ephemeralBlocks`（单轮临时上下文如记忆召回，回合后通过 `replaceVisibleContext` 剥离）、`toolGroups`（单轮工具分组，自动过滤 `disabledBuiltinTools` 并加活体/归属保护）。
  - `linkAbort(externalSignal)`：将外部作废信号（如消息撤回或 `/imem forget`）联级到 `ctx.signal`，即时中止在途 Agent 并丢弃未发出回复。
  - `setConfirmationContext(obj)`：绑定不透明归因对象，透传给 `onSendConfirmed`。
  - `reply(input)`：支持在 `guard` 阶段短路发送对话/系统回复。
  - `onCleanup(fn)`：回合退出时按 LIFO 逆序执行清理。

## useOutbound（出站处理链）

仅作用于对话回复与入站短路回复（`OutboundKind = "agent" | "system"`），按固定阶段顺序执行：`transform` → `format` → `deliver`。

```ts
pctx.onebotPipeline.useOutbound({
  name: "my-plugin:polish",
  stage: "transform",
  acceptKinds: ["agent"],
  async handle(ctx, payload, next) {
    payload.text = `${payload.text ?? ""}~`
    payload.images.push("https://example.test/sticker.png")
    await next()
  }
})
```

- 默认错误策略：`transform` 为 `fail-open`；`format` / `deliver` 为 `fail-closed`。
- `format` 阶段负责解析并移除群聊 `[at:ID]` 标记、规范化文本/图片（上限 4）/提及（上限 5）、丢弃空回复，并按 `segmentedReply` 切分写入 `payload.parts`。
- `deliver` 阶段复用底层 `OneBotSender`，支持分段停顿、`ctx.signal` 取消、合并转发降级以及按 `payload.observe` 决定是否触发 `onSendConfirmed`。

## useSessionContext（会话级静态上下文）

用于向会话的 `onebot:session-memory` System Prompt section 注入静态上下文（例如跨轮画像摘要），在首轮懒加载并缓存以保护 LLM KV Cache，仅在会话发生 `compaction/end` 或已注册 provider 集合变化时自动刷新。
