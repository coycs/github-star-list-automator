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
  codexApiKey?: string;
  codexBaseUrl?: string;
}

/** 分类数量护栏，AI 在这个闭区间内自行选择最终分类数 */
export interface CategoryCountLimit {
  min: number;
  max: number;
}

/** OpenAI-compatible chat completions 的最小响应形状 */
interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
}

/** 放进提示词的仓库摘要，只保留分类所需的最小信息 */
interface PromptRepo {
  name: string;
  description: string;
}

/** 结构化提示词载荷，便于测试 prompt 内容而不直接匹配长字符串 */
interface TaxonomyPromptPayload {
  task: string;
  repoCount: number;
  categoryCountLimit: string;
  fallbackListName: string;
  userPreference: string[];
  repositories: PromptRepo[];
}

export const categoryCountLimitEnvName = "AI_CATEGORY_COUNT_LIMIT";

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
  `不确定、信息不足、临时兴趣放到 ${reviewListName} 类`
];

/** 根据 provider 分发到 API 或 Codex SDK 实现 */
export async function generateTaxonomy(repos: StarredRepo[], options: AiTaxonomyOptions): Promise<Taxonomy> {
  return (options.provider ?? "api") === "codex-sdk" ? generateCodexSdkTaxonomy(repos, options) : generateApiTaxonomy(repos, options);
}

/** 通过 OpenAI-compatible chat completions 生成分类 */
export async function generateApiTaxonomy(repos: StarredRepo[], options: AiTaxonomyOptions): Promise<Taxonomy> {
  if (!options.apiKey) {
    throw new Error("API 服务提供方需要 apiKey");
  }

  if (!options.model) {
    throw new Error("API 服务提供方需要 model");
  }

  // 分类数量必须贯穿 prompt、schema 和最终校验，避免三处规则不一致
  const categoryLimit = options.categoryCountLimit ?? defaultCategoryCountLimit;
  const prompt = buildPrompt(repos, categoryLimit);
  logProgress(`api：正在发送分类请求（${repos.length} 个仓库）`);
  const response = await fetch(`${normalizeBaseUrl(options.baseUrl)}/chat/completions`, {
    method: "POST",
    signal: timeoutSignal(),
    headers: {
      Authorization: `Bearer ${options.apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: options.model,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt(categoryLimit) },
        { role: "user", content: prompt }
      ]
    })
  });

  const body = await response.text();
  if (!response.ok) {
    throw new Error(`AI 分类请求失败：${response.status} ${response.statusText}\n${body}`);
  }

  const completion = JSON.parse(body) as ChatCompletionResponse;
  const content = completion.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("AI 分类响应没有包含消息内容");
  }

  logProgress("api：已收到分类响应");
  return normalizeAiTaxonomyResult(parseJsonObject(content), categoryLimit);
}

/** 通过本机 Codex SDK 生成分类，适合复用本地 Codex 认证 */
export async function generateCodexSdkTaxonomy(repos: StarredRepo[], options: AiTaxonomyOptions): Promise<Taxonomy> {
  logProgress("codex-sdk：正在加载 SDK");
  const sdk = await importOptionalCodexSdk();
  const categoryLimit = options.categoryCountLimit ?? defaultCategoryCountLimit;
  const prompt = [systemPrompt(categoryLimit), "", "输入：", buildPrompt(repos, categoryLimit), "", "只返回一个 JSON 对象，不要 Markdown，不要额外说明"].join("\n");
  logProgress(`codex-sdk：正在启动 agent（${repos.length} 个仓库，提示词 ${prompt.length} 个字符）`);
  const abortController = new AbortController();
  const timeout = createAbortTimeout(abortController);

  // 只给 agent 极小环境变量白名单，并关闭网络与写权限，避免分类任务产生外部副作用
  const codex = new sdk.Codex({
    apiKey: options.codexApiKey,
    baseUrl: options.codexBaseUrl,
    env: sanitizedAgentEnv()
  });
  const thread = codex.startThread({
    model: options.model,
    sandboxMode: "read-only",
    workingDirectory: os.tmpdir(),
    skipGitRepoCheck: true,
    approvalPolicy: "never",
    networkAccessEnabled: false,
    webSearchMode: "disabled"
  });

  let finalResponse = "";
  try {
    // outputSchema 让 SDK 层先约束 JSON 形状，后续 normalize 再做业务校验
    const streamed = await thread.runStreamed(prompt, {
      outputSchema: taxonomyResultJsonSchema(categoryLimit),
      signal: abortController.signal
    });

    try {
      for await (const event of streamed.events) {
        if (event.type === "item.completed" && event.item.type === "agent_message") {
          finalResponse = event.item.text;
          logProgress("codex-sdk：已收到最终消息");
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
  } finally {
    clearTimeout(timeout);
  }

  if (!finalResponse) {
    throw new Error("Codex SDK 没有返回最终响应");
  }

  return normalizeAiTaxonomyResult(parseJsonObject(finalResponse), categoryLimit);
}

/** 构造 prompt 的结构化输入，仓库按收藏时间倒序排列，方便 AI 优先看到近期兴趣 */
export function buildTaxonomyPromptPayload(repos: StarredRepo[], categoryLimit: CategoryCountLimit = defaultCategoryCountLimit): TaxonomyPromptPayload {
  return {
    task: "生成实用的 GitHub Star Lists 分类，并把每个仓库分配到唯一一个 List",
    repoCount: repos.length,
    categoryCountLimit: formatCategoryCountLimit(categoryLimit),
    fallbackListName: reviewListName,
    userPreference: userTaxonomyPreference,
    repositories: repos
      .slice()
      .sort((a, b) => (Date.parse(b.starred_at ?? "") || 0) - (Date.parse(a.starred_at ?? "") || 0))
      .map((repo) => ({
        name: repo.full_name,
        description: repo.description ?? ""
      }))
  };
}

/** 把结构化载荷格式化为最终发给 AI 的 TSV prompt */
export function formatTaxonomyPrompt(payload: TaxonomyPromptPayload): string {
  return [
    `任务：${payload.task}`,
    `仓库数量：${payload.repoCount}`,
    `分类数量：自行选择最有用的数量，硬性范围 ${payload.categoryCountLimit}`,
    `不确定仓库的兜底 listName：${payload.fallbackListName}`,
    '输出 JSON 结构：{"categories":[{"listName":"简短英文名称","description":"一句简洁说明","repos":["owner/repo"]}]}',
    "规则：分类数量必须在硬性范围内；每个输入 full_name 必须且只能出现一次；只能使用输入中的 full_name；listName 必须使用英文；不要输出 id、topics、keywords、languages、priority、examples、whenToUse、notFor 或 negativeKeywords",
    "用户分类偏好：",
    ...payload.userPreference.map((item) => `- ${item}`),
    "仓库输入格式为 TSV，列名是 full_name 和 description",
    "full_name\tdescription",
    ...payload.repositories.map((repo) => `${tsvCell(repo.name)}\t${tsvCell(repo.description)}`)
  ].join("\n");
}

/** 便捷构造完整 prompt，供 API、Codex SDK 和预览命令共用 */
export function buildPrompt(repos: StarredRepo[], categoryLimit: CategoryCountLimit = defaultCategoryCountLimit): string {
  return formatTaxonomyPrompt(buildTaxonomyPromptPayload(repos, categoryLimit));
}

/** Codex SDK 使用的 JSON schema，和 normalize 使用同一个数量护栏 */
export function taxonomyResultJsonSchema(categoryLimit: CategoryCountLimit = defaultCategoryCountLimit): Record<string, unknown> {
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
          required: ["listName", "description", "repos"],
          properties: {
            listName: { type: "string" },
            description: { type: "string" },
            repos: { type: "array", items: { type: "string" } }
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
  if (categories.length < categoryLimit.min || categories.length > categoryLimit.max) {
    throw new Error(`AI 生成了 ${categories.length} 个分类，期望范围为 ${formatCategoryCountLimit(categoryLimit)}`);
  }

  return { categories };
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

/** 系统提示词负责约束分类价值观，用户 prompt 负责提供仓库数据 */
function systemPrompt(categoryLimit: CategoryCountLimit): string {
  return [
    "你正在为开发者设计 GitHub Star Lists 分类",
    `你自己判断最合适的分类数量，硬性范围为 ${formatCategoryCountLimit(categoryLimit)} 个`,
    "优先按用途和使用场景分，不要按细小技术差异过度拆分",
    "listName 必须使用英文，简短、直观、容易记忆",
    `不确定、信息不足、临时兴趣放到 ${reviewListName} 类`,
    "每个输入仓库必须且只能出现在一个 category.repos 数组中",
    "只返回符合指定结构的有效 JSON，不要 Markdown，不要额外说明"
  ].join(" ");
}

function formatCategoryCountLimit(categoryLimit: CategoryCountLimit): string {
  return `${categoryLimit.min}-${categoryLimit.max}`;
}

/** 归一化单个分类，过滤掉不完整或不合法的仓库引用 */
function normalizeCategory(value: unknown): CategoryConfig | null {
  const raw = value as Partial<CategoryConfig>;
  const listName = stringValue(raw.listName);
  if (!listName) {
    return null;
  }

  if (!isEnglishListName(listName)) {
    throw new Error(`AI 生成了非英文 listName：${listName}`);
  }

  return {
    listName,
    description: stringValue(raw.description) || "需要手动补充这个 List 的边界说明",
    repos: stringArray(raw.repos)?.filter((repo) => /^[^/\s]+\/[^/\s]+$/.test(repo)) ?? []
  };
}

/** 按 listName 去重，保留模型输出中的第一个同名分类 */
function dedupeCategories(categories: CategoryConfig[]): CategoryConfig[] {
  const seen = new Set<string>();
  return categories.filter((category) => {
    const key = category.listName.toLowerCase();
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

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || /aborted/i.test(error.message));
}

function tsvCell(value: string): string {
  return value.replaceAll(/\s+/g, " ").trim();
}

/** 分类生成通常会运行较久，统一用 stderr 输出进度避免污染 JSON 文件 */
function logProgress(message: string): void {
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
