# AI Agent 规范

本文件是本仓库的 AI Agent 工作规范。Codex 等工具进入本项目时都应优先遵循这里的约定。

## 项目概览

`StarForge` 用于把 GitHub 收藏项目整理成可复核的 GitHub Star Lists 计划，并通过 GitHub GraphQL User Lists API 写入 Lists。

主流程：

1. 拉取收藏仓库到 `data/stars.raw.json`。
2. 用 AI 生成 `data/taxonomy.ai.json`，包含 List 分类和每个仓库的精确归属。
3. 生成 `data/plan.json` 供复核。
4. 默认试运行预览 GraphQL 变更。
5. 只有显式加 `--yes` 才真正写入 GitHub。

AI 只负责生成分类文件和仓库归类，不应直接创建、删除或修改 GitHub Lists。

## 技术栈

- Node.js 20+
- TypeScript ESM
- pnpm
- Commander CLI
- Electron 桌面端
- Node 内置 `node:test`
- PowerShell 7+

## 常用命令

```powershell
pnpm install
pnpm typecheck
pnpm test
pnpm run build
pnpm electron
pnpm desktop:dist
pnpm run fetch
pnpm taxonomy:prompt
pnpm taxonomy:generate --provider codex-sdk
pnpm taxonomy:generate --provider api
pnpm plan
pnpm apply
```

真实写入 GitHub 只能使用：

```powershell
pnpm apply --yes
```

## 环境变量

从 `.env.example` 复制 `.env`，不要提交 `.env`。

主要变量：

- `GITHUB_TOKEN`：GraphQL 读取和写入 Star Lists 所需 token。
- `GITHUB_USERNAME`：可选；为空时 GraphQL 拉取当前认证用户的 stars。
- `AI_API_KEY`、`AI_API_BASE`、`AI_MODEL`：API 分类服务提供方使用。
- `AI_CATEGORY_COUNT_LIMIT`：AI 分类数量护栏，格式为 `最少-最多`，默认 `1-20`。
- `AI_TAXONOMY_SAMPLE_SIZE`：可选高级覆盖；第一阶段用于生成分类定义的代表性样本数，默认按仓库总数自动计算。
- `AI_TAXONOMY_BATCH_SIZE`：可选高级覆盖；第二阶段每批归类的仓库数量，默认按仓库总数自动计算。
- `CODEX_API_KEY`、`CODEX_BASE_URL`：仅在 `--provider codex-sdk` 且需要覆盖本机 Codex 配置时使用。

不得把真实 token、API key、私有 endpoint 或 `.env` 内容写入代码、测试、文档或提交信息。

## 生成文件

以下文件是本地流程产物，通常不应作为稳定源文件维护：

- `data/stars.raw.json`
- `data/taxonomy.ai.json`
- `data/plan.json`
- `data/taxonomy.prompt.txt`

如果修改了提示词相关逻辑，可以运行 `pnpm taxonomy:prompt` 重新生成本地预览。

## 代码约定

- 保持 TypeScript 严格、直接、可读。
- 优先复用现有模块边界：
  - `src/appWorkflow.ts`：CLI 和 Electron 共用的业务流程编排。
  - `src/cli.ts`：命令行入口和参数解析，业务流程应委托给 `src/appWorkflow.ts`。
  - `src/electron/`：Electron 主进程和 preload 安全桥。
  - `src/renderer/`：桌面端界面，不直接访问 token、文件系统或 GitHub。
  - `src/aiTaxonomy.ts`：AI 提示词、结构约束、分类响应解析和校验。
  - `src/classifier.ts`：把分类文件转为计划。
  - `src/githubGraphql.ts`：GitHub GraphQL 读取和写入。
  - `src/io.ts`、`src/env.ts`：文件和环境变量工具。
- 不要引入新依赖，除非现有标准库或项目依赖明显不足。
- 不要把业务规则散落到多个入口；提示词、结构约束、归一化校验应使用同一来源的配置。
- 处理结构化数据时使用 JSON/对象逻辑，不要用脆弱字符串替换。
- 修改 CLI 输出时保持简洁，便于在 PowerShell 里阅读。
- CLI 保持极简，只维护固定文件路径和固定环境变量流程；除 `taxonomy:generate --provider` 与 `apply --yes` 外，不新增命令参数。
- Electron 主进程只能通过 `src/appWorkflow.ts` 调用业务能力；Renderer 只能通过 preload 暴露的 IPC 调用主进程。
- 桌面端配置保存到本地 `.env`，不得把 token、API key 或私有 endpoint 写入代码、测试、文档或提交信息。
- 所有面向用户或维护者的说明、注释、日志、错误信息和测试标题使用中文。
- 代码中的中文字符串结尾不要添加句号。

## 注释规范

- 类型、接口、导出函数和承担模块边界职责的常量，应补充简短中文注释，说明它们在业务流程中的角色，而不是逐字解释字段或语法。
- 关键变量需要注释时，优先说明它承载的业务含义、生命周期或安全边界，例如“虚拟 Lists 只用于试运行计算，不触碰 GitHub 远端”。
- 关键逻辑块前应写意图注释，说明为什么这样做、保护了什么不变量、避免了什么副作用；不要把每一行代码翻译成自然语言。
- 分阶段 AI 分类、GraphQL 写入、默认试运行、全量重建、环境变量解析、数据归一化和去重校验等流程，应保留注释说明输入输出边界和失败处理策略。
- 注释应跟随代码演进同步更新。改动行为时必须检查相邻注释是否仍准确，不能留下和实现相反的历史说明。
- 注释用简体中文，保持短句，结尾不加句号。英文专有名词、环境变量、命令、文件名和 JSON 字段名保留原文。
- 不写空泛注释，例如“设置变量”“遍历数组”“返回结果”。如果代码本身已经清楚，只在存在业务约束、非显然原因或安全边界时补充注释。
- 测试中的注释应只解释测试夹具、边界条件或回归背景；测试标题本身优先承担行为说明。

## AI 分类规则

- `listName` 必须是英文、简短、直观、容易记忆。
- 分类应按用途和使用场景组织，避免按细小技术差异过度拆分。
- 分类数量由 AI 根据收藏项目主题密度自行判断，但必须落在 `AI_CATEGORY_COUNT_LIMIT` 范围内。
- 分类生成分两阶段：先用代表性样本生成分类定义，再按批次让 AI 用短 id 分配仓库。
- 归类阶段 AI 只输出 `id` 和 `listName`，本地负责把短 id 还原为 `owner/repo` 并合并结果。
- 每个输入仓库必须且只能出现在一个 `category.repos` 数组中。
- 不确定、信息不足或临时兴趣放到 `Review`。
- 结果 JSON 只保留 GitHub Lists 真正需要的信息：`listName`、`description`、`repos`。

## 安全与副作用

- 默认避免真实外部写操作。
- GitHub Lists 写入必须保持试运行默认行为，只有用户明确要求或命令显式带 `--yes` 才执行。
- 不要自动删除用户数据、重置 git、覆盖 `.env` 或修改未请求的生成结果。
- 如果工作树已有用户改动，必须保留并围绕它们工作。

## 测试要求

改动后按影响范围运行：

```powershell
pnpm typecheck
pnpm test
```

涉及提示词、分类结构约束或归一化校验时，至少补充或更新 `test/ai-taxonomy.test.ts`。

涉及 GraphQL plan 或 apply 行为时，检查 `test/graphql-plan.test.ts`，并优先保持试运行安全边界。

## 文档要求

用户可见行为、命令、环境变量、流程边界变化时，同步更新 `README.md`、`.env.example` 和 `CHANGELOG.md`。

如果新增 Agent 约定，只改本文件；其他工具专用入口文件应尽量引用本文件，避免重复维护。
