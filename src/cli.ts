#!/usr/bin/env node
import { Command } from "commander";
import {
  applyPlanWorkflow,
  buildTaxonomyPromptWorkflow,
  fetchStarsWorkflow,
  generateTaxonomyWorkflow,
  makePlanWorkflow,
  previewApplyWorkflow,
  readWorkflowState
} from "./appWorkflow.js";
import type { TaxonomyProvider } from "./aiTaxonomy.js";

const program = new Command();

program
  .name("starforge")
  .description("StarForge 用 AI 辅助规划并自动写入 GitHub Star Lists")
  .version("0.1.0");

program
  .command("fetch-stars")
  .description("拉取 GitHub 收藏仓库")
  .action(async () => {
    printResult(await fetchStarsWorkflow());
  });

program
  .command("make-plan")
  .description("把收藏仓库转换为 GitHub List 分配计划")
  .action(async () => {
    printResult(await makePlanWorkflow());
  });

program
  .command("ai-taxonomy")
  .description("根据真实收藏仓库生成新的 AI 分类")
  .option("--provider <name>", "服务提供方：api 或 codex-sdk", "api")
  .action(async (options) => {
    const result = await generateTaxonomyWorkflow(parseTaxonomyProvider(options.provider));
    console.log(`服务提供方 -> ${result.provider}`);
    console.log(`分类数量   -> 限制 ${result.categoryLimit}，已生成 ${result.categoryCount}`);
    console.log(`分批策略   -> 样本 ${result.sampleSize}，每批 ${result.batchSize}`);
    printResult(result);
  });

program
  .command("taxonomy-prompt")
  .description("预览分类提示词，不调用任何 AI 服务")
  .action(async () => {
    printResult(await buildTaxonomyPromptWorkflow());
  });

program
  .command("graphql-apply")
  .description("通过 GitHub GraphQL User Lists mutation 应用计划；默认只试运行，带 --yes 才写入")
  .option("--yes", "真实修改 GitHub Lists；没有这个参数时只试运行")
  .action(async (options) => {
    printResult(options.yes ? await applyPlanWorkflow() : await previewApplyWorkflow());
  });

program
  .command("status")
  .description("查看本地过程文件和环境变量状态")
  .action(async () => {
    const state = await readWorkflowState();
    console.log(`收藏仓库 -> ${state.files.stars.exists ? `${state.files.stars.count} 个` : "未生成"}`);
    console.log(`分类文件 -> ${state.files.taxonomy.exists ? `${state.files.taxonomy.count} 个分类` : "未生成"}`);
    console.log(`计划文件 -> ${state.files.plan.exists ? `${state.files.plan.count} 个分配` : "未生成"}`);
    console.log(`GitHub token -> ${state.env.hasGithubToken ? "已配置" : "未配置"}`);
    console.log(`AI API key -> ${state.env.hasAiApiKey ? "已配置" : "未配置"}`);
  });

program.parseAsync().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

function parseTaxonomyProvider(providerValue: string): TaxonomyProvider {
  if (providerValue === "api") {
    return "api";
  }

  if (providerValue === "codex-sdk") {
    return "codex-sdk";
  }

  throw new Error(`无效的分类服务提供方：${providerValue}`);
}

/** CLI 输出保持一行概要加若干明细，便于 PowerShell 扫描 */
function printResult(result: { message: string; lines?: string[] }): void {
  console.log(result.message);
  for (const line of result.lines ?? []) {
    console.log(line);
  }
}
