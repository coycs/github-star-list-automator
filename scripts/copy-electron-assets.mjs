import { cp, mkdir } from "node:fs/promises";
import path from "node:path";

const root = process.cwd();
const source = path.join(root, "src", "renderer");
const target = path.join(root, "dist", "src", "renderer");

// tsc 只编译 TS，Electron loadFile 需要把 HTML 和 CSS 同步到 dist
await mkdir(target, { recursive: true });
await Promise.all([
  cp(path.join(source, "index.html"), path.join(target, "index.html")),
  cp(path.join(source, "styles.css"), path.join(target, "styles.css"))
]);
