# opencc 持久化服务使用说明

本文档说明 opencc 本地持久化服务能力的使用方式，并与 `docs/persistent-service/requirements.md` 保持一致。

## 重要说明

本文档中的命令统一按最终用户方式书写：

```bash
opencc ...
```

如果你当前是在源码目录本地开发、还没有把 `opencc` 安装到 PATH，那么可以临时用以下任一方式替代：

```bash
./dist/opencc ...
```

或：

```bash
node dist/opencc.js ...
```

但**面向日常使用时，应以 `opencc ...` 为准**。

---

## 1. 生命周期总览

持久化服务下的 session 有几个关键语义：

- 前端/TUI 退出后，正在运行的 session 会继续工作
- `opencc attach <sessionId>` 可以重新附着到已有 session
- session 空闲后可以进入低资源占用状态，但仍然可恢复
- `opencc serve` 停止后，live runtime 会停止，但 session transcript 和元数据会保留
- service 重启后，仍可通过 `opencc attach <sessionId>` 重新恢复
- 即使 service 不在运行，只要拿到 session id，仍可直接执行：

```bash
opencc resume <sessionId>
```

session 是否“存在”和是否“live”是两件事：

- **存在**：session transcript / metadata 还在，可恢复
- **live**：当前有正在运行或已加载的 worker，会占用运行时资源

---

## 2. 启动服务

默认启动：

```bash
opencc serve
```

指定端口和 token：

```bash
opencc serve --port 4317 --auth-token my-token
```

也可以指定默认工作目录、空闲卸载时间和 session 上限：

```bash
opencc serve \
  --workspace /path/to/default/workspace \
  --idle-timeout 600000 \
  --max-sessions 32
```

说明：

- 默认绑定本地地址
- 启动后会写入本地 lockfile，其他 CLI 命令会自动读取
- `--idle-timeout` 控制无人 attach 的 live session 何时被卸载为低资源状态

相关文件：

- 服务 lockfile：`~/.claude/direct-connect-server.json`
- session index：`~/.claude/server-sessions.json`

---

## 3. 创建 session

创建一个新的服务 session：

```bash
opencc session create
```

如果不显式传 `--permission-mode` / `--model` / `--effort`，新 session 应继承当前 CLI 的默认设置。

指定工作目录与会话级设置：

```bash
opencc session create \
  --cwd /path/to/project \
  --permission-mode acceptEdits \
  --model claude-sonnet-4-5 \
  --effort high
```

输出示例：

```json
{
  "session_id": "e6811ce7-975d-413f-999c-4c9f17b0c9e7",
  "ws_url": "ws://127.0.0.1:4317/sessions/e6811ce7-975d-413f-999c-4c9f17b0c9e7/stream",
  "work_dir": "/path/to/project"
}
```

说明：

- `permission-mode` / `model` / `effort` 会写入 session index
- 这些设置在 reattach、restore、service restart 后应继续保留

---

## 4. 列出 session

```bash
opencc session list
```

输出列含义：

```text
<sessionId>    <status>    <lastActiveAt>    <cwd>
```

常见状态：

- `running`：正在执行任务，有 live worker
- `idle-live`：当前空闲，但 worker 仍在内存中
- `idle-unloaded`：当前无 live worker，但 session 可恢复
- `stopped-by-service`：service 停止导致 runtime 结束，但 session 可恢复
- `stopped-by-user`：显式 stop 后的可恢复 session
- `stopped-by-error`：worker 意外退出，但 transcript 仍可恢复

也可能短暂看到一些过渡状态，例如：

- `starting`
- `restoring`
- `detached`
- `stopping`

说明：

- `session list` 优先显示当前 live service 中的 session
- 若 service 已停止，仍会从本地 index 中列出可恢复 session
- 因此 **session 长期存在 ≠ session 长期占用资源**

当没有任何可见 session 时：

```text
No service sessions found.
```

---

## 5. 查看 session 详情

```bash
opencc session inspect <sessionId>
```

会输出 JSON，包含：

- `indexed`：本地 index 中的持久化记录
- `live`：当前服务进程里能看到的 live 状态

示例：

```json
{
  "indexed": {
    "sessionId": "...",
    "cwd": "...",
    "permissionMode": "acceptEdits",
    "model": "claude-sonnet-4-5",
    "effort": "high",
    "createdAt": 1776133077849,
    "lastActiveAt": 1776133077849,
    "status": "idle-unloaded"
  },
  "live": {
    "id": "...",
    "status": "idle-live",
    "createdAt": 1776133077849,
    "workDir": "...",
    "pid": 12345,
    "permissionMode": "acceptEdits",
    "model": "claude-sonnet-4-5",
    "effort": "high"
  }
}
```

说明：

- 当 service 正在运行时，`inspect` 会通过 service 查询 session
- 对 `idle-unloaded` / `stopped-by-service` 这类可恢复 session，这个查询可能触发自动恢复
- 若 service 未运行，则只会看到 `indexed`，`live` 为 `null`

---

## 6. attach 到已有 session

### 交互式 attach

```bash
opencc attach <sessionId>
```

### headless attach

```bash
opencc attach <sessionId> --print
```

### headless + stream-json

```bash
opencc attach <sessionId> --print --output-format stream-json
```

行为说明：

- 对 `running` / `idle-live` session，会直接附着到 live runtime
- 对 `idle-unloaded` / `stopped-by-service` / `stopped-by-user` 这类 session，会先自动 restore，再 attach
- 交互式 attach 会直接进入已连接 session，不应再次出现首次启动的 onboarding/setup 屏幕
- attach 建立后会先收到 `system:init`
- 然后会回放最近消息，再进入实时事件流
- 最近消息回放应包含 user prompt、assistant 输出、result / error
- attach 会恢复该 session 保存的 `permission-mode` / `model` / `effort`
- 如果 session 不存在，会直接失败，不应先闪现一个空 TUI

限制：

- `attach` 依赖正在运行的 `opencc serve`
- 如果 service 已停止，请先重启 service，再 attach；或者直接使用 `opencc resume <sessionId>`

---

## 7. 停止一个 session

```bash
opencc session stop <sessionId>
```

输出示例：

```text
Stop requested for <sessionId>
```

说明：

- 这会停止当前 live worker
- 不会删除 transcript 或 session metadata
- 停止后通常会表现为 `stopped-by-user`
- 后续仍可以在 service 内 restore / attach，或直接使用 `opencc resume <sessionId>`

---

## 8. service stop / restart 语义

### service stop 后

- 所有 live worker 都会停止
- session transcript、设置和 index 记录会保留
- `opencc session list` 仍能看到可恢复 session
- 此时 `opencc attach <sessionId>` 不能工作，因为 attach 依赖 service
- 但可以直接：

```bash
opencc resume <sessionId>
```

### service restart 后

- 重启 `opencc serve`
- `opencc session list` 仍应能看到这些 session
- `opencc attach <sessionId>` 会在需要时自动 restore 并重新附着

---

## 9. 原生 `resume` 兼容性

service session 复用了 opencc 原生 transcript / resume 机制。

因此，只要拿到 session id，就可以在不经过 service 的情况下直接恢复：

```bash
opencc resume <sessionId>
```

这也是 service 生命周期设计里的硬要求：

- service session 不是私有孤立格式
- session id 应直接对应原生可 resume 的 transcript

---

## 10. 通过 `cc://` 地址连接

如果你已经拿到连接地址，也可以手动连接。

### 新建连接

```bash
opencc open "cc://127.0.0.1:4317?token=my-token"
```

### 附着到已有 session

```bash
opencc open "cc://127.0.0.1:4317?token=my-token" --attach-session <sessionId>
```

### headless

```bash
opencc open "cc://127.0.0.1:4317?token=my-token" -p --output-format stream-json
```

说明：

- `open` 更偏底层连接命令
- 日常使用更推荐：
  - `opencc session create`
  - `opencc attach <sessionId>`

---

## 11. 安装当前本地构建为 `opencc`

如果你正在源码目录开发，想把当前构建直接安装到用户 PATH，可执行：

```bash
opencc install-local
```

也可以指定安装目录：

```bash
opencc install-local --bin-dir ~/.local/bin
```

这会把当前本地构建以 `opencc` 名称链接到指定目录，方便后续按正式命令方式使用。

---

## 12. 推荐工作流

### 启动服务

```bash
opencc serve --port 4317 --auth-token my-token
```

### 创建 session

```bash
opencc session create \
  --cwd /path/to/project \
  --permission-mode acceptEdits \
  --model claude-sonnet-4-5 \
  --effort high
```

### 查看 session

```bash
opencc session list
```

### attach

```bash
opencc attach <sessionId>
```

### 退出前端后再次 attach

```bash
opencc attach <sessionId>
```

### service stop 后直接恢复

```bash
opencc resume <sessionId>
```

### service restart 后重新 attach

```bash
opencc serve
opencc attach <sessionId>
```

---

## 13. 本地开发态说明

如果你当前还没有把 `opencc` 安装到 PATH，请先在 `opencc/` 目录构建：

```bash
PATH="$HOME/.bun/bin:$PATH" bun run build.ts
```

然后临时用：

```bash
./dist/opencc session list
```

或：

```bash
node dist/opencc.js session list
```

但这只是开发态替代方式；文档和对外说明都应默认使用：

```bash
opencc ...
```
