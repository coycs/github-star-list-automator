import type {
  Classification,
  GitHubUserList,
  GitHubUserListItem,
  GraphqlListUpdate,
  Plan,
  StarredRepo
} from "./types.js";

const graphqlEndpoint = "https://api.github.com/graphql";

export interface GitHubGraphqlOptions {
  token: string;
  endpoint?: string;
}

export interface FetchStarredReposGraphqlOptions extends GitHubGraphqlOptions {
  username?: string;
  maxPages?: number;
}

export interface PlanGraphqlUpdatesOptions {
  limit?: number;
  only?: string;
  startFrom?: string;
  skipFlagged?: boolean;
}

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

  constructor(options: GitHubGraphqlOptions) {
    this.token = options.token;
    this.endpoint = options.endpoint ?? graphqlEndpoint;
  }

  async request<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const response = await fetch(this.endpoint, {
      method: "POST",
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
      throw new Error(`GitHub GraphQL failed: ${response.status} ${response.statusText}\n${body}`);
    }

    const payload = JSON.parse(body) as GraphqlResponse<T>;
    if (payload.errors?.length) {
      const details = payload.errors
        .map((error) => {
          const path = error.path?.length ? ` at ${error.path.join(".")}` : "";
          const type = error.type ? ` [${error.type}]` : "";
          return `${error.message}${type}${path}`;
        })
        .join("\n");
      throw new Error(`GitHub GraphQL returned errors:\n${details}`);
    }

    if (!payload.data) {
      throw new Error("GitHub GraphQL response did not include data.");
    }

    return payload.data;
  }
}

export async function fetchStarredReposGraphql(options: FetchStarredReposGraphqlOptions): Promise<StarredRepo[]> {
  const client = new GitHubGraphQLClient(options);
  const repos: StarredRepo[] = [];
  let cursor: string | null = null;
  let page = 1;

  while (true) {
    if (options.maxPages && page > options.maxPages) {
      break;
    }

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
      throw new Error(`GitHub user not found or stars unavailable: ${options.username}`);
    }

    repos.push(...connection.edges.map(normalizeGraphqlStarEdge));

    if (!connection.pageInfo.hasNextPage) {
      break;
    }

    cursor = connection.pageInfo.endCursor;
    page += 1;
  }

  return repos;
}

export async function fetchViewerLists(token: string): Promise<GitHubUserList[]> {
  const client = new GitHubGraphQLClient({ token });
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

export async function deleteUserList(token: string, listId: string): Promise<void> {
  const client = new GitHubGraphQLClient({ token });
  await client.request<DeleteUserListResponse>(deleteUserListMutation, {
    input: {
      listId
    }
  });
}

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

export function planGraphqlListUpdates(
  plan: Plan,
  lists: GitHubUserList[],
  options: PlanGraphqlUpdatesOptions = {}
): GraphqlListUpdate[] {
  const listByName = new Map(lists.map((list) => [normalizeName(list.name), list]));
  const listById = new Map(lists.map((list) => [list.id, list]));
  const memberships = buildMembershipMap(lists);

  return filterAssignments(plan.assignments, options).map((assignment) => {
    const target = listByName.get(normalizeName(assignment.listName));
    const repoNodeId = assignment.repo.fullName && assignment.repo ? repoNodeIdFromAssignment(assignment) : null;

    if (!repoNodeId) {
      return baseUpdate("missing-item-id", assignment, null, [], [], "Plan item does not include a repository node id.");
    }

    if (!target) {
      return baseUpdate("missing-list", assignment, repoNodeId, [], [], "Target list does not exist.");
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

export function findMissingListDefinitions(plan: Plan, lists: GitHubUserList[], only?: string): Plan["listDefinitions"] {
  const listNames = new Set(lists.map((list) => normalizeName(list.name)));
  return plan.listDefinitions.filter((definition) => {
    if (only && definition.categoryId !== only) {
      return false;
    }

    return !listNames.has(normalizeName(definition.listName));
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

function repoNodeIdFromAssignment(assignment: Classification): string | null {
  return assignment.repo.nodeId || null;
}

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

function listNamesForIds(ids: string[], listById: Map<string, GitHubUserList>): string[] {
  return ids.map((id) => listById.get(id)?.name ?? id);
}

function sameIds(left: string[], right: string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }

  const rightSet = new Set(right);
  return left.every((id) => rightSet.has(id));
}

function filterAssignments(assignments: Classification[], options: PlanGraphqlUpdatesOptions): Classification[] {
  let filtered = assignments.slice();

  if (options.only) {
    filtered = filtered.filter((assignment) => assignment.categoryId === options.only);
  }

  if (options.skipFlagged) {
    filtered = filtered.filter((assignment) => assignment.flags.length === 0);
  }

  if (options.startFrom) {
    const index = filtered.findIndex(
      (assignment) => assignment.repo.fullName.toLowerCase() === options.startFrom?.toLowerCase()
    );
    if (index >= 0) {
      filtered = filtered.slice(index);
    }
  }

  if (options.limit) {
    filtered = filtered.slice(0, options.limit);
  }

  return filtered;
}

function normalizeName(value: string): string {
  return value.trim().toLowerCase();
}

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

function normalizeListItems(nodes: Array<GraphqlUserListItemNode | null> | null | undefined): GitHubUserListItem[] {
  return (nodes ?? [])
    .filter((node): node is GraphqlRepositoryNode => Boolean(node && node.__typename === "Repository"))
    .map((node) => ({
      id: node.id,
      fullName: node.nameWithOwner,
      url: node.url
    }));
}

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

const deleteUserListMutation = `
  mutation DeleteUserList($input: DeleteUserListInput!) {
    deleteUserList(input: $input) {
      user {
        id
      }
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
    user: {
      id: string;
    };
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
