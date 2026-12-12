# Pipeline 架构与数据流

[← 返回 README](../README.md) · [扩展接口与插件开发指南](extensions.md)

本文说明 `dsh-onebot` 双向 Pipeline 重构后的核心架构、端到端数据流拓扑、控制面与对话面隔离机制、三层 Prompt 语义、异常传播策略与生命周期模型。面向外部插件的接入步骤与代码示例见 [扩展接口与插件开发指南](extensions.md)。

## 目录

- [架构总览与模块职责](#架构总览与模块职责)
- [端到端数据流拓扑](#端到端数据流拓扑)
- [控制面与对话面隔离](#控制面与对话面隔离)
- [三层 PromptState 与历史剥离](#三层-promptstate-与历史剥离)
- [阶段排序与异常传播隔离](#阶段排序与异常传播隔离)
- [会话级上下文与 KV Cache 保护](#会话级上下文与-kv-cache-保护)
- [Cordis Service 生命周期安全](#cordis-service-生命周期安全)

---

## 架构总览与模块职责

重构将原有分散在单文件内的过程式消息流与三套碎片化扩展接口（`onebotInteraction`、`onebot/reply` waterfall、反向单例 `onebotObserver`）收敛为以 **`onebotPipeline`（Cordis `Service`）** 为中心的清晰分层：

| 模块 | 路径 | 职责边界 |
| :--- | :--- | :--- |
| **客户端编排器** | `src/conversation/client.ts` | 持有 `transport`、`SerialQueue`、`MessagePipeline`、`SessionManager`、`GroupContext`、`OneBotSender` 与 `stopController`；负责事件解析、唯一 `rawEvent` 克隆、观测广播、命令快筛/抢占调度与入队 |
| **Pipeline 调度器** | `src/pipeline/pipeline.ts` | 维护入站/出站/命令/观测/会话上下文注册表；按阶段与 `order` 稳定快照排序；隔离下游 `fail-closed` 异常；提供 `TurnContext`（`AttrKey`、`linkAbort`、LIFO `onCleanup`、`confirmationContext`） |
| **Cordis 服务层** | `src/pipeline/service.ts` | 继承 `@deepseek-ai/cordis` 的 `Service` 暴露 `onebotPipeline`，五个 `use*` 方法均通过 `this.ctx.effect` 绑定调用方插件生命周期 |
| **内置 Handler** | `src/pipeline/builtin-handlers.ts` | 实现默认控制命令与入站/出站终态逻辑（见下表） |
| **底层发送原语** | `src/conversation/sender.ts` | 封装 `sendSegments`、`sendForward`、`deliverCommandReply`、`pause`、`sentMessageIds` 记录与条件化 `onSendConfirmed` 通知；供控制面直发与出站 `deliver` 共享 |
| **会话管理器** | `src/conversation/session-manager.ts` | 独立承载会话缓存与并发去重、持久化恢复/归档、Workspace 分组、模型路由固定、`ensureSystemRole`、`systemPrompt` 组装（含 `onebot:session-memory` 缓存刷新）与工具目录采集 |

### 内置 Handler 默认槽位

| 通道 | 名称 | 阶段 | `order` | 默认/显式错误策略 | 职责 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Command | `onebot:session-control` | — | `-100` | — | 内置 `/new`（`execution: "serial"`），按 `commandNewRoles` / `commandAdminIds` 鉴权并归档当前会话 |
| Inbound | `onebot:trigger-gate` | `gate` | `0` | `fail-closed` | 校验唤醒条件（未触发时写入 `groupContext` 并短路）与非空正文/图片 |
| Inbound | `onebot:context-enrich` | `enrich` | `-100` | `fail-closed`（显式） | 填充 `durableBlocks`（正文 + 入站图片）与 `contextBlocks`（引用消息 + 发言人/时间提醒 + 群聊积压）；基础报文构筑失败必须中止回合 |
| Inbound | `onebot:agent-terminal` | `agent` | `0` | `fail-closed` | 获取/准备会话、注册带活体与归属保护的单轮工具、执行 `agent.followup` → `whenIdle` → 按需 `replaceVisibleContext` → 触发 `ctx.reply` |
| Outbound | `onebot:reply-format` | `format` | `0` | `fail-closed` | 非空 `forwardNodes` 直接放行；否则群聊校验/清理 `[at:ID]`、规范化文本/图片（上限 4）/提及（前缀与内联合计上限 5）、丢弃空回复、按配置切分写入 `payload.parts` |
| Outbound | `onebot:deliver` | `deliver` | `0` | `fail-closed` | 复用 `OneBotSender` 发送合并转发（失败按 `fallbackText` 降级）或按 `payload.parts` 分段发送与可取消停顿，并在 `observe === true` 且回执确认时广播 `onSendConfirmed` |

---

## 端到端数据流拓扑

```mermaid
flowchart TD
    WS["OneBotTransport (WS)"] --> Parse["parseEvent + 生成唯一 rawEvent 副本"]
    Parse --> Obs["广播 observers.onEvent(rawEvent)<br/>（含 poke / recall / 未触发消息）"]
    Parse --> IsMsg{"isMessageEvent &<br/>post_type === 'message'?"}
    IsMsg -- 否 --> EndNonMsg["结束"]
    IsMsg -- 是 --> Allow["快筛: replyAllowed(event, config)"]
    Allow -- 拒绝 --> Drop1["traceDrop 丢弃"]
    Allow -- 允许 --> Gov{"commandGovernance 开启 &<br/>命中 CommandHandler?"}

    Gov -- 命中 --> CmdGate["统一命令门禁:<br/>好友私聊/群聊 + commandAllowed +<br/>message_id 非空 + 去重"]
    CmdGate -- 拒绝 --> Drop2["traceDrop 丢弃"]
    CmdGate -- 通过 --> CmdMode{"execution 模式"}
    CmdMode -- "preempt (如 /imem)" --> PreemptExec["入队前立即启动 executor()<br/>（可即时中断在途 Agent）"]
    PreemptExec --> QCmd1["SerialQueue.enqueue:<br/>等待结果 -> 直发"]
    CmdMode -- "serial (如 /new)" --> QCmd2["SerialQueue.enqueue:<br/>执行 executor() -> 直发"]
    QCmd1 --> DirectSend["控制面直发 OneBotSender.deliverCommandReply<br/>（旁路 Outbound 链：不做改写/分段/@解析，observe=false）"]
    QCmd2 --> DirectSend

    Gov -- 未命中 --> Dedup["同步去重 seenMessageIds"]
    Dedup -- 重复 --> Drop3["traceDrop 丢弃"]
    Dedup -- 通过 --> Queue["SerialQueue.enqueue(sessionKey)"]

    Queue --> InGate["Inbound [1. gate] (fail-closed)<br/>TriggerGateHandler（未触发则写入 groupContext 短路）"]
    InGate --> InGuard["Inbound [2. guard] (fail-closed)<br/>插件入站拦截（可 ctx.reply 短路）"]
    InGuard --> InEnrich["Inbound [3. enrich] (fail-open)<br/>ContextEnrichHandler + 插件记忆/上下文增强"]
    InEnrich --> InAgent["Inbound [4. agent] (fail-closed)<br/>AgentTerminalHandler（followup -> strip ephemeral -> ctx.reply）"]

    InAgent --> OutTransform["Outbound [1. transform] (fail-open)<br/>插件出站加工（仅对话/系统回复，按 acceptKinds / skipStages 过滤）"]
    InGuard -. "短路 ctx.reply()" .-> OutTransform

    OutTransform --> OutFormat["Outbound [2. format] (fail-closed)<br/>ReplyFormatHandler（[at:ID] / 裁剪 / 分段 -> payload.parts）"]
    OutFormat --> OutDeliver["Outbound [3. deliver] (fail-closed)<br/>OneBotDeliverHandler（复用 OneBotSender：分段停顿/发送/sentMessageIds）"]
    OutDeliver --> ObsConf["若 observe === true 且回执确认:<br/>广播 observers.onSendConfirmed(receipt, confirmationContext)"]
```

### 关键不变量

- **`rawEvent` 对象同一性**：`OneBotClient.receive()` 对每条入站事件仅执行一次 `structuredClone(event.raw)`，并将**同一个对象引用**先后传递给 `observers.onEvent(rawEvent)`、`CommandHandler.match(event, rawEvent)` 与 `TurnContext.rawEvent`，确保外部插件可用 `WeakMap<object, ...>` 无泄漏地跨阶段关联同一条事件。
- **单向停机信号**：`start()` 创建 `stopController`，`stop()` 中止它；`restart()` 仅重建传输连接，不中止正在进行的回合。

---

## 控制面与对话面隔离

命令（`/new`、`/imem` 等）属于**控制面确定性操作**，与对话回复彻底分流：

1. **统一前置门禁**：`commandGovernance` 开启且命中 `CommandHandler.match()` 后，`dsh-onebot` 统一校验好友私聊/群聊、`commandAllowed`（含群聊 @ 前置）、`message_id !== undefined` 与消息去重；插件只需关注自身命令解析与业务鉴权。
2. **双执行模式**：
   - `execution: "preempt"`：在 `SerialQueue.enqueue` 之前立即启动执行器，使诸如 `/imem forget` 等命令在有 Agent 回合阻塞队列时也能立即落盘并触发 `linkAbort` 中止在途 Agent，避免队列死锁；仅结果投递排入队列保序。
   - `execution: "serial"`：执行器与结果投递都在 `SerialQueue` 内按会话串行运行（如内置 `/new`）。
3. **旁路 Outbound Pipeline 直发**：命令返回纯文本 `string` 或 `{ type: "forward", nodes, fallbackText? }` 后，直接通过 `OneBotSender.deliverCommandReply` 发送，**完全不进入** Outbound `transform` / `format` 阶段。这样从结构上杜绝了第三方出站改写插件污染命令回执、误剥离 `[at:ID]`、误分段拆条或错误触发 `onSendConfirmed`（恒定 `observe = false`）。
4. **对话面专用 Outbound**：`OutboundKind` 收敛为 `"agent" | "system"`，仅承载 `AgentTerminalHandler` 产出的模型回复以及入站 `guard` 阶段调用 `ctx.reply()` 的短路回复。

---

## 三层 PromptState 与历史剥离

入站 `enrich` 阶段围绕 `TurnContext.prompt` 组装三层内容块与单轮工具分组：

| 字段 | 内容 | 送入 `agent.followup` | 回合后 `replaceVisibleContext` |
| :--- | :--- | :--- | :--- |
| `durableBlocks` | 用户原始正文文本 + 入站图片附件 | 保留（第 1 段） | **保留** |
| `contextBlocks` | 引用消息 `<Quoted Message>` + 时间 `<system_reminder>`（群聊另带发送者 ID / 昵称）+ 群聊积压前文 | 保留（第 2 段） | **保留** |
| `ephemeralBlocks` | 单轮临时上下文（如记忆召回片段、插件临时提示） | 保留（第 3 段） | **剥离** |
| `toolGroups` | 单轮临时工具分组（附带 `plugin` / `label` 元数据，供设置页工具目录与 `disabledBuiltinTools` 过滤） | 回合内注册，结束即注销 | 不落盘 |

- 送入 `agent.followup()` 的顺序固定为 `[...durableBlocks, ...contextBlocks, ...ephemeralBlocks]`。
- `agent.whenIdle()` 结束后，仅当 `ephemeralBlocks.length > 0` 时调用 `replaceVisibleContext(agent, message, [...durableBlocks, ...contextBlocks])`，保留用户原始消息、引用、时间与群聊前文在会话可见历史中，仅清除单轮临时上下文。
- `toolGroups` 中的每个工具在注册时均自动包一层活体与归属守卫（检查 `ctx.signal.aborted`、`turnActive` 与 `exec.agent === agent`），防止工具在回合关闭后或跨 Agent 被误调。

---

## 阶段排序与异常传播隔离

### 排序规则

- **入站固定阶段顺序**：`gate` → `guard` → `enrich` → `agent`
- **出站固定阶段顺序**：`transform` → `format` → `deliver`
- 同阶段内按 `order` 升序（默认 `0`），相同 `order` 按注册先后（单调 `seq`）稳定排序；每次调度开始时取快照，运行期间的动态注册/卸载不影响当次链路。

### 默认错误策略

| 方向 | 阶段 | 默认策略 | 原因 |
| :--- | :--- | :--- | :--- |
| Inbound | `gate` | `fail-closed` | 门禁异常若放行，会把未触发消息或异常请求直接泄漏给 LLM；注意：开启 `groupContextEnabled` 时未触发群消息也会进入 `gate` 阶段，前置（`order < 0`）插件 `gate` Handler 若抛错或短路会跳过 `onebot:trigger-gate` 的 `groupContext.remember` |
| Inbound | `guard` | `fail-closed` | 鉴权/风控拦截异常必须阻断，不可降级放行 |
| Inbound | `enrich` | `fail-open` | 外部增强（如记忆召回）故障时降级跳过，不影响基础对话（内置 `onebot:context-enrich` 显式设为 `fail-closed`） |
| Inbound | `agent` | `fail-closed` | 模型执行失败必须显式报错中止 |
| Outbound | `transform` | `fail-open` | 装饰性出站改写失败时保留原载荷继续发送 |
| Outbound | `format` | `fail-closed` | 格式化/裁剪失败不可发送半成品协议段 |
| Outbound | `deliver` | `fail-closed` | 底层投递失败必须向上暴露，不可静默吞掉 |

### 下游 `fail-closed` 错误防吞机制

洋葱模型中，若上游 `fail-open` Handler（如 `enrich` 或 `transform`）调用了 `await next()`，而下游 `fail-closed` Handler（如 `agent` 或 `deliver`）抛错，朴素的 `try / catch` 会把下游致命错误误判为上游自身异常而吞掉。

`MessagePipeline` 在单次链路上维护共享的 `DownstreamFatalState`：

- 一旦下游以 `fail-closed` 拒绝（或任何 Handler 重复调用 `next()`），立即将错误标记为 `fatal`；
- 异常沿洋葱栈回卷经过上游 `fail-open` Handler 时，若 `fatal.has === true`，直接原样重新抛出 `fatal.error`，既不吞错、也不把错误误记到上游 Handler 的警告日志上；
- **开发约束**：外部 Handler 不要自行写 `try { await next() } catch {}` 吞掉下游异常，否则会破坏上述防吞保障并使 `fatal` 状态残留至后续异常处理；如需收尾清理，请使用 `ctx.onCleanup()` 或 `try / finally`。

---

## 会话级上下文与 KV Cache 保护

为避免每轮动态改动 System Prompt 破坏 LLM KV Cache，同时保证与 `keepDshPrompt = false`（仅保留 `section.name.startsWith("onebot:")`）兼容，Pipeline **不提供**逐轮修改 System Prompt 的接口，而是通过 `useSessionContext(provider)` 统一注入到 `onebot:session-memory` section：

- **首轮懒加载并缓存**：在 `SessionManager.prepareForTurn()` 中首次拉取并写入 `sessionMemoryRef.current`，后续轮次直接复用缓存文本。
- **自动刷新条件**（满足任一即重新收集）：
  1. 会话尚未加载过 `sessionMemoryLoaded`；
  2. 会话事件流中出现更新的 `compaction/end` 事件（`compactionSeq > sessionMemoryCompactionSeq`）；
  3. 已注册的 `SessionContextProvider` 集合发生增删（`pipeline.sessionContextVersion` 变化）。

---

## Cordis Service 生命周期安全

`OneBotPipelineService` 继承 `@deepseek-ai/cordis` 的 `Service`（`super(ctx, "onebotPipeline")`），借助 Cordis 的上下文追踪机制，外部插件通过 `pctx.onebotPipeline.use*(...)` 调用时，`this.ctx` 自动指向**调用方插件的 `Context`** 而非 `dsh-onebot` 自身。

五个注册方法内部全部通过 `this.ctx.effect(() => this.pipeline.use*(...))` 登记清理器：

- 调用方插件被停用、卸载或热重载时，所有 Observer / Command / Inbound / Outbound / SessionContext 注册项**自动注销**，不会残留重复 Handler 或悬挂引用；
- `dsh-onebot` 自身重载时，依赖 `ctx.inject(["onebotPipeline"], ...)` 的外部插件子作用域也会随服务下线自动清理，并在新服务上线后重新挂载。
