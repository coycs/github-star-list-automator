import type { CategoryConfig, Classification, Plan, StarredRepo, Taxonomy } from "./types.js";

/** plan 内部使用的分类定义，额外带有由 listName 派生出的稳定 id */
interface PlanCategory extends CategoryConfig {
  id: string;
}

/** AI 没有明确覆盖到的仓库统一落入 Review，避免静默丢失 */
const unsortedCategory: PlanCategory = {
  id: "review",
  listName: "Review",
  description: "AI 未明确归类、信息不足或需要手动复核的仓库",
  repos: []
};

/** 把原始收藏和 AI 分类合并成可复核、可写入的计划 */
export function buildPlan(repos: StarredRepo[], taxonomy: Taxonomy): Plan {
  const assignments = repos.map((repo) => classifyRepo(repo, taxonomy));
  const byCategory: Record<string, number> = {};

  for (const assignment of assignments) {
    byCategory[assignment.categoryId] = (byCategory[assignment.categoryId] ?? 0) + 1;
  }

  const definitions = planCategories(taxonomy);
  // 只有真的有仓库落入 Review 时才补 Review 定义，避免生成空 List
  if (assignments.some((assignment) => assignment.categoryId === unsortedCategory.id) && !definitions.some((item) => item.id === unsortedCategory.id)) {
    definitions.push(unsortedCategory);
  }

  return {
    generatedAt: new Date().toISOString(),
    source: {
      repoCount: repos.length,
      generatedBy: "github-star-list-automator"
    },
    summary: {
      byCategory,
      flaggedCount: assignments.filter((item) => item.flags.length > 0).length
    },
    listDefinitions: definitions.map((category) => ({
      categoryId: category.id,
      listName: category.listName,
      description: category.description
    })),
    assignments
  };
}

/** 按 taxonomy.repos 精确匹配仓库，不再用关键词或语言二次猜分类 */
export function classifyRepo(repo: StarredRepo, taxonomy: Taxonomy): Classification {
  const categories = planCategories(taxonomy);
  const selected = categories.find((category) =>
    category.repos.some((fullName) => normalizeRepoName(fullName) === normalizeRepoName(repo.full_name))
  );
  const category = selected ?? findUnsortedCategory(categories);
  const flags = buildFlags(repo);
  // not-in-taxonomy 是人工复核信号，说明 AI 输出没有覆盖这个仓库
  if (!selected) {
    flags.push("not-in-taxonomy");
  }

  return {
    repo: {
      nodeId: repo.node_id,
      fullName: repo.full_name,
      owner: repo.owner.login,
      name: repo.name,
      url: repo.html_url,
      description: repo.description,
      language: repo.language,
      topics: repo.topics,
      archived: repo.archived,
      pushedAt: repo.pushed_at,
      starredAt: repo.starred_at,
      stars: repo.stargazers_count
    },
    categoryId: category.id,
    listName: category.listName,
    flags
  };
}

/** 把 GitHub List 名称转换成命令和计划里稳定可引用的 categoryId */
export function categoryIdFromListName(listName: string): string {
  return (
    listName
      .toLowerCase()
      .replace(/&/g, "and")
      .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
      .replace(/^-+|-+$/g, "") || "list"
  );
}

/** 清洗 AI 分类定义，跳过空名和重复名 */
function planCategories(taxonomy: Taxonomy): PlanCategory[] {
  const names = new Set<string>();
  const categories: PlanCategory[] = [];

  for (const category of taxonomy.categories) {
    const listName = category.listName.trim();
    const normalizedName = normalizeListName(listName);
    if (!listName || names.has(normalizedName)) {
      continue;
    }

    names.add(normalizedName);
    categories.push({
      id: categoryIdFromListName(listName),
      listName,
      description: typeof category.description === "string" ? category.description.trim() : "",
      repos: Array.isArray(category.repos) ? dedupeRepos(category.repos) : []
    });
  }

  return categories;
}

function findUnsortedCategory(categories: PlanCategory[]): PlanCategory {
  return categories.find((category) => normalizeListName(category.listName) === normalizeListName(unsortedCategory.listName)) ?? unsortedCategory;
}

/** 分类中的 repos 只做去重和去空，不做猜测补全 */
function dedupeRepos(repos: string[]): string[] {
  return [...new Set(repos.map((repo) => repo.trim()).filter(Boolean))];
}

function normalizeRepoName(value: string): string {
  return value.trim().toLowerCase();
}

function normalizeListName(value: string): string {
  return value.trim().toLowerCase();
}

/** 生成复核标记，帮助用户在写入前识别风险仓库 */
function buildFlags(repo: StarredRepo): string[] {
  const flags: string[] = [];

  if (repo.archived) {
    flags.push("archived");
  }

  if (repo.disabled) {
    flags.push("disabled");
  }

  if (isStale(repo.pushed_at, 36)) {
    flags.push("stale-36m");
  }

  if (!repo.description && repo.topics.length === 0) {
    flags.push("low-metadata");
  }

  return flags;
}

/** 以约 36 个月作为长期未更新仓库的提示阈值 */
function isStale(dateValue: string | null, months: number): boolean {
  if (!dateValue) {
    return false;
  }

  const timestamp = Date.parse(dateValue);
  if (Number.isNaN(timestamp)) {
    return false;
  }

  const monthMs = 30.44 * 24 * 60 * 60 * 1000;
  return Date.now() - timestamp > months * monthMs;
}
