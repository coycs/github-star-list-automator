#!/usr/bin/env node
import { rm, stat } from "node:fs/promises";
import { Command } from "commander";
import {
  buildTaxonomyPromptPayload,
  formatTaxonomyPrompt,
  generateTaxonomy,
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
  findMissingListDefinitions,
  planGraphqlListUpdates,
  updateUserListsForItem
} from "./githubGraphql.js";
import { readJson, resolveFromCwd, writeJson, writeText } from "./io.js";
import type { GitHubUserList, GraphqlListUpdate, Plan, StarredRepo, Taxonomy } from "./types.js";

const generatedProcessFiles = [
  "data/stars.raw.json",
  "data/taxonomy.ai.json",
  "data/plan.json",
  "data/taxonomy.prompt.txt"
];

const program = new Command();

program
  .name("star-lists")
  .description("Plan and automate GitHub Star Lists with GitHub GraphQL and AI-assisted taxonomy generation.")
  .version("0.1.0");

program
  .command("fetch-stars")
  .description("Fetch starred repositories. Uses GraphQL when a token is available, REST only as public fallback.")
  .option("-u, --username <name>", "GitHub username. If omitted, /user/starred is used with GITHUB_TOKEN.")
  .option("-o, --out <file>", "Output JSON file.", "data/stars.raw.json")
  .option("--token-env <name>", "Environment variable that stores the GitHub token.", "GITHUB_TOKEN")
  .option("--method <method>", "auto, graphql, or rest.", "auto")
  .option("--max-pages <n>", "Limit pages for a smoke run.", parseInteger)
  .action(async (options) => {
    const username = options.username ?? readEnv("GITHUB_USERNAME");
    const token = readGithubToken(options.tokenEnv);
    const method = parseFetchMethod(options.method);

    if (!username && !token) {
      throw new Error("需要 --username 或 GITHUB_TOKEN。公开 stars 推荐先用 --username。");
    }

    const useGraphql = method === "graphql" || (method === "auto" && Boolean(token));
    if (useGraphql && !token) {
      throw new Error("GraphQL 拉取需要 GITHUB_TOKEN。公开 stars 无 token 时可用 --method rest --username <name>。");
    }

    const repos = useGraphql
      ? await fetchStarredReposGraphql({
          username,
          token: token!,
          maxPages: options.maxPages
        })
      : await fetchStarredRepos({
          username,
          token,
          maxPages: options.maxPages
        });

    await writeJson(options.out, repos);
    console.log(`fetched ${repos.length} starred repositories via ${useGraphql ? "GraphQL" : "REST"} -> ${resolveFromCwd(options.out)}`);
  });

program
  .command("make-plan")
  .description("Classify stars into GitHub List assignments.")
  .option("-i, --input <file>", "Input stars JSON.", "data/stars.raw.json")
  .option("-t, --taxonomy <file>", "Taxonomy JSON.", "data/taxonomy.ai.json")
  .option("-o, --out <file>", "Output plan JSON.", "data/plan.json")
  .action(async (options) => {
    const repos = await readJson<StarredRepo[]>(options.input);
    const taxonomy = await readJson<Taxonomy>(options.taxonomy);
    const plan = buildPlan(repos, taxonomy);

    await writeJson(options.out, plan);

    console.log(`plan -> ${resolveFromCwd(options.out)}`);
    console.log(`flagged: ${plan.summary.flaggedCount}`);
  });

program
  .command("ai-taxonomy")
  .description("Generate a fresh taxonomy from your actual stars with API or Codex SDK providers.")
  .option("-i, --input <file>", "Input stars JSON.", "data/stars.raw.json")
  .option("-o, --out <file>", "Output taxonomy JSON.", "data/taxonomy.ai.json")
  .option("--api-key-env <name>", "Environment variable that stores the AI API key.", "AI_API_KEY")
  .option("--api-base-env <name>", "Environment variable that stores the AI API base URL.", "AI_API_BASE")
  .option("--model-env <name>", "Environment variable that stores the AI model name.", "AI_MODEL")
  .option("--model <name>", "AI model name. Overrides --model-env.")
  .option("--provider <name>", "api or codex-sdk.", "api")
  .option("--codex-api-key-env <name>", "Optional environment variable for Codex SDK API key override.", "CODEX_API_KEY")
  .option("--codex-api-base-env <name>", "Optional environment variable for Codex SDK base URL override.", "CODEX_BASE_URL")
  .option("--working-directory <dir>", "Optional SDK working directory. Defaults to the OS temp directory.")
  .option("--timeout-seconds <n>", "Abort taxonomy generation after this many seconds. Use 0 to disable.", parseNonNegativeInteger, 600)
  .option("--quiet", "Hide provider progress logs.")
  .action(async (options) => {
    const provider = parseTaxonomyProvider(options.provider);
    const apiKey = readEnv(options.apiKeyEnv);
    const model = options.model ?? readEnv(options.modelEnv);
    const baseUrl = readEnv(options.apiBaseEnv);

    if (provider === "api" && !apiKey) {
      throw new Error(`需要在环境变量 ${options.apiKeyEnv} 中配置 AI API key。`);
    }

    if (provider === "api" && !model) {
      throw new Error(`需要通过 --model 或环境变量 ${options.modelEnv} 指定 AI model。`);
    }

    const repos = await readJson<StarredRepo[]>(options.input);
    const result = await generateTaxonomy(repos, {
      provider,
      apiKey,
      model,
      baseUrl,
      codexApiKey: readEnv(options.codexApiKeyEnv),
      codexBaseUrl: readEnv(options.codexApiBaseEnv),
      workingDirectory: options.workingDirectory ? resolveFromCwd(options.workingDirectory) : undefined,
      timeoutSeconds: options.timeoutSeconds,
      quiet: Boolean(options.quiet)
    });

    await writeJson(options.out, result);

    console.log(`provider    -> ${provider}`);
    console.log(`taxonomy    -> ${resolveFromCwd(options.out)}`);
    console.log(`categories  -> ${result.categories.length}`);
  });

program
  .command("taxonomy-prompt")
  .description("Preview the taxonomy prompt without calling any AI provider.")
  .option("-i, --input <file>", "Input stars JSON.", "data/stars.raw.json")
  .option("-o, --out <file>", "Output prompt text file.", "data/taxonomy.prompt.txt")
  .option("--stdout", "Print the prompt to stdout instead of only writing a file.")
  .action(async (options) => {
    const repos = await readJson<StarredRepo[]>(options.input);
    const prompt = formatTaxonomyPrompt(buildTaxonomyPromptPayload(repos));

    await writeText(options.out, prompt);
    console.log(`prompt -> ${resolveFromCwd(options.out)}`);
    console.log(`chars  -> ${prompt.length}`);

    if (options.stdout) {
      console.log("");
      console.log(prompt);
    }
  });

program
  .command("graphql-apply")
  .description("Apply a plan through GitHub GraphQL User Lists mutations. Dry-run unless --yes is present.")
  .option("-p, --plan <file>", "Plan JSON file.", "data/plan.json")
  .option("--token-env <name>", "Environment variable that stores the GitHub token.", "GITHUB_TOKEN")
  .option("--limit <n>", "Limit assignments for a smoke run.", parseInteger)
  .option("--only <categoryId>", "Only apply one category.")
  .option("--start-from <fullName>", "Resume from a repository full name, e.g. owner/repo.")
  .option("--skip-create-lists", "Do not create missing Lists.")
  .option("--public-lists", "Create rebuilt Lists as public. Lists are private by default.")
  .option("--preserve-lists", "Do not reset GitHub Lists before applying; update existing Lists incrementally.")
  .option("--skip-flagged", "Skip archived/stale/low-metadata assignments.")
  .option("--yes", "Actually mutate GitHub Lists. Without this flag, the command is dry-run.")
  .action(async (options) => {
    const token = requireGithubToken(options.tokenEnv);
    const plan = await readJson<Plan>(options.plan);
    const shouldResetLists = !options.preserveLists;
    validateApplyOptions(options, shouldResetLists);
    const shouldCreatePrivateLists = !options.publicLists;

    let lists = await fetchViewerLists(token);
    let failed = 0;

    if (shouldResetLists) {
      if (options.yes) {
        const deleted = await deleteExistingLists(token, lists);
        if (deleted.failed > 0) {
          console.log(`done: deleted ${deleted.deleted}, failed ${deleted.failed}`);
          return;
        }

        lists = [];
        for (const definition of plan.listDefinitions) {
          try {
            const created = await createUserList(token, {
              name: definition.listName,
              description: definition.description,
              isPrivate: shouldCreatePrivateLists
            });
            lists = [...lists, created];
            console.log(`created list: ${created.name}`);
          } catch (error) {
            failed += 1;
            console.error(`failed creating list: ${definition.listName}`);
            console.error(error instanceof Error ? error.message : String(error));
          }
        }
      } else {
        printResetDryRunPlan(lists, plan, shouldCreatePrivateLists);
        lists = addVirtualLists([], plan.listDefinitions, shouldCreatePrivateLists);
      }
    } else {
      lists = await ensureMissingLists(token, plan, lists, {
        ...options,
        isPrivate: shouldCreatePrivateLists
      });
    }

    if (failed > 0) {
      console.error(`skipped repository updates because ${failed} list operation(s) failed.`);
      console.log(`done: applied 0, failed ${failed}`);
      return;
    }

    const updates = planGraphqlListUpdates(plan, lists, {
      limit: options.limit,
      only: options.only,
      startFrom: options.startFrom,
      skipFlagged: Boolean(options.skipFlagged)
    });

    printGraphqlApplySummary(updates, Boolean(options.yes));

    if (!options.yes) {
      for (const update of updates) {
        console.log(formatUpdateLine("dry-run", update));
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
        console.log(formatUpdateLine("applied", update));
      } catch (error) {
        failed += 1;
        console.error(formatUpdateLine("failed", update));
        console.error(error instanceof Error ? error.message : String(error));
      }
    }

    console.log(`done: applied ${applied}, failed ${failed}`);
  });

program
  .command("clean-files")
  .description("Remove generated process files.")
  .action(async () => {
    const resolvedFiles = generatedProcessFiles.map((filePath) => ({
      display: filePath,
      resolved: assertInsideCwd(filePath)
    }));

    let removed = 0;
    for (const file of resolvedFiles) {
      const didRemove = await removeIfExists(file.resolved);
      if (didRemove) {
        removed += 1;
        console.log(`removed: ${file.display}`);
      }
    }

    console.log(`done: removed ${removed} generated file(s).`);
  });

program.parseAsync().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

function parseInteger(value: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid positive integer: ${value}`);
  }

  return parsed;
}

function parseNonNegativeInteger(value: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid non-negative integer: ${value}`);
  }

  return parsed;
}

function parseFetchMethod(value: string): "auto" | "graphql" | "rest" {
  if (value === "auto" || value === "graphql" || value === "rest") {
    return value;
  }

  throw new Error(`Invalid fetch method: ${value}`);
}

function parseTaxonomyProvider(providerValue: string): TaxonomyProvider {
  if (providerValue === "api") {
    return "api";
  }

  if (providerValue === "codex-sdk") {
    return "codex-sdk";
  }

  throw new Error(`Invalid taxonomy provider: ${providerValue}`);
}

function assertInsideCwd(filePath: string): string {
  const root = resolveFromCwd(".");
  const resolved = resolveFromCwd(filePath);
  if (!resolved.toLowerCase().startsWith(root.toLowerCase())) {
    throw new Error(`Refusing to clean outside current project: ${resolved}`);
  }

  return resolved;
}

async function removeIfExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    await rm(filePath);
    return true;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return false;
    }

    throw error;
  }
}

async function deleteExistingLists(token: string, lists: GitHubUserList[]): Promise<{ deleted: number; failed: number }> {
  let deleted = 0;
  let failed = 0;

  for (const list of lists) {
    try {
      await deleteUserList(token, list.id);
      deleted += 1;
      console.log(`deleted list: ${list.name}`);
    } catch (error) {
      failed += 1;
      console.error(`failed deleting list: ${list.name}`);
      console.error(error instanceof Error ? error.message : String(error));
    }
  }

  return { deleted, failed };
}

async function ensureMissingLists(
  token: string,
  plan: Plan,
  lists: GitHubUserList[],
  options: { only?: string; skipCreateLists?: boolean; isPrivate: boolean; yes?: boolean }
): Promise<GitHubUserList[]> {
  const missingDefinitions = findMissingListDefinitions(plan, lists, options.only);

  if (missingDefinitions.length === 0) {
    return lists;
  }

  if (options.skipCreateLists) {
    console.log(`missing lists: ${missingDefinitions.map((definition) => definition.listName).join(", ")}`);
    return lists;
  }

  if (!options.yes) {
    console.log(`dry-run: would create lists: ${missingDefinitions.map((definition) => definition.listName).join(", ")}`);
    return addVirtualLists(lists, missingDefinitions, options.isPrivate);
  }

  let nextLists = lists;
  for (const definition of missingDefinitions) {
    const created = await createUserList(token, {
      name: definition.listName,
      description: definition.description,
      isPrivate: options.isPrivate
    });
    nextLists = [...nextLists, created];
    console.log(`created list: ${created.name}`);
  }

  return nextLists;
}

function addVirtualLists(
  lists: GitHubUserList[],
  definitions: Plan["listDefinitions"],
  isPrivate: boolean
): GitHubUserList[] {
  return [
    ...lists,
    ...definitions.map((definition) => ({
      id: `DRY-RUN:${definition.categoryId}`,
      name: definition.listName,
      description: definition.description ?? null,
      isPrivate,
      slug: definition.categoryId,
      items: [],
      itemTotalCount: 0
    }))
  ];
}

function printGraphqlApplySummary(updates: GraphqlListUpdate[], willWrite: boolean): void {
  const counts = updates.reduce<Record<string, number>>((acc, update) => {
    acc[update.status] = (acc[update.status] ?? 0) + 1;
    return acc;
  }, {});

  console.log(`${willWrite ? "apply" : "dry-run"} summary:`);
  console.log(`- pending: ${counts.pending ?? 0}`);
  console.log(`- already in list: ${counts["already-in-list"] ?? 0}`);
  console.log(`- missing list: ${counts["missing-list"] ?? 0}`);
  console.log(`- missing item id: ${counts["missing-item-id"] ?? 0}`);
}

function validateApplyOptions(
  options: {
    limit?: number;
    only?: string;
    startFrom?: string;
    skipCreateLists?: boolean;
    skipFlagged?: boolean;
  },
  shouldResetLists: boolean
): void {
  if (!shouldResetLists) {
    return;
  }

  const incompatibleOptions = [
    options.limit ? "--limit" : null,
    options.only ? "--only" : null,
    options.startFrom ? "--start-from" : null,
    options.skipCreateLists ? "--skip-create-lists" : null,
    options.skipFlagged ? "--skip-flagged" : null
  ].filter((item): item is string => Boolean(item));

  if (incompatibleOptions.length > 0) {
    throw new Error(`default reset apply requires a full rebuild. Use --preserve-lists or remove: ${incompatibleOptions.join(", ")}`);
  }
}

function printResetDryRunPlan(lists: GitHubUserList[], plan: Plan, isPrivate: boolean): void {
  if (lists.length === 0) {
    console.log("dry-run: no existing lists to delete.");
  } else {
    console.log(`dry-run: would delete all existing lists: ${lists.map((list) => list.name).join(", ")}`);
  }

  const privacy = isPrivate ? "private" : "public";
  console.log(`dry-run: would create ${plan.listDefinitions.length} ${privacy} lists: ${plan.listDefinitions.map((definition) => definition.listName).join(", ")}`);
}

function formatUpdateLine(prefix: string, update: GraphqlListUpdate): string {
  const suffix = update.reason ? ` (${update.reason})` : "";
  const removed = removedListNames(update);
  const removal = removed.length ? `; remove [${removed.join(", ")}]` : "";
  return `${prefix}: ${update.repoFullName} -> ${update.targetListName} [${update.status}]${removal}${suffix}`;
}

function removedListNames(update: GraphqlListUpdate): string[] {
  return update.existingListNames.filter((_, index) => !update.desiredListIds.includes(update.existingListIds[index]));
}
