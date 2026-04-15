# opencc 持久化服务能力详细设计方案

## 文档目标

本文给出一个可落地的详细方案，把 opencc 从“以本地 CLI / TUI 为主的单进程交互工具”，扩展成“支持本地持久化 sidecar / server、前端可 attach、前端断开后任务继续运行”的架构。

目标不是复刻 opencode 的代码结构，而是：

- **尽可能复用 opencc 已有能力**
- 在现有代码结构上做最小破坏的演进
- 最终得到一套清晰、稳定、可维护的服务化架构

---

## 一、背景与设计判断

## 1.1 当前 opencc 已具备的基础

从现有代码看，opencc 已经具备以下关键基础能力：

### A. 对话执行核心是可程序化驱动的

- `opencc/src/query.ts:219` 导出 `query()` 异步生成器
- 核心执行不是只能依赖 terminal UI

### B. 已有结构化消息协议

- `opencc/src/cli/structuredIO.ts:127` 起的 `StructuredIO`
- 已支持 SDK message / control request / control response
- 已支持权限请求、hook callback、json schema 等控制流

### C. 已有远程/流式传输抽象

- `opencc/src/cli/remoteIO.ts:31`
- `opencc/src/remote/RemoteSessionManager.ts:87`
- `opencc/src/server/createDirectConnectSession.ts:18`

说明 opencc 已有：

- 会话 ID
- 流式事件
- WebSocket / SSE / 远程连接思维模型
- 远端权限请求转发

### D. 已有本地 transcript 与恢复机制

- `opencc/src/utils/sessionStorage.ts:198-257`
- `opencc/src/utils/conversationRecovery.ts:148-247`
- `opencc/src/cli/print.ts:5027-5177`

说明 opencc 已经能：

- 按 session 持久化 transcript
- resume 会话
- 恢复中断 turn
- 恢复文件状态/元数据的一部分

### E. 已有会话注册表雏形

- `opencc/src/utils/concurrentSessions.ts:18-23`
- `opencc/src/utils/concurrentSessions.ts:59-109`

说明 opencc 已考虑过：

- session kind（interactive/bg/daemon/daemon-worker）
- pid file 注册
- ps 类能力
- activity 更新

## 1.2 当前 opencc 缺失的关键层

缺的是一个**清晰的一等后端进程**，也就是：

- 明确的本地服务进程生命周期
- 明确的 Session Runtime 抽象
- 面向前端/客户端的 API 协议
- 会话/任务/连接的稳定分层

所以这次设计的核心，不是“把 query 改一下”，而是要在 query 之上补一层：

> **Persistent Service Layer**

---

## 二、设计目标

## 2.1 核心目标

实现以下能力：

1. `opencc serve` 启动一个本地持久化服务
2. 前端（CLI/TUI/IDE/桌面/Web）通过本地 API 连接该服务
3. 创建 session 后，即使前端断开，session 仍可继续执行
4. 支持重新 attach 到运行中的 session
5. 支持列出 session、查看状态、查看日志、取消任务
6. 支持权限请求、hook 回调、工具事件的跨连接流转
7. 尽量复用现有 transcript / resume / structured IO / query 逻辑

## 2.2 非目标

本阶段不追求：

- 分布式多机调度
- 多用户共享服务
- 云端托管 worker
- 与 Anthropic 内部 CCR/bridge 系统完全对齐
- 一开始就支持所有已有 remote 模式

先把**本机持久化 sidecar**做扎实。

---

## 三、总体架构

## 3.1 目标分层

建议将 opencc 演进为四层：

### Layer 1: Core Engine（复用现有）

- `query()`
- tools
- hooks
- sessionStorage
- conversationRecovery
- AppState / ToolUseContext 相关状态

### Layer 2: Session Runtime（新增）

每个 session 对应一个 runtime，负责：

- 输入队列
- 执行状态机
- 事件广播
- transcript 落盘
- 中断 / cancel
- attach / detach
- 权限请求挂起与恢复

### Layer 3: Persistent Service（新增）

单机长驻服务，负责：

- 监听本地 HTTP / WebSocket / SSE
- 管理 session registry
- 管理 runtime 生命周期
- 管理连接与鉴权
- 提供 API

### Layer 4: Clients（改造现有）

- CLI print 模式
- TUI
- IDE 扩展/桌面端
- 其他程序化调用方

客户端不再直接驱动 query，而是优先走 service。

## 3.2 推荐进程模型

### 首选模型：单个 service 进程 + 多个 session runtime（同进程）

即：

- `opencc serve` 起一个长驻进程
- 每个 session runtime 在 service 内部管理
- session 内部长任务以 async task 方式运行

优点：

- 复用现有单进程代码最容易
- transcript、state、task 管理集中
- attach/detach 简单
- 不需要先引入 supervisor/worker 复杂度

缺点：

- 某个 session 内 bug 可能影响整个 service
- 单进程内资源隔离较弱

### 后续可演进模型：service supervisor + session worker 子进程

等第一期跑通后，可将每个 session runtime 升级为独立 worker 进程：

- service 只负责 registry / routing / API
- session worker 负责 query、tool 执行

这会更接近隐藏的 daemon/worker 设计痕迹，但**不建议一期就做**。

---

## 四、目录与模块设计

建议新增如下模块，尽量不侵入现有目录：

```text
opencc/src/service/
  main.ts                      # opencc serve 入口
  server.ts                    # HTTP/SSE/WS server
  auth.ts                      # 本地鉴权
  config.ts                    # service 配置
  registry.ts                  # session registry / runtime registry
  persistence.ts               # service 级元数据持久化
  session/
    runtime.ts                 # SessionRuntime 核心
    runtimeFactory.ts          # 创建 runtime
    eventBus.ts                # session 事件广播
    inputQueue.ts              # prompt/task 输入队列
    permissionBroker.ts        # 权限请求生命周期
    snapshot.ts                # session snapshot / metadata
    stateMachine.ts            # runtime 状态机
  api/
    routes.ts                  # 路由总入口
    sessions.ts                # /sessions 相关 API
    events.ts                  # /events 或 /stream 相关 API
    tasks.ts                   # /tasks 相关 API
    permissions.ts             # 权限响应 API
    health.ts                  # /health
    models.ts                  # /models /init 可选
  protocol/
    events.ts                  # 服务端事件 schema
    requests.ts                # API request schema
    responses.ts               # API response schema
```

同时对现有模块做少量适配：

```text
opencc/src/entrypoints/cli.tsx      # 增加 serve 子命令入口
opencc/src/main.tsx                 # 客户端模式接入 service
opencc/src/cli/print.ts             # --attach / service 模式支持
opencc/src/replLauncher.ts or TUI   # TUI attach service
```

---

## 五、核心对象设计

## 5.1 ServiceProcess

职责：

- 启动监听端口
- 加载 service config
- 恢复 registry
- 管理 SessionRuntime 实例
- 提供 API

关键状态：

- `serviceId`
- `listenAddress`
- `authToken/password`
- `runtimeRegistry`
- `serviceStorePath`

## 5.2 SessionRuntime

这是整套设计最关键的新增对象。

### 职责

每个 session runtime 封装一个可持续运行的 opencc 会话：

- 接收用户 prompt / control request
- 执行 query loop
- 记录 transcript
- 产生结构化事件流
- 管理当前 turn/task 状态
- 管理 pending permission requests
- 支持 cancel / detach / attach

### 生命周期状态

建议定义：

- `created`
- `idle`
- `running`
- `waiting_permission`
- `waiting_client_input`
- `completed`
- `failed`
- `stopped`
- `archived`

注意：

- `idle`：session 存在，但当前没有运行 turn
- `running`：正在执行 query / tools
- `waiting_permission`：服务端卡在工具权限点
- `waiting_client_input`：例如 AskUserQuestion / 外部输入型工具
- `completed`：最近一次 turn 结束，不代表 session 消失
- `archived`：长期不用，runtime 已卸载，仅保留持久化记录

### 内部字段建议

- `sessionId`
- `cwd`
- `createdAt`
- `updatedAt`
- `messages`
- `appStateSnapshot`
- `toolUseContextSnapshot`
- `currentTurn`
- `pendingPermissionRequests`
- `subscribers`
- `transcriptPath`
- `metadataPath`
- `taskListState`

## 5.3 SessionRegistry

持久化 service 所有 session 元信息。

### 内容

- sessionId
- title
- cwd
- status
- lastActiveAt
- activeClientCount
- runtimeResident（是否常驻内存）
- transcriptPath
- metadataPath
- lastError

### 存储位置建议

复用现有 `~/.claude/projects/...` 体系之外，再单独增加 service 索引：

```text
~/.claude/service/
  service.json
  sessions/
    registry.json
    <sessionId>.meta.json
```

其中 transcript 仍优先复用现有 sessionStorage 路径，不重复造。

---

## 六、协议与 API 设计

## 6.1 本地协议选择

推荐：

- **HTTP + SSE + WebSocket**

理由：

- 最容易接 CLI、桌面、IDE、Web
- 容易调试
- 更贴近 opencode 的 attach/serve 模式
- 未来也能兼容 direct-connect 风格

### 用法分工

- HTTP：创建 session、发送 prompt、查状态、响应权限、取消任务
- SSE：订阅 session 事件流
- WebSocket：可选，用于双向低延迟交互；一期不是必须

### 一期建议

- **先做 HTTP + SSE**
- WebSocket 二期再补

因为 opencc 已经有 stream-json/StructuredIO，SSE 足够承载只读事件流。

## 6.2 鉴权设计

本地服务也必须鉴权，避免同机其他进程随意接入。

### 建议方案

`opencc serve` 启动时：

- 绑定 `127.0.0.1`
- 生成随机 token
- 写到仅当前用户可读的本地文件

例如：

```text
~/.claude/service/active.json
{
  "url": "http://127.0.0.1:4317",
  "token": "...",
  "pid": 12345
}
```

客户端自动读取。

### 可选增强

- 允许 `--password`
- 允许 `--port`
- 允许 `--listen 127.0.0.1`
- 默认拒绝非 loopback 地址

---

## 七、API 详细设计

以下接口建议作为 MVP。

## 7.1 service 级 API

### `GET /health`

返回：

- service 状态
- version
- pid
- uptime

### `GET /capabilities`

返回：

- protocol version
- 是否支持 SSE
- 是否支持 attach
- 是否支持 permission broker
- 是否支持 session archive

---

## 7.2 session 管理 API

### `POST /sessions`

创建一个 session。

请求：

```json
{
  "cwd": "/path/to/project",
  "name": "optional",
  "model": "optional",
  "agent": "optional",
  "permissionMode": "optional",
  "systemPrompt": "optional",
  "appendSystemPrompt": "optional",
  "resumeSessionId": "optional",
  "forkSession": false,
  "initialPrompt": "optional"
}
```

返回：

```json
{
  "sessionId": "uuid",
  "status": "idle",
  "streamUrl": "/sessions/{id}/events"
}
```

### `GET /sessions`

列出 session。

支持过滤：

- status
- cwd
- activeOnly
- limit

### `GET /sessions/{id}`

返回 session 元信息：

- title
- cwd
- status
- createdAt
- updatedAt
- currentTurnState
- lastError
- activeClientCount

### `DELETE /sessions/{id}`

语义：

- 默认是 stop + archive
- 加 `?purge=true` 才彻底删除 metadata/transcript

不建议默认硬删除。

---

## 7.3 turn / prompt API

### `POST /sessions/{id}/prompts`

向 session 提交一个用户输入 turn。

请求：

```json
{
  "content": "请帮我修复这个 bug",
  "attachments": [],
  "source": "cli|desktop|ide",
  "clientTurnId": "optional"
}
```

行为：

- 若 runtime 当前为 `idle/completed`，立即启动新 turn
- 若 `running`，进入 input queue，或返回 409（一期推荐返回 409，避免复杂排队）

返回：

```json
{
  "accepted": true,
  "turnId": "uuid",
  "status": "running"
}
```

### `POST /sessions/{id}/interrupt`

中断当前 turn。

### `POST /sessions/{id}/resume`

恢复中断 turn，或向 waiting 状态继续推进。

说明：

- 对“等待权限”状态，resume 不生效，必须提交 permission response
- 对“等待用户输入”状态，resume 也不生效，必须提交 input

---

## 7.4 事件流 API

### `GET /sessions/{id}/events`

SSE 订阅。

事件类型建议统一：

- `session.created`
- `session.updated`
- `turn.started`
- `turn.completed`
- `turn.failed`
- `message`
- `partial_message`
- `tool.started`
- `tool.completed`
- `tool.failed`
- `permission.requested`
- `permission.resolved`
- `task.updated`
- `status.changed`
- `error`

### 事件载荷建议

统一 envelope：

```json
{
  "eventId": "uuid",
  "sessionId": "uuid",
  "type": "message",
  "timestamp": 1710000000000,
  "payload": { ... }
}
```

### 是否需要 replay

建议支持：

- `Last-Event-ID`
- 或 `?sinceEventId=`

但一期可先不做精确 replay，只做：

- 新客户端 attach 后先拉 `/sessions/{id}` + transcript summary
- 再订阅实时事件

---

## 7.5 权限与人工输入 API

这是 opencc 与普通 LLM chat server 最大不同点之一。

### `GET /sessions/{id}/pending-permissions`

列出当前挂起的权限请求。

### `POST /sessions/{id}/permissions/{requestId}`

提交权限响应。

请求：

```json
{
  "behavior": "allow|deny",
  "updatedInput": {},
  "message": "optional deny reason"
}
```

这部分应尽量复用 `StructuredIO` / `RemoteSessionManager` 现有语义：

- `can_use_tool`
- `control_request`
- `control_response`

### `GET /sessions/{id}/questions`

列出当前挂起的 AskUserQuestion/交互问题。

### `POST /sessions/{id}/questions/{questionId}`

提交用户回答。

---

## 7.6 transcript / logs API

### `GET /sessions/{id}/transcript`

返回 transcript 摘要或分页结果。

### `GET /sessions/{id}/messages`

分页拉取结构化消息。

### `GET /sessions/{id}/logs`

返回面向人类的输出流或日志文本。

注意：

- transcript 是结构化 source of truth
- logs 是派生视图

---

## 八、SessionRuntime 内部执行设计

## 8.1 关键原则

**query() 不直接暴露给客户端。**

客户端只和 service 对话；service 内部由 SessionRuntime 驱动 query。

## 8.2 Runtime 启动流程

### 创建新 session

1. service 收到 `POST /sessions`
2. SessionRegistry 分配 sessionId
3. 初始化 runtime 基础状态
4. 初始化 bootstrap state / appState snapshot
5. 建立 transcript 文件与 metadata 文件
6. 若带 initialPrompt，则立即启动第一轮 turn

### resume 旧 session

1. 从现有 transcript / metadata 加载
2. 复用 `loadConversationForResume()`：`opencc/src/utils/conversationRecovery.ts`
3. 恢复 messages / turnInterruptionState / mode / agentSetting
4. 创建 runtime 并注册
5. session 进入 `idle` 或 `waiting_*`

## 8.3 Runtime 执行 turn 的方式

建议抽象为：

```ts
class SessionRuntime {
  async startTurn(input: UserTurnInput): Promise<void>
}
```

内部流程：

1. 构造 user message
2. 调用 `query()`
3. 逐条消费流式事件
4. 转换为 service event
5. 追加 transcript
6. 更新 appState / toolUseContext / task state
7. turn 结束后切回 `idle`

## 8.4 事件桥接

`query()` 产出的事件，与 service 对外事件不完全等价。

因此需要一个 adapter：

```text
query stream events -> runtime internal events -> service protocol events
```

例如：

- assistant message -> `message`
- partial assistant chunk -> `partial_message`
- tool_use start -> `tool.started`
- tool_result -> `tool.completed`
- permission prompt -> `permission.requested`

这层 adapter 是必要的，不能直接把内部 SDKMessage 裸透出。

---

## 九、对现有 opencc 能力的复用策略

## 9.1 强复用：session transcript 与 resume

### 直接复用

- `sessionStorage.ts`
- `conversationRecovery.ts`
- transcript JSONL
- `switchSession()` / `getSessionId()` 相关语义

### 为什么强复用

因为这是 opencc 最成熟、最稳定的一部分，且服务化后依然需要：

- 会话恢复
- 子代理 transcript
- metadata sidecar
- 中断恢复

### 需要做的改造

当前这套逻辑里不少状态默认来自全局 bootstrap state。服务化后要避免多个 runtime 互相污染。

因此建议：

- 第一阶段：**每个 SessionRuntime 串行执行 turn**，同一时刻只有一个 turn 在跑
- service 允许多个 session，但通过 runtime 级上下文隔离访问 bootstrap state
- 中期再逐步把更多全局状态抽离成 runtime-local state

## 9.2 中等复用：StructuredIO 协议语义

### 复用语义，不复用 transport 形态

建议保留这些语义：

- initialize
- control_request
- control_response
- pending permission request
- json schema 初始化

但服务端外部 API 不必继续暴露 raw NDJSON/stdio 格式。

原因：

- 对本地 HTTP/SSE client 来说不够友好
- 对非 SDK 客户端过于底层

### 做法

- service 内部 permission broker 可以继续沿用 StructuredIO 的 request/response 语义
- 对外暴露更高层 REST/SSE 协议

## 9.3 弱复用：RemoteIO / RemoteSessionManager

这部分不建议直接拿来当本地 sidecar 主干。

原因：

- 它是为 CCR / remote session / direct connect 设计的
- 假设了 server 在“外部”
- 假设了 token、WS、远端 permission flow 等模型

### 建议复用方式

- 复用其中的事件类型与 reconnect 思路
- 不直接把 RemoteSessionManager 当作 local sidecar 的核心

也就是：

- **抽象可借鉴**
- **实现不直接复用**

## 9.4 不复用：隐藏 daemon 分支

不建议以当前 `feature('DAEMON')` / `feature('BG_SESSIONS')` 为基础强行恢复。

原因：

- build 中默认关闭
- 当前树里缺 `src/daemon/`
- 代码不完整，风险高

正确策略是：

- 参考其命令语义
- 自己在 `src/service/` 下重新搭建明确实现

---

## 十、最关键的工程问题：全局状态隔离

这是 opencc 服务化最大的技术风险。

## 10.1 问题来源

opencc 当前大量能力依赖 `bootstrap/state.ts` 里的全局状态：

- cwd
- sessionId
- model override
- interactive flag
- promptId
- sessionProjectDir
- settings / hooks / telemetry 等

单 CLI 单 session 运行时，这没问题。

但一个 service 里如果同时运行多个 session，就会出现：

- session A 改了全局 sessionId
- session B 读取到了错误的 sessionId
- transcript、hook、tool、resume 路径互相串线

## 10.2 解决策略

### 一期方案：串行 turn + runtime 上下文切换

新增一个轻量级执行包装：

```ts
await runtimeContext.run(sessionRuntime, async () => {
  // set bootstrap globals for this runtime
  // run query / tool execution
  // flush transcript
})
```

类似：

- 进入 turn 前，把 runtime 的 sessionId/cwd/model/sessionProjectDir 切进全局
- 执行 query
- 结束后恢复外层默认值

要求：

- 同一时刻同一个 runtime 只跑一个 turn
- service 内可先限制为“并发 session 数可配置，但默认小”
- 避免在一个 query 中再并发执行另一个 session 的 query

### 二期方案：把 bootstrap/state 逐步 runtime-local 化

中期目标：

- 将 sessionId/cwd/model/sessionProjectDir 等从全局 state 中抽象到 `ExecutionContext`
- `sessionStorage` / `query` / `tools` 通过 context 获取，而不是静态全局读取

这是大工程，不建议一期完成。

### 设计结论

一期先采用：

> **Runtime Context Switching + 保守并发模型**

这能最快落地。

---

## 十一、客户端接入设计

## 11.1 CLI 新命令

建议新增：

### `opencc serve`

启动本地服务。

参数：

- `--port <n>`
- `--host 127.0.0.1`
- `--token-file <path>`
- `--daemonize`（可选，二期）

### `opencc session list`

列出 service 中的 session。

### `opencc session attach <sessionId>`

以 TUI/CLI 方式 attach。

### `opencc session logs <sessionId>`

查看日志。

### `opencc session stop <sessionId>`

停止当前 session。

### `opencc session delete <sessionId>`

归档或删除 session。

## 11.2 `--print` 模式扩展

当前 `--print` + `stream-json` 已有很强的 headless 能力：

- `opencc/src/main.tsx:978`
- `opencc/src/main.tsx:1242-1256`
- `opencc/src/cli/print.ts:5199+`

建议增加：

### `opencc -p --attach-service`

语义：

- 不直接本地执行 query
- 而是连接本地 service，创建或复用 session
- 然后把 SSE 事件重新渲染成现有 `text/json/stream-json` 输出

这样几乎所有现有程序化调用方都可以平滑迁移。

## 11.3 TUI 模式扩展

建议新增：

### `opencc attach <sessionId>`

- TUI 不再本地驱动 query
- 而是订阅事件流 + 提交用户输入
- 权限请求通过 service API 响应

### 优点

- TUI 断开后不影响 session
- 重连天然支持
- 和 opencode attach 模型对齐

---

## 十二、权限请求与“无人值守运行”设计

这是服务化后必须明确的一点。

## 12.1 权限来源

当 runtime 触发 Bash/Edit/WebFetch 等需要确认的工具时，会进入 `waiting_permission`。

此时 service 必须：

1. 生成 `permission.requested` 事件
2. 把请求挂在 runtime 上
3. 等待客户端响应

## 12.2 多客户端 attach 时谁有权响应

建议一期规则：

- 所有 attach 客户端都能看到权限请求
- **第一个成功提交的响应生效**
- 后续响应返回 409 stale request

## 12.3 脱离前端持续工作时如何处理权限

这是产品策略问题。

建议支持三种模式：

### 模式 A：阻塞等待

默认。

- 遇到权限请求时 session 挂起
- 等待任意 attach 客户端处理

### 模式 B：预授权规则

沿用现有 permission mode / allowed tools 逻辑。

- 若规则已允许，则不阻塞
- 适合 unattended session

### 模式 C：自动拒绝超时

可选。

- X 分钟无响应自动 deny

一期先做 A + B，暂不做 C。

---

## 十三、任务、子代理与后台工作的设计

## 13.1 为什么服务化后更适合做后台任务

当前 opencc 已有：

- TaskCreate / TaskUpdate
- Agent tool
- background task 语义

但这些很多还停留在当前进程内。

服务化后，session runtime 本身就是长期存活容器，更适合承载：

- agent 子任务
- 长时间 bash
- tool 轮询
- ask user / wait input

## 13.2 子代理如何落地

一期建议：

- 子代理仍留在 session runtime 内部执行
- transcript 继续复用现有 subagent transcript 机制
- 只是事件通过 service 向 attach client 广播

不建议一期把 agent 单独做成独立 service-level runtime。

## 13.3 任务状态暴露

建议对外增加：

- `GET /sessions/{id}/tasks`
- `GET /sessions/{id}/tasks/{taskId}`
- `POST /sessions/{id}/tasks/{taskId}/stop`

方便前端做“后台仍在跑”的视图。

---

## 十四、数据持久化设计

## 14.1 复用现有 transcript 路径

继续使用 `sessionStorage.ts` 现有 transcript 文件为主：

- 避免双份存储
- 避免 resume 逻辑重复
- 继续兼容已有 `--resume`

## 14.2 新增 metadata 文件

除了 transcript，建议每个 session 新增 service metadata：

```json
{
  "sessionId": "...",
  "cwd": "...",
  "title": "...",
  "status": "idle",
  "createdAt": 0,
  "updatedAt": 0,
  "lastTurnState": "completed",
  "pendingPermissionRequests": [],
  "serviceVersion": 1,
  "runtimeVersion": 1
}
```

## 14.3 session archive 策略

建议：

- 最近活跃 session 保持 runtime 常驻内存
- 超过阈值（如 15 分钟 idle）自动 unload runtime
- 仅保留 metadata + transcript
- attach 时按需 reload

这可以避免 service 长期积累过多内存。

---

## 十五、状态机设计

建议 session runtime 状态机如下：

```text
created
  -> idle
idle
  -> running            # 收到 prompt
running
  -> waiting_permission # 工具权限确认
running
  -> waiting_client_input # AskUserQuestion / 交互输入
running
  -> idle               # turn 完成
running
  -> failed             # turn 失败
waiting_permission
  -> running            # 收到 permission response
waiting_permission
  -> stopped            # 被停止
waiting_client_input
  -> running            # 收到用户回答
waiting_client_input
  -> stopped            # 被停止
failed
  -> idle               # 用户再次发 prompt
idle
  -> archived           # 长时间闲置
archived
  -> idle               # attach/reload
idle/running/waiting_*
  -> stopped            # stop session
```

这个状态机必须是显式模块，不要散落在 UI 层。

---

## 十六、兼容性与迁移策略

## 16.1 对现有用户的兼容

一期不改变默认行为：

- `opencc` 仍默认本地单进程跑
- `opencc -p` 仍默认本地 headless 跑

新增的是可选模式：

- `opencc serve`
- `opencc attach`
- `opencc --use-service` 或 `--attach-service`

## 16.2 第二阶段再考虑默认走 service

等服务稳定后，可考虑：

- 桌面/IDE 默认自动拉起 sidecar
- CLI 可配置默认 attach 本地 service

但不建议一开始就切默认路径。

---

## 十七、分阶段实施计划

## Phase 0：底层抽象准备

目标：不改变用户行为，只为服务化铺路。

### 工作项

1. 提炼 `SessionRuntime` 抽象接口
2. 把 query 执行入口封装成 runtime 可调用形式
3. 提炼 query event -> service event adapter
4. 引入 runtime context switching 封装
5. 给现有 transcript/resume 增加 service metadata 支持

### 验收

- 本地单进程路径功能不变
- 可以在测试里构造 runtime 并执行一轮 turn

## Phase 1：MVP 本地 service

目标：能跑通“服务端持续运行 + CLI attach”。

### 工作项

1. 实现 `opencc serve`
2. 实现 `/health`
3. 实现 `/sessions` 创建/查询
4. 实现 `/sessions/{id}/prompts`
5. 实现 `/sessions/{id}/events` SSE
6. 实现 pending permission request API
7. 实现 transcript + metadata 持久化
8. 实现 `opencc attach <sessionId>` 的简易客户端

### 验收

- 起 service
- 创建 session
- 发 prompt
- 客户端断开
- session 继续运行
- 重新 attach 能看到后续状态

## Phase 2：完整 CLI/TUI 接入

### 工作项

1. `--print --attach-service`
2. TUI attach
3. session list / stop / delete / logs
4. 断线重连
5. idle runtime unload/reload

### 验收

- CLI 和 TUI 都能稳定 attach
- 会话可恢复
- 权限流正确

## Phase 3：桌面/IDE sidecar 化

### 工作项

1. 本地 sidecar 自动拉起
2. 前端只连接 service
3. 权限与输入面板适配
4. 多客户端 attach

### 验收

- 前端崩溃/关闭，不影响 session
- 重新打开可继续

## Phase 4：进程级隔离（可选）

### 工作项

1. session worker 子进程化
2. service supervisor
3. worker crash 自动恢复

---

## 十八、关键接口草案

## 18.1 TypeScript 抽象建议

```ts
export interface SessionRuntime {
  readonly sessionId: string
  getStatus(): SessionRuntimeStatus
  getMetadata(): SessionMetadata
  startTurn(input: UserTurnInput): Promise<TurnHandle>
  interrupt(): Promise<void>
  stop(): Promise<void>
  attach(subscriber: RuntimeSubscriber): DetachFn
  respondPermission(requestId: string, response: PermissionResponse): Promise<void>
  answerQuestion(questionId: string, answer: UserAnswer): Promise<void>
  snapshot(): Promise<RuntimeSnapshot>
}
```

```ts
export interface RuntimeSubscriber {
  onEvent(event: SessionEvent): void
}
```

## 18.2 Service Registry 抽象

```ts
export interface RuntimeRegistry {
  createSession(input: CreateSessionInput): Promise<SessionRuntime>
  get(sessionId: string): Promise<SessionRuntime | null>
  list(filter?: SessionFilter): Promise<SessionSummary[]>
  stop(sessionId: string): Promise<void>
  archive(sessionId: string): Promise<void>
  delete(sessionId: string): Promise<void>
}
```

---

## 十九、风险与对应策略

## 风险 1：全局状态串线

### 风险

多个 session 并发运行时，sessionId/cwd 等污染。

### 对策

- 一期采用 runtime context switching
- 限制高风险并发
- 加强集成测试

## 风险 2：工具权限流在 detach 后卡死

### 风险

无人 attach 时权限请求永远不被处理。

### 对策

- runtime 显式进入 `waiting_permission`
- service 暴露 pending permissions API
- attach client 可见挂起状态
- 未来支持 timeout/auto deny

## 风险 3：现有 transcript 写路径过于依赖当前进程退出语义

### 风险

服务化后某些 flush 时机变化。

### 对策

- 明确 turn 边界 flush
- 关键事件追加写入
- runtime stop/archive 时再强制 flush

## 风险 4：TUI 适配工作量大

### 风险

当前 TUI 可能假设本地状态直读。

### 对策

- 一期先做简化 attach viewer
- 二期再做完整 TUI attach

## 风险 5：与未来隐藏 daemon 分支冲突

### 风险

之后若补回 `src/daemon`，架构重复。

### 对策

- 新方案尽量抽象清晰
- 若未来发现内部 daemon 回归，可复用 service/session registry 接口层

---

## 二十、我建议的最终落地路线

如果让我在这个仓库里真正开始实现，我会按下面顺序做：

### 第一步：打基础抽象

- 新建 `src/service/session/runtime.ts`
- 做一个最小 `SessionRuntime`，内部只是包 `query()`
- 不接 HTTP，先写单元测试

### 第二步：做本地 service MVP

- 新建 `src/service/main.ts`
- 起 `127.0.0.1` HTTP 服务
- 实现 health / sessions / prompts / events

### 第三步：做简易 attach client

- CLI 新增 `opencc attach <sessionId>`
- 先只做文本流展示与用户输入

### 第四步：补权限与 resume

- pending permission API
- 问题回答 API
- transcript reload / runtime archive

### 第五步：扩展到 TUI 和桌面端

- TUI attach
- IDE/桌面 sidecar 自动拉起

---

## 二十一、结论

这套方案的核心判断是：

1. **opencc 现有核心执行层足够强，完全值得复用**
2. **真正缺的是一层“明确的本地持久化服务与 session runtime 管理”**
3. **不要赌隐藏 daemon 分支，应该在 `src/service/` 下明确建设新架构**
4. **一期先做单 service 进程 + 内存 runtime + transcript 持久化，是最稳妥路线**
5. **等 MVP 成熟后，再演进到 worker 子进程隔离**

一句话总结：

**opencc 最适合的实现路径，不是把当前 CLI 硬改成后台进程，而是在现有 query / structured IO / sessionStorage 基础上，补一个清晰的 SessionRuntime + Persistent Service 层，让所有前端都变成这个层的 client。**

---

## 二十二、建议的后续文档

如果继续推进，下一步建议再补 3 份文档：

1. **MVP API 协议文档**
   - 每个 endpoint 的 request/response schema
2. **Runtime 状态机文档**
   - 包括 permission、question、interrupt、resume 的状态流转图
3. **代码改造清单**
   - 精确到文件级别：哪些现有文件要改，哪些新文件要加
