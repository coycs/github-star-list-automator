#!/usr/bin/env node
import { Command } from "commander";
import {
  buildTaxonomyPromptPreview,
  categoryCountLimitEnvName,
  generateTaxonomy,
  parseCategoryCountLimit,
  resolveTaxonomyGenerationTuning,
  taxonomyBatchSizeEnvName,
  taxonomySampleSizeEnvName,
  type TaxonomyProvider
} from "./aiTaxonomy.js";
import { buildPlan } from "./classifier.js";
import { readGithubToken, readEnv, requireGithubToken } from "./env.js";
import { fetchStarredRepos } from "./github.js";
import {
  createUserList,
  deleteUserList,
  fetchStarredReposGraphql,
  fetchViewerLists,
  planGraphqlListUpdates,
  updateUserListsForItem
} from "./githubGraphql.js";
import { readJson, resolveFromCwd, writeJson, writeText } from "./io.js";
import type { GitHubUserList, GraphqlListUpdate, Plan, StarredRepo, Taxonomy } from "./types.js";

// CLI 刻意只使用固定文件路径，保持日常命令简单稳定
const starsFile = "data/stars.raw.json";
const taxonomyFile = "data/taxonomy.ai.json";
const planFile = "data/plan.json";
const promptFile = "data/taxonomy.prompt.txt";

const program = new Command();

program
  .name("star-lists")
  .description("用 AI 辅助规划并自动写入 GitHub Star Lists")
  .version("0.1.0");

program
  .command("fetch-stars")
  .description("拉取 GitHub 收藏仓库")
  .action(async () => {
    // 有 token 时读取认证用户或指定用户的完整 GraphQL 数据，否则用 REST 拉公开收藏
    const username = readEnv("GITHUB_USERNAME");
    const token = readGithubToken();

    if (!username && !token) {
      throw new Error("需要配置 GITHUB_USERNAME 或 GITHUB_TOKEN");
    }

    const repos = token ? await fetchStarredReposGraphql({ username, token }) : await fetchStarredRepos({ username });

    await writeJson(starsFile, repos);
    console.log(`已通过 ${token ? "GraphQL" : "REST"} 拉取 ${repos.length} 个收藏仓库 -> ${resolveFromCwd(starsFile)}`);
  });

program
  .command("make-plan")
  .description("把收藏仓库转换为 GitHub List 分配计划")
  .action(async () => {
    // plan 只读取 AI 已经给出的 repos 分配，不再二次猜测仓库分类
    const repos = await readJson<StarredRepo[]>(starsFile);
    const taxonomy = await readJson<Taxonomy>(taxonomyFile);
    const plan = buildPlan(repos, taxonomy);

    await writeJson(planFile, plan);

    console.log(`计划 -> ${resolveFromCwd(planFile)}`);
    console.log(`需复核：${plan.summary.flaggedCount}`);
  });

program
  .command("ai-taxonomy")
  .description("根据真实收藏仓库生成新的 AI 分类")
  .option("--provider <name>", "服务提供方：api 或 codex-sdk", "api")
  .action(async (options) => {
    // 除 provider 外全部来自环境变量，避免 CLI 参数膨胀
    const provider = parseTaxonomyProvider(options.provider);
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

    const repos = await readJson<StarredRepo[]>(starsFile);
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
      codexApiKey: readEnv("CODEX_API_KEY"),
      codexBaseUrl: readEnv("CODEX_BASE_URL")
    });

    await writeJson(taxonomyFile, result);

    console.log(`服务提供方 -> ${provider}`);
    console.log(`分类数量   -> 限制 ${categoryCountLimit.min}-${categoryCountLimit.max}，已生成 ${result.categories.length}`);
    console.log(`分批策略   -> 样本 ${generationTuning.sampleSize}，每批 ${generationTuning.batchSize}`);
    console.log(`分类文件   -> ${resolveFromCwd(taxonomyFile)}`);
  });

program
  .command("taxonomy-prompt")
  .description("预览分类提示词，不调用任何 AI 服务")
  .action(async () => {
    // 预览命令和真实生成共用同一套 prompt 构造逻辑
    const repos = await readJson<StarredRepo[]>(starsFile);
    const categoryCountLimit = parseCategoryCountLimit(readEnv(categoryCountLimitEnvName));
    const generationTuning = resolveTaxonomyGenerationTuning(repos.length, {
      sampleSize: readEnv(taxonomySampleSizeEnvName),
      batchSize: readEnv(taxonomyBatchSizeEnvName)
    });
    const prompt = buildTaxonomyPromptPreview(repos, categoryCountLimit, generationTuning);

    await writeText(promptFile, prompt);
    console.log(`提示词 -> ${resolveFromCwd(promptFile)}`);
    console.log(`分类数量 -> 限制 ${categoryCountLimit.min}-${categoryCountLimit.max}`);
    console.log(`分批策略 -> 样本 ${generationTuning.sampleSize}，每批 ${generationTuning.batchSize}`);
    console.log(`字符数 -> ${prompt.length}`);
  });

program
  .command("graphql-apply")
  .description("通过 GitHub GraphQL User Lists mutation 应用计划；默认只试运行，带 --yes 才写入")
  .option("--yes", "真实修改 GitHub Lists；没有这个参数时只试运行")
  .action(async (options) => {
    // apply 始终按全量重建处理，避免增量参数造成半写入状态
    const token = requireGithubToken();
    const plan = await readJson<Plan>(planFile);
    let lists = await fetchViewerLists(token);
    let failed = 0;

    if (options.yes) {
      // 真实写入时先删除现有 Lists，再创建计划中的私有 Lists
      const deleted = await deleteExistingLists(token, lists);
      if (deleted.failed > 0) {
        console.log(`完成：已删除 ${deleted.deleted}，失败 ${deleted.failed}`);
        return;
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
          console.log(`已创建 List：${created.name}`);
        } catch (error) {
          failed += 1;
          console.error(`创建 List 失败：${definition.listName}`);
          console.error(error instanceof Error ? error.message : String(error));
        }
      }
    } else {
      // 试运行使用虚拟 Lists 计算更新明细，不触碰 GitHub 远端
      printResetDryRunPlan(lists, plan);
      lists = addVirtualLists(plan.listDefinitions);
    }

    if (failed > 0) {
      console.error(`已跳过仓库更新，因为有 ${failed} 个 List 操作失败`);
      console.log(`完成：已应用 0，失败 ${failed}`);
      return;
    }

    const updates = planGraphqlListUpdates(plan, lists);
    printGraphqlApplySummary(updates, Boolean(options.yes));

    if (!options.yes) {
      for (const update of updates) {
        console.log(formatUpdateLine("试运行", update));
      }
      return;
    }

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
        console.log(formatUpdateLine("已应用", update));
      } catch (error) {
        failed += 1;
        console.error(formatUpdateLine("失败", update));
        console.error(error instanceof Error ? error.message : String(error));
      }
    }

    console.log(`完成：已应用 ${applied}，失败 ${failed}`);
  });

program.parseAsync().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

function parseTaxonomyProvider(providerValue: string): TaxonomyProvider {
  if (providerValue === "api") {
    return "api";
  }

  if (providerValue === "codex-sdk") {
    return "codex-sdk";
  }

  throw new Error(`无效的分类服务提供方：${providerValue}`);
}

/** 删除当前用户已有 Star Lists，全量重建前使用 */
async function deleteExistingLists(token: string, lists: GitHubUserList[]): Promise<{ deleted: number; failed: number }> {
  let deleted = 0;
  let failed = 0;

  for (const list of lists) {
    try {
      await deleteUserList(token, list.id);
      deleted += 1;
      console.log(`已删除 List：${list.name}`);
    } catch (error) {
      failed += 1;
      console.error(`删除 List 失败：${list.name}`);
      console.error(error instanceof Error ? error.message : String(error));
    }
  }

  return { deleted, failed };
}

/** 试运行时构造和真实 GitHub List 形状一致的虚拟 Lists */
function addVirtualLists(definitions: Plan["listDefinitions"]): GitHubUserList[] {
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

/** 汇总待处理、已完成和缺失状态，先给用户一个整体判断 */
function printGraphqlApplySummary(updates: GraphqlListUpdate[], willWrite: boolean): void {
  const counts = updates.reduce<Record<string, number>>((acc, update) => {
    acc[update.status] = (acc[update.status] ?? 0) + 1;
    return acc;
  }, {});

  console.log(`${willWrite ? "应用" : "试运行"}摘要：`);
  console.log(`- 待处理：${counts.pending ?? 0}`);
  console.log(`- 已在目标 List：${counts["already-in-list"] ?? 0}`);
  console.log(`- 缺失 List：${counts["missing-list"] ?? 0}`);
  console.log(`- 缺失仓库节点 id：${counts["missing-item-id"] ?? 0}`);
}

/** 打印全量重建试运行计划，明确会删除和创建哪些 Lists */
function printResetDryRunPlan(lists: GitHubUserList[], plan: Plan): void {
  if (lists.length === 0) {
    console.log("试运行：没有需要删除的现有 Lists");
  } else {
    console.log(`试运行：将删除所有现有 Lists：${lists.map((list) => list.name).join(", ")}`);
  }

  console.log(`试运行：将创建 ${plan.listDefinitions.length} 个私有 Lists：${plan.listDefinitions.map((definition) => definition.listName).join(", ")}`);
}

/** 单仓库更新行，展示目标 List、状态和将被移除的旧 List */
function formatUpdateLine(prefix: string, update: GraphqlListUpdate): string {
  const suffix = update.reason ? ` (${update.reason})` : "";
  const removed = removedListNames(update);
  const removal = removed.length ? `；移除 [${removed.join(", ")}]` : "";
  return `${prefix}: ${update.repoFullName} -> ${update.targetListName} [${update.status}]${removal}${suffix}`;
}

/** 找出这次替换后不再保留的现有 List 名称 */
function removedListNames(update: GraphqlListUpdate): string[] {
  return update.existingListNames.filter((_, index) => !update.desiredListIds.includes(update.existingListIds[index]));
}
