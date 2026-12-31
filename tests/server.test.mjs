import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { readConfig } from "../src/config.mjs";
import path from "node:path";
import { startServer } from "../src/server.mjs";
import { CONTROLLER_TURN_RULE } from "../src/role-context.mjs";
import { createRelay } from "../adapters/dsh/relay.mjs";
import { Store } from "../src/store.mjs";
test("HTTP API authenticates, rejects foreign origin and persists state", async (t) => {
  mkdirSync(".validation", { recursive: true });
  const dataDir = mkdtempSync(path.resolve(".validation", "http-"));
  const app = await startServer({ dataDir, port: 0 });
  t.after(() => app.close());
  const base = "http://127.0.0.1:" + app.port;
  assert.equal((await fetch(base + "/")).status, 200);
  const post = (route, token, body = {}, headers = {}) =>
    fetch(base + route, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    });
  assert.equal((await post("/api/ui/snapshot", "wrong")).status, 401);
  assert.equal(
    (
      await post(
        "/api/ui/snapshot",
        app.uiToken,
        {},
        { Origin: "https://example.com" },
      )
    ).status,
    400,
  );
  const res = await post("/api/ui/call", app.uiToken, {
    command: "createProject",
    operationId: "once",
    args: { name: "API项目", root: dataDir },
  });
  assert.equal(res.status, 200);
  const { id: projectId } = await res.json();
  const cache = await post("/api/ui/call", app.uiToken, { command: "buildCache", args: { projectId } });
  assert.equal(cache.status, 200);
  assert.deepEqual(await cache.json(), { entries: [], hits: 0, misses: 0, savedMs: 0 });
  assert.equal(
    (await (await post("/api/ui/snapshot", app.uiToken)).json()).projects
      .length,
    1,
  );
  const config = JSON.parse(readFileSync(path.join(dataDir, "config.json")));
  assert.equal(
    (await post("/api/ui/snapshot", config.bridgeToken)).status,
    401,
  );
  assert.equal(
    (
      await post("/api/bridge/call", config.bridgeToken, {
        sessionId: "ui",
        command: "list",
      })
    ).status,
    400,
  );
});

test("desktop summaries return only selected project cards and preserve complete evidence on demand", async t => {
  mkdirSync(".validation", { recursive: true });
  const dataDir = mkdtempSync(path.resolve(".validation", "workbench-summary-"));
  const store = new Store(path.join(dataDir, "workflow.sqlite"));
  const evidence = { id: "receipt", summary: "recorded", manifest: { large: "history".repeat(30000) } };
  store.change(s => {
    s.projects = [{ id: "p1", name: "First", root: dataDir }, { id: "p2", name: "Second", root: dataDir }];
    s.requirements = [{ id: "r1", projectId: "p1", text: "frozen requirement" }];
    s.tasks = [{ id: "first", projectId: "p1", requirementId: "r1", title: "First ticket", state: "trial", reports: [evidence], reviews: [] },
      { id: "second", projectId: "p2", title: "Second ticket", state: "queued", reports: [], reviews: [] }];
    s.checkJobs = [{ id: "job", projectId: "p1", taskId: "first", check: { id: "full" }, state: "passed", receipt: evidence }];
  });
  store.close();
  const app = await startServer({ dataDir, port: 0 });
  t.after(() => app.close());
  const post = async (route, body) => {
    const res = await fetch(`http://127.0.0.1:${app.port}/api/ui/${route}`, { method: "POST", body: JSON.stringify(body),
      headers: { Authorization: `Bearer ${app.uiToken}`, "Content-Type": "application/json" } });
    assert.equal(res.status, 200);
    return res.json();
  };
  const [first, second] = await Promise.all([post("summary", { projectId: "p1" }), post("summary", { projectId: "p2" })]);
  assert.deepEqual(first.projects.map(p => p.id), ["p1", "p2"]);
  assert.deepEqual(first.tasks.map(task => task.id), ["first"]);
  assert.deepEqual(second.tasks.map(task => task.id), ["second"]);
  assert.equal(first.tasks[0].reports, undefined);
  assert.equal(first.checkJobs[0].receipt, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(first)) < 10000);
  assert.deepEqual(await post("summary", { projectId: "p1", revision: first.revision }), { unchanged: true, revision: first.revision });
  const compact = await post("summary", { projectId: "p1", compact: true });
  assert.equal(compact.comparisonAvailable, true);
  assert.equal(compact.modeComparison, undefined);
  assert.deepEqual(compact.tasks, first.tasks);
  assert.ok(compact.revision);
  assert.deepEqual(await post("summary", { projectId: "p1", compact: true, revision: compact.revision }),
    { unchanged: true, revision: compact.revision });
  assert.deepEqual(await post("mode-comparison", { projectId: "p1" }), first.modeComparison);
  const pet = await post("pet-progress", { projectId: "p1", specKey: "all", compact: true });
  assert.deepEqual([pet.total, pet.completed, pet.percent], [1, 1, 100]);
  assert.equal(pet.groups, undefined);
  assert.deepEqual(await post("pet-progress", { projectId: "p1", specKey: "all", compact: true, revision: pet.revision }),
    { unchanged: true, revision: pet.revision });
  const fullPet = await post("pet-progress", { projectId: "p1", specKey: "all", revision: pet.revision });
  assert.equal(fullPet.groups[0].tickets[0].id, "first");
  assert.equal(JSON.stringify(fullPet).includes("history"), false);
  const detail = await post("task-detail", { taskId: "first" });
  assert.deepEqual(detail.task.reports, [evidence]);
  assert.deepEqual(detail.checkJobs[0].receipt, evidence);
  assert.equal(detail.requirement.text, "frozen requirement");
});

test("idle startup sends no DSH prompt and the first real dispatch and report still reach their owners", async (t) => {
  mkdirSync(".validation", { recursive: true });
  const dataDir = mkdtempSync(path.resolve(".validation", "controller-turn-"));
  const configuration = readConfig(dataDir);
  // This integration test checks transport and context ACK, while the merge
  // window is exercised separately with a deterministic clock.
  writeFileSync(configuration.path, JSON.stringify({ ...configuration, execution: { wakeCoalesceMs: 0 } }));
  const root = path.join(dataDir, "project");
  mkdirSync(root);
  const app = await startServer({ dataDir, port: 0 });
  t.after(() => app.close());
  const { bridgeToken } = JSON.parse(readFileSync(path.join(dataDir, "config.json"), "utf8"));
  async function post(route, token, body) {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/${route}`, {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const value = await response.json();
    assert.equal(response.status, 200, JSON.stringify(value));
    return value;
  }
  const api = (action, body) => post("bridge/" + action, bridgeToken, body);
  let seq = 0;
  const ui = (command, args) => post("ui/call", app.uiToken, { command, args, operationId: "ui-" + ++seq });
  const call = (sessionId, command, args, operationId) => api("call", { sessionId, command, args, operationId });
  const project = await ui("createProject", {
    name: "主控回合验证",
    root,
    members: [{ kind: "controller", name: "主控" }, { kind: "developer", name: "开发" }],
  });
  await ui("setControllerPolicy", { projectId: project.id, policy: "项目自定义行为规范" });
  const agents = new Map();
  const prompts = [];
  const roles = (await api("catalog", {}))[0].roles;
  for (const { id, kind } of roles) {
    const binding = await api("request", { roleId: id, sessionId: kind, cwd: root });
    await ui("confirmBinding", { requestId: binding.id });
    await ui("enable", { roleId: id, enabled: true });
    agents.set(kind, { id: kind, status: "idle", inbox: { nextTurn: [], nextStep: [] }, session: { snapshotEvents: () => [] } });
  }
  const relay = createRelay({
    file: path.join(dataDir, "admissions.json"), agents, api,
    controller: { prompt: async (input) => {
      prompts.push(input);
      return { accepted: true };
    } },
  });
  async function heartbeat() {
    const sessions = [...agents].map(([id, agent]) => ({ id, state: agent.status, pending: 0, jobs: 0 }));
    const { deliveries } = await api("heartbeat", { sessions });
    await relay.accept(deliveries);
    return deliveries;
  }
  const lastPrompt = (sessionId) => prompts.findLast((p) => p.sessionId === sessionId)?.content[0].text;

  agents.get("controller").status = "running";
  assert.deepEqual(await heartbeat(), []);
  agents.get("controller").status = "idle";
  assert.deepEqual(await heartbeat(), []);
  assert.equal(prompts.length, 0);
  const { context } = await call("controller", "inbox");
  assert.ok(context.rules.includes(CONTROLLER_TURN_RULE));
  assert.match(JSON.stringify(context), /项目自定义行为规范/);
  const laterInbox = await call("controller", "inbox");
  assert.equal(laterInbox.context, undefined);
  assert.match(laterInbox.controllerBoundary, /亲自实现或修复.*回投责任开发/);
  assert.ok((await call("controller", "context")).rules.includes(CONTROLLER_TURN_RULE));
  assert.ok((await call("controller", "guide")).guide.includes(CONTROLLER_TURN_RULE));

  const roleId = roles.find((r) => r.kind === "controller").id;
  await ui("enable", { roleId, enabled: false });
  await ui("enable", { roleId, enabled: true });
  assert.deepEqual(await heartbeat(), []);
  assert.equal(prompts.length, 0);
  assert.ok((await call("controller", "inbox")).context.rules.includes(CONTROLLER_TURN_RULE));

  agents.get("controller").status = "running";
  const requirement = await call("controller", "approve", { text: "核对测试输入", source: "验收夹具" }, "approve");
  const args = {
    requirementId: requirement.id,
    developerId: roles.find((r) => r.kind === "developer").id,
    title: "核对测试输入", description: "只读核对", risk: "low", readOnly: true, writes: [],
  };
  const dispatch = await call("controller", "dispatch", args, "dispatch");
  assert.equal(dispatch.turnRule, CONTROLLER_TURN_RULE);
  assert.equal((await call("controller", "list")).tasks[0].deliveryState, "pending");
  const receipt = await call("controller", "operation", { id: "dispatch" });
  assert.equal(receipt.state, "stored");
  assert.equal(receipt.result.taskId, dispatch.taskId);
  assert.match(receipt.controllerBoundary, /亲自实现或修复/);
  for (const command of ["inspect", "diagnoseTask"])
    assert.match((await call("controller", command, { taskId: dispatch.taskId })).controllerBoundary, /亲自实现或修复/);

  // Model-free host fixture ends the dispatch turn and makes no status calls.
  agents.get("controller").status = "idle";
  assert.deepEqual((await heartbeat()).map((wake) => wake.sessionId), ["developer"]);
  assert.equal(prompts.length, 1);
  assert.match(lastPrompt("developer"), /核对测试输入/);
  assert.equal((await call("controller", "list")).tasks[0].deliveryState, "delivered");
  assert.deepEqual(await heartbeat(), []);
  const developerInbox = await call("developer", "inbox");
  assert.equal(developerInbox.tasks[0].id, dispatch.taskId);
  assert.ok(!developerInbox.context.rules.includes(CONTROLLER_TURN_RULE));
  assert.equal(developerInbox.controllerBoundary, undefined);
  assert.equal(developerInbox.notices.some(n => n.key.startsWith("resume:")), false);
  const report = await call("developer", "report", {
    taskId: dispatch.taskId, summary: "输入核对完成",
    dimensions: {
      requirements: { state: "pass", evidence: "夹具要求核对输入" },
      implementation: { state: "pass", evidence: "夹具实际读取输入" },
      system: { state: "pass", evidence: "只读，无工作区写入" },
    },
    checks: [{ command: "read", exitCode: 0, evidence: "验收夹具" }],
  }, "report");
  assert.equal(report.state, "stored");
  assert.deepEqual((await heartbeat()).map((wake) => wake.sessionId), ["controller"]);
  assert.equal(prompts.length, 2);
  const followup = lastPrompt("controller");
  assert.match(followup, /LingFlow · .*主控/);
  assert.match(followup, /亲自实现或修复/);
  assert.match(followup, /开发报告已入库.*核对测试输入/);
  assert.match(followup, /输入核对完成[\s\S]*开发自测：需求正确性 通过/);
  assert.ok(followup.length < 800);
  const inbox = await call("controller", "inbox");
  assert.equal(inbox.notices[0].taskId, dispatch.taskId);
  const task = await call("controller", "inspect", { taskId: dispatch.taskId });
  assert.equal(task.id, dispatch.taskId);
  assert.equal(task.reports[0].summary, "输入核对完成");
  assert.equal((await call("controller", "list")).tasks[0].id, dispatch.taskId);
  assert.deepEqual(await heartbeat(), []);
});

test("open-project-tool validates authorization, project id and tool", async (t) => {
  mkdirSync(".validation", { recursive: true });
  const dataDir = mkdtempSync(path.resolve(".validation", "open-tool-"));
  const opened = [];
  let picked = 0;
  const app = await startServer({
    dataDir,
    port: 0,
    pickProjectDirectory() { picked++; return dataDir; },
    openProjectTool(root, tool) {
      if (!["folder", "cmd"].includes(tool)) throw Error("未知项目工具");
      opened.push({ root, tool });
      return { ok: true };
    },
  });
  t.after(() => app.close());
  const base = "http://127.0.0.1:" + app.port;
  const post = (route, token, body = {}) =>
    fetch(base + route, {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const created = await (await post("/api/ui/call", app.uiToken, {
    command: "createProject",
    operationId: "p-tool",
    args: { name: "工具测试", root: dataDir },
  })).json();
  assert.equal((await post("/api/ui/pick-project-directory", "bad")).status, 401);
  assert.deepEqual(await (await post("/api/ui/pick-project-directory", app.uiToken)).json(), { directory: dataDir });
  assert.equal(picked, 1);
  assert.equal((await post("/api/ui/open-project-tool", "bad", { projectId: created.id, tool: "folder" })).status, 401);
  assert.equal((await post("/api/ui/open-project-tool", app.uiToken, { projectId: "missing", tool: "folder" })).status, 400);
  assert.equal((await post("/api/ui/open-project-tool", app.uiToken, { projectId: created.id, tool: "powershell" })).status, 400);
  const r1 = await post("/api/ui/open-project-tool", app.uiToken, { projectId: created.id, tool: "folder" });
  const r2 = await post("/api/ui/open-project-tool", app.uiToken, { projectId: created.id, tool: "cmd" });
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.deepEqual(opened, [{ root: dataDir, tool: "folder" }, { root: dataDir, tool: "cmd" }]);
});
