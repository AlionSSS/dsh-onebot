# AGENTS Guidelines — dsh-onebot

DeepSeek Harness 的 OneBot v11 适配器，把 QQ（或任何兼容 OneBot v11 的实现）的群聊、私聊接入 DSH Agent；同时提供浏览器设置页。适配器只负责传输、鉴权、访问控制与消息投递，回复格式由 DSH 与宿主插件决定。

## Project Architecture

- 运行环境：Node.js ESM | TypeScript ^5.9 | React 19（仅浏览器 bundle）| Cordis 插件
- 依赖版本：宿主 DSH `^0.2.1-rc.2`；`@deepseek-ai/schemastery` 做配置 schema；`ws` 承载 WebSocket；`undici` 抓取图片
- 构建：rolldown 三份产物 —— `lib/index.js`（Host/Node 半）、`lib/client.js`（浏览器设置页、JSX classic runtime）、`lib/index.d.ts`
- 两个入口：`src/index.ts`（`name` / `inject` / `apply`，并作为唯一公开 barrel）、`src/client.tsx`（设置页注册）
- 传输：正向 WebSocket（连接 OneBot 实现）与反向 WebSocket（监听 OneBot 实现），均带重连与心跳超时
- 配置：`src/config/fields.ts` 的 `FIELD_SPECS` 是唯一登记表，`OneBotConfig`、schemastery `Config`、设置页字段行全部由它派生

## Repository Structure

```text
src/
  index.ts                 Host 入口：导出 name/inject/apply 与全部公开 API
  client.tsx               浏览器入口：注册设置页、locale 与侧边栏
  gateway.ts               /onebot/api 路由：状态、模型目录、会话列表/历史/管理
  locale.ts                设置页中英文字典（zh 为源，en 做键覆盖检查）
  conversation/            会话与消息处理
    client.ts              OneBotClient：事件接收、会话创建、入站图片、模型分流、公开管理方法
    serial-queue.ts        每个会话的串行队列
    group-context.ts       群聊未唤醒消息的内存前文（不持久化，有数量/时长/字符上限）
    reply-pipeline.ts      最终文本到发送之间：宿主钩子、草稿归一化、分段、暂停、发送回执
    session-surface.ts     用清理后的可见内容替换原始用户事件（消息 ID → 日志 seq）
    session-control.ts     reset/new 命令识别、会话存储目录、丢弃已存会话
    session-admin.ts       设置页会话列表、历史分页、会话 ID 解析
    images.ts              入站图片 SSRF 校验、下载、durable ref 与本地副本
  config/                  配置
    fields.ts              FIELD_SPECS 单一登记表，派生 OneBotConfig / 模式 / 分组
    config.ts              由 FIELD_SPECS 生成 schemastery Config
    field-schema.ts        字段比较/格式化/解析、模型路由与传输模式判定
    connection-fields.ts   连接相关字段、连接形状与是否需要重连
    model-catalog.ts       读取宿主可用模型目录
    model-selection.ts     机器人级模型选择（留空跟随 DSH 默认）
  protocol/                OneBot v11 协议
    protocol.ts            事件解析、消息分段、@/引用/关键词判定、访问控制、会话键
    transport.ts           正向/反向 WebSocket 传输、重连、心跳、动作请求
    types.ts               公开类型：配置补丁、观察者、交互、分段、状态等
  ui/                      浏览器设置页
    runtime.ts             在模块加载时绑定 React 与 UI primitives
    controller.ts          SettingsController：配置读写、状态轮询、模型目录
    page.tsx               设置页主体
    fields.tsx             单个配置字段行
    status.tsx             连接状态条
    sessions.tsx           会话管理面板
    styles.ts              内联样式表
tests/                     node --test 测试（全部从 lib/index.js 进入）
docs/                      配置参考、消息处理、扩展接口与截图
cordis.patch.yml           DSH profile 安装补丁
rolldown.config.js         三份构建产物配置
```

## Commands

| Command | Purpose |
| --- | --- |
| `npm install` | 安装依赖 |
| `npm run build` | `rimraf lib` 后用 rolldown 产出 `lib/index.js`、`lib/client.js`、`lib/index.d.ts` |
| `npm test` | 先构建，再 `node --test` 跑公开入口的集成/单元测试 |
| `npm run lint` | oxlint（typeAware + typeCheck） |
| `npm run lint-fix` | `oxlint --fix` 后运行 `oxfmt` |
| `npm run format` | `oxfmt` |
| `npm run prepack` | 发布前校验：lint + build |
