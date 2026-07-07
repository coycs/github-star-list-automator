/** 识别 fetch/undici 在连接中断、超时、代理断开等场景抛出的瞬时错误 */
export function isTransientFetchError(error: unknown): boolean {
  const details = errorDetails(error).toLowerCase();
  return (
    details.includes("terminated") ||
    details.includes("fetch failed") ||
    details.includes("aborted") ||
    details.includes("timeout") ||
    details.includes("econnreset") ||
    details.includes("etimedout") ||
    details.includes("und_err") ||
    details.includes("network") ||
    details.includes("429") ||
    details.includes("502") ||
    details.includes("503") ||
    details.includes("504") ||
    details.includes("bad gateway") ||
    details.includes("service unavailable") ||
    details.includes("gateway timeout")
  );
}

/** 把底层 TypeError 包成能指导排查的 GitHub 网络错误，不暴露 token */
export function enrichGitHubNetworkError(error: unknown, label: string): Error {
  if (!isTransientFetchError(error)) {
    return error instanceof Error ? error : new Error(String(error));
  }

  return new Error(`${label} 网络请求或临时响应异常：${errorDetails(error)}。请检查网络、代理或稍后重试`, {
    cause: error
  });
}

/** GitHub 请求重试之间的轻量退避，避免连续打到同一个临时错误 */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** 递归展开 cause，保留 undici 底层错误线索但不暴露请求头 */
function errorDetails(error: unknown): string {
  if (error instanceof Error) {
    const cause = "cause" in error && error.cause ? `；原因：${errorDetails(error.cause)}` : "";
    return `${error.name}: ${error.message}${cause}`;
  }

  return String(error);
}
