import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { defaultDataDir } from "../src/config.mjs";

const { values } = parseArgs({ options: {
  apply: { type: "boolean" },
  "data-dir": { type: "string" },
  "config-dir": { type: "string" },
} });
for (const name of ["config-dir", "data-dir"]) {
  if (values[name] !== undefined && !values[name].trim()) throw Error("--" + name + " 需要目录路径");
}
const configDir = path.resolve(values["config-dir"] ?? path.join(os.homedir(), ".gemini", "config"));
const pluginDir = path.join(configDir, "plugins", "lingflow");
const dataDir = path.resolve(values["data-dir"] ?? defaultDataDir());
const adapter = name => path.resolve(import.meta.dirname, "../adapters/antigravity", name + ".mjs");
const launch = name => ({ command: process.execPath, args: [adapter(name), dataDir] });
const files = {};

function hookCommand() {
  const paths = [process.execPath, adapter("hook"), dataDir];
  if (paths.some(value => /\$\{(PLUGIN_ROOT|PLUGIN_DATA)\}/.test(value)))
    throw Error("路径中有 Antigravity 会展开的插件变量，请更换目录");
  if (process.platform !== "win32")
    return paths.map(value => "'" + value.replaceAll("'", "'\\''") + "'").join(" ");

  // Antigravity runs hooks via cmd.exe from the plugin root. Only a batch
  // file can reliably escape %VAR% in paths and disable delayed ! expansion.
  if (paths.some(value => /["\r\n]/.test(value))) throw Error("Windows 路径中不能包含双引号或换行");
  const quote = value => '"' + value.replaceAll("%", "%%").replace(/\\+$/, tail => tail + tail) + '"';
  files["scripts/hook.cmd"] = "@setlocal DisableDelayedExpansion\r\n@chcp 65001 >nul\r\n@" +
    paths.map(quote).join(" ") + "\r\n";
  return ".\\scripts\\hook.cmd";
}

const handler = { type: "command", command: hookCommand() };
const json = value => JSON.stringify(value, null, 2) + "\n";
files["mcp_config.json"] = json({ mcpServers: { bridge: {
  ...launch("mcp"),
  tools: { lingflow_connect: { eager: true }, lingflow_team: { eager: true } },
} } });
files["hooks.json"] = json({ lingflow: {
  enabled: true,
  PreToolUse: [{ matcher: "^(call_mcp_tool|mcp_lingflow_bridge_lingflow_(connect|team))$", hooks: [handler] }],
  PreInvocation: [handler],
  Stop: [handler],
} });
files["sidecars/delivery/sidecar.json"] = json({
  display_name: "LingFlow 消息投递",
  description: "将 LingFlow 待办送到已接入的 Antigravity App 会话。",
  ...launch("sidecar"),
});
// Write the manifest last so discovery sees a complete plugin.
files["plugin.json"] = json({
  $schema: "https://antigravity.google/schemas/v1/plugin.json",
  name: "lingflow",
  displayName: "LingFlow",
  description: "以当前 Antigravity App 会话加入 LingFlow，接收任务并回报进度。",
});

const installed = lstatSync(pluginDir, { throwIfNoEntry: false });
if (installed) {
  const matches = installed.isDirectory() && Object.entries(files).every(([name, content]) => {
    const file = path.join(pluginDir, name);
    return lstatSync(file, { throwIfNoEntry: false })?.isFile() && readFileSync(file, "utf8") === content;
  });
  if (!matches) throw Error("Antigravity 已有不同的 LingFlow 插件，请核对原设置。已保留 " + pluginDir);
  console.log("Antigravity App 中已登记 LingFlow 接入 " + pluginDir);
} else if (!values.apply) {
  console.log("Antigravity App 插件预览，添加 --apply 后写入 " + pluginDir);
  for (const [name, content] of Object.entries(files)) console.log("\n" + name + "\n" + content);
} else {
  mkdirSync(path.dirname(pluginDir), { recursive: true });
  mkdirSync(pluginDir);
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(pluginDir, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content, { flag: "wx", mode: 0o600 });
  }
  console.log("Antigravity App 已登记 LingFlow 接入 " + pluginDir);
}
