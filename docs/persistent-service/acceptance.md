# opencc 持久化服务验收标准文档

## 1. 文档目标

本文档定义 opencc 持久化服务的详细验收标准。

本文档用于：

- 功能验收
- 回归验证
- 新增需求时扩展验收项

本文档与以下文档保持一致：

- `docs/persistent-service/requirements.md`
- `docs/persistent-service/architecture.md`

---

## 2. 验收原则

## 2.1 分层验证

每个功能点至少按以下层次验证：

1. create / command 层
2. indexed 层
3. live 层
4. attach init 层
5. 交互 UI 层
6. restart / resume 层（如适用）

## 2.2 验收结论要求

- 通过：有明确验证结果
- 失败：有明确失败点
- 未验证：单独标注，不计为通过

## 2.3 设置类验收原则

对于以下字段：

- `permissionMode`
- `model`
- `effort`

验收标准统一为：

- 最终值等于该 session 的原值或默认值

---

## 3. 验收项目录

## 3.1 service 级能力

- A-001 service 启动
- A-002 service 停止
- A-003 service restart

## 3.2 session 管理能力

- A-101 create session
- A-102 session list
- A-103 session inspect
- A-104 session stop

## 3.3 attach / reattach 能力

- A-201 attach live session
- A-202 attach unloaded session
- A-203 reattach recent history
- A-204 attach 不进入 onboarding
- A-205 attach 交互可用

## 3.4 设置持久化能力

- A-301 默认设置
- A-302 显式 permissionMode 持久化
- A-303 显式 model 持久化
- A-304 显式 effort 持久化
- A-305 reattach 后设置保持
- A-306 restart 后设置保持
- A-307 native resume 设置兼容性

## 3.5 多 session 隔离能力

- A-401 多 session permissionMode 隔离
- A-402 多 session model 隔离
- A-403 多 session effort 隔离
- A-404 restart 后隔离保持

## 3.6 可见性与索引能力

- A-501 list 不丢 session
- A-502 index 与 transcript 一致
- A-503 service stop 后 session 仍可见

## 3.7 原生 resume 能力

- A-601 native resume 可用
- A-602 transcript 与 resume 兼容

---

## 4. 详细验收项

## A-001 service 启动

### 目标

验证 `opencc serve` 可以成功启动并被其他命令发现。

### 步骤

1. 执行 `opencc serve`
2. 检查 service lockfile
3. 执行依赖 service 的命令，例如 `opencc session list`

### 通过标准

- service 进程存在
- lockfile 存在且字段完整
- 其他命令可发现该 service

---

## A-002 service 停止

### 目标

验证 service 停止后，live runtime 停止，session transcript 与 metadata 保留。

### 步骤

1. 启动 service
2. 创建至少一个 session
3. 停止 service
4. 检查 session index 与 transcript

### 通过标准

- live runtime 停止
- transcript 保留
- index 保留
- session 状态可恢复

---

## A-003 service restart

### 目标

验证 service restart 后，session 可见性恢复。

### 步骤

1. 启动 service
2. 创建多个 session
3. 停止 service
4. 重启 service
5. 检查 `session list`

### 通过标准

- restart 后可继续看到已有可恢复 session

---

## A-101 create session

### 目标

验证 create session 能建立稳定 session 身份。

### 步骤

1. 执行 `opencc session create`
2. 记录返回的 session id
3. inspect 该 session

### 通过标准

- 返回 session id
- indexed 存在
- live 存在
- transcript 已建立或可恢复

---

## A-102 session list

### 目标

验证 list 能反映可恢复 session。

### 步骤

1. 创建多个 session
2. 执行 `opencc session list`
3. 停止 service 后再次执行 `session list`
4. restart 后再次执行 `session list`

### 通过标准

- live session 可见
- stopped-by-service / idle-unloaded 等可恢复 session 可见
- 列表不错误清空

---

## A-103 session inspect

### 目标

验证 inspect 能反映 indexed 与 live 状态。

### 步骤

1. 创建 session
2. inspect
3. restart 后再次 inspect

### 通过标准

- 返回 `indexed`
- 返回 `live`
- 返回设置字段：`permissionMode/model/effort`

---

## A-104 session stop

### 目标

验证停止单个 session 只影响该 session，并保留恢复能力。

### 步骤

1. 创建多个 session
2. 停止其中一个 session
3. 检查其他 session
4. 检查目标 session 的 transcript / index / attach / resume

### 通过标准

- 只影响目标 session
- 目标 session 可恢复
- 其他 session 不受影响

---

## A-201 attach live session

### 目标

验证 attach live session 可直接进入交互。

### 步骤

1. 创建 session
2. attach 到该 session

### 通过标准

- 直接进入目标 session
- 可见当前状态
- 可建立交互输入与输出

---

## A-202 attach unloaded session

### 目标

验证 attach unloaded session 会先 restore 再 attach。

### 步骤

1. 创建 session
2. 让 session 进入 unloaded / stopped-by-service 状态
3. attach

### 通过标准

- 可成功 restore
- restore 后可进入 session

---

## A-203 reattach recent history

### 目标

验证 reattach 后可以看到最近上下文。

### 步骤

1. 创建 session
2. 发 prompt
3. 收到 assistant 输出
4. detach
5. reattach

### 通过标准

最近上下文至少包含：

- user prompt
- assistant 输出
- result / error

---

## A-204 attach 不进入 onboarding

### 目标

验证 attach 直接进入目标 session，不进入首次启动流程。

### 步骤

1. 创建 session
2. attach
3. detach
4. reattach

### 通过标准

- 不出现 onboarding
- 不出现首次 setup
- 不出现首次欢迎流程

---

## A-205 attach 交互可用

### 目标

验证 attach 后的真实交互可用。

### 步骤

1. attach 到 session
2. 发一条 prompt
3. 接收输出
4. 再次 reattach

### 通过标准

- 输入可提交
- 输出可见
- reattach 后交互继续可用

---

## A-301 默认设置

### 目标

验证新 session 在未显式传设置参数时仍有明确默认值。

### 步骤

1. 创建 session，不传 `permissionMode/model/effort`
2. 检查 indexed
3. 检查 live
4. attach 并检查 UI

### 通过标准

- 三层结果一致
- 值明确

---

## A-302 显式 permissionMode 持久化

### 目标

验证显式设置的 permissionMode 会持久化。

### 步骤

1. 创建 session，显式指定 `permissionMode`
2. inspect
3. attach
4. reattach
5. restart 后再次 inspect / attach

### 通过标准

- indexed / live / attach UI 均保持原值

---

## A-303 显式 model 持久化

### 目标

验证显式设置的 model 会持久化。

### 步骤

1. 创建 session，显式指定 `model`
2. inspect
3. attach
4. reattach
5. restart 后再次 inspect / attach

### 通过标准

- indexed / live / attach UI 均保持原值

---

## A-304 显式 effort 持久化

### 目标

验证显式设置的 effort 会持久化。

### 步骤

1. 创建 session，显式指定 `effort`
2. inspect
3. attach
4. reattach
5. restart 后再次 inspect / attach

### 通过标准

- indexed / live / attach UI 均保持原值

---

## A-305 reattach 后设置保持

### 目标

验证 reattach 后 session 级设置保持原值。

### 通过标准

字段至少包括：

- `permissionMode`
- `model`
- `effort`

---

## A-306 restart 后设置保持

### 目标

验证 restart 后 session 级设置保持原值。

### 通过标准

字段至少包括：

- `permissionMode`
- `model`
- `effort`

---

## A-307 native resume 设置兼容性

### 目标

验证 native resume 路径与 service session 兼容。

### 通过标准

- `opencc resume <sessionId>` 可恢复 session

---

## A-401 多 session permissionMode 隔离

### 目标

验证多个 session 的 permissionMode 相互独立。

### 步骤

1. 创建 A/B session
2. 设置不同 permissionMode
3. 交替 attach A/B
4. restart 后再次交替 attach

### 通过标准

- A/B 的 permissionMode 保持各自原值

---

## A-402 多 session model 隔离

### 通过标准

- A/B 的 model 保持各自原值

---

## A-403 多 session effort 隔离

### 通过标准

- A/B 的 effort 保持各自原值

---

## A-404 restart 后隔离保持

### 通过标准

- restart 前后的 session 隔离行为一致

---

## A-501 list 不丢 session

### 目标

验证 `session list` 不会错误丢失可恢复 session。

### 通过标准

- transcript 仍在的可恢复 session，list 仍可见

---

## A-502 index 与 transcript 一致

### 目标

验证 service index 与 transcript 保持一致。

### 通过标准

- transcript 存在时，index 中存在可恢复 entry

---

## A-503 service stop 后 session 仍可见

### 通过标准

- service stop 后 `session list` 仍显示可恢复 session

---

## A-601 native resume 可用

### 目标

验证 native resume 能恢复 service session。

### 通过标准

- `opencc resume <sessionId>` 成功恢复

---

## A-602 transcript 与 resume 兼容

### 通过标准

- transcript 可直接用于 native resume

---

## 5. 扩展方式

新增需求时，按以下方式扩展本文档：

1. 先在第 3 节补充新的验收项编号
2. 再在第 4 节新增对应详细验收项
3. 为每个新增验收项补充：
   - 目标
   - 步骤
   - 通过标准
