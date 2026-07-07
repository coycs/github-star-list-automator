import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export function resolveFromCwd(filePath: string): string {
  return path.isAbsolute(filePath) ? filePath : path.resolve(process.cwd(), filePath);
}

export async function readJson<T>(filePath: string): Promise<T> {
  const resolved = resolveFromCwd(filePath);
  const raw = await readFile(resolved, "utf8");
  return JSON.parse(raw) as T;
}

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

export async function writeJson(filePath: string, value: unknown): Promise<void> {
  const resolved = resolveFromCwd(filePath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export async function writeText(filePath: string, value: string): Promise<void> {
  const resolved = resolveFromCwd(filePath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, value, "utf8");
}
