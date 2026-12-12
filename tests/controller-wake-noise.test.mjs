import assert from "node:assert/strict";
import test from "node:test";
import { fixture, reviewedRisk } from "./helpers/evidence-fixture.mjs";
import { dshWakeSummary, wakeSummary } from "../src/wake-card.mjs";
import { WAKE_LOST_MS } from "../src/wake-state.mjs";

const lead = f => f.roles.find(role => role.kind === "controller");
const heartbeat = (f, now = Date.now(), changes = {}) => f.wf.heartbeat(f.roles.map(role => ({
  id: role.name, state: "idle", jobs: 0, pending: 0, ...changes[role.name],
})), now).deliveries;
const broadcasts = notices => notices.filter(notice => /^(preflight-ready|dependency-ready):/.test(notice.key));

test("a successful summary stops retrying the unread review result", async t => {
  const f = await fixture(t);
  f.wf.execution = { wakeCoalesceMs: 0 };
  const args = { taskId: f.taskId };
  f.put(f.testFile, "require('node:assert/strict').equal(require('../implementation.cjs'), 'new');");
  assert.equal((await f.run("red")).state, "passed");
  f.put("implementation.cjs", "module.exports = 'new';");
  for (const check of ["green", "full"]) assert.equal((await f.run(check)).state, "passed");
  const dimensions = Object.fromEntries(["requirements", "implementation", "system"].map(axis =>
    [axis, { state: "pass", evidence: "核对冻结范围与实际断言", checkIds: ["full"] }]));
  const { candidate } = f.call("Dev", "report", { ...args, summary: "检查均已通过", dimensions });
  heartbeat(f);
  assert.equal(f.call("Review", "review", { ...args, candidate, verdict: "pass", findings: "独立审查通过",
    dimensions, riskAssessment: reviewedRisk }).state, "stored");
  const review = f.store.read().notices.find(notice => notice.roleId === lead(f).id && notice.key.startsWith("review:"));
  const wake = heartbeat(f).find(item => item.payloadNoticeIds?.includes(review.id));
  assert.ok(wake);
  assert.match(wake.text, /独立审查通过/);
  f.wf.acknowledge(wake.id, "Lead", "dsh", { generation: wake.generation });
  const handoff = f.store.read().wakes.find(item => item.id === wake.id).handedOffAt;
  assert.equal(f.call("Lead", "summarize", { ...args, instructions: "按票面试用", decision: {
    candidate, acceptance: [{ id: "AC1", evidence: "核对审查与完整检查", checkIds: ["full"] }],
    limits: "隔离验证", riskNote: "核对审查已覆盖风险",
  } }).state, "awaiting_user");
  assert.equal(f.store.read().wakes.find(item => item.id === wake.id).state, "consumed");
  const later = handoff + WAKE_LOST_MS + 1;
  assert.ok(!heartbeat(f, later).some(item => item.payloadNoticeIds?.includes(review.id)),
    "unread review for a summarized candidate must not be sent again");
  assert.equal(f.store.read().notices.find(item => item.id === review.id).readAt, null);
  f.store.change(s => f.wf.notice(s, lead(f).id, "message:after-summary", "仍需主控处理的独立消息"));
  const next = heartbeat(f, later + 1).find(item => item.roleId === lead(f).id);
  assert.match(next.text, /团队消息/);
  assert.doesNotMatch(next.text, /独立审查通过/);
  const preserved = f.call("Lead", "inbox").notices.find(item => item.id === review.id);
  assert.ok(preserved);
  assert.equal(preserved.actionable, false);
});

test("legacy review results for summarized tickets stop waking without hiding newer work", async t => {
  const f = await fixture(t);
  f.wf.execution = { wakeCoalesceMs: 0 };
  const now = Date.now();
  const review = f.store.change(s => f.wf.notice(s, lead(f).id, "review:legacy-candidate", "审查通过", f.taskId));
  const wake = heartbeat(f, now + 1).find(item => item.payloadNoticeIds?.includes(review.id));
  assert.ok(wake);
  f.wf.acknowledge(wake.id, "Lead", "dsh", { generation: wake.generation });
  const other = f.store.change(s => {
    Object.assign(s.tasks.find(task => task.id === f.taskId), { state: "trial", summarizedAt: now - 5000 });
    f.wf.notice(s, lead(f).id, "report:legacy-delivery", "已总结的开发报告", f.taskId);
    return f.wf.notice(s, lead(f).id, "message:new-evidence", "新消息需要回复");
  });
  const next = heartbeat(f, now + WAKE_LOST_MS + 20).find(item => item.roleId === lead(f).id);
  assert.ok(next?.payloadNoticeIds.includes(other.id));
  assert.ok(!next.payloadNoticeIds.includes(review.id));
  const summarized = f.store.read().notices.find(item => item.key === "report:legacy-delivery");
  assert.ok(summarized.workConfirmedAt && !next.payloadNoticeIds.includes(summarized.id));
  const stored = f.store.read().notices.find(item => item.id === review.id);
  assert.ok(stored.workConfirmedAt >= now);
  assert.equal(stored.readAt, null);
});

test("lost controller wakes retry without notifying the controller about itself", async t => {
  const f = await fixture(t);
  f.store.change(s => f.wf.notice(s, lead(f).id, "message:unread", "待裁决事项"));
  const now = Date.now();
  const deliveries = heartbeat(f, now);
  const first = deliveries.find(wake => wake.roleId === lead(f).id);
  const memberWake = deliveries.find(wake => wake.sessionId === "Dev");
  assert.ok(first);
  assert.ok(memberWake);
  for (const wake of [first, memberWake])
    f.wf.acknowledge(wake.id, wake.sessionId, "dsh", { generation: wake.generation });
  const handedOffAt = Math.max(...f.store.read().wakes.filter(wake => [first.id, memberWake.id].includes(wake.id)).map(wake => wake.handedOffAt));
  const retry = heartbeat(f, handedOffAt + WAKE_LOST_MS + 1).find(wake => wake.id === first.id);
  assert.ok(retry.generation > first.generation);
  assert.equal(retry.deliveryLosses, 1);
  const notices = f.call("Lead", "inbox").notices;
  assert.ok(notices.some(notice => notice.key === "message:unread"));
  assert.ok(notices.some(notice => notice.key.startsWith("wake-stuck:" + memberWake.id)));
  assert.ok(!notices.some(notice => notice.key.startsWith("wake-stuck:" + first.id)));
  assert.ok(f.store.db.prepare("SELECT count(*) AS total FROM events WHERE kind = 'wake.delivery_lost'").get().total >= 1);
});

test("two schedule revisions preserve one inbox-only notice per admission event kind", async t => {
  const f = await fixture(t);
  const task = () => f.store.read().tasks.find(task => task.id === f.taskId);
  const waitForAdmission = () => f.store.change(s => {
    const ticket = s.tasks.find(ticket => ticket.id === f.taskId);
    ticket.state = "queued";
    ticket.waitedForDependency = true;
    ticket.preflightFailure = { version: ticket.scheduleVersion ?? 0, checkedAt: Date.now(), reason: "模拟既有准入阻塞" };
  });
  for (let revision = 1; revision <= 2; revision++) {
    waitForAdmission();
    const revised = f.call("Lead", "reviseSchedule", { taskId: f.taskId, reason: "核对准入条件 " + revision });
    assert.equal(revised.scheduleVersion, revision);
    assert.equal(task().state, "assigned");
    assert.ok(!task().deliveredAt);
    const deliveries = heartbeat(f);
    const dispatch = deliveries.find(wake => wake.roleId === task().developerId);
    if (dispatch) f.wf.acknowledge(dispatch.id, "Dev", "dsh", { generation: dispatch.generation });
    f.call("Dev", "inbox");
    assert.ok(task().deliveredAt);
    assert.ok(!heartbeat(f, Date.now() + 30000).some(wake => wake.roleId === lead(f).id));
  }
  const recorded = broadcasts(f.store.read().notices);
  assert.equal(recorded.length, 2);
  assert.ok(recorded.every(notice => notice.actionable === false));
});

test("legacy broadcasts and passive turn diagnostics cannot replace an enqueued business card", async t => {
  const f = await fixture(t);
  const now = Date.now();
  f.store.change(s => {
    s.tasks.find(task => task.id === f.taskId).deliveredAt = now;
    f.wf.notice(s, lead(f).id, "message:business", "需要主控判断");
  });
  const [first] = heartbeat(f, now).filter(wake => wake.roleId === lead(f).id);
  assert.ok(first);
  f.wf.acknowledge(first.id, "Lead", "dsh", { generation: first.generation });
  f.store.change(s => {
    for (const version of [0, 1]) {
      s.notices.push({ id: "legacy-ready-" + version, roleId: lead(f).id,
        key: "dependency-ready:" + f.taskId + ":1:" + version, taskId: f.taskId,
        summary: "原票已自动分派", actionable: true, readAt: null, at: now });
    }
    const member = s.roles.find(role => role.name === "Dev");
    const notice = f.wf.notice(s, lead(f).id, "turn-stale:" + member.id + ":" + now, "成员回合仍未结束");
    Object.assign(notice, { blockedRoleId: member.id, blockedTurnStartedAt: now });
    const pending = s.notices.find(notice => notice.roleId === member.id && !notice.readAt);
    pending.at = now - 31000;
  });
  const next = heartbeat(f, now + 31000, { Dev: { state: "running", telemetry: { turn: { id: "busy", startedAt: now } } } });
  assert.ok(!next.some(wake => wake.roleId === lead(f).id));
  const stored = f.store.read().wakes.find(wake => wake.id === first.id);
  assert.equal(stored.generation, first.generation);
  assert.deepEqual(stored.payloadNoticeIds, first.payloadNoticeIds);
  const inbox = f.call("Lead", "inbox").notices;
  assert.equal(broadcasts(inbox).length, 1);
  assert.ok(inbox.filter(notice => /^(dependency-ready|turn-stale):/.test(notice.key)).every(notice => !notice.actionable));
  assert.ok(inbox.find(notice => notice.key === "message:business").actionable);
});

test("wake cards keep business rows and omit passive turn diagnostics even when space remains", () => {
  const history = ["dependency-ready", "preflight-ready"].map(kind => ({ key: kind + ":task:1", actionable: true }));
  const work = [1, 2, 3, 4].map(n => ({ key: "message:request-" + n, summary: "成员回复：" + n, actionable: true }));
  const unknown = { key: "new-kind:ref", summary: "待核对", actionable: true };
  const diagnostics = [
    { key: "turn-stale:a:1", summary: "成员甲的旧回合", actionable: false },
    { key: "turn-stale:a:2", summary: "成员甲的当前回合", actionable: false },
    { key: "turn-stale:b:1", summary: "成员乙的当前回合", actionable: false },
  ];
  for (const render of [dshWakeSummary, wakeSummary]) {
    const full = render([...history, ...diagnostics, ...work], [], [], []);
    assert.equal((full.match(/团队消息/g) ?? []).length, 4);
    assert.doesNotMatch(full, /前置已满足|准入恢复|成员回合超时/);
    const compact = render([...history, ...diagnostics, unknown], [], [], []);
    assert.match(compact, /未分类通知（kind=new-kind）/);
    assert.doesNotMatch(compact, /成员回合超时|成员甲|成员乙|前置已满足|准入恢复/);
    assert.equal(render(diagnostics, [], [], []), "");
  }
});
