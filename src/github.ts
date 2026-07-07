import type { StarredRepo } from "./types.js";

export interface FetchStarsOptions {
  token?: string;
  username?: string;
  maxPages?: number;
}

const githubApi = "https://api.github.com";

export async function fetchStarredRepos(options: FetchStarsOptions): Promise<StarredRepo[]> {
  const basePath = options.username
    ? `/users/${encodeURIComponent(options.username)}/starred`
    : "/user/starred";

  const repos: StarredRepo[] = [];
  let page = 1;

  while (true) {
    if (options.maxPages && page > options.maxPages) {
      break;
    }

    const url = new URL(`${githubApi}${basePath}`);
    url.searchParams.set("per_page", "100");
    url.searchParams.set("page", String(page));
    url.searchParams.set("sort", "created");
    url.searchParams.set("direction", "desc");

    const response = await fetch(url, {
      headers: {
        Accept: "application/vnd.github.star+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {})
      }
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`GitHub API failed: ${response.status} ${response.statusText}\n${body}`);
    }

    const pageItems = (await response.json()) as unknown[];
    if (pageItems.length === 0) {
      break;
    }

    repos.push(...pageItems.map(normalizeStarItem));

    const link = response.headers.get("link");
    if (!hasNextPage(link)) {
      break;
    }

    page += 1;
  }

  return repos;
}

function hasNextPage(linkHeader: string | null): boolean {
  return Boolean(linkHeader && /rel="next"/.test(linkHeader));
}

function normalizeStarItem(item: unknown): StarredRepo {
  const starItem = item as { starred_at?: string | null; repo?: Record<string, unknown> };
  const repo = (starItem.repo ?? item) as Record<string, unknown>;
  const owner = repo.owner as { login?: string } | undefined;
  const license = repo.license as { key?: string | null; name?: string | null; spdx_id?: string | null } | null | undefined;

  return {
    id: Number(repo.id ?? 0),
    node_id: String(repo.node_id ?? ""),
    name: String(repo.name ?? ""),
    full_name: String(repo.full_name ?? ""),
    owner: {
      login: String(owner?.login ?? String(repo.full_name ?? "").split("/")[0] ?? "")
    },
    html_url: String(repo.html_url ?? ""),
    description: nullableString(repo.description),
    language: nullableString(repo.language),
    topics: Array.isArray(repo.topics) ? repo.topics.map(String) : [],
    archived: Boolean(repo.archived),
    disabled: Boolean(repo.disabled),
    stargazers_count: Number(repo.stargazers_count ?? 0),
    forks_count: Number(repo.forks_count ?? 0),
    open_issues_count: Number(repo.open_issues_count ?? 0),
    license: license
      ? {
          key: nullableString(license.key),
          name: nullableString(license.name),
          spdx_id: nullableString(license.spdx_id)
        }
      : null,
    created_at: nullableString(repo.created_at),
    updated_at: nullableString(repo.updated_at),
    pushed_at: nullableString(repo.pushed_at),
    starred_at: nullableString(starItem.starred_at)
  };
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}
