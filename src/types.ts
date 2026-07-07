/** GitHub REST 和 GraphQL 拉取后统一使用的收藏仓库快照 */
export interface StarredRepo {
  id: number;
  node_id: string;
  name: string;
  full_name: string;
  owner: {
    login: string;
  };
  html_url: string;
  description: string | null;
  language: string | null;
  topics: string[];
  archived: boolean;
  disabled: boolean;
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  license: {
    key: string | null;
    name: string | null;
    spdx_id: string | null;
  } | null;
  created_at: string | null;
  updated_at: string | null;
  pushed_at: string | null;
  starred_at: string | null;
}

/** AI 生成的分类文件根结构 */
export interface Taxonomy {
  categories: CategoryConfig[];
}

/** 一个 GitHub Star List 的定义，以及被 AI 分配进来的仓库 */
export interface CategoryConfig {
  listName: string;
  description: string;
  repos: string[];
}

/** 单个仓库在最终计划中的目标 List 和复核标记 */
export interface Classification {
  repo: {
    nodeId: string;
    fullName: string;
    owner: string;
    name: string;
    url: string;
    description: string | null;
    language: string | null;
    topics: string[];
    archived: boolean;
    pushedAt: string | null;
    starredAt: string | null;
    stars: number;
  };
  categoryId: string;
  listName: string;
  flags: string[];
}

/** 可复核、可写入 GitHub Lists 的完整执行计划 */
export interface Plan {
  generatedAt: string;
  source: {
    repoCount: number;
    generatedBy: string;
  };
  summary: {
    byCategory: Record<string, number>;
    flaggedCount: number;
  };
  listDefinitions: Array<{
    categoryId: string;
    listName: string;
    description?: string;
  }>;
  assignments: Classification[];
}

/** GitHub User List 中已存在的仓库条目 */
export interface GitHubUserListItem {
  id: string;
  fullName: string;
  url: string;
}

/** GitHub 侧真实或试运行虚拟的 User List */
export interface GitHubUserList {
  id: string;
  name: string;
  description: string | null;
  isPrivate: boolean;
  slug: string;
  items: GitHubUserListItem[];
  itemTotalCount: number;
}

/** GraphQL 写入前的单仓库状态 */
export type GraphqlListUpdateStatus = "pending" | "already-in-list" | "missing-list" | "missing-item-id";

/** 单个仓库需要执行的 Lists 替换操作 */
export interface GraphqlListUpdate {
  status: GraphqlListUpdateStatus;
  repoFullName: string;
  repoNodeId: string | null;
  targetListName: string;
  targetListId: string | null;
  existingListIds: string[];
  existingListNames: string[];
  desiredListIds: string[];
  desiredListNames: string[];
  reason?: string;
}
