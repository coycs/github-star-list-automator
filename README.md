<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="StarForge forges crowded GitHub stars into reviewable Lists, with AI-assisted taxonomy and a dry-run safety gate">
</p>

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <code>Node.js 20+</code> · <code>TypeScript</code> · <code>Electron</code> · <code>GitHub GraphQL</code> · <code>dry-run by default</code>
</p>

StarForge turns an unstructured collection of GitHub stars into a classification plan you can inspect, edit, and preview before anything changes on GitHub.

AI has one bounded job: propose categories and assign already-starred repositories. StarForge restores repository names locally, validates every assignment, builds a reviewable plan, and keeps the real write locked behind `pnpm apply --yes`.

<p align="center">
  <img src="./assets/readme/workflow.svg" width="100%" alt="StarForge fetches stars, creates an AI taxonomy, builds a local review plan, previews the GraphQL changes, and writes only after apply --yes">
</p>

## Why StarForge

- **Review before write** — taxonomy and GraphQL operations become local JSON artifacts before they can affect GitHub
- **Bounded AI output** — two-stage classification uses representative samples, independent batches, and short repository ids
- **Safe by default** — `pnpm apply` is always a dry run; only `pnpm apply --yes` writes
- **One workflow, two interfaces** — the CLI and Electron app share the same orchestration in `src/appWorkflow.ts`
- **No hidden reclassification** — `pnpm plan` follows the exact `repos` assignments in the taxonomy file

## Quick start

### 1. Install

Requirements: Node.js 20+, pnpm, PowerShell 7+, and a classic GitHub token with the `user` scope.

```powershell
pnpm install
Copy-Item .env.example .env
```

Add your credentials to `.env`:

```dotenv
GITHUB_TOKEN=ghp_xxx
GITHUB_USERNAME=your-github-username
```

If taxonomy generation uses an OpenAI-compatible API provider, also configure:

```dotenv
AI_API_KEY=your-ai-provider-key
AI_API_BASE=https://api.openai.com/v1
AI_MODEL=your-model-name
```

### 2. Forge a plan

```powershell
pnpm run fetch
pnpm taxonomy:prompt
pnpm taxonomy:generate --provider codex-sdk
pnpm plan
pnpm apply
```

The final command previews the GraphQL operations without writing them.

### 3. Review, then apply

Inspect `data/taxonomy.ai.json`, `data/plan.json`, and the dry-run output. When all three look correct:

```powershell
pnpm apply --yes
```

> [!CAUTION]
> The real-write path performs a full rebuild: it deletes the current user's existing Star Lists, creates the Lists defined by the plan, and assigns repositories again. Run the dry run first.

## How the taxonomy stays manageable

<p align="center">
  <img src="./assets/readme/taxonomy.svg" width="100%" alt="A representative sample defines categories, all repositories are assigned in independent batches with short ids, and the results are merged and validated locally">
</p>

1. **Define** — StarForge selects a representative sample and asks AI for stable category definitions
2. **Assign** — every starred repository is classified in independent batches; the model returns only `id` and `listName`
3. **Merge** — StarForge restores `owner/repo`, deduplicates assignments, validates coverage, and writes the complete taxonomy locally

Category names must be short English labels. Ambiguous or missing assignments fall back to `Review`. AI chooses the number of categories from the collection's topic density while `AI_CATEGORY_COUNT_LIMIT` enforces a hard range.

## Generated artifacts

| File | Role | Commit it? |
| --- | --- | --- |
| `data/stars.raw.json` | Fetched starred repositories | No |
| `data/taxonomy.prompt.txt` | Preview of the two AI stages | No |
| `data/taxonomy.ai.json` | Categories and exact repository assignments | No |
| `data/plan.json` | Reviewable GitHub Lists write plan | No |

To adjust a result, edit `data/taxonomy.ai.json`, rerun `pnpm plan`, then preview again with `pnpm apply`.

## Providers

```powershell
# Reuse local Codex authentication and configuration
pnpm taxonomy:generate --provider codex-sdk

# Use an OpenAI-compatible /v1/chat/completions endpoint
pnpm taxonomy:generate --provider api
```

The Codex SDK provider runs in the system temporary directory and does not read the project's `.env`. `CODEX_API_KEY` and `CODEX_BASE_URL` are optional overrides for local Codex configuration.

## Configuration

| Variable | Required | Purpose |
| --- | --- | --- |
| `GITHUB_TOKEN` | For GraphQL | Read and write GitHub Star Lists |
| `GITHUB_USERNAME` | Optional | REST fallback username when no token is set |
| `AI_API_KEY` | API provider | Authenticate the taxonomy request |
| `AI_API_BASE` | API provider | OpenAI-compatible `/v1` endpoint |
| `AI_MODEL` | API provider | Model used for taxonomy generation |
| `AI_CATEGORY_COUNT_LIMIT` | Optional | Category-count guardrail, default `1-20` |
| `AI_TAXONOMY_SAMPLE_SIZE` | Advanced | Override the automatic representative sample size |
| `AI_TAXONOMY_BATCH_SIZE` | Advanced | Override the automatic assignment batch size |
| `CODEX_API_KEY` | Optional | Override local Codex authentication |
| `CODEX_BASE_URL` | Optional | Override the local Codex endpoint |

Keep `.env` local. Never commit tokens, API keys, or private endpoints.

## Desktop app

The Electron app exposes the same fetch → classify → plan → preview → apply workflow with local settings, progress reporting, and task cancellation.

```powershell
# Development
pnpm electron

# Windows x64 installer
pnpm desktop:dist

# Packaged directory only
pnpm desktop:pack
```

Development mode stores `.env` and process files in the project. Installed builds use Electron's user data directory, normally `%APPDATA%\StarForge` on Windows. The renderer talks only through the preload IPC bridge; it cannot read tokens, access the filesystem, or call GitHub directly.

## Architecture and safety boundary

```text
src/
├── appWorkflow.ts       shared CLI and Electron orchestration
├── aiTaxonomy.ts        prompts, schemas, parsing, and validation
├── classifier.ts        exact taxonomy-to-plan conversion
├── githubGraphql.ts     GitHub GraphQL reads and writes
├── cli.ts               minimal command routing
├── electron/            main process and preload security bridge
└── renderer/            desktop UI without secret or filesystem access
```

StarForge never lets AI create, delete, or edit GitHub Lists directly. The model only produces local classification data; deterministic application code owns validation, planning, dry-run output, and the explicit write.

## Development

```powershell
pnpm typecheck
pnpm test
pnpm run build
```

For the complete release history, see [CHANGELOG.md](./CHANGELOG.md). The project is available under the [MIT License](./LICENSE).
