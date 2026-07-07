import test from "node:test";
import assert from "node:assert/strict";
import {
  buildTaxonomyPromptPayload,
  formatTaxonomyPrompt,
  normalizeAiTaxonomyResult,
  parseCategoryCountLimit,
  parseJsonObject,
  taxonomyResultJsonSchema
} from "../src/aiTaxonomy.js";
import type { CategoryConfig, StarredRepo } from "../src/types.js";

test("解析 AI 响应中的代码块 JSON", () => {
  const parsed = parseJsonObject('```json\n{"ok":true}\n```') as { ok: boolean };

  assert.equal(parsed.ok, true);
});

test("归一化使用英文 listName 的生成分类", () => {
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

test("允许 AI 选择单个有用分类", () => {
  const result = normalizeAiTaxonomyResult({
    categories: [category("Developer Tools", ["owner/demo"])]
  });

  assert.equal(result.categories.length, 1);
  assert.equal(result.categories[0].listName, "Developer Tools");
});

test("拒绝超过硬性分类数量上限的结果", () => {
  assert.throws(
    () =>
      normalizeAiTaxonomyResult({
        categories: Array.from({ length: 21 }, (_, index) => category(`Category ${index + 1}`, [`owner/repo-${index + 1}`]))
      }),
    /期望范围为 1-20/
  );
});

test("使用自定义分类数量限制", () => {
  const categoryLimit = parseCategoryCountLimit("2-3");
  const payload = buildTaxonomyPromptPayload([repo()], categoryLimit);
  const prompt = formatTaxonomyPrompt(payload);
  const schema = taxonomyResultJsonSchema(categoryLimit) as {
    properties: {
      categories: {
        minItems: number;
        maxItems: number;
      };
    };
  };

  assert.equal(payload.categoryCountLimit, "2-3");
  assert.match(prompt, /硬性范围 2-3/);
  assert.equal(schema.properties.categories.minItems, 2);
  assert.equal(schema.properties.categories.maxItems, 3);
  assert.throws(
    () =>
      normalizeAiTaxonomyResult(
        {
          categories: [category("Developer Tools", ["owner/demo"])]
        },
        categoryLimit
      ),
    /期望范围为 2-3/
  );
});

test("拒绝无效的分类数量限制", () => {
  assert.throws(() => parseCategoryCountLimit("20-1"), /min <= max/);
  assert.throws(() => parseCategoryCountLimit("0-20"), /正整数/);
  assert.throws(() => parseCategoryCountLimit("many"), /<min>-<max>/);
});

test("拒绝 AI 分类中的非英文 listName", () => {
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
    /非英文 listName/
  );
});

test("提示词包含全部仓库和完整描述", () => {
  const longDescription = "一段应在分类提示词中保持完整的仓库描述";
  const payload = buildTaxonomyPromptPayload([
    repo({ full_name: "owner/old", starred_at: "2023-01-01T00:00:00Z" }),
    repo({ full_name: "owner/new", description: longDescription, starred_at: "2024-01-01T00:00:00Z" })
  ]);
  const prompt = formatTaxonomyPrompt(payload);

  assert.equal(payload.repoCount, 2);
  assert.equal(payload.categoryCountLimit, "1-20");
  assert.equal(payload.fallbackListName, "Review");
  assert.deepEqual(
    payload.repositories.map((item) => item.name),
    ["owner/new", "owner/old"]
  );
  assert.equal(payload.repositories[0].description, longDescription);
  assert.match(prompt, /分类数量：自行选择最有用的数量，硬性范围 1-20/);
  assert.match(prompt, /full_name\tdescription/);
  assert.match(prompt, /用户分类偏好：/);
  assert.match(prompt, /listName 必须使用英文/);
  assert.match(prompt, /owner\/new\t一段应在分类提示词中保持完整的仓库描述/);
  assert.doesNotMatch(prompt, /历史列表摘要/);
});

test("分类结果 schema 使用硬性分类数量限制", () => {
  const schema = taxonomyResultJsonSchema() as {
    properties: {
      categories: {
        minItems: number;
        maxItems: number;
      };
    };
  };

  assert.equal(schema.properties.categories.minItems, 1);
  assert.equal(schema.properties.categories.maxItems, 20);
});

function category(listName: string, repos: string[]): CategoryConfig {
  return {
    listName,
    description: `${listName} 项目`,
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
    description: "一个有用的演示仓库",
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
