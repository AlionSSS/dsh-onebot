<h1 align="center">dsh-onebot</h1>

<p align="center">DeepSeek Harness 的 OneBot v11 适配器，支持正向与反向 WebSocket</p>

把 QQ（或任何兼容 OneBot v11 的实现）的群聊、私聊接入 DSH Agent。适配器只负责传输、鉴权、回复控制与消息投递，回复格式由 DSH 与宿主插件决定。

## 特性

- **两种传输**：默认连接正向 WebSocket，也可监听反向 WebSocket；内置重连与心跳超时。
- **群聊即会话**：一个群共用一份上下文，消息带发言人标识；未被叫到的群消息可作为前文带入下一轮。
- **回复可控**：支持引用回复、分段发送、人格提示词、群关键词唤醒与命令前缀。
- **模型分流**：可为单个机器人固定 DSH 供应商与模型，留空则跟随 DSH 默认。
- **图片处理**：入站图片做 SSRF 防护，保存为 durable ref，并生成可直接打开的本地副本。
- **回复控制**：私聊/群开关、用户与群黑白名单、@ 与引用唤醒。
- **设置面板**：连接状态、分组配置、模型下拉与会话管理都在侧边栏的「OneBot」面板中完成。
- **可扩展**：提供统一的 `onebotPipeline`（Cordis `Service`），支持入站/出站 Pipeline、控制面命令、只读观测与会话级上下文注入。

## 安装

要求 DSH `^0.2.1-rc.2`（开发与验证基于该版本）。

### 方式一：插件管理（推荐）

在 DSH 的「插件管理」中点击「添加插件」，输入本项目的仓库地址：

```text
https://github.com/AlionSSS/dsh-onebot
```

按提示完成安装，然后点侧边栏的「OneBot」继续配置。

### 方式二：命令行

```bash
dsh plugin --profile web add dsh-onebot
```

桌面版把 `--profile web` 换成 `--profile desktop`。如本地包源中的短名 `dsh-onebot` 指向上游旧版本，请优先使用方式一通过本仓库地址安装。

## 快速开始

安装并启用插件后，直接点侧边栏的「OneBot」打开面板，在页面里完成配置，不需要手工编辑配置文件：

1. 在「连接」组选择连接模式。正向 WebSocket 填写 OneBot 实现的 WebSocket 地址（默认 `ws://127.0.0.1:3001`），需要鉴权时填写出站令牌；反向 WebSocket 则填写监听地址、端口与路径。
2. 保存后，顶部状态会显示「已连接」，并列出机器人账号、活跃会话与插件版本。
3. 继续在「机器人设置 / 工具 / 回复行为 / 回复控制 / 高级」中按需调整，其余字段见[配置参考](docs/configuration.md)。

![DSH 侧边栏中的 OneBot 面板](docs/images/onebot-settings.png)

## 文档

| 文档                                      | 内容                                                                                     |
| ----------------------------------------- | ---------------------------------------------------------------------------------------- |
| [配置参考](docs/configuration.md)         | 传输模式、全部配置项、配置示例、生效时机与设置页                                         |
| [消息处理](docs/messaging.md)             | 触发与回复控制、会话模型、群聊上下文、引用与发送者提醒、回复与分段、图片、会话命令       |
| [Pipeline 架构](docs/pipeline.md)         | 双向 Pipeline 架构、端到端数据流拓扑、控制面与对话面隔离、三层 Prompt 语义与异常策略     |
| [扩展接口与插件开发](docs/extensions.md)  | 依赖 `dsh-onebot` 的插件开发指南：通道选型、零依赖接入、热更新模式、API 契约与测试范式   |
| [借用界面会话](docs/adopted-sessions.md)  | 界面已打开同一会话时的 adopted 路径：谁决定提示词、丢提示词的成因与修复、验证与边界      |
| [故障排查](docs/troubleshooting.md)       | 运行期日志、会话事件流、工作区记账、会话 id 复用与重建、OneBot HTTP 测试消息             |

## 开发

```powershell
npm install
npm run lint
npm run build
npm test
```

`npm test` 会在构建后使用真实 DSH Loader、SettingsForms、本地 HTTP 与模拟 OneBot WebSocket，验证 `onebotPipeline` 双向调度与热重载生命周期、配置保存、连接切换、已有会话恢复/回复，以及控制面命令与观察者回执交接。Agent 和持久化服务使用隔离测试替身，不请求真实模型。

## 来源与维护说明

本项目最初 fork 自 [Hoshino-Yumetsuki/dsh-onebot](https://github.com/Hoshino-Yumetsuki/dsh-onebot)，自提交 [`12c05b3`](https://github.com/Hoshino-Yumetsuki/dsh-onebot/commit/12c05b36a4642645b52ae6ac721fcb9dfa2577ae)（v1.4.0，2026-10-21）起分叉并由本仓库独立维护。

由于上游仓库已长时间停止维护，且当前版本在会话管理、消息处理、扩展接口与设置面板上已有较多新增功能与结构调整，本仓库后续会独立维护；问题反馈与后续更新均以 [AlionSSS/dsh-onebot](https://github.com/AlionSSS/dsh-onebot) 为准。

## 许可证

[MPL-2.0](LICENSE)（延续原仓库许可证）
