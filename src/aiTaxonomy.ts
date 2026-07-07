import os from "node:os";
import type { CategoryConfig, StarredRepo, Taxonomy } from "./types.js";

export type TaxonomyProvider = "api" | "codex-sdk";

/** AI 分类生成入口的运行参数，CLI 只从固定环境变量填充这些值 */
export interface AiTaxonomyOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  provider?: TaxonomyProvider;
  categoryCountLimit?: CategoryCountLimit;
  generationTuning?: TaxonomyGenerationTuning;
  onProgress?: (message: string) => void;
  /** Electron 终止任务会传入这个信号，生成流程必须在写文件前停止 */
  signal?: AbortSignal;
  codexApiKey?: string;
  codexBaseUrl?: string;
}

/** 分类数量护栏，AI 在这个闭区间内自行选择最终分类数 */
export interface CategoryCountLimit {
  min: number;
  max: number;
}

/** 分阶段分类的输入规模控制，避免一次性 prompt 和一次性输出过大 */
export interface TaxonomyGenerationTuning {
  sampleSize: number;
  batchSize: number;
}

/** 结构化提示词载荷，便于测试 prompt 内容而不直接匹配长字符串 */
export interface TaxonomyDefinitionPromptPayload {
  task: string;
  repoCount: number;
  sampleCount: number;
  categoryCountLimit: string;
  fallbackListName: string;
  userPreference: string[];
  repositories: PromptRepo[];
}

/** 批量归类提示词载荷，仓库使用短 id，让模型输出更轻 */
export interface TaxonomyAssignmentPromptPayload {
  task: string;
  batchIndex: number;
  batchCount: number;
  repoCount: number;
  categories: CategoryDefinition[];
  repositories: PromptRepo[];
}

/** 阶段 1 只生成 List 边界，不携带仓库归属 */
export interface CategoryDefinition {
  listName: string;
  description: string;
}

/** 发给模型的仓库摘要，id 是批量归类阶段的短引用 */
export interface PromptRepo {
  id: string;
  fullName: string;
  description: string;
  language: string;
  topics: string;
}

/** 阶段 2 模型只返回短 id 和目标分类名，fullName 由本地映射还原 */
export interface TaxonomyAssignment {
  id: string;
  listName: string;
}

/** OpenAI-compatible chat completions 的最小响应形状 */
interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
}

interface TaxonomyModelRequest {
  label: string;
  prompt: string;
  schema: Record<string, unknown>;
}

type TaxonomyJsonRequester = (request: TaxonomyModelRequest) => Promise<unknown>;

export const categoryCountLimitEnvName = "AI_CATEGORY_COUNT_LIMIT";
export const taxonomySampleSizeEnvName = "AI_TAXONOMY_SAMPLE_SIZE";
export const taxonomyBatchSizeEnvName = "AI_TAXONOMY_BATCH_SIZE";

/** 默认放宽到 1-20，让少量收藏和大量收藏都能由 AI 自己判断 */
const defaultCategoryCountLimit: CategoryCountLimit = {
  min: 1,
  max: 20
};

const reviewListName = "Review";

/** 固定分类偏好，和数量护栏一起组成 AI 的行为边界 */
const userTaxonomyPreference = [
  "分类要方便以后快速找回，优先按用途和使用场景分",
  "listName 必须使用英文，简短、直观、容易记忆",
  "类别要少而稳，不要因为细小差异创建太多 List",
  "优先保留常用大方向，只有明显重复出现的主题才单独成类",
  `必须保留 ${reviewListName} 类，用于不确定、信息不足或临时兴趣`
];

/** 根据 provider 分发到 API 或 Codex SDK 实现 */
export async function generateTaxonomy(repos: StarredRepo[], options: AiTaxonomyOptions): Promise<Taxonomy> {
  throwIfAborted(options.signal);
  return (options.provider ?? "api") === "codex-sdk" ? generateCodexSdkTaxonomy(repos, options) : generateApiTaxonomy(repos, options);
}

/** 通过 OpenAI-compatible chat completions 分阶段生成分类 */
export async function generateApiTaxonomy(repos: StarredRepo[], options: AiTaxonomyOptions): Promise<Taxonomy> {
  if (!options.apiKey) {
    throw new Error("API 服务提供方需要 apiKey");
  }

  if (!options.model) {
    throw new Error("API 服务提供方需要 model");
  }

  return generateStagedTaxonomy(repos, options, "api", (request) => requestApiJson(request, options));
}

/** 通过本机 Codex SDK 分阶段生成分类，适合复用本地 Codex 认证 */
export async function generateCodexSdkTaxonomy(repos: StarredRepo[], options: AiTaxonomyOptions): Promise<Taxonomy> {
  throwIfAborted(options.signal);
  logProgress(options, "codex-sdk：正在加载 SDK");
  const sdk = await importOptionalCodexSdk();

  const codex = new sdk.Codex({
    apiKey: options.codexApiKey,
    baseUrl: options.codexBaseUrl,
    env: sanitizedAgentEnv()
  });

  return generateStagedTaxonomy(repos, options, "codex-sdk", (request) => requestCodexJson(request, codex, options.model, options));
}

/** 构造分类定义提示词载荷，只取代表性样本，让模型先稳定设计 List 边界 */
export function buildTaxonomyDefinitionPromptPayload(
  repos: StarredRepo[],
  categoryLimit: CategoryCountLimit = defaultCategoryCountLimit,
  sampleSize = resolveTaxonomyGenerationTuning(repos.length).sampleSize
): TaxonomyDefinitionPromptPayload {
  const sorted = sortReposForPrompt(repos);
  const sample = selectRepresentativeRepos(sorted, sampleSize);

  return {
    task: "先设计实用的 GitHub Star Lists 分类定义，不要在这个阶段分配全部仓库",
    repoCount: repos.length,
    sampleCount: sample.length,
    categoryCountLimit: formatCategoryCountLimit(categoryLimit),
    fallbackListName: reviewListName,
    userPreference: userTaxonomyPreference,
    repositories: toPromptRepos(sample, 1)
  };
}

/** 把分类定义载荷格式化为最终发给 AI 的 TSV prompt */
export function formatTaxonomyDefinitionPrompt(payload: TaxonomyDefinitionPromptPayload): string {
  return [
    `任务：${payload.task}`,
    `仓库总数：${payload.repoCount}`,
    `本阶段样本数：${payload.sampleCount}`,
    `分类数量：自行选择最有用的数量，硬性范围 ${payload.categoryCountLimit}`,
    `必须包含兜底 listName：${payload.fallbackListName}`,
    '输出 JSON 结构：{"categories":[{"listName":"简短英文名称","description":"一句简洁说明"}]}',
    "规则：只设计分类定义，不要输出 repos 或 assignments；listName 必须使用英文；分类数量必须在硬性范围内；不要输出 id、topics、keywords、languages、priority、examples、whenToUse、notFor 或 negativeKeywords",
    "用户分类偏好：",
    ...payload.userPreference.map((item) => `- ${item}`),
    "仓库样本格式为 TSV，列名是 id、full_name、description、language、topics",
    "id\tfull_name\tdescription\tlanguage\ttopics",
    ...payload.repositories.map(formatPromptRepo)
  ].join("\n");
}

/** 构造单批仓库归类提示词载荷，分类定义来自上一阶段 */
export function buildTaxonomyAssignmentPromptPayload(
  repositories: PromptRepo[],
  categories: CategoryDefinition[],
  batchIndex: number,
  batchCount: number
): TaxonomyAssignmentPromptPayload {
  return {
    task: "根据固定分类定义，把当前批次每个仓库分配到唯一一个 listName",
    batchIndex,
    batchCount,
    repoCount: repositories.length,
    categories,
    repositories
  };
}

/** 把批量归类载荷格式化为最终发给 AI 的 TSV prompt */
export function formatTaxonomyAssignmentPrompt(payload: TaxonomyAssignmentPromptPayload): string {
  return [
    `任务：${payload.task}`,
    `批次：${payload.batchIndex}/${payload.batchCount}`,
    `本批仓库数：${payload.repoCount}`,
    '输出 JSON 结构：{"assignments":[{"id":"r1","listName":"AI Tools"}]}',
    "规则：每个输入 id 必须且只能出现一次；listName 只能使用分类定义中的名称；不确定时使用 Review；不要输出 full_name、description、reason 或额外字段",
    "分类定义：",
    ...payload.categories.map((category) => `- ${category.listName}: ${category.description}`),
    "仓库输入格式为 TSV，列名是 id、full_name、description、language、topics",
    "id\tfull_name\tdescription\tlanguage\ttopics",
    ...payload.repositories.map(formatPromptRepo)
  ].join("\n");
}

/** 预览命令输出阶段 1 的真实 prompt，以及阶段 2 的首批输入形态 */
export function buildTaxonomyPromptPreview(
  repos: StarredRepo[],
  categoryLimit: CategoryCountLimit = defaultCategoryCountLimit,
  tuning: TaxonomyGenerationTuning = resolveTaxonomyGenerationTuning(repos.length)
): string {
  const sorted = sortReposForPrompt(repos);
  const indexedRepos = toPromptRepos(sorted, 1);
  const batchCount = Math.max(1, Math.ceil(indexedRepos.length / tuning.batchSize));
  const firstBatch = indexedRepos.slice(0, tuning.batchSize);
  const definitionPrompt = formatTaxonomyDefinitionPrompt(buildTaxonomyDefinitionPromptPayload(sorted, categoryLimit, tuning.sampleSize));
  const assignmentPrompt = formatTaxonomyAssignmentPrompt(
    buildTaxonomyAssignmentPromptPayload(firstBatch, [sampleCategoryDefinition(), reviewCategoryDefinition()], 1, batchCount)
  );

  return [
    "阶段 1：分类定义提示词",
    definitionPrompt,
    "",
    "阶段 2：批量归类提示词示例",
    "真实运行会使用阶段 1 返回的分类定义；这里用示例分类展示第 1 批输入形态",
    assignmentPrompt
  ].join("\n");
}

/** 分类定义阶段使用的 JSON schema，和 normalize 使用同一个数量护栏 */
export function taxonomyDefinitionJsonSchema(categoryLimit: CategoryCountLimit = defaultCategoryCountLimit): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: ["categories"],
    properties: {
      categories: {
        type: "array",
        minItems: categoryLimit.min,
        maxItems: categoryLimit.max,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["listName", "description"],
          properties: {
            listName: { type: "string" },
            description: { type: "string" }
          }
        }
      }
    }
  };
}

/** 批量归类阶段使用的 JSON schema，要求每个输入 id 都有一个短输出 */
export function taxonomyAssignmentJsonSchema(batchSize: number): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: ["assignments"],
    properties: {
      assignments: {
        type: "array",
        minItems: batchSize,
        maxItems: batchSize,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "listName"],
          properties: {
            id: { type: "string" },
            listName: { type: "string" }
          }
        }
      }
    }
  };
}

/** 从模型回复中提取 JSON 对象，兼容纯 JSON、代码块和夹杂说明的回复 */
export function parseJsonObject(value: string): unknown {
  const trimmed = value.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    return JSON.parse(trimmed);
  }

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    return JSON.parse(fenced[1].trim());
  }

  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) {
    return JSON.parse(trimmed.slice(start, end + 1));
  }

  throw new Error("AI 响应没有包含 JSON 对象");
}

/** 清洗并校验 AI 输出，保证下游只处理稳定的 taxonomy 形状 */
export function normalizeAiTaxonomyResult(value: unknown, categoryLimit: CategoryCountLimit = defaultCategoryCountLimit): Taxonomy {
  const root = value as Partial<Taxonomy>;
  const rawCategories = root.categories;
  if (!Array.isArray(rawCategories)) {
    throw new Error("AI 响应必须包含 categories");
  }

  const categories = dedupeRepoAssignments(dedupeCategories(rawCategories.map(normalizeCategory).filter(Boolean) as CategoryConfig[]));
  validateCategoryCount(categories, categoryLimit);

  return { categories };
}

/** 清洗分类定义阶段输出，并在有空间时补齐 Review 兜底分类 */
export function normalizeTaxonomyDefinitions(value: unknown, categoryLimit: CategoryCountLimit = defaultCategoryCountLimit): CategoryDefinition[] {
  const root = value as { categories?: unknown };
  if (!Array.isArray(root.categories)) {
    throw new Error("AI 分类定义响应必须包含 categories");
  }

  const categories = ensureReviewCategory(dedupeCategoryDefinitions(root.categories.map(normalizeCategoryDefinition).filter(Boolean) as CategoryDefinition[]), categoryLimit);
  validateCategoryCount(categories, categoryLimit);
  return categories;
}

/** 清洗单批短 id 归类输出，缺失或无效分类会落入 Review */
export function normalizeTaxonomyAssignments(value: unknown, repositories: PromptRepo[], categories: CategoryDefinition[]): TaxonomyAssignment[] {
  const root = value as { assignments?: unknown };
  if (!Array.isArray(root.assignments)) {
    throw new Error("AI 批量归类响应必须包含 assignments");
  }

  const repoById = new Map(repositories.map((repo) => [repo.id, repo]));
  const listNameByKey = new Map(categories.map((category) => [normalizeListName(category.listName), category.listName]));
  const fallbackListName = findReviewCategory(categories)?.listName ?? categories[0]?.listName;
  if (!fallbackListName) {
    throw new Error("批量归类需要至少一个分类定义");
  }

  const assignments = new Map<string, TaxonomyAssignment>();
  for (const item of root.assignments) {
    const raw = item as Partial<TaxonomyAssignment>;
    const id = stringValue(raw.id);
    if (!repoById.has(id) || assignments.has(id)) {
      continue;
    }

    const listName = listNameByKey.get(normalizeListName(stringValue(raw.listName))) ?? fallbackListName;
    assignments.set(id, { id, listName });
  }

  for (const repo of repositories) {
    if (!assignments.has(repo.id)) {
      assignments.set(repo.id, { id: repo.id, listName: fallbackListName });
    }
  }

  return repositories.map((repo) => assignments.get(repo.id) as TaxonomyAssignment);
}

/** 把分类定义和所有批次归类结果合并成最终 taxonomy.ai.json 形状 */
export function mergeTaxonomyAssignments(
  categories: CategoryDefinition[],
  repositories: PromptRepo[],
  assignments: TaxonomyAssignment[],
  categoryLimit: CategoryCountLimit = defaultCategoryCountLimit
): Taxonomy {
  const repoById = new Map(repositories.map((repo) => [repo.id, repo]));
  const categoryByKey = new Map(
    categories.map((category) => [
      normalizeListName(category.listName),
      {
        listName: category.listName,
        description: category.description,
        repos: [] as string[]
      }
    ])
  );
  const fallbackCategory = findReviewCategory(categories) ?? categories[0];
  if (!fallbackCategory) {
    throw new Error("合并分类结果需要至少一个分类定义");
  }

  const seen = new Set<string>();
  for (const assignment of assignments) {
    if (seen.has(assignment.id)) {
      continue;
    }

    const repo = repoById.get(assignment.id);
    if (!repo) {
      continue;
    }

    const category = categoryByKey.get(normalizeListName(assignment.listName)) ?? categoryByKey.get(normalizeListName(fallbackCategory.listName));
    if (!category) {
      throw new Error(`找不到兜底分类：${fallbackCategory.listName}`);
    }

    category.repos.push(repo.fullName);
    seen.add(assignment.id);
  }

  for (const repo of repositories) {
    if (!seen.has(repo.id)) {
      const fallback = categoryByKey.get(normalizeListName(fallbackCategory.listName));
      if (!fallback) {
        throw new Error(`找不到兜底分类：${fallbackCategory.listName}`);
      }

      fallback.repos.push(repo.fullName);
    }
  }

  return normalizeAiTaxonomyResult({ categories: [...categoryByKey.values()] }, categoryLimit);
}

/** 解析形如 1-20 的分类数量环境变量 */
export function parseCategoryCountLimit(value: string | undefined, envName = categoryCountLimitEnvName): CategoryCountLimit {
  if (!value) {
    return defaultCategoryCountLimit;
  }

  const match = value.match(/^(\d+)\s*-\s*(\d+)$/);
  if (!match) {
    throw new Error(`${envName} 必须使用 "<min>-<max>" 格式，例如 "1-20"`);
  }

  const min = Number.parseInt(match[1], 10);
  const max = Number.parseInt(match[2], 10);
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 1 || max < min) {
    throw new Error(`${envName} 必须包含正整数，且 min <= max`);
  }

  return { min, max };
}

/** 根据仓库数量自动推导分阶段规模，环境变量只作为高级覆盖项 */
export function resolveTaxonomyGenerationTuning(repoCount: number, values: { sampleSize?: string; batchSize?: string } = {}): TaxonomyGenerationTuning {
  const automatic = autoTaxonomyGenerationTuning(repoCount);
  return {
    sampleSize: Math.min(Math.max(1, repoCount), parsePositiveInteger(values.sampleSize, taxonomySampleSizeEnvName, automatic.sampleSize)),
    batchSize: Math.min(Math.max(1, repoCount), parsePositiveInteger(values.batchSize, taxonomyBatchSizeEnvName, automatic.batchSize))
  };
}

function parsePositiveInteger(value: string | undefined, envName: string, fallback: number): number {
  if (!value) {
    return fallback;
  }

  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || String(parsed) !== value.trim()) {
    throw new Error(`${envName} 必须是正整数`);
  }

  return parsed;
}

/** 小集合直接全量看，大集合按比例抽样并设上限，避免分类定义阶段退化成全量 prompt */
function autoTaxonomyGenerationTuning(repoCount: number): TaxonomyGenerationTuning {
  const positiveRepoCount = Math.max(1, repoCount);
  const sampleSize = positiveRepoCount <= 240 ? positiveRepoCount : clamp(Math.ceil(positiveRepoCount * 0.3), 120, 320);
  const batchSize = positiveRepoCount <= 80 ? positiveRepoCount : positiveRepoCount <= 300 ? 80 : positiveRepoCount <= 1000 ? 120 : 150;

  return { sampleSize, batchSize };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

async function generateStagedTaxonomy(
  repos: StarredRepo[],
  options: AiTaxonomyOptions,
  providerLabel: TaxonomyProvider,
  requestJson: TaxonomyJsonRequester
): Promise<Taxonomy> {
  throwIfAborted(options.signal);
  const categoryLimit = options.categoryCountLimit ?? defaultCategoryCountLimit;
  const sortedRepos = sortReposForPrompt(repos);
  const tuning = options.generationTuning ?? resolveTaxonomyGenerationTuning(sortedRepos.length);

  if (sortedRepos.length === 0) {
    return normalizeAiTaxonomyResult({ categories: [reviewCategory()] }, categoryLimit);
  }

  const definitionPayload = buildTaxonomyDefinitionPromptPayload(sortedRepos, categoryLimit, tuning.sampleSize);
  const definitionPrompt = formatTaxonomyDefinitionPrompt(definitionPayload);
  throwIfAborted(options.signal);
  const definitions = normalizeTaxonomyDefinitions(
    await requestJson({
      label: `分类定义，样本 ${definitionPayload.sampleCount}/${definitionPayload.repoCount}`,
      prompt: definitionPrompt,
      schema: taxonomyDefinitionJsonSchema(categoryLimit)
    }),
    categoryLimit
  );
  logProgress(options, `${providerLabel}：已生成 ${definitions.length} 个分类定义`);

  const indexedRepos = toPromptRepos(sortedRepos, 1);
  const batches = chunkArray(indexedRepos, tuning.batchSize);
  const assignments: TaxonomyAssignment[] = [];
  for (let index = 0; index < batches.length; index += 1) {
    throwIfAborted(options.signal);
    const batch = batches[index];
    const assignmentPrompt = formatTaxonomyAssignmentPrompt(buildTaxonomyAssignmentPromptPayload(batch, definitions, index + 1, batches.length));
    const batchAssignments = normalizeTaxonomyAssignments(
      await requestJson({
        label: `第 ${index + 1}/${batches.length} 批归类，${batch.length} 个仓库`,
        prompt: assignmentPrompt,
        schema: taxonomyAssignmentJsonSchema(batch.length)
      }),
      batch,
      definitions
    );
    assignments.push(...batchAssignments);
    logProgress(options, `${providerLabel}：已完成第 ${index + 1}/${batches.length} 批归类，累计 ${assignments.length}/${indexedRepos.length} 个仓库`);
  }

  throwIfAborted(options.signal);
  logProgress(options, `${providerLabel}：正在合并 ${assignments.length} 个仓库归类结果`);
  return mergeTaxonomyAssignments(definitions, indexedRepos, assignments, categoryLimit);
}

async function requestApiJson(request: TaxonomyModelRequest, options: AiTaxonomyOptions): Promise<unknown> {
  logProgress(options, `api：正在生成${request.label}（提示词 ${request.prompt.length} 个字符）`);
  let response: Response;
  try {
    response = await fetch(`${normalizeBaseUrl(options.baseUrl)}/chat/completions`, {
      method: "POST",
      signal: combineAbortSignals(timeoutSignal(), options.signal),
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: options.model,
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt() },
          { role: "user", content: request.prompt }
        ]
      })
    });
  } catch (error) {
    throw normalizeAbortError(error, options.signal);
  }

  const body = await response.text();
  if (!response.ok) {
    throw new Error(`AI 分类请求失败：${response.status} ${response.statusText}\n${body}`);
  }

  const completion = JSON.parse(body) as ChatCompletionResponse;
  const content = completion.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("AI 分类响应没有包含消息内容");
  }

  logProgress(options, `api：已收到${request.label}响应`);
  return parseJsonObject(content);
}

async function requestCodexJson(
  request: TaxonomyModelRequest,
  codex: import("@openai/codex-sdk").Codex,
  model: string | undefined,
  options: AiTaxonomyOptions
): Promise<unknown> {
  logProgress(options, `codex-sdk：正在生成${request.label}（提示词 ${request.prompt.length} 个字符）`);
  const abortController = new AbortController();
  const timeout = createAbortTimeout(abortController);
  const signal = combineAbortSignals(abortController.signal, options.signal);
  const thread = codex.startThread({
    model,
    sandboxMode: "read-only",
    workingDirectory: os.tmpdir(),
    skipGitRepoCheck: true,
    approvalPolicy: "never",
    networkAccessEnabled: false,
    webSearchMode: "disabled"
  });

  let finalResponse = "";
  try {
    const streamed = await thread.runStreamed(request.prompt, {
      outputSchema: request.schema,
      signal
    });

    try {
      for await (const event of streamed.events) {
        throwIfAborted(options.signal);
        if (event.type === "item.completed" && event.item.type === "agent_message") {
          finalResponse = event.item.text;
          logProgress(options, `codex-sdk：已收到${request.label}最终消息`);
          break;
        } else if (event.type === "turn.failed") {
          throw new Error(`Codex SDK 分类生成失败：${event.error.message}`);
        } else if (event.type === "error") {
          throw new Error(`Codex SDK 分类生成失败：${event.message}`);
        }
      }
    } catch (error) {
      if (!finalResponse || !isAbortError(error)) {
        throw error;
      }
    }
  } catch (error) {
    throw normalizeAbortError(error, options.signal, abortController.signal);
  } finally {
    clearTimeout(timeout);
  }

  if (!finalResponse) {
    throwIfAborted(options.signal);
    throw new Error("Codex SDK 没有返回最终响应");
  }

  throwIfAborted(options.signal);
  return parseJsonObject(finalResponse);
}

/** 系统提示词只约束输出纪律，阶段任务由用户 prompt 明确描述 */
function systemPrompt(): string {
  return [
    "你正在为开发者设计 GitHub Star Lists 分类",
    "优先按用途和使用场景分，不要按细小技术差异过度拆分",
    "listName 必须使用英文，简短、直观、容易记忆",
    "只返回符合指定结构的有效 JSON，不要 Markdown，不要额外说明"
  ].join(" ");
}

function sortReposForPrompt(repos: StarredRepo[]): StarredRepo[] {
  return repos.slice().sort((a, b) => (Date.parse(b.starred_at ?? "") || 0) - (Date.parse(a.starred_at ?? "") || 0));
}

function selectRepresentativeRepos(repos: StarredRepo[], sampleSize: number): StarredRepo[] {
  if (repos.length <= sampleSize) {
    return repos;
  }

  const recentCount = Math.ceil(sampleSize / 2);
  const selected = repos.slice(0, recentCount);
  const remaining = repos.slice(recentCount);
  const needed = sampleSize - selected.length;

  for (let index = 0; index < needed; index += 1) {
    const position = Math.floor((index * remaining.length) / needed);
    selected.push(remaining[Math.min(position, remaining.length - 1)]);
  }

  return dedupeReposByFullName(selected).slice(0, sampleSize);
}

function toPromptRepos(repos: StarredRepo[], startIndex: number): PromptRepo[] {
  return repos.map((repo, index) => ({
    id: `r${startIndex + index}`,
    fullName: repo.full_name,
    description: repo.description ?? "",
    language: repo.language ?? "",
    topics: repo.topics.join(",")
  }));
}

function formatPromptRepo(repo: PromptRepo): string {
  return [repo.id, repo.fullName, repo.description, repo.language, repo.topics].map(tsvCell).join("\t");
}

function sampleCategoryDefinition(): CategoryDefinition {
  return {
    listName: "Example Tools",
    description: "示例分类定义，真实运行时由阶段 1 生成"
  };
}

function reviewCategoryDefinition(): CategoryDefinition {
  return {
    listName: reviewListName,
    description: "信息不足、不确定或需要手动复核的仓库"
  };
}

function reviewCategory(): CategoryConfig {
  return {
    ...reviewCategoryDefinition(),
    repos: []
  };
}

function ensureReviewCategory(categories: CategoryDefinition[], categoryLimit: CategoryCountLimit): CategoryDefinition[] {
  if (categories.some((category) => normalizeListName(category.listName) === normalizeListName(reviewListName))) {
    return categories;
  }

  if (categories.length >= categoryLimit.max) {
    return categories;
  }

  return [...categories, reviewCategoryDefinition()];
}

function findReviewCategory(categories: CategoryDefinition[]): CategoryDefinition | undefined {
  return categories.find((category) => normalizeListName(category.listName) === normalizeListName(reviewListName));
}

function validateCategoryCount(categories: Array<{ listName: string }>, categoryLimit: CategoryCountLimit): void {
  if (categories.length < categoryLimit.min || categories.length > categoryLimit.max) {
    throw new Error(`AI 生成了 ${categories.length} 个分类，期望范围为 ${formatCategoryCountLimit(categoryLimit)}`);
  }
}

function formatCategoryCountLimit(categoryLimit: CategoryCountLimit): string {
  return `${categoryLimit.min}-${categoryLimit.max}`;
}

/** 归一化单个最终分类，过滤掉不完整或不合法的仓库引用 */
function normalizeCategory(value: unknown): CategoryConfig | null {
  const raw = value as Partial<CategoryConfig>;
  const definition = normalizeCategoryDefinition(raw);
  if (!definition) {
    return null;
  }

  return {
    ...definition,
    repos: stringArray(raw.repos)?.filter((repo) => /^[^/\s]+\/[^/\s]+$/.test(repo)) ?? []
  };
}

function normalizeCategoryDefinition(value: unknown): CategoryDefinition | null {
  const raw = value as Partial<CategoryDefinition>;
  const listName = stringValue(raw.listName);
  if (!listName) {
    return null;
  }

  if (!isEnglishListName(listName)) {
    throw new Error(`AI 生成了非英文 listName：${listName}`);
  }

  return {
    listName,
    description: stringValue(raw.description) || "需要手动补充这个 List 的边界说明"
  };
}

/** 按 listName 去重，保留模型输出中的第一个同名分类 */
function dedupeCategories(categories: CategoryConfig[]): CategoryConfig[] {
  const seen = new Set<string>();
  return categories.filter((category) => {
    const key = normalizeListName(category.listName);
    if (seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}

function dedupeCategoryDefinitions(categories: CategoryDefinition[]): CategoryDefinition[] {
  const seen = new Set<string>();
  return categories.filter((category) => {
    const key = normalizeListName(category.listName);
    if (seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}

/** 保证每个仓库只出现在一个 List，后出现的重复分配会被丢弃 */
function dedupeRepoAssignments(categories: CategoryConfig[]): CategoryConfig[] {
  const seen = new Set<string>();
  return categories.map((category) => ({
    ...category,
    repos: category.repos.filter((repo) => {
      const key = repo.toLowerCase();
      if (seen.has(key)) {
        return false;
      }

      seen.add(key);
      return true;
    })
  }));
}

function dedupeReposByFullName(repos: StarredRepo[]): StarredRepo[] {
  const seen = new Set<string>();
  return repos.filter((repo) => {
    const key = repo.full_name.toLowerCase();
    if (seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}

function isEnglishListName(value: string): boolean {
  return /[A-Za-z]/.test(value) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(value);
}

/** 把任意数组收敛成去重后的非空字符串数组 */
function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const values = [...new Set(value.map(String).map((item) => item.trim()).filter(Boolean))];
  return values.length ? values : undefined;
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeListName(value: string): string {
  return value.trim().toLowerCase();
}

function chunkArray<T>(values: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }

  return chunks;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || /aborted/i.test(error.message));
}

/** 所有长流程入口都调用这个检查，确保用户终止后不继续批次归类或写文件 */
function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new Error("任务已终止");
  }
}

/** 区分用户主动终止和内部超时，避免桌面端把两类失败都显示成 AbortError */
function normalizeAbortError(error: unknown, userSignal: AbortSignal | undefined, timeoutSignalValue?: AbortSignal): Error {
  if (userSignal?.aborted) {
    return new Error("任务已终止");
  }

  if (timeoutSignalValue?.aborted || isAbortError(error)) {
    return new Error("分类生成超过 600s 后超时");
  }

  return error instanceof Error ? error : new Error(String(error));
}

/** API fetch 和 Codex SDK 同时需要响应用户终止与 600 秒超时 */
function combineAbortSignals(...signals: Array<AbortSignal | undefined>): AbortSignal {
  const activeSignals = signals.filter((signal): signal is AbortSignal => Boolean(signal));
  if (activeSignals.length === 0) {
    return new AbortController().signal;
  }

  if (activeSignals.length === 1) {
    return activeSignals[0];
  }

  const controller = new AbortController();
  const abort = (): void => {
    controller.abort(new Error("任务已终止"));
  };

  for (const signal of activeSignals) {
    if (signal.aborted) {
      abort();
      break;
    }

    signal.addEventListener("abort", abort, { once: true });
  }

  return controller.signal;
}

function tsvCell(value: string): string {
  return value.replaceAll(/\s+/g, " ").trim();
}

/** 分类生成通常会运行较久，统一用 stderr 输出进度避免污染 JSON 文件 */
function logProgress(options: AiTaxonomyOptions, message: string): void {
  options.onProgress?.(message);
  console.error(`[taxonomy] ${message}`);
}

function timeoutSignal(): AbortSignal {
  return AbortSignal.timeout(600 * 1000);
}

/** Codex SDK 需要显式 AbortController，和 fetch 的 timeoutSignal 保持同样超时 */
function createAbortTimeout(controller: AbortController): NodeJS.Timeout {
  return setTimeout(() => controller.abort(new Error("分类生成超过 600s 后超时")), 600 * 1000);
}

/** optional dependency 只在使用 codex-sdk provider 时加载 */
async function importOptionalCodexSdk(): Promise<typeof import("@openai/codex-sdk")> {
  try {
    return await import("@openai/codex-sdk");
  } catch (error) {
    throw new Error("Codex SDK 服务提供方需要 @openai/codex-sdk，请运行：pnpm add -O @openai/codex-sdk", { cause: error });
  }
}

/** 传给 Codex agent 的环境变量白名单，避免把项目 .env 或 token 直接暴露进去 */
function sanitizedAgentEnv(): Record<string, string> {
  const allowed = new Set([
    "ALLUSERSPROFILE",
    "APPDATA",
    "CODEX_API_KEY",
    "CODEX_HOME",
    "COMSPEC",
    "HOME",
    "LANG",
    "LOCALAPPDATA",
    "OPENAI_API_KEY",
    "OPENAI_BASE_URL",
    "PATH",
    "Path",
    "PATHEXT",
    "SYSTEMDRIVE",
    "SYSTEMROOT",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "WINDIR"
  ]);

  return Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && allowed.has(entry[0])));
}

function normalizeBaseUrl(value: string | undefined): string {
  return (value ?? "https://api.openai.com/v1").replace(/\/+$/, "");
}
