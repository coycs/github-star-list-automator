import { readFile, writeFile } from "node:fs/promises";
import dotenv from "dotenv";
import { resolveFromCwd } from "./io.js";

/** 桌面端配置表单可写入的环境变量，token 仍只保存在本地 .env */
export interface AppSettingsInput {
  githubToken?: string;
  githubUsername?: string;
  aiApiKey?: string;
  aiApiBase?: string;
  aiModel?: string;
  aiCategoryCountLimit?: string;
  aiTaxonomySampleSize?: string;
  aiTaxonomyBatchSize?: string;
  codexApiKey?: string;
  codexBaseUrl?: string;
}

const envFile = ".env";

/** 表单字段到真实环境变量名的唯一映射，保存时只允许写这些配置项 */
const settingEnvMap: Record<keyof AppSettingsInput, string> = {
  githubToken: "GITHUB_TOKEN",
  githubUsername: "GITHUB_USERNAME",
  aiApiKey: "AI_API_KEY",
  aiApiBase: "AI_API_BASE",
  aiModel: "AI_MODEL",
  aiCategoryCountLimit: "AI_CATEGORY_COUNT_LIMIT",
  aiTaxonomySampleSize: "AI_TAXONOMY_SAMPLE_SIZE",
  aiTaxonomyBatchSize: "AI_TAXONOMY_BATCH_SIZE",
  codexApiKey: "CODEX_API_KEY",
  codexBaseUrl: "CODEX_BASE_URL"
};

/** 读取当前 .env，供 Electron 设置页回填本地配置 */
export async function readAppSettings(): Promise<AppSettingsInput> {
  const env = await readEnvFile();
  return {
    githubToken: env.GITHUB_TOKEN,
    githubUsername: env.GITHUB_USERNAME,
    aiApiKey: env.AI_API_KEY,
    aiApiBase: env.AI_API_BASE,
    aiModel: env.AI_MODEL,
    aiCategoryCountLimit: env.AI_CATEGORY_COUNT_LIMIT,
    aiTaxonomySampleSize: env.AI_TAXONOMY_SAMPLE_SIZE,
    aiTaxonomyBatchSize: env.AI_TAXONOMY_BATCH_SIZE,
    codexApiKey: env.CODEX_API_KEY,
    codexBaseUrl: env.CODEX_BASE_URL
  };
}

/** 保存 Electron 设置页提交的配置，并同步 process.env 供当前任务立即使用 */
export async function saveAppSettings(input: AppSettingsInput): Promise<void> {
  const env = await readEnvFile();

  for (const [field, envName] of Object.entries(settingEnvMap) as Array<[keyof AppSettingsInput, string]>) {
    const value = input[field]?.trim();
    if (value) {
      env[envName] = value;
      process.env[envName] = value;
    } else {
      delete env[envName];
      delete process.env[envName];
    }
  }

  await writeFile(resolveFromCwd(envFile), formatEnvFile(env), "utf8");
}

async function readEnvFile(): Promise<Record<string, string>> {
  try {
    const raw = await readFile(resolveFromCwd(envFile), "utf8");
    return dotenv.parse(raw);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return {};
    }

    throw error;
  }
}

/** 保持固定字段顺序写回 .env，减少桌面端保存配置造成的无意义 diff */
function formatEnvFile(env: Record<string, string>): string {
  const orderedNames = Object.values(settingEnvMap);
  const otherNames = Object.keys(env)
    .filter((name) => !orderedNames.includes(name))
    .sort();
  const names = [...orderedNames, ...otherNames];
  const lines = names
    .filter((name) => env[name])
    .map((name) => `${name}=${escapeEnvValue(env[name])}`);

  return `${lines.join("\n")}\n`;
}

/** dotenv 中含空格或特殊字符的值需要加引号，普通 token 保持裸值便于阅读 */
function escapeEnvValue(value: string): string {
  if (/[\s#"']/u.test(value)) {
    return JSON.stringify(value);
  }

  return value;
}
