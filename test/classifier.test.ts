import test from "node:test";
import assert from "node:assert/strict";
import { classifyRepo } from "../src/classifier.js";
import type { StarredRepo, Taxonomy } from "../src/types.js";

const taxonomy: Taxonomy = {
  categories: [
    {
      listName: "AI / LLM / Agent",
      description: "LLM 应用、Agent、RAG 和模型调用相关项目。",
      repos: ["owner/demo"]
    },
    {
      listName: "Review",
      description: "AI 未明确归类、信息不足或需要手动复核的仓库。",
      repos: []
    }
  ]
};

test("classifies repositories by AI-generated repo assignments", () => {
  const result = classifyRepo(repo({ full_name: "owner/demo", topics: ["llm"], description: "RAG agent framework" }), taxonomy);

  assert.equal(result.categoryId, "ai-llm-agent");
  assert.deepEqual(result.flags, []);
});

test("puts repositories missing from taxonomy repos into review", () => {
  const result = classifyRepo(repo({ full_name: "owner/unknown", archived: true }), taxonomy);

  assert.equal(result.categoryId, "review");
  assert.ok(result.flags.includes("archived"));
  assert.ok(result.flags.includes("not-in-taxonomy"));
});

function repo(overrides: Partial<StarredRepo>): StarredRepo {
  return {
    id: 1,
    node_id: "R_1",
    name: "demo",
    full_name: "owner/demo",
    owner: { login: "owner" },
    html_url: "https://github.com/owner/demo",
    description: null,
    language: "TypeScript",
    topics: [],
    archived: false,
    disabled: false,
    stargazers_count: 100,
    forks_count: 1,
    open_issues_count: 0,
    license: null,
    created_at: "2024-01-01T00:00:00Z",
    updated_at: "2024-01-01T00:00:00Z",
    pushed_at: "2024-01-01T00:00:00Z",
    starred_at: "2024-01-01T00:00:00Z",
    ...overrides
  };
}
