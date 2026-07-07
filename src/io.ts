import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/** 所有过程文件都相对当前项目目录解析，CLI 不暴露自定义路径参数 */
export function resolveFromCwd(filePath: string): string {
  return path.isAbsolute(filePath) ? filePath : path.resolve(process.cwd(), filePath);
}

/** 读取 JSON 文件并交给调用方指定期望类型 */
export async function readJson<T>(filePath: string): Promise<T> {
  const resolved = resolveFromCwd(filePath);
  const raw = await readFile(resolved, "utf8");
  return JSON.parse(raw) as T;
}

/** 可选读取工具，适合未来需要检查生成文件是否存在的流程 */
export async function readJsonIfExists<T>(filePath: string): Promise<T | undefined> {
  try {
    return await readJson<T>(filePath);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return undefined;
    }

    throw error;
  }
}

/** 写入格式化 JSON，并自动创建父目录 */
export async function writeJson(filePath: string, value: unknown): Promise<void> {
  const resolved = resolveFromCwd(filePath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/** 写入普通文本文件，并自动创建父目录 */
export async function writeText(filePath: string, value: string): Promise<void> {
  const resolved = resolveFromCwd(filePath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, value, "utf8");
}
