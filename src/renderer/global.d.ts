import type { StarListsDesktopApi } from "../electron/preload.js";

declare global {
  /** preload 暴露给 Renderer 的受控桌面 API */
  interface Window {
    starLists: StarListsDesktopApi;
  }
}

export {};
