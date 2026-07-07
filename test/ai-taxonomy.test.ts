import test from "node:test";
import assert from "node:assert/strict";
import { buildTaxonomyPromptPayload, formatTaxonomyPrompt, normalizeAiTaxonomyResult, parseJsonObject } from "../src/aiTaxonomy.js";
import type { CategoryConfig, StarredRepo } from "../src/types.js";

test("parses fenced JSON from an AI response", () => {
  const parsed = parseJsonObject('```json\n{"ok":true}\n```') as { ok: boolean };

  assert.equal(parsed.ok, true);
});

test("normalizes generated taxonomy with English list names", () => {
  const result = normalizeAiTaxonomyResult({
    categories: [
      category("AI Tools", ["owner/demo", "owner/agent"]),
      category("Frontend UI", ["owner/ui", "owner/demo"]),
      category("Automation Tools", ["owner/auto"]),
      category("Low-Code", ["owner/low"]),
      category("Dev Foundations", ["owner/dev"]),
      category("Review", [])
    ]
  });

  assert.equal(result.categories[0].listName, "AI Tools");
  assert.deepEqual(result.categories[0].repos, ["owner/demo", "owner/agent"]);
  assert.deepEqual(result.categories[1].repos, ["owner/ui"]);
});

test("rejects non-English list names from AI taxonomy", () => {
  assert.throws(
    () =>
      normalizeAiTaxonomyResult({
        categories: [
          category("前端 UI", ["owner/ui"]),
          category("AI Tools", ["owner/ai"]),
          category("Automation Tools", ["owner/auto"]),
          category("Low-Code", ["owner/low"]),
          category("Dev Foundations", ["owner/dev"]),
          category("Review", [])
        ]
      }),
    /non-English listName/
  );
});

test("prompt includes all repositories with full descriptions", () => {
  const longDescription = "A detailed repository description that should stay intact in the taxonomy prompt.";
  const payload = buildTaxonomyPromptPayload([
    repo({ full_name: "owner/old", starred_at: "2023-01-01T00:00:00Z" }),
    repo({ full_name: "owner/new", description: longDescription, starred_at: "2024-01-01T00:00:00Z" })
  ]);
  const prompt = formatTaxonomyPrompt(payload);

  assert.equal(payload.repoCount, 2);
  assert.deepEqual(
    payload.repositories.map((item) => item.name),
    ["owner/new", "owner/old"]
  );
  assert.equal(payload.repositories[0].description, longDescription);
  assert.match(prompt, /full_name\tdescription/);
  assert.match(prompt, /用户分类偏好：/);
  assert.match(prompt, /listName must be English/);
  assert.match(prompt, /owner\/new\tA detailed repository description/);
  assert.doesNotMatch(prompt, /Previous list summary/);
});

function category(listName: string, repos: string[]): CategoryConfig {
  return {
    listName,
    description: `${listName} projects.`,
    repos
  };
}

function repo(overrides: Partial<StarredRepo> = {}): StarredRepo {
  const fullName = overrides.full_name ?? "owner/demo";
  const [, repoName] = fullName.split("/");

  return {
    id: 1,
    node_id: "R_1",
    name: repoName ?? "demo",
    full_name: fullName,
    owner: { login: "owner" },
    html_url: `https://github.com/${fullName}`,
    description: "A useful demo repo.",
    language: "TypeScript",
    topics: ["ai", "tools"],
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
