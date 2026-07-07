import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// 默认镜像解决 Electron binary 首次下载在国内网络下经常失败的问题，用户仍可用 ELECTRON_MIRROR 覆盖
const defaultElectronMirror = "https://npmmirror.com/mirrors/electron/";
const env = {
  ...process.env,
  ELECTRON_MIRROR: process.env.ELECTRON_MIRROR || process.env.npm_config_electron_mirror || defaultElectronMirror
};

// install.js 负责下载 binary，cli.js 负责启动当前项目的 main 入口
const installPath = require.resolve("electron/install.js");
const cliPath = require.resolve("electron/cli.js");
const installOnly = process.argv.includes("--install-only");

await run(process.execPath, [installPath]);

if (!installOnly) {
  await run(process.execPath, [cliPath, "."]);
}

// 子进程继承 stdio，让 Electron 下载进度和启动错误直接显示在 PowerShell
function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: process.cwd(),
      env,
      stdio: "inherit",
      windowsHide: false
    });

    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} ${args.join(" ")} 退出失败：${signal ?? code}`));
      }
    });
  });
}
