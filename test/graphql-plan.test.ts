import test from "node:test";
import assert from "node:assert/strict";
import { deleteUserListMutation, planGraphqlListUpdates } from "../src/githubGraphql.js";
import type { GitHubUserList, Plan } from "../src/types.js";

test("通过替换现有 List 归属来规划 GraphQL 更新", () => {
  const updates = planGraphqlListUpdates(plan(), lists());

  assert.equal(updates.length, 1);
  assert.equal(updates[0].status, "pending");
  assert.deepEqual(updates[0].existingListIds, ["LIST_EXISTING"]);
  assert.deepEqual(updates[0].desiredListIds, ["LIST_AI"]);
});

test("仓库已在目标 List 时清理多余 List 归属", () => {
  const updates = planGraphqlListUpdates(plan(), [
    ...lists(),
    {
      id: "LIST_AI",
      name: "AI / LLM / Agent",
      description: null,
      isPrivate: false,
      slug: "ai",
      itemTotalCount: 1,
      items: [{ id: "REPO_1", fullName: "owner/demo", url: "https://github.com/owner/demo" }]
    }
  ]);

  assert.equal(updates[0].status, "pending");
  assert.deepEqual(updates[0].existingListIds, ["LIST_EXISTING", "LIST_AI"]);
  assert.deepEqual(updates[0].desiredListIds, ["LIST_AI"]);
});

test("跳过只在目标 List 中的仓库", () => {
  const updates = planGraphqlListUpdates(plan(), [
    {
      id: "LIST_AI",
      name: "AI / LLM / Agent",
      description: null,
      isPrivate: false,
      slug: "ai",
      itemTotalCount: 1,
      items: [{ id: "REPO_1", fullName: "owner/demo", url: "https://github.com/owner/demo" }]
    }
  ]);

  assert.equal(updates[0].status, "already-in-list");
});

test("删除 List mutation 不请求 user 节点", () => {
  assert.match(deleteUserListMutation, /clientMutationId/);
  assert.doesNotMatch(deleteUserListMutation, /user\s*\{/);
});

function lists(): GitHubUserList[] {
  return [
    {
      id: "LIST_EXISTING",
      name: "现有分类",
      description: null,
      isPrivate: false,
      slug: "existing",
      itemTotalCount: 1,
      items: [{ id: "REPO_1", fullName: "owner/demo", url: "https://github.com/owner/demo" }]
    },
    {
      id: "LIST_AI",
      name: "AI / LLM / Agent",
      description: null,
      isPrivate: false,
      slug: "ai",
      itemTotalCount: 0,
      items: []
    }
  ];
}

function plan(): Plan {
  return {
    generatedAt: "2026-07-07T00:00:00.000Z",
    source: {
      repoCount: 1,
      generatedBy: "test"
    },
    summary: {
      byCategory: { "ai-llm-agents": 1 },
      flaggedCount: 0
    },
    listDefinitions: [
      {
        categoryId: "ai-llm-agents",
        listName: "AI / LLM / Agent"
      }
    ],
    assignments: [
      {
        repo: {
          nodeId: "REPO_1",
          fullName: "owner/demo",
          owner: "owner",
          name: "demo",
          url: "https://github.com/owner/demo",
          description: "demo",
          language: "TypeScript",
          topics: ["llm"],
          archived: false,
          pushedAt: "2026-01-01T00:00:00Z",
          starredAt: "2026-01-02T00:00:00Z",
          stars: 10
        },
        categoryId: "ai-llm-agents",
        listName: "AI / LLM / Agent",
        flags: []
      }
    ]
  };
}
