import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultDataDir } from "../src/config.mjs";

const args = process.argv.slice(2);
const dataFlag = args.indexOf("--data-dir");
if (dataFlag !== -1 && (!args[dataFlag + 1] || args[dataFlag + 1].startsWith("--"))) throw Error("请提供 LingFlow 数据目录");
const dataDir = path.resolve(dataFlag === -1 ? defaultDataDir() : args[dataFlag + 1]);
const codexHome = path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"));
const config = path.join(codexHome, "config.toml");
const bridge = fileURLToPath(new URL("../adapters/codex/mcp.mjs", import.meta.url));
const section = [
  "[mcp_servers.lingflow]",
  `command = ${JSON.stringify(process.execPath)}`,
  `args = ${JSON.stringify([bridge, dataDir])}`,
  'env_vars = ["CODEX_APP_TOOLS_PIPE_PATH", "CODEX_APP_RUNTIME_CLI_PATH", "CODEX_ELECTRON_RESOURCES_PATH"]',
  "tool_timeout_sec = 65",
].join("\n");
const existing = existsSync(config) ? readFileSync(config, "utf8") : "";
if (existing.replace(/\r\n/g, "\n").includes(section)) {
  console.log("Codex App 中已登记 LingFlow 接入。");
} else if (/^\s*\[\[?\s*mcp_servers\s*\.\s*["']?lingflow["']?\s*[.\]]/m.test(existing)) {
  throw Error("Codex 配置已有 LingFlow 条目，请核对原设置。");
} else if (args.includes("--apply")) {
  mkdirSync(codexHome, { recursive: true });
  if (existsSync(config)) {
    if (readFileSync(config, "utf8") !== existing) throw Error("Codex 配置已变化，请重新运行");
    const backup = config + ".before-lingflow-" + Date.now() + ".bak";
    writeFileSync(backup, existing, { flag: "wx", mode: 0o600 });
    console.log("原配置备份 " + backup);
  }
  const eol = existing.includes("\r\n") ? "\r\n" : "\n";
  writeFileSync(config, (existing ? eol + eol : "") + section.replace(/\n/g, eol) + eol,
    { flag: existsSync(config) ? "a" : "wx", mode: 0o600 });
  console.log("Codex App 已登记 LingFlow 接入 " + config);
} else {
  console.log(config + "\n\n" + section);
}
