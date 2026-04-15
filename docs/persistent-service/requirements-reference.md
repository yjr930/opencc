# opencc 持久化服务 Session 生命周期规范

## 1. 文档目的

本文档定义 opencc 持久化服务（`opencc serve`）下 session 的正式行为规范，作为：

1. 需求定义
2. 设计约束
3. 开发目标
4. 测试与验收标准

如果当前实现与本文档不一致，应以本文档为准修正实现。

---

## 2. 问题定义

`opencc serve` 需要覆盖以下完整操作链路：

1. 创建 session
2. 进入交互界面
3. 退出前端或临时离开
4. 重新 attach
5. service stop
6. service restart
7. 通过 `opencc resume <sessionId>` 恢复

围绕这条操作链路，需要明确以下问题：

### 2.1 生命周期问题

- 前端退出后，session 是否继续工作
- 暂时完成的 session 是否释放大部分资源
- service stop / restart 后 session 是否仍然存在且可恢复

### 2.2 交互问题

- attach 是否直接进入目标 session
- reattach 后是否能继续观察和交互
- 最近上下文是否完整可见

### 2.3 设置持久化问题

- `permissionMode` 是否保持原值
- `model` 是否保持原值
- `effort` 是否保持原值
- 默认值是否明确且一致

### 2.4 多 session 隔离问题

- 多个 session 同时存在时，设置是否独立保存
- attach 到某个 session 时，是否会污染其他 session 的设置

### 2.5 可见性与兼容性问题

- `opencc session list` 是否持续可见
- service index 与 transcript 是否保持一致
- `opencc resume <sessionId>` 是否持续可用

---

## 3. 核心原则

### 3.1 session 身份长期存在

session 一旦创建，其身份应长期存在，直到被显式删除。

这意味着 session 至少应具备：

- session id
- transcript
- metadata
- 可恢复能力

### 3.2 live runtime 的资源占用受生命周期策略控制

session 可以长期存在，live runtime 的资源占用由生命周期策略控制。

应区分：

- session 是否存在
- session 当前是否 live

### 3.3 前端是 session 的交互入口

TUI / attach 客户端用于提供 session 的观察与输入界面。

- 退出前端不应默认销毁 session
- attach / reattach 的职责是重新连回既有 session
- 不允许把“退出前端”误等同于“session 被删除”

### 3.4 恢复必须以“原值保持”为标准

对于 session 级设置，正确标准是：

> 恢复后应保持该 session 原本的值。

不允许把某个固定值当成统一正确结果。

---

## 4. 正式术语

### 4.1 Session Exists

表示 session 的身份和历史仍然存在：

- 有 session id
- 有 transcript
- 有 metadata
- 可以 resume / restore

### 4.2 Session Is Live

表示 session 当前存在 live runtime：

- 有 worker / runtime
- 可以立即 attach
- 正在占用运行资源

### 4.3 Live Worker

指实际承载 session 执行的 worker / runtime。

### 4.4 Unloaded Session

表示：

- session 仍存在
- transcript / metadata 保留
- 当前没有 live worker
- 资源占用很低
- attach / resume 时可恢复

---

## 5. 需求分层

## 5.1 生命周期需求

### L1. 前端退出后，正在工作的 session 必须继续工作

- session 执行体不能依赖某个前端实例持续存活
- 只要 service 和 live runtime 仍在，session 应继续运行

### L2. 对 live session，必须可以重新 attach

- `opencc attach <sessionId>` 应直接重新附着到 live runtime
- attach 后应看到：
  - 当前运行状态
  - 最近上下文
  - 后续实时输出

### L3. 暂时完成的 session 应进入低资源占用状态

- 一轮工作结束后，不应长期保留高成本 live worker
- session 应能进入“可恢复但低资源占用”的状态
- attach / resume 时应能恢复

### L4. service stop 后，live runtime 停止，但 session 必须保留

- `opencc serve` 停止后，不再保留 live worker
- 但 transcript / metadata / settings 必须保留
- service stop 不应导致 session 消失

### L5. service restart 后，session 必须仍可 reattach

- restart 后，service 应重新纳管可恢复 session
- `opencc session list` 应仍能看到这些 session
- `opencc attach <sessionId>` 应仍能恢复这些 session

### L6. 原生 `opencc resume <sessionId>` 必须兼容

- service session 必须复用 opencc 原生 transcript / resume 机制
- 拿到 session id 后，即使不经过 service，也应可直接：

```bash
opencc resume <sessionId>
```

---

## 5.2 设置持久化需求

以下 session 级设置必须在完整生命周期中保持一致：

- `permissionMode`
- `model`
- `effort`

要求覆盖以下所有阶段：

- create
- first attach
- detach
- reattach
- idle unload / restore
- service stop
- service restart
- native resume

### S1. 默认值必须明确

- 新创建 session 即使未显式传 `--permission-mode` / `--model` / `--effort`
  也必须有明确默认值
- 不允许留空后依赖某个 UI 默认、进程默认或 attach 时兜底逻辑

### S2. 显式设置必须原值保持

- 若 session 创建时显式指定了某个值
- 后续 reattach / restore / restart / resume 后应保持该值
- 验收标准是“是否等于原值”

### S3. attach init 必须反映真实设置

服务端发送给前端的 `system:init` 必须反映 session 的真实值。

例如：

- `permissionMode` 不能总是 `default`
- `model` 不能总是空字符串
- `effort` 不能在 restore 后丢失

---

## 5.3 多 session 隔离需求

### I1. 多个 session 的设置必须完全隔离

若同时存在多个 session，它们各自的：

- `permissionMode`
- `model`
- `effort`

必须独立保存、独立恢复、独立展示。

### I2. attach 不得污染其他 session

- attach 到 A session，不能把 B session 的设置改掉
- attach 到 B session，也不能反向污染 A session
- service restart 后仍必须保持这种隔离性

### I3. 任何进程级默认值都不能覆盖 session 自身设置

- 不能让“当前 CLI 进程的默认 mode/model/effort”覆盖 attach 目标 session 的设置
- 不能让最近一次 attach 的参数污染下一次 attach 目标

---

## 5.4 索引与可见性需求

### X1. `session list` 是强需求

只要 transcript / metadata 仍在，且 session 仍是可恢复的，`opencc session list` 就必须能看到它。

### X2. `server-sessions.json` 不能误删可恢复 session

索引层必须满足：

- 始终是合法 JSON
- 并发更新不能写坏文件
- 能表达恢复状态
- 不能把暂时不 live 的 session 误删掉

### X3. transcript 与 index 必须一致

若 transcript 仍存在，则对应 session 的 service index 也必须保持可恢复状态。

transcript 与 index 不一致属于实现错误。

---

## 5.5 attach / reattach 交互需求

### A1. attach 必须直接进入目标 session

`opencc attach <sessionId>` 应直接进入目标 session 的交互界面。

不应再触发：

- onboarding
- 首次 setup
- 首次欢迎流程

### A2. attach UI 必须反映目标 session 的真实状态

attach 后 UI 应显示目标 session 的真实：

- permission mode
- model
- effort
- 最近消息
- 运行状态

不允许显示当前进程默认状态或最近一次 attach 的残留状态。

### A3. reattach 必须包含最近上下文

最近消息回放至少必须包含：

- user prompt
- assistant 输出
- result / error

不能只看到 assistant 输出而丢失 user prompt。

---

## 6. 状态模型

服务层至少应表达以下状态：

### 6.1 `running`

- 正在执行 prompt / tool / turn
- 有 live worker
- 正在占用运行资源

### 6.2 `idle-live`

- 当前没有活跃执行
- 但 worker 仍在内存中
- 可立即 attach

### 6.3 `idle-unloaded`

- 当前没有 live worker
- transcript / settings / metadata 保留
- attach 时自动 restore

### 6.4 `stopped-by-service`

- service 停止导致 live runtime 结束
- session 仍存在且可恢复

### 6.5 `deleted`

- transcript / metadata 被显式删除
- 不再可恢复

---

## 7. 正式行为规范

## 7.1 detach 行为

当用户退出前端/TUI 时：

- 不应默认停止 live `running` session
- 若 session 仍在运行，应继续运行
- 若 session 已 `idle-live`，是否卸载由 idle policy 决定

## 7.2 attach 行为

当用户执行：

```bash
opencc attach <sessionId>
```

应满足：

### 若 session 为 `running`
- 直接 attach 到 live runtime
- 回放最近消息
- 接收后续实时输出

### 若 session 为 `idle-live`
- 直接 attach
- 显示当前状态和最近上下文

### 若 session 为 `idle-unloaded`
- 自动 restore
- restore 后 attach

### 若 session 为 `stopped-by-service`
- 自动 restore
- restore 后 attach

### 若 session 不存在
- 直接失败
- 不应闪现空 TUI

## 7.3 service stop 行为

当 service 退出时：

- 停止所有 live worker
- 不删除 transcript
- 不删除 metadata
- 不删除可恢复 session index

## 7.4 service restart 行为

当 service 重启时：

- 重新建立可恢复 session registry
- `session list` 仍能看到这些 session
- attach 到这些 session 时可自动恢复

## 7.5 native resume 行为

当用户执行：

```bash
opencc resume <sessionId>
```

只要 transcript 仍在，就应可恢复对应 session。

---

## 8. 验收标准

实现完成后，至少应通过以下验收。

### 验收 1：detach 后继续执行

1. 创建 session
2. 提交一个需要一些时间的任务
3. 退出前端
4. 稍后重新 attach
5. 确认任务仍在继续或已完成

### 验收 2：reattach 显示完整最近上下文

1. 创建 session
2. 发 prompt
3. 收到 assistant 输出
4. 退出前端
5. 重新 attach
6. 确认能看到：
   - user prompt
   - assistant 输出
   - result

### 验收 3：完成后不长期占高资源

1. 创建 session
2. 完成一轮对话
3. 空闲等待到 unload 策略触发
4. 确认 live worker 被卸载
5. 再 attach
6. 确认能恢复

### 验收 4：service stop 后可恢复

1. 创建 session
2. service stop
3. 执行 `opencc resume <sessionId>`
4. 确认可恢复

### 验收 5：service restart 后可 reattach

1. 创建 session
2. service stop
3. service restart
4. `opencc session list`
5. `opencc attach <sessionId>`
6. 确认可重新恢复并 attach

### 验收 6：默认设置正确

1. 创建 session，不显式传 `permissionMode/model/effort`
2. 检查 indexed / live / attach UI
3. 确认三者一致，且值明确，不为空兜底

### 验收 7：显式设置原值保持

1. 创建 session，显式指定：
   - `permissionMode`
   - `model`
   - `effort`
2. detach 并 reattach
3. service restart 后再 attach
4. 确认设置始终等于原值

### 验收 8：多 session 隔离

1. 创建两个 session：A/B
2. 给 A/B 指定不同的：
   - `permissionMode`
   - `model`
   - `effort`
3. 交替 attach A/B
4. service restart 后再次交替 attach
5. 确认 A/B 设置互不污染

### 验收 9：索引不丢 session

1. 创建多个 session
2. service stop
3. service restart
4. 检查 `opencc session list`
5. 确认已存在的可恢复 session 没有消失

---

## 9. 实现设计约束

实现时必须遵守以下约束：

- 不能依赖某一帧 UI 文本作为唯一真相
- 不能把进程级默认值当作 session 恢复值
- 不能把底层 transcript 仍在但 index 丢失视为“正常”
- 不能把某个固定值当作恢复成功标准
- 任何“已通过”的结论都必须能映射到明确验收项

---

## 10. 最终原则

一句话总结本规范：

> **session 应长期存在且可恢复，live runtime 可以按策略释放；前端可以 detach/reattach；service stop/restart 不应让 session 身份、设置、列表可见性与 resume 能力丢失；多个 session 的设置必须完全隔离。**
