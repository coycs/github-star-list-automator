# StarForge

English | [简体中文](README.zh-CN.md)

StarForge uses AI to forge GitHub starred repositories into a reviewable organization plan, then writes that plan to GitHub Star Lists through the GitHub GraphQL User Lists API.

![StarForge hero](docs/images/starforge-hero.png)

The project has one main workflow:

1. Fetch starred repositories.
2. Use AI / an agent to generate the temporary `data/taxonomy.ai.json` file and assign existing starred repositories to new categories.
3. Convert the AI classification result into a reviewable, writable local plan.
4. Run a dry run first.
5. Write to GitHub only after `--yes` is provided.

AI only generates the taxonomy file and the classification result for existing starred repositories. It does not create GitHub Lists and does not modify repository assignments directly.

![StarForge workflow](docs/images/starforge-workflow.png)

## Requirements

- Node.js 20+
- PowerShell 7+
- GitHub token
- Electron desktop dependencies installed by `pnpm install`

GraphQL reads and writes for Star Lists require a GitHub token. Use a classic token:

- Open GitHub `Settings` -> `Developer settings` -> `Personal access tokens` -> `Tokens (classic)`.
- Select the `user` scope when creating the token.
- After generating the token, write it to `GITHUB_TOKEN` in `.env`.

## Installation

```powershell
Set-Location <your StarForge project directory>
pnpm install
Copy-Item .env.example .env
```

Fill in `.env`:

```text
GITHUB_TOKEN=ghp_xxx
GITHUB_USERNAME=your-github-username
```

If you use an API provider to generate the taxonomy file, also fill in:

```text
AI_API_KEY=your-ai-provider-key
AI_API_BASE=https://api.openai.com/v1
AI_MODEL=your-model-name
AI_CATEGORY_COUNT_LIMIT=1-20
```

`AI_API_BASE` supports OpenAI-compatible `/v1` endpoints.
`AI_CATEGORY_COUNT_LIMIT` is the category-count guardrail in `min-max` format. AI decides the final category count from the topic density of your starred repositories, but the count must stay inside this range.
The staged taxonomy sample size and batch size are calculated automatically from the number of starred repositories, so daily use does not require manual tuning.
For advanced overrides, set `AI_TAXONOMY_SAMPLE_SIZE` and `AI_TAXONOMY_BATCH_SIZE`.

## Quick Start

Default workflow for all starred repositories:

```powershell
pnpm run fetch
pnpm taxonomy:prompt
pnpm taxonomy:generate --provider codex-sdk
pnpm plan
pnpm apply
```

`apply` reads the current GitHub Lists in real time and does not require a local Lists cache.

After the dry-run output looks right, write the changes for real:

```powershell
pnpm apply --yes
```

## Desktop App

Start the Electron desktop app in development mode:

```powershell
pnpm electron
```

Build the Windows desktop release:

```powershell
pnpm desktop:dist
```

Output directory:

- `release/`

Files suitable for GitHub Release Assets:

- `StarForge-<version>-win-x64.exe`: Windows x64 installer

If you only want to verify the packaged directory structure without creating an installer:

```powershell
pnpm desktop:pack
```

The desktop app and CLI share the same workflow in `src/appWorkflow.ts`. Development mode reads and writes `.env` plus `data/` process files under the current project. The installed app reads and writes the Electron user data directory, which defaults to `%APPDATA%\StarForge` on Windows.

The desktop app supports:

- Configure local `.env`.
- Fetch starred repositories.
- Preview the two-stage taxonomy prompt.
- Generate AI taxonomy.
- Show live stage progress while generating taxonomy, with the option to stop the current task. A stopped task will not write a partial taxonomy file.
- Generate the review plan.
- Dry-run GraphQL writes.
- Write to GitHub Lists only after explicit confirmation.

The renderer only calls the main process through IPC exposed by preload. It does not read tokens, access the file system, or call GitHub directly.

## Fetch Data

Fetch starred repositories:

```powershell
pnpm run fetch
```

Output:

- `data/stars.raw.json`

If GitHub GraphQL occasionally returns `502`, rerun `pnpm run fetch`. When `GITHUB_TOKEN` is configured, StarForge uses GraphQL. Without a token, but with `GITHUB_USERNAME`, it falls back to REST.

## Preview AI Prompts

Preview the actual content sent to AI without spending tokens:

```powershell
pnpm taxonomy:prompt
```

Output:

- `data/taxonomy.prompt.txt`

The prompt preview contains two stages:

- Stage 1: generate category definitions from a representative sample only.
- Stage 2: show the shape of the first repository-assignment prompt. During a real run, this stage uses the category definitions generated in stage 1.

Repository details use TSV:

```text
id
full_name
description
language
topics
```

During assignment, the model only outputs short ids and `listName`; StarForge restores each id to `owner/repo` locally. This avoids asking AI to emit a huge `repos` array when there are many stars.

The prompt includes fixed Chinese classification preferences: categories should be easy to retrieve later, `listName` must be short and English, categories should stay small and stable, only clearly repeated themes should become their own categories, and `Review` remains the fallback category. AI decides the category count from topic density; StarForge only enforces `AI_CATEGORY_COUNT_LIMIT` as the hard guardrail, defaulting to `1-20`.

## Generate Taxonomy

API provider:

```powershell
pnpm taxonomy:generate --provider api
```

Codex SDK provider:

```powershell
pnpm taxonomy:generate --provider codex-sdk
```

Output:

- `data/taxonomy.ai.json`

Generation has two steps:

1. Select a representative sample automatically from the total repository count and generate stable category definitions.
2. Classify all repositories in automatic batches. AI only returns short ids and target `listName` values.

![StarForge two-stage AI taxonomy](docs/images/starforge-ai-taxonomy.png)

StarForge merges all batches locally and still writes the complete `data/taxonomy.ai.json` file.

`data/taxonomy.ai.json` is a local generated result and is not recommended for public commits. It only keeps the fields GitHub Lists actually need:

```json
{
  "categories": [
    {
      "listName": "AI / LLM",
      "description": "AI applications, LLM development, agents, RAG, model calls, and inference projects; ordinary automation or general frontend frameworks that are not AI-related should not be placed here.",
      "repos": ["owner/repo"]
    }
  ]
}
```

Provider notes:

- `api`: uses `AI_API_KEY`, `AI_API_BASE`, and `AI_MODEL` to call an OpenAI-compatible `/v1/chat/completions` endpoint.
- `codex-sdk`: uses `@openai/codex-sdk` to start a local Codex agent. By default it reuses local Codex authentication and configuration. `CODEX_API_KEY` and `CODEX_BASE_URL` can override that behavior.

The SDK provider runs in the system temporary directory by default, puts starred repository summaries directly into the prompt, and does not read the project `.env`.
The SDK provider prints short progress messages in the terminal, such as thread startup, turn start, and final message received. The default timeout is 600 seconds.

The category-definition stage only sends the representative sample. The batch-assignment stage only sends the current batch of repositories. Each batch uses an independent request so the full star list is not pushed into one prompt.

## Generate Plan

After `data/taxonomy.ai.json` has been generated:

```powershell
pnpm plan
```

Output:

- `data/plan.json`

To adjust classifications, edit `data/taxonomy.ai.json` directly and rerun `pnpm plan`. Review the dry run before writing anything to GitHub.

`pnpm plan` no longer guesses categories again from keywords, languages, or topics. It only reads the exact `repos` assignments in the taxonomy file. Repositories missing from every `repos` array are placed in `Review` and marked as `not-in-taxonomy`.

## Write GitHub Lists

Dry run first:

```powershell
pnpm apply
```

Real write:

```powershell
pnpm apply --yes
```

By default, writes are full rebuilds: StarForge deletes all Star Lists under the current GitHub user, creates new private Lists from `listDefinitions` in `data/plan.json`, and then assigns repositories to their target Lists.

The only write parameter is `--yes`. Without it, `apply` is always a dry run.

## Adjust Taxonomy

Edit:

```text
data/taxonomy.ai.json
```

Each category supports:

- `listName`: the GitHub List name to create or match. It must be English.
- `description`: the description shown on the GitHub List. It should clearly explain the boundary of the List.
- `repos`: repositories assigned to this List by AI, using `owner/repo`.

After editing, regenerate the plan:

```powershell
pnpm plan
```

## Changelog

Important changes are recorded in [CHANGELOG.md](CHANGELOG.md).

## Verification

```powershell
pnpm typecheck
pnpm test
pnpm run build
pnpm desktop:dist
```
