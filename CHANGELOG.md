# Changelog

English | [简体中文](CHANGELOG.zh-CN.md)

All notable changes to this project are documented here.

The format follows Keep a Changelog, and version numbers follow the intent of semantic versioning.

## [Unreleased]

### Changed

- README now defaults to English, with `README.zh-CN.md` as the Chinese documentation.
- CHANGELOG now defaults to English, with `CHANGELOG.zh-CN.md` as the Chinese changelog.
- README changelog links now point to the matching language-specific changelog.

## [0.2.0] - 2026-07-08

### Added

- Renamed the project consistently to StarForge, and changed the CLI binary entry to `starforge`.
- Added README bitmap images covering the brand hero visual, workflow, and two-stage AI taxonomy mechanism.
- Added the `AI_CATEGORY_COUNT_LIMIT` environment variable to maintain AI category-count guardrails from one config, defaulting to `1-20`.
- Added automatic staged sizing, with advanced overrides through `AI_TAXONOMY_SAMPLE_SIZE` and `AI_TAXONOMY_BATCH_SIZE`.
- Added an Electron desktop app for configuring `.env`, running the full taxonomy workflow, viewing local status, and previewing writes.
- Added Electron Builder desktop packaging and Windows icon assets, supporting Windows x64 installers as GitHub Release Assets.
- Added `src/appWorkflow.ts` so the CLI and Electron main process share the same workflow orchestration.
- Added the ability to stop the current desktop task. When AI taxonomy generation is stopped, provider requests are aborted and partial taxonomy files are not written.
- Added the shared AI Agent instruction entry `AGENTS.md`.
- Added the project changelog `CHANGELOG.md`.

### Changed

- Simplified the CLI to fixed files and fixed environment-variable flows, keeping only the necessary `taxonomy:generate --provider` and `apply --yes` parameters.
- Converted the CLI into a thin entry point that delegates workflow logic to `src/appWorkflow.ts`.
- Removed the old incremental apply mode, cleanup command, small-batch trial parameter, custom input/output path parameters, prompt stdout parameter, model override parameter, timeout parameter, and quiet parameter.
- AI taxonomy no longer requires exactly `6-10` categories. AI now decides the category count from the topic density of starred repositories.
- AI taxonomy changed from one full prompt to a two-stage workflow: generate category definitions from a representative sample first, then classify all repositories by short id in batches.
- Staged taxonomy sample size and batch size are now inferred automatically from the total repository count, so daily use no longer requires manual sizing.
- `taxonomy:prompt` now outputs the category-definition prompt and a first-batch assignment prompt example, instead of one full classification prompt.
- Prompt generation, Codex SDK output schema constraints, taxonomy normalization validation, and CLI prompt preview now all use the parsed `AI_CATEGORY_COUNT_LIMIT` range.
- `taxonomy:generate` and `taxonomy:prompt` now print the active category-count guardrail, sample size, and batch size so users can confirm configuration.
- Electron taxonomy generation now shows real-time progress for category definition, batch assignment, merging, and file writing.
- Electron development mode now starts directly through the Electron CLI, removing the previous download-mirror startup script.
- Electron installed builds now save `.env` and `data/` process files in the user data directory, avoiding writes to the install directory.
- Deleting GitHub Star Lists no longer requests `deleteUserList.user`, avoiding GraphQL resource-limit pressure during full rebuilds.
- README now documents `AI_CATEGORY_COUNT_LIMIT`, AI-driven category-count selection, and more accurate command examples.
- Chinese documentation and comments now avoid sentence-final punctuation.
- User-facing and maintainer-facing English descriptions, logs, error messages, and test titles were changed to Chinese.

### Tests

- Added tests for AI category-count guardrails, single-category allowance, custom ranges, invalid range parsing, and schema constraint ranges.
- Added tests for staged prompts, short-id assignment cleaning, local merging, and batch schemas.
- Included Electron TypeScript entry points in `pnpm typecheck` and `pnpm run build` verification.
- Included desktop packaging output in `pnpm desktop:dist` verification.

## [0.1.0] - 2026-07-07

### Added

- Initialized the StarForge project.
- Supported fetching starred repositories through GitHub GraphQL or REST.
- Supported generating `data/taxonomy.ai.json` through an AI API provider.
- Supported generating taxonomy files with a local Codex agent through `@openai/codex-sdk`.
- Supported previewing taxonomy prompts and writing them to `data/taxonomy.prompt.txt`.
- Supported converting AI taxonomy files into the reviewable `data/plan.json`.
- Supported creating, deleting, and updating Star Lists through the GitHub GraphQL User Lists API.
- Supported dry runs by default, with real writes only when `--yes` is passed explicitly.
- Supported cleaning local process files: starred repositories, taxonomy files, plans, and prompts.
- Added TypeScript type checking and Node built-in tests.

### Changed

- Changed `apply` to perform a full rebuild of the current GitHub user's Star Lists by default: delete existing Lists, create new private Lists, and write repository assignments.

### Security

- Kept GitHub writes as dry runs by default to reduce accidental write risk.
- Ignored `.env`, local generated data, and log files by default.

### Tests

- Covered AI response JSON parsing, taxonomy normalization, English `listName` validation, prompt content, taxonomy plan generation, and GraphQL update planning.
