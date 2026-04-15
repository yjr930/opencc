# OpenCC

OpenCC 是一个基于 Claude Code 架构演化出来的 CLI 项目。

它保留了原有的交互式终端、Agent、Tool、Task、MCP 等主体框架，同时补上了面向多推理后端的能力，重点包括：

- OpenAI-compatible API 接入
- ChatGPT / Codex OAuth 登录
- `/provider` / `/backend` / `/model` 的运行时切换
- `opencc` 可执行名与独立 release 产物

功能说明见：[`docs/opencc-key-features.md`](./docs/opencc-key-features.md)

## 主要特性

- **多 Provider**：Anthropic、Bedrock、Vertex、Foundry、OpenAI-compatible、ChatGPT/Codex OAuth
- **多 Backend**：可在 settings 中配置多个 OpenAI-compatible backend，并通过 `/backend` 切换
- **模型切换**：`/model` 根据当前 Provider 工作
- **认证扩展**：除了 Anthropic 登录，还支持 ChatGPT OAuth 链路

## 常用命令

在 `opencc/` 目录执行：

```bash
# 构建
bun run build.ts

# 开发模式
PATH="$HOME/.bun/bin:$PATH" bun src/entrypoints/cli.tsx

# 运行构建产物
node dist/opencc.js

# 生成 release bundle
node ./scripts/build-release.mjs
```

## 关键目录

```text
opencc/
├── src/        # 源码
├── docs/       # 文档
├── scripts/    # 构建/发布脚本
├── dist/       # 构建产物
├── build.ts    # 构建入口
└── package.json
```

## 建议优先阅读

- `src/constants/branding.ts`
- `src/entrypoints/cli.tsx`
- `src/utils/inferencePreferences.ts`
- `src/services/api/openai-adapter.ts`
- `src/services/oauth/openaiChatgpt.ts`
- `docs/opencc-key-features.md`

## 说明

- `src/` 是源码事实来源
- `dist/` 是构建产物，不建议直接维护
- 当前项目和参考版 Claude Code 的主要分叉点，集中在 Provider / Backend / Auth / Model 这几条主线上
