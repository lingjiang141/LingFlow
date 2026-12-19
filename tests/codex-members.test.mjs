import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { readConfig } from "../src/config.mjs";
import { startServer } from "../src/server.mjs";
import { createCodexAdapter } from "../adapters/codex/index.mjs";

const bridgePath = fileURLToPath(new URL("../adapters/codex/mcp.mjs", import.meta.url));

async function waitFor(check) {
  for (let i = 0; i < 220; i++) {
    const result = await check();
    if (result) return result;
    await delay(25);
  }
  assert.fail("Timed out waiting for Codex bridge");
}

test("standby keeps the desktop available without polling paused roles or keeping a helper", async t => {
  const roles = [0, 1].map(id => ({ id: String(id), sessionId: randomUUID(), enabled: false }));
  const desktop = { pipe: "fixture" };
  const calls = { bindings: 0, starts: 0, closes: 0, heartbeats: 0, sent: 0, acked: 0 };
  let wake, busy = false;
  const adapter = createCodexAdapter({
    async codexBindings() { calls.bindings++; return structuredClone(roles); },
    async heartbeat(sessions) {
      calls.heartbeats++;
      return { deliveries: wake && sessions.some(s => s.id === wake.sessionId) ? [wake] : [] };
    },
    async claimCodexWake() { return "new"; },
    async acknowledge() { calls.acked++; wake = null; },
    async catalog() { return ["project"]; },
  }, { pollMs: 20, appToolsFactory() {
    calls.starts++;
    return {
      async read(id) { return { thread: { id, kind: "codex", hostId: "local", status: busy ? "active" : "idle" } }; },
      async send() { calls.sent++; return { turnId: randomUUID() }; },
      close() { calls.closes++; },
    };
  } });
  t.after(() => adapter.close());
  const enable = (index, enabled) => adapter.withRoleAction("enable", roles[index].id, async () => {
    roles[index].enabled = enabled;
    return { enabled };
  });
  const waiting = new AbortController();
  let resumed = false;
  const standby = Promise.resolve(adapter.attach(desktop, waiting.signal)).then(() => { resumed = true; });
  await adapter.attach(desktop); // Older MCP instances still renew without waiting.
  await delay(125);
  assert.equal(resumed, false);
  assert.equal(calls.starts, 0);
  assert.equal(calls.heartbeats, 0);
  assert.ok(calls.bindings <= 1);
  assert.deepEqual(await adapter.command("catalog", { ...desktop, sessionId: roles[0].sessionId }), ["project"]);
  assert.equal(calls.starts, 1);
  assert.equal(calls.closes, 1);
  const now = Date.now;
  t.mock.method(Date, "now", () => now() + 30000); // Older than the active link's 20 s lease.
  await enable(0, true);
  await waitFor(() => resumed && calls.heartbeats >= 2);
  await standby;
  await enable(1, true);
  await enable(0, false);
  const before = calls.heartbeats;
  await waitFor(() => calls.heartbeats >= before + 2);
  assert.equal(calls.starts, 2);
  assert.equal(calls.closes, 1);
  wake = { id: "notice", sessionId: roles[1].sessionId, text: "new task" };
  await waitFor(() => calls.sent === 1);
  await enable(1, false);
  await waitFor(() => calls.acked === 1 && calls.closes === 2);
  const paused = { ...calls };
  await delay(100);
  assert.deepEqual(calls, paused);
  busy = true;
  await assert.rejects(adapter.withRoleAction("unbindRole", roles[0].id, () => assert.fail("running")), /回合结束/);
  assert.equal(calls.starts, calls.closes);
  busy = false;
  await enable(1, true);
  await waitFor(() => calls.heartbeats > paused.heartbeats);
  assert.equal(calls.sent, 1);
  assert.equal(calls.starts, calls.closes + 1);
});

test("idle MCP connections release on disconnect and shutdown, including multiple registrations", async t => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "lingflow-codex-standby-"));
  const app = await startServer({ dataDir, port: 0, codexOptions: {
    appToolsFactory: () => assert.fail("registration alone must not start App tools"),
  } });
  t.after(() => app.close());
  const configuration = readConfig(dataDir);
  writeFileSync(configuration.path, JSON.stringify({ ...configuration, port: app.port }));
  let pending = 0;
  app.server.on("request", (req, res) => {
    if (req.url !== "/api/bridge/codex/attach") return;
    pending++;
    res.once("close", () => { pending--; });
  });
  const start = () => {
    const child = spawn(process.execPath, [bridgePath, dataDir], {
      windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
      env: { ...process.env, CODEX_APP_TOOLS_PIPE_PATH: "fixture-desktop" },
    });
    t.after(() => child.kill());
    return child;
  };
  const first = start(), second = start();
  await waitFor(() => pending === 2);
  first.stdin.end();
  await waitFor(() => first.exitCode === 0 && pending === 1);
  await app.close();
  await waitFor(() => pending === 0);
  second.stdin.end();
  await waitFor(() => second.exitCode === 0);
});

test("Codex App binds an existing project chat and coordinates DSH and Codex members", async t => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "lingflow-codex-app-test-"));
  const configuration = readConfig(dataDir);
  const root = mkdtempSync(path.join(os.tmpdir(), "lingflow-codex-project-"));
  const thread = (cwd = root) => ({ id: randomUUID(), cwd, status: "idle", kind: "codex", hostId: "local" });
  const controllerChat = thread(), developerChat = thread(), foreignChat = thread(dataDir);
  const threads = [controllerChat, developerChat, foreignChat];
  const deliveries = [];
  let helpers = 0;
  const app = await startServer({
    dataDir, port: 0,
    codexOptions: {
      pollMs: 50,
      appToolsFactory() {
        helpers++;
        return {
          async read(id) { return { thread: threads.find(item => item.id === id), turns: [] }; },
          async send(id, text) {
            deliveries.push({ id, text });
            return { turnId: randomUUID() };
          },
          close() { helpers--; },
        };
      },
    },
  });
  t.after(() => app.close());
  writeFileSync(configuration.path, JSON.stringify({ ...configuration, port: app.port }));

  const mcp = spawn(process.execPath, [bridgePath, dataDir], {
    windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
    env: { ...process.env, CODEX_APP_TOOLS_PIPE_PATH: "fixture-desktop" },
  });
  t.after(() => mcp.kill());
  let next = 0;
  const pending = new Map();
  createInterface({ input: mcp.stdout }).on("line", line => {
    const { id, result } = JSON.parse(line);
    pending.get(id)?.(result);
    pending.delete(id);
  });
  const rpc = (method, params) => new Promise(resolve => {
    const id = ++next;
    pending.set(id, resolve);
    mcp.stdin.write(JSON.stringify({ id, method, params }) + "\n");
  });
  const tool = async (session, name, args) => {
    const result = await rpc("tools/call", {
      name, arguments: args, _meta: session && { "x-codex-turn-metadata": { thread_id: session.id } },
    });
    assert.ok(result.content?.[0]?.text);
    return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
  };
  const team = (session, command, args = {}) => tool(session, "lingflow_team", { command, args: JSON.stringify(args) });
  const connect = (session, roleId) => tool(session, "lingflow_connect", { roleId });
  async function post(route, token, body, expected = 200) {
    const res = await fetch(`http://127.0.0.1:${app.port}/api/${route}`, {
      method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await res.json();
    assert.equal(res.status, expected, JSON.stringify(result));
    return result;
  }
  const ui = (command, args, expected) => post("ui/call", app.uiToken, { command, args, operationId: randomUUID() }, expected);
  const dsh = (route, body) => post("bridge/" + route, configuration.bridgeToken, body);
  const snapshot = () => post("ui/snapshot", app.uiToken, {});
  assert.deepEqual((await rpc("tools/list", {})).tools.map(item => item.name), ["lingflow_connect", "lingflow_team"]);
  const project = await ui("createProject", { name: "Mixed team", root });
  const add = (kind, name, provider) => ui("addRole", { projectId: project.id, kind, name, provider });
  const controller = await add("controller", "Codex lead", "codex");
  const developer = await add("developer", "Codex developer", "codex");
  const dshMember = await add("developer", "DSH developer", undefined);
  assert.equal(controller.sessionId, null);
  assert.equal(controller.enabled, false);
  assert.match((await ui("enable", { roleId: controller.id, enabled: true }, 400)).error, /先绑定/);
  assert.match((await connect(null, controller.id)).error, /本机 Codex App/);
  assert.deepEqual((await connect(foreignChat)).projects, []);
  assert.match((await connect(foreignChat, controller.id)).error, /目录与项目不一致/);
  assert.match((await connect(controllerChat, dshMember.id)).error, /会话类型不匹配/);
  assert.deepEqual((await connect(controllerChat)).projects[0].roles.map(role => role.id), [controller.id, developer.id]);
  await post("bridge/codex/attach", app.uiToken, {}, 401);

  for (const [role, chat] of [[controller, controllerChat], [developer, developerChat]]) {
    const request = await connect(chat, role.id);
    assert.equal(request.confirmed, false);
    assert.equal((await snapshot()).roles.find(item => item.id === role.id).sessionId, null);
    assert.match((await team(chat, "context")).error, /确认绑定并开启/);
    await ui("confirmBinding", { requestId: request.id });
    assert.equal((await snapshot()).roles.find(item => item.id === role.id).sessionId, chat.id);
    assert.match((await team(chat, "context")).error, /确认绑定并开启/);
    await ui("enable", { roleId: role.id, enabled: true });
  }
  assert.match((await connect(controllerChat, developer.id)).error, /已绑定/);
  const dshBinding = await dsh("request", { roleId: dshMember.id, sessionId: "dsh-member", cwd: root });
  await ui("confirmBinding", { requestId: dshBinding.id });
  await ui("enable", { roleId: dshMember.id, enabled: true });
  const dshIdle = () => dsh("heartbeat", { sessions: [{ id: "dsh-member", state: "idle", pending: 0, jobs: 0 }] });
  await dshIdle();
  await waitFor(async () => (await snapshot()).roles.find(role => role.id === developer.id)?.connected);
  controllerChat.status = "active";
  assert.equal((await team(controllerChat, "context")).role.kind, "controller");
  const requirement = await team(controllerChat, "approve", { text: "核对输入", source: "请登记两份只读核对工作。" });
  assert.ok(requirement.id, JSON.stringify(requirement));
  for (const member of [dshMember, developer]) {
    const ticket = await team(controllerChat, "dispatch", {
      requirementId: requirement.id, developerId: member.id, title: "核对 " + member.name,
      description: "只读核对", risk: "low", readOnly: true, writes: [],
    });
    assert.ok(ticket.id ?? ticket.taskId, JSON.stringify(ticket));
  }
  const dshWake = await waitFor(async () => (await dshIdle()).deliveries.find(wake => !wake.silent));
  assert.equal(dshWake.sessionId, "dsh-member");
  const dshInbox = await dsh("call", { sessionId: "dsh-member", command: "inbox" });
  assert.equal(dshInbox.tasks[0].developerId, dshMember.id);
  await waitFor(() => deliveries.find(delivery => delivery.id === developerChat.id));
  const codexInbox = await team(developerChat, "inbox");
  assert.equal(codexInbox.tasks[0].developerId, developer.id);
  // The workbench can opt in while both providers are still working on an older requirement.
  await ui("setTestMode", { projectId: project.id, enabled: true });
  assert.match((await team(controllerChat, "context")).rules, /测试模式/);
  const experiment = await team(controllerChat, "approve", { text: "另一轮核对", source: "测试新需求" });
  assert.equal(experiment.testMode, true);
  assert.equal((await team(controllerChat, "setScopeModule", {
    requirementId: experiment.id, name: "查询", allow: ["src/query"],
  })).module.version, 1);
  assert.notEqual((await team(developerChat, "inbox")).tasks[0].testMode, true);
  assert.notEqual((await dsh("call", { sessionId: "dsh-member", command: "inbox" })).tasks[0].testMode, true);
  await ui("setTestMode", { projectId: project.id, enabled: false });
  const knowledge = await team(controllerChat, "knowledge", { requirementId: experiment.id });
  assert.deepEqual(knowledge.scopeModules[0].allow, ["src/query"]);
  assert.equal((await team(controllerChat, "message", { roleId: dshMember.id, text: "请回复核对结果" })).state, "stored");
  const messageInbox = await dsh("call", { sessionId: "dsh-member", command: "inbox" });
  await dsh("call", { sessionId: "dsh-member", command: "message", operationId: randomUUID(),
    args: { replyTo: messageInbox.messages[0].id, text: "DSH 已核对" } });
  assert.equal(deliveries.some(delivery => delivery.id === controllerChat.id), false);
  controllerChat.status = "idle";
  await waitFor(() => deliveries.find(delivery => delivery.id === controllerChat.id));
  assert.ok((await team(controllerChat, "inbox")).messages.some(message => message.text === "DSH 已核对"));
  await ui("unbindRole", { roleId: developer.id, expectedSessionId: developerChat.id });
  assert.equal((await snapshot()).roles.find(role => role.id === developer.id).sessionId, null);
  assert.equal((await connect(developerChat, developer.id)).confirmed, false);
  controllerChat.status = "active";
  await waitFor(async () => (await snapshot()).roles.find(role => role.id === controller.id).state === "running");
  await ui("enable", { roleId: controller.id, enabled: false });
  await waitFor(() => helpers === 0);
  const unbind = expected => ui("unbindRole", { roleId: controller.id, expectedSessionId: controllerChat.id }, expected);
  assert.match((await unbind(400)).error, /回合结束/);
  controllerChat.status = "idle";
  assert.equal((await unbind()).sessionId, null);
  assert.equal(helpers, 0);
});
