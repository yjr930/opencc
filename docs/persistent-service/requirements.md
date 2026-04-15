# opencc 持久化服务需求文档

## 1. 持久化服务定义

## 1.1 定义

opencc 持久化服务是由 `opencc serve` 提供的本地 session 管理与恢复能力。

该能力覆盖以下对象：

- service 进程
- service 管理的 session
- session 对应的 live runtime
- session transcript
- session metadata / index
- attach / reattach / resume 入口

## 1.2 能力边界

持久化服务需要提供以下基础能力：

- 创建 session
- 管理多个 session
- 查看 session 状态
- attach 到已有 session
- 在前端退出后继续保留 session 身份
- 在需要时恢复 session
- 在 service stop / restart 后重新纳管 session
- 与原生 `opencc resume <sessionId>` 保持兼容

## 1.3 核心目标

持久化服务需要同时满足以下目标：

- session 身份长期存在
- live runtime 的资源占用可控
- 前端退出后可重新连接
- service stop / restart 后 session 不丢失
- session 级设置在完整生命周期内保持一致
- 多个 session 之间互不影响

## 1.4 术语

### Session Exists

表示 session 的身份和历史仍然存在：

- 有 session id
- 有 transcript
- 有 metadata
- 可以恢复

### Session Is Live

表示 session 当前存在 live runtime：

- 有 worker / runtime
- 可以立即 attach
- 正在占用运行资源

### Live Worker

指实际承载 session 执行的 worker / runtime。

### Unloaded Session

表示：

- session 仍存在
- transcript / metadata 保留
- 当前没有 live worker
- attach / resume 时可恢复

---

## 2. 功能与交互点

## 2.1 启动 service

入口：

```bash
opencc serve
```

相关能力：

- 启动本地持久化服务
- 维护 service lockfile
- 建立 session registry
- 接受 create / inspect / attach / stop 等请求

## 2.2 停止 service

入口：

- 终止 `opencc serve` 进程

相关能力：

- 停止所有 live runtime
- 保留 session transcript
- 保留 session metadata / index
- 允许后续 restart 后继续恢复 session

## 2.3 创建 session

入口：

```bash
opencc session create
```

可选参数至少包括：

- `--cwd`
- `--permission-mode`
- `--model`
- `--effort`

相关能力：

- 创建一个新的 service session
- 分配 session id
- 建立对应的 transcript / metadata
- 初始化 session 级设置

## 2.4 查看 session 列表

入口：

```bash
opencc session list
```

相关能力：

- 列出当前 service 认知范围内的 session
- 显示 session 的恢复状态
- 在 service restart 后继续列出可恢复 session

## 2.5 查看 session 详情

入口：

```bash
opencc session inspect <sessionId>
```

相关能力：

- 查看 indexed 状态
- 查看 live 状态
- 查看 session 级设置
- 查看恢复后的状态一致性

## 2.6 attach 到 session

入口：

```bash
opencc attach <sessionId>
```

相关能力：

- attach 到 live session
- restore 后 attach 到非 live session
- 进入交互式 session 界面
- 建立实时输出流
- 回放最近上下文

## 2.7 reattach 到 session

入口：

- 对已创建且之前 attach 过的 session 再次执行：

```bash
opencc attach <sessionId>
```

相关能力：

- 恢复之前 session 的交互状态
- 显示最近历史
- 保持 session 级设置

## 2.8 停止单个 session

入口：

```bash
opencc session stop <sessionId>
```

相关能力：

- 停止该 session 的 live runtime
- 保留 transcript 与 metadata
- 允许后续恢复或 resume

## 2.9 service restart 后恢复 session

入口：

- 重新启动：

```bash
opencc serve
```

- 再执行：

```bash
opencc session list
opencc attach <sessionId>
```

相关能力：

- 重新建立可恢复 session 的 service registry
- 通过 attach 恢复 session

## 2.10 原生 resume

入口：

```bash
opencc resume <sessionId>
```

相关能力：

- 在不经过 service attach 的情况下，直接通过 transcript 恢复 session

## 2.11 多 session 并存

场景：

- 同时创建多个 session
- 为不同 session 指定不同的 `permissionMode` / `model` / `effort`
- 交替 attach / reattach / restart

相关能力：

- 独立保存每个 session 的设置
- 独立恢复每个 session 的设置
- 不发生串扰

---

## 3. 各交互点的需求

## 3.1 service 启动要求

### 3.1.1 service 启动后必须可被其他命令发现

- 必须写入 service lockfile
- 其他命令必须能通过 lockfile 找到当前 service

### 3.1.2 service 启动后必须能识别可恢复 session

- 如果已有可恢复 session index，restart 后必须继续纳管这些 session

## 3.2 service 停止要求

### 3.2.1 service stop 后 session 不得消失

- 停止 live runtime
- 保留 transcript
- 保留 metadata / index
- 不得把可恢复 session 当作已删除 session

### 3.2.2 service stop 后 `session list` 仍需可用

- 只要 session 仍可恢复，`opencc session list` 仍必须显示这些 session

### 3.2.3 service stop 后原生 resume 必须可用

- 只要 transcript 仍在，`opencc resume <sessionId>` 必须可用

## 3.3 session create 要求

### 3.3.1 新 session 必须有稳定身份

- 必须生成 session id
- 必须建立对应 transcript
- 必须建立对应 metadata / index

### 3.3.2 新 session 必须有明确默认设置

若未显式传以下参数，也必须有明确值：

- `permissionMode`
- `model`
- `effort`

### 3.3.3 显式设置必须落盘

若创建时显式指定了以下参数，必须持久化：

- `permissionMode`
- `model`
- `effort`

## 3.4 session list 要求

### 3.4.1 list 必须反映可恢复 session

- live session 必须显示
- non-live 但可恢复的 session 也必须显示

### 3.4.2 service restart 后 list 不得清空可恢复 session

- service restart 后，已存在 transcript / metadata 的 session 必须仍可见

## 3.5 session inspect 要求

### 3.5.1 inspect 必须能区分 indexed 与 live

输出应至少区分：

- indexed
- live

### 3.5.2 inspect 必须反映 session 级设置

至少包括：

- `permissionMode`
- `model`
- `effort`

## 3.6 attach / reattach 要求

### 3.6.1 attach 必须直接进入目标 session

- attach 后直接进入目标 session
- 不出现 onboarding / 初始 setup / 首次欢迎流程

### 3.6.2 attach 必须处理不同 session 状态

#### `running`
- 直接 attach 到 live runtime
- 显示实时输出

#### `idle-live`
- 直接 attach
- 显示当前状态与最近上下文

#### `idle-unloaded`
- 先 restore
- 再 attach

#### `stopped-by-service`
- 先 restore
- 再 attach

#### session 不存在
- 直接失败
- 不闪现空 TUI

### 3.6.3 reattach 后必须看到完整最近历史

最近消息回放至少包含：

- user prompt
- assistant 输出
- result / error

### 3.6.4 reattach 后 session 级设置必须保持原值

必须保持原值的字段包括：

- `permissionMode`
- `model`
- `effort`

验收标准：

- reattach 后的值等于该 session 创建或上次持久化时的原值

### 3.6.5 attach UI 必须反映目标 session 的真实状态

attach 后 UI 必须展示目标 session 的真实：

- permission mode
- model
- effort
- 最近消息
- 当前状态

## 3.7 session stop 要求

### 3.7.1 停止单个 session 时只影响该 session

- 停止目标 session 的 live runtime
- 不影响其他 session

### 3.7.2 停止后仍需可恢复

- transcript 保留
- metadata 保留
- attach / resume 路径仍然可用

## 3.8 service restart 后恢复要求

### 3.8.1 restart 后必须重新建立 session registry

- 可恢复 session 必须重新进入 service 可见范围

### 3.8.2 restart 后 attach 必须仍可工作

- `opencc attach <sessionId>` 必须仍可恢复 session

### 3.8.3 restart 后设置必须保持原值

以下字段在 restart 前后必须一致：

- `permissionMode`
- `model`
- `effort`

## 3.9 native resume 要求

### 3.9.1 session transcript 必须兼容原生 resume

- service session 产生的 transcript 必须可被 `opencc resume <sessionId>` 直接使用

## 3.10 多 session 隔离要求

### 3.10.1 多个 session 的设置必须独立保存

每个 session 独立保存：

- `permissionMode`
- `model`
- `effort`

### 3.10.2 attach 到某个 session 时不得污染其他 session

- attach A 不得改写 B 的设置
- attach B 不得改写 A 的设置

### 3.10.3 service restart 后仍需保持隔离

- restart 前后的设置隔离行为必须一致

## 3.11 索引一致性要求

### 3.11.1 `server-sessions.json` 必须保持合法 JSON

### 3.11.2 并发更新不能写坏 index

### 3.11.3 transcript 与 index 必须一致

- transcript 仍存在的可恢复 session，index 中也必须保持可恢复记录

### 3.11.4 index 不得误删 session

- 非 live 状态不能被误判为“应删除”

---

## 4. 验收标准

## 4.1 生命周期验收

1. 创建 session
2. 提交一个需要持续执行的任务
3. 退出前端
4. 稍后重新 attach
5. 确认任务仍在继续或已完成

## 4.2 reattach 历史验收

1. 创建 session
2. 发 prompt
3. 收到 assistant 输出
4. 退出前端
5. 重新 attach
6. 确认可见：
   - user prompt
   - assistant 输出
   - result

## 4.3 默认值验收

1. 创建 session，不显式传 `permissionMode/model/effort`
2. 检查 indexed / live / attach UI
3. 确认三者一致，且值明确

## 4.4 显式设置原值保持验收

1. 创建 session，显式指定：
   - `permissionMode`
   - `model`
   - `effort`
2. detach 并 reattach
3. service restart 后再 attach
4. 确认设置始终等于原值

## 4.5 多 session 隔离验收

1. 创建两个 session：A/B
2. 给 A/B 指定不同的：
   - `permissionMode`
   - `model`
   - `effort`
3. 交替 attach A/B
4. service restart 后再次交替 attach
5. 确认 A/B 设置互不污染

## 4.6 service restart 验收

1. 创建多个 session
2. service stop
3. service restart
4. `opencc session list`
5. `opencc attach <sessionId>`
6. 确认 session 可见且可恢复

## 4.7 native resume 验收

1. 创建 session
2. service stop
3. 执行 `opencc resume <sessionId>`
4. 确认可恢复
