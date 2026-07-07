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

export interface Taxonomy {
  categories: CategoryConfig[];
}

export interface CategoryConfig {
  listName: string;
  description: string;
  repos: string[];
}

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

export interface GitHubUserListItem {
  id: string;
  fullName: string;
  url: string;
}

export interface GitHubUserList {
  id: string;
  name: string;
  description: string | null;
  isPrivate: boolean;
  slug: string;
  items: GitHubUserListItem[];
  itemTotalCount: number;
}

export type GraphqlListUpdateStatus = "pending" | "already-in-list" | "missing-list" | "missing-item-id";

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
