# 配置参考

[← 返回 README](../README.md)

本文说明 dsh-onebot 的传输模式、全部配置项、配置示例、生效时机与设置页行为。

## 目录

- [传输模式](#传输模式)
- [配置项](#配置项)
- [配置示例](#配置示例)
- [生效时机](#生效时机)
- [设置页](#设置页)

## 传输模式

| 模式 | 说明 |
| --- | --- |
| `forward-ws`（默认） | 主动连接 `url`，事件与 action 共用同一条 WebSocket；配置了 `accessToken` 时握手带 `Authorization: Bearer <token>`；断线按 `reconnectInterval` 重连 |
| `reverse-ws` | 监听 `listenHost:listenPort`，等待 OneBot 客户端反向连接；只有 `listenPath` 精确匹配的升级请求会被接受 |

反向 WebSocket 的鉴权与握手细节：

- 令牌接受 `Authorization: Bearer <token>`、裸 `Authorization: <token>`、`X-Access-Token` 或 `?access_token=` 四种形式，任一匹配即可。
- `X-Client-Role` 可省略，缺省按单连接 `Universal` 处理；`API`/`Universal` 连接承载 action，`Event`/`Universal` 连接接收事件。
- `X-Self-ID` 也可省略，`self_id` 会从首个事件补齐。
- 监听非回环地址时必须配置 `reverseAccessToken`，否则拒绝启动；入站帧上限 1 MiB。
- 监听成功只表示“在等连接”，不等于已连接；对端断开后状态回到 `idle`，监听继续。

传输层解析全部四种标准 `post_type`（`message`、`notice`、`request`、`meta_event`），但只有 `message` 会创建 Agent 交互；其余事件不会创建会话或产生回复。

## 配置项

配置分六组，与设置页一致。

### 连接

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `transport` | `forward-ws` | `forward-ws` 或 `reverse-ws` |
| `url` | `ws://127.0.0.1:3001` | 正向 WS 地址（`ws://` 或 `wss://`） |
| `listenHost` | `127.0.0.1` | 反向 WS 监听地址 |
| `listenPort` | `6199` | 反向 WS 监听端口 |
| `listenPath` | `/ws` | 反向 WS 监听路径 |
| `accessToken` | 空 | 正向 WS 的出站令牌；留空不发送 `Authorization` |
| `reverseAccessToken` | 空 | 反向 WS 的入站令牌，须与客户端一致；留空不校验 |
| `heartbeatTimeout` | `120000` | 心跳超时（毫秒），`0` 禁用 |

### 机器人

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `keepDshPrompt` | `false` | 保留 DSH 默认系统提示词；默认关闭，只发送人格与频道说明，开启后才保留 DSH 内置身份、coding persona 与工具指引 |
| `persona` | 空 | 人格提示词；追加到该机器人的系统提示词，留空不注入 |
| `modelProvider` | 空 | 机器人级对话模型供应商；留空继承 DSH 默认 |
| `model` | 空 | 机器人级对话模型 ID；留空继承 DSH 默认 |
| `respondToPrivate` | `true` | 是否响应私聊 |
| `respondToGroup` | `true` | 是否响应群聊 |
| `groupMentionOnly` | `true` | 群聊仅在 @、引用机器人或命中关键词时响应 |
| `groupKeywords` | `[]` | 群聊唤醒关键词，命中任意一个即响应 |

### 工具

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `allowedTools` | `[]` | 允许会话使用的 DSH 全局工具；设置页勾选，默认全部禁止 |
| `disabledBuiltinTools` | `[]` | 禁用的记忆插件内置工具；默认全部启用，取消勾选后不再注册给模型 |

设置页的“工具”页把宿主全局工具和交互插件提供的工具分开列出：前者按宿主提供的分组展示，宿主没有分组信息时统一归入“全局工具”；后者复用提供服务的插件在侧边栏登记的名称（按当前界面语言显示），插件未提供该名称时回退到插件名。

### 回复行为

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `quoteReplies` | `true` | 群聊回复是否引用入站消息；私聊始终不引用 |
| `groupContextEnabled` | `true` | 未被叫到的群聊消息是否作为前文带入下一次群聊回复 |
| `commandPrefix` | 空 | 可选前缀；出现时从 prompt 移除 |
| `segmentedReply` | `false` | 把最终回复拆成多条消息依次发送 |
| `segmentedReplyPattern` | `.*?[。？！~…]+\|.+$` | 分段正则；匹配到的片段各自成为一条消息，匹配之间的文本会被丢弃 |
| `segmentedReplyMaxChars` | `150` | 分段字数上限；只有少于该字数的回复才分段 |
| `segmentedReplyMinInterval` | `1500` | 相邻两段随机间隔下限（毫秒） |
| `segmentedReplyMaxInterval` | `3500` | 相邻两段随机间隔上限（毫秒） |

### 回复控制

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `userAccessMode` | `disabled` | `disabled`、`allowlist` 或 `blocklist` |
| `userIds` | `[]` | 用户 ID 列表 |
| `groupAccessMode` | `disabled` | `disabled`、`allowlist` 或 `blocklist` |
| `groupIds` | `[]` | 群 ID 列表 |

这一组只决定机器人是否回复、命令是否有效，不影响任何记忆插件采集哪些会话。

### 高级

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `reconnectInterval` | `5000` | 断线重连间隔（毫秒） |
| `requestTimeout` | `30000` | OneBot action 请求超时（毫秒） |
| `imageHosts` | `[]` | 可选的图片域名兜底名单；通常留空，代理 fake-IP 会自动放行 |

### 命令

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `commandGovernance` | `true` | 启用 `/reset`、`/new` 与宿主插件提供的命令；关闭后所有消息都按普通对话处理 |
| `commandAdminIds` | `[]` | 系统管理员用户 ID，每行一个 |
| `commandResetRoles` | `["systemAdmin"]` | 允许执行 `/reset` 的角色，可多选 `owner`、`admin`、`systemAdmin` |
| `commandNewRoles` | `["systemAdmin"]` | 允许执行 `/new` 的角色，可多选 `owner`、`admin`、`systemAdmin` |

这一组的标签页在每条命令右侧提供「群主 / 群管理 / 系统管理员」多选框，悬停可查看该角色的说明。私聊命令不受角色限制；群聊命令仍需 @ 机器人。角色与 `commandAdminIds` 只约束适配器自带的 `/reset`、`/new`；宿主插件提供的命令（如 `/imem`）由该插件自行鉴权，适配器只决定哪些会话能看到它。

列表类字段在设置页中每行一项，保存时去除空白并去重。

`modelProvider` 与 `model` 必须同时填写才会覆盖 DSH 默认模型；只填一个按未填写处理，机器人继续继承默认值。该覆盖只作用于本机器人，不做会话级区分；选中的模型不可用时直接失败，不回退到其他模型。设置页把两者合成一个下拉框，选项只来自宿主已注册的供应商与模型目录（`/onebot/api/models`），因此不会填出 DSH 未配置的组合。“跟随 DSH 默认”对应两个键都为空；已保存但当前目录不再列出的组合会单独显示为一项，避免值被悄悄清掉。

令牌与签名密钥直接保存在 profile 补丁（`cordis.patch.yml`）中，不经过 DSH credentials。设置页默认把它们按密码框遮蔽（`***`），点输入框右侧的眼睛图标才显示明文，方便对照 OneBot 客户端填写。

## 配置示例

```yaml
- id: dsh-onebot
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
    allowedTools: []
    disabledBuiltinTools: []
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
    commandGovernance: true
    commandAdminIds: []
    commandResetRoles: [systemAdmin]
    commandNewRoles: [systemAdmin]
```

## 生效时机

只有连接类字段（`transport`、`url`、`listenHost`、`listenPort`、`listenPath`、`accessToken`、`reverseAccessToken`、`heartbeatTimeout`）保存后会重建传输，设置页会先要求确认；其余字段下一轮消息即生效，不断开连接。两种情况都不会重建已有 Agent 会话。

配置写入当前插件实例的 profile entry ID，本仓库示例统一为 `dsh-onebot`。配置文件只读，或该 entry 没有向浏览器暴露配置时，设置页降级为只读状态面板并说明原因。

## 设置页

设置页位于「设置 → OneBot」分区：

- 顶部常驻只读连接状态：连接方式、状态、机器人账号、活跃会话、待带入消息、插件版本、最近错误。每 3 秒轮询，页面隐藏时暂停。
- 下方按「连接 / 机器人设置 / 回复行为 / 回复控制 / 高级 / 命令」分组编辑，保存时一次性提交，并带宿主 revision 校验。
- 「命令」组包含命令治理开关、系统管理员名单，以及每条命令右侧的角色多选框（群主 / 群管理 / 系统管理员）；`/reset`、`/new` 的用法说明也在该页。关闭命令治理后，斜杠消息不再走命令路径，而是作为普通对话进入 Agent。
- 连接组只显示当前模式用得上的字段（正向 WS 用地址与出站令牌，反向 WS 用监听三元组与入站令牌）。切换模式不会清掉另一模式已保存的值，两者共用同一份配置。
- 「会话管理」列出所有 `onebot:*` 会话，可分页查看 user/assistant 文本，并执行与 `/reset`、`/new` 相同的重置/新开操作，或永久删除记录（不归档）。
