import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Store } from "../src/store.mjs";

test("first-round readers can stay open while a writer migrates existing hashes, order and telemetry", t => {
  mkdirSync(".validation", { recursive: true });
  const file = path.join(mkdtempSync(path.resolve(".validation/upgrade-rows-")), "workflow.sqlite");
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE state(id INTEGER PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE state_history(hash TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE state_telemetry(id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, data TEXT NOT NULL);`);
  const reports = [{ summary: "reviewed".repeat(80) }];
  const hash = createHash("sha256").update(JSON.stringify(reports)).digest("hex");
  const tasks = Array.from({ length: 32 }, (_, i) => ({ id: "t" + i, state: "accepted", reports: hash, $history: ["reports"] }));
  const telemetry = tasks.map((_, i) => ({ lastHeartbeatAt: i % 3, lastTurnState: "idle" }));
  db.prepare("INSERT INTO state_history VALUES(?,?)").run(hash, JSON.stringify(reports));
  db.prepare("INSERT INTO state VALUES(1,?)").run(JSON.stringify({ roles: [], tasks, notices: [] }));
  db.prepare("INSERT INTO state_telemetry VALUES(1,7,?)").run(JSON.stringify({ roles: [], tasks: telemetry }));
  db.close();
  const reader = new Store(file, { readOnly: true });
  const before = reader.read();
  const writer = new Store(file);
  t.after(() => { reader.close(); writer.close(); });
  writer.db.exec(`CREATE TRIGGER interrupt_upgrade BEFORE INSERT ON state_items
    WHEN NEW.position=12 BEGIN SELECT RAISE(ABORT,'interrupted upgrade'); END`);
  assert.throws(() => writer.change(() => {}), /interrupted upgrade/);
  assert.equal(reader.db.prepare("SELECT count(*) n FROM state_items").get().n, 0);
  assert.equal(reader.db.prepare("SELECT revision FROM state_telemetry").get().revision, 7);
  assert.deepEqual(reader.read(), before);
  writer.db.exec("DROP TRIGGER interrupt_upgrade");
  writer.change(() => {});
  assert.deepEqual(reader.read(), before);
  assert.equal(reader.db.prepare("SELECT count(*) n FROM state_items").get().n, 32);
  writer.change(s => { s.tasks.reverse(); s.tasks[0].lastHeartbeatAt = 90; s.tasks[0].reports.push({ summary: "new" }); });
  const cold = new Store(file, { readOnly: true });
  t.after(() => cold.close());
  const current = reader.read();
  assert.deepEqual(current, cold.read());
  assert.equal(current.tasks[0].lastHeartbeatAt, 90);
  assert.equal(current.tasks[3].lastHeartbeatAt, 28 % 3);
  assert.deepEqual(current.tasks[3].reports, reports);
  assert.equal(current.tasks[0].reports.length, 2);
  assert.equal(before.tasks[31].reports.length, 1);
});

function fixture(t) {
  mkdirSync(".validation", { recursive: true });
  const file = path.join(mkdtempSync(path.resolve(".validation/store-rows-")), "workflow.sqlite");
  const writer = new Store(file), reader = new Store(file, { readOnly: true });
  t.after(() => { reader.close(); writer.close(); });
  writer.change(s => {
    s.roles = [{ id: "dev", sessionId: "old", enabled: true }];
    s.tasks = Array.from({ length: 80 }, (_, i) => ({ id: "t" + i, state: "accepted", title: "item-" + i,
      reports: [{ summary: "past".repeat(100) + i }], lastHeartbeatAt: i }));
    s.checkJobs = [{ id: "j", taskId: "t4", state: "passed", receipt: { output: "abc".repeat(300) } }];
    s.notices = [{ id: "n", readAt: 1, summary: "log".repeat(240) }];
  });
  const revision = () => writer.db.prepare("SELECT revision FROM state_telemetry").get().revision;
  return { writer, reader, revision };
}

test("operation replay and transactions with no business changes keep the business revision and write no pages", t => {
  const { writer, revision } = fixture(t);
  const perform = fn => writer.operation("ui", "op-1", { command: "renameProject", args: {} }, fn);
  const first = perform(s => { s.tasks[0].title = "edited"; return { saved: true }; });
  const before = revision();
  const writes = () => writer.db.prepare("SELECT total_changes() AS n").get().n;
  const count = writes();
  assert.deepEqual(perform(() => assert.fail("duplicate action")), first);
  writer.change(s => { s.tasks[0].title = "edited"; });
  assert.equal(revision(), before);
  assert.equal(writes(), count);
});

test("one ticket edit and a new notice update only two records, and readers may skip revisions", t => {
  const { writer, reader, revision } = fixture(t);
  const old = reader.read();
  const before = revision();
  writer.change(s => { s.tasks[4].title = "edited"; });
  writer.change(s => { s.notices.push({ id: "n2", summary: "hello" }); });
  const changes = writer.db.prepare("SELECT collection,position FROM state_items WHERE revision>? ORDER BY revision")
    .all(before).map(row => [row.collection, row.position]);
  assert.deepEqual(changes, [["tasks", 4], ["notices", 1]]);
  assert.equal(revision(), before + 2);
  const state = reader.read();
  assert.equal(state.tasks[4].title, "edited");
  assert.equal(state.notices[1].id, "n2");
  assert.deepEqual(state.checkJobs, old.checkJobs);
  assert.deepEqual(state.tasks[4].reports, old.tasks[4].reports);
  assert.equal(old.tasks[4].title, "item-4");
});

test("lazy worker reads skip unused collections, catch up across revisions and keep telemetry fresh", t => {
  const { writer, reader, revision } = fixture(t);
  const loads = t.mock.method(reader.items.collection, "all");
  const opened = () => loads.mock.calls.map(call => call.arguments[0]);
  const snapshot = fn => reader.withSnapshot(() => fn(reader.view()), { lazy: true });
  const first = revision();
  assert.equal(snapshot(s => s.roles[0].sessionId), "old");
  assert.deepEqual(opened(), []);
  writer.change(s => { s.roles[0].connectedAt = 123; });
  assert.equal(snapshot(s => s.roles[0].connectedAt), 123);
  assert.equal(reader.businessRevision(), first);
  snapshot(s => {
    writer.change(next => {
      next.tasks.reverse();
      next.checkJobs[0].receipt.output = "new";
      next.notices.length = 0;
    });
    assert.equal(reader.businessRevision(), first);
    assert.equal(s.tasks[0].id, "t0");
    assert.equal(reader.read({ lazy: true }).tasks[0].lastHeartbeatAt, 0);
  });
  assert.deepEqual(opened(), ["tasks"]);
  writer.change(s => {
    s.tasks.length = 1;
    s.checkJobs.unshift({ id: "first" });
    s.notices.push({ id: "next" });
  });
  snapshot(s => {
    assert.equal(reader.businessRevision(), first + 2);
    assert.deepEqual(s.tasks.map(task => [task.id, task.lastHeartbeatAt]), [["t79", 79]]);
    assert.deepEqual(s.checkJobs.map(job => job.id), ["first", "j"]);
    assert.equal(s.checkJobs[1].receipt.output, "new");
  });
  assert.deepEqual(opened(), ["tasks", "checkJobs"]);
  assert.deepEqual(reader.read(), writer.read());
  assert.deepEqual(opened(), ["tasks", "checkJobs", "notices"]);
});

test("deferred collections never read from a newer WAL snapshot or hide missing slots", t => {
  const { writer, reader } = fixture(t);
  const old = reader.withSnapshot(() => reader.view(), { lazy: true });
  writer.change(s => { s.tasks[0].title = "changed"; });
  assert.throws(() => old.tasks, /原读取快照/);
  reader.withSnapshot(() => {
    assert.throws(() => old.tasks, /原读取快照/);
    assert.equal(reader.view().tasks[0].title, "changed");
  }, { lazy: true });
  const cold = new Store(path.join(writer.directory, "workflow.sqlite"), { readOnly: true });
  t.after(() => cold.close());
  writer.db.exec("DELETE FROM state_items WHERE collection='tasks' AND position=12");
  assert.throws(() => cold.withSnapshot(() => cold.view().roles, { lazy: true }), /集合记录不完整/);
});

test("a cold reader after cache expiry still opens only requested collections", t => {
  const { writer, reader } = fixture(t);
  const loads = t.mock.method(reader.items.collection, "all");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const snapshot = fn => reader.withSnapshot(() => fn(reader.view()), { lazy: true });
  assert.equal(snapshot(s => s.tasks.length), 80);
  t.mock.timers.tick(30_000);
  assert.equal(snapshot(s => s.roles[0].id), "dev");
  writer.change(s => { s.wakes = [{ id: "first" }]; });
  assert.equal(snapshot(s => s.tasks.length), 80);
  assert.deepEqual(loads.mock.calls.map(call => call.arguments[0]), ["tasks", "tasks"]);
  assert.equal(snapshot(s => s.wakes[0].id), "first");
  assert.deepEqual(loads.mock.calls.map(call => call.arguments[0]), ["tasks", "tasks", "wakes"]);
});

test("a WAL reader sees one generation while roles, order, activity and nested evidence change together", t => {
  const { writer, reader } = fixture(t);
  reader.withSnapshot(() => {
    const old = reader.view();
    writer.change(s => {
      s.tasks.splice(1, 79);
      s.roles[0].sessionId = "new";
      s.checkJobs[0].receipt.output = "updated";
      delete s.notices;
    });
    writer.change(s => {
      s.tasks.unshift({ id: "active", state: "assigned", assignee: "dev", lastHeartbeatAt: 101 });
      s.notices = [{ id: "new" }];
    });
    assert.equal(old.checkJobs[0].receipt.output, "abc".repeat(300));
    assert.equal(reader.view().tasks.length, 80);
    assert.equal(reader.bindings().roles[0].sessionId, "old");
  });
  const state = reader.read();
  assert.deepEqual(state.tasks.map(r => [r.id, r.lastHeartbeatAt]), [["active", 101], ["t0", 0]]);
  assert.equal(state.checkJobs[0].receipt.output, "updated");
  assert.deepEqual(state.notices, [{ id: "new" }]);
  assert.equal(reader.bindings().roles[0].sessionId, "new");
  assert.deepEqual(reader.bindings().activeTasks, [{ id: "active", assignee: "dev" }]);
  assert.equal(writer.db.prepare("SELECT count(*) AS n FROM state_items WHERE collection='tasks'").get().n, 2);
});

test("a failed incremental write rolls back records, history, bindings, events and receipts", t => {
  const { writer, reader, revision } = fixture(t);
  const old = reader.read(), before = revision();
  writer.db.exec("CREATE TRIGGER interrupt BEFORE UPDATE ON state_telemetry BEGIN SELECT RAISE(ABORT,'stop'); END");
  assert.throws(() => writer.operation("ui", "op-2", { command: "renameProject" }, s => {
    s.roles[0].sessionId = "new";
    s.tasks[0].reports[0].summary = "different".repeat(80);
    s.tasks.push({ id: "new" });
    return { ok: true };
  }), /stop/);
  assert.equal(revision(), before);
  assert.equal(writer.receipt("ui", "op-2").state, "unknown");
  assert.equal(writer.db.prepare("SELECT count(*) n FROM events").get().n, 0);
  assert.equal(writer.db.prepare("SELECT count(*) n FROM state_items WHERE revision>?").get(before).n, 0);
  assert.deepEqual(reader.read(), old);
  assert.deepEqual(writer.read(), old);
  assert.equal(reader.bindings().roles[0].sessionId, "old");
});
