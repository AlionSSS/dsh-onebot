# 扩展接口

[← 返回 README](../README.md)

dsh-onebot 提供三个同进程扩展点，宿主插件可按需接入。它们都属于 DSH 内部接口，不改变 OneBot v11 数据与回执格式。

## 目录

- [onebot/reply 瀑布钩子](#onebotreply-瀑布钩子)
- [onebotObserver](#onebotobserver)
- [onebotInteraction](#onebotinteraction)

## onebot/reply 瀑布钩子

回复发出前会经过 `onebot/reply` 瀑布钩子。宿主插件拿到这一轮的 `draft`，改 `draft.text`、往 `draft.images` 里加图片地址、往 `draft.mentions` 里加用户 ID、或把 `draft.quote` 关掉，再调 `next()` 交给后面的监听者。

```ts
ctx.on('onebot/reply', (draft, event, next) => {
  draft.text = `${draft.text}~`                          // 润色
  draft.images.push('https://example.test/sticker.png')  // 追加表情
  draft.mentions.push('10001')                           // 正文前 @ 某人（仅群聊）
  return next()
})
```

多个插件按注册顺序叠加；钩子抛错只记日志，回复照常发出。没有最终文本的轮次不会触发钩子，所以插件不能凭空发消息。图片最多 4 张，空白文本与重复地址会被丢弃；@ 最多 5 个，只保留非空且无空白的用户 ID，`all` 与机器人自己被丢弃，私聊回复不发送 @ 段。分段回复只有第一段带引用和 @。钩子执行完后，群聊正文里的 `[at:ID]` 会按 `modelMentions` 统一转成 mention，并从文本移除；私聊不解析。

## onebotObserver

可信的 DSH 插件可以在同一 Cordis 服务作用域中提供可选的 `onebotObserver`；不注册时适配器可独立运行。类型从 `dsh-onebot` 导出：

```ts
import type { Context } from "@deepseek-ai/cordis"
import type { OneBotObserver } from "dsh-onebot"

export function apply(ctx: Context) {
  const observer: OneBotObserver = {
    onEvent(event) {
      // Consume the decoded OneBot event here.
    },
    onSendConfirmed(confirmation) {
      // Consume the adapter's confirmed send here.
    }
  }
  ctx.provide("onebotObserver", observer)
}
```

- `onEvent` 收到通过解析校验的 JSON 对象副本。调用早于 Agent 的类型、名单、提及、前缀和去重过滤，因此也能看到未触发 Agent 的消息，以及 `group_recall`、`friend_recall` 等通知。字段不经 Agent 正文转换，也不是原始 JSON 字节。用于路由和撤回的顶层数字 ID 超出 JS 安全整数范围时会被拒绝，字符串 ID 原样保留。
- `onSendConfirmed` 仅在本适配器的回复调用收到匹配的 API 成功响应（`status: "ok"`、`retcode: 0`、有效 `data.message_id`）后调用。回执包含 `self_id`、`message_id`、实际发送的 `action` 与 `params`（目标 ID、完整消息段），以及本地确认时间 `confirmed_at`（Unix 毫秒）。原消息带 `sub_type` 时，回执以 `source_sub_type` 保留，供观察者区分好友私聊和临时私聊。兼容返回、异步受理、失败、超时和 `message_sent` 事件均不产生回执；API 成功也不代表对方已读。
- 观察者不会改变回复逻辑。回调异常会被隔离，适配器不等待异步工作完成，也不重试；需要串行处理时由观察者负责。聊天触发规则不是数据授权，观察者必须自行执行采集、持久化和访问策略。

## onebotInteraction

可信的同进程插件可另行提供 `onebotInteraction`，用于接入命令与单轮工具：

- `command` 只识别消息并返回待执行函数。适配器仍检查回复开关、名单与命令角色门禁，在去重后执行，并直接向原会话回复；治理回复不向 `onSendConfirmed` 上报。临时私聊不走此入口。返回值既可以是纯文本 `string`，也可以是 `{ type: "forward", nodes, fallbackText? }` 合并转发结构（分别调用 `send_group_forward_msg` / `send_private_forward_msg`；若转发发送失败且提供了 `fallbackText`，适配器自动降级为普通纯文本发送）。
- `openTurn(event)` 可为正常 Agent 触发提供单轮上下文和工具。只在无会话持久化的隔离宿主使用：适配器创建独立 Agent，并在轮末或异常时关闭句柄。未提供该服务时保留原有会话行为。
- `OneBotTurn.invalidated` 是可选 `AbortSignal`。返回已中止的信号会跳过该轮（不回退到普通 Agent）；运行中中止会停止该 Agent，并丢弃尚未提交给 OneBot 传输层的回复。正常 `close()` 不等于中止，已经提交的动作仍按原有规则处理回执，不自动撤回。
- `OneBotTurn.confirmationContext` 可提供不透明的本地对象。匹配成功回执后，适配器将原对象作为 `onSendConfirmed` 的第二个参数传回，便于观察者把回执与原轮次关联。该对象不会进入提示、动作参数或 OneBot 报文。
