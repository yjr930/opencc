# Lane Permission Mode

## 概述

`lane` 是 OpenCC 的低打扰权限模式，目标是在本地开发工作流里尽量少弹审批，同时保留对少数高风险操作的明确拦截。

它的核心思路包括：

- **普通本地开发操作默认放行**
- **只有高风险行为才需要审批**
- **工作区外目录按目录维度授权，但 Claude 自身内部路径有只读 carve-out**
- **同一个需要审批的 tool / tool family 在 session 内应尽量复用授权**
- **旧的 fail-closed 解析结果只能作为 warning 或 fallback 信号**

当前实现的主裁决依据是“行为类型”，而非工具名枚举。因此它会同时覆盖中央权限入口，以及一部分已经把权限判断内嵌在工具实现里的文件类工具与 Bash 路径。

这让 `lane` 更适合 CLI-heavy 的开发方式，尤其是大量使用 Bash、本地脚本、构建命令和 git 读操作的场景。

---

## 1. Lane mode 的权限逻辑

### 1.1 默认原则

在 `lane` 下，系统优先把操作分成两类：

- **低风险本地操作**：直接允许
- **高风险操作**：要求审批

换句话说，`lane` 是一种 **默认 allow、少量高危 ask** 的模式。

### 1.2 哪些操作会直接放行

通常会直接放行的包括：

- 工作区内的普通文件读写
- 本地搜索与代码导航
- 本地 build / test / lint / script 执行
- 普通本地 Bash / Node / Python 命令
- 合法的多行脚本、heredoc、triple quotes、内嵌 Python / shell 片段
- 非破坏性的 git 读操作
- 读型 MCP 工具（例如 `search_code`、`read`、`query`、`list`、`get`、`fetch`）
- Claude 自身的内部本地读写路径（例如 `~/.claude/projects/**`、session memory、plans、tool-results、tasks、teams 等）
- 已经授权过的工作区外目录访问

当前实现里，下面这些已验证会在 lane 下直接 allow：

- `Read` / `Glob` / `Grep` / `LSP` 对工作区内路径的访问
- `Read` 对 `~/.claude/projects/**` 下项目记忆文件的访问，例如 `~/.claude/projects/.../memory/MEMORY.md`
- `codebase-memory-mcp.search_code` 这类带 read/search 语义的 MCP 工具
- lane 下的 ambiguous Bash / heredoc / triple-quote Bash；它们可以附带 warning，但不会仅因 legacy parser 信号而 ask

这里的关键是**操作行为是否属于普通本地开发行为**。只要它本质上是本地 read / search / run，就会优先按 lane 的默认 allow 处理。

同一个 tool / tool family 在 lane 下也不应重复弹审批：如果某类能力确实需要 ask，系统会优先给出 session 级授权建议，减少后续重复审批。

另外，lane 下的 warning 已通过结构化 permission warning 透传，不再依赖私有 input hack。

这里的关键是**它的行为是否属于普通本地开发行为**。只要它本质上是本地 read / search / run，就应该优先按 lane 的默认 allow 处理。

同一个 tool / tool 家族在 lane 下也不应重复弹审批：如果某类能力确实需要 ask，应该在 session 内形成可复用授权，减少后续重复 ask。

### 1.3 哪些操作需要审批

当前 `lane` 重点拦截以下几类高风险行为：

#### 1) 联网

  - `curl` / `wget`
  - `ssh` / `scp` / `sftp`
  - `git push` / `git fetch` / `git pull` / `git clone` / `git ls-remote`
  - 任意远端写操作或自动带高价值凭证的 shell / CLI 操作


#### 2) 删除

任何删除行为都需要审批，例如：

- `rm`
- `rmdir`
- `find ... -delete`
- `git clean`
- `git rm`

#### 3) `.git` 修改

对 `.git/**` 的写入需要审批。

这类操作不一定会破坏系统，但会直接影响仓库元数据和版本状态，因此在 `lane` 中被单独保护。

#### 4) git 历史改写 / 仓库破坏性操作

这类操作会改写历史或破坏仓库状态，因此需要审批，例如：

- `git rebase`
- `git reset`
- `git checkout`
- `git restore`
- `git commit --amend`
- `git branch -d/-D`
- `git tag -d`
- `git stash drop/pop/clear`

#### 5) 系统级文件写入

对系统级路径或用户环境关键配置文件的写入需要审批，例如：

- `/etc/**`
- `/usr/**`
- `/bin/**`
- `/sbin/**`
- `/System/**`
- `/Library/**`
- `~/.zshrc`
- `~/.bashrc`
- `~/.profile`
- `~/.ssh/**`
- `~/.gnupg/**`

#### 6) 工作区外目录首次访问

工作区外路径不等于高危；`lane` 会先区分：

- **`~/.claude/**`**：直接 allow
- **Claude 自身的内部只读路径**：直接 allow（例如 `~/.claude/projects/**`、plans、tool-results、tasks、teams）
- **敏感路径**：需要审批（例如 `~/.ssh/**`、`~/.gnupg/**`、shell rc、系统级目录）
- **普通外部目录**：首次 ask，之后按目录维度复用授权

对于需要 ask 的普通外部目录，这个审批仍然按**目录维度**处理：

- 第一次访问某个外部目录时 ask
- 用户同意后，把该目录加入当前 session 的允许目录集合
- 之后再访问这个目录下的内容就不需要重复审批

对于 MCP / fallback 这类不按目录建模的能力，lane 会优先给出 **session 级 tool grant** 建议，让同一个 tool / tool family 后续不重复 ask。

---

## 2. 大致的实现架构

`lane` 的实现建立在现有权限架构之上，并增加了一层**lane 专用的快速决策层**。

### 2.1 总体结构

`lane` 的正确实现应该是：**lane policy 先决策，旧权限系统后兜底**。

当前实现的主流程可以概括成：

1. 先执行显式 deny / ask rule（用户明确配置的规则仍然优先）
2. 进入 lane 的统一行为分类层
3. 如果 lane 已能判定 allow / ask，就以 lane 结果为准
4. 只有 lane 无法判断时，才回退到旧权限系统 / 旧安全检查

这意味着：

- `lane` 覆盖的不只是少数 fast path
- 旧的 fail-closed Bash / MCP / path 规则不应反向覆盖 lane 主策略
- 旧解析器与旧安全检查应降级为 fallback 或 warning 来源

需要注意的是，当前代码架构采用的是混合结构，实际包括：

- 一部分权限逻辑在 `src/utils/permissions/permissions.ts`
- 一部分文件权限逻辑已经下沉到各个 file-like tool 的 `checkPermissions()`
- Bash 有自己独立且更复杂的权限流

因此 lane 目前既在中央权限入口生效，也在 `Read` / `Write` / `Edit` / `NotebookEdit` 这些文件类工具边界上提前裁决，以保证真实 tool 调用路径与 lane 策略一致。

### 2.2 文件工具层

对于 `Read` / `Glob` / `Grep` / `Edit` / `Write` / `NotebookEdit` 这类文件工具，`lane` 主要做两件事：

- 判断目标路径是否属于已授权目录或 Claude 内部只读路径
- 判断目标写入是否触及高风险路径（例如 `.git` 或系统级文件）

如果都没有命中风险条件，就直接 allow。

其中：

- `Read` / `Write` / `Edit` / `NotebookEdit` 会在工具自身的 `checkPermissions()` 里先跑一次 lane classifier
- Claude 内部项目记忆路径（例如 `~/.claude/projects/**/memory/MEMORY.md`）在 lane 下已支持直接读写
- `Glob` / `Grep` / `LSP` 则仍通过共享文件权限逻辑走 lane

这样做的目的，是让 lane 能覆盖现有代码库里已经“半内嵌”在工具内部的文件权限判断，同时让真实 tool 调用路径与中央权限策略保持一致。

### 2.3 Bash 层

对于 Bash，`lane` 会先识别命令的效果，再决定是否回退到旧权限流：

- 是否联网
- 是否删除
- 是否是 git 历史改写/仓库破坏行为
- 是否写入 `.git`
- 是否写入系统级路径
- 是否首次访问工作区外目录

如果命中了这些高风险类别，就 ask；否则 allow。

为了尽量减少误判，Bash 这层会尽量复用已有的：

- shell 解析 / AST 结果
- 路径提取能力
- 现有 path validation 与安全检查

换句话说，`lane` 复用 Bash 现有权限基础设施，在更高层做风险分类。

当前行为还包括：

- lane 下 legacy ambiguous syntax / heredoc / misparse 结果不会直接 ask；系统会 allow，并附 warning
- default 模式仍保持原本更保守的 ask 行为

### 2.4 MCP 层

对于 MCP，lane 当前按工具语义分类，不按 server 白名单分类：

- `read/search/query/list/get/fetch` 语义 → allow
- `write/edit/update/delete/create/append/insert/modify/replace/rename/move/copy/send` 语义 → ask
- 无法分类的新 MCP 工具 → ask，并附带 session 级 tool grant suggestion

这让 `lane` 可以自然兼容像 `codebase-memory-mcp.search_code` 这样的读型 MCP 工具，同时避免第一次使用陌生 MCP tool 时反复打扰。

### 2.5 目录与 session grant 复用

工作区外目录首次访问继续复用现有的目录授权机制：

- ask 时给出目录级 suggestion
- 用户批准后把目录加入 session allowed directories
- 后续访问同目录直接 allow

而对于非目录型能力（例如 fallback permission、MCP 工具族、Bash tool family），lane 会优先给出 session 级 `addRules` suggestion，使首次审批后的授权在当前 session 内复用。

这让 `lane` 能自然嵌入现有 permission context，而不用把目录授权逻辑和 tool 授权逻辑再各自重写一遍。

### 2.6 warning 透传

lane 下的 warning 现在属于**权限决策元数据**，不再是工具输入的一部分。

也就是说：

- warning 来源于 lane decision
- warning 通过结构化 `warnings?: string[]` 从 permission allow decision 一路透传到 tool result
- 不再依赖向工具 input 注入私有字段

这样 warning 是否展示不再取决于某个具体工具是否保留了额外 input 字段，链路更稳定。

---

## 2.7 当前暂未完成项

截至当前状态，lane 的重构方向已经明确，但仍有一部分内容尚未正式收口：

1. **联网风险分层仍未完成**
   - 文档里已经定义了低/中/高风险联网能力的分类
   - 代码侧还没有把这套分类完整落地并做完端到端验证
   - 特别是 `WebSearch` 这类低风险联网读能力，当前只完成了设计和部分代码推进，尚未作为已完成能力对外宣称

2. **lane 的 Bash / MCP / core policy 任务仍在推进中**
   - Bash 复杂脚本场景已经能做到 `allow + warning`
   - MCP 的 read / non-read 分流也已有实现与局部验证
   - 但这些任务当前仍按“进行中”管理，还没有作为最终完成项收口

3. **联网行为的正式验收还没完成**
   - 还需要统一验证低风险联网读是否默认 allow
   - 还需要统一验证高风险联网操作是否继续 ask
   - 还需要把 session grant 的复用行为在联网场景下完整验证一遍

因此，阅读本文时应理解为：

- lane 的总体设计方向已经定型
- 一部分能力已经工作
- 但联网分层及其最终验收仍属于**未完成工作**

---

## 3. 设计取舍

`lane` 的取舍可以概括成：

- **优先减少打扰**
- **把审批集中到真正高风险的地方**
- **仍然保留现有硬安全边界**

它的取舍可以概括为：

- 避免“任何 Bash 都 ask”这一类过度保守的体验
- 避免把低风险本地开发行为误判成高风险
- 对真正高风险的联网、删除、系统写入、仓库破坏操作继续保留审批

因此它既不是完全保守的“全部联网都 ask”，也不是完全放开的“全部操作都 allow”，而是尽量贴近真实开发行为的低打扰策略层。

---

## 4. 总结

`lane` 模式的核心可以概括为三点：

1. **默认允许普通本地开发操作**
2. **仅对高风险行为要求审批**
3. **尽量复用 session 内已有授权，减少重复 ask**

从实现上看，它建立在现有 OpenCC 权限与 Bash / 路径 / MCP 校验能力之上，但联网分层与最终验收仍有未完成部分。 

---

## 5. 后续开发计划（暂停状态）

当前已暂停继续开发，后续恢复时建议按下面顺序推进：

1. 完成 lane core policy 的最终收口
2. 完成 Bash / MCP 重构任务的正式验收与关闭
3. 完成联网风险分层实现
4. 完成低风险联网读（如 `WebSearch`）的 lane allow 策略
5. 完成高风险联网操作的回归验证
6. 统一完成联网场景的端到端验证

该计划目前仅作为后续恢复开发时的起点。

---

## 6. 说明

本文档已经包含：

- 已完成设计
- 当前已知行为
- 暂未完成范围
- 暂停前的后续计划

在恢复开发前，不应把其中“联网分层”部分视为已经 fully shipped。 

---

## 7. 设计取舍补充

对于 lane，真正重要的是让权限策略与开发者心智保持一致：

- 普通本地开发应低打扰
- 高风险行为应明确审批
- 未完成部分应在文档里清楚标明

---

## 8. 总体状态

当前状态可总结为：

- **lane 基础重构已推进**
- **Bash / MCP / internal path 已有阶段性成果**
- **联网分层与最终验收暂未完成**
- **开发已暂停，等待后续继续**

---

## 9. 备注

如果后续恢复开发，应以最新 tasklist 和真实 CLI 验证结果为准，而不是只依据本文档的设计段落。

---

## 10. 完成度提示

目前本文中已经落地并验证过的能力，可以作为“当前行为”；
本文中标注为后续计划或暂未完成的部分，不应视为当前默认行为。

---

## 11. 文档范围

本文档既记录 lane 的目标设计，也记录当前实现状态，因此包含“设计意图”和“暂未完成项”两类内容。

---

## 12. 当前结论

lane 已经朝着按行为分类、低打扰开发模式推进，但还没有到所有子项都 fully complete 的状态。

---

## 13. 维护建议

后续每次恢复 lane 开发时，都建议先更新本文档中的“暂未完成项”与“后续开发计划”，再开始编码。

---

## 14. 状态标签

当前建议把 lane 理解为：

- **设计基本明确**
- **实现部分完成**
- **联网分层未完成**
- **开发暂停中**

---

## 15. 阅读建议

如果你只关心“当前已经能工作的能力”，优先看前文的已验证行为；
如果你关心“未来要补完什么”，优先看“当前暂未完成项”和“后续开发计划”。

---

## 16. 结束说明

本文档中的暂未完成标注，是为了避免把阶段性成果误解为已经全部完成。

---

## 3. 设计取舍

`lane` 的取舍可以概括成：

- **优先减少打扰**
- **把审批集中到真正高风险的地方**
- **仍然保留现有硬安全边界**

它的取舍可以概括为：

- 避免“任何 Bash 都 ask”这一类过度保守的体验
- 避免“全部本地操作都 YOLO”这一类完全放开的体验

目标状态是：

> 对大多数本地开发行为低打扰，对少数明显高风险操作明确审批。

---

## 4. 总结

`lane` 模式的核心可以概括为五点：

1. **默认允许普通本地开发操作**
2. **仅对高风险行为要求审批**
3. **`~/.claude/**` 与 Claude 内部只读路径（尤其是 `~/.claude/projects/**`）直接放行**
4. **同一个需要审批的 tool / tool family 优先复用 session 授权**
5. **legacy 解析器结果只作为 warning / fallback 信号**

从实现上看，它建立在现有 OpenCC 权限、文件权限体系、Bash 校验能力和 MCP 工具语义之上，目标是提供一层低打扰策略层。

当前如果要做端到端验证，建议至少覆盖：

- lane vs default 下的 ambiguous Bash / heredoc / triple quotes
- lane 下的 `codebase-memory-mcp.search_code`
- lane 下的 `~/.claude/projects/.../memory/MEMORY.md` 只读访问
- lane 下首次 ask 后的 session grant 复用
- lane 下 network / delete / `.git` write / system write / git history rewrite 仍然 ask
