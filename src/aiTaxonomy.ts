import os from "node:os";
import type { CategoryConfig, StarredRepo, Taxonomy } from "./types.js";

export type TaxonomyProvider = "api" | "codex-sdk";

export interface AiTaxonomyOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  provider?: TaxonomyProvider;
  codexApiKey?: string;
  codexBaseUrl?: string;
  workingDirectory?: string;
  quiet?: boolean;
  timeoutSeconds?: number;
}

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
}

interface PromptRepo {
  name: string;
  description: string;
}

interface TaxonomyPromptPayload {
  task: string;
  repoCount: number;
  categoryRange: string;
  requiredFallbackListName: string;
  userPreference: string[];
  repositories: PromptRepo[];
}

const minCategories = 6;
const maxCategories = 10;
const reviewListName = "Review";

const userTaxonomyPreference = [
  "分类要方便以后快速找回，优先按用途和使用场景分。",
  "listName 必须使用英文，简短、直观、容易记忆。",
  "类别要少而稳，不要因为细小差异创建太多 List。",
  "优先保留常用大方向，只有明显重复出现的主题才单独成类。",
  `不确定、信息不足、临时兴趣放到 ${reviewListName} 类。`
];

export async function generateTaxonomy(repos: StarredRepo[], options: AiTaxonomyOptions): Promise<Taxonomy> {
  return (options.provider ?? "api") === "codex-sdk" ? generateCodexSdkTaxonomy(repos, options) : generateApiTaxonomy(repos, options);
}

export async function generateApiTaxonomy(repos: StarredRepo[], options: AiTaxonomyOptions): Promise<Taxonomy> {
  if (!options.apiKey) {
    throw new Error("API provider requires apiKey.");
  }

  if (!options.model) {
    throw new Error("API provider requires model.");
  }

  const prompt = buildPrompt(repos);
  logProgress(options, `api: sending taxonomy request (${repos.length} repos)`);
  const response = await fetch(`${normalizeBaseUrl(options.baseUrl)}/chat/completions`, {
    method: "POST",
    signal: timeoutSignal(options.timeoutSeconds),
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
        { role: "user", content: prompt }
      ]
    })
  });

  const body = await response.text();
  if (!response.ok) {
    throw new Error(`AI taxonomy request failed: ${response.status} ${response.statusText}\n${body}`);
  }

  const completion = JSON.parse(body) as ChatCompletionResponse;
  const content = completion.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("AI taxonomy response did not include message content.");
  }

  logProgress(options, "api: received taxonomy response");
  return normalizeAiTaxonomyResult(parseJsonObject(content));
}

export async function generateCodexSdkTaxonomy(repos: StarredRepo[], options: AiTaxonomyOptions): Promise<Taxonomy> {
  logProgress(options, "codex-sdk: loading SDK");
  const sdk = await importOptionalCodexSdk();
  const prompt = [systemPrompt(), "", "Input:", buildPrompt(repos), "", "Return exactly one JSON object. No markdown, no commentary."].join("\n");
  logProgress(options, `codex-sdk: starting agent (${repos.length} repos, prompt ${prompt.length} chars)`);
  const abortController = new AbortController();
  const timeout = createAbortTimeout(abortController, options.timeoutSeconds);

  const codex = new sdk.Codex({
    apiKey: options.codexApiKey,
    baseUrl: options.codexBaseUrl,
    env: sanitizedAgentEnv()
  });
  const thread = codex.startThread({
    model: options.model,
    sandboxMode: "read-only",
    workingDirectory: options.workingDirectory ?? os.tmpdir(),
    skipGitRepoCheck: true,
    approvalPolicy: "never",
    networkAccessEnabled: false,
    webSearchMode: "disabled"
  });

  let finalResponse = "";
  try {
    const streamed = await thread.runStreamed(prompt, {
      outputSchema: taxonomyResultJsonSchema(),
      signal: abortController.signal
    });

    try {
      for await (const event of streamed.events) {
        if (event.type === "item.completed" && event.item.type === "agent_message") {
          finalResponse = event.item.text;
          logProgress(options, "codex-sdk: received final message");
          break;
        } else if (event.type === "turn.failed") {
          throw new Error(`Codex SDK taxonomy generation failed: ${event.error.message}`);
        } else if (event.type === "error") {
          throw new Error(`Codex SDK taxonomy generation failed: ${event.message}`);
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
    throw new Error("Codex SDK did not return a final response.");
  }

  return normalizeAiTaxonomyResult(parseJsonObject(finalResponse));
}

export function buildTaxonomyPromptPayload(repos: StarredRepo[]): TaxonomyPromptPayload {
  return {
    task: "Generate practical GitHub Star Lists and assign every repository to exactly one list.",
    repoCount: repos.length,
    categoryRange: `${minCategories}-${maxCategories}`,
    requiredFallbackListName: reviewListName,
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

export function formatTaxonomyPrompt(payload: TaxonomyPromptPayload): string {
  return [
    `Task: ${payload.task}`,
    `Repo count: ${payload.repoCount}`,
    `Category count: ${payload.categoryRange}`,
    `Required fallback listName: ${payload.requiredFallbackListName}`,
    'Output JSON shape: {"categories":[{"listName":"short English name","description":"one concise sentence","repos":["owner/repo"]}]}',
    "Rules: every input full_name must appear exactly once; use only input full_name values; listName must be English; do not output id, topics, keywords, languages, priority, examples, whenToUse, notFor, or negativeKeywords.",
    "用户分类偏好：",
    ...payload.userPreference.map((item) => `- ${item}`),
    "Repository input is TSV with columns full_name and description.",
    "full_name\tdescription",
    ...payload.repositories.map((repo) => `${tsvCell(repo.name)}\t${tsvCell(repo.description)}`)
  ].join("\n");
}

export function buildPrompt(repos: StarredRepo[]): string {
  return formatTaxonomyPrompt(buildTaxonomyPromptPayload(repos));
}

export function taxonomyResultJsonSchema(): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: ["categories"],
    properties: {
      categories: {
        type: "array",
        minItems: minCategories,
        maxItems: maxCategories,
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

  throw new Error("AI response did not contain a JSON object.");
}

export function normalizeAiTaxonomyResult(value: unknown): Taxonomy {
  const root = value as Partial<Taxonomy>;
  const rawCategories = root.categories;
  if (!Array.isArray(rawCategories)) {
    throw new Error("AI response must contain categories.");
  }

  const categories = dedupeRepoAssignments(dedupeCategories(rawCategories.map(normalizeCategory).filter(Boolean) as CategoryConfig[]));
  if (categories.length < minCategories || categories.length > maxCategories) {
    throw new Error(`AI generated ${categories.length} categories; expected ${minCategories}-${maxCategories}.`);
  }

  return { categories };
}

function systemPrompt(): string {
  return [
    "你正在为开发者设计 GitHub Star Lists 分类。",
    `创建 ${minCategories}-${maxCategories} 个少而稳、方便找回的分类。`,
    "优先按用途和使用场景分，不要按细小技术差异过度拆分。",
    "listName 必须使用英文，简短、直观、容易记忆。",
    `不确定、信息不足、临时兴趣放到 ${reviewListName} 类。`,
    "每个输入仓库必须且只能出现在一个 category.repos 数组中。",
    "只返回符合指定结构的有效 JSON，不要 Markdown，不要额外说明。"
  ].join(" ");
}

function normalizeCategory(value: unknown): CategoryConfig | null {
  const raw = value as Partial<CategoryConfig>;
  const listName = stringValue(raw.listName);
  if (!listName) {
    return null;
  }

  if (!isEnglishListName(listName)) {
    throw new Error(`AI generated non-English listName: ${listName}`);
  }

  return {
    listName,
    description: stringValue(raw.description) || "需要手动补充这个 List 的边界说明。",
    repos: stringArray(raw.repos)?.filter((repo) => /^[^/\s]+\/[^/\s]+$/.test(repo)) ?? []
  };
}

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

function logProgress(options: Pick<AiTaxonomyOptions, "quiet">, message: string): void {
  if (!options.quiet) {
    console.error(`[taxonomy] ${message}`);
  }
}

function timeoutSignal(timeoutSeconds: number | undefined): AbortSignal | undefined {
  const seconds = timeoutSeconds ?? 600;
  return seconds > 0 ? AbortSignal.timeout(seconds * 1000) : undefined;
}

function createAbortTimeout(controller: AbortController, timeoutSeconds: number | undefined): NodeJS.Timeout | undefined {
  const seconds = timeoutSeconds ?? 600;
  return seconds > 0 ? setTimeout(() => controller.abort(new Error(`taxonomy generation timed out after ${seconds}s`)), seconds * 1000) : undefined;
}

async function importOptionalCodexSdk(): Promise<typeof import("@openai/codex-sdk")> {
  try {
    return await import("@openai/codex-sdk");
  } catch (error) {
    throw new Error("Codex SDK provider requires @openai/codex-sdk. Install with: pnpm add -O @openai/codex-sdk", { cause: error });
  }
}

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
