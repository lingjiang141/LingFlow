import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Store } from "../src/store.mjs";
import { Workflow } from "../src/workflow.mjs";

test("legacy state survives migration and repeated host telemetry leaves the business row unchanged", t => {
  mkdirSync(".validation", { recursive: true });
  const dir = mkdtempSync(path.resolve(".validation/heartbeat-state-"));
  const file = path.join(dir, "workflow.sqlite");
  const old = new DatabaseSync(file);
  const role = { id: "lead", projectId: "project", kind: "controller", name: "Lead", sessionId: "session", enabled: true,
    connectedAt: 100, state: "idle", jobs: 0, pending: 0 };
  const historical = { id: "plan", documents: { spec: { text: "historical specification".repeat(1000) } } };
  old.exec("CREATE TABLE state (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL)");
  old.prepare("INSERT INTO state VALUES (1,?)").run(JSON.stringify({ projects: [{ id: "project", root: dir, name: "Test" }],
    roles: [role], tasks: [], notices: [], wakes: [], plans: [historical] }));
  old.close();

  const legacyReader = new Store(file, { readOnly: true });
  assert.equal(legacyReader.businessRevision(), null);
  assert.deepEqual(legacyReader.read().roles, [role]);
  legacyReader.close();
  const store = new Store(file);
  t.after(() => store.close());
  const workflow = new Workflow(store);
  const reader = new Store(file, { readOnly: true });
  t.after(() => reader.close());
  const now = Date.now();
  const session = { id: role.sessionId, state: "idle", pending: 0, jobs: 0, telemetry: { activityAt: now } };
  workflow.heartbeat([session], now);
  const selectBusiness = store.db.prepare("SELECT data FROM state WHERE id=1");
  const version = store.db.prepare("SELECT revision FROM state_telemetry WHERE id=1");
  const raw = selectBusiness.get().data;
  const before = version.get().revision;
  assert.equal(reader.read().roles[0].connectedAt, now);
  assert.deepEqual(reader.read().plans, [historical]);
  assert.equal(JSON.parse(raw).roles[0].connectedAt, undefined);

  assert.deepEqual(workflow.heartbeat([session], now + 2000).deliveries, []);
  assert.equal(selectBusiness.get().data, raw);
  assert.equal(version.get().revision, before);
  assert.equal(reader.read().roles[0].connectedAt, now + 2000);
  assert.throws(() => store.change(state => {
    state.roles[0].connectedAt = now + 4000;
    state.plans[0].deleted = true;
    throw Error("rollback");
  }, { heartbeat: true }), /rollback/);
  assert.equal(reader.read().roles[0].connectedAt, now + 2000);
  assert.deepEqual(reader.read().plans, [historical]);
  store.change(state => { state.projects[0].name = "Updated"; });
  assert.equal(reader.read().projects[0].name, "Updated");
  assert.equal(version.get().revision, before + 1);
});

test("heartbeat drafts isolate returned records, roll back nested edits and retain unopened history", t => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  store.change(s => {
    s.plans = [{ documents: { spec: { text: "original" } } }];
    s.roles = [{ id: "member", observation: { activityAt: 10 } }];
    s.tasks = [{ id: "one", lastHeartbeatAt: 1 }, { id: "two", lastHeartbeatAt: 2 }];
    s.checkJobs = [{ id: "job", report: { state: "passed" } }];
  });
  let jobUpdates = 0;
  store.onCommit(() => jobUpdates++, "checkJobs");
  const heartbeat = fn => store.change(fn, { heartbeat: true });
  const revision = () => store.db.prepare("SELECT revision FROM state_telemetry").get().revision;
  const first = revision();
  const spec = store.view().plans[0].documents.spec;
  const original = Object.getOwnPropertyDescriptor(spec, "text");
  let historyReads = 0;
  Object.defineProperty(spec, "text", { configurable: true, enumerable: true, get() { historyReads++; return original.value; } });
  const saved = heartbeat(s => {
    s.roles[0].observation.activityAt = 20;
    return s;
  });
  assert.equal(historyReads, 0);
  Object.defineProperty(spec, "text", original);
  assert.equal(revision(), first);
  assert.equal(store.read().roles[0].observation.activityAt, 20);
  saved.plans[0].documents.spec.text = "changed after commit";
  assert.equal(store.view().plans[0].documents.spec.text, "original");
  assert.throws(() => heartbeat(s => {
    s.plans[0].documents.spec.text = "rolled back";
    s.roles[0].observation.activityAt++;
    s.checkJobs[0].report.state = "failed";
    throw Error("rollback");
  }), /rollback/);
  assert.equal(store.view().roles[0].observation.activityAt, 20);
  assert.equal(store.view().plans[0].documents.spec.text, "original");
  assert.equal(store.view().checkJobs[0].report.state, "passed");
  heartbeat(s => {
    s.tasks.reverse();
    s.checkJobs[0].report.state = "updated";
    delete s.plans;
  });
  assert.equal(revision(), first + 1);
  assert.deepEqual(store.read().tasks.map(task => [task.id, task.lastHeartbeatAt]), [["two", 2], ["one", 1]]);
  assert.equal(store.read().plans, undefined);
  assert.equal(store.read().checkJobs[0].report.state, "updated");
  assert.equal(jobUpdates, 1);
});

test("routing polls read the committed compact projection and recover from an older writer", t => {
  mkdirSync(".validation", { recursive: true });
  const file = path.join(mkdtempSync(path.resolve(".validation/bridge-routing-")), "workflow.sqlite");
  const writer = new Store(file), reader = new Store(file, { readOnly: true });
  t.after(() => { reader.close(); writer.close(); });
  const routing = new Workflow(reader, { readOnly: true });
  writer.change(s => {
    s.roles = [{ id: "dev", sessionId: "dsh", kind: "developer", enabled: true },
      { id: "native", provider: "codex", nativeCodex: true, sessionId: "codex", enabled: true }];
    s.tasks = [{ id: "active", assignee: "dev", state: "assigned", verification: { spec: "large".repeat(50000) } }];
  });
  const fallback = reader.view;
  reader.view = () => assert.fail("routing loaded the full history");
  assert.deepEqual(reader.bindings().activeTasks, [{ id: "active", assignee: "dev" }]);
  assert.deepEqual(routing.bridgeBindings().memberBindings, [{ sessionId: "dsh", taskId: "active" }]);
  assert.deepEqual(routing.codexBindings(), [{ id: "native", sessionId: "codex", enabled: true }]);
  writer.change(s => { s.tasks[0].releasedScope = { reason: "released" }; }, { heartbeat: true });
  assert.deepEqual(reader.bindings().activeTasks, []);
  assert.equal(routing.bridgeBindings().memberBindings[0].taskId, null);
  reader.view = fallback;
  writer.db.exec("BEGIN; UPDATE state SET data=json_set(data,'$.roles[0].sessionId','updated'); UPDATE state_telemetry SET revision=revision+1; COMMIT");
  assert.deepEqual(routing.bridgeBindings().sessions, ["updated"]);
});
