import { contextBridge, ipcRenderer } from "electron";
import type { AppSettingsInput } from "../appSettings.js";
import type { GenerateTaxonomyResult, WorkflowMessageResult, WorkflowState } from "../appWorkflow.js";
import type { TaxonomyProvider } from "../aiTaxonomy.js";

/** Renderer 可见的唯一桌面能力集合，不暴露 node、token 或任意文件系统访问 */
export interface StarListsDesktopApi {
  readSettings(): Promise<AppSettingsInput>;
  saveSettings(input: AppSettingsInput): Promise<WorkflowState>;
  readState(): Promise<WorkflowState>;
  fetchStars(): Promise<WorkflowMessageResult>;
  buildTaxonomyPrompt(): Promise<WorkflowMessageResult>;
  generateTaxonomy(provider: TaxonomyProvider): Promise<GenerateTaxonomyResult>;
  makePlan(): Promise<WorkflowMessageResult>;
  previewApply(): Promise<WorkflowMessageResult>;
  applyPlan(): Promise<WorkflowMessageResult>;
  cancelCurrentTask(): Promise<{ cancelled: boolean; taskName?: string; message: string }>;
  onTaskStarted(callback: (taskName: string) => void): () => void;
  onTaskFinished(callback: (taskName: string) => void): () => void;
  onTaskFailed(callback: (event: { taskName: string; message: string }) => void): () => void;
  onTaskCancelled(callback: (taskName: string) => void): () => void;
  onProgress(callback: (message: string) => void): () => void;
}

/** 所有 IPC channel 都在这里集中声明，避免 Renderer 拼接任意 channel 名称 */
const api: StarListsDesktopApi = {
  readSettings: () => ipcRenderer.invoke("settings:read") as Promise<AppSettingsInput>,
  saveSettings: (input) => ipcRenderer.invoke("settings:save", input) as Promise<WorkflowState>,
  readState: () => ipcRenderer.invoke("workflow:state") as Promise<WorkflowState>,
  fetchStars: () => ipcRenderer.invoke("workflow:fetch-stars") as Promise<WorkflowMessageResult>,
  buildTaxonomyPrompt: () => ipcRenderer.invoke("workflow:taxonomy-prompt") as Promise<WorkflowMessageResult>,
  generateTaxonomy: (provider) => ipcRenderer.invoke("workflow:generate-taxonomy", provider) as Promise<GenerateTaxonomyResult>,
  makePlan: () => ipcRenderer.invoke("workflow:make-plan") as Promise<WorkflowMessageResult>,
  previewApply: () => ipcRenderer.invoke("workflow:preview-apply") as Promise<WorkflowMessageResult>,
  applyPlan: () => ipcRenderer.invoke("workflow:apply-plan") as Promise<WorkflowMessageResult>,
  cancelCurrentTask: () => ipcRenderer.invoke("workflow:cancel") as Promise<{ cancelled: boolean; taskName?: string; message: string }>,
  onTaskStarted: (callback) => subscribe("workflow:task-started", callback),
  onTaskFinished: (callback) => subscribe("workflow:task-finished", callback),
  onTaskFailed: (callback) => subscribe("workflow:task-failed", callback),
  onTaskCancelled: (callback) => subscribe("workflow:task-cancelled", callback),
  onProgress: (callback) => subscribe("workflow:progress", callback)
};

contextBridge.exposeInMainWorld("starLists", api);

/** 订阅型 IPC 统一返回取消订阅函数，防止页面热更新或重载时重复监听 */
function subscribe<T>(channel: string, callback: (value: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, value: T) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.off(channel, listener);
}
