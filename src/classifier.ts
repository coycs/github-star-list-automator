import type { CategoryConfig, Classification, Plan, StarredRepo, Taxonomy } from "./types.js";

interface PlanCategory extends CategoryConfig {
  id: string;
}

const unsortedCategory: PlanCategory = {
  id: "review",
  listName: "Review",
  description: "AI 未明确归类、信息不足或需要手动复核的仓库。",
  repos: []
};

export function buildPlan(repos: StarredRepo[], taxonomy: Taxonomy): Plan {
  const assignments = repos.map((repo) => classifyRepo(repo, taxonomy));
  const byCategory: Record<string, number> = {};

  for (const assignment of assignments) {
    byCategory[assignment.categoryId] = (byCategory[assignment.categoryId] ?? 0) + 1;
  }

  const definitions = planCategories(taxonomy);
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

export function classifyRepo(repo: StarredRepo, taxonomy: Taxonomy): Classification {
  const categories = planCategories(taxonomy);
  const selected = categories.find((category) =>
    category.repos.some((fullName) => normalizeRepoName(fullName) === normalizeRepoName(repo.full_name))
  );
  const category = selected ?? findUnsortedCategory(categories);
  const flags = buildFlags(repo);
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

export function categoryIdFromListName(listName: string): string {
  return (
    listName
      .toLowerCase()
      .replace(/&/g, "and")
      .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
      .replace(/^-+|-+$/g, "") || "list"
  );
}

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

function dedupeRepos(repos: string[]): string[] {
  return [...new Set(repos.map((repo) => repo.trim()).filter(Boolean))];
}

function normalizeRepoName(value: string): string {
  return value.trim().toLowerCase();
}

function normalizeListName(value: string): string {
  return value.trim().toLowerCase();
}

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
