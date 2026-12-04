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

const bridgePath = fileURLToPath(new URL("../adapters/codex/mcp.mjs", import.meta.url));

test("Codex App binds an existing project chat and coordinates DSH and Codex members", async t => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "lingflow-codex-app-test-"));
  const configuration = readConfig(dataDir);
  const root = mkdtempSync(path.join(os.tmpdir(), "lingflow-codex-project-"));
  const thread = (cwd = root) => ({ id: randomUUID(), cwd, status: "idle", kind: "codex", hostId: "local" });
  const controllerChat = thread(), developerChat = thread(), foreignChat = thread(dataDir);
  const threads = [controllerChat, developerChat, foreignChat];
  const deliveries = [];
  const app = await startServer({
    dataDir, port: 0,
    codexOptions: {
      pollMs: 50,
      appToolsFactory() {
        return {
          async read(id) { return { thread: threads.find(item => item.id === id), turns: [] }; },
          async send(id, text) {
            deliveries.push({ id, text });
            return { turnId: randomUUID() };
          },
          close() {},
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
  async function waitFor(check) {
    for (let i = 0; i < 220; i++) {
      const result = await check();
      if (result) return result;
      await delay(25);
    }
    assert.fail("Timed out waiting for member delivery");
  }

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
});
