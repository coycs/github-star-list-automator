# StarForge

[English](README.md) | 简体中文

用 AI 把 GitHub 收藏项目锻造成可复核的分类计划，再通过 GitHub GraphQL User Lists API 写入新的 Star Lists。

![StarForge 主视觉](docs/images/starforge-hero.png)

项目主线只有一条：

1. 拉取收藏项目。
2. 用 AI / Agent 生成临时的 `data/taxonomy.ai.json`，同时把已有收藏项目分配到新分类。
3. 本地把 AI 的归类结果转换成可复核、可写入的计划。
4. 先试运行。
5. 加 `--yes` 后才写入 GitHub。

AI 只负责生成分类文件和现有收藏项目的归类结果，不会创建 GitHub Lists，也不会修改仓库归属。

![StarForge 工作流程](docs/images/starforge-workflow.png)

## 环境要求

- Node.js 20+
- PowerShell 7+
- GitHub token
- Electron 桌面端运行依赖随 `pnpm install` 安装

GraphQL 读取和写入 Star Lists 需要 GitHub token。请使用经典 token：

- 打开 GitHub `Settings` -> `Developer settings` -> `Personal access tokens` -> `Tokens (classic)`。
- 新建 token 时勾选 `user` scope。
- 生成后把 token 写入 `.env` 的 `GITHUB_TOKEN`。

## 安装

```powershell
Set-Location <你的 StarForge 项目目录>
pnpm install
Copy-Item .env.example .env
```

在 `.env` 中填入：

```text
GITHUB_TOKEN=ghp_xxx
GITHUB_USERNAME=你的GitHub用户名
```

如果使用 API 服务提供方生成分类文件，再填：

```text
AI_API_KEY=你的AI服务Key
AI_API_BASE=https://api.openai.com/v1
AI_MODEL=你的模型名
AI_CATEGORY_COUNT_LIMIT=1-20
```

`AI_API_BASE` 支持 OpenAI-compatible `/v1` 接口。
`AI_CATEGORY_COUNT_LIMIT` 是分类数量护栏，格式为 `最少-最多`。AI 会在这个范围内根据收藏项目的主题密度自行判断实际分类数。
分阶段分类的样本数和批大小默认会按收藏仓库数量自动计算，不需要日常手动配置。
如果要高级覆盖，可以额外设置 `AI_TAXONOMY_SAMPLE_SIZE` 和 `AI_TAXONOMY_BATCH_SIZE`。

## 快速开始

默认处理全部收藏项目的起步流程：

```powershell
pnpm run fetch
pnpm taxonomy:prompt
pnpm taxonomy:generate --provider codex-sdk
pnpm plan
pnpm apply
```

`apply` 会实时读取 GitHub 上的 Lists，不需要本地缓存 Lists。

确认试运行输出符合预期后，再真实写入：

```powershell
pnpm apply --yes
```

## 桌面应用

开发模式启动 Electron 桌面端：

```powershell
pnpm electron
```

生成 Windows 桌面端 Release 产物：

```powershell
pnpm desktop:dist
```

输出目录：

- `release/`

可以上传到 GitHub Release Assets 的文件：

- `StarForge-<版本>-win-x64.exe`：Windows x64 安装包

如果只想验证打包后的目录结构，不生成安装包：

```powershell
pnpm desktop:pack
```

桌面端和 CLI 共用同一套 `src/appWorkflow.ts` 流程。开发模式读取和写入当前项目下的 `.env` 与 `data/` 过程文件；安装版读取和写入 Electron 用户数据目录，Windows 默认为 `%APPDATA%\StarForge`。

桌面端包含：

- 配置本地 `.env`。
- 拉取收藏仓库。
- 预览两阶段分类提示词。
- 生成 AI 分类。
- 生成分类时实时显示阶段进度，并可终止当前任务；终止后不会写入半成品分类文件。
- 生成复核计划。
- 试运行 GraphQL 写入。
- 显式确认后真实写入 GitHub Lists。

Renderer 只通过 preload 暴露的 IPC 调用主进程，不直接读取 token、访问文件系统或调用 GitHub。

## 数据拉取

拉取收藏仓库：

```powershell
pnpm run fetch
```

输出：

- `data/stars.raw.json`

如果 GitHub GraphQL 偶发 `502`，重新运行 `pnpm run fetch` 即可。配置了 `GITHUB_TOKEN` 时使用 GraphQL；没有 token 但配置了 `GITHUB_USERNAME` 时使用 REST 兜底。

## 预览 AI 提示词

先看实际会发给 AI 的内容，不消耗 token：

```powershell
pnpm taxonomy:prompt
```

输出：

- `data/taxonomy.prompt.txt`

提示词预览会包含两个阶段：

- 阶段 1：只用代表性样本生成分类定义。
- 阶段 2：展示第 1 批仓库归类提示词形态，真实运行时会使用阶段 1 生成的分类定义。

仓库明细使用 TSV：

```text
id
full_name
description
language
topics
```

模型在归类阶段只输出短 id 和 `listName`，程序再在本地还原为 `owner/repo`。这样 stars 很多时不会让 AI 一次性输出巨大的 `repos` 数组。

提示词会附带固定的中文分类偏好：分类要方便找回、`listName` 必须英文且简短、类别少而稳，只有明显重复的主题才单独成类，并保留 `Review` 兜底类。分类数量由 AI 根据收藏项目的主题密度自行判断，程序只用 `AI_CATEGORY_COUNT_LIMIT` 作为硬性护栏，默认 `1-20`。

## 生成分类文件

API 服务提供方：

```powershell
pnpm taxonomy:generate --provider api
```

Codex SDK 服务提供方：

```powershell
pnpm taxonomy:generate --provider codex-sdk
```

输出：

- `data/taxonomy.ai.json`

生成过程分为两步：

1. 按仓库总数自动选取代表性样本，生成稳定分类定义。
2. 按自动批大小分批归类全部仓库，AI 只返回短 id 和目标 `listName`。

![StarForge 两阶段 AI 分类机制](docs/images/starforge-ai-taxonomy.png)

程序会在本地合并所有批次，最终仍写出完整的 `data/taxonomy.ai.json`。

`data/taxonomy.ai.json` 是本地生成结果，不建议提交到公共仓库。它只保留 GitHub Lists 真正需要的信息：

```json
{
  "categories": [
    {
      "listName": "AI / LLM",
      "description": "AI 应用、LLM 开发、Agent、RAG、模型调用和推理相关项目；非 AI 的普通自动化或通用前端框架不要放这里。",
      "repos": ["owner/repo"]
    }
  ]
}
```

服务提供方说明：

- `api`：使用 `AI_API_KEY`、`AI_API_BASE`、`AI_MODEL` 调兼容 OpenAI 的 `/v1/chat/completions`。
- `codex-sdk`：使用 `@openai/codex-sdk` 启动本地 Codex agent。默认复用本机 Codex 认证/配置，也可用 `CODEX_API_KEY`、`CODEX_BASE_URL` 覆盖。

SDK 服务提供方默认在系统临时目录运行，把收藏项目摘要直接放进提示词，不读取项目 `.env`。
SDK 服务提供方会在终端打印简短进度，例如启动线程、开始回合、收到最终消息，默认 600 秒超时。

分类定义阶段只发送代表性样本，批量归类阶段发送当前批次仓库。每个批次使用独立请求，避免全量 stars 堆进同一个 prompt。

## 生成分类计划

当 `data/taxonomy.ai.json` 已生成后：

```powershell
pnpm plan
```

输出：

- `data/plan.json`

如需调整归类，直接编辑 `data/taxonomy.ai.json` 后重新运行 `pnpm plan`。写入 GitHub 前先用试运行复核将要变更的仓库。

`pnpm plan` 不再用关键词、语言或 topics 重新猜分类，只读取分类文件里的 `repos` 精确分配。没有出现在任何 `repos` 里的仓库会进入 `Review`，并标记为 `not-in-taxonomy`。

## 写入 GitHub Lists

先试运行：

```powershell
pnpm apply
```

真实执行：

```powershell
pnpm apply --yes
```

默认写入是全量重建：先删除当前 GitHub 用户下所有 Star Lists，再按 `data/plan.json` 里的 `listDefinitions` 新建私有 Lists，最后把仓库重新分配到目标 List。

唯一保留的写入参数是 `--yes`。没有这个参数永远是试运行。

## 调整分类文件

编辑：

```text
data/taxonomy.ai.json
```

每个分类支持：

- `listName`：将创建或匹配的 GitHub List 名称，必须使用英文。
- `description`：GitHub List 上能看到的描述，应该写清楚这个 List 的边界。
- `repos`：AI 已归类到这个 List 的仓库，使用 `owner/repo`。

修改后重新生成计划：

```powershell
pnpm plan
```

## 更新日志

重要变更记录在 [CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md)。

## 验证

```powershell
pnpm typecheck
pnpm test
pnpm run build
pnpm desktop:dist
```
