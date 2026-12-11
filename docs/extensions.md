# 扩展接口与插件开发指南

[← 返回 README](../README.md) · [Pipeline 架构与数据流](pipeline.md)

`dsh-onebot` 通过统一的 Cordis `Service` —— **`onebotPipeline`** —— 对外提供同进程扩展能力。本文面向开发依赖 `dsh-onebot` 的宿主插件，说明接入方式、五个能力通道的选型与契约、配置热更新模式、常见避坑点以及测试范式。完整架构与端到端数据流见 [Pipeline 架构与数据流](pipeline.md)，精确 TypeScript 定义以 [`src/pipeline/types.ts`](../src/pipeline/types.ts) 为准。

## 目录

- [通道选型速查](#通道选型速查)
- [接入方式与零运行时依赖](#接入方式与零运行时依赖)
- [配置热更新与重建模式](#配置热更新与重建模式)
- [useObserver（线缆级只读观测）](#useobserver线缆级只读观测)
- [useCommand（控制面命令通道）](#usecommand控制面命令通道)
- [useInbound（入站处理链）](#useinbound入站处理链)
- [useOutbound（出站处理链）](#useoutbound出站处理链)
- [useSessionContext（会话级静态上下文）](#usesessioncontext会话级静态上下文)
- [测试与验证范式](#测试与验证范式)

---

## 通道选型速查

| 需求场景 | 使用通道 | 执行时机 | 关键特征 |
| :--- | :--- | :--- | :--- |
| 采集全部原始事件（含未触发群聊、`poke`、`recall`）或接收确认发出回执 | `useObserver` | 入队前广播 / 发送确认后广播 | 只读观测，支持多插件广播，故障隔离 |
| 注册确定性斜杠命令（如 `/imem`、状态查询、管理命令） | `useCommand` | `preempt` 入队前立即启动；`serial` 队列内执行 | 受 `commandGovernance` 统一门禁保护；**控制面直发，旁路 Outbound**，`observe = false` |
| 入站鉴权拦截、风控短路回复 | `useInbound`（`stage: "guard"`） | `SerialQueue` 内、触发门禁之后 | 默认 `fail-closed`；可调用 `ctx.reply({ kind: "system", ... })` 后不调 `next()` 短路 |
| 注入单轮临时上下文（如记忆召回）、注册单轮工具、挂接作废信号 | `useInbound`（`stage: "enrich"`） | `SerialQueue` 内、Agent 执行之前 | 默认 `fail-open`；写 `ephemeralBlocks` / `toolGroups`，用 `linkAbort` + `onCleanup` |
| 改写对话回复文本、追加图片/提及、调整引用、内容过滤 | `useOutbound`（`stage: "transform"`） | Agent 产出回复或 `guard` 短路回复后 | 默认 `fail-open`；仅作用于 `agent`/`system` 回复，不触碰控制面命令 |
| 注入跨轮不变的 System Prompt 记忆（保护 KV Cache） | `useSessionContext` | 首轮懒加载、`compaction/end` 或 provider 变更时刷新 | 注入到 `onebot:session-memory` section，兼容 `keepDshPrompt = false` |

---

## 接入方式与零运行时依赖

### 方式一：常规同进程接入（推荐）

始终通过 `ctx.inject(["onebotPipeline"], ...)` 挂载，避免与 `dsh-onebot` 的启动顺序耦合。所有 `use*` 方法均经 `OneBotPipelineService` 的 `this.ctx.effect` 自动绑定到调用方作用域：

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

### 方式二：零运行时 npm 依赖接入（参考 `dsh-isla-memory`）

若插件希望将 `dsh-onebot` 保持为**可选能力**而不写入 `dependencies`，可在插件内声明最小结构化接口并扩展 `@deepseek-ai/cordis` 的可选属性：

```ts
declare module "@deepseek-ai/cordis" {
  interface Context {
    onebotPipeline?: OneBotPipelineServiceLike
  }
}
```

此时插件无需引入 `dsh-onebot` 包，仅在宿主同时安装 `dsh-onebot` 时触发 `ctx.inject(["onebotPipeline"], ...)`。字段命名与参数签名需与 [`src/pipeline/types.ts`](../src/pipeline/types.ts) 保持完全一致。

---

## 配置热更新与重建模式

若插件采用 `Volatile` 配置并在 `loader/volatile-update` 期间异步重建内部 `runtime`（无需重新挂载整个插件）：

1. 在 `ctx.inject(["onebotPipeline"], (pctx) => { ... })` 中保存 `activePipeline = pctx.onebotPipeline`（该代理对象已绑定 `pctx` 作用域），并在 `pctx.effect` 清理回调中先卸载全部 disposer 再清空 `activePipeline`。
2. 每次 `runtime` 重建完成后，先逆序调用上一轮保存的所有 `use*` 返回的 disposer，再基于新 `runtime` 重新注册到 `activePipeline`。
3. 所有注册操作若中途抛错，立即逆序回滚已注册的 disposer，防止半挂载残留。

---

## useObserver（线缆级只读观测）

支持多插件广播，单插件抛错只记日志不影响其他观测者或主流程：

- `onEvent(rawEvent)`：收到通过解析校验的 JSON 对象副本，早于过滤、去重与排队，可观测未触发群消息以及 `group_recall` / `friend_recall` / `poke` 等通知。同一条消息传入 `onEvent`、`CommandHandler.match` 与 `TurnContext.rawEvent` 的是**同一个对象引用**，可直接作为 `WeakMap` 键跨阶段关联状态。
- `onSendConfirmed(confirmation, confirmationContext?)`：仅在对话回复设置了 `observe: true`（`kind: "agent"` 默认开启）且收到 OneBot 成功回执（`status: "ok"`、`retcode: 0`、有效 `data.message_id`）时触发。控制面命令与 `observe: false` 的回复绝不触发。

---

## useCommand（控制面命令通道）

用于注册受 `commandGovernance` 统一门禁保护的命令：

```ts
pctx.onebotPipeline.useCommand({
  name: "my-plugin:status",
  order: 0,
  execution: "preempt", // 需要即时中断在途 Agent 时用 "preempt"；否则用 "serial"
  match(_event, rawEvent) {
    if (rawEvent.post_type !== "message") return undefined
    // match 必须纯函数无副作用；命中时返回异步执行器
    if (rawEvent.raw_message !== "/my-status") return undefined
    return async () => "状态正常"
  }
})
```

开发约束：

- `match(event, rawEvent)` 保持纯判断无副作用；未命中返回 `undefined`，将按 `order` 顺延给下一个 `CommandHandler`（内置 `/new` 的 `order` 为 `-100`）。
- 适配器统一完成私聊好友校验、`commandAllowed`（含群聊 @ 前置）、`message_id` 非空与去重；插件只需处理自身角色/业务鉴权。
- 涉及中断在途 Agent 的命令（如遗忘、撤回屏障）必须使用 `execution: "preempt"`，避免等待阻塞中的 `SerialQueue` 产生死锁。
- 返回 `string` 或 `{ type: "forward", nodes, fallbackText? }` 合并转发结构后，经底层 `OneBotSender` 直接发送，**旁路 Outbound Pipeline** 且恒定 `observe = false`。

---

## useInbound（入站处理链）

在每会话 `SerialQueue` 内按固定阶段顺序执行：`gate` → `guard` → `enrich` → `agent`（内置 `onebot:context-enrich` 的 `order` 为 `-100`，插件 `enrich` 默认 `order: 0` 运行在其后）。

```ts
import { createAttrKey } from "dsh-onebot"

const traceKey = createAttrKey<string>("my-plugin:trace")

pctx.onebotPipeline.useInbound({
  name: "my-plugin:memory-enrich",
  stage: "enrich",
  order: 0,
  async handle(ctx, next) {
    if (ctx.signal.aborted) return
    ctx.setAttr(traceKey, "trace-1")

    // 1. 联级外部作废信号（如撤回/遗忘），确保即时中止在途 Agent
    const unlink = ctx.linkAbort(externalAbortSignal)
    ctx.onCleanup(() => {
      unlink()
      releaseResources()
    })

    // 2. 单轮临时上下文必须写入 ephemeralBlocks（回合后自动剥离，不污染历史）
    ctx.prompt.ephemeralBlocks.push({
      type: "text",
      text: "<system_reminder>\n...\n</system_reminder>"
    })

    // 3. 绑定不透明归因上下文，透传给 onSendConfirmed
    ctx.setConfirmationContext(opaqueTurnRef)

    // 4. 按插件分组注册单轮工具（自动接入设置页工具目录与 disabledBuiltinTools 过滤）
    ctx.prompt.toolGroups.push({
      plugin: "my-plugin",
      label: { namespace: "my-plugin", key: "nav" },
      tools: [/* ToolDefinition[] */]
    })

    await next()
  }
})
```

关键避坑点：

- **上下文分层归位**：用户原话/图片属于 `durableBlocks`，引用/时间/群聊积压属于 `contextBlocks`（两者回合后均保留）；单轮召回记忆与临时提示务必写入 `ephemeralBlocks`，由 `AgentTerminalHandler` 在回合后通过 `replaceVisibleContext` 统一剥离。
- **跨阶段共享状态用 `createAttrKey`**：以 `Symbol` 隔离，避免不同插件字符串键冲突。
- **每个 Handler 最多调用一次 `next()`**：重复调用会立即以致命错误中止整条链路；在 `guard` 阶段短路时可先 `await ctx.reply({ kind: "system", text: "..." })` 再直接 `return`（不调 `next()`）。
- **不要吞掉 `next()` 的异常**：不要在 Handler 中使用 `try { await next() } catch {}` 捕获并吞掉下游抛出的错误；如需收尾请使用 `ctx.onCleanup()` 或 `try / finally`。
- **清理顺序**：`onCleanup` 按 LIFO 逆序在回合退出或异常时自动执行，即使其中某个清理函数抛错也会继续执行剩余清理器；清理完成后会中止 `ctx.signal` 并忽略后续 `ctx.reply()` 调用。
- **错误策略**：`gate` / `guard` / `agent` 默认 `fail-closed`，`enrich` 默认 `fail-open`（内置 `onebot:context-enrich` 为构建基础上下文而显式设为 `fail-closed`）；上游 `fail-open` 不会吞掉下游 `fail-closed` 错误。
- **未触发群消息与前置 `gate` 风险**：当 `groupContextEnabled` 开启时，未触发回复的群消息同样会创建 `TurnContext` 并排入 `SerialQueue`，经入站链路到达内置 `onebot:trigger-gate`（`stage: "gate"`、`order: 0`），由其调用 `groupContext.remember` 记入群聊积压后短路返回。因此，若外部插件注册 `stage: "gate"` 且 `order < 0` 的 Handler，它会先于触发门禁看到**所有群消息（含未触发消息）**；而 `gate` 默认策略为 `fail-closed`，一旦该 Handler 抛错（或未调用 `next()` 直接短路），`onebot:trigger-gate` 将不会执行，**连带跳过该条消息的 `groupContext.remember` 积压记录**。常规鉴权或风控拦截请优先注册在 `stage: "guard"`（仅处理已触发消息）；仅当确需在积压入库前拦截消息时才使用 `order < 0` 的 `gate`，并按需显式声明 `onError: "fail-open"`。

---

## useOutbound（出站处理链）

仅作用于对话与系统回复（`OutboundKind = "agent" | "system"`），按固定阶段顺序执行：`transform` → `format` → `deliver`。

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

开发约束：

- 尽量显式声明 `acceptKinds: ["agent"]`（省略时同时匹配 `"agent"` 与 `"system"`），避免改写其他插件发出的系统短路提示。
- `transform` 默认 `fail-open`，`format` / `deliver` 默认 `fail-closed`（同样不要在 `transform` 中自行 `try { await next() } catch {}` 吞掉下游异常）；如需跳过特定阶段可向 `payload.skipStages` 添加阶段名（如 `payload.skipStages.add("format")`）。
- 若调用方已在 `ctx.reply({ parts: [...] })` 中提供非空分段，或 `transform` 已填充 `payload.parts`，`format` 会保留自定义分段并仅做群聊 `[at:ID]` 校验/清理与空白清理，不再重复触发 `segmentedReplyParts`。
- 如需在对话回复中发送合并转发，可填充 `payload.forwardNodes` 与 `payload.fallbackText`；`format` 阶段会直接放行给 `deliver`，发送失败自动按 `fallbackText` 降级。
- 需要让出站回复免于写入记忆或触发观测时，将 `payload.observe` 设为 `false`（`kind: "system"` 默认即 `false`）。

---

## useSessionContext（会话级静态上下文）

用于向会话的 `onebot:session-memory` System Prompt section 注入跨轮稳定的背景上下文（如长期画像摘要、群背景知识）：

```ts
pctx.onebotPipeline.useSessionContext({
  name: "my-plugin:session-memory",
  order: 0,
  async provide(_event, rawEvent) {
    return await loadStaticSummary(rawEvent)
  }
})
```

- 文本仅在会话首轮懒加载并缓存，以保护 LLM KV Cache；当会话出现 `compaction/end` 或任意 `SessionContextProvider` 注册/注销时自动刷新。
- 多个 provider 返回的非空片段按 `order` 升序以 `\n\n` 拼接；单个 provider 抛错会被隔离并记警告。

---

## 测试与验证范式

建议按三层覆盖依赖 `dsh-onebot` 的插件：

1. **纯调度单元测试**：直接实例化 `dsh-onebot` 导出的 `MessagePipeline`（无需 WebSocket），验证 Handler 阶段排序、短路、错误降级、`linkAbort` 与 `onCleanup`。
2. **零依赖桩测试**（若无运行时依赖）：在插件测试夹具中提供轻量 `onebotPipeline` 桩（参考 `dsh-isla-memory/test/support/pipeline-stub.mjs`），验证后置挂载与热重载清理。
3. **Cordis 生命周期验证**：在真实 `new Context()` 中配合 `OneBotPipelineService` 验证插件 `fork.dispose()` 后所有注册项自动卸载、无重复触发且 `sessionContextVersion` 正确递增。
