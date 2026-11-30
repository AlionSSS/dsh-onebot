# dsh-onebot

DeepSeek Harness（DSH）的 OneBot v11 适配器，支持正向和反向 WebSocket

## Transport

- `forward-ws`（默认）：连接 OneBot 正向 WebSocket，事件和 action 共用连接
- `reverse-ws`：监听 WebSocket，等待 OneBot 反向连接。路径按 `listenPath` 精确匹配；令牌接受 `Authorization: Bearer <token>`、裸 `Authorization: <token>`、`X-Access-Token` 或 `?access_token=` 四种形式。`X-Client-Role` / `X-Self-ID` 可省略：缺省角色按单连接 `Universal` 处理，`self_id` 从首个事件补齐。

四种标准 `post_type` 是 `message`、`notice`、`request`、`meta_event`；只有 `message` 创建 Agent 交互。
传输层接受并解析四种标准 `post_type`；只有 `message` 事件进入 Agent，其余事件不创建会话或回复。

## 安装

从 1.4.0 起要求 DSH `^0.2.1-rc.2`，开发依赖及运行验证基于 `0.2.1-rc.2`；DSH `0.1.0-rc.6` 请使用 1.3.0。

```bash
dsh plugin --profile web add dsh-onebot
```

桌面版将 `--profile web` 替换为 `--profile desktop`。修复版本发布到 npm 后，可指定 `dsh-onebot@1.4.0` 安装，避免仍使用 1.3.0 的兼容声明；无需 `allow-version` 豁免。

## 配置

| 字段                | 默认值                  | 说明                                 |
| ------------------- | ----------------------- | ------------------------------------ |
| `transport`         | `forward-ws`            | `forward-ws`、`reverse-ws` 或 `http` |
| `url`               | `ws://127.0.0.1:3001`   | 正向 WS 地址（ws:// 或 wss://）      |
| `listenHost`        | `127.0.0.1`             | 反向 WS 监听地址                     |
| `listenPort`        | `6199`                  | 监听端口                             |
| `listenPath`        | `/ws`                   | 监听路径                             |
| `accessToken`       | 空                      | 正向 WS 的出站令牌                   |
| `reverseAccessToken` | 空                     | 反向 WS 的入站令牌，须与客户端一致   |
| `reconnectInterval` | `5000`                  | 重连间隔（毫秒）                     |
| `requestTimeout`    | `30000`                 | action 请求超时（毫秒）              |
| `heartbeatTimeout`  | `120000`                | 心跳超时（毫秒），`0` 禁用           |
| `commandPrefix`     | 空                      | 可选前缀；出现时从 prompt 移除       |
| `persona`           | 空                      | 人格提示词；追加到该机器人的系统提示词，留空不注入 |
| `segmentedReply`    | `false`                 | 把最终回复拆成多条消息依次发送 |
| `segmentedReplyPattern` | `.*?[。？！~…]+\|.+$` | 分段正则；匹配到的片段各自成为一条消息 |
| `segmentedReplyMaxChars` | `150`              | 分段字数上限；只有少于该字数的回复才分段 |
| `segmentedReplyMinInterval` | `1500`          | 相邻两段随机间隔下限（毫秒） |
| `segmentedReplyMaxInterval` | `3500`          | 相邻两段随机间隔上限（毫秒） |
| `respondToPrivate`  | `true`                  | 响应私聊                             |
| `respondToGroup`    | `true`                  | 响应群聊                             |
| `quoteReplies`      | `true`                  | 群聊回复是否引用入站消息；私聊始终不引用 |
| `groupMentionOnly`  | `true`                  | 群聊仅在 @、引用机器人或命中关键词时响应 |
| `groupContextEnabled` | `true`                | 未被叫到的群聊消息是否作为前文带入下一次群聊回复 |
| `imageHosts`        | `[]`                    | 可选的图片域名兜底名单；通常留空，代理 fake-IP 会自动放行 |
| `groupKeywords`     | `[]`                    | 群聊唤醒关键词，命中任意一个即响应   |
| `userAccessMode`    | `disabled`              | `disabled`、`allowlist`、`blocklist` |
| `userIds`           | `[]`                    | 用户 ID 列表                         |
| `groupAccessMode`   | `disabled`              | `disabled`、`allowlist`、`blocklist` |
| `groupIds`          | `[]`                    | 群 ID 列表                           |
| `modelProvider`     | 空                      | 机器人级对话模型供应商路由；留空继承 DSH 默认 |
| `model`             | 空                      | 机器人级对话模型 ID；留空继承 DSH 默认 |

数组在设置 UI 中每行一个 ID，保存时去空白并且去重。令牌与签名密钥直接保存在 profile 补丁（`cordis.patch.yml`）中；设置页默认把它们按密码框遮蔽（`***`），点输入框右侧的眼睛图标才显示明文，方便对照 OneBot 客户端填写。它们不再经过 DSH credentials。

`modelProvider` 与 `model` 必须同时填写才会覆盖 DSH 的默认模型；只填一个时按未填写处理，机器人继续继承默认值。该覆盖只作用于本机器人，不做会话级区分；选中的模型不可用时直接失败，不回退到其他模型。设置页把这两个键合成一个下拉框，选项只来自 Host 上已注册的供应商与模型目录（`/onebot/api/models`），因此不可能填出 DSH 未配置的组合；下拉里的“跟随 DSH 默认”对应两个键都为空，已保存但当前目录不再列出的组合会单独显示为一项，避免值被悄悄清掉。

入站图片默认只允许公网地址与代理 fake-IP（`198.18.0.0/15`），用于阻断 SSRF；后者是 Clash/mihomo 等代理的 fake-IP DNS 返回值，拨号只会连到代理本身，由代理按自身规则转发，因此 QQ 等图片域名开箱即用，不需要任何配置。回环、内网、链路本地等真实私有地址仍然拒绝。只有少数环境（如代理使用其他 fake-IP 段）仍被拒绝时，才把该域名填进 `imageHosts`，此时下载只信任名单并跳过地址校验，重定向目标同样必须命中名单。

设置在「设置 → OneBot」分区页里编辑：顶部常驻只读连接状态（连接方式、状态、机器人账号、活跃会话、待带入消息、插件版本、最近错误；每 3 秒轮询，页面隐藏时暂停），下面是「连接 / 机器人设置 / 回复行为 / 访问控制 / 高级」五组共 30 个配置项（其中机器人专用模型的供应商与模型合为一个下拉框），保存时一次性提交，带 Host revision 校验。连接组只列出当前连接模式用得上的字段（正向 WS 用地址与出站令牌，反向 WS 用监听三元组与入站令牌），切换模式不会清掉其他模式已保存的值——它们共用同一份配置，只是各自显示自己那一部分。页面还从 `/onebot/api/models` 读取可选模型目录，同样是只读、仅本机同源。

回复发出前会经过 `onebot/reply` 瀑布钩子：宿主插件拿到这一轮的 `draft`，改 `draft.text`、往 `draft.images` 里加图片地址、或者把 `draft.quote` 关掉，再调 `next()` 交给后面的监听者。多个插件按注册顺序叠加，钩子抛错只记日志、回复照常发出；没有最终文本的轮次不会触发钩子，所以插件不能凭空发消息。图片最多 4 张，空白文本与重复地址会被丢掉。

```ts
ctx.on('onebot/reply', (draft, event, next) => {
  draft.text = `${draft.text}~`                          // 润色
  draft.images.push('https://example.test/sticker.png')  // 追加表情
  return next()
})
```

只有连接类字段（`transport`、`url`、`listenHost`、`listenPort`、`listenPath`、`accessToken`、`reverseAccessToken`、`heartbeatTimeout`）保存后会重建传输，界面会先要求确认；其余字段下一轮消息即生效，不断开连接。两种情况都不重建已有 Agent 会话。配置写入当前插件实例的 profile entry ID，不要求固定为 `onebot`；配置文件只读或该 entry 没有向浏览器暴露配置时，页面降级为只读状态面板并说明原因。

```yaml
- id: onebot
  name: dsh-onebot
  config:
    transport: forward-ws
    url: ws://127.0.0.1:3001
    listenHost: 127.0.0.1
    listenPort: 6199
    listenPath: /ws
    accessToken: ''
    reverseAccessToken: ''
    reconnectInterval: 5000
    requestTimeout: 30000
    heartbeatTimeout: 120000
    commandPrefix: ''
    persona: ''
    segmentedReply: false
    segmentedReplyPattern: '.*?[。？！~…]+|.+$'
    segmentedReplyMaxChars: 150
    segmentedReplyMinInterval: 1500
    segmentedReplyMaxInterval: 3500
    respondToPrivate: true
    respondToGroup: true
    quoteReplies: true
    groupMentionOnly: true
    groupContextEnabled: true
    imageHosts: []
    groupKeywords: []
    userAccessMode: disabled
    userIds: []
    groupAccessMode: disabled
    groupIds: []
    modelProvider: ''
    model: ''
```

## 消息与回复

- 访问控制顺序为私聊/群聊开关、用户名单、群消息的群名单，最后是唤醒条件。ID 转为字符串后进行匹配；空 allowlist 拒绝全部会话，空 blocklist 允许全部会话

- 唤醒条件：私聊在对方发来消息时直接进入 Agent；群聊在 `groupMentionOnly` 为真时，仅对 @ 机器人、引用机器人已发出的消息、命中 `groupKeywords` 或带 `commandPrefix` 的消息响应，为假时响应全部群消息。记忆命令固定为 `/imem`：群聊命令必须 @ 机器人，私聊命令不需要 @

- 一个群就是一个会话：同群所有成员共用一份上下文，前一人的轮次对后一人可见。每条入站群消息在进入上下文时带 `[群名片或昵称(QQ)]` 前缀，用于区分发言人；私聊（含临时会话）仍按对方各自独立。旧版本把成员 ID 拼进会话键，升级后按成员保存的群会话不再续接。
- `groupContextEnabled`（默认开启）让未被叫到的群聊消息也进入这份上下文：它们只缓存在内存里，不唤醒模型、不发起请求，在下一次真正需要回复的群聊轮次前作为前文注入。缓存按群隔离，最多保留最近 20 条、30 分钟内的消息，正文合计不超过 2000 字；被交互接口识别为命令的消息不入缓存，进程重启后清空。消息里的图片会在入缓存时就经 attachments 保存为 durable ref，并在前文里以 `[image]` 标记后附带最多 4 张最新的图片块；下载失败只丢图片、保留文本
- 回复默认使用本轮最终 assistant 文本；群聊是否引用入站消息由 `quoteReplies` 统一控制，私聊始终不引用，且都不依赖工具调用。宿主插件可以通过 `onebot/reply` 瀑布钩子改写文本、追加图片或调整引用，模型侧没有相应工具。仅在 Agent 本轮进入 idle 后向当前来源发送一次；插件不暴露任意 OneBot action，也不会转发 agent loop 的中间助手文本
- 开启 `segmentedReply` 后，最终回复文本按 `segmentedReplyPattern` 拆分（默认按句号、问号、感叹号、波浪号、省略号），每个匹配片段单独发送；只有字数小于 `segmentedReplyMaxChars` 的回复才分段。引用入站消息时只有第一段引用；相邻两段之间随机等待 `segmentedReplyMinInterval`–`segmentedReplyMaxInterval` 毫秒，等待期间轮次被作废会立即停止后续分段。图片跟随最后一段发出；会话管理命令的回复不分段

- 入站图片只接受公网 `http(s)` URL 或带媒体类型的 `data:` URL，限制重定向、总下载时间和字节数后经 DSH attachments 保存 durable ref；不读取 OneBot 机器本地路径，单独 `base64://` 因缺少可信媒体类型而拒绝

- 图片保存后会在 attachments 根目录的 `view/<YYYYMMDD>/` 下建一个硬链接，文件名为 `<HHmmss>-<哈希前8位>.<png|jpg|webp|gif>`，可直接双击查看；同一份字节只占一个对象，硬链接失败（如跨卷）时退化为复制。该副本失败只记日志，不影响消息处理

- reverse WebSocket 绑定非回环地址时必须配置入站令牌，否则拒绝启动；入站帧上限 1 MiB

- 有 session persistence 时，读取 `list()` 返回的 snapshot 的 `header.id` 精确判断存在再恢复会话，否则创建一个新会话；恢复会话错误时不会回退。设置页的「会话管理」列出所有 `onebot:*` 会话，可分页查看 user/assistant 文本，并执行与 `/reset`、`/new` 相同的重置/新开操作，或永久删除记录（不归档）。`reset` 会清空内容并保留同 ID 的空会话条目。

## 同进程观察接口

可信的 DSH 插件可以在与 `dsh-onebot` 同一个 Cordis 服务作用域中提供可选的 `onebotObserver`。不注册时，不影响适配器独立运行。类型从 `dsh-onebot` 导出：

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

- `onEvent` 收到通过适配器解析校验的 JSON 对象副本。调用早于 Agent 的类型、名单、提及、前缀和去重过滤，因此也能看到未触发 Agent 的消息，以及 `group_recall` 和 `friend_recall` 等通知。字段不经 Agent 正文转换；这不是原始 JSON 字节。用于路由和撤回的顶层数字 ID 超出 JS 安全整数范围时会被拒绝，字符串 ID 原样保留。
- `onSendConfirmed` 仅在本适配器的回复调用收到匹配的 API 成功响应（`status: "ok"`、`retcode: 0`、有效 `data.message_id`）后调用。回执包含 `self_id`、`message_id`、实际发送的 `action` 和 `params`（目标 ID、完整消息段），以及本地确认时间 `confirmed_at`（Unix 毫秒）。若原消息带 `sub_type`，回执以 `source_sub_type` 保留它，供观察者区分好友私聊和临时私聊。兼容返回、异步受理、失败、超时和 `message_sent` 事件均不产生此回执。API 成功不代表对方已读。
- 观察者不会改变回复逻辑，回调的异常会被隔离，适配器不等待异步工作完成，也不重试。需要串行处理时由观察者负责。聊天触发规则不是数据授权，观察者必须自行执行采集、持久化和访问策略。

### 可选交互接口

可信的同进程插件可另行提供 `onebotInteraction`。`command` 只识别消息并返回待执行函数：适配器仍检查回复开关和名单，在去重后执行，并直接向原会话回复，不向 `onSendConfirmed` 上报治理回复。临时私聊不走此入口。`openTurn` 可为正常 Agent 触发提供单轮上下文和工具；只在无会话持久化的隔离宿主使用，适配器创建独立 Agent，并在轮末或异常时关闭句柄。未提供该服务时，保留原来的会话行为。这些都是 DSH 同进程接口，不改变 OneBot v11 数据和回执格式。

`OneBotTurn.invalidated` 是可选的 `AbortSignal`。返回已中止的信号会跳过该轮（不回退到普通 Agent）；运行中中止则停止该 Agent，并丢弃尚未提交给 OneBot 传输层的回复。正常 `close()` 不等于中止。已经提交的动作仍按原有规则处理回执，不自动撤回。

`OneBotTurn.confirmationContext` 可提供不透明的本地对象。匹配到成功回执后，适配器将原对象作为 `onSendConfirmed` 的第二个参数传回，便于同进程观察者将回执与原轮次关联。该对象不会进入提示、动作参数或 OneBot 报文；没有提供此对象的轮次保持原有行为。

## 开发

```powershell
yarn install
yarn lint
yarn build
yarn test
```

`yarn test` 构建后使用真实 DSH Loader、SettingsForms、本地 HTTP 和模拟 OneBot WebSocket 验证配置保存、连接切换、已有会话恢复/回复，以及观察者的入站与回执交接；Agent 和持久化服务使用隔离测试替身，不请求真实模型。

许可证：MPL-2.0
