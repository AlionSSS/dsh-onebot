# 故障排查

面向「消息发出去了但机器人没回复」「会话落进了未分组」「归档后没有切到新会话」这类运行期问题。按下面顺序看：插件日志 → 会话事件流 → 工作区记账 → OneBot 侧日志。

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
| `open <session id>: listing the stored conversations` / `stored=<bool>` | 开始解析该聊天续哪个会话（跳过已归档会话）；`stored=true` 走 resume，`false` 在规范 id 或下一个 `~n` 派生 id 上 create |
| `open <session id>: adopted the live agent of the stored conversation` / `a live agent owns <id>; opening a fresh id if needed` | 借用宿主已打开的同 id Agent 前，先确认存储仍拥有该未归档会话 |
| `open <session id>: resuming <id>` / `creating <id>` / `resumed` / `created` | 打开存储日志。停在 `creating` 而没有 `created`，就是 `agents.create` 失败 |
| `open <session id>: creating fresh session <id>` / `<id> is already taken; trying the next id` | 打开失败后顺延下一个 `~n` 派生 id 创建新会话 |
| `open <session id>: attaching to the workspace (recreated=<bool>)` / `attached=<bool>` | 新建或恢复后归组，`attached=false` 表示 cwd 没对上 |
| `startup: <N> stored conversation(s), <M> workspace member(s)` | 启动自愈的输入规模。M 是宿主索引到的成员数，没有日志的槽位已被过滤在外 |
| `startup: dropped <N> deleted row(s) from the workspace` | 启动时对「有槽位、无存储」的 OneBot 行做归档隐藏（例如停机后手动删过日志目录） |
| `control <session id>: archived the session` | 通过 `/new` 或设置页执行原生归档，隐藏旧行并让下一条消息切到新派生 id |
| `turn <chat>: followup` / `agent idle` / `sending the reply` | 一个回合的三个阶段。停在 `followup` 之后的第一个缺口，就是断点 |
| `turn <chat>: the host blocked the turn before its first model step ...` | 宿主在模型请求前就拒绝了本回合（会话被归档、或父会话被取消）。它会和「模型没输出」一样没有文本，但重发消息不会好
| `turn <chat>: no assistant text, nothing to send` | 回合结束但没有模型文本。配合事件流看是模型没输出，还是 Agent 已停泊 |
| `queued behind an unfinished turn: <session id>` | 上一条消息的回合还没结束，本条在排队 |
| `message handling failed at <session id>: <stack>` | 队列任务抛出异常，附完整堆栈 |
| `resume/create failed for <id>: <error>; opening a fresh conversation` | 原会话打开失败后顺延 `~n` 派生 id 创建新会话 |
| `could not drop the deleted row <id> from the workspace: <error>` | 启动清理孤儿槽位时宿主拒绝归档或摘除；该槽位已无日志，不会再渲染 |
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
| `turn/end` 的 `reason` | 回合结束原因。`blocked` 表示宿主在首个模型步骤前就拒绝了本回合（归档门），整个回合没有任何模型请求 |
| `agent/inbox/spliced` | 队列消息的进入与认领。`removedCount` 表示本轮取走了哪些消息；被拒绝的回合会把它丢弃 |
| `assistant/message` | 模型文本或推理 |
| `tool/call` / `tool/result` | 工具调用与结果 |
| `request/header` / `request/context` | 该步使用的供应商、模型与上下文窗口 |

常见四种断点：

- 只有 `turn/start`，没有 `step/start`，随后 `turn/end`：回合在模型请求前被拒。`reason.kind=blocked` 就是归档门（该会话 id 在 `global.archivedSessionIds` 里，常见于归档竞态或被外部操作归档），插件日志应有 `the host blocked the turn before its first model step`。正常情况下适配器会在下一条消息到来时由 `getOrCreateSession` 检测到归档并切到新 `~n` 会话；若停留在已归档会话上，可检查是否仍由界面持有该会话。
- 只有 `turn/start`，没有 `step/start` 也没有 `turn/end`：卡在回合启动前的上下文装配。
- 停在 `step/start`：模型请求没有返回（网络或服务端慢），对应插件日志停在 `turn ...: followup`。
- 有 `assistant/message` 但没有插件日志 `sending the reply`：模型没产出文本。

## 工作区记账

`<home>\storages\workspace.json` 决定会话出现在哪个分组：

- `tables.workspaces.<id>.sessionIds`：工作区成员，按存储头的 `cwd` 校验。
- `global.archivedSessionIds`：已归档会话的 id（来自 `/new`、设置页归档或 DSH 侧栏），宿主用它把行从侧栏隐藏。

记账槽位与存储日志是两套东西，排查时要分开看：

- **有槽位、无存储**：渲染时会被存储过滤掉，但条目留在文件里；`sessionIds` 的 getter 往往也不再返回它，插件无从 detach，只能靠归档标记隐藏（常见于停机后手动删过日志目录）。
- **有存储、无槽位**：会话掉进「未分组」，由 `attachMissingSessions` 在启动时补回。
- **有槽位、有存储但 cwd 对不上**：宿主在写入时会把不匹配的槽位剪掉。

宿主的 cwd 索引是**进程级缓存**：一行被剪掉后，同进程内不会自动回来，只有新进程启动、从存储头重建索引时才恢复。`regroupStoredSessions()` 正是在插件启动、`sessionPersistence` 与 `workspaceRegistry` 就绪后跑一次，顺序是「先隐藏孤儿行（`detachOrphanedSessions`），再补回缺失成员（`attachMissingSessions`）」。

## 清理空白会话

宿主会在 `onebot` 目录下生成没有消息的 `session-<uuid>` 空白会话（cwd 指向 OneBot 工作区，因此被归进分组，界面显示「未命名」）。它们与适配器创建的确定性 id 会话无关，可以关闭宿主后直接删除：

```powershell
& "$env:LOCALAPPDATA\isla-memory\stop-gray.cmd"
$base = "$env:LOCALAPPDATA\isla-memory\m6-live\sessions\--C-Users-alion-AppData-Local-isla-memory-m6-live-onebot--"
Get-ChildItem -LiteralPath $base -Directory -Filter "session-*" | Remove-Item -Recurse -Force
& "$env:LOCALAPPDATA\isla-memory\start-gray.cmd"
```

确定性 id 的目录名以 `onebot~003A` 开头，不会被这个过滤命中；删除前可先确认目标目录里只有 4–5 条 header 级事件、没有 `turn/start`。`workspace.json` 里对应的槽位不用手工改：宿主启动时按存储重建索引，没有日志的条目不会渲染。

## 为什么不回复：会话生命周期不变量

适配器给每个聊天一个确定性基础 id：

```text
onebot:<self_id>:onebot-v11:<group|private>:<group_id>:<临时会话目标>:<对端 id>
```

插件侧只支持查看与归档（`/new` 或设置页归档），不再删除历史日志或原地重置同 id 会话。由此产生几条需要记住的语义：

1. **归档只收起旧会话，下一条消息顺延 `~n`**：`archiveSession` 会释放内存缓存、调用 `archiveSessionFromSidebar` 停止该会话的活跃回合并将其隐藏，历史事件流保持只读留存。之后 `resolveStoredConversation` 会过滤掉 `archivedSessionIds`，并在已有同聊天 id 的最大后缀上 `+1` 开出 `${key}~n`（不再清除旧 id 的归档标记）。
2. **借用宿主已有 Agent 前先看存储**：`agents.get(id)` 命中不代表存储仍在。只有存储仍拥有该未归档 id 时才会 adopted；否则记录 `a live agent owns <id>; opening a fresh id if needed` 并走后续新建逻辑。
3. **id 被残留 Agent 或打开失败占住时改用派生 id**：若 `resume` / `create` 失败（如旧 Agent 尚未释放），适配器按 `${key}~n` 顺延最多尝试 5 个候选；解析聊天归属时剥离 `~n`，因此设置页与标题仍对应同一聊天，后续消息会继续 resume 这个派生会话。
4. **新建或顺延归组时先 detach 再 attach**：传入 `recreated=true` 时，`attachSessionToWorkspace` 会先尝试 `detachSession` 再 `attachSession`，确保宿主重新按存储头 `cwd` 校验，避免会话落入「未分组」。
5. **进程内缓存与归档切换**：`sessions`、`sessionPromises`、cwd 索引只在本进程有效。如果当前缓存的会话已被归档（包括在 DSH 侧栏直接归档），`getOrCreateSession` 会在下一条消息到来时丢弃该缓存并切到新的 `~n` 会话。

观察到「归档或 `/new` 后没有回复」时，按顺序核对：插件日志 `open` 停在哪一步、`resume/create failed` 给出的原因、是否出现 `a live agent owns <id>`、以及会话事件流里有没有 `turn/end blocked`。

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

SnowLuma 同时开了 OneBot v11 HTTP 服务（`networks.httpServers`），可直接调用任意 OneBot action，不需要经过 QQ 客户端。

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

# 发一条测试群聊：@ 机器人并说话（groupMentionOnly 开着时，不 @ 不会触发回合）
Invoke-RestMethod -Method Post -Uri ($base + "send_group_msg") `
  -Headers @{ Authorization = "Bearer " + $ep.accessToken } `
  -ContentType "application/json" `
  -Body (@{ group_id = 960524757; message = @(@{ type = "at"; data = @{ qq = "2670210348" } }, @{ type = "text"; data = @{ text = " 诊断测试" } }) } | ConvertTo-Json -Depth 5)
```

用 `send_private_msg` 或 `send_group_msg` 触发一轮真实回合，是验证「归档 `/new` 后能否顺延切到新会话并回复」最快的方式；它和用户手动发消息走同一条入站链路。群聊要带 `at` 段：群消息默认只在被 @、被回复或命中关键词时才进入回合，否则只会被记进上下文而不回复。

## 工具在聊天里出现

配置页没勾选的宿主工具却出现在会话里，按顺序看：

1. `runtime-*.err.log` 里有没有 `tool restriction unavailable: <error>`。`tools.restrict()` 只接受宿主的全局工具名：空过滤器、宿主已不注册的名字、scope-local 名字都会让它抛错，抛错即整张遮罩失效，全部宿主工具暴露。
2. 该会话是不是在 DSH 界面里开着。同一个 id 只有一个 Agent，界面开着时适配器借用（adopted）它；借用路径同样要施加遮罩，否则模型能看见界面会话的全部工具。
3. 遮罩只在 Agent 的第一个回合前应用一次，配置改动对已运行的会话不追溯，需要新会话或重启宿主。

`approval/policy` 与遮罩是两层：遮罩决定模型能看见哪些工具，审批策略决定调用时是否要人工确认。聊天侧没人点确认，`ask` 会让该回合一直等待，因此给 OneBot 会话选 preset 时要考虑这一点。
