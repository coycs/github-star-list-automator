# 更新日志

[English](CHANGELOG.md) | 简体中文

本项目的所有重要变更都会记录在这里。

格式参考 Keep a Changelog，版本号遵循语义化版本的意图。

## [未发布]

### 变更

- README 改为英文默认入口，并新增 `README.zh-CN.md` 作为中文文档。
- CHANGELOG 改为英文默认入口，并新增 `CHANGELOG.zh-CN.md` 作为中文更新日志。
- README 的更新日志链接改为指向对应语言的更新日志。

## [0.2.0] - 2026-07-08

### 新增

- 项目统一命名为 StarForge，CLI 二进制入口改为 `starforge`。
- 新增 README 位图配图，覆盖品牌主视觉、工作流程和两阶段 AI 分类机制。
- 新增 `AI_CATEGORY_COUNT_LIMIT` 环境变量，用一个配置统一维护 AI 分类数量护栏，默认 `1-20`。
- 新增自动分阶段规模计算，并允许用 `AI_TAXONOMY_SAMPLE_SIZE` 和 `AI_TAXONOMY_BATCH_SIZE` 做高级覆盖。
- 新增 Electron 桌面端，支持配置 `.env`、运行完整分类流程、查看本地状态和执行写入预览。
- 新增 Electron Builder 桌面端打包配置和 Windows 图标资源，支持生成 Windows x64 安装包作为 GitHub Release Assets。
- 新增 `src/appWorkflow.ts`，让 CLI 和 Electron 主进程复用同一套业务流程编排。
- 新增桌面端当前任务终止能力，生成 AI 分类时会中止 provider 请求并避免写入半成品分类文件。
- 新增通用 AI Agent 规范入口 `AGENTS.md`。
- 新增项目更新日志 `CHANGELOG.md`。

### 变更

- CLI 简化为固定文件和固定环境变量流程，仅保留 `taxonomy:generate --provider` 与 `apply --yes` 两个必要参数。
- CLI 改为薄入口，具体流程委托给 `src/appWorkflow.ts`。
- 移除旧的增量 apply 模式、清理命令、小批量试跑参数、自定义输入输出路径参数、提示词直出参数、模型覆盖参数、超时参数和静默参数。
- AI 分类不再固定要求生成 `6-10` 个分类，改为让 AI 根据收藏项目的主题密度自行判断分类数量。
- AI 分类从一次性全量 prompt 改为两阶段流程：先用代表性样本生成分类定义，再按批次用短 id 给全部仓库归类。
- 分阶段分类的样本数和批大小默认按仓库总数自动推导，日常不再需要手动判断配置。
- `taxonomy:prompt` 改为输出分类定义提示词和首批归类提示词示例，不再输出单个全量归类 prompt。
- 提示词、Codex SDK 输出结构约束、分类归一化校验和 CLI 提示词预览统一使用 `AI_CATEGORY_COUNT_LIMIT` 解析后的范围。
- `taxonomy:generate` 和 `taxonomy:prompt` 会输出当前使用的分类数量护栏、样本数和批大小，方便确认配置是否生效。
- Electron 生成分类时会实时显示分类定义、批次归类、合并和文件写入进度。
- Electron 开发模式改为直接通过 Electron CLI 启动，移除旧的下载镜像启动脚本。
- Electron 安装版改为使用用户数据目录保存 `.env` 和 `data/` 过程文件，避免向安装目录写入。
- 删除 GitHub Star List 时不再请求 `deleteUserList.user`，避免全量重建阶段触发 GraphQL 资源限制。
- README 同步说明 `AI_CATEGORY_COUNT_LIMIT`、AI 自主判断分类数量，以及更准确的命令示例。
- 中文说明和注释统一不在句尾添加句号。
- 面向用户和维护者的英文说明、日志、错误信息和测试标题改为中文。

### 测试

- 补充 AI 分类数量护栏、单分类允许、自定义范围、无效范围解析和结构约束范围测试。
- 补充分阶段提示词、短 id 归类清洗、本地合并和分批 schema 测试。
- Electron 相关 TypeScript 入口纳入 `pnpm typecheck` 和 `pnpm run build` 验证。
- 桌面端打包产物纳入 `pnpm desktop:dist` 验证。

## [0.1.0] - 2026-07-07

### 新增

- 初始化 StarForge 项目。
- 支持通过 GitHub GraphQL 或 REST 拉取收藏仓库。
- 支持通过 AI API 服务提供方生成 `data/taxonomy.ai.json`。
- 支持通过 `@openai/codex-sdk` 使用本地 Codex agent 生成分类文件。
- 支持预览分类提示词，并输出到 `data/taxonomy.prompt.txt`。
- 支持把 AI 分类文件转换为可复核的 `data/plan.json`。
- 支持通过 GitHub GraphQL User Lists API 创建、删除和更新 Star Lists。
- 支持默认试运行，只有显式传入 `--yes` 才真实写入 GitHub。
- 支持清理本地过程文件：收藏仓库、分类文件、计划和提示词。
- 新增 TypeScript 类型检查和 Node 内置测试。

### 变更

- `apply` 默认改为全量重建当前 GitHub 用户下的 Star Lists：先删除现有 Lists，再创建新的私有 Lists 并写入仓库归属。

### 安全

- GitHub 写入默认保持试运行，降低误操作风险。
- `.env`、本地生成数据和日志文件默认忽略提交。

### 测试

- 覆盖 AI 响应 JSON 解析、分类归一化、英文 listName 校验、提示词内容、分类计划生成和 GraphQL 更新计划。
