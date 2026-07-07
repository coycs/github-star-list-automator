import type { AppSettingsInput } from "../appSettings.js";
import type { WorkflowMessageResult, WorkflowState } from "../appWorkflow.js";
import type { TaxonomyProvider } from "../aiTaxonomy.js";

const form = document.querySelector<HTMLFormElement>("#settings-form");
const logOutput = document.querySelector<HTMLElement>("#log-output");
const busyLabel = document.querySelector<HTMLElement>("#busy-label");
const providerSelect = document.querySelector<HTMLSelectElement>("#provider");
const cancelTaskButton = document.querySelector<HTMLButtonElement>("#cancel-task");

// 表单字段和 AppSettingsInput 保持一一对应，保存配置时不在 Renderer 拼环境变量名
const fieldIds: Record<keyof AppSettingsInput, string> = {
  githubToken: "github-token",
  githubUsername: "github-username",
  aiApiKey: "ai-api-key",
  aiApiBase: "ai-api-base",
  aiModel: "ai-model",
  aiCategoryCountLimit: "ai-category-count-limit",
  aiTaxonomySampleSize: "ai-taxonomy-sample-size",
  aiTaxonomyBatchSize: "ai-taxonomy-batch-size",
  codexApiKey: "codex-api-key",
  codexBaseUrl: "codex-base-url"
};

// data-action 按钮代表可互斥运行的 workflow，运行中统一禁用
const workflowButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-action]"));

// 主进程会广播任务状态，Renderer 只负责更新界面和日志
window.starLists.onTaskStarted((taskName) => {
  setBusy(true, taskName);
  appendLog(`开始：${taskName}`);
});
window.starLists.onTaskFinished((taskName) => {
  setBusy(false);
  appendLog(`完成：${taskName}`);
});
window.starLists.onTaskFailed((event) => {
  setBusy(false);
  appendLog(`失败：${event.taskName}`);
  appendLog(event.message);
});
window.starLists.onTaskCancelled((taskName) => {
  setBusy(false);
  appendLog(`已终止：${taskName}`);
});
window.starLists.onProgress((message) => {
  appendLog(message);
});

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  await runUiTask("保存配置", async () => {
    const state = await window.starLists.saveSettings(readSettingsForm());
    renderState(state);
    return { message: "配置已保存" };
  });
});

for (const button of workflowButtons) {
  button.addEventListener("click", async () => {
    const action = button.dataset.action;
    if (!action) {
      return;
    }

    await runWorkflowAction(action);
  });
}

cancelTaskButton?.addEventListener("click", async () => {
  try {
    const result = await window.starLists.cancelCurrentTask();
    appendLog(result.message);
  } catch (error) {
    appendLog(errorMessage(error));
  }
});

void boot();

/** 应用启动时读取本地配置和过程文件状态，避免用户先手动刷新 */
async function boot(): Promise<void> {
  try {
    const [settings, state] = await Promise.all([window.starLists.readSettings(), window.starLists.readState()]);
    fillSettingsForm(settings);
    renderState(state);
    appendLog("应用已就绪");
  } catch (error) {
    appendLog(errorMessage(error));
  }
}

/** 把按钮动作映射到 preload 暴露的固定 workflow 能力 */
async function runWorkflowAction(action: string): Promise<void> {
  if (action === "refresh") {
    await runUiTask("刷新状态", async () => {
      const state = await window.starLists.readState();
      renderState(state);
      return { message: "状态已刷新" };
    });
    return;
  }

  if (action === "fetch-stars") {
    await runAndRefresh(() => window.starLists.fetchStars());
  } else if (action === "taxonomy-prompt") {
    await runAndRefresh(() => window.starLists.buildTaxonomyPrompt());
  } else if (action === "generate-taxonomy") {
    await runAndRefresh(() => window.starLists.generateTaxonomy((providerSelect?.value ?? "codex-sdk") as TaxonomyProvider));
  } else if (action === "make-plan") {
    await runAndRefresh(() => window.starLists.makePlan());
  } else if (action === "preview-apply") {
    await runAndRefresh(() => window.starLists.previewApply());
  } else if (action === "apply-plan") {
    if (globalThis.confirm("将删除当前 GitHub Star Lists 并按计划重建，确认继续？")) {
      await runAndRefresh(() => window.starLists.applyPlan());
    }
  }
}

/** 运行会改变本地过程文件的任务后刷新状态卡片 */
async function runAndRefresh(task: () => Promise<WorkflowMessageResult>): Promise<void> {
  await runUiTask("执行流程", async () => {
    const result = await task();
    const state = await window.starLists.readState();
    renderState(state);
    return result;
  });
}

/** UI 层任务包装只负责 busy 状态、错误展示和日志追加 */
async function runUiTask(label: string, task: () => Promise<WorkflowMessageResult>): Promise<void> {
  setBusy(true, label);
  try {
    const result = await task();
    appendResult(result);
  } catch (error) {
    appendLog(errorMessage(error));
  } finally {
    setBusy(false);
  }
}

/** 从 .env 读回的设置只回填表单，不在页面中展示 token 明文摘要 */
function fillSettingsForm(settings: AppSettingsInput): void {
  for (const [field, id] of Object.entries(fieldIds) as Array<[keyof AppSettingsInput, string]>) {
    const input = document.querySelector<HTMLInputElement>(`#${id}`);
    if (input) {
      input.value = settings[field] ?? "";
    }
  }
}

/** 空输入会被主进程解释为删除对应环境变量 */
function readSettingsForm(): AppSettingsInput {
  const values = {} as AppSettingsInput;
  for (const [field, id] of Object.entries(fieldIds) as Array<[keyof AppSettingsInput, string]>) {
    values[field] = document.querySelector<HTMLInputElement>(`#${id}`)?.value.trim();
  }

  return values;
}

/** 状态卡片只展示摘要，完整数据仍保留在 data/ 过程文件里 */
function renderState(state: WorkflowState): void {
  setText("stars-count", state.files.stars.exists ? `${state.files.stars.count ?? 0}` : "未生成");
  setText("taxonomy-count", state.files.taxonomy.exists ? `${state.files.taxonomy.count ?? 0}` : "未生成");
  setText("plan-count", state.files.plan.exists ? `${state.files.plan.count ?? 0}` : "未生成");
  setText("prompt-state", state.files.prompt.exists ? "已生成" : "未生成");
  setText("github-state", state.env.hasGithubToken ? "Token 已配置" : state.env.githubUsername ? "公开用户" : "未配置");
  setText("ai-state", state.env.hasAiApiKey ? "API 已配置" : "可用 Codex SDK");
  setText("category-limit", state.env.categoryCountLimit);
  setText("batch-state", `${state.env.taxonomySampleSize ?? "自动"} / ${state.env.taxonomyBatchSize ?? "自动"}`);
  setText("stars-path", state.files.stars.path);
  setText("taxonomy-path", state.files.taxonomy.path);
  setText("plan-path", state.files.plan.path);
  setText("prompt-path", state.files.prompt.path);
}

/** workflow 返回的一行概要和多行明细统一进入日志区 */
function appendResult(result: WorkflowMessageResult): void {
  appendLog(result.message);
  for (const line of result.lines ?? []) {
    appendLog(line);
  }
}

/** 日志只写 textContent，避免后端错误消息被当作 HTML 渲染 */
function appendLog(message: string): void {
  if (!logOutput) {
    return;
  }

  const time = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  const line = document.createElement("div");
  line.textContent = `[${time}] ${message}`;
  logOutput.append(line);
  logOutput.scrollTop = logOutput.scrollHeight;
}

/** 普通流程按钮运行中禁用，终止按钮只在有任务时可用 */
function setBusy(isBusy: boolean, label = "空闲"): void {
  document.body.toggleAttribute("data-busy", isBusy);
  for (const button of workflowButtons) {
    button.disabled = isBusy;
  }
  if (cancelTaskButton) {
    cancelTaskButton.disabled = !isBusy;
  }

  if (form) {
    for (const control of Array.from(form.elements)) {
      if (control instanceof HTMLInputElement || control instanceof HTMLButtonElement) {
        control.disabled = isBusy;
      }
    }
  }

  if (providerSelect) {
    providerSelect.disabled = isBusy;
  }

  setText("busy-label", isBusy ? label : "空闲");
  busyLabel?.classList.toggle("is-busy", isBusy);
}

function setText(id: string, value: string): void {
  const element = document.querySelector<HTMLElement>(`#${id}`);
  if (element) {
    element.textContent = value;
  }
}

/** Electron IPC 错误前缀对用户没有帮助，这里只保留真实业务错误 */
function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']+':\s*/u, "");
}
