import { app, BrowserWindow, ipcMain } from "electron";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyPlanWorkflow,
  buildTaxonomyPromptWorkflow,
  fetchStarsWorkflow,
  generateTaxonomyWorkflow,
  makePlanWorkflow,
  previewApplyWorkflow,
  readWorkflowState
} from "../appWorkflow.js";
import { readAppSettings, saveAppSettings, type AppSettingsInput } from "../appSettings.js";
import type { TaxonomyProvider } from "../aiTaxonomy.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
let mainWindow: BrowserWindow | null = null;

// runningTask 和 runningController 共同表达唯一运行中的长任务，避免分类、写入等流程并发互相覆盖文件或远端状态
let runningTask: string | null = null;
let runningController: AbortController | null = null;

/** 创建唯一主窗口，桌面端所有操作都通过 preload 暴露的安全 IPC 调用 */
async function createWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 980,
    minHeight: 680,
    title: "StarForge",
    backgroundColor: "#f7f8fa",
    webPreferences: {
      preload: path.join(currentDir, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  await mainWindow.loadFile(path.resolve(currentDir, "../renderer/index.html"));
}

app.whenReady().then(async () => {
  await prepareRuntimeDirectory();
  registerIpcHandlers();
  await createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createWindow();
    }
  });
});

/** 发布版使用用户数据目录保存 .env 和 data，避免向安装目录写入过程文件 */
async function prepareRuntimeDirectory(): Promise<void> {
  if (!app.isPackaged) {
    return;
  }

  const runtimeDirectory = app.getPath("userData");
  await mkdir(runtimeDirectory, { recursive: true });
  process.chdir(runtimeDirectory);
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

function registerIpcHandlers(): void {
  // IPC 是 Renderer 访问本地文件、token 和 GitHub 的唯一入口
  ipcMain.handle("settings:read", async () => readAppSettings());
  ipcMain.handle("settings:save", async (_event, input: AppSettingsInput) => {
    await saveAppSettings(input);
    return readWorkflowState();
  });
  ipcMain.handle("workflow:state", async () => readWorkflowState());
  ipcMain.handle("workflow:cancel", async () => cancelRunningTask());
  ipcMain.handle("workflow:fetch-stars", async () => runExclusiveTask("拉取收藏仓库", () => fetchStarsWorkflow()));
  ipcMain.handle("workflow:taxonomy-prompt", async () => runExclusiveTask("预览分类提示词", () => buildTaxonomyPromptWorkflow()));
  ipcMain.handle("workflow:generate-taxonomy", async (_event, provider: TaxonomyProvider) =>
    runExclusiveTask("生成 AI 分类", (signal) =>
      generateTaxonomyWorkflow(provider, {
        onProgress: (message) => mainWindow?.webContents.send("workflow:progress", message),
        signal
      })
    )
  );
  ipcMain.handle("workflow:make-plan", async () => runExclusiveTask("生成计划", () => makePlanWorkflow()));
  ipcMain.handle("workflow:preview-apply", async () => runExclusiveTask("试运行写入", () => previewApplyWorkflow()));
  ipcMain.handle("workflow:apply-plan", async () => runExclusiveTask("真实写入", () => applyPlanWorkflow()));
}

async function runExclusiveTask<T>(taskName: string, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (runningTask) {
    throw new Error(`正在执行「${runningTask}」，请等待完成后再开始新任务`);
  }

  runningTask = taskName;
  // 每个任务独占一个 AbortController，终止按钮只影响当前任务
  runningController = new AbortController();
  mainWindow?.webContents.send("workflow:task-started", taskName);
  try {
    const result = await task(runningController.signal);
    mainWindow?.webContents.send("workflow:task-finished", taskName);
    return result;
  } catch (error) {
    const message = normalizeTaskError(error);
    if (isAbortLikeError(error) || runningController.signal.aborted) {
      mainWindow?.webContents.send("workflow:task-cancelled", taskName);
    } else {
      mainWindow?.webContents.send("workflow:task-failed", {
        taskName,
        message
      });
    }
    throw new Error(message);
  } finally {
    runningTask = null;
    runningController = null;
  }
}

function cancelRunningTask(): { cancelled: boolean; taskName?: string; message: string } {
  if (!runningTask || !runningController) {
    return {
      cancelled: false,
      message: "当前没有正在运行的任务"
    };
  }

  const taskName = runningTask;
  runningController.abort(new Error("任务已终止"));
  mainWindow?.webContents.send("workflow:progress", `正在终止：${taskName}`);
  return {
    cancelled: true,
    taskName,
    message: `已请求终止：${taskName}`
  };
}

/** IPC 错误消息需要区分用户终止和真实失败，Renderer 才能展示正确状态 */
function normalizeTaskError(error: unknown): string {
  if (isAbortLikeError(error)) {
    return "任务已终止";
  }

  return error instanceof Error ? error.message : String(error);
}

/** Codex SDK、fetch 和手动 AbortController 抛出的取消错误形态并不完全一致 */
function isAbortLikeError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || /aborted|abort|终止|cancel/i.test(error.message));
}
