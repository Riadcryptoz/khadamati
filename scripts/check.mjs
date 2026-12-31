import { execFileSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(path)));
    else files.push(path);
  }
  return files;
}

const files = await walk(root);
const jsFiles = files.filter((file) => /\.(js|mjs)$/.test(file));
for (const file of jsFiles) {
  execFileSync(process.execPath, ["--check", file], { stdio: "inherit" });
}
console.log(`Syntax OK: ${jsFiles.length} JS files`);

const forbidden = [
  ["__KHADAMATI_STORE__", "in-memory store must be gone"],
  ["sandbox: true", "sandbox must come from /api/config"],
  ["khadamati_orders_cache", "orders must not be cached in localStorage"],
  ["onclick=", "inline handlers break CSP"],
];
for (const file of files.filter(
  (name) => /\.(js|html|json)$/.test(name) && !name.includes("/test/")
)) {
  const content = await readFile(file, "utf8");
  for (const [pattern, message] of forbidden) {
    if (content.includes(pattern)) {
      console.error(`FAIL ${file}: found "${pattern}" (${message})`);
      process.exit(1);
    }
  }
}
console.log("Forbidden-pattern scan OK");
