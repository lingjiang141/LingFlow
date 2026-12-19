import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createRelay } from "../adapters/dsh/relay.mjs";
import { createDshTelemetry } from "../adapters/dsh/telemetry.mjs";
import { dshWakeText } from "../src/role-context.mjs";
import { dshWakeSummary } from "../src/wake-card.mjs";
import { fixture } from "./helpers/evidence-fixture.mjs";

async function setup(t) {
  const f = await fixture(t);
  const role = f.roles.find(item => item.kind === "controller");
  const events = [], listeners = new Map(), prompts = [];
  const agent = { id: role.name, status: "idle", jobs: 0, inbox: { nextTurn: [], nextStep: [] },
    session: { snapshotEvents: () => events } };
  const observe = createDshTelemetry({ on: (name, listener) => listeners.set(name, listener) });
  let now = Date.now();
  const emit = (type, turn, reason = { kind: "completed" }) => {
    const event = { type, time: ++now, seq: events.length + 1, data: { turn, reason } };
    events.push(event);
    listeners.get("session/event")(agent.session, event);
  };
  const relayOptions = {
    file: path.join(f.dir, "controller-turn-ledger.json"),
    agents: new Map([[agent.id, agent]]), activeJobs: () => agent.jobs, observe,
    api: (action, args) => action === "valid" ? f.wf.validWake(args.wakeId, args.sessionId, args.generation) :
      f.wf.acknowledge(args.wakeId, args.sessionId, "dsh", args.delivery),
    controller: { prompt(input) { prompts.push(input); return { accepted: true }; } },
  };
  const heartbeat = () => f.wf.heartbeat(f.roles.map(member => member.id === role.id ? {
    id: agent.id, state: agent.status, jobs: agent.jobs, pending: agent.inbox.nextTurn.length + agent.inbox.nextStep.length,
    telemetry: observe(agent), ...createRelay(relayOptions).pendingInput(agent),
  } : { id: member.name, state: "idle", jobs: 0, pending: 0 }), now).deliveries.filter(wake => wake.sessionId === agent.id);
  const notice = (index) => f.store.change(s => {
    const notice = f.wf.notice(s, role.id, `report:fixture-${index}`, `报告 ${index}`, f.taskId);
    notice.at = ++now;
    return notice.id;
  });
  return { ...f, role, agent, emit, notice, heartbeat, relayOptions, prompts, observe,
    advance: ms => { now += ms; } };
}

test("a malformed tool call reported by the existing DSH bridge resumes the original controller chat once", async t => {
  const f = await setup(t);
  const reason = { kind: "error", error: { code: "MALFORMED_RESPONSE",
    message: 'Tool call "lingflow_team": Expected comma\n\nReceived arguments:\n{"args": "{}, "command": "diagnoseTask"}' } };
  f.emit("turn/start", 269);
  f.emit("turn/end", 269, reason);
  f.agent.jobs = 1;
  for (let i = 0; i < 5; i++) { assert.deepEqual(f.heartbeat(), []); f.advance(10000); }
  f.agent.jobs = 0;
  const [wake] = f.heartbeat();
  assert.ok(wake, "a terminal JSON error needs a recovery delivery even when no controller ticket exists");
  assert.match(wake.text, /MALFORMED_RESPONSE/);
  assert.match(wake.text, /operationId/);
  const relay = createRelay(f.relayOptions);
  await relay.accept([wake]);
  await relay.accept([wake]);
  assert.equal(f.prompts.length, 1);
  const inbox = f.call("Lead", "inbox");
  const notice = inbox.notices.find(item => item.key.startsWith("patrol-resume:"));
  assert.match(notice.summary, /operation/);
  assert.ok(!JSON.stringify(notice).includes("Received arguments"));
  for (let i = 0; i < 15; i++) { f.advance(10000); assert.deepEqual(f.heartbeat(), []); }
  f.emit("turn/start", 270);
  f.emit("turn/end", 270, { kind: "aborted", reason: { kind: "user" } });
  f.advance(10000);
  assert.deepEqual(f.heartbeat(), []);
});

for (const priorState of ["pending", "failed"]) test(`a newer turn retires a ${priorState} malformed-call wake and repeated failures hit the patrol limit`, async t => {
  const f = await setup(t);
  const fail = turn => {
    f.emit("turn/start", turn);
    f.emit("turn/end", turn, { kind: "error", error: { code: "MALFORMED_RESPONSE" } });
    return f.heartbeat();
  };
  const tick = () => { f.advance(10000); return f.heartbeat(); };
  assert.deepEqual(fail(269), []);
  for (let i = 0; i < 2; i++) assert.deepEqual(tick(), []);
  const [first] = tick();
  const valid = wake => f.wf.validWake(wake.id, f.agent.id, wake.generation).valid;
  assert.equal(valid(first), true);
  if (priorState === "failed") {
    f.store.change(s => Object.assign(s.wakes.find(wake => wake.id === first.id), { state: "failed", failedNoticeIds: first.payloadNoticeIds }));
    assert.deepEqual(f.heartbeat(), []);
    assert.equal(f.store.read().roles.find(item => item.id === f.role.id).patrolStatus.state, "delivery-failed");
  }
  assert.deepEqual(fail(270), []);
  assert.equal(valid(first), false);
  for (let i = 0; i < 11; i++) assert.deepEqual(tick(), []);
  const [second] = tick();
  assert.ok(second);
  assert.ok(!second.payloadNoticeIds.some(id => first.payloadNoticeIds.includes(id)));
  const inbox = f.call("Lead", "inbox");
  assert.ok(inbox.notices.some(notice => second.payloadNoticeIds.includes(notice.id)));
  assert.ok(!inbox.notices.some(notice => first.payloadNoticeIds.includes(notice.id)));
  assert.deepEqual(fail(271), []);
  for (let i = 0; i < 13; i++) assert.deepEqual(tick(), []);
  assert.equal(f.store.read().roles.find(item => item.id === f.role.id).patrolStatus.state, "retry-limit");
  assert.equal(f.store.read().notices.filter(item => item.roleId === f.role.id && item.key.startsWith("patrol-resume:malformed:")).length, 2);
});

test("malformed-call patrol wakes the assigned member, respects opt-out and leaves permanent failures for inspection", async t => {
  const f = await fixture(t);
  f.call("Dev", "inbox");
  const start = Date.now();
  const tick = elapsed => f.wf.heartbeat(f.roles.map(role => ({
    id: role.name, state: "idle", pending: 0, jobs: 0,
    telemetry: { activityAt: start, turn: { id: "failure-" + role.name, startedAt: start, endedAt: start, outcome: "failed",
      code: role.kind === "controller" ? "AUTH" : "MALFORMED_RESPONSE" } },
  })), start + elapsed).deliveries;
  for (const elapsed of [0, 10000, 20000]) assert.deepEqual(tick(elapsed), []);
  const [wake] = tick(30000);
  assert.equal(wake.sessionId, "Dev");
  assert.match(wake.text, /operationId/);
  const state = f.store.read();
  assert.equal(state.notices.find(n => wake.payloadNoticeIds.includes(n.id)).taskId, f.taskId);
  assert.equal(state.roles.find(r => r.kind === "reviewer").patrolStatus.state, "idle");
  assert.equal(state.roles.find(r => r.kind === "controller").patrolStatus.state, "error");
  f.call("ui", "setAutoPatrol", { projectId: f.roles[0].projectId, enabled: false });
  assert.equal(f.wf.validWake(wake.id, "Dev", wake.generation).valid, false);
  assert.deepEqual(tick(40000), []);
});

test("controller returns accumulate across a turn and compaction, then queue once on the matched end", async t => {
  const f = await setup(t);
  const relay = createRelay(f.relayOptions);
  f.emit("turn/start", 1);
  f.agent.status = "running";
  const reports = [f.notice(1)];
  assert.deepEqual(f.heartbeat(), []);
  f.emit("compaction/start", 1);
  reports.push(f.notice(2));
  f.agent.status = "idle";
  assert.deepEqual(f.heartbeat(), []);
  f.emit("compaction/end", 1);
  reports.push(f.notice(3));
  f.emit("turn/end", 0);
  assert.deepEqual(f.heartbeat(), [], "an idle sample or the wrong end must not release the live turn");
  f.emit("turn/end", 1);
  const wakes = f.heartbeat();
  assert.equal(wakes.length, 1);
  assert.deepEqual(wakes[0].noticeIds, reports);
  assert.ok(reports.every(id => f.store.read().notices.some(n => n.id === id && !n.readAt)));
  await relay.accept(wakes);
  await relay.accept(f.heartbeat());
  assert.equal(f.prompts.length, 1);
  assert.equal(f.prompts[0].mode, "queue");
});

test("a paused developer adding two compile checks hands the ticket back to the original DSH controller chat", async t => {
  const f = await setup(t);
  const relay = createRelay(f.relayOptions);
  const args = { taskId: f.taskId, reason: "补齐编译检查" };
  f.call("Dev", "inbox");
  f.call("Dev", "yieldForSchedule", args);
  f.emit("turn/start", 1);
  f.agent.status = "running";
  f.call("Lead", "inbox");
  f.call("Lead", "reviseSchedule", { ...args, allowCheckRevision: true });
  f.call("Dev", "inbox");
  const frozen = f.store.read().tasks.find(task => task.id === f.taskId).verification.checks;
  const extra = ["implementation.cjs", f.testFile].map((file, i) => ({
    id: "compile-" + i, stage: "full", argv: ["node", "--check", file], inputs: [file], covers: ["AC1"],
  }));
  const result = f.call("Dev", "registerChecks", { ...args, replace: true, checks: [...frozen, ...extra] });
  assert.deepEqual(result.checkIds.slice(-2), ["compile-0", "compile-1"]);
  f.call("Lead", "inspect", { taskId: f.taskId, section: "full" });
  f.advance(5000);
  assert.deepEqual(f.heartbeat(), []);
  f.agent.status = "idle";
  f.emit("turn/end", 1);
  const wakes = f.heartbeat();
  assert.equal(wakes.length, 1);
  assert.deepEqual(wakes[0].noticeIds, [result.controllerNoticeId]);
  assert.match(wakes[0].text, /检查修订已登记.*NEW-TEST.*resumeTask/s);
  await relay.accept(wakes);
  await relay.accept(f.heartbeat());
  assert.equal(f.prompts.length, 1);
  assert.equal(f.prompts[0].mode, "queue");
  const receipt = f.call("Lead", "inbox").notices.find(n => n.id === result.controllerNoticeId);
  assert.equal(receipt.nextAction.command, "resumeTask");
});

test("a DSH background job does not strand returns after a confirmed controller turn end", async t => {
  const f = await setup(t);
  const relay = createRelay(f.relayOptions);
  f.agent.jobs = 1;
  f.agent.status = "running";
  f.emit("turn/start", 1);
  const reportId = f.notice(1);
  f.call("Dev", "question", { taskId: f.taskId, text: "等待主控选择", blocking: true });
  const alert = f.store.change(s => f.wf.notice(s, f.role.id, "patrol-alert:fixture", "成员回合异常结束", f.taskId));
  assert.deepEqual(f.heartbeat(), []);
  f.agent.status = "idle";
  f.emit("turn/end", 0);
  assert.deepEqual(f.heartbeat(), []);
  f.emit("turn/end", 1);
  f.agent.inbox.nextTurn.push({ id: "next-user-input", source: { kind: "user" } });
  assert.deepEqual(f.heartbeat(), []);
  f.agent.inbox.nextTurn.shift();
  f.emit("turn/start", 2);
  assert.deepEqual(f.heartbeat(), []);
  f.emit("turn/end", 2);
  const wakes = f.heartbeat();
  assert.equal(wakes.length, 1, "a matched idle turn end should release the accumulated notices");
  assert.ok(wakes[0].payloadNoticeIds.includes(reportId));
  assert.ok(wakes[0].payloadNoticeIds.includes(alert.id));
  assert.match(wakes[0].text, /等待主控选择/);
  await relay.accept(wakes);
  await relay.accept(f.heartbeat());
  assert.equal(f.prompts.length, 1);
  assert.equal(f.prompts[0].mode, "queue");
});

test("the controller turn end restores a checked report that is still actionable", async t => {
  const f = await setup(t);
  f.emit("turn/start", 1);
  f.agent.status = "running";
  const report = f.notice(1);
  f.call("Lead", "inspect", { taskId: f.taskId, section: "full" });
  assert.deepEqual(f.heartbeat(), []);
  const record = () => f.store.read().notices.find(notice => notice.id === report);
  assert.equal(record().wakeSuppression?.reason, "controller-checked");
  f.advance(1000);
  f.emit("turn/end", 1);
  f.agent.status = "idle";
  f.advance(1000);
  const wakes = f.heartbeat();
  assert.deepEqual(wakes.flatMap(wake => wake.noticeIds), [report]);
  const relay = createRelay(f.relayOptions);
  await relay.accept(wakes);
  await relay.accept(f.heartbeat());
  assert.equal(f.prompts.length, 1);
});

test("a controller's own rearm waits for its turn and the host queue to settle", async t => {
  const f = await setup(t);
  const noticeId = f.notice(1);
  f.store.change(state => state.wakes.push({
    id: "old-wake", roleId: f.role.id, sessionId: f.agent.id, state: "failed",
    closeReason: "delivery-loss-limit", at: Date.now(), failedAt: Date.now(),
    autoRearmedAt: Date.now(), noticeIds: [noticeId],
  }));
  f.emit("turn/start", 1);
  f.agent.status = "running";
  assert.deepEqual(f.heartbeat(), []);
  const args = { roleId: f.role.id, reason: "核对未读通知" };
  const rearm = () => f.wf.call("Lead", "rearmWake", args, "same-rearm", "dsh", undefined, "dsh-adapter");
  const queued = rearm();
  assert.equal(queued.state, "queued");
  assert.deepEqual(rearm(), queued);
  f.agent.status = "idle";
  f.emit("turn/end", 0);
  assert.deepEqual(f.heartbeat(), []);
  f.advance(1000);
  f.emit("turn/end", 1);
  f.agent.inbox.nextTurn.push({ id: "pending-user-message" });
  assert.deepEqual(f.heartbeat(), []);
  assert.equal(f.store.read().wakes.find(wake => wake.id === "old-wake").state, "failed");
  f.agent.inbox.nextTurn.pop();
  f.advance(1000);
  const wakes = f.heartbeat();
  assert.deepEqual(wakes.flatMap(wake => wake.noticeIds), [noticeId]);
  const relay = createRelay(f.relayOptions);
  await relay.accept(wakes);
  await relay.accept(f.heartbeat());
  assert.equal(f.prompts.length, 1);
});

test("DSH controller short cards lead with ticket results and keep complete evidence in the original ticket", async t => {
  const f = await setup(t);
  f.call("Lead", "inbox");
  f.notice(1);
  const dimensions = {
    requirements: { state: "pass", evidence: "证据详情只在原票" },
    implementation: { state: "issues", evidence: "旧文件入口不一致" },
    system: { state: "unverified", evidence: "多项目选择尚未覆盖" },
  };
  f.store.change(s => {
    const task = s.tasks.find(task => task.id === f.taskId);
    task.ticketKey = "R8-04";
    task.title = "优化考核导出";
    task.reports.push({ id: "fixture-1", summary: "考核报表支持按部门导出", dimensions });
    task.reviews.push({ id: "fixture-review", verdict: "changes", findings: "跨部门导出时可能漏行", dimensions });
    f.wf.notice(s, f.role.id, "review:fixture-review", "审查需返工", task.id);
    f.wf.notice(s, f.role.id, "check:fixture-check:passed", "普通检查回执", task.id);
    const developer = s.roles.find(role => role.kind === "developer");
    s.messages.push({ id: "fixture-message", from: developer.id, to: f.role.id, projectId: task.projectId, text: "旧版模板是否保留？" });
    f.wf.notice(s, f.role.id, "message:fixture-message", "成员回复：fixture-message");
  });
  f.advance(30000);
  const [wake] = f.heartbeat();
  await createRelay(f.relayOptions).accept([wake]);
  assert.equal(f.prompts.length, 1);
  assert.equal(f.prompts[0].content[0].text, wake.text);
  assert.ok(wake.text.indexOf("主控不得写业务代码") < wake.text.indexOf("当前事项"));
  for (const expected of ["R8-04《优化考核导出》", "考核报表支持按部门导出", "跨部门导出时可能漏行",
    "开发自测", "三维审查", "需求正确性 通过", "实现一致性 有问题", "系统影响 未验证", "旧版模板是否保留？", "inbox"])
    assert.ok(wake.text.includes(expected), expected);
  assert.doesNotMatch(wake.text, /actionable|动态详情|当前状态|HEAD：|taskId=|candidate=|context:v|普通检查回执|证据详情只在原票/);
  assert.ok(wake.text.length <= 760);
  assert.equal(f.call("Lead", "inbox").notices.length, 4);
  const { items: [review] } = f.call("Lead", "inspect", { taskId: f.taskId, section: "reviews" });
  assert.equal(review.findings, "跨部门导出时可能漏行");
  assert.deepEqual(review.dimensions, dimensions);
});

test("short cards keep all three results on each shown ticket within the display budget", () => {
  const dimensions = Object.fromEntries(["requirements", "implementation", "system"].map(key => [key, { state: "pass" }]));
  const tasks = Array.from({ length: 5 }, (_, index) => ({ id: `task-${index}`, ticketKey: `R8-0${index + 1}`,
    title: "考核结果😀".repeat(20), reviews: [{ id: `review-${index}`, verdict: "pass", dimensions, findings: "有结果😀".repeat(200) }] }));
  const notices = tasks.map((task, index) => ({ key: `review:review-${index}`, taskId: task.id, summary: "审查通过", actionable: true }));
  const summary = dshWakeSummary(notices, tasks, [], []);
  const card = dshWakeText({ name: "项目".repeat(50) }, { name: "主控".repeat(50), kind: "controller" }, summary);
  assert.ok(card.length <= 760);
  assert.equal((card.match(/系统影响 通过/g) ?? []).length, 4);
  assert.match(card, /另有 1 项，见收件箱。$/);
});

test("a stale boundary cannot admit a report while validating against a new turn or an open compaction", async t => {
  const f = await setup(t);
  f.emit("turn/start", 1);
  f.notice(1);
  f.emit("turn/end", 1);
  f.advance(30000);
  const [old] = f.heartbeat();
  assert.ok(old);
  const api = f.relayOptions.api;
  let raced = false;
  f.relayOptions.api = async (action, args) => {
    const result = await api(action, args);
    if (action === "valid" && !raced) {
      raced = true;
      f.emit("turn/start", 2);
    }
    return result;
  };
  const relay = createRelay(f.relayOptions);
  await relay.accept([old]);
  assert.deepEqual(f.prompts, []);
  f.emit("turn/end", 2);
  f.emit("compaction/start", 2);
  assert.deepEqual(f.heartbeat(), []);
  f.emit("compaction/end", 2);
  await relay.accept([old]);
  assert.deepEqual(f.prompts, [], "a wake offered at a previous turn boundary must be refreshed");
  await relay.accept(f.heartbeat());
  assert.equal(f.prompts[0]?.mode, "queue");
});

test("pending human input wins over a controller return even after the existing queue-drain delay", async t => {
  const f = await setup(t);
  f.emit("turn/start", 1);
  f.notice(1);
  f.emit("turn/end", 1);
  f.agent.inbox.nextTurn.push({ id: "next-user-input", source: { kind: "user" }, content: [{ type: "text", text: "继续规划" }] });
  assert.deepEqual(f.heartbeat(), []);
  f.advance(30000);
  assert.deepEqual(f.heartbeat(), []);
  assert.equal(f.agent.inbox.nextTurn[0].id, "next-user-input");
  f.agent.inbox.nextTurn.shift();
  f.emit("turn/start", 2);
  assert.deepEqual(f.heartbeat(), []);
  f.emit("turn/end", 2);
  const wakes = f.heartbeat();
  const relay = createRelay(f.relayOptions);
  assert.equal(wakes.length, 1);
  // The next user input reaches DSH after the service emitted this wake.
  f.agent.inbox.nextStep.push({ id: "new-host-input" });
  await relay.accept(wakes);
  assert.deepEqual(f.prompts, []);
  f.agent.inbox.nextStep.shift();
  f.emit("turn/start", 3);
  f.emit("turn/end", 3);
  await relay.accept(f.heartbeat());
  assert.equal(f.prompts[0]?.mode, "queue");
});

test("a restarted bridge observes an open turn and compaction beyond the recent event window", () => {
  const now = Date.now();
  const events = [
    { type: "turn/start", seq: 1, time: now, data: { turn: 4 } },
    { type: "compaction/start", seq: 2, time: now, data: { turn: 4 } },
    ...Array.from({ length: 250 }, (_, index) => ({ type: "tool/result", seq: index + 3, time: now })),
  ];
  const observe = createDshTelemetry({ on() {} });
  const observation = observe({ session: { snapshotEvents: () => events } });
  assert.equal(observation.turn.startedAt, now);
  assert.equal(observation.turn.endedAt, undefined);
  assert.equal(observation.compacting, true);
});
