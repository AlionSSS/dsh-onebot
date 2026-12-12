# 配置参考

[← 返回 README](../README.md)

本文说明 dsh-onebot 的传输模式、全部配置项、配置示例、生效时机与设置页行为。

## 目录

- [传输模式](#传输模式)
- [配置项](#配置项)
- [配置示例](#配置示例)
- [模型路由与人格投递](#模型路由与人格投递)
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

配置分七组，与设置页一致。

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
| `mentionReplies` | `false` | 群聊回复是否 @ 触发它的成员；私聊始终不 @，`all` 与机器人自己不会被 @ |
| `modelMentions` | `true` | 群聊回复是否允许模型写 `[at:用户ID]` 自主 @ 人；只校验格式，不校验对方是否在群；私聊不解析也不发送 @ |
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
| `commandGovernance` | `true` | 启用 `/new` 与宿主插件提供的命令；关闭后所有消息都按普通对话处理 |
| `commandAdminIds` | `[]` | 系统管理员用户 ID，每行一个 |
| `commandNewRoles` | `["systemAdmin"]` | 允许执行 `/new` 的角色，可多选 `owner`、`admin`、`systemAdmin` |

这一组的标签页在命令右侧提供「群主 / 群管理 / 系统管理员」多选框，悬停可查看该角色的说明。私聊命令不受角色限制；群聊命令仍需 @ 机器人。角色与 `commandAdminIds` 只约束适配器自带的 `/new`；宿主插件提供的命令（如 `/imem`）由该插件自行鉴权，适配器只决定哪些会话能看到它。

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
    mentionReplies: false
    modelMentions: true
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
    commandNewRoles: [systemAdmin]
```

## 模型路由与人格投递

`persona` 与频道说明都写进会话的系统提示词，由宿主在每次装配时随请求投递；适配器只提供文本，不决定报文的形态。首条指令消息用哪个角色，由宿主的 `llm-pi-ai` provider `compat` 决定：`model.reasoning` 为真且 `supportsDeveloperRole` 为真时发 `developer`，否则发 `system`（`@earendil-works/pi-ai` 的 `openai-completions` 适配器里就是 `instructionRole` 这一行）。

频道说明里带着会话身份：群聊写群名与群 ID，私聊写对方昵称与用户 ID。名称取自入站事件——群名是网关在群消息上附带的 `group_name`（OneBot v11 标准没有这个字段，SnowLuma 等实现会带），私聊取发送者昵称；网关没给名称时只写 ID。这份名称在每条唤醒消息的那一轮开头刷新：消息里的名称与记录值不同才写入，相同则系统提示词逐字节不变，不影响前缀复用。因此群改名或对方改昵称后，机器人下一次被叫到时就会纠正；某条消息没带名称时保留已知名称，不会退化成 ID。

pi-ai 只按 provider 名与 baseURL 子串识别网关（`deepseek.com`、`api.x.ai`、`openrouter`、`moonshot` 等），名单外的网关一律按标准 OpenAI 处理，于是第三方兼容网关会被发 `developer`。不少网关只实现 `system`/`user`/`assistant`/`tool` 四个角色，遇到 `developer` 会静默丢弃整条消息：请求照常返回、日志没有任何告警，但人格完全失效，模型会拿工作目录和工具名现编一个身份。

所以第三方 OpenAI 兼容路由要按 `system` 投递。适配器会自己补齐，不需要手动改配置：每条路由第一次真正参与对话时，它通过设置页所用的同一条写入通道（宿主的 `settings` 服务）把 `compat.supportsDeveloperRole` 写成 `false`，落进当前 profile 的 `cordis.patch.yml`，效果与在设置页点保存相同。

- 只在缺失时写：已经显式写过（`true` 或 `false`）就跳过，因此可以反复触发，也尊重用户在设置页的选择。
- 每条路由每个进程只尝试一次，成功或确认已配置后不再重复；设置服务尚未就绪、路由不在可配置条目里、或写入被拒绝时都不阻塞对话，下一轮再试。
- 写入后该路由的后续请求即按 `system` 投递，无需重启宿主。日志会打一行 `route <provider>: wrote compat.supportsDeveloperRole=false`，可据此自查。
- 例外路由（OpenAI 官方、`openrouter` 的 `anthropic/*` 和 `openai/*`）在设置页显式写成 `true` 即可，插件不会覆盖已存在的值。

需要显式钉住时，等价的手写形式是：

```yaml
- id: llm-pi-ai
  config:
    providers:
      intern-ai:
        compat:
          supportsDeveloperRole: false
```

- `compat` 只能按 provider 配（宿主这一节的 `Config` 就是 `{ providers }`），没有全局开关；自动补齐按路由各写一次，不需要用户逐条维护。
- 路由级 `compat` 与内置目录同名字段按字段合并，只写这一项不会盖掉 `thinkingFormat`、`requiresReasoningContentOnAssistantMessages` 之类的既有值。
- 这个开关只改角色字符串，不影响思考：是否思考由模型条目的 `reasoningEfforts`（缺省时继承内置目录的 `reasoning`）决定，档位由 `thinkingFormat` 对应的字段发送。mimo 这类条目没写 `reasoningEfforts`，仍然继承 `reasoning: true`，因此同样需要这一项。
- 自查方法：轨迹页里的「初始系统提示词」显示正常，模型却说自己不是那个人设（常表现为照 cwd、工具名或别处记忆编一个身份），基本就是这条。上版本遗留的手写配置仍然有效，但不再必需。
- 判断依据是路由性质，不是模型是否思考：某条网关某次实测能接受 `developer` 不代表以后也接受，而丢消息不报错，不能把单次行为当契约。

决策记录：`../../isla-memory-core/docs/adr/0021-system-role-for-openai-compatible-routes.md`。

## 生效时机

只有连接类字段（`transport`、`url`、`listenHost`、`listenPort`、`listenPath`、`accessToken`、`reverseAccessToken`、`heartbeatTimeout`）保存后会重建传输，设置页会先要求确认；其余字段下一轮消息即生效，不断开连接。两种情况都不会重建已有 Agent 会话。

配置写入当前插件实例的 profile entry ID，本仓库示例统一为 `dsh-onebot`。配置文件只读，或该 entry 没有向浏览器暴露配置时，设置页降级为只读状态面板并说明原因。

## 设置页

设置面板是侧边栏的顶级入口「OneBot」，不挂在「设置」分区下：点侧边栏的 OneBot 一行，主区域即显示该面板。

- 顶部常驻只读连接状态：连接方式、状态、机器人账号、活跃会话、待带入消息、插件版本、最近错误。每 3 秒轮询，页面隐藏时暂停。
- 下方按「连接 / 机器人设置 / 工具 / 回复行为 / 回复控制 / 高级 / 命令」分组编辑，保存时一次性提交，并带宿主 revision 校验。
- 「命令」组包含命令治理开关、系统管理员名单，以及命令右侧的角色多选框（群主 / 群管理 / 系统管理员）；`/new` 的用法说明也在该页。关闭命令治理后，斜杠消息不再走命令路径，而是作为普通对话进入 Agent。
- 连接组只显示当前模式用得上的字段（正向 WS 用地址与出站令牌，反向 WS 用监听三元组与入站令牌）。切换模式不会清掉另一模式已保存的值，两者共用同一份配置。
- 「会话管理」按「会话 / 已归档」两个 tab 切换，默认落在「会话」（tab 上带各自条数，归档会话只在第二个 tab），可分页查看 user/assistant 文本，并对活跃会话执行「归档 / 新会话」（与 `/new` 一致）。
