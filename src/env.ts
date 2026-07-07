import "dotenv/config";

/** 读取并修剪环境变量，空字符串按未配置处理 */
export function readEnv(name: string): string | undefined {
  const value = process.env[name];
  if (!value || value.trim().length === 0) {
    return undefined;
  }

  return value.trim();
}

/** GitHub token 默认固定从 GITHUB_TOKEN 读取 */
export function readGithubToken(tokenEnvName = "GITHUB_TOKEN"): string | undefined {
  return readEnv(tokenEnvName);
}

/** 真实写入或私有数据读取前使用的 token 强校验 */
export function requireGithubToken(tokenEnvName = "GITHUB_TOKEN"): string {
  const token = readGithubToken(tokenEnvName);
  if (!token) {
    throw new Error(`需要在环境变量 ${tokenEnvName} 中配置 GitHub token`);
  }

  return token;
}
