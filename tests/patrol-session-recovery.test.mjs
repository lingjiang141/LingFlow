import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./helpers/evidence-fixture.mjs";

const dev = f => f.store.read().roles.find(role => role.name === "Dev");
const alerts = f => f.store.read().notices.filter(n => n.key.startsWith("patrol-alert:") && n.key.endsWith(":offline"));
const heartbeat = (f, now, changes) => f.wf.heartbeat(f.roles.map(role => ({
  id: role.name, state: "idle", pending: 0, jobs: 0, ...(role.name === "Dev" && changes),
})), now).deliveries;

test("a busy host tolerates a short heartbeat gap, escalates sustained loss once and clears stale alerts on return", async t => {
  const f = await fixture(t);
  f.call("Dev", "inbox");
  f.call("Lead", "inbox");
  const now = Date.now(), turn = { id: "compile", startedAt: now - 200000 };
  const busy = { state: "running", jobs: 1, telemetry: { turn, activityAt: turn.startedAt } };
  heartbeat(f, now, busy);
  f.wf.patrolTick(now + 16000);
  assert.equal(dev(f).patrolStatus.state, "waiting-heartbeat");
  assert.equal(f.store.read().tasks[0].deliveryIssue, undefined);
  assert.equal(alerts(f).length, 0);
  f.wf.patrolTick(now + 90000);
  f.wf.patrolTick(now + 91000);
  assert.equal(dev(f).patrolStatus.state, "offline");
  assert.equal(alerts(f).length, 1);
  assert.equal(f.store.read().tasks[0].deliveryIssue.reason, "session-not-connected");
  const deliveries = heartbeat(f, now + 92000, busy);
  assert.ok(!deliveries.some(wake => wake.sessionId === "Lead"));
  assert.equal(alerts(f)[0].expiryReason, "session-reconnected");
  assert.equal(f.store.read().tasks[0].deliveryIssue, undefined);
  assert.equal(f.call("Lead", "inbox").notices.some(n => n.key.endsWith(":offline")), false);
  // The same ticket and round may lose the session again. An explicit
  // disappearance from the host roster still uses the ordinary threshold.
  f.wf.heartbeat([{ id: "Lead", state: "idle", pending: 0, jobs: 0 }], now + 108000);
  assert.equal(alerts(f).length, 2);
  assert.equal(dev(f).patrolStatus.state, "offline");
  const lost = f.call("Lead", "diagnoseTask", { taskId: f.taskId });
  assert.equal(lost.waitingFor, "heartbeat");
  assert.equal(lost.nextAction, null);
  assert.equal(lost.deliveryIssue.reason, "session-not-connected");
});

test("host work is visible as waiting, not a stale turn or an unexecutable restart", async t => {
  const f = await fixture(t);
  const taskId = f.taskId;
  f.call("Dev", "inbox");
  const now = Date.now(), turn = { id: "long", startedAt: now - 200000 };
  const sent = f.call("Lead", "message", { roleId: dev(f).id, text: "独立事项" });
  f.store.change(s => {
    s.tasks[0].deliveryIssue = { reason: "session-not-connected", at: now - 30000, detail: "旧离线告警" };
    s.notices.find(item => item.id === sent.delivery.noticeId).at = now - 180000;
  });
  const busy = { state: "running", jobs: 1, telemetry: { turn } };
  assert.equal(heartbeat(f, now, busy).length, 0);
  assert.equal(dev(f).deliveryBlock.code, "background-jobs");
  const diagnosis = f.call("Lead", "diagnoseTask", { taskId });
  assert.equal(diagnosis.classification, "session-waiting");
  assert.equal(diagnosis.waitingFor, "background-jobs");
  assert.equal(diagnosis.nextAction, null);
  assert.equal(diagnosis.recovery.executable, false);
  assert.equal(diagnosis.recovery.candidate, null);
  const retry = f.call("Lead", "unblock", { taskId, reason: "核对原票" });
  assert.equal(retry.state, "waiting");
  assert.equal(retry.nextAction, null);
  assert.equal(f.store.read().tasks[0].state, "assigned");
  assert.ok(!f.store.read().notices.some(n => n.key.startsWith("turn-stale:")));
  const released = heartbeat(f, now + 1, { telemetry: { turn: { ...turn, endedAt: now + 1, outcome: "ended" } } });
  assert.ok(released.some(wake => wake.noticeIds.includes(sent.delivery.noticeId)));
});

test("an in-flight LingFlow check explains a quiet turn and offers a working checkStatus", async t => {
  const f = await fixture(t);
  f.call("Dev", "inbox");
  f.call("Lead", "inbox");
  const taskId = f.taskId;
  f.put(f.testFile, "throw new Error('not executed')");
  const { jobId } = f.call("Dev", "check", { taskId, checkId: "red", async: true });
  f.wf.claimCheck(jobId);
  const now = Date.now(), turn = { id: "waiting-red", startedAt: now - 200000 };
  const active = { state: "running", telemetry: { turn } };
  assert.equal(heartbeat(f, now, active).length, 0);
  const diagnosis = f.call("Lead", "diagnoseTask", { taskId });
  assert.equal(diagnosis.waitingFor, "unfinished-check");
  assert.deepEqual(diagnosis.nextAction, { command: "checkStatus", args: { jobId } });
  assert.equal(f.call("Lead", diagnosis.nextAction.command, diagnosis.nextAction.args).state, "launching");
  const result = f.call("Lead", "unblock", { taskId, reason: "核对检查" });
  assert.equal(result.state, "waiting");
  assert.deepEqual(result.nextAction, diagnosis.nextAction);
  assert.ok(!f.store.read().notices.some(n => n.key.startsWith("turn-stale:")));
  f.wf.finishCheck(jobId, { uncertain: true }, null);
  assert.equal(f.call("Lead", "diagnoseTask", { taskId }).waitingFor, "check-reconciliation");
  heartbeat(f, now + 1, active);
  assert.ok(f.store.read().notices.some(n => n.key.startsWith("turn-stale:")));
});

test("a retained continuation limit only offers resumeTask once the original session is idle", async t => {
  const f = await fixture(t);
  f.call("Dev", "inbox");
  const taskId = f.taskId;
  f.store.change(s => { s.tasks[0].deliveryIssue = { reason: "continuation-limit", detail: "续接已达上限" }; });
  heartbeat(f, Date.now(), { state: "running" });
  const blocked = f.call("Lead", "diagnoseTask", { taskId });
  assert.equal(blocked.classification, "session-recovery-needed");
  assert.equal(blocked.recovery.executable, false);
  assert.equal(blocked.nextAction, null);
  assert.match(blocked.reason, /running-turn/);
  const attempt = f.call("Lead", "unblock", { taskId, reason: "核对恢复" });
  assert.equal(attempt.state, "blocked");
  assert.equal(attempt.nextAction, null);
  heartbeat(f, Date.now(), {});
  const idle = f.call("Lead", "diagnoseTask", { taskId });
  assert.equal(idle.recovery.executable, true);
  assert.equal(idle.nextAction.command, "resumeTask");
});
