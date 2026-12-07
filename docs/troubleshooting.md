# 故障排查

面向「消息发出去了但机器人没回复」「会话落进了未分组」这类运行期问题。按下面顺序看：插件日志 → 会话事件流 → 工作区记账 → OneBot 侧日志。

## 运行期日志

灰度启动脚本把宿主的 stdout/stderr 同时写屏并落盘：

```text
%LOCALAPPDATA%\isla-memory\m6-live\logs\runtime-<yyyyMMdd-HHmmss>.out.log
%LOCALAPPDATA%\isla-memory\m6-live\logs\runtime-<yyyyMMdd-HHmmss>.err.log
```

**`ctx.logger` 不落盘。** 宿主的 logger 只维护进程内环形缓冲，任何只写 `ctx.logger.warn` 的诊断都读不到。插件里需要事后查的日志必须同时 `console.warn`，`warnVisible` 与 `trace` 两个方法就是为此存在的：前者写 logger + stderr，后者只写 stderr。

读最新一份错误日志：

```powershell
$logs = "$env:LOCALAPPDATA\isla-memory\m6-live\logs"
$latest = (Get-ChildItem $logs -Filter "runtime-*.err.log" | Sort-Object LastWriteTime | Select-Object -Last 1).FullName
Get-Content -LiteralPath $latest -Tail 80
```

只看插件输出：

```powershell
Select-String -Path "$env:LOCALAPPDATA\isla-memory\m6-live\logs\runtime-*.err.log" -Pattern "\[onebot\]"
```

## 插件输出的诊断行

每条都有固定前缀 `[onebot]`：

| 行 | 含义 |
| --- | --- |
| `ingress <group N\|private N> msg=<id>` | 消息已进入适配器。没有这一行说明消息没到 DSH |
| `dropped <chat> msg=<id>: <原因>` | 被规则拦下：聊天不在允许范围、发送者没有该命令的权限、重复 id、空消息体等 |
| `open <session id>: <步骤>` | 打开会话的每一步：`listing the stored conversations`、`stored=<bool>`、`archive mark cleared`、`resuming/creating`、`resumed/created`、`attaching to the workspace (recreated=<bool>)`、`attached=<bool>` |
| `turn <chat>: followup` / `agent idle` / `sending the reply` | 一个回合的三个阶段。停在 `followup` 之后的第一个缺口，就是断点 |
| `queued behind an unfinished turn: <session id>` | 上一条消息的回合还没结束，本条在排队 |
| `message handling failed at <session id>: <stack>` | 队列任务抛出异常，附完整堆栈 |
| `resume/create failed for <id>: <error>; rebuilding the conversation` | 打开失败后已就地重建 |
| `failed to restore the session in the workspace: <error>` | 宿主拒绝清除归档标记 |
| `tool restriction unavailable: <error>` | 工具遮罩被宿主拒绝，此时全部宿主工具会暴露 |

判读顺序：先确认有 `ingress`，再看有没有 `dropped`，然后看 `open` 停在哪一步，最后看 `turn`。

## 会话事件流

每个会话都有一份只追加的事件日志：

```text
<home>\sessions\<转义后的 cwd>\<转义后的会话 id>\session.v4.jsonl.zstd
```

cwd 与 id 里的 `:` 等字符被转义成 `~003A` 形式，例如
`--C-Users-alion-AppData-Local-isla-memory-m6-live-onebot--\onebot~003A2670210348~003Aonebot-v11~003Aprivate~003A-~003A-~003A444066154\session.v4.jsonl.zstd`。

机器上没有 `zstd` 命令，Python 环境也没有 `zstandard` 模块；用 Node 自带的 zlib 解压：

```powershell
node -e "const z=require('node:zlib'),fs=require('node:fs');const t=z.zstdDecompressSync(fs.readFileSync(process.argv[1])).toString();for(const l of t.split('\n')){if(!l.trim())continue;const j=JSON.parse(l);console.log(j.type, JSON.stringify(j.data??{}).slice(0,160))}" "C:\完整\路径\session.v4.jsonl.zstd"
```

关键事件：

| 事件 | 含义 |
| --- | --- |
| `session` | 头部：id、cwd、`isSeeded`、`agentPreset` |
| `approval/policy` | `ask` 表示工具调用要人工确认，聊天侧无人审批会挂住 |
| `session/title` | 适配器写入的会话标题 |
| `turn/start` / `step/start` / `step/end` | 回合与模型步。最后一条是 `step/start` 且没有后续，就是卡在这一次模型请求 |
| `assistant/message` | 模型文本或推理 |
| `tool/call` / `tool/result` | 工具调用与结果 |
| `request/header` / `request/context` | 该步使用的供应商、模型与上下文窗口 |

常见三种断点：

- 只有 `turn/start`，没有 `step/start`：卡在回合启动前的上下文装配。
- 停在 `step/start`：模型请求没有返回（网络或服务端慢），对应插件日志停在 `turn ...: followup`。
- 有 `assistant/message` 但没有插件日志 `sending the reply`：模型没产出文本。

## 工作区记账

`<home>\storages\workspace.json` 决定会话出现在哪个分组：

- `tables.workspaces.<id>.sessionIds`：工作区成员，按存储头的 `cwd` 校验。
- `global.archivedSessionIds`：被删除会话的 id，宿主用它把行从侧栏隐藏。

宿主的 cwd 索引是**进程级缓存**：一行被剪掉后，同进程内不会自动回来，只有新进程启动、从存储头重建索引时才恢复。`regroupStoredSessions()` 正是在插件启动、`sessionPersistence` 与 `workspaceRegistry` 就绪后跑一次。

## 为什么不回复：会话生命周期不变量

适配器给每个会话一个确定性 id：

```text
onebot:<self_id>:onebot-v11:<group|private>:<group_id>:<临时会话目标>:<对端 id>
```

同一段聊天删了再建，id 不变。由此产生几条必须记住的语义：

1. **删除 = 归档 + 删日志**：`archiveSession(id, { stopActivity: true })` 把 id 放进 `archivedSessionIds`，`dropStoredSession` 删掉存储目录。删除不改变 id，也不清工作区里的记账槽位。
2. **归档门**：宿主的「已归档」判定先于模型步骤。用同一个 id 重建会话前必须 `unarchiveSession(id)`，否则 `create` 不生效。
3. **重建必须先 detach 再 attach**：宿主对「已记账」的 id 会跳过 cwd 校验，随后按 canonical cwd 把槽位剪掉，行就落入未分组。`attachSessionToWorkspace(..., { recreated: true })` 先 detach 就是为了这件事。
4. **进程内状态是缓存**：`sessions`、`sessionPromises`、cwd 索引都只在本进程有效。重启能修好「删了不回复」和「落进未分组」，但那是绕过问题，不是修复。
5. **已删除会话的 id 会在下次启动时从 `archivedSessionIds` 清掉**（因为存储已不存在），所以「重启后正常」不代表归档逻辑正确。

观察到「删了之后第一条消息无反应」时，按顺序核对：`archivedSessionIds` 里是否仍有该 id、`sessionIds` 里是否仍留着槽位、`sessions` 目录下有没有确定性 id 的日志、插件日志 `open` 停在哪一步。

## OneBot 侧

SnowLuma 的运行日志：

```text
D:\robot\SnowLuma-v2.4.0-win-x64\logs\snowluma-<yyyy-MM-dd>.log
```

关注两种行：

- `[Event] 私聊 [昵称(QQ)]: ID:<message_id> <正文>`：消息确实从 QQ 侧送到 OneBot 实现。
- `[Bridge.Action] send_private_msg` 紧跟 `[OneBot] ... 发送：...`：回复已经发出。

`[Hook] receive path stale: ... silentFor=105015ms` 是**空闲告警**：它表示「距最后一次收到消息已满 105 秒」，不是丢消息。行里的 `lastRecvAt` 恰恰是该消息的到达时刻。判断丢失只看 `[Event]` 与插件 `ingress` 两边对得上。

## 触发一条测试消息

SnowLuma 同时开了 OneBot v11 HTTP 服务（`networks.httpServers`，默认 `http://127.0.0.1:3000/`），可直接调用任意 OneBot action，不需要经过 QQ 客户端。

令牌与端口的位置：

```text
D:\robot\SnowLuma-v2.4.0-win-x64\config\onebot_<self_id>.json
  networks.httpServers[0].host / port / path / accessToken
  networks.wsClients[0].url + accessToken   # DSH 侧反向 WebSocket 的连接参数
```

调用方式（令牌从配置文件读取，不要写进命令行或提交到仓库）：

```powershell
$c = Get-Content "D:\robot\SnowLuma-v2.4.0-win-x64\config\onebot_2670210348.json" -Raw | ConvertFrom-Json
$ep = $c.networks.httpServers[0]
$base = "http://" + $ep.host + ":" + $ep.port + $ep.path

# 连通性：返回机器人自己的账号
Invoke-RestMethod -Method Post -Uri ($base + "get_login_info") -Headers @{ Authorization = "Bearer " + $ep.accessToken }

# 发一条测试私聊（会真的出现在 QQ 对话框里）
Invoke-RestMethod -Method Post -Uri ($base + "send_private_msg") `
  -Headers @{ Authorization = "Bearer " + $ep.accessToken } `
  -ContentType "application/json" `
  -Body (@{ user_id = 444066154; message = @(@{ type = "text"; data = @{ text = "诊断测试" } }) } | ConvertTo-Json -Depth 5)
```

用 `send_private_msg` 触发一轮真实回合，是验证「删会话后能否重建并回复」最快的方式；它和用户手动发消息走同一条入站链路。
