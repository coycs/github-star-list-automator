# GitHub Star List Automator

把 GitHub Stars 先整理成可复核的分类计划，再通过 GitHub GraphQL User Lists API 写入新的 Star Lists。

项目主线只有一条：

1. 拉取 stars 和现有 Lists。
2. 用 AI / Agent 生成临时的 `data/taxonomy.ai.json`，同时把已有 stars 分配到新分类。
3. 本地把 AI 的归类结果转换成可复核、可写入的计划。
4. 先 dry-run。
5. 加 `--yes` 后才写入 GitHub。

AI 只负责生成 taxonomy 和现有 stars 的归类结果，不会创建 GitHub Lists，也不会修改仓库归属。

## 环境要求

- Node.js 20+
- PowerShell 7+
- GitHub token

GraphQL 读取和写入 Star Lists 需要 GitHub token。建议优先使用 fine-grained token，并授予：

- User permissions: `Starring` Read and write
- Repository permissions: `Metadata` Read-only

如果 fine-grained token 对 User Lists mutation 权限不足，再考虑 classic token。

## 安装

```powershell
Set-Location G:\develop\project\github-star-list-automator
pnpm install
Copy-Item .env.example .env
```

在 `.env` 中填入：

```text
GITHUB_TOKEN=ghp_xxx
GITHUB_USERNAME=你的GitHub用户名
```

如果使用 API provider 生成 taxonomy，再填：

```text
AI_API_KEY=你的AI服务Key
AI_API_BASE=https://api.openai.com/v1
AI_MODEL=你的模型名
```

`AI_API_BASE` 支持 OpenAI-compatible `/v1` 接口。

## 快速开始

默认处理全部 stars 的起步流程：

```powershell
pnpm fetch
pnpm taxonomy:prompt
pnpm taxonomy:generate --provider api
pnpm plan
pnpm apply --limit 5
```

如果想先查看并保存现有 GitHub Lists，可以单独运行：

```powershell
pnpm lists
```

taxonomy 生成不依赖 `data/lists.raw.json`，`apply` 也会实时读取 GitHub 上的 Lists。

确认 dry-run 输出符合预期后，再真实写入前 5 个：

```powershell
pnpm apply --limit 5 --yes
```

## 数据拉取

拉取 starred repositories：

```powershell
pnpm fetch
```

输出：

- `data/stars.raw.json`

如果 GitHub GraphQL 偶发 `502`，可以先小批量试跑：

```powershell
pnpm fetch --max-pages 1
```

也可以用 REST 兜底拉取 stars：

```powershell
pnpm fetch --method rest
```

拉取现有 GitHub Lists：

```powershell
pnpm lists
```

输出：

- `data/lists.raw.json`

## 预览 AI Prompt

先看实际会发给 AI 的内容，不消耗 token：

```powershell
pnpm taxonomy:prompt
```

输出：

- `data/taxonomy.prompt.txt`

直接打印到终端：

```powershell
pnpm taxonomy:prompt --stdout
```

最简单模式的仓库明细只发送：

```text
full_name
description
```

prompt 会附带固定的中文分类偏好：分类要方便找回、`listName` 必须英文且简短、类别少而稳，只有明显重复的主题才单独成类。

## 生成 Taxonomy

API provider：

```powershell
pnpm taxonomy:generate --provider api
```

Codex SDK provider：

```powershell
pnpm taxonomy:generate --provider codex-sdk
```

输出：

- `data/taxonomy.ai.json`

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

Provider 说明：

- `api`：使用 `AI_API_KEY`、`AI_API_BASE`、`AI_MODEL` 调 OpenAI-compatible `/v1/chat/completions`。
- `codex-sdk`：使用 `@openai/codex-sdk` 启动本地 Codex agent。默认复用本机 Codex 认证/配置，也可用 `CODEX_API_KEY`、`CODEX_BASE_URL` 覆盖。

SDK provider 默认在系统临时目录运行，把 stars 摘要直接放进 prompt，不读取项目 `.env`。
SDK provider 会在终端打印简短进度，例如 thread started、turn started、received final message。若不想显示进度，可加 `--quiet`。默认 600 秒超时，可用 `--timeout-seconds 0` 关闭超时。

prompt 固定使用 TSV，只发送 `full_name` 和 `description`，默认包含全部 stars，不做截取。

## 生成分类计划

当 `data/taxonomy.ai.json` 已生成后：

```powershell
pnpm plan
```

输出：

- `data/plan.json`

如需调整归类，直接编辑 `data/taxonomy.ai.json` 后重新运行 `pnpm plan`。写入 GitHub 前先用 dry-run 复核将要变更的仓库。

`pnpm plan` 不再用关键词、语言或 topics 重新猜分类，只读取 taxonomy 里的 `repos` 精确分配。没有出现在任何 `repos` 里的仓库会进入 `Review`，并标记为 `not-in-taxonomy`。

## 写入 GitHub Lists

先 dry-run：

```powershell
pnpm apply --limit 5
```

真实执行：

```powershell
pnpm apply --limit 5 --yes
```

更稳妥的批量写入：

```powershell
pnpm apply --skip-flagged --limit 30 --yes
```

常用参数：

- `--limit 5`：只处理前 5 个，适合试跑。
- `--only <categoryId>`：只处理某个分类。`categoryId` 由 `listName` 自动派生，例如 `AI / LLM / Agent` -> `ai-llm-agent`。
- `--start-from owner/repo`：从某个仓库继续。
- `--skip-create-lists`：不创建缺失 Lists。
- `--private-lists`：创建缺失 Lists 时设为 private。
- `--skip-flagged`：跳过 archived、stale、低元数据、未出现在 taxonomy 中等需复核项。
- `--yes`：真实写入。没有这个参数永远是 dry-run。

写入时会先读取现有 Lists 和成员关系，然后按 plan 覆盖每个仓库的 List 归属：保留目标 List，移除该仓库上的其他旧 List 归属。不会删除整个 GitHub List 对象。

## 调整 Taxonomy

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

## 清空过程文件

清理生成的过程文件：

```powershell
pnpm clean
```

清理范围只包括本工具生成的过程文件：

- `data/stars.raw.json`
- `data/lists.raw.json`
- `data/taxonomy.ai.json`
- `data/plan.json`
- `data/taxonomy.prompt.txt`

不会删除 `.env`、`node_modules`、源码、测试或 `pnpm-lock.yaml`。

## 验证

```powershell
pnpm typecheck
pnpm test
```
