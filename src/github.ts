import type { StarredRepo } from "./types.js";
import { delay, enrichGitHubNetworkError, isTransientFetchError } from "./network.js";

/** REST 收藏拉取参数，主要用于无 token 的公开用户兜底路径 */
export interface FetchStarsOptions {
  token?: string;
  username?: string;
}

const githubApi = "https://api.github.com";

/** 通过 REST 拉取收藏仓库，响应会统一归一化成 StarredRepo */
export async function fetchStarredRepos(options: FetchStarsOptions): Promise<StarredRepo[]> {
  const basePath = options.username
    ? `/users/${encodeURIComponent(options.username)}/starred`
    : "/user/starred";

  const repos: StarredRepo[] = [];
  let page = 1;

  while (true) {
    // REST 每页最多 100 个，依赖 Link header 判断是否继续翻页
    const url = new URL(`${githubApi}${basePath}`);
    url.searchParams.set("per_page", "100");
    url.searchParams.set("page", String(page));
    url.searchParams.set("sort", "created");
    url.searchParams.set("direction", "desc");

    const response = await fetchGitHubRest(url, options.token);

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`GitHub API 请求失败：${response.status} ${response.statusText}\n${body}`);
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

async function fetchGitHubRest(url: URL, token: string | undefined): Promise<Response> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(90_000),
        headers: {
          Accept: "application/vnd.github.star+json",
          "X-GitHub-Api-Version": "2022-11-28",
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        }
      });

      if (isTransientHttpStatus(response.status) && attempt < 3) {
        await response.text().catch(() => "");
        await delay(600 * attempt);
        continue;
      }

      return response;
    } catch (error) {
      if (attempt >= 3 || !isTransientFetchError(error)) {
        throw enrichGitHubNetworkError(error, "GitHub REST");
      }

      await delay(600 * attempt);
    }
  }

  throw new Error("GitHub REST 请求失败");
}

function isTransientHttpStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

/** GitHub REST 分页通过 Link header 暴露下一页关系 */
function hasNextPage(linkHeader: string | null): boolean {
  return Boolean(linkHeader && /rel="next"/.test(linkHeader));
}

/** REST 可能返回 starred_at 包裹结构，也可能返回裸 repo，这里统一兼容 */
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

/** 空字符串在项目内按缺失值处理，避免 prompt 出现无意义空字段 */
function nullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}
