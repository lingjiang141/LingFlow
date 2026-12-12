import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "./helpers/evidence-fixture.mjs";

const dev = f => f.roles.find(role => role.name === "Dev");
const message = f => f.call("Lead", "message", { roleId: dev(f).id, text: "请查看原票的更新" });
const heartbeat = (f, changes, now = Date.now()) => f.wf.heartbeat(f.roles.map(role => ({
  id: role.name, state: "idle", pending: 0, jobs: 0, ...(role.name === "Dev" && changes),
})), now);
const roleStatus = f => f.call("Lead", "list").roles.find(role => role.id === dev(f).id);

test("a direct message exposes queued delivery and blocked reasons", async t => {
  const f = await fixture(t);
  heartbeat(f, { state: "running" });
  const sent = message(f);
  assert.equal(sent.state, "stored");
  assert.equal(sent.delivery.state, "blocked");
  assert.equal(sent.delivery.reason, "busy");
  const block = roleStatus(f).deliveryBlock;
  assert.equal(block.code, "role-running");
  assert.ok(block.noticeIds.includes(sent.delivery.noticeId));
  const rearm = f.call("Lead", "rearmWake", { roleId: dev(f).id, reason: "核对未读通知" });
  assert.equal(rearm.since, block.since);
  assert.ok(rearm.blockedNoticeIds.includes(sent.delivery.noticeId));
  assert.equal(rearm.nextAction.command, "inbox");
  f.call("Dev", "inbox");
  assert.equal(roleStatus(f).deliveryBlock, undefined);
  heartbeat(f, { jobs: null });
  assert.equal(message(f).delivery.reason, "jobs-unknown");
  f.wf.heartbeat([{ id: "Lead", state: "idle", pending: 0, jobs: 0 }]);
  assert.equal(message(f).delivery.reason, "offline");
  heartbeat(f, {});
  assert.equal(message(f).delivery.state, "queued");
});

test("an active turn exposes overdue mail in diagnostics without inserting it into a business wake", async t => {
  const f = await fixture(t);
  const now = Date.now();
  const turn = { id: "busy-turn", startedAt: now - 33000, outcome: "running" };
  heartbeat(f, { state: "running", telemetry: { turn } }, now);
  const sent = message(f);
  f.store.change(s => { s.notices.find(notice => notice.id === sent.delivery.noticeId).at = now - 31000; });
  for (const at of [now + 1, now + 2])
    heartbeat(f, { state: "running", telemetry: { turn } }, at);
  const role = roleStatus(f);
  assert.equal(role.deliveryBlock.code, "stale-turn");
  assert.equal(role.wakeHealth.stuck, 1);
  assert.equal(f.call("Lead", "inspect", { taskId: f.taskId }).deliveryState, "blocked-busy");
  const state = f.store.read();
  const alerts = state.notices.filter(notice => notice.key.startsWith("turn-stale:"));
  assert.equal(alerts.length, 0);
  const lead = state.roles.find(role => role.name === "Lead");
  const q = f.call("Dev", "question", { taskId: f.taskId, text: "这条原票需要主控判断" });
  const [business] = heartbeat(f, { state: "running", telemetry: { turn } }, now + 3).deliveries.filter(item => item.roleId === lead.id);
  assert.match(business.text, /成员提问/);
  assert.doesNotMatch(business.text, /成员回合超时/);
  assert.ok(f.call("Lead", "inbox").notices.some(notice => notice.key === "question:" + q.questionId));
  const idleAt = Date.now();
  const idle = heartbeat(f, { telemetry: { turn: { ...turn, endedAt: idleAt, outcome: "ended" } } }, idleAt);
  const wake = idle.deliveries.find(item => item.noticeIds.includes(sent.delivery.noticeId));
  assert.ok(wake);
  assert.ok(!idle.deliveries.some(item => item.roleId === lead.id));
  f.wf.acknowledge(wake.id, "Dev", "dsh", { generation: wake.generation });
  assert.equal(roleStatus(f).deliveryBlock, undefined);
  assert.equal(f.call("Lead", "messages", { messageId: sent.messageId }).delivery.state, "handed-off");
  assert.equal(f.call("Dev", "inbox").messages.find(item => item.id === sent.messageId).text, "请查看原票的更新");
  assert.equal(f.call("Lead", "messages", { messageId: sent.messageId }).delivery.state, "read");
});

test("background work stays visible without alerting the controller, and a completed turn releases the message", async t => {
  const f = await fixture(t);
  f.call("Dev", "inbox");
  f.call("Lead", "inbox");
  const now = Date.now(), turn = { id: "long", startedAt: now - 200000 };
  const sent = message(f);
  f.store.change(s => { s.notices.find(n => n.id === sent.delivery.noticeId).at = now - 180000; });
  for (let i = 0; i < 3; i++) {
    assert.ok(!heartbeat(f, { state: "running", jobs: 1, telemetry: { turn } }, now + i).deliveries.length);
  }
  const blocked = roleStatus(f).deliveryBlock;
  assert.ok(blocked.waitedMs >= 180000);
  assert.ok(blocked.blockedHeartbeats >= 3);
  assert.ok(!f.store.read().notices.some(n => n.key.startsWith("turn-stale:")));
  const ended = heartbeat(f, { telemetry: { turn: { ...turn, outcome: "ended" } } }, now + 4);
  const wake = ended.deliveries.find(w => w.sessionId === "Dev");
  assert.ok(wake?.payloadNoticeIds.includes(sent.delivery.noticeId));
  heartbeat(f, { telemetry: { turn } }, now + 5);
  assert.equal(f.wf.validWake(wake.id, "Dev", wake.generation).valid, true, "an old sample cannot reopen this turn");
  assert.equal(roleStatus(f).wakeHealth.stuck, 0);
});

test("a literal stop command expires after yielding, while an independent message still reaches the member", async t => {
  const f = await fixture(t);
  f.call("Dev", "inbox");
  const to = { roleId: dev(f).id };
  const stop = f.call("Lead", "message", { ...to, text: '请执行：`yieldForSchedule ' + JSON.stringify({ taskId: f.taskId, reason: "停写核对" }) + '`' });
  const other = message(f);
  const first = heartbeat(f, {}).deliveries.find(w => w.sessionId === "Dev");
  assert.ok(first.payloadNoticeIds.includes(stop.delivery.noticeId));
  f.call("Dev", "yieldForSchedule", { taskId: f.taskId, reason: "已停写" });
  assert.equal(f.wf.validWake(first.id, "Dev", first.generation).valid, false);
  const next = heartbeat(f, {}).deliveries.find(w => w.sessionId === "Dev");
  assert.deepEqual(next.payloadNoticeIds, [other.delivery.noticeId]);
  assert.equal(f.call("Lead", "messages", { messageId: stop.messageId }).delivery.state, "expired");
  assert.deepEqual(f.call("Dev", "inbox").messages.map(m => m.id), [other.messageId]);
  heartbeat(f, {});
  assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM events WHERE kind='notice.expired' AND json_extract(data,'$.noticeId')=?").get(stop.delivery.noticeId).n, 1);
});

test("only explicit supersession and exact recipient reads retire independent messages", async t => {
  const f = await fixture(t);
  f.call("Dev", "inbox");
  const to = { roleId: dev(f).id };
  const first = f.call("Lead", "message", { ...to, taskId: f.taskId, text: "旧安排" });
  const other = message(f);
  const replacement = f.call("Lead", "message", { ...to, taskId: f.taskId, text: "新安排", supersedesMessageId: first.messageId });
  assert.equal(f.call("Lead", "messages", { messageId: first.messageId }).delivery.reason, "message-replaced");
  const lookup = { messageId: other.messageId };
  f.call("Lead", "messages", lookup);
  f.call("Dev", "messages");
  const firstWake = heartbeat(f, {}).deliveries.find(w => w.sessionId === "Dev");
  assert.deepEqual(firstWake.payloadNoticeIds, [other.delivery.noticeId, replacement.delivery.noticeId]);
  assert.equal(f.call("Dev", "messages", lookup).text, "请查看原票的更新");
  assert.equal(f.call("Lead", "messages", lookup).delivery.state, "read");
  assert.equal(f.wf.validWake(firstWake.id, "Dev", firstWake.generation).valid, false);
  assert.deepEqual(heartbeat(f, {}).deliveries.find(w => w.sessionId === "Dev").payloadNoticeIds, [replacement.delivery.noticeId]);
  f.store.change(s => { s.tasks.find(task => task.id === f.taskId).scheduleVersion = 2; });
  assert.ok(!heartbeat(f, {}).deliveries.some(w => w.sessionId === "Dev"));
  assert.equal(f.call("Lead", "messages", { messageId: replacement.messageId }).delivery.reason, "schedule-changed");
});

test("legacy stop mail cannot bind itself to a later assignment after a committed-work rebind", async t => {
  const f = await fixture(t);
  f.call("Dev", "inbox");
  const stop = f.call("Lead", "message", { roleId: dev(f).id, text: '请执行：`yieldForSchedule ' + JSON.stringify({ taskId: f.taskId }) + '`' });
  f.store.change(s => {
    const n = s.notices.find(n => n.id === stop.delivery.noticeId);
    delete n.assignment;
    n.taskId = null;
    const task = s.tasks.find(t => t.id === f.taskId);
    task.scheduleHistory = [{ at: n.at + 1, previous: { writes: task.writes }, rebind: { from: "before", to: "after" } }];
    task.scheduleVersion = 1;
    task.state = "rework";
  });
  assert.ok(!heartbeat(f, {}).deliveries.some(w => w.sessionId === "Dev"));
  assert.equal(f.call("Lead", "messages", { messageId: stop.messageId }).delivery.reason, "schedule-changed");
});

test("a stop reaches the member's running turn and requires the member's receipt", async t => {
  const f = await fixture(t);
  heartbeat(f, { state: "running" });
  const ordinary = message(f);
  assert.equal(ordinary.delivery.state, "blocked");
  const request = f.call("Lead", "interveneTask", { taskId: f.taskId, mode: "stop", reason: "先停止新增写入" });
  const wake = heartbeat(f, { state: "running" }).deliveries.find(wake => wake.id === request.intervention.id);
  assert.equal(wake.taskIntervention, true);
  f.wf.acknowledge(wake.id, "Dev", "dsh", { generation: 0 });
  assert.equal(f.store.read().tasks[0].intervention.state, "requested");
  assert.equal(f.store.read().tasks[0].state, "assigned");
  f.call("Dev", "ackTaskIntervention", { taskId: f.taskId, requestId: wake.id, reason: "已停止本票写入" });
  assert.equal(f.store.read().tasks[0].intervention.state, "stopped");
  assert.equal(f.store.read().tasks[0].state, "paused");
});

test("answer explains whether the ticket resumed, independently of message delivery", async t => {
  const f = await fixture(t);
  const q = f.call("Dev", "question", { taskId: f.taskId, text: "补充范围" });
  const ordinary = f.call("Lead", "answer", { taskId: f.taskId, questionId: q.questionId, text: "范围已确认" });
  assert.equal(ordinary.resume.attempted, false);
  assert.equal(ordinary.resume.reason, "question-not-blocking");
  const blocker = f.call("Dev", "question", { taskId: f.taskId, text: "需要裁决", blocking: true });
  f.call("Dev", "yieldForSchedule", { taskId: f.taskId, reason: "等待裁决" });
  const resumed = f.call("Lead", "answer", { taskId: f.taskId, questionId: blocker.questionId, text: "可以继续" });
  assert.equal(resumed.resume.attempted, true);
  assert.equal(resumed.resume.result, "queued");
});
