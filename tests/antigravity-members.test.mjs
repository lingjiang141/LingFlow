import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { bridge } from "../adapters/antigravity/client.mjs";
import { createRelay, windowsAgentApi } from "../adapters/antigravity/sidecar.mjs";
import { readConfig } from "../src/config.mjs";
import { startServer } from "../src/server.mjs";

const adapter = name => path.resolve(import.meta.dirname, "../adapters/antigravity", name + ".mjs");
async function fixture(t) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "lingflow-app-"));
  const root = mkdtempSync(path.join(dataDir, "项目 A-"));
  const app = await startServer({ dataDir, port: 0 });
  t.after(() => app.close());
  const config = readConfig(dataDir);
  writeFileSync(config.path, JSON.stringify({ ...config, port: app.port }));
  const api = (action, body) => bridge(dataDir, action, body);
  const ui = async (command, args, route = "call") => {
    const response = await fetch("http://127.0.0.1:" + app.port + "/api/ui/" + route, {
      method: "POST", headers: { Authorization: "Bearer " + app.uiToken, "Content-Type": "application/json" },
      body: JSON.stringify(route === "call" ? { command, args, operationId: randomUUID() } : args),
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error);
    return result;
  };
  const project = await ui("createProject", { name: "Mixed", root });
  const summary = (route = "summary") => ui(null, { projectId: project.id, compact: true }, route);
  const mcp = spawn(process.execPath, [adapter("mcp"), dataDir], { windowsHide: true });
  t.after(() => mcp.stdin.end());
  const lines = createInterface({ input: mcp.stdout })[Symbol.asyncIterator]();
  async function rpc(method, params) {
    const id = randomUUID();
    mcp.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    const message = JSON.parse((await lines.next()).value);
    assert.equal(message.id, id);
    return message.result;
  }
  async function hook(sessionId, event) {
    const child = spawn(process.execPath, [adapter("hook"), dataDir], { windowsHide: true });
    child.stdin.end(JSON.stringify({ conversationId: sessionId, rootConversationId: sessionId, cwd: root,
      transcriptPath: path.join(dataDir, "antigravity", "brain", sessionId, ".system_generated/logs/transcript.jsonl"), ...event }));
    let output = "";
    child.stdout.setEncoding("utf8");
    for await (const chunk of child.stdout) output += chunk;
    return JSON.parse(output);
  }
  const prepare = (sessionId, name, args = {}, extra = {}) => hook(sessionId, {
    hookEventName: "PreToolUse", toolCall: { id: randomUUID(), name: "mcp_lingflow_bridge_" + name, args }, ...extra,
  });
  const invoke = async (name, args) => {
    const result = await rpc("tools/call", { name, arguments: args });
    const text = result.content[0].text;
    if (result.isError) throw Error(text);
    return JSON.parse(text);
  };
  async function tool(sessionId, name, args = {}) {
    const { overwrite } = await prepare(sessionId, name, args);
    return invoke(name, { ...args, ...overwrite });
  }
  const stop = id => hook(id, { hookEventName: "Stop", fullyIdle: true });
  const team = (session, command, args) => tool(session, "lingflow_team", { command, args: JSON.stringify(args) });
  const add = (name, kind, provider = "antigravity") => ui("addRole", { projectId: project.id, name, kind, provider });
  const enable = (role, enabled) => ui("enable", { roleId: role.id, enabled });
  const bind = async (role, id) => {
    const request = await tool(id, "lingflow_connect", { roleId: role.id });
    await ui("confirmBinding", { requestId: request.id });
    await stop(id);
    await enable(role, true);
  };
  return { api, ui, summary, add, team, bind, enable, hook, stop, tool, rpc, invoke, prepare, dataDir, root };
}

test("App hook and MCP resolve the current desktop conversation separately for each tool use", async t => {
  const { rpc, invoke, prepare, hook, add, tool, team, ui, enable, summary, dataDir } = await fixture(t);
  const id = randomUUID(), peer = randomUUID();
  const role = await add("Lead", "controller");
  await add("Peer", "developer", "codex");
  assert.equal((await summary()).antigravityAvailable, true);
  assert.equal((await summary("snapshot")).antigravityAvailable, true);
  assert.equal((await rpc("initialize", {})).serverInfo.name, "lingflow");
  assert.deepEqual((await rpc("tools/list", {})).tools.map(tool => tool.name), ["lingflow_connect", "lingflow_team"]);
  await assert.rejects(invoke("lingflow_connect", { sessionId: id, cwd: dataDir }), /凭据/);
  assert.equal((await prepare(id, "lingflow_connect", {}, { rootConversationId: peer })).decision, "deny");
  assert.equal((await prepare(id, "lingflow_connect", {}, { transcriptPath: "antigravity-cli/brain" })).decision, "deny");
  const lazy = server => hook(id, { hookEventName: "PreToolUse", toolCall: { name: "call_mcp_tool",
    args: { ServerName: server, ToolName: "lingflow_connect", Arguments: "{}" } } });
  assert.deepEqual(await lazy("other"), {});
  const args = JSON.parse((await lazy("lingflow_bridge")).overwrite.Arguments);
  assert.deepEqual((await invoke("lingflow_connect", args)).projects[0].roles.map(item => item.id), [role.id]);
  await assert.rejects(invoke("lingflow_connect", args), /重新调用/);
  const request = await tool(id, "lingflow_connect", { roleId: role.id });
  assert.equal(request.confirmed, false);
  await assert.rejects(team(id, "context"), /确认绑定/);
  await ui("confirmBinding", { requestId: request.id });
  await assert.rejects(team(id, "context"), /开启角色/);
  await enable(role, true);
  assert.equal((await team(id, "context")).role.id, role.id);
  await assert.rejects(team(peer, "context"), /确认绑定/);
  const foreign = await prepare(id, "lingflow_team", {}, { cwd: dataDir });
  await assert.rejects(invoke("lingflow_team", { command: "context", ...foreign.overwrite }), /目录与项目不一致/);
});

test("App relay waits for idle, claims once, acknowledges only success and protects in-flight role actions", async t => {
  const { api, ui, team, bind, add, enable, hook, stop, summary, root, dataDir } = await fixture(t);
  const lead = await add("Lead", "controller"), dev = await add("Dev", "developer");
  const a = randomUUID(), b = randomUUID();
  const messages = [];
  let fail = false, cwd = root;
  const poll = createRelay(api, async (method, id, text) => {
    if (method === "get-conversation-metadata")
      return { response: { getConversationMetadata: { conversationId: id, workspaceUris: [cwd] } } };
    messages.push({ method, id, text });
    await assert.rejects(enable(dev, false), /正在投递/);
    return { response: { sendMessage: { recipientId: fail ? a : id } } };
  });
  await bind(lead, a);
  await bind(dev, b);
  await poll();
  assert.equal(messages.length, 0);
  const notify = text => team(a, "message", { roleId: dev.id, text });
  await hook(b, { hookEventName: "PreInvocation" });
  await notify("first");
  await poll();
  await hook(b, { hookEventName: "Stop", fullyIdle: false });
  await poll();
  assert.equal(messages.length, 0);
  await stop(b);
  cwd = dataDir;
  await poll();
  assert.equal(messages.length, 0);
  cwd = root;
  await poll();
  await poll();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].method, "send-message");
  assert.equal(messages[0].id, b);
  assert.match(messages[0].text, /lingflow_team.*[\s\S]*LingFlow 投递编号/);
  assert.equal((await summary("snapshot")).wakes.at(-1).state, "enqueued");
  assert.equal((await team(b, "inbox")).messages[0].text, "first");
  await stop(b);
  fail = true;
  await notify("second");
  await poll();
  await poll();
  assert.equal(messages.length, 2);
  assert.equal((await summary("snapshot")).wakes.at(-1).state, "pending");
  assert.match((await summary()).roles.find(r => r.id === dev.id).antigravityDeliveryIssue, /待核对/);
  await team(b, "inbox");
  await poll();
  await enable(dev, false);
  const unbind = () => ui("unbindRole", { roleId: dev.id, expectedSessionId: b });
  await assert.rejects(unbind(), /回合结束/);
  await stop(b);
  await poll();
  assert.equal((await unbind()).sessionId, null);
  await assert.rejects(team(b, "context"), /确认绑定/);
});

test("Windows resolves only the native agentapi shim and never executes a batch command", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "lingflow-agent-api-"));
  const binary = path.join(root, "language_server.exe");
  const file = path.join(root, "agentapi.bat");
  writeFileSync(binary, "");
  writeFileSync(file, `@echo off\r\n"${binary}" agentapi %*\r\n`);
  if (process.platform === "win32") assert.deepEqual(windowsAgentApi(root), [binary, "agentapi"]);
  writeFileSync(file, "echo unexpected");
  assert.throws(() => windowsAgentApi(root), /agentapi/);
});
