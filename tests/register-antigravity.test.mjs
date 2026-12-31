import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const source = path.resolve(import.meta.dirname, "..");
const script = "scripts/register-antigravity.mjs";

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), "lingflow-antigravity-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = path.join(root, "config");
  const plugin = path.join(config, "plugins", "lingflow");
  const data = path.join(root, "数据 (A & B) %PATH% !test! ^ $ '");
  const run = (...args) => spawnSync(process.execPath, [path.join(source, script), "--config-dir", config, ...args],
    { cwd: root, encoding: "utf8", windowsHide: true, env: { ...process.env, LINGFLOW_DATA_DIR: data } });
  const read = name => JSON.parse(readFileSync(path.join(plugin, name), "utf8"));
  return { root, config, plugin, data, run, read };
}

test("Antigravity previews without writing, then installs only a self-contained plugin configuration", t => {
  const { config, data, run, read } = fixture(t);
  const preview = run();
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /--apply/);
  assert.match(preview.stdout, /sidecars\/delivery\/sidecar.json/);
  assert.ok(!existsSync(config));
  mkdirSync(config);
  const shared = ["config.json", "mcp_config.json", "hooks.json"];
  for (const name of shared) writeFileSync(path.join(config, name), '{"other":"keep"}\n');
  const apply = run("--apply");
  assert.equal(apply.status, 0, apply.stderr);
  assert.equal(read("plugin.json").name, "lingflow");
  const server = read("mcp_config.json").mcpServers.bridge;
  assert.equal(server.command, process.execPath);
  assert.deepEqual(server.args, [path.join(source, "adapters/antigravity/mcp.mjs"), data]);
  assert.deepEqual(server.tools, { lingflow_connect: { eager: true }, lingflow_team: { eager: true } });
  const sidecar = read("sidecars/delivery/sidecar.json");
  assert.equal(sidecar.command, process.execPath);
  assert.deepEqual(sidecar.args, [path.join(source, "adapters/antigravity/sidecar.mjs"), data]);
  assert.ok(!("agent_permissions" in sidecar) && !("arguments" in sidecar));
  const hooks = read("hooks.json").lingflow;
  assert.equal(hooks.enabled, true);
  const matcher = new RegExp(hooks.PreToolUse[0].matcher);
  for (const tool of ["mcp_lingflow_bridge_lingflow_connect", "mcp_lingflow_bridge_lingflow_team", "call_mcp_tool"])
    assert.match(tool, matcher);
  assert.doesNotMatch("mcp_lingflow_bridge_lingflow_team_other", matcher);
  assert.deepEqual(hooks.PreToolUse[0].hooks, hooks.PreInvocation);
  assert.deepEqual(hooks.Stop, hooks.PreInvocation);
  const repeated = run("--apply", "--data-dir", data);
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.match(repeated.stdout, /已登记/);
  assert.ok(!existsSync(data));
  for (const name of shared) assert.equal(readFileSync(path.join(config, name), "utf8"), '{"other":"keep"}\n');
});

test("Antigravity registration refuses conflicting paths or local edits without overwriting the plugin", t => {
  const { plugin, run, read } = fixture(t);
  assert.notEqual(run("--config-dir", "--apply").status, 0);
  assert.notEqual(run("--apply", "--data-dir", "").status, 0);
  assert.ok(!existsSync(plugin));
  assert.equal(run("--apply").status, 0);
  const before = read("mcp_config.json");
  assert.notEqual(run("--apply", "--data-dir", "other").status, 0);
  const custom = path.join(plugin, "hooks.json");
  writeFileSync(custom, "{}");
  assert.notEqual(run("--apply").status, 0);
  assert.equal(readFileSync(custom, "utf8"), "{}");
  assert.deepEqual(read("mcp_config.json"), before);
});

test("the plugin shell command passes literal paths and preserves hook stdin", t => {
  const { root, config, plugin, data, read } = fixture(t);
  const app = path.join(root, "安装路径 (A & B) %PATH% !test! ^ $ '");
  for (const name of [script, "src/config.mjs"]) {
    mkdirSync(path.dirname(path.join(app, name)), { recursive: true });
    copyFileSync(path.join(source, name), path.join(app, name));
  }
  const hook = path.join(app, "adapters/antigravity/hook.mjs");
  mkdirSync(path.dirname(hook), { recursive: true });
  writeFileSync(hook, 'import fs from "node:fs"; console.log(JSON.stringify([process.argv.slice(1),fs.readFileSync(0,"utf8")]));');
  const apply = spawnSync(process.execPath, [path.join(app, script), "--config-dir", config, "--data-dir", data, "--apply"],
    { encoding: "utf8", windowsHide: true });
  assert.equal(apply.status, 0, apply.stderr);
  const command = read("hooks.json").lingflow.Stop[0].command;
  const input = JSON.stringify({ hookEventName: "Stop", lastUserInput: "示例" });
  const result = spawnSync(command, { cwd: plugin, input, shell: true, windowsHide: true, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const [args, stdin] = JSON.parse(result.stdout);
  // Windows may give Node an 8.3 alias for the temporary script directory.
  assert.equal(realpathSync.native(args[0]), realpathSync.native(hook));
  assert.deepEqual(args.slice(1), [data]);
  assert.equal(stdin, input);
});
