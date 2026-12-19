import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Store } from "../src/store.mjs";
import { Workflow } from "../src/workflow.mjs";

function sample(t, overrides = {}) {
  mkdirSync(".validation", { recursive: true });
  const root = mkdtempSync(path.resolve(".validation/history-"));
  const file = path.join(root, "workflow.sqlite");
  const initial = { projects: [{ id: "p", root, name: "Sample" }], tasks: [], notices: [], requests: [], wakes: [],
    requirements: [], roles: [{ id: "a", kind: "developer", projectId: "p", name: "One", sessionId: "one" }], ...overrides };
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE state (id INTEGER PRIMARY KEY, data TEXT NOT NULL)");
  db.prepare("INSERT INTO state VALUES(1,?)").run(JSON.stringify(initial));
  db.close();
  const writer = new Store(file);
  t.after(() => writer.close());
  const app = new Workflow(writer);
  const reader = new Store(file, { readOnly: true });
  t.after(() => reader.close());
  return { app, writer, reader, initial, ui: new Workflow(reader, { readOnly: true }) };
}
const raw = store => store.db.prepare("SELECT data FROM state").get().data;

test("repeated bridge faults do not rewrite business history and retain exact rolling counts across retries", t => {
  const now = Date.now();
  const { app, writer, reader, ui } = sample(t, { toolsRepairHistory: [now - 100, now - 86400001].map(at =>
    ({ sessionId: "one", roleId: "a", at, ok: true })) });
  const pulse = (id, ok, at) => app.heartbeat([{ id: "one", state: "idle", jobs: 0, pending: 0,
    toolsMissing: ok ? [] : ["lingflow_team"], toolsReinstall: { id, at, ok } }], at);
  const count = () => ui.call("ui", "cacheDiagnostics", { roleId: "a" });
  assert.equal(count().toolsReinstallCount, 1);
  pulse("a", false, now);
  const business = raw(writer);
  pulse("b", false, now + 1);
  pulse("a", false, now + 2);
  assert.equal(raw(writer) === business, true);
  assert.equal(business.includes("toolsRepairHistory"), false);
  assert.equal(count().toolsReinstallCount, 3);
  assert.deepEqual(reader.view().roles[0].toolsMissing, ["lingflow_team"]);
  pulse("c", true, now + 3);
  assert.equal(count().toolsReinstallCount, 4);
  assert.equal(count().toolsReinstallSuccesses, 2);
  assert.deepEqual(reader.read().toolsRepairHistory.map(item => item.ok), [true, true, false, false, true]);
  assert.deepEqual(reader.view().roles[0].toolsMissing, []);
  assert.deepEqual(writer.db.prepare("SELECT data FROM events WHERE kind='tools-reinstall' ORDER BY seq").all()
    .map(r => JSON.parse(r.data).ok), [false, true]);
});

test("legacy history is stored once and only opened by detail, with detached reads and transactional edits", t => {
  const text = "frozen-spec".repeat(5000);
  const { app, writer, reader, ui, initial } = sample(t, {
    plans: ["a","b"].map(id => ({ id, projectId: "p", documents: { spec: { file: id, text } } })),
    tasks: [{ id: "t", title: "Work", brief: "Done", projectId: "p", state: "accepted", reports: [{ summary: "report-body".repeat(80) }],
      reviews: [{ findings: "review-body".repeat(80) }], revision: 1 }],
    checkJobs: [{ id: "j", projectId: "p", taskId: "t", state: "passed", check: { id: "check" },
      receipt: { output: "receipt-body".repeat(80), assertions: [{ line: 45 }] } }],
    notices: [{ id: "n", roleId: "a", key: "update:n", readAt: 100, actionable: false, summary: "notice-body".repeat(80) }],
  });
  for (const marker of ["frozen-spec", "report-body", "review-body", "receipt-body", "notice-body"])
    assert.equal(raw(writer).includes(marker), false, marker);
  const rows = () => writer.db.prepare("SELECT count(*) n FROM state_history WHERE data LIKE '%frozen-spec%'").get().n;
  assert.equal(rows(), 1);
  const reads = t.mock.method(reader.history, "load");
  ui.call("ui", "guide");
  ui.call("ui", "inspectPlan", { planId: "a" });
  assert.equal(reads.mock.callCount(), 0);
  const detail = structuredClone(ui.workbenchTask("t"));
  assert.deepEqual(detail.checkJobs[0].receipt, initial.checkJobs[0].receipt);
  assert.equal(reads.mock.callCount(), 3); // Only the report, review and receipt.
  const saved = reader.read();
  for (const key of ["plans", "tasks", "checkJobs", "notices"]) assert.deepEqual(saved[key], initial[key]);
  assert.deepEqual(structuredClone(ui.workbenchTask("t")).checkJobs[0].receipt, initial.checkJobs[0].receipt);
  assert.throws(() => writer.change(s => {
    s.checkJobs[0].receipt.assertions[0].line = 123;
    s.plans[0].documents.spec.text = "other";
    throw Error("undo");
  }, { heartbeat: true }), /undo/);
  const writes = t.mock.method(writer.history, "load");
  app.heartbeat([]);
  assert.equal(writes.mock.callCount(), 0);
  assert.deepEqual(reader.read().checkJobs, initial.checkJobs);
  writer.change(s => {
    s.checkJobs[0].receipt.assertions[0].line = 123;
    s.tasks[0].reports.push({ summary: "second" });
    s.plans[0].documents.spec.text = "other";
    s.plans.reverse();
  });
  assert.equal(saved.checkJobs[0].receipt.assertions[0].line, 45);
  const updated = reader.read();
  assert.equal(updated.checkJobs[0].receipt.assertions[0].line, 123);
  assert.equal(updated.tasks[0].reports[1].summary, "second");
  assert.deepEqual(updated.plans.map(p => p.documents.spec.text), [text, "other"]);
  assert.equal(rows(), 1);
  reader.withSnapshot(() => {
    const previous = reader.view();
    writer.change(s => { s.plans.length = 0; });
    assert.equal(previous.plans[0].documents.spec.text, text);
  });
  assert.equal(rows(), 0);
  assert.equal(reader.view().plans.length, 0);
});

test("trial evidence stays lazy, survives rollback and remains editable during rework", t => {
  const tasks = [{ id: "trial", state: "trial", reports: [{ summary: "evidence".repeat(60) }],
    verification: { description: "criteria".repeat(60) } }];
  const { writer, reader } = sample(t, { tasks });
  const reads = t.mock.method(reader.history, "load");
  reader.withSnapshot(() => {
    const ticket = reader.view().tasks[0];
    assert.equal(ticket.state, "trial");
    assert.equal(reads.mock.callCount(), 0);
    assert.deepEqual(ticket.reports, tasks[0].reports);
    assert.equal(reads.mock.callCount(), 1);
  }, { lazy: true });
  assert.throws(() => writer.change(s => {
    s.tasks[0].reports[0].summary = "uncommitted";
    throw Error("cancel");
  }), /cancel/);
  assert.deepEqual(reader.read().tasks, tasks);
  writer.change(s => {
    s.tasks[0].state = "assigned";
    s.tasks[0].reports.push({ summary: "follow-up" });
  });
  const updated = reader.read().tasks[0];
  assert.equal(updated.state, "assigned");
  assert.deepEqual(updated.reports, [...tasks[0].reports, { summary: "follow-up" }]);
  assert.deepEqual(updated.verification, tasks[0].verification);
});

test("rollback after history insertion leaves no orphans, and corrupted evidence never becomes an empty receipt", t => {
  const { writer, reader } = sample(t);
  const add = () => writer.change(s => {
    s.checkJobs.push({ id: "job", taskId: "t", state: "passed", receipt: { output: "test".repeat(300) } });
  });
  writer.db.exec("CREATE TRIGGER interrupt BEFORE UPDATE ON state BEGIN SELECT RAISE(ABORT, 'interrupted'); END;");
  assert.throws(add, /interrupted/);
  assert.equal(writer.db.prepare("SELECT count(*) AS n FROM state_history").get().n, 0);
  assert.deepEqual(reader.read().checkJobs, []);
  writer.db.exec("DROP TRIGGER interrupt");
  add();
  writer.db.exec("UPDATE state_history SET data='{}'");
  assert.throws(() => reader.view().checkJobs[0].receipt, /摘要不符/);
  assert.throws(() => writer.change(s => { s.checkJobs[0].receipt.output = "override"; }), /摘要不符/);
});
