import type {
  Classification,
  GitHubUserList,
  GitHubUserListItem,
  GraphqlListUpdate,
  Plan,
  StarredRepo
} from "./types.js";
import { delay, enrichGitHubNetworkError, isTransientFetchError } from "./network.js";

const graphqlEndpoint = "https://api.github.com/graphql";

/** GraphQL 客户端基础配置，默认指向 GitHub 官方端点 */
export interface GitHubGraphqlOptions {
  token: string;
  endpoint?: string;
  retryTransient?: boolean;
}

/** GraphQL 收藏拉取配置，username 为空时读取认证用户 */
export interface FetchStarredReposGraphqlOptions extends GitHubGraphqlOptions {
  username?: string;
}

/** GitHub GraphQL 标准响应形状，errors 和 data 需要分别处理 */
interface GraphqlResponse<T> {
  data?: T;
  errors?: Array<{
    message: string;
    type?: string;
    path?: Array<string | number>;
  }>;
}

export class GitHubGraphQLClient {
  private readonly token: string;
  private readonly endpoint: string;
  private readonly retryTransient: boolean;

  constructor(options: GitHubGraphqlOptions) {
    this.token = options.token;
    this.endpoint = options.endpoint ?? graphqlEndpoint;
    this.retryTransient = options.retryTransient ?? false;
  }

  /** 发送 GraphQL 请求并统一处理 HTTP 错误、GraphQL errors 和空 data */
  async request<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const maxAttempts = this.retryTransient ? 3 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await this.requestOnce<T>(query, variables);
      } catch (error) {
        if (attempt >= maxAttempts || !isTransientFetchError(error)) {
          throw enrichGitHubNetworkError(error, "GitHub GraphQL");
        }

        await delay(600 * attempt);
      }
    }

    throw new Error("GitHub GraphQL 请求失败");
  }

  private async requestOnce<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await fetch(this.endpoint, {
      method: "POST",
      signal: AbortSignal.timeout(90_000),
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
        "User-Agent": "github-star-list-automator",
        "X-GitHub-Api-Version": "2022-11-28"
      },
      body: JSON.stringify({ query, variables })
    });

    const body = await response.text();
    if (!response.ok) {
      throw new Error(`GitHub GraphQL 请求失败：${response.status} ${response.statusText}\n${body}`);
    }

    const payload = JSON.parse(body) as GraphqlResponse<T>;
    if (payload.errors?.length) {
      const details = payload.errors
        .map((error) => {
          const path = error.path?.length ? `，路径 ${error.path.join(".")}` : "";
          const type = error.type ? ` [${error.type}]` : "";
          return `${error.message}${type}${path}`;
        })
        .join("\n");
      throw new Error(`GitHub GraphQL 返回错误：\n${details}`);
    }

    if (!payload.data) {
      throw new Error("GitHub GraphQL 响应没有包含 data");
    }

    return payload.data;
  }
}

/** 通过 GraphQL 拉取收藏仓库，可拿到 REST 路径缺失的 node id */
export async function fetchStarredReposGraphql(options: FetchStarredReposGraphqlOptions): Promise<StarredRepo[]> {
  const client = new GitHubGraphQLClient({ ...options, retryTransient: true });
  const repos: StarredRepo[] = [];
  let cursor: string | null = null;

  while (true) {
    // username 存在时读取指定用户，否则读取当前 token 对应的 viewer
    let connection: StarredRepositoryConnection | undefined;
    if (options.username) {
      const data: UserStarredResponse = await client.request<UserStarredResponse>(userStarredQuery, {
        login: options.username,
        after: cursor
      });
      connection = data.user?.starredRepositories;
    } else {
      const data: ViewerStarredResponse = await client.request<ViewerStarredResponse>(viewerStarredQuery, {
        after: cursor
      });
      connection = data.viewer.starredRepositories;
    }

    if (!connection) {
      throw new Error(`找不到 GitHub 用户或无法读取收藏仓库：${options.username}`);
    }

    repos.push(...connection.edges.map(normalizeGraphqlStarEdge));

    if (!connection.pageInfo.hasNextPage) {
      break;
    }

    cursor = connection.pageInfo.endCursor;
  }

  return repos;
}

/** 读取当前用户所有 Star Lists 及其中仓库，用于 dry-run 和真实写入前比对 */
export async function fetchViewerLists(token: string): Promise<GitHubUserList[]> {
  const client = new GitHubGraphQLClient({ token, retryTransient: true });
  const lists: GitHubUserList[] = [];
  let cursor: string | null = null;

  while (true) {
    const data: ViewerListsResponse = await client.request<ViewerListsResponse>(viewerListsQuery, { after: cursor });
    const connection: ViewerListsResponse["viewer"]["lists"] = data.viewer.lists;

    for (const node of connection.nodes ?? []) {
      if (!node) {
        continue;
      }

      const items = normalizeListItems(node.items.nodes);
      // List 内仓库也可能分页，必须继续拉取才能正确计算将被移除的旧归属
      if (node.items.pageInfo.hasNextPage) {
        items.push(...(await fetchRemainingListItems(client, node.id, node.items.pageInfo.endCursor)));
      }

      lists.push({
        id: node.id,
        name: node.name,
        description: node.description ?? null,
        isPrivate: node.isPrivate,
        slug: node.slug,
        itemTotalCount: node.items.totalCount,
        items
      });
    }

    if (!connection.pageInfo.hasNextPage) {
      break;
    }

    cursor = connection.pageInfo.endCursor;
  }

  return lists;
}

/** 创建 GitHub User List，当前 CLI 固定创建私有 List */
export async function createUserList(
  token: string,
  input: { name: string; description?: string; isPrivate?: boolean }
): Promise<GitHubUserList> {
  const client = new GitHubGraphQLClient({ token });
  const data = await client.request<CreateUserListResponse>(createUserListMutation, {
    input: {
      name: input.name,
      description: input.description,
      isPrivate: input.isPrivate ?? false
    }
  });

  return {
    id: data.createUserList.list.id,
    name: data.createUserList.list.name,
    description: data.createUserList.list.description ?? null,
    isPrivate: data.createUserList.list.isPrivate,
    slug: data.createUserList.list.slug,
    itemTotalCount: 0,
    items: []
  };
}

/** 删除一个 GitHub User List，全量重建时逐个调用 */
export async function deleteUserList(token: string, listId: string): Promise<void> {
  const client = new GitHubGraphQLClient({ token });
  await client.request<DeleteUserListResponse>(deleteUserListMutation, {
    input: {
      listId,
      clientMutationId: `delete-${listId}`
    }
  });
}

/** 用 GitHub mutation 把某个仓库的 Lists 替换成目标列表 */
export async function updateUserListsForItem(
  token: string,
  input: { itemId: string; listIds: string[] }
): Promise<string[]> {
  const client = new GitHubGraphQLClient({ token });
  const data = await client.request<UpdateUserListsForItemResponse>(updateUserListsForItemMutation, {
    input: {
      itemId: input.itemId,
      listIds: input.listIds
    }
  });

  return data.updateUserListsForItem.lists.map((list) => list.id);
}

/** 只在本地规划 GraphQL 更新，不产生远端副作用 */
export function planGraphqlListUpdates(
  plan: Plan,
  lists: GitHubUserList[]
): GraphqlListUpdate[] {
  const listByName = new Map(lists.map((list) => [normalizeName(list.name), list]));
  const listById = new Map(lists.map((list) => [list.id, list]));
  const memberships = buildMembershipMap(lists);

  return plan.assignments.map((assignment) => {
    // 目标 List 缺失或仓库 node id 缺失时不写入，交给用户先修复数据
    const target = listByName.get(normalizeName(assignment.listName));
    const repoNodeId = assignment.repo.fullName && assignment.repo ? repoNodeIdFromAssignment(assignment) : null;

    if (!repoNodeId) {
      return baseUpdate("missing-item-id", assignment, null, [], [], "计划项没有包含仓库节点 id");
    }

    if (!target) {
      return baseUpdate("missing-list", assignment, repoNodeId, [], [], "目标 List 不存在");
    }

    const existingListIds = [...(memberships.get(repoNodeId) ?? new Set<string>())];
    const desiredListIds = [target.id];
    const status = sameIds(existingListIds, desiredListIds) ? "already-in-list" : "pending";

    return {
      status,
      repoFullName: assignment.repo.fullName,
      repoNodeId,
      targetListName: assignment.listName,
      targetListId: target.id,
      existingListIds,
      existingListNames: listNamesForIds(existingListIds, listById),
      desiredListIds,
      desiredListNames: listNamesForIds(desiredListIds, listById)
    };
  });
}

function baseUpdate(
  status: GraphqlListUpdate["status"],
  assignment: Classification,
  repoNodeId: string | null,
  existingListIds: string[],
  desiredListIds: string[],
  reason: string
): GraphqlListUpdate {
  return {
    status,
    repoFullName: assignment.repo.fullName,
    repoNodeId,
    targetListName: assignment.listName,
    targetListId: null,
    existingListIds,
    existingListNames: [],
    desiredListIds,
    desiredListNames: [],
    reason
  };
}

/** GitHub mutation 需要仓库 node id，REST 或脏数据可能缺失 */
function repoNodeIdFromAssignment(assignment: Classification): string | null {
  return assignment.repo.nodeId || null;
}

/** 建立仓库 node id 到当前 List ids 的索引，用来计算替换前后差异 */
function buildMembershipMap(lists: GitHubUserList[]): Map<string, Set<string>> {
  const memberships = new Map<string, Set<string>>();

  for (const list of lists) {
    for (const item of list.items) {
      const current = memberships.get(item.id) ?? new Set<string>();
      current.add(list.id);
      memberships.set(item.id, current);
    }
  }

  return memberships;
}

/** 输出时把 List id 反查成名称，名称缺失时保留 id 便于排查 */
function listNamesForIds(ids: string[], listById: Map<string, GitHubUserList>): string[] {
  return ids.map((id) => listById.get(id)?.name ?? id);
}

/** GitHub 返回顺序不保证稳定，比较集合而不是数组顺序 */
function sameIds(left: string[], right: string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }

  const rightSet = new Set(right);
  return left.every((id) => rightSet.has(id));
}

function normalizeName(value: string): string {
  return value.trim().toLowerCase();
}

/** List items 分页兜底，确保大型 List 的归属信息完整 */
async function fetchRemainingListItems(
  client: GitHubGraphQLClient,
  listId: string,
  initialCursor: string | null
): Promise<GitHubUserListItem[]> {
  const items: GitHubUserListItem[] = [];
  let cursor = initialCursor;

  while (cursor) {
    const data = await client.request<UserListItemsResponse>(userListItemsQuery, {
      id: listId,
      after: cursor
    });

    if (!data.node) {
      break;
    }

    items.push(...normalizeListItems(data.node.items.nodes));

    if (!data.node.items.pageInfo.hasNextPage) {
      break;
    }

    cursor = data.node.items.pageInfo.endCursor;
  }

  return items;
}

/** GraphQL List items 可能混入非 Repository 节点，需要过滤 */
function normalizeListItems(nodes: Array<GraphqlUserListItemNode | null> | null | undefined): GitHubUserListItem[] {
  return (nodes ?? [])
    .filter((node): node is GraphqlRepositoryNode => Boolean(node && node.__typename === "Repository"))
    .map((node) => ({
      id: node.id,
      fullName: node.nameWithOwner,
      url: node.url
    }));
}

/** 把 GraphQL repository edge 映射成项目内部统一的 StarredRepo */
function normalizeGraphqlStarEdge(edge: GraphqlStarredRepositoryEdge): StarredRepo {
  const repo = edge.node;

  return {
    id: repo.databaseId ?? 0,
    node_id: repo.id,
    name: repo.name,
    full_name: repo.nameWithOwner,
    owner: {
      login: repo.owner.login
    },
    html_url: repo.url,
    description: repo.description ?? null,
    language: repo.primaryLanguage?.name ?? null,
    topics: (repo.repositoryTopics.nodes ?? [])
      .map((node) => node?.topic.name)
      .filter((topic): topic is string => Boolean(topic)),
    archived: repo.isArchived,
    disabled: false,
    stargazers_count: repo.stargazerCount,
    forks_count: repo.forkCount,
    open_issues_count: repo.issues.totalCount,
    license: repo.licenseInfo
      ? {
          key: repo.licenseInfo.key ?? null,
          name: repo.licenseInfo.name ?? null,
          spdx_id: repo.licenseInfo.spdxId ?? null
        }
      : null,
    created_at: repo.createdAt ?? null,
    updated_at: repo.updatedAt ?? null,
    pushed_at: repo.pushedAt ?? null,
    starred_at: edge.starredAt ?? null
  };
}

/** 收藏仓库查询字段片段，viewer 和 user 查询共用 */
const starredSelection = `
  starredRepositories(first: 100, after: $after, orderBy: { field: STARRED_AT, direction: DESC }) {
    edges {
      starredAt
      node {
        id
        databaseId
        name
        nameWithOwner
        url
        description
        isArchived
        stargazerCount
        forkCount
        createdAt
        updatedAt
        pushedAt
        owner {
          login
        }
        primaryLanguage {
          name
        }
        repositoryTopics(first: 30) {
          nodes {
            topic {
              name
            }
          }
        }
        licenseInfo {
          key
          name
          spdxId
        }
        issues(states: OPEN) {
          totalCount
        }
      }
    }
    pageInfo {
      hasNextPage
      endCursor
    }
  }
`;

const viewerStarredQuery = `
  query ViewerStarred($after: String) {
    viewer {
      ${starredSelection}
    }
  }
`;

const userStarredQuery = `
  query UserStarred($login: String!, $after: String) {
    user(login: $login) {
      ${starredSelection}
    }
  }
`;

const viewerListsQuery = `
  query ViewerLists($after: String) {
    viewer {
      lists(first: 100, after: $after) {
        nodes {
          id
          name
          description
          isPrivate
          slug
          items(first: 100) {
            totalCount
            nodes {
              __typename
              ... on Repository {
                id
                nameWithOwner
                url
              }
            }
            pageInfo {
              hasNextPage
              endCursor
            }
          }
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
`;

const userListItemsQuery = `
  query UserListItems($id: ID!, $after: String) {
    node(id: $id) {
      ... on UserList {
        items(first: 100, after: $after) {
          nodes {
            __typename
            ... on Repository {
              id
              nameWithOwner
              url
            }
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    }
  }
`;

const createUserListMutation = `
  mutation CreateUserList($input: CreateUserListInput!) {
    createUserList(input: $input) {
      list {
        id
        name
        description
        isPrivate
        slug
      }
    }
  }
`;

export const deleteUserListMutation = `
  mutation DeleteUserList($input: DeleteUserListInput!) {
    deleteUserList(input: $input) {
      clientMutationId
    }
  }
`;

const updateUserListsForItemMutation = `
  mutation UpdateUserListsForItem($input: UpdateUserListsForItemInput!) {
    updateUserListsForItem(input: $input) {
      lists {
        id
        name
      }
    }
  }
`;

interface PageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

interface GraphqlStarredRepositoryEdge {
  starredAt: string | null;
  node: {
    id: string;
    databaseId: number | null;
    name: string;
    nameWithOwner: string;
    url: string;
    description: string | null;
    isArchived: boolean;
    stargazerCount: number;
    forkCount: number;
    createdAt: string | null;
    updatedAt: string | null;
    pushedAt: string | null;
    owner: {
      login: string;
    };
    primaryLanguage: {
      name: string;
    } | null;
    repositoryTopics: {
      nodes: Array<{
        topic: {
          name: string;
        };
      } | null> | null;
    };
    licenseInfo: {
      key: string | null;
      name: string | null;
      spdxId: string | null;
    } | null;
    issues: {
      totalCount: number;
    };
  };
}

interface StarredRepositoryConnection {
  edges: GraphqlStarredRepositoryEdge[];
  pageInfo: PageInfo;
}

interface ViewerStarredResponse {
  viewer: {
    starredRepositories: StarredRepositoryConnection;
  };
}

interface UserStarredResponse {
  user: {
    starredRepositories: StarredRepositoryConnection;
  } | null;
}

interface GraphqlRepositoryNode {
  __typename: "Repository";
  id: string;
  nameWithOwner: string;
  url: string;
}

type GraphqlUserListItemNode = GraphqlRepositoryNode | { __typename: string };

interface GraphqlUserListNode {
  id: string;
  name: string;
  description: string | null;
  isPrivate: boolean;
  slug: string;
  items: {
    totalCount: number;
    nodes: Array<GraphqlUserListItemNode | null> | null;
    pageInfo: PageInfo;
  };
}

interface ViewerListsResponse {
  viewer: {
    lists: {
      nodes: Array<GraphqlUserListNode | null> | null;
      pageInfo: PageInfo;
    };
  };
}

interface UserListItemsResponse {
  node: {
    items: {
      nodes: Array<GraphqlUserListItemNode | null> | null;
      pageInfo: PageInfo;
    };
  } | null;
}

interface CreateUserListResponse {
  createUserList: {
    list: {
      id: string;
      name: string;
      description: string | null;
      isPrivate: boolean;
      slug: string;
    };
  };
}

interface DeleteUserListResponse {
  deleteUserList: {
    clientMutationId: string | null;
  };
}

interface UpdateUserListsForItemResponse {
  updateUserListsForItem: {
    lists: Array<{
      id: string;
      name: string;
    }>;
  };
}
