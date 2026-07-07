import "dotenv/config";

export function readEnv(name: string): string | undefined {
  const value = process.env[name];
  if (!value || value.trim().length === 0) {
    return undefined;
  }

  return value.trim();
}

export function readGithubToken(tokenEnvName = "GITHUB_TOKEN"): string | undefined {
  return readEnv(tokenEnvName);
}

export function requireGithubToken(tokenEnvName = "GITHUB_TOKEN"): string {
  const token = readGithubToken(tokenEnvName);
  if (!token) {
    throw new Error(`需要在环境变量 ${tokenEnvName} 中配置 GitHub token。`);
  }

  return token;
}
