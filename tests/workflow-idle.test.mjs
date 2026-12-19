import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync } from "node:fs";
import path from "node:path";
import { Store } from "../src/store.mjs";
import { Workflow } from "../src/workflow.mjs";
import { startWorkflowRuntime } from "../src/workflow-runtime.mjs";

function temporaryDirectory() {
  mkdirSync(".validation", { recursive: true });
  return mkdtempSync(path.resolve(".validation", "workflow-idle-"));
}

test("an empty poll observes disconnect and clears stale owner state once, then omits idle writes", t => {
  const store = new Store(path.join(temporaryDirectory(), "workflow.sqlite"));
  t.after(() => store.close());
  const workflow = new Workflow(store);
  store.change(s => {
    s.projects.push({ id: "p" });
    s.notices.push({ id: "expired", roleId: "dev", key: "review:t:1", expiredAt: 2, actionable: false },
      { id: "confirmed", roleId: "dev", key: "report:t:2", workConfirmedAt: 3, actionable: false });
    s.roles.push({ id: "dev", projectId: "p", kind: "developer", enabled: false,
      sessionId: "Dev", bridgePresent: true, connectedAt: 42 });
    s.tasks.push({ id: "t", projectId: "p", developerId: "dev", state: "accepted",
      ownerState: "silent", ownerSilentSince: 1, deliveryIssue: { reason: "member-silent" } });
  });
  const changes = t.mock.method(store, "change");
  const schedule = t.mock.method(workflow, "schedule");
  const expected = { deliveries: [], toolHealthChecks: [] };
  assert.deepEqual(workflow.heartbeat([]), expected);
  const state = store.read();
  assert.equal(state.roles[0].bridgePresent, false);
  assert.equal(state.tasks[0].ownerState, undefined);
  assert.equal(state.tasks[0].deliveryIssue, undefined);
  assert.deepEqual(workflow.heartbeat([]), expected);
  assert.equal(changes.mock.callCount(), 1);
  assert.equal(schedule.mock.callCount(), 0);
  workflow.heartbeat([{ id: "Dev", state: "idle", jobs: 0, pending: 0 }]);
  assert.equal(store.read().roles[0].bridgePresent, true);
  assert.equal(store.read().tasks[0].lastHeartbeatAt, state.tasks[0].lastHeartbeatAt);
});

test("idle evidence workers close between requests and never during a request", { timeout: 15_000 }, async t => {
  const workers = [];
  const record = worker => workers.push(worker);
  process.on("worker", record);
  t.after(() => process.off("worker", record));
  const runtime = await startWorkflowRuntime(temporaryDirectory());
  t.after(() => runtime.close());
  t.mock.timers.enable({ apis: ["setTimeout"] });
  assert.equal(workers.length, 2);
  const evidence = () => runtime.workflow.call("ui", "governance", {});
  const first = await evidence();
  assert.equal(workers.length, 3);
  const lane = workers[2];
  t.mock.timers.tick(29_999);
  assert.ok(lane.threadId > 0);
  const pending = evidence();
  // Start the second request, then cross the original idle deadline before
  // the real worker can answer on the next turn of the event loop.
  await Promise.resolve();
  await Promise.resolve();
  t.mock.timers.tick(1);
  assert.deepEqual(await pending, first);
  assert.equal(workers.length, 3);
  const exit = once(lane, "exit");
  t.mock.timers.tick(30_000);
  assert.deepEqual(await exit, [0]);
  assert.ok(workers[0].threadId > 0 && workers[1].threadId > 0);
  assert.deepEqual(await evidence(), first);
  assert.equal(workers.length, 4);
});
