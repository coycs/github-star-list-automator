<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="StarForge 用 AI 辅助分类和试运行安全闸门，把杂乱的 GitHub Stars 锻造成可复核的 Lists">
</p>

<p align="center">
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <code>Node.js 20+</code> · <code>TypeScript</code> · <code>Electron</code> · <code>GitHub GraphQL</code> · <code>默认试运行</code>
</p>

StarForge 把无结构的 GitHub 收藏整理成可以检查、修改和预览的分类计划，在真正改动 GitHub 之前把决定权留给你。

AI 只承担一个边界清晰的任务：提出分类，并为已经收藏的仓库分配类别。StarForge 在本地还原仓库名、校验每条归属、生成可复核计划，并把真实写入锁在 `pnpm apply --yes` 后面。

<p align="center">
  <img src="./assets/readme/workflow.svg" width="100%" alt="StarForge 拉取 Stars，生成 AI 分类，构建本地复核计划，预览 GraphQL 变更，并且只在 apply --yes 后写入">
</p>

## 为什么用 StarForge

- **写入前可复核** — 分类结果和 GraphQL 操作会先成为本地 JSON 产物
- **AI 输出有边界** — 两阶段分类使用代表性样本、独立批次和短仓库 id
- **默认安全** — `pnpm apply` 永远是试运行，只有 `pnpm apply --yes` 才会写入
- **一套流程，两种入口** — CLI 和 Electron 共用 `src/appWorkflow.ts` 中的业务编排
- **不偷偷重分类** — `pnpm plan` 只遵循分类文件中 `repos` 的精确归属

## 快速开始

### 1. 安装

需要 Node.js 20+、pnpm、PowerShell 7+，以及具有 `user` scope 的经典 GitHub token。

```powershell
pnpm install
Copy-Item .env.example .env
```

在 `.env` 中填写：

```dotenv
GITHUB_TOKEN=ghp_xxx
GITHUB_USERNAME=你的GitHub用户名
```

如果使用兼容 OpenAI 的 API 服务生成分类，再配置：

```dotenv
AI_API_KEY=你的AI服务Key
AI_API_BASE=https://api.openai.com/v1
AI_MODEL=你的模型名
```

### 2. 锻造计划

```powershell
pnpm run fetch
pnpm taxonomy:prompt
pnpm taxonomy:generate --provider codex-sdk
pnpm plan
pnpm apply
```

最后一条命令只预览 GraphQL 操作，不会真实写入。

### 3. 复核后执行

检查 `data/taxonomy.ai.json`、`data/plan.json` 和试运行输出。三者都符合预期后再执行：

```powershell
pnpm apply --yes
```

> [!CAUTION]
> 真实写入采用全量重建：先删除当前用户已有的 Star Lists，再创建计划中定义的 Lists，最后重新分配仓库。务必先执行试运行。

## 分类过程为什么可控

<p align="center">
  <img src="./assets/readme/taxonomy.svg" width="100%" alt="代表性样本先定义分类，全部仓库再以短 id 分批归类，最终在本地合并并校验结果">
</p>

1. **定义** — StarForge 选择代表性样本，让 AI 生成稳定的分类定义
2. **归类** — 全部收藏仓库按独立批次处理，模型只返回 `id` 和 `listName`
3. **合并** — StarForge 在本地还原 `owner/repo`、去重、校验覆盖并写出完整分类

分类名必须是简短英文。不确定或缺失的归属会进入 `Review`。AI 根据收藏项目的主题密度决定分类数量，`AI_CATEGORY_COUNT_LIMIT` 负责限制硬范围。

## 本地产物

| 文件 | 作用 | 是否提交 |
| --- | --- | --- |
| `data/stars.raw.json` | 拉取到的收藏仓库 | 否 |
| `data/taxonomy.prompt.txt` | 两阶段 AI 提示词预览 | 否 |
| `data/taxonomy.ai.json` | 分类定义与仓库精确归属 | 否 |
| `data/plan.json` | 可复核的 GitHub Lists 写入计划 | 否 |

要调整分类，可以编辑 `data/taxonomy.ai.json`，重新运行 `pnpm plan`，再用 `pnpm apply` 预览。

## 服务提供方

```powershell
# 复用本机 Codex 认证和配置
pnpm taxonomy:generate --provider codex-sdk

# 使用兼容 OpenAI 的 /v1/chat/completions 接口
pnpm taxonomy:generate --provider api
```

Codex SDK 服务提供方默认在系统临时目录运行，不读取项目 `.env`。`CODEX_API_KEY` 和 `CODEX_BASE_URL` 只用于覆盖本机 Codex 配置。

## 配置

| 变量 | 是否必需 | 用途 |
| --- | --- | --- |
| `GITHUB_TOKEN` | GraphQL 流程 | 读取和写入 GitHub Star Lists |
| `GITHUB_USERNAME` | 可选 | 未设置 token 时用于 REST 兜底 |
| `AI_API_KEY` | API 服务提供方 | 认证分类请求 |
| `AI_API_BASE` | API 服务提供方 | 兼容 OpenAI 的 `/v1` 接口 |
| `AI_MODEL` | API 服务提供方 | 生成分类时使用的模型 |
| `AI_CATEGORY_COUNT_LIMIT` | 可选 | 分类数量护栏，默认 `1-20` |
| `AI_TAXONOMY_SAMPLE_SIZE` | 高级覆盖 | 覆盖自动计算的代表性样本数 |
| `AI_TAXONOMY_BATCH_SIZE` | 高级覆盖 | 覆盖自动计算的归类批大小 |
| `CODEX_API_KEY` | 可选 | 覆盖本机 Codex 认证 |
| `CODEX_BASE_URL` | 可选 | 覆盖本机 Codex 接口 |

`.env` 只保存在本地，不要提交 token、API key 或私有 endpoint。

## 桌面应用

Electron 桌面端提供同一套“拉取 → 分类 → 计划 → 预览 → 写入”流程，并支持本地配置、进度显示和终止任务。

```powershell
# 开发模式
pnpm electron

# Windows x64 安装包
pnpm desktop:dist

# 只生成打包目录
pnpm desktop:pack
```

开发模式把 `.env` 和过程文件保存在项目目录。安装版使用 Electron 用户数据目录，Windows 默认为 `%APPDATA%\StarForge`。Renderer 只通过 preload IPC 桥通信，不能读取 token、访问文件系统或直接调用 GitHub。

## 架构与安全边界

```text
src/
├── appWorkflow.ts       CLI 和 Electron 共用的业务编排
├── aiTaxonomy.ts        提示词、结构约束、解析与校验
├── classifier.ts        分类文件到计划的精确转换
├── githubGraphql.ts     GitHub GraphQL 读取与写入
├── cli.ts               极简命令路由
├── electron/            主进程和 preload 安全桥
└── renderer/            不接触密钥和文件系统的桌面界面
```

StarForge 不会让 AI 直接创建、删除或修改 GitHub Lists。模型只生成本地分类数据，确定性的应用代码负责校验、计划、试运行输出和显式写入。

## 开发验证

```powershell
pnpm typecheck
pnpm test
pnpm run build
```

完整版本记录见 [CHANGELOG.zh-CN.md](./CHANGELOG.zh-CN.md)。项目使用 [MIT License](./LICENSE)。
