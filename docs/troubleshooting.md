# 故障排查

面向「消息发出去了但机器人没回复」「会话落进了未分组」「删掉的会话又出现在列表里」这类运行期问题。按下面顺序看：插件日志 → 会话事件流 → 工作区记账 → OneBot 侧日志。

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
| `open <session id>: listing the stored conversations` / `stored=<bool>` | 开始解析该聊天续哪个会话；`stored=true` 走 resume，`false` 走 create。`stored=false as <id>` 表示沿用此前重建出的派生 id |
| `open <session id>: archive mark cleared` / `no stored conversation, the archive mark is lifted once created` | 归档标记只在存储里仍有该会话时于打开前清除；已删除的会话先保留标记，避免空槽位重新出现，等 create 成功后再清（见下一行） |
| `open <session id>: archive mark lifted for the new conversation` | 新建日志后清掉残留的归档标记。宿主对已归档 id 会在首个模型步骤前直接拒绝，标记不清就会一直沉默 |
| `open <session id>: adopted the live agent of the stored conversation` / `a live agent outlived its deleted session; opening a new one` | 借用宿主已打开的同 id Agent 前，先确认存储仍拥有该会话 |
| `open <session id>: resuming` / `creating` / `resumed` / `created` | 打开存储日志。停在 `creating` 而没有 `created`，就是 `agents.create` 失败 |
| `open <session id>: recreating as <id>` / `<id> is still taken; trying the next rebuilt id` | 打开失败后的就地重建，必要时换 `~n` 派生 id |
| `open <session id>: attaching to the workspace (recreated=<bool>)` / `attached=<bool>` | 重建后重新归组，`attached=false` 表示 cwd 没对上 |
| `startup: <N> stored conversation(s), <M> workspace member(s)` | 启动自愈的输入规模。M 是宿主索引到的成员数，没有日志的槽位已被过滤在外 |
| `startup: dropped <N> deleted row(s) from the workspace` | 启动时对「有槽位、无存储」的 OneBot 行做归档隐藏；只有索引仍返回该行时才会命中 |
| `startup: lifted <N> stale archive mark(s)` | 启动时清掉「有存储、却仍带归档标记」的会话。这类标记是删除后重建遗留的，留着会让该会话永远被宿主的归档门拒绝 |
| `control <session id>: dropped the deleted row from the workspace` | 删除会话后摘掉其工作区槽位 |
| `failed to recreate the empty session <id> after reset: <error>` / `control <id>: hid the row left without a stored log` | 重置删掉日志后没能重建同 id 的空会话（宿主网页端仍开着该会话时会持有写租约），于是把失去存储的旧行归档隐藏，下一条消息在规范 id 上开新会话 |
| `turn <chat>: followup` / `agent idle` / `sending the reply` | 一个回合的三个阶段。停在 `followup` 之后的第一个缺口，就是断点 |
| `turn <chat>: the host blocked the turn before its first model step ...` | 宿主在模型请求前就拒绝了本回合（会话被归档、或父会话被取消）。它会和「模型没输出」一样没有文本，但重发消息不会好
| `turn <chat>: no assistant text, nothing to send` | 回合结束但没有模型文本。配合事件流看是模型没输出，还是 Agent 已停泊 |
| `queued behind an unfinished turn: <session id>` | 上一条消息的回合还没结束，本条在排队 |
| `message handling failed at <session id>: <stack>` | 队列任务抛出异常，附完整堆栈 |
| `resume/create failed for <id>: <error>; rebuilding the conversation` | 打开失败后已就地重建 |
| `failed to restore the session in the workspace: <error>` | 宿主拒绝清除归档标记 |
| `failed to drop the deleted session from the workspace: <error>` | 宿主拒绝摘除槽位；该槽位已无日志，不会再渲染 |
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

- 只有 `turn/start`，没有 `step/start`，随后 `turn/end`：回合在模型请求前被拒。`reason.kind=blocked` 就是归档门（该会话 id 在 `global.archivedSessionIds` 里），插件日志应有 `the host blocked the turn before its first model step`。重发消息无效，必须清掉归档标记：重启后启动自愈会清，或手动移除该 id。
- 只有 `turn/start`，没有 `step/start` 也没有 `turn/end`：卡在回合启动前的上下文装配。
- 停在 `step/start`：模型请求没有返回（网络或服务端慢），对应插件日志停在 `turn ...: followup`。
- 有 `assistant/message` 但没有插件日志 `sending the reply`：模型没产出文本。

## 工作区记账

`<home>\storages\workspace.json` 决定会话出现在哪个分组：

- `tables.workspaces.<id>.sessionIds`：工作区成员，按存储头的 `cwd` 校验。
- `global.archivedSessionIds`：被删除会话的 id，宿主用它把行从侧栏隐藏。

记账槽位与存储日志是两套东西，排查时要分开看：

- **有槽位、无存储**：渲染时会被存储过滤掉，但条目留在文件里；`sessionIds` 的 getter 往往也不再返回它，插件无从 detach，只能靠归档标记隐藏。
- **有存储、无槽位**：会话掉进「未分组」，由 `attachMissingSessions` 在启动时补回。
- **有槽位、有存储但 cwd 对不上**：宿主会剪掉槽位，见下一节的重建规则。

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

适配器给每个会话一个确定性 id：

```text
onebot:<self_id>:onebot-v11:<group|private>:<group_id>:<临时会话目标>:<对端 id>
```

同一段聊天删了再建，默认沿用这个 id。由此产生几条必须记住的语义：

1. **删除 = 归档 + 删日志 + 摘槽位**：`archiveSession(id, { stopActivity: true })` 把 id 放进 `archivedSessionIds`，`dropStoredSession` 删掉存储目录，随后尽力 `detachSession(id)` 摘掉记账槽位。宿主不提供 detach 时槽位会留下，但没有日志的空槽位不会被渲染。
2. **归档标记必须与日志同生共死**：宿主对已归档 id 会在 `agent/pre-step` 阶段直接拒绝，回合以 `turn/end blocked` 结束，模型一次都不会被调用——症状就是「消息收到了却不回复」，而且会话里只有头部事件、看不到任何消息。所以三处必须配合：
   - 打开已存在的会话之前先 `unarchiveSession(id)`；
   - 删除后保留标记，等 `create` 成功、日志重新存在时再清（此时槽位指向的正是这条新会话，不会变成空行）；
   - 启动时把「有存储、却仍带归档标记」的会话统一清一次（`startup: lifted <N> stale archive mark(s)`）。

   任何一处漏掉，那段聊天都会永久沉默，而且重发消息、重置会话都不管用。
3. **借用宿主已有 Agent 前先看存储**：`agents.get(id)` 命中不代表会话还在。删除只删存储，Agent 可能仍注册且已停泊，`followup` 会立即返回、不进入任何回合，表现为「消息收到了却不回复」。只有存储仍拥有该 id 时才 adopted。
4. **id 被残留 Agent 占住时改用派生 id**：`create` 会以 `already exists` 失败。此时按 `key~1`、`key~2`… 重建（连同原 id 最多尝试 5 个候选）；解析会话 id 时剥离 `~n`，所以配置页与标题仍是同一个聊天，后续消息会 resume 那个派生会话，不会每轮分裂。
5. **重建必须先 detach 再 attach**：宿主对「已记账」的 id 会跳过 cwd 校验，随后按 canonical cwd 把槽位剪掉，行就落入未分组。`attachSessionToWorkspace(..., { recreated: true })` 先 detach 就是为了这件事。
6. **进程内状态是缓存，但重启不再是修复手段**：`sessions`、`sessionPromises`、cwd 索引都只在本进程有效；重建、派生 id 与启动清理都在进程内完成，重启只是恰好也清掉了残留 Agent。
7. **重置 = 删日志 + 重建同 id 的空会话**：重建要拿到该 id 的写租约；宿主网页端还开着这个会话时，适配器只是借用它的 Agent，Agent 不会随重置销毁、租约也不释放，重建因此失败。插件此时改为归档隐藏这个已无存储的旧行（必要时摘掉槽位），下一条消息在规范 id 上开一个全新会话，侧栏不会再出现同一聊天两行。

观察到「删了之后第一条消息无反应」时，按顺序核对：插件日志 `open` 停在哪一步、`resume/create failed` 给出的原因、是否出现 `a live agent outlived its deleted session`、`sessionIds` 里是否还留着没有日志的槽位；再看会话事件流有没有 `turn/end blocked`。最后一条命中，就是归档标记没清，重启一次即可由启动自愈修复。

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

用 `send_private_msg` 或 `send_group_msg` 触发一轮真实回合，是验证「删会话后能否重建并回复」最快的方式；它和用户手动发消息走同一条入站链路。群聊要带 `at` 段：群消息默认只在被 @、被回复或命中关键词时才进入回合，否则只会被记进上下文而不回复。

## 工具在聊天里出现

配置页没勾选的宿主工具却出现在会话里，按顺序看：

1. `runtime-*.err.log` 里有没有 `tool restriction unavailable: <error>`。`tools.restrict()` 只接受宿主的全局工具名：空过滤器、宿主已不注册的名字、scope-local 名字都会让它抛错，抛错即整张遮罩失效，全部宿主工具暴露。
2. 该会话是不是在 DSH 界面里开着。同一个 id 只有一个 Agent，界面开着时适配器借用（adopted）它；借用路径同样要施加遮罩，否则模型能看见界面会话的全部工具。
3. 遮罩只在 Agent 的第一个回合前应用一次，配置改动对已运行的会话不追溯，需要新会话或重启宿主。

`approval/policy` 与遮罩是两层：遮罩决定模型能看见哪些工具，审批策略决定调用时是否要人工确认。聊天侧没人点确认，`ask` 会让该回合一直等待，因此给 OneBot 会话选 preset 时要考虑这一点。
