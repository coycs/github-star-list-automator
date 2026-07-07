import { access } from "node:fs/promises";
import { buildTaxonomyPromptPreview, categoryCountLimitEnvName, generateTaxonomy, parseCategoryCountLimit, resolveTaxonomyGenerationTuning, taxonomyBatchSizeEnvName, taxonomySampleSizeEnvName, type TaxonomyProvider } from "./aiTaxonomy.js";
import { buildPlan } from "./classifier.js";
import { readEnv, readGithubToken, requireGithubToken } from "./env.js";
import { fetchStarredRepos } from "./github.js";
import {
  createUserList,
  deleteUserList,
  fetchStarredReposGraphql,
  fetchViewerLists,
  planGraphqlListUpdates,
  updateUserListsForItem
} from "./githubGraphql.js";
import { readJson, readJsonIfExists, resolveFromCwd, writeJson, writeText } from "./io.js";
import { isTransientFetchError } from "./network.js";
import type { GitHubUserList, GraphqlListUpdate, Plan, StarredRepo, Taxonomy } from "./types.js";

/** 桌面端和 CLI 共用的固定过程文件，避免两套入口写到不同位置 */
export const workflowFiles = {
  stars: "data/stars.raw.json",
  taxonomy: "data/taxonomy.ai.json",
  plan: "data/plan.json",
  prompt: "data/taxonomy.prompt.txt"
} as const;

/** Electron 首页展示的本地流程状态，只读过程文件并汇总数量 */
export interface WorkflowState {
  files: {
    stars: FileState;
    taxonomy: FileState;
    plan: FileState;
    prompt: FileState;
  };
  env: {
    hasGithubToken: boolean;
    githubUsername?: string;
    hasAiApiKey: boolean;
    aiBaseUrl?: string;
    aiModel?: string;
    categoryCountLimit: string;
    taxonomySampleSize?: string;
    taxonomyBatchSize?: string;
    hasCodexApiKey: boolean;
    codexBaseUrl?: string;
  };
}

/** 单个过程文件在桌面端状态栏中的展示信息 */
export interface FileState {
  path: string;
  exists: boolean;
  count?: number;
}

/** workflow 对 CLI 和 Electron 返回的统一消息结构 */
export interface WorkflowMessageResult {
  message: string;
  lines?: string[];
}

/** AI 分类生成完成后需要额外展示的策略和分类数量信息 */
export interface GenerateTaxonomyResult extends WorkflowMessageResult {
  provider: TaxonomyProvider;
  categoryCount: number;
  categoryLimit: string;
  sampleSize: number;
  batchSize: number;
}

/** 长任务运行时的外部控制通道，Electron 用它接收进度并触发终止 */
export interface WorkflowRunOptions {
  onProgress?: (message: string) => void;
  signal?: AbortSignal;
}

/** 拉取收藏仓库并写入 data/stars.raw.json */
export async function fetchStarsWorkflow(): Promise<WorkflowMessageResult> {
  const username = readEnv("GITHUB_USERNAME");
  const token = readGithubToken();

  if (!username && !token) {
    throw new Error("需要配置 GITHUB_USERNAME 或 GITHUB_TOKEN");
  }

  // 有 token 时优先 GraphQL；如果只遇到瞬时网络问题，降级 REST 仍可拿到仓库 node_id
  const fallbackLines: string[] = [];
  // source 会写入最终消息，让用户知道本次数据来自 GraphQL 还是 REST 降级路径
  let source = token ? "GraphQL" : "REST";
  let repos: StarredRepo[];
  if (token) {
    try {
      repos = await fetchStarredReposGraphql({ username, token });
    } catch (error) {
      if (!isTransientFetchError(error)) {
        throw error;
      }

      fallbackLines.push(`GraphQL 拉取失败，已降级 REST：${error instanceof Error ? error.message : String(error)}`);
      repos = await fetchStarredRepos({ username, token });
      source = "REST";
    }
  } else {
    repos = await fetchStarredRepos({ username });
  }
  await writeJson(workflowFiles.stars, repos);

  return {
    message: `已通过 ${source} 拉取 ${repos.length} 个收藏仓库`,
    lines: [...fallbackLines, `收藏文件：${resolveFromCwd(workflowFiles.stars)}`]
  };
}

/** 生成两阶段 AI 提示词预览，不调用任何 AI 服务 */
export async function buildTaxonomyPromptWorkflow(): Promise<WorkflowMessageResult> {
  const repos = await readJson<StarredRepo[]>(workflowFiles.stars);
  const categoryLimit = parseCategoryCountLimit(readEnv(categoryCountLimitEnvName));
  const generationTuning = resolveTaxonomyGenerationTuning(repos.length, {
    sampleSize: readEnv(taxonomySampleSizeEnvName),
    batchSize: readEnv(taxonomyBatchSizeEnvName)
  });
  const prompt = buildTaxonomyPromptPreview(repos, categoryLimit, generationTuning);

  await writeText(workflowFiles.prompt, prompt);
  return {
    message: `已生成提示词预览，字符数 ${prompt.length}`,
    lines: [
      `分类数量：限制 ${categoryLimit.min}-${categoryLimit.max}`,
      `分批策略：样本 ${generationTuning.sampleSize}，每批 ${generationTuning.batchSize}`,
      `提示词文件：${resolveFromCwd(workflowFiles.prompt)}`
    ]
  };
}

/** 调用 AI 服务生成 taxonomy.ai.json */
export async function generateTaxonomyWorkflow(provider: TaxonomyProvider, options: WorkflowRunOptions = {}): Promise<GenerateTaxonomyResult> {
  const apiKey = readEnv("AI_API_KEY");
  const model = readEnv("AI_MODEL");
  const baseUrl = readEnv("AI_API_BASE");
  const categoryCountLimit = parseCategoryCountLimit(readEnv(categoryCountLimitEnvName));

  if (provider === "api" && !apiKey) {
    throw new Error("需要在环境变量 AI_API_KEY 中配置 AI API key");
  }

  if (provider === "api" && !model) {
    throw new Error("需要在环境变量 AI_MODEL 中配置 AI model");
  }

  const repos = await readJson<StarredRepo[]>(workflowFiles.stars);
  const generationTuning = resolveTaxonomyGenerationTuning(repos.length, {
    sampleSize: readEnv(taxonomySampleSizeEnvName),
    batchSize: readEnv(taxonomyBatchSizeEnvName)
  });
  const result = await generateTaxonomy(repos, {
    provider,
    apiKey,
    model,
    baseUrl,
    categoryCountLimit,
    generationTuning,
    onProgress: options.onProgress,
    signal: options.signal,
    codexApiKey: readEnv("CODEX_API_KEY"),
    codexBaseUrl: readEnv("CODEX_BASE_URL")
  });

  // 写文件前再次检查取消，避免用户终止后覆盖上一份可用分类文件
  throwIfAborted(options.signal);
  options.onProgress?.(`正在写入分类文件：${resolveFromCwd(workflowFiles.taxonomy)}`);
  await writeJson(workflowFiles.taxonomy, result);
  options.onProgress?.(`分类文件写入完成：${resolveFromCwd(workflowFiles.taxonomy)}`);
  return {
    provider,
    categoryCount: result.categories.length,
    categoryLimit: `${categoryCountLimit.min}-${categoryCountLimit.max}`,
    sampleSize: generationTuning.sampleSize,
    batchSize: generationTuning.batchSize,
    message: `已生成 ${result.categories.length} 个分类`,
    lines: [`分类文件：${resolveFromCwd(workflowFiles.taxonomy)}`]
  };
}

/** 把 taxonomy 和 stars 合并成可复核执行计划 */
export async function makePlanWorkflow(): Promise<WorkflowMessageResult> {
  const repos = await readJson<StarredRepo[]>(workflowFiles.stars);
  const taxonomy = await readJson<Taxonomy>(workflowFiles.taxonomy);
  const plan = buildPlan(repos, taxonomy);

  await writeJson(workflowFiles.plan, plan);
  return {
    message: `已生成计划，需复核 ${plan.summary.flaggedCount} 项`,
    lines: [`计划文件：${resolveFromCwd(workflowFiles.plan)}`]
  };
}

/** 预览全量重建会产生的 GraphQL 写入动作，不触碰 GitHub 远端 */
export async function previewApplyWorkflow(): Promise<WorkflowMessageResult> {
  const token = requireGithubToken();
  const plan = await readJson<Plan>(workflowFiles.plan);
  const lists = await fetchViewerLists(token);
  const virtualLists = addVirtualLists(plan.listDefinitions);
  const updates = planGraphqlListUpdates(plan, virtualLists);

  return {
    message: "已生成试运行预览",
    lines: [
      ...formatResetDryRunPlan(lists, plan),
      ...formatGraphqlApplySummary(updates, false),
      ...updates.map((update) => formatUpdateLine("试运行", update))
    ]
  };
}

/** 真实执行全量重建：删除现有 Lists，创建计划 Lists，再替换仓库归属 */
export async function applyPlanWorkflow(): Promise<WorkflowMessageResult> {
  const token = requireGithubToken();
  const plan = await readJson<Plan>(workflowFiles.plan);
  let lists = await fetchViewerLists(token);
  const lines: string[] = [];
  let failed = 0;

  // 全量重建必须先完成删除和创建 List，任一阶段失败都停止仓库归属写入
  const deleted = await deleteExistingLists(token, lists);
  lines.push(...deleted.lines);
  if (deleted.failed > 0) {
    return {
      message: `已删除 ${deleted.deleted} 个 List，失败 ${deleted.failed} 个，已停止写入`,
      lines
    };
  }

  lists = [];
  for (const definition of plan.listDefinitions) {
    try {
      const created = await createUserList(token, {
        name: definition.listName,
        description: definition.description,
        isPrivate: true
      });
      lists = [...lists, created];
      lines.push(`已创建 List：${created.name}`);
    } catch (error) {
      failed += 1;
      lines.push(`创建 List 失败：${definition.listName}`);
      lines.push(error instanceof Error ? error.message : String(error));
    }
  }

  if (failed > 0) {
    return {
      message: `有 ${failed} 个 List 操作失败，已跳过仓库更新`,
      lines
    };
  }

  const updates = planGraphqlListUpdates(plan, lists);
  lines.push(...formatGraphqlApplySummary(updates, true));
  let applied = 0;
  for (const update of updates) {
    if (update.status !== "pending" || !update.repoNodeId) {
      continue;
    }

    try {
      await updateUserListsForItem(token, {
        itemId: update.repoNodeId,
        listIds: update.desiredListIds
      });
      applied += 1;
      lines.push(formatUpdateLine("已应用", update));
    } catch (error) {
      failed += 1;
      lines.push(formatUpdateLine("失败", update));
      lines.push(error instanceof Error ? error.message : String(error));
    }
  }

  return {
    message: `完成：已应用 ${applied}，失败 ${failed}`,
    lines
  };
}

/** 读取桌面端需要展示的状态摘要 */
export async function readWorkflowState(): Promise<WorkflowState> {
  const [stars, taxonomy, plan] = await Promise.all([
    readJsonIfExists<StarredRepo[]>(workflowFiles.stars),
    readJsonIfExists<Taxonomy>(workflowFiles.taxonomy),
    readJsonIfExists<Plan>(workflowFiles.plan)
  ]);

  return {
    files: {
      stars: { path: resolveFromCwd(workflowFiles.stars), exists: Boolean(stars), count: stars?.length },
      taxonomy: { path: resolveFromCwd(workflowFiles.taxonomy), exists: Boolean(taxonomy), count: taxonomy?.categories.length },
      plan: { path: resolveFromCwd(workflowFiles.plan), exists: Boolean(plan), count: plan?.assignments.length },
      prompt: { path: resolveFromCwd(workflowFiles.prompt), exists: await fileExists(workflowFiles.prompt) }
    },
    env: {
      hasGithubToken: Boolean(readGithubToken()),
      githubUsername: readEnv("GITHUB_USERNAME"),
      hasAiApiKey: Boolean(readEnv("AI_API_KEY")),
      aiBaseUrl: readEnv("AI_API_BASE"),
      aiModel: readEnv("AI_MODEL"),
      categoryCountLimit: readEnv(categoryCountLimitEnvName) ?? "1-20",
      taxonomySampleSize: readEnv(taxonomySampleSizeEnvName),
      taxonomyBatchSize: readEnv(taxonomyBatchSizeEnvName),
      hasCodexApiKey: Boolean(readEnv("CODEX_API_KEY")),
      codexBaseUrl: readEnv("CODEX_BASE_URL")
    }
  };
}

/** 试运行时构造和真实 GitHub List 形状一致的虚拟 Lists */
export function addVirtualLists(definitions: Plan["listDefinitions"]): GitHubUserList[] {
  return definitions.map((definition) => ({
    id: `DRY-RUN:${definition.categoryId}`,
    name: definition.listName,
    description: definition.description ?? null,
    isPrivate: true,
    slug: definition.categoryId,
    items: [],
    itemTotalCount: 0
  }));
}

/** 删除当前用户已有 Star Lists，全量重建前使用 */
async function deleteExistingLists(token: string, lists: GitHubUserList[]): Promise<{ deleted: number; failed: number; lines: string[] }> {
  let deleted = 0;
  let failed = 0;
  const lines: string[] = [];

  for (const list of lists) {
    try {
      await deleteUserList(token, list.id);
      deleted += 1;
      lines.push(`已删除 List：${list.name}`);
    } catch (error) {
      failed += 1;
      lines.push(`删除 List 失败：${list.name}`);
      lines.push(error instanceof Error ? error.message : String(error));
    }
  }

  return { deleted, failed, lines };
}

/** 汇总待处理、已完成和缺失状态，先给用户一个整体判断 */
export function formatGraphqlApplySummary(updates: GraphqlListUpdate[], willWrite: boolean): string[] {
  const counts = updates.reduce<Record<string, number>>((acc, update) => {
    acc[update.status] = (acc[update.status] ?? 0) + 1;
    return acc;
  }, {});

  return [
    `${willWrite ? "应用" : "试运行"}摘要：`,
    `- 待处理：${counts.pending ?? 0}`,
    `- 已在目标 List：${counts["already-in-list"] ?? 0}`,
    `- 缺失 List：${counts["missing-list"] ?? 0}`,
    `- 缺失仓库节点 id：${counts["missing-item-id"] ?? 0}`
  ];
}

/** 打印全量重建试运行计划，明确会删除和创建哪些 Lists */
export function formatResetDryRunPlan(lists: GitHubUserList[], plan: Plan): string[] {
  const deleteLine =
    lists.length === 0 ? "试运行：没有需要删除的现有 Lists" : `试运行：将删除所有现有 Lists：${lists.map((list) => list.name).join(", ")}`;

  return [
    deleteLine,
    `试运行：将创建 ${plan.listDefinitions.length} 个私有 Lists：${plan.listDefinitions.map((definition) => definition.listName).join(", ")}`
  ];
}

/** 单仓库更新行，展示目标 List、状态和将被移除的旧 List */
export function formatUpdateLine(prefix: string, update: GraphqlListUpdate): string {
  const suffix = update.reason ? ` (${update.reason})` : "";
  const removed = removedListNames(update);
  const removal = removed.length ? `；移除 [${removed.join(", ")}]` : "";
  return `${prefix}: ${update.repoFullName} -> ${update.targetListName} [${update.status}]${removal}${suffix}`;
}

/** 找出这次替换后不再保留的现有 List 名称 */
function removedListNames(update: GraphqlListUpdate): string[] {
  return update.existingListNames.filter((_, index) => !update.desiredListIds.includes(update.existingListIds[index]));
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(resolveFromCwd(filePath));
    return true;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return false;
    }

    throw error;
  }
}

/** 被取消的长任务应尽早退出，尤其不能继续写入生成文件 */
function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new Error("任务已终止");
  }
}
