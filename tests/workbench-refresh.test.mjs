import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { mkdirSync, mkdtempSync } from "node:fs";
import { Store } from "../src/store.mjs";
import { Workflow } from "../src/workflow.mjs";

function fixture(t) {
  mkdirSync(".validation", { recursive: true });
  const folder = mkdtempSync(path.resolve(".validation", "workbench-refresh-"));
  const file = path.join(folder, "workflow.sqlite");
  const writer = new Store(file);
  const reader = new Store(file, { readOnly: true });
  t.after(() => { reader.close(); writer.close(); });
  const workflow = new Workflow(reader, { readOnly: true });
  const read = run => reader.withSnapshot(run, { lazy: true });
  return { writer, reader, workflow, read };
}

test("workbench polls react to deadlines, telemetry, adapter errors and business commits without running comparisons", t => {
  const { writer, reader, workflow, read } = fixture(t);
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  writer.change(s => {
    s.projects = [{ id: "p", name: "First" }, { id: "q", name: "Second" }];
    s.roles = [{ id: "r", projectId: "p", name: "Dev", kind: "developer", provider: "codex",
      enabled: true, sessionId: "session", state: "idle", pending: 0, jobs: 0, connectedAt: now }];
  });
  const comparison = t.mock.method(reader.scopeActivity, "summary");
  const poll = (revision, diagnostics) => read(() => workflow.workbenchSummary("p", { compact: true, revision, diagnostics }));
  const first = poll();
  assert.equal(first.roles[0].connected, true);
  assert.equal(first.comparisonAvailable, true);
  const version = writer.businessRevision();
  now += 14999;
  assert.deepEqual(poll(first.revision), { unchanged: true, revision: first.revision });
  now++;
  const offline = poll(first.revision);
  assert.equal(offline.roles[0].connected, false);
  writer.change(s => { s.roles[0].connectedAt = now; s.roles[0].pending = 1; });
  assert.equal(writer.businessRevision(), version);
  const pending = poll(offline.revision);
  assert.equal(pending.roles[0].pendingInputCount, 1);
  const issue = poll(pending.revision, [["r", "delivery timeout"]]);
  assert.equal(issue.roles[0].codexDeliveryIssue, "delivery timeout");
  assert.equal(poll(issue.revision).roles[0].codexDeliveryIssue, undefined);
  writer.change(s => { s.projects[0].testMode = true; });
  const updated = poll(pending.revision);
  assert.equal(updated.projects[0].testMode, true);
  assert.equal(read(() => workflow.workbenchSummary("q", { compact: true, revision: updated.revision })).projectId, "q");
  const restarted = new Workflow(reader, { readOnly: true });
  assert.equal(read(() => restarted.workbenchSummary("p", { compact: true, revision: updated.revision })).projectId, "p");
  assert.equal(comparison.mock.callCount(), 0);
  assert.equal(read(() => workflow.workbenchComparison("p")).projectId, "p");
  assert.equal(comparison.mock.callCount(), 1);
  assert.throws(() => read(() => workflow.workbenchComparison("gone")), /记录不存在/);
});

test("unchanged pet progress skips state materialization and invalidates on scope, expansion and ticket changes", t => {
  const { writer, reader, workflow, read } = fixture(t);
  const spec = { file: "round.md", digest: "v2" };
  writer.change(s => {
    s.projects = [{ id: "p", name: "First" }, { id: "q", name: "Second" }];
    s.tasks = ["accepted", "assigned", "superseded"].map((state, i) => ({
      id: String(i), projectId: "p", title: "Ticket", requirementId: "r", state, sources: { spec },
    }));
    s.plannedTickets = [{ key: "next", projectId: "p", requirementId: "r", specSource: spec, digest: "v2" }];
  });
  const view = t.mock.method(reader, "view");
  const poll = options => read(() => workflow.petProgress({ projectId: "p", compact: true, ...options }));
  const folded = poll();
  assert.deepEqual([folded.total, folded.completed, folded.percent], [3, 1, 33]);
  assert.equal(folded.groups, undefined);
  assert.equal(folded.plannedTickets, undefined);
  const { revision } = folded;
  assert.deepEqual(poll({ revision }), { unchanged: true, revision });
  assert.equal(view.mock.callCount(), 1);
  assert.equal(poll({ projectId: "q", revision }).total, 0);
  assert.equal(poll({ specKey: "all", revision }).spec.kind, "all");
  const expanded = poll({ compact: false, revision });
  assert.equal(expanded.total, folded.total);
  assert.equal(expanded.groups[2].tickets[0].key, "next");
  writer.change(s => { s.tasks[1].state = "ready"; });
  assert.equal(poll({ revision }).percent, 67);
});

test("ticket cards and full delivery details agree for archived members, missing tools and released work", t => {
  const { writer, reader, workflow, read } = fixture(t);
  writer.change(s => {
    s.projects = [{ id: "p" }];
    s.checkJobs = [];
    s.roles = [{ id: "a", projectId: "p", archivedAt: 1 }, { id: "b", projectId: "p", toolsMissing: ["lingflow_team"] }];
    s.tasks = ["a", "b", "b", "b", undefined].map((developerId, i) => ({
      id: String(i), developerId, projectId: "p", state: i === 2 ? "accepted" : "assigned",
      ...(i === 3 && { releasedScope: { reason: "done" } }),
    }));
  });
  read(() => {
    const state = reader.view();
    const expected = state.tasks.map(task => workflow.taskDeliveryStatus(state, task).blockedBy?.map(({ code }) => ({ code })));
    const cards = workflow.workbenchSummary("p", { compact: true }).tasks;
    assert.deepEqual(cards.map(task => task.blockedBy), expected);
    assert.deepEqual(cards.map(task => task.blockedBy?.[0].code), ["member-archived", "bridge-tools-missing", undefined, undefined, undefined]);
  });
});
