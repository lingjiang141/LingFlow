import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createRelay } from "../adapters/dsh/relay.mjs";
import { createDshTelemetry } from "../adapters/dsh/telemetry.mjs";
import { turnBlocksDelivery } from "../src/wake-policy.mjs";
import { selectWakeNotices } from "../src/controller-notices.mjs";
import { fixture } from "./helpers/evidence-fixture.mjs";

test("only an inactive open turn passes the recovery threshold", () => {
  const observation = { turn: { id: "1", startedAt: 1000 }, activityAt: 1300 };
  const execution = { turnStallMs: 500 };
  assert.equal(turnBlocksDelivery(observation, 1799, execution), true);
  assert.equal(turnBlocksDelivery(observation, 1800, execution), false);
  assert.equal(turnBlocksDelivery({ ...observation, compacting: true }, 9000, execution), true);
  assert.equal(turnBlocksDelivery({ ...observation, activeTool: true }, 9000, execution), true);
  assert.equal(turnBlocksDelivery(observation, 27000), true);
  assert.equal(turnBlocksDelivery(observation, 130000), false);
});

test("DSH tracks a parked question and protects an unfinished foreground tool", () => {
  const events = [], hooks = new Map();
  const session = { snapshotEvents: () => events };
  const observe = createDshTelemetry({ on: (name, fn) => hooks.set(name, fn) });
  const emit = (type, data) => {
    const e = { type, seq: events.length + 1, time: 1000 + events.length, data: { turn: 1, ...data } };
    events.push(e);
    hooks.get("session/event")(session, e);
  };
  emit("turn/start");
  emit("tool/call", { name: "ask_user_question", callId: "q", arguments: JSON.stringify({ questions: [
    { question: "选用哪个验收范围？", options: [{ label: "原票" }, { label: "新增项" }] },
  ] }) });
  emit("tool/call", { name: "pwsh", callId: "work" });
  assert.equal(observe({ session }).activeTool, true);
  emit("tool/result", { message: { toolCallId: "work" } });
  assert.match(observe({ session }).pendingQuestion, /验收范围/);
  assert.match(observe({ session }).pendingQuestion, /原票.*新增项/);
  assert.equal(turnBlocksDelivery(observe({ session }), 200000), false);
  emit("tool/result", { message: { toolCallId: "q" } });
  assert.equal(observe({ session }).pendingQuestion, undefined);
});

test("a parked member with no unread work wakes its controller and a resolved alert stops waking", async t => {
  const f = await fixture(t);
  f.call("Dev", "inbox");
  f.call("Lead", "inbox");
  const now = Date.now();
  const turn = { id: "parked", startedAt: now - 180000 };
  const beat = telemetry => f.wf.heartbeat(f.roles.map(role => ({
    id: role.name, state: role.name === "Dev" ? "running" : "idle", pending: 0, jobs: 0,
    ...(role.name === "Dev" && { telemetry }),
  })), now).deliveries;
  const stalled = { turn, activityAt: turn.startedAt, pendingQuestion: "选用哪个验收范围？" };
  const first = beat(stalled).find(w => w.sessionId === "Lead");
  assert.ok(first, "the diagnostic must wake the controller by itself");
  assert.match(first.text, /验收范围/);
  assert.equal(f.wf.validWake(first.id, "Lead", first.generation).valid, true);
  beat(stalled);
  const alerts = () => f.store.read().notices.filter(n => n.key.startsWith("turn-stale:"));
  assert.equal(alerts().length, 1);
  assert.equal(alerts()[0].actionable, true);
  const s = f.store.read();
  assert.equal(selectWakeNotices(s, s.roles.find(r => r.name === "Lead"), alerts()).businessActionableCount, 0);
  assert.equal(alerts()[0].nextAction.args.taskId, f.taskId);
  assert.equal(f.call("Lead", alerts()[0].nextAction.command, alerts()[0].nextAction.args).ownerState, "stalled-turn");
  assert.ok(!beat(stalled).some(w => w.sessionId === "Lead"), "the prescribed diagnosis already handled this turn alert");
  assert.equal(alerts().length, 1);
  beat({ turn: { ...turn, endedAt: now }, activityAt: now });
  assert.equal(f.wf.validWake(first.id, "Lead", first.generation).valid, false);
  assert.equal(f.call("Lead", "inbox").notices.find(n => n.id === alerts()[0].id).actionable, false);
});

test("answer and explicit resume steer the same ticket through relay validation and ACK", async t => {
  const f = await fixture(t);
  f.call("Dev", "inbox");
  f.call("Lead", "inbox");
  const now = Date.now();
  const turn = { id: "sleeping", startedAt: now - 180000 };
  let observation = { turn, activityAt: turn.startedAt };
  const agent = { id: "Dev", status: "running", inbox: { nextTurn: [], nextStep: [] },
    session: { snapshotEvents: () => [] } };
  const beats = () => f.wf.heartbeat(f.roles.map(r => ({ id: r.name, state: r.name === "Dev" ? agent.status : "idle",
    pending: r.name === "Dev" ? agent.inbox.nextStep.length : 0, jobs: 0, ...(r.name === "Dev" && { telemetry: observation }) }))).deliveries;
  const calls = [], acks = [];
  let beforeAdmission = () => {};
  let loseAck = false;
  let jobs = 0;
  const relay = createRelay({ file: path.join(f.dir, "admissions.json"), agents: new Map([["Dev", agent]]),
    activeJobs: () => jobs, observe: () => observation,
    api: async (action, body) => {
      if (action === "valid") {
        const valid = f.wf.validWake(body.wakeId, body.sessionId, body.generation);
        beforeAdmission();
        return valid;
      }
      if (loseAck) throw Error("lost steer ACK");
      acks.push(body);
      return f.wf.acknowledge(body.wakeId, body.sessionId, "dsh", body.delivery);
    },
    controller: { async prompt(input) {
      calls.push(input);
      agent.inbox.nextStep.push({ source: { rpcId: input.requestId } });
      return { accepted: true };
    } },
  });
  beats();
  const args = { taskId: f.taskId, text: "范围待定", blocking: true, fromHostQuestion: true };
  assert.equal(f.wf.bridgeBindings().memberBindings.find(b => b.sessionId === "Dev").taskId, f.taskId);
  const question = f.call("Dev", "question", args);
  assert.equal(f.call("Dev", "question", args).questionId, question.questionId);
  assert.ok(f.call("Lead", "inbox").notices.some(n => n.key === "question:" + question.questionId));
  const answer = f.call("Lead", "answer", { taskId: f.taskId, questionId: question.questionId, text: "使用已批准的范围" });
  assert.equal(answer.state, "stored");
  assert.equal(answer.delivery.state, "queued");
  assert.equal(answer.delivery.mode, "steer");
  const wake = beats().find(w => w.sessionId === "Dev");
  assert.ok(wake);
  beforeAdmission = () => { observation = { ...observation, activityAt: Date.now() }; };
  await relay.accept([wake]);
  assert.equal(calls.length, 0, "activity resuming between validation and admission prevents steering");
  beforeAdmission = () => {};
  observation = { turn, activityAt: turn.startedAt };
  for (const protection of [{ compacting: true }, { activeTool: true }, { turn: { ...turn, id: "different" } }]) {
    observation = { turn, activityAt: turn.startedAt, ...protection };
    await relay.accept([wake]);
  }
  observation = { turn, activityAt: turn.startedAt };
  jobs = 1;
  await relay.accept([wake]);
  jobs = 0;
  agent.inbox.nextTurn.push({ source: { kind: "user" } });
  await relay.accept([wake]);
  agent.inbox.nextTurn.length = 0;
  assert.equal(calls.length, 0);
  loseAck = true;
  await assert.rejects(relay.accept([wake]), /lost steer ACK/);
  loseAck = false;
  const retry = beats().find(w => w.id === wake.id);
  assert.equal(retry.ackOnly, true);
  await relay.accept([retry]);
  assert.equal(calls[0].mode, "steer");
  assert.equal(acks[0].wakeId, wake.id);
  assert.equal(calls.length, 1);
  agent.inbox.nextStep.length = 0;
  assert.ok(f.call("Dev", "inbox").notices.some(n => n.id === answer.delivery.noticeId));
  const previous = f.store.read().tasks[0];
  const resumed = f.call("Lead", "resumeTask", { taskId: f.taskId, reason: "在原回合续接" });
  assert.equal(resumed.delivery.mode, "steer");
  await relay.accept(beats().filter(w => w.sessionId === "Dev"));
  assert.deepEqual(calls.map(c => c.mode), ["steer", "steer"]);
  const current = f.store.read().tasks[0];
  assert.equal(current.assignee, previous.assignee);
  assert.equal(current.scheduleVersion, previous.scheduleVersion);
});

test("answering a paused ticket steers its resumed dispatch, without admitting unrelated notices", async t => {
  const f = await fixture(t);
  f.call("Dev", "inbox");
  const now = Date.now(), start = now - 180000;
  const beat = () => f.wf.heartbeat(f.roles.map(r => ({ id: r.name, state: r.name === "Dev" ? "running" : "idle",
    pending: 0, jobs: 0, ...(r.name === "Dev" && { telemetry: { turn: { id: "paused", startedAt: start }, activityAt: start } }) }))).deliveries;
  beat();
  const q = f.call("Dev", "question", { taskId: f.taskId, text: "需要裁决", blocking: true });
  f.call("Dev", "yieldForSchedule", { taskId: f.taskId, reason: "等候裁决" });
  const ordinary = f.call("Lead", "message", { roleId: f.roles.find(r => r.name === "Dev").id, text: "普通消息" });
  const answer = f.call("Lead", "answer", { taskId: f.taskId, questionId: q.questionId, text: "可以按票面继续" });
  assert.equal(answer.delivery.mode, "steer");
  assert.equal(answer.resume.result, "queued");
  const wake = beat().find(w => w.sessionId === "Dev");
  assert.ok(f.wf.validWake(wake.id, "Dev", wake.generation).valid);
  const state = f.store.read();
  const dispatch = state.notices.find(n => n.taskId === f.taskId && n.resumedDispatch);
  assert.ok(wake.payloadNoticeIds.includes(dispatch.id));
  assert.ok(wake.payloadNoticeIds.includes(answer.delivery.noticeId));
  assert.ok(!wake.payloadNoticeIds.includes(ordinary.delivery.noticeId));
  assert.equal(state.tasks[0].state, "assigned");
});
