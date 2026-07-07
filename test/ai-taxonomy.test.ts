import test from "node:test";
import assert from "node:assert/strict";
import {
  buildTaxonomyAssignmentPromptPayload,
  buildTaxonomyDefinitionPromptPayload,
  buildTaxonomyPromptPreview,
  formatTaxonomyAssignmentPrompt,
  formatTaxonomyDefinitionPrompt,
  mergeTaxonomyAssignments,
  normalizeAiTaxonomyResult,
  normalizeTaxonomyAssignments,
  normalizeTaxonomyDefinitions,
  parseCategoryCountLimit,
  parseJsonObject,
  resolveTaxonomyGenerationTuning,
  taxonomyAssignmentJsonSchema,
  taxonomyDefinitionJsonSchema,
  type CategoryDefinition,
  type PromptRepo,
  type TaxonomyAssignment
} from "../src/aiTaxonomy.js";
import type { CategoryConfig, StarredRepo } from "../src/types.js";

test("解析 AI 响应中的代码块 JSON", () => {
  const parsed = parseJsonObject('```json\n{"ok":true}\n```') as { ok: boolean };

  assert.equal(parsed.ok, true);
});

test("归一化最终分类并去掉重复仓库归属", () => {
  const result = normalizeAiTaxonomyResult({
    categories: [
      category("AI Tools", ["owner/demo", "owner/agent"]),
      category("Frontend UI", ["owner/ui", "owner/demo"]),
      category("Review", [])
    ]
  });

  assert.equal(result.categories[0].listName, "AI Tools");
  assert.deepEqual(result.categories[0].repos, ["owner/demo", "owner/agent"]);
  assert.deepEqual(result.categories[1].repos, ["owner/ui"]);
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

test("使用自定义分类数量限制和自动分批规模配置", () => {
  const categoryLimit = parseCategoryCountLimit("2-3");
  const tuning = resolveTaxonomyGenerationTuning(620);
  const definitionSchema = taxonomyDefinitionJsonSchema(categoryLimit) as {
    properties: {
      categories: {
        minItems: number;
        maxItems: number;
      };
    };
  };
  const assignmentSchema = taxonomyAssignmentJsonSchema(tuning.batchSize) as {
    properties: {
      assignments: {
        minItems: number;
        maxItems: number;
      };
    };
  };

  assert.deepEqual(categoryLimit, { min: 2, max: 3 });
  assert.deepEqual(tuning, { sampleSize: 186, batchSize: 120 });
  assert.equal(definitionSchema.properties.categories.minItems, 2);
  assert.equal(definitionSchema.properties.categories.maxItems, 3);
  assert.equal(assignmentSchema.properties.assignments.minItems, 120);
  assert.equal(assignmentSchema.properties.assignments.maxItems, 120);
});

test("允许环境变量覆盖自动分批规模", () => {
  assert.deepEqual(resolveTaxonomyGenerationTuning(620, { sampleSize: "200", batchSize: "100" }), {
    sampleSize: 200,
    batchSize: 100
  });
  assert.deepEqual(resolveTaxonomyGenerationTuning(50), {
    sampleSize: 50,
    batchSize: 50
  });
});

test("拒绝无效配置", () => {
  assert.throws(() => parseCategoryCountLimit("20-1"), /min <= max/);
  assert.throws(() => parseCategoryCountLimit("0-20"), /正整数/);
  assert.throws(() => parseCategoryCountLimit("many"), /<min>-<max>/);
  assert.throws(() => resolveTaxonomyGenerationTuning(10, { sampleSize: "0" }), /AI_TAXONOMY_SAMPLE_SIZE 必须是正整数/);
  assert.throws(() => resolveTaxonomyGenerationTuning(10, { batchSize: "1.5" }), /AI_TAXONOMY_BATCH_SIZE 必须是正整数/);
});

test("分类定义提示词只使用代表性样本且不要求输出 repos", () => {
  const payload = buildTaxonomyDefinitionPromptPayload(
    [
      repo({ full_name: "owner/oldest", starred_at: "2020-01-01T00:00:00Z" }),
      repo({ full_name: "owner/old", starred_at: "2021-01-01T00:00:00Z" }),
      repo({ full_name: "owner/mid", starred_at: "2022-01-01T00:00:00Z" }),
      repo({ full_name: "owner/new", starred_at: "2023-01-01T00:00:00Z" }),
      repo({ full_name: "owner/newest", starred_at: "2024-01-01T00:00:00Z" })
    ],
    undefined,
    3
  );
  const prompt = formatTaxonomyDefinitionPrompt(payload);

  assert.equal(payload.repoCount, 5);
  assert.equal(payload.sampleCount, 3);
  assert.deepEqual(
    payload.repositories.slice(0, 2).map((item) => item.fullName),
    ["owner/newest", "owner/new"]
  );
  assert.match(prompt, /输出 JSON 结构：\{"categories":\[\{"listName"/);
  assert.match(prompt, /id\tfull_name\tdescription\tlanguage\ttopics/);
  assert.match(prompt, /必须包含兜底 listName：Review/);
  assert.doesNotMatch(prompt, /"repos":\[/);
});

test("归一化分类定义时补齐 Review 并拒绝非英文 listName", () => {
  const definitions = normalizeTaxonomyDefinitions({
    categories: [{ listName: "AI Tools", description: "AI 应用项目" }]
  });

  assert.deepEqual(
    definitions.map((definition) => definition.listName),
    ["AI Tools", "Review"]
  );
  assert.throws(
    () =>
      normalizeTaxonomyDefinitions({
        categories: [{ listName: "前端工具", description: "UI 项目" }]
      }),
    /非英文 listName/
  );
});

test("批量归类提示词使用短 id 输出", () => {
  const repositories = promptRepos().slice(0, 2);
  const prompt = formatTaxonomyAssignmentPrompt(buildTaxonomyAssignmentPromptPayload(repositories, definitions(), 1, 2));

  assert.match(prompt, /"assignments":\[\{"id":"r1","listName":"AI Tools"\}\]/);
  assert.match(prompt, /每个输入 id 必须且只能出现一次/);
  assert.match(prompt, /r1\towner\/demo/);
  assert.doesNotMatch(prompt, /"repos":/);
});

test("清洗批量归类结果时修复缺失和无效分类", () => {
  const repositories = promptRepos();
  const assignments = normalizeTaxonomyAssignments(
    {
      assignments: [
        { id: "r1", listName: "AI Tools" },
        { id: "r2", listName: "不存在的分类" },
        { id: "r2", listName: "Frontend UI" },
        { id: "bad", listName: "AI Tools" }
      ]
    },
    repositories,
    definitions()
  );

  assert.deepEqual(assignments, [
    { id: "r1", listName: "AI Tools" },
    { id: "r2", listName: "Review" },
    { id: "r3", listName: "Review" }
  ]);
});

test("合并短 id 归类结果为最终 taxonomy 结构", () => {
  const result = mergeTaxonomyAssignments(definitions(), promptRepos(), [
    { id: "r1", listName: "AI Tools" },
    { id: "r2", listName: "Frontend UI" },
    { id: "r3", listName: "AI Tools" }
  ]);

  assert.deepEqual(result.categories, [
    { listName: "AI Tools", description: "AI 应用项目", repos: ["owner/demo", "owner/agent"] },
    { listName: "Frontend UI", description: "前端界面项目", repos: ["owner/ui"] },
    { listName: "Review", description: "需要复核的项目", repos: [] }
  ]);
});

test("提示词预览包含分类定义和首批归类两个阶段", () => {
  const preview = buildTaxonomyPromptPreview([repo({ full_name: "owner/demo" }), repo({ full_name: "owner/ui" })], undefined, {
    sampleSize: 1,
    batchSize: 1
  });

  assert.match(preview, /阶段 1：分类定义提示词/);
  assert.match(preview, /阶段 2：批量归类提示词示例/);
  assert.match(preview, /批次：1\/2/);
});

function category(listName: string, repos: string[]): CategoryConfig {
  return {
    listName,
    description: `${listName} 项目`,
    repos
  };
}

function definitions(): CategoryDefinition[] {
  return [
    { listName: "AI Tools", description: "AI 应用项目" },
    { listName: "Frontend UI", description: "前端界面项目" },
    { listName: "Review", description: "需要复核的项目" }
  ];
}

function promptRepos(): PromptRepo[] {
  return [
    { id: "r1", fullName: "owner/demo", description: "AI agent demo", language: "TypeScript", topics: "ai,agent" },
    { id: "r2", fullName: "owner/ui", description: "UI library", language: "TypeScript", topics: "ui,react" },
    { id: "r3", fullName: "owner/agent", description: "LLM workflow", language: "Python", topics: "llm" }
  ];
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
