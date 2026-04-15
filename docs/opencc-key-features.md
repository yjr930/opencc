# OpenCC 主要新增能力

相对参考版 Claude Code，OpenCC 的改动重点并不在于大范围重写，而是在原有 CLI / Agent / MCP 框架上增加了几项明确的新能力。

## 1. Provider 管理

OpenCC 把推理后端抽象成了可切换的 provider，并补上了对应的交互式管理能力。

主要点：
- 新增 `/provider`
- 新增 `/backend`
- `/model` 会跟随当前 provider 工作
- 支持在 settings 中配置多个 OpenAI-compatible backend

这一部分是 OpenCC 最核心的新增 feature。

相关文件：
- `src/utils/inferencePreferences.ts`
- `src/commands/provider/provider.tsx`
- `src/commands/backend/backend.tsx`
- `src/components/ProviderPicker.tsx`
- `src/components/BackendPicker.tsx`
- `src/utils/settings/types.ts`

## 2. 支持 ChatGPT / Codex OAuth

OpenCC 在 Anthropic 登录链路之外，增加了 ChatGPT / Codex 的 OAuth 登录支持。

主要点：
- 浏览器 OAuth 登录
- token 持久化与刷新
- `/login` / `/logout` 对应分支处理
- 与 OpenAI provider 模式打通

相关文件：
- `src/services/oauth/openaiChatgpt.ts`
- `src/commands/login/login.tsx`
- `src/commands/logout/logout.tsx`
- `src/cli/handlers/auth.ts`

## 3. Lane 权限模式

OpenCC 新增了 `lane` 权限模式，使其更适合本地开发场景中的低打扰工作流。

主要点：
- 只对高风险行为要求审批，大多数操作默认允许
- 高风险范围聚焦在：
  - 联网
  - 删除
  - `.git` 修改，git 历史改写 / 仓库破坏性操作
  - 系统目录写入
- 工作目录默认allow
- 工作区外目录按目录维度授权：
  - 普通外部目录首次访问 ask (`~/.claude/**` 默认直接放行)
  - 授权后后续访问可直接放行

相关文件：
- `docs/lane-permission-mode.md`
- `src/utils/permissions/laneMode.ts`
- `src/tools/BashTool/bashPermissions.ts`
- `src/utils/permissions/pathValidation.ts`

## 4. UI 和品牌产物的轻量调整

除了功能扩展，OpenCC 还做了一些轻量的产品化调整：

- 品牌名称改为 `Claude Code (OpenCC)`
- CLI 命令名改为 `opencc`
- 构建产物改为 `opencc.js` / `opencc`
- UI 中增加 provider / model 的显示与选择入口

相关文件：
- `src/constants/branding.ts`
- `src/entrypoints/cli.tsx`
- `build.ts`
- `scripts/build-release.mjs`
- `src/components/InferenceModelPicker.tsx`
- `src/components/PromptInput/PromptInputFooter.tsx`
- `src/utils/status.tsx`

## 总结

OpenCC 的新增 feature 可以概括成四类：

1. **Provider 管理**
2. **ChatGPT / Codex OAuth 支持**
3. **Lane 权限模式**
4. **UI、品牌和发布产物的轻量调整**

其余大部分 CLI 主体架构仍然沿用了参考版 Claude Code。