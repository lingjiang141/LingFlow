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
