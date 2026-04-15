# opencc 持久化服务架构设计文档

## 1. 文档目标

本文档定义 opencc 持久化服务的目标架构、模块边界、状态模型、数据流与持久化方案。

本文档与以下文档保持一致：

- `docs/persistent-service/requirements.md`

---

## 2. 架构目标

持久化服务架构需要满足以下目标：

- 支持 `opencc serve` 启动本地 service
- 支持 service 管理多个 session
- 支持 session create / inspect / list / stop / attach / reattach / resume
- 支持前端退出后保留 session 身份
- 支持 service stop / restart 后恢复 session
- 支持 session 级设置持久化：
  - `permissionMode`
  - `model`
  - `effort`
- 支持多个 session 的设置与状态隔离
- 支持与原生 transcript / resume 兼容

---

## 3. 总体架构

## 3.1 分层

持久化服务拆分为四层：

### Layer 1：Core Engine

复用现有 opencc 对话执行能力：

- query / main loop
- tools
- hooks
- transcript
- resume
- settings / model / permission 解析

### Layer 2：Session Runtime

每个 session 对应一个 runtime，负责：

- 承载该 session 的 live worker
- 管理该 session 的运行状态
- 管理该 session 的事件流
- 管理该 session 的最近消息缓存
- 管理该 session 的权限请求
- 管理该 session 的 session 级设置

### Layer 3：Persistent Service

本地长驻 service，负责：

- 监听本地 HTTP / WebSocket
- 管理 session registry
- 调度 Session Runtime
- 管理 attach / restore / stop / restart 逻辑
- 提供 service 级 API

### Layer 4：Clients

客户端入口包括：

- `opencc session create`
- `opencc session list`
- `opencc session inspect`
- `opencc session stop`
- `opencc attach <sessionId>`
- `opencc resume <sessionId>`

---

## 3.2 数据边界

### service 负责的数据

- service lockfile
- service 级 session index
- 当前 live session registry
- session 与 live worker 的映射关系

### session 负责的数据

- session id
- cwd
- status
- `permissionMode`
- `model`
- `effort`
- transcript 引用
- recent messages
- pending permission requests
- attach subscribers

### transcript 负责的数据

- 对话历史
- 原生 resume 所需上下文
- 原生 session 恢复入口

---

## 4. 核心对象设计

## 4.1 ServiceProcess

职责：

- 启动本地服务监听
- 维护 service lockfile
- 恢复 session index
- 维护 live registry
- 提供外部 API

关键字段：

- `pid`
- `host`
- `port`
- `httpUrl`
- `authToken`
- `runtimeRegistry`

## 4.2 SessionRegistry

职责：

- 维护所有可恢复 session 的索引
- 提供 list / inspect 的基础数据
- 在 service restart 后恢复 session 可见性

建议索引字段：

- `sessionId`
- `transcriptSessionId`
- `cwd`
- `permissionMode`
- `model`
- `effort`
- `createdAt`
- `lastActiveAt`
- `status`

## 4.3 SessionRuntime

职责：

- 管理单个 session 的 live 状态
- 创建 / 持有 / 停止 worker
- 接收 prompt
- 处理 runtime 事件
- 维护 recent messages
- 维护 pending permissions
- 支持 attach / detach
- 支持 restore

关键字段：

- `id`
- `status`
- `createdAt`
- `lastActiveAt`
- `workDir`
- `process`
- `permissionMode`
- `model`
- `effort`
- `recentMessages`
- `listeners`
- `pendingPermissions`

---

## 5. 状态模型

## 5.1 状态集合

服务层使用以下核心状态：

- `running`
- `idle-live`
- `idle-unloaded`
- `stopped-by-service`
- `stopped-by-user`
- `stopped-by-error`
- `restoring`
- `deleted`

## 5.2 状态语义

### `running`

- 当前正在执行 turn
- 有 live worker

### `idle-live`

- 当前没有活跃 turn
- 仍有 live worker

### `idle-unloaded`

- 当前无 live worker
- transcript / index 保留
- 可 attach 时恢复

### `stopped-by-service`

- service stop 造成 live worker 消失
- session 仍可恢复

### `stopped-by-user`

- 通过 `session stop` 停止 live worker
- session 仍可恢复

### `stopped-by-error`

- runtime 异常退出
- transcript / index 保留
- session 可继续恢复

### `restoring`

- attach / inspect / prompt 触发恢复流程中

---

## 5.3 状态转换

### create

- create session → `running` 或 `idle-live`
- session id、index、runtime 建立

### turn 完成

- `running` → `idle-live`

### idle unload

- `idle-live` → `idle-unloaded`

### attach unloaded session

- `idle-unloaded` → `restoring` → `idle-live` / `running`

### service stop

- `running` / `idle-live` → `stopped-by-service`

### session stop

- `running` / `idle-live` → `stopped-by-user`

### runtime error

- `running` / `restoring` → `stopped-by-error`

---

## 6. 设置持久化设计

## 6.1 source of truth

session 级设置的 source of truth 定义为：

- live 时：`SessionRuntime`
- 持久化时：`server-sessions.json` 中对应 entry
- attach init 时：由目标 session 的 runtime / index 恢复值生成

### 必须持久化的字段

- `permissionMode`
- `model`
- `effort`

## 6.2 create 时的设置写入

`session create` 时：

- 若显式传参，则持久化显式值
- 若未显式传参，则写入明确默认值
- 不允许留空后依赖 attach 时兜底

## 6.3 attach / restore 时的设置读取

attach / restore 必须按目标 session 读取：

1. index entry
2. live runtime
3. `system:init`
4. REPL state

### 设计约束

- 不允许使用进程级“最近一次 attach 参数”作为 session 恢复值
- 不允许把当前 CLI 默认值覆盖目标 session 的值

---

## 7. 多 session 隔离设计

## 7.1 隔离单元

隔离的最小单元是 `sessionId`。

以下字段必须按 `sessionId` 隔离：

- `permissionMode`
- `model`
- `effort`
- `recentMessages`
- `pendingPermissions`
- `runtime status`

## 7.2 attach 隔离要求

attach A 时：

- 只允许读取 A 的 index / runtime / init
- 不允许覆盖 B 的 persisted settings
- 不允许让 A 的 settings 进入 B 的 attach UI

## 7.3 restart 后隔离要求

service restart 后：

- A / B 的 index 仍独立
- restore 时按各自 `sessionId` 读取 settings
- attach 后各自显示原值

---

## 8. 索引与 transcript 设计

## 8.1 transcript

transcript 用于：

- 原生 `opencc resume <sessionId>`
- 最近历史恢复
- session 身份长期保留

## 8.2 service index

service index 用于：

- `session list`
- `session inspect`
- attach / restore 时定位 session
- 保存 session 级设置与恢复状态

## 8.3 一致性要求

- transcript 存在且 session 可恢复时，index 中必须有对应 entry
- service restart 后必须可从 index 恢复 session 可见性
- index 不能因为状态误判而清空可恢复 session

## 8.4 写入要求

- index 写入必须串行化
- service stop 时最终状态必须可靠落盘
- 不允许留下空文件或非法 JSON

---

## 9. attach / reattach 设计

## 9.1 attach 路径

### live session

- 直接 attach 到 live runtime
- 推送 recent messages
- 推送实时流

### unloaded / stopped session

- 先执行 restore
- restore 后 attach

## 9.2 attach init

attach 建立时，服务端必须发送 `system:init`，至少包含：

- `session_id`
- `cwd`
- `permissionMode`
- `model`
- `effort`（若协议中承载）

## 9.3 attach UI 行为

attach 后客户端应：

- 直接进入目标 session
- 同步 session 级设置到本地 REPL 状态
- 显示 recent messages
- 建立实时交互

### 约束

- attach 不进入 onboarding / setup
- attach UI 不显示其他 session 的残留设置

---

## 10. service stop / restart 设计

## 10.1 service stop

service stop 时：

- 停止所有 live worker
- 将对应 session 状态写为 `stopped-by-service`
- 保留 transcript
- 保留 index entry

## 10.2 service restart

service restart 时：

- 读取 service index
- 重建可恢复 session 可见性
- attach / inspect / prompt 触发 restore

---

## 11. 原生 resume 设计

## 11.1 兼容性要求

- service session transcript 必须兼容原生 resume
- `opencc resume <sessionId>` 依赖 transcript 恢复
- service index 可缺席于原生 resume 路径，但 transcript 不可缺失

## 11.2 设计要求

- 创建 service session 时，应保证对应 transcript 身份建立
- service stop 后 transcript 仍可被原生 resume 使用

---

## 12. 实现约束

实现时必须满足以下约束：

- 每个需求点必须映射到明确的数据来源与状态转换
- session 设置恢复以目标 session 的 persisted value 为准
- attach / reattach 的结果以目标 session 为准
- 多 session 设置必须独立
- index 与 transcript 必须一致
- service restart 后 session 可见性必须恢复

---

## 13. 文档对应关系

本架构文档与需求文档的关系如下：

- `requirements.md`：定义能力、交互点与需求
- `architecture.md`：定义模块边界、状态模型、数据流、持久化与恢复机制
- 后续测试文档：定义逐条验收步骤
