# opencc 程序化交互与持久化服务调研

## 结论摘要

### 1) opencc 目前**有程序化调用交互的底层设计**，但不是一个完整、公开、稳定的“本地持久化服务”产品形态

可以确认 opencc 代码里已经有几层相关能力：

- **查询核心可被代码调用**：`opencc/src/query.ts:219` 导出了 `query()` 异步生成器，说明核心对话循环本身不是只能绑死在 TUI 上。
- **有结构化 stdin/stdout 协议**：`opencc/src/cli/structuredIO.ts:127` 开始定义了 `StructuredIO`，用于从 stdio 读写 SDK 消息。
- **有远程会话传输层**：`opencc/src/cli/remoteIO.ts:31` 起定义 `RemoteIO`，支持带会话跟踪的双向流，底层可接 WebSocket/SSE/CCR。

但这不等于“当前仓库已经具备像 opencode 那样可直接启动、可 attach、可脱离前端持续工作的本地服务”。

### 2) opencc 代码里**存在** daemon / background / bridge 方向的设计痕迹，但在当前仓库构建配置中是**关闭的**，而且部分实现文件并不在当前树里

`opencc/src/entrypoints/cli.tsx` 里可以看到多个快路径：

- `claude daemon ...`：`opencc/src/entrypoints/cli.tsx:179`
- `ps|logs|attach|kill|--bg|--background`：`opencc/src/entrypoints/cli.tsx:197`
- `remote-control / bridge`：`opencc/src/entrypoints/cli.tsx:123`
- `environment-runner`：`opencc/src/entrypoints/cli.tsx:239`
- `self-hosted-runner`：`opencc/src/entrypoints/cli.tsx:250`

但当前构建脚本把这些关键能力都关掉了：

- `BG_SESSIONS: false`：`opencc/build.ts:20`
- `BRIDGE_MODE: false`：`opencc/build.ts:22`
- `BYOC_ENVIRONMENT_RUNNER: false`：`opencc/build.ts:26`
- `DAEMON: false`：`opencc/build.ts:38`
- `SELF_HOSTED_RUNNER: false`：`opencc/build.ts:77`

并且当前工作树里不存在 `opencc/src/daemon/` 目录，说明**不能简单靠改 feature flag 就把现成 daemon 打开**。

### 3) opencode 是**明确按“前端 / 客户端 + 持久化后端服务”分层设计**的

它不仅有显式的 `serve` 命令，而且桌面端还会起一个 local sidecar server，前端只是连接这个服务。

所以答案是：

- **opencode：已经有持久化服务设计**
- **opencc：当前仓库没有成型可用的持久化服务实现，但具备若干可复用基础设施，理论上可以实现**

### 4) feasibility 结论

**可以实现，但不建议走“打开现有隐藏开关即可”这条路。**

更现实的路线是：

1. 复用 opencc 现有 `query()` / `StructuredIO` / `RemoteIO` / 会话存储相关能力
2. 新增一个明确的 `opencc serve` 本地服务层
3. 再补 `attach / list / logs / kill / resume` 这类面向前端/客户端的会话管理接口

---

## 一、opencc 是否有“程序化调用交互”的设计

### 1.1 有：核心查询循环本身可被程序化调用

`opencc/src/query.ts:219`：

- 导出了 `query(params)`
- 返回 `AsyncGenerator`
- 产出的是 `StreamEvent | Message | ToolUseSummaryMessage` 等流式事件

这说明 opencc 的核心对话循环并不是只能由 terminal UI 驱动，而是本质上已经是一个**可嵌入的流式引擎**。

这属于“程序化调用交互”的底层基础。

### 1.2 有：结构化 I/O 协议

`opencc/src/cli/structuredIO.ts:127` 明确写了注释：

> Provides a structured way to read and write SDK messages from stdio, capturing the SDK protocol.

从实现上看：

- `StructuredIO` 会从 stdin 读取结构化消息：`opencc/src/cli/structuredIO.ts:135-169`
- 会维护 pending request / control request / control response
- 支持 tool permission 这类控制流：`opencc/src/cli/structuredIO.ts:276-330`

这说明 opencc **并非只有自然语言 CLI 输入**，而是已经设计了适合 SDK/宿主程序集成的消息协议。

### 1.3 有：远程 I/O / 会话跟踪 / 恢复相关能力

`opencc/src/cli/remoteIO.ts:31-35`：

- 明确说明是 **Bidirectional streaming for SDK mode with session tracking**
- `RemoteIO` 继承自 `StructuredIO`
- 使用 transport 层接 WebSocket/SSE/CCR：`opencc/src/cli/remoteIO.ts:87-93`
- 支持状态上报、metadata 上报、internal events 持久化、恢复：`opencc/src/cli/remoteIO.ts:111-168`

这说明 opencc 在架构上已经考虑过：

- 结构化协议
- 远程会话
- session tracking
- session resume

但这些更像是**给内部 bridge / remote-control / SDK 集成预留的基础设施**，不是当前仓库里一个完整可直接用的本地常驻 server。

---

## 二、opencc 是否已经有“起一个持久化 server”的设计

## 2.1 有设计痕迹，但当前仓库不可直接落地

最直接的证据在入口：`opencc/src/entrypoints/cli.tsx`

### daemon 入口

- `opencc/src/entrypoints/cli.tsx:179-194`
- 当 `feature('DAEMON') && args[0] === 'daemon'` 时，会加载 `../daemon/main.js`

### background sessions 入口

- `opencc/src/entrypoints/cli.tsx:197-223`
- 当 `feature('BG_SESSIONS')` 打开时，会支持：
  - `ps`
  - `logs`
  - `attach`
  - `kill`
  - `--bg` / `--background`

这套命令形态本身就说明 opencc 内部曾经/原本就考虑过：

- 后台任务
- 会话注册表
- 查看运行状态
- 重新附着
- 杀掉后台会话

这已经非常接近“持久化服务 / detached session manager”的产品形态。

## 2.2 但当前 build 把这条路径关掉了

`opencc/build.ts` 当前是外部构建配置，里面这些 flag 都是 false：

- `BG_SESSIONS: false`：`opencc/build.ts:20`
- `BRIDGE_MODE: false`：`opencc/build.ts:22`
- `BYOC_ENVIRONMENT_RUNNER: false`：`opencc/build.ts:26`
- `DAEMON: false`：`opencc/build.ts:38`
- `SELF_HOSTED_RUNNER: false`：`opencc/build.ts:77`

所以：

- **设计入口在源码里看得到**
- **但当前这个 opencc 仓库构建出来的产物不会启用这些路径**

## 2.3 当前仓库里 daemon 关键实现还缺失

入口里引用的是：

- `../daemon/main.js`
- `../daemon/workerRegistry.js`

但当前树里没有 `opencc/src/daemon/` 目录。

这意味着：

- 不能把现有代码简单理解成“现成功能只差一个开关”
- 当前仓库更像是**还原出的外部版本 + 若干源映射留下的条件分支**
- 真正完整的 daemon 能力并不在当前工作树内

## 2.4 opencc 当前更像“可程序化 + 可远程桥接 + 可会话追踪”，但不是成型的本地 headless server

更准确地说，opencc 当前可见能力是：

- 一个可嵌入的 query engine
- 一个 stdio 结构化协议层
- 一个 remote transport/session tracking 层
- 若干未启用的 daemon/background/bridge 入口

所以如果问题是：

> “opencc 现在有没有像 opencode serve 那样，起一个常驻本地服务，然后前端断开后还能继续工作？”

当前答案是：

**没有完整成型、可直接使用的公开实现。**

---

## 三、opencode 是如何起持久化服务的

## 3.1 CLI 直接提供 `serve`

`opencode-dev/packages/opencode/src/cli/cmd/serve.ts:9-23`

这里非常直接：

- 命令名就是 `serve`
- 描述是 `starts a headless opencode server`
- 调用 `Server.listen(opts)` 启动服务：`opencode-dev/packages/opencode/src/cli/cmd/serve.ts:18`
- 启动后输出监听地址：`opencode-dev/packages/opencode/src/cli/cmd/serve.ts:19`
- 然后通过 `await new Promise(() => {})` 常驻：`opencode-dev/packages/opencode/src/cli/cmd/serve.ts:21`

这已经是一个很标准的 headless service 入口。

## 3.2 服务本体是明确的 HTTP server

`opencode-dev/packages/opencode/src/server/server.ts:18-108`

关键信息：

- 用 `Hono` 建 app：`opencode-dev/packages/opencode/src/server/server.ts:31`
- 注册 middleware：auth / logger / compression / cors：`...:35-39`
- 挂载多套路由：
  - `ControlPlaneRoutes()`：`...:40`
  - `InstanceRoutes(...)`：`...:41`
  - `UIRoutes()`：`...:42`
- `Server.listen(opts)` 真正监听端口：`...:68-77`
- 返回 `hostname / port / url / stop()`：`...:96-107`

也就是说，opencode 并不是“前端直接驱动 agent 核心”，而是：

- **后端 server 承载能力**
- **前端 / CLI / desktop 只是 client**

这正是它能脱离前端持续工作的关键。

## 3.3 桌面端会主动起 sidecar server

### Electron 版本

`opencode-dev/packages/desktop-electron/src/main/index.ts:130-166`

流程是：

- 选定 `127.0.0.1 + port`：`...:130-132`
- 生成 password：`...:133`
- `spawnLocalServer(hostname, port, password)`：`...:136`
- sidecar ready 后把 `url / username / password` 交给前端：`...:138-142`
- 等待 `/global/health` 健康检查通过：`...:158-165`

### Electron 的本地 server 封装

`opencode-dev/packages/desktop-electron/src/main/server.ts:33-58`

这里是：

- 准备本地 server 环境变量：`...:60-74`
- 动态导入 `virtual:opencode-server`
- 调 `Server.listen(...)`：`...:35-42`
- 然后轮询 `checkHealth()`：`...:44-57`

### Tauri 版本

`opencode-dev/packages/desktop/src-tauri/src/server.rs:87-126`

这里更明显：

- `spawn_local_server(...)` 会调用 `cli::serve(...)`：`...:87-94`
- 然后异步轮询 `/global/health`，直到 sidecar 健康：`...:95-123`

这说明 opencode 桌面端的核心思想很一致：

- **本地常驻 sidecar 是后端**
- **GUI 是前端**
- GUI 只是连接 sidecar，而不是持有 agent 执行状态本身

## 3.4 前端/CLI 可以 attach 到已运行服务

### `run --attach`

`opencode-dev/packages/opencode/src/cli/cmd/run.ts:668-677`

- 当传 `--attach` 时
- 用 `createOpencodeClient({ baseUrl: args.attach, ... })`
- 直接连到运行中的服务

### TUI attach

`opencode-dev/packages/opencode/src/cli/cmd/tui/attach.ts:9-83`

- 命令就是 `attach <url>`
- 可指定 `--continue` / `--session` / `--fork`
- 然后 `tui({ url, ... })` 去连接远端服务

这说明 opencode 的 attach/detach 不是补丁式行为，而是其标准使用模型的一部分。

## 3.5 session 是持久化存储的，不依赖前端内存

`opencode-dev/packages/opencode/src/session/index.ts:35` 起定义 `Session`。

从文件能看到：

- session 信息进入数据库表：`SessionTable` / `PartTable`：`...:14`
- `Session.Info` 包含 id、projectID、directory、title、time 等持久化字段：`...:121-181`
- CLI 还有 `session list` / `session delete` 命令：`opencode-dev/packages/opencode/src/cli/cmd/session.ts:42-128`

因此 opencode 的会话状态不是“只保存在前端页面里”，而是一个可恢复、可枚举、可继续的后端实体。

---

## 四、为什么 opencode 可以“脱离前端持续工作”

核心原因不是某一个 API，而是它的**进程边界和职责分层**：

### 4.1 agent/runtime 在 server 侧，不在前端侧

opencode 的核心能力挂在 `Server.listen()` 暴露出的服务上，而不是挂在 GUI/TUI 生命周期上。

所以：

- 前端断开 ≠ 任务终止
- 只要 server 进程还在，session/runtime 仍可继续存在

### 4.2 attach 是一等能力

因为存在：

- `serve`
- `run --attach`
- `attach <url>`
- `session list`

所以重新连回去是自然能力，不是事后补的 debug 手段。

### 4.3 session 是存储在数据库里的

session 本身是后端实体，天然支持：

- 恢复
- continue
- fork
- 列表查看
- 删除清理

这使“前端只是视图层/控制层”成为可能。

---

## 五、opencc 能不能实现类似 opencode 的模式

## 5.1 结论：**可以，但当前仓库要补一层明确的 server architecture**

从已有基础看，opencc 并不是从零开始：

- 有可程序化驱动的 query 核心：`opencc/src/query.ts:219`
- 有结构化 I/O：`opencc/src/cli/structuredIO.ts:127`
- 有远程 transport/session tracking：`opencc/src/cli/remoteIO.ts:31`
- 有 daemon/bg/attach 的入口痕迹：`opencc/src/entrypoints/cli.tsx:179-223`

所以从架构可行性上，**完全可以做成类似 opencode 的“前端 + 本地持久化 sidecar/server”模式**。

## 5.2 但不能指望“直接打开现有隐藏功能”

原因有三点：

### A. 当前 build 默认把关键路径都关了

见 `opencc/build.ts:20,22,26,38,77`。

### B. 当前树里缺少 daemon 实现目录

入口引用了 `src/daemon/*`，但当前仓库里没有这部分源码。

### C. opencc 当前可见的 programmatic 设计更偏 SDK/bridge，而不是公开本地 API server

`StructuredIO` / `RemoteIO` 很强，但它们更像：

- 结构化消息通道
- 远程会话 transport
- bridge 集成层

还不是 opencode 那样一个明确的本地 HTTP control plane。

---

## 六、如果要在 opencc 上实现，推荐怎么做

## 6.1 推荐方案：新建明确的 `opencc serve`，不要试图硬恢复当前隐藏 daemon

### 推荐目标形态

做成和 opencode 类似的分层：

- **opencc server / sidecar**：真正执行 query、管理 session、持久化状态
- **terminal UI / desktop UI / web UI**：作为 client 连接 server
- **attach / resume / logs / ps / kill**：围绕 server/session 提供管理命令

### opencc 可直接复用的部分

1. **query 引擎**
   - `opencc/src/query.ts:219`
   - 直接作为 session 执行核心

2. **结构化消息协议**
   - `opencc/src/cli/structuredIO.ts:127`
   - 可继续作为内部 agent-runtime 协议，甚至作为 sidecar 子进程协议

3. **远程 transport / session tracking**
   - `opencc/src/cli/remoteIO.ts:31`
   - 里面已有会话状态、internal events、恢复相关思路

4. **已有的 attach/bg 产品语义**
   - `opencc/src/entrypoints/cli.tsx:197-223`
   - 即使当前未启用，命令语义本身已经说明了目标产品形态

## 6.2 一个现实的实现路线

### 路线 A：先做“本地 sidecar + HTTP/SSE”

第一阶段建议：

- 新增 `opencc serve`
- 提供本地 HTTP API
- 输出流式事件用 SSE 或 WebSocket
- session 元数据和 transcript 落盘
- 前端只做 attach / reconnect

这是最接近 opencode 的方案，也最利于“脱离前端持续工作”。

### 路线 B：先做“stdio sidecar”，再包一层 server

如果想最小化改动，也可以先：

- 起一个独立 opencc sidecar 进程
- 进程内部继续复用 `StructuredIO`
- 前端/宿主先走 stdio 或本地 RPC
- 后续再包装成 HTTP server

这个方案工程上更保守，但产品形态没有 HTTP server 那么清晰。

## 6.3 不建议的路线

### 不建议直接依赖当前 `DAEMON/BG_SESSIONS` 隐藏分支

因为：

- 当前 build 明确禁用
- 当前源码树也不完整
- 即便强行打开 flag，也大概率会遇到缺模块/缺依赖/缺内部实现

这条路的不可控因素太多。

---

## 七、最终判断

## 7.1 对 opencc 的判断

- **有程序化交互设计**：有，且比较明确
- **有持久化服务设计痕迹**：有
- **当前仓库可直接启动一个像 opencode 一样的持久化 server 吗**：**不行**
- **能否在现有基础上实现**：**可以**

## 7.2 对 opencode 的判断

- **明确有 headless server**：有，`serve`
- **明确有 sidecar 模式**：有，desktop 会起 local sidecar
- **明确支持 attach 到运行中服务**：有
- **session 明确后端持久化**：有

## 7.3 结论一句话

**opencc 当前仓库更像“具备程序化/远程/后台会话基础设施，但缺少公开成型的本地持久化服务层”；opencode 则已经把这层服务化架构做完整了。opencc 要实现类似能力是可行的，但应新建明确的 server/sidecar 方案，而不是指望简单启用隐藏 feature。**

---

## 八、建议的下一步

如果后续要继续推进实现，建议按这个顺序做：

1. 先定义 `opencc serve` 的最小 API：
   - 创建 session
   - 发送 prompt
   - 订阅事件流
   - 查询 session 状态
   - 继续 / attach / kill

2. 再决定 server 内核复用方式：
   - 直接内嵌 `query()`
   - 或 sidecar 复用 `StructuredIO`

3. 最后再补前端：
   - 本地 GUI / web / IDE 插件 attach
   - 断线重连
   - 会话列表 / 日志 / 恢复
