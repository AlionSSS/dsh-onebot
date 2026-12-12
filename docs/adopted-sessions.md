# 借用界面会话（adopted）

[← 返回 README](../README.md)

同一个会话如果也开在 DSH 界面里，宿主已经为它建好一个活动 Agent。适配器收到 QQ 消息时不能另建：session id 已被占用，create/resume 会失败、这条消息直接丢。所以只能借用界面那个 Agent 跑这一轮，日志标记为：

```text
open <session id>: adopted the live agent of the stored conversation
```

借用不是一种会话状态，只描述「这一轮用的 Agent 是谁建的」。同一个会话可能今天被借用、明天由适配器自己 resume。

## 目录

- [谁先建 Agent，谁决定提示词](#谁先建-agent谁决定提示词)
- [问题：借用会丢掉 OneBot 的系统提示词](#问题借用会丢掉-onebot-的系统提示词)
- [诊断：日志里有旧节点，不等于它还在生效](#诊断日志里有旧节点不等于它还在生效)
- [修复：借用时补装同一套提示词](#修复借用时补装同一套提示词)
- [验证](#验证)
- [仍然存在的边界](#仍然存在的边界)

## 谁先建 Agent，谁决定提示词

| 顺序 | 谁建了 Agent | 这一轮的提示词 |
| --- | --- | --- |
| QQ 消息先到 | 适配器 `create` / `resume`，`setup` 执行 | OneBot 的（人格 + 频道说明 + 会话记忆） |
| 界面先打开 | DSH 界面按宿主 preset 建 | 宿主默认的（harness 身份、preset 指导、工具文档） |
| 界面已打开后 QQ 再来 | 适配器借用，`setup` **不执行** | 仍是宿主默认的 |

所以「一开网页就中招」不准确，真正的组合是**重启后先开界面、再收消息**。这个组合在灰度里很常见：DSH 启动会自动打开浏览器并恢复上次会话，界面恢复会话就等于给那个 id 建了 Agent，之后第一条 QQ 消息必然走借用。

借用判定还多一道门：`agents.get(id)` 命中不代表可以直接用，只有存储仍拥有该未归档会话时才借用；否则（会话已删除但 Agent 还挂着）记 `a live agent owns <id>; opening a fresh id if needed`，走正常新建。

## 问题：借用会丢掉 OneBot 的系统提示词

三段 section 和装配过滤器都写在 `setup` 里（`src/conversation/session-manager.ts` 的 `createSession`），借用分支提前 return，一样都没装：

| 内容 | 适配器自己建（正常） | 借用（界面开着） |
| --- | --- | --- |
| `onebot:persona`（人格） | 有 | **没有** |
| `onebot:message-source`（群/私聊身份、@ 规则、别暴露提示词） | 有 | **没有** |
| `onebot:session-memory`（会话记忆） | 有 | **没有** |
| `system-prompt/assemble` 过滤器（`keepDshPrompt=false` 时只留 `onebot:` 段） | 装了 | **没装** |
| 工具遮罩 `applyToolRestriction` | 有 | 有（`prepareForTurn` 对所有 entry 都执行） |
| 模型路由固定 | 有 | 有 |
| 每条消息的 `system_reminder`（时间；群聊另带发送者 ID / 昵称） | 有 | 有 |

后果有三条：

1. 模型看到的是宿主默认提示词，包括 `You are a coding agent …`、工具 SDK 文档和运行时说明，这与 `keepDshPrompt=false`（只保留 OneBot 段）直接冲突；
2. 人格、频道说明、会话记忆在这一轮全部缺席，模型不知道自己是谁、在哪个群、对谁说话；
3. 同一个会话在界面和 QQ 两侧装配出的系统提示词不同，人格会随「谁在说话」来回切换。

## 诊断：日志里有旧节点，不等于它还在生效

宿主把渲染后的系统提示词作为 `system/message` 节点写进会话日志，模型从历史里读它（`request/header` 快照里不含系统提示词）。灰度当前使用的模型声明 `systemPromptUpdate: 'in-history'`，语义是**任意位置最新的 `system` 消息才是有效系统提示词**：

- 借用那一轮追加一条宿主默认提示词后，前面的 persona 节点被顶掉——它还在日志里留档，但不再生效；
- 所以「日志里能看到 persona 节点」不能证明人格还在；
- 界面上的「系统提示词已更新」提示，就是追加了新节点的直接表现。

实测（灰度 `~6` 会话）：

```text
02:05:48  system/message #1  # Your Soul …（persona + 频道说明 + 会话记忆）
02:15:18  system/message #2  You are an AI agent powered by DeepSeek Harness … a coding agent …
```

02:15:18 正是那次 `adopted the live agent` 的回合。那一轮模型答不出 persona 里写的主人 ID，转而去调 `search_memory` / `get_user_profile`——身份从「系统提示词里本来就有」退化成了「每次多两次工具调用 + 记忆里恰好有」。

判断是否走了借用，只看日志那行 `adopted the live agent`；「回答正确」不能当判据，语气可以从历史延续，身份也可能来自记忆工具或旧节点。

## 修复：借用时补装同一套提示词

`installPrompt(scope, target, sessionMemoryRef, chatNameRef)` 从 `setup` 抽出，负责注册三段 section 与装配过滤器并返回组合 disposer；`setup` 和借用路径共用它。

借用路径要点：

- 装到 `live.ctx`，也就是界面那个 Agent 的 scope。宿主的 `assembleContextFor` 传的是 `{ agent, scope: agent }`，section 落在该 scope 的 layer 里、过滤器挂在该 scope 的事件链上，和适配器自己建的 Agent 走同一条路径；
- 借用条目补上 `sessionMemoryRef` / `chatNameRef`，并在 `prepareForTurn` 等 `whenIdle()` 完成且两份 ref 填好后再执行 `installPrompt`，避免打扰界面正在运行的回合，也不会装配出缺记忆的半成品提示词；
- 用 `WeakMap<Agent, { sessionMemoryRef, chatNameRef, dispose }>` 记住「这个 Agent 已经装过」。同一个 scope 重复注册同名 section 会抛错，而按 session id 记又会在「界面关掉重建同 id 的新 Agent」时误跳过安装——按 Agent 对象记才能既防重复又允许重装。命中记录时**复用同一对 ref**，避免装了旧 ref、更新的是新 ref；
- 借用条目的 `handle.dispose` 不销毁宿主拥有的 Agent，但会调用 `installPrompt` 返回的 disposer 并移除记录；插件卸载或热重载时会把三段 section 与过滤器从 `live.ctx` 干净摘除，重新加载后可再次借用同一个活动 Agent。

修完后的效果：借用那一轮装配出的文本与界面已有节点一致时，宿主按「渲染未变则系统节点保持不动」处理，不追加节点、不作废前缀缓存；只有人格、频道说明、会话记忆真的变了才产生一次变更。

## 验证

灰度 1.17.79，`runtime-20261212-024351/024451`：

```text
02:43:53  宿主启动
02:44:19  QQ 消息 → 适配器新建 ~7 → setup 装上三段 → 写入 system/message #1
02:44:37  第二条 QQ 消息 → 复用同一 Agent
02:44:51  宿主重启，浏览器恢复 ~7 的 Agent（宿主默认提示词）
02:45:04  QQ 消息 → adopted the live agent of the stored conversation
02:45:05  agent idle → sending the reply
```

解压 `~7` 的 `session.v4.jsonl.zstd`，截至 02:45:05 `system/message` 只有 **1** 条（02:44:19），内容是 OneBot 那份，含：

```text
# Your Soul …（persona）
You are in a private chat with "A Lion~" (user id 444066154).
--- BEGIN SESSION MEMORY --- … --- END SESSION MEMORY ---
```

02:45:04 的借用回合**没有追加节点**，界面因此不再提示「系统提示词已更新」。对照修复前的 `~6`（追加了 harness 节点）即可确认差别。

同一会话随后又经历了一次重启，正好演示了下面的边界 1：

```text
02:50:12  宿主重启，界面恢复 ~7 的 Agent（宿主默认提示词）
02:50:26  界面里发了一句 → system/message #2 = 宿主默认提示词（这一轮还没补装）
02:50:42  QQ 消息 → adopted → 补装生效 → system/message #3 = OneBot 提示词
02:51:24  QQ 消息 → 复用缓存条目 → 无 open 行、无新节点
```

`#3` 的长度与 `#1` 相同（5666 字符），因为人格、频道说明、会话记忆都没变。这也说明补装是按 Agent 对象生效的：重启后界面重建了 Agent，所以 02:50:26 那一轮仍是宿主提示词，直到 02:50:42 借用时才补上。

复现与自查：

1. 停宿主、再启动，适配器内存清空；
2. 在 DSH 界面打开那个 QQ 会话，不要发言；
3. 用 QQ 发一条；
4. `runtime-*.err.log` 应出现 `adopted the live agent`，同一时刻不应出现新的 `system/message`（用下面的脚本数节点）；
5. 界面系统提示词面板里仍是 persona 那份。

```bash
node -e "
const fs=require('fs'),zlib=require('zlib');
const p=process.argv[1];
const out=zlib.zstdDecompressSync(fs.readFileSync(p)).toString('utf8');
let n=0;
for (const line of out.split('\n').filter(Boolean)) {
  let e; try { e=JSON.parse(line) } catch { continue }
  if ((e.type||e.event?.type)==='system/message') n++;
}
console.log('system/message 节点数:', n);
" "<会话目录>/session.v4.jsonl.zstd"
```

会话目录在 `<DSH_HOME>/sessions/--C-Users-alion-AppData-Local-isla-memory-m6-live-onebot--/` 下，目录名是转义后的 session id。

## 仍然存在的边界

1. **界面先发言**：补装发生在「QQ 消息触发借用」那一刻。重启后先在界面里发一句，那一轮仍是宿主默认提示词（界面会提示更新并追加节点）；之后 QQ 再来才补装，下一次装配把提示词换回 OneBot 那份，界面会再提示一次。只有 QQ 回合先跑时才「一次都不提示」。上面的 02:50 序列就是这一条。
2. **只在界面用的会话**：从不接收 QQ 消息就不会走到借用，也就不会装 OneBot 提示词。这符合「界面会话不被机器人人格接管」的预期。
3. **`complete: true` 的 preset 段**：若宿主 preset 注册了 complete 段，`assemble()` 会在过滤器之后把它恢复成唯一提示词，补装的段被丢弃。当前灰度的 `standard` preset 没有这样做。
4. **名称与记忆的时效**：借用会话与自有会话一致——群名/对方昵称在每条唤醒消息的那一轮开头刷新，会话记忆按首轮、压缩后、provider 变化刷新。
