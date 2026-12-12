import assert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import workers from "node:worker_threads";
import { fixture, reviewedDimensions } from "./helpers/evidence-fixture.mjs";
import { fileSha256 } from "../src/files.mjs";
import { startWorkflowRuntime } from "../src/workflow-runtime.mjs";

const evidence = "用户已实测本轮完整流程";
const reason = "后继票修改了同一个实现文件";
const implementation = "implementation.cjs";
const task = (f, id = f.taskId) => f.store.read().tasks.find(item => item.id === id);
const review = f => f.call("Lead", "roundAcceptance", { requirementId: task(f).requirementId });
const sources = { spec: "spec.md", tickets: "tickets.md", attempts: "attempts.md" };
const extra = "# 票 R31-02：补充核对\n## 需求与 AC\n**AC-1** 可查看核对结论\n" +
  '```lingflow-contract\n{"ticket":"R31-02","requiredWrites":[],"requiredTestWrites":[],"requiredAcceptance":["AC-1"],"developerChecks":true}\n```';

async function trial(t, { planAddition = false } = {}) {
  const f = await fixture(t, "AssertionError", { risk: "medium", initialFiles: { "extra.md": extra } });
  if (planAddition) {
    f.call("Lead", "planIntake", { requirementId: task(f).requirementId, sources: { ...sources, tickets: "extra.md" } });
  }
  f.put(f.testFile, "require('node:assert/strict').equal(require('../implementation.cjs'), 'new');");
  assert.equal((await f.run("red")).state, "passed");
  f.put(implementation, "module.exports = 'new';");
  for (const name of ["green", "full"]) assert.equal((await f.run(name)).state, "passed");
  const dimensions = Object.fromEntries(["requirements", "implementation", "system"].map(name =>
    [name, { state: "pass", evidence: "已核对冻结验收条款与实际结果", checkIds: ["full"] }]));
  f.call("Dev", "report", { taskId: f.taskId, summary: "已验证", dimensions });
  assert.equal((await f.run("independent", false, "Lead")).state, "passed");
  const result = f.call("Lead", "summarize", { taskId: f.taskId, instructions: "试用整轮行为", decision: {
    candidate: task(f).candidate, limits: "测试环境", dimensions: reviewedDimensions("independent"),
    acceptance: [{ id: "AC1", evidence: "已核对", checkIds: ["independent"] }],
  } });
  assert.equal(result.state, planAddition ? "waiting_round" : "awaiting_user");
  if (planAddition) {
    assert.deepEqual(result.round.pending.map(row => [row.ticketKey, row.state]), [["R31-02", "planned"]]);
    assert.equal(result.nextAction, undefined);
    assert.equal(f.call("Lead", "diagnoseTask", { taskId: f.taskId }).classification, "waiting-round");
  }
  return f;
}

function secondTrial(f, requirementId = task(f).requirementId) {
  f.wf.heartbeat(f.roles.map(role => ({ id: role.name, state: "idle", pending: 0, jobs: 0 })));
  const { tasks: [{ taskId }] } = f.call("Lead", "dispatchPlan", { requirementId, sources,
    tickets: [{ key: "R31-02", developerId: f.roles.find(role => role.kind === "developer").id, title: "核对说明", description: "确认规格",
      readOnly: true, writes: [], reads: ["spec.md"], risk: "low", after: [{ taskId: f.taskId, stage: "verified" }] }] });
  assert.equal(task(f, taskId).state, "assigned");
  const dimensions = Object.fromEntries(["requirements", "implementation", "system"].map(name =>
    [name, { state: "pass", evidence: "已核对规格，确认无写入" }]));
  f.call("Dev", "report", { taskId, summary: "已核对规格", dimensions,
    checks: [{ command: "read spec.md", exitCode: 0, evidence: "核对规格版本" }] });
  const summary = f.call("Lead", "summarize", { taskId, instructions: "查看核对结论" });
  assert.deepEqual(summary.nextAction, { command: "roundAcceptance", args: { requirementId } });
  assert.equal(task(f, taskId).state, "trial");
  return taskId;
}

test("closeRound uses normal acceptance for an unchanged delivery", async t => {
  const f = await trial(t);
  const before = task(f);
  const { reviewId } = review(f);
  const receipt = f.call("ui", "closeRound", { evidence, reviewId, planId: before.planId });
  assert.equal(receipt.state, "accepted");
  assert.deepEqual(task(f).acceptance, { evidence, acceptedBy: "ui", candidate: before.candidate, at: receipt.at, reviewId });
  assert.deepEqual(task(f).baseline, before.baseline);
  assert.equal(receipt.accepted[0].candidateAtClose, before.candidate);
});

test("round acceptance returns checked steps and identifies the unverified ticket on a worker deadline", async t => {
  const f = await trial(t);
  const second = secondTrial(f);
  const { requirementId } = task(f);
  assert.equal(review(f).steps.length, 2);
  f.close();

  const workflowModule = new URL("../src/workflow.mjs", import.meta.url);
  const source = `import { workerData } from 'node:worker_threads';
    import { Workflow } from ${JSON.stringify(workflowModule.href)};
    if (workerData.readOnly) {
      const hash = Workflow.prototype.hash;
      Workflow.prototype.hash = function(state, task) {
        if (task.id === ${JSON.stringify(second)}) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 7000);
        return hash.call(this, state, task);
      };
    }`;
  const Worker = workers.Worker;
  const mock = t.mock.method(workers, "Worker", function (entry, options) {
    return new Worker(entry, { ...options, execArgv: ["--import", "data:text/javascript;base64," + Buffer.from(source).toString("base64")] });
  });
  syncBuiltinESMExports();
  let runtime;
  try {
    runtime = await startWorkflowRuntime(f.dir, { timeouts: { evidenceMs: 4000 } });
    const result = await runtime.workflow.call("ui", "roundAcceptance", { requirementId });
    assert.equal(result.state, "unavailable");
    assert.equal(result.error, "timeout");
    assert.equal(result.phaseDetail, "candidate-fingerprint");
    assert.equal(result.activeTicket.taskId, second);
    assert.equal(result.checkedTickets, 1);
    assert.equal(result.totalTickets, 2);
    assert.deepEqual(result.checkedSteps.map(ticket => ticket.taskId), [f.taskId]);
    assert.deepEqual(result.unverified.map(ticket => ticket.taskId), [second]);
    assert.equal(result.reviewId, undefined);
    assert.equal(result.afterUserAcceptance, undefined);
  } finally {
    await runtime?.close();
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test("a retained trial survives an ownership-only scope pause and old resume records", async t => {
  const f = await trial(t);
  const { id: taskId, candidate, writes } = task(f);
  const checkIds = f.store.read().checkJobs.map(job => job.id);
  f.put("outside.txt", "independent local work");
  const reason = "核对票外文件";
  f.call("Lead", "rework", { taskId, adjustScope: true, reason });
  const ownership = f.call("Lead", "reviseSchedule", { taskId, reason, expectedHead: task(f).baseline.head,
    confirmForeignDirty: { "outside.txt": { taskId: null, sha256: fileSha256(f.root, "outside.txt") } } });
  assert.equal(ownership.state, "stored");
  f.call("Lead", "resumeTask", { taskId, reason: "票外归属已核对" });
  const restored = task(f);
  assert.equal(restored.state, "trial");
  assert.equal(restored.candidate, candidate);
  assert.equal(restored.reworkReason, undefined);
  assert.equal(restored.scheduleHistory.at(-1).previous.reworkReason, reason);
  assert.equal(review(f).state, "ready");
  assert.deepEqual(f.store.read().checkJobs.map(job => job.id), checkIds);
  // Existing ledgers recorded only the previous state and kept the pause reason on the ticket.
  f.store.change(s => {
    const old = s.tasks[0];
    old.reworkReason = reason;
    old.scheduleHistory.at(-1).previous = { state: "paused", writes, deliveredAt: null };
  });
  const checklist = review(f);
  assert.equal(checklist.state, "ready");
  assert.equal(f.call("Lead", "closeRound", { requirementId: restored.requirementId, reviewId: checklist.reviewId, evidence }).state, "accepted");
});

test("round acceptance identifies each pending input and returns a concrete action", async t => {
  const f = await trial(t);
  const { id: taskId, developerId } = task(f);
  const { questionId } = f.call("Dev", "question", { taskId, text: "配置范围待确认", blocking: true });
  f.store.change(s => {
    const ticket = s.tasks[0];
    ticket.reworkReason = "修正未完成";
    ticket.reworkEvidence = ["full"];
    ticket.assignee = developerId;
    s.roles.find(role => role.id === developerId).pending = 2;
  });
  const [skip] = review(f).skipped;
  assert.equal(skip.cause, "blocking-question");
  assert.equal(skip.nextAction.command, "answer");
  assert.equal(skip.nextAction.args.questionId, questionId);
  assert.match(skip.detail, /配置范围待确认/);
  assert.deepEqual(skip.blockers.map(b => b.cause), ["blocking-question", "reworkReason", "reworkEvidence", "pending-input"]);
  assert.match(skip.blockers.at(-1).detail, /2/);
  assert.ok(skip.blockers.every(b => b.nextAction.command && b.detail));
  f.store.change(s => {
    const ticket = s.tasks[0];
    ticket.state = "assigned";
    ticket.intervention = { id: "stop-pending", mode: "stop", state: "requested", memberId: ticket.assignee,
      revision: ticket.revision, scheduleVersion: ticket.scheduleVersion ?? 0 };
  });
  const [pending] = review(f).pending;
  assert.equal(pending.cause, "active-intervention");
  assert.equal(pending.nextAction.command, "diagnoseTask");
});

test("closeRound confirms a replaced uncommitted delivery and replays the same receipt", async t => {
  const f = await trial(t);
  const second = secondTrial(f);
  const before = task(f);
  f.put(implementation, "module.exports = 'later';");
  assert.throws(() => f.call("Lead", "accept", { taskId: f.taskId, evidence }), /候选/);
  const { requirementId, reviewId } = review(f);
  const args = { requirementId, reviewId, evidence, reason, confirmDrift: true };
  const receipt = f.call("Lead", "closeRound", args, "close-round-retry");
  assert.equal(receipt.state, "accepted");
  assert.deepEqual(receipt.accepted.map(row => row.taskId), [f.taskId, second]);
  assert.deepEqual(f.call("Lead", "closeRound", args, "close-round-retry"), receipt);
  assert.deepEqual(task(f).acceptance, {
    evidence, acceptedBy: receipt.acceptedBy, candidate: before.candidate, at: receipt.at, reviewId,
    candidateAtClose: f.wf.hash(f.store.read(), before), driftAccepted: true, driftReason: reason,
  });
  assert.notEqual(task(f).acceptance.candidateAtClose, before.candidate);
  assert.deepEqual(task(f).baseline, before.baseline);
  assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM events WHERE kind = 'task.accepted'").get().n, 2);
});

test("feedback for an older checklist cannot accept an addition or a different candidate", async t => {
  const f = await trial(t);
  const { requirementId, reviewId } = review(f);
  const second = secondTrial(f);
  const close = (id, confirmDrift = false) => f.call("Lead", "closeRound", { evidence, reason, requirementId, reviewId: id, confirmDrift });
  assert.match(close(reviewId).reason, /最新清单/);
  const withAddition = review(f);
  f.put(implementation, "module.exports = 'later';");
  assert.match(close(withAddition.reviewId, true).reason, /最新清单/);
  const now = review(f);
  assert.deepEqual(now.drifted, ["NEW-TEST"]);
  const receipt = close(now.reviewId);
  assert.equal(receipt.state, "blocked");
  assert.deepEqual(receipt.accepted, []);
  assert.match(receipt.reason, /确认候选漂移/);
  assert.equal(task(f, second).state, "trial");
  assert.equal(task(f).state, "trial");
});

test("closeRound checks role, scope and operation ID", async t => {
  const f = await trial(t);
  assert.throws(() => f.call("Dev", "closeRound", { evidence, reason }), /仅.*主控/);
  const schema = f.call("Lead", "schema", { command: "closeRound" });
  assert.deepEqual(schema.roles, ["ui", "controller"]);
  assert.equal(schema.operationId.required, true);
  assert.equal(f.wf.call("Lead", "closeRound", { evidence, reason }).path, "operationId");
  assert.throws(() => f.call("Lead", "closeRound", { evidence, reason, projectId: "another" }), /仅.*主控/);
  assert.throws(() => f.call("Dev", "roundAcceptance", { requirementId: task(f).requirementId }), /主控/);
  assert.throws(() => f.call("Lead", "closeRound", { evidence }), /requirementId/);
  const separate = f.call("Lead", "approve", { text: "新的需求", source: "用户确认" });
  const second = secondTrial(f, separate.id);
  assert.equal(f.call("Lead", "closeRound", { evidence, reviewId: review(f).reviewId, planId: task(f).planId }).state, "accepted");
  assert.equal(task(f, second).state, "trial");
});

test("closeRound reports ineligible tickets without changing them", async t => {
  const f = await trial(t);
  f.put(implementation, "module.exports = 'later';");
  const { requirementId, reviewId } = review(f);
  const close = () => f.call("Lead", "closeRound", { evidence, reason, requirementId, reviewId, confirmDrift: true });
  const assertSkipped = pattern => {
    const before = task(f);
    const receipt = close();
    assert.equal(receipt.state, "blocked");
    assert.deepEqual(receipt.accepted, []);
    assert.equal(receipt.skipped[0].taskId, f.taskId);
    assert.match(receipt.skipped[0].reason, pattern);
    assert.deepEqual(task(f), before);
  };
  f.store.change(s => s.checkJobs.push({ id: "in-flight", taskId: f.taskId, state: "uncertain" }));
  assertSkipped(/在途/);
  f.store.change(s => {
    s.checkJobs.pop();
    s.tasks[0].questions.push({ blocking: true, answer: null });
  });
  assertSkipped(/待处理/);
  f.store.change(s => {
    s.tasks[0].questions.pop();
    s.checkJobs.find(job => job.check.id === "independent").invalidated = true;
  });
  assertSkipped(/independent/);
  f.store.change(s => { s.tasks[0].reports[0].revision++; });
  assertSkipped(/报告/);
  f.store.change(s => { s.tasks[0].state = "rework"; });
  assert.deepEqual(close().pending.map(row => [row.taskId, row.state]), [[f.taskId, "rework"]]);
});

test("one requirement collects planned supplements across dispatches before asking for user acceptance", async t => {
  const f = await trial(t, { planAddition: true });
  const { requirementId } = task(f);
  assert.equal(review(f).state, "in_progress");
  assert.equal(f.call("Lead", "closeRound", { evidence, requirementId }).state, "blocked");
  const second = secondTrial(f);
  assert.notEqual(task(f, second).planId, task(f).planId);
  const checklist = review(f);
  assert.equal(checklist.state, "ready");
  assert.deepEqual(checklist.steps.map(item => item.instructions), ["试用整轮行为", "查看核对结论"]);
  assert.deepEqual(checklist.steps[0].expected, task(f).verification.acceptance);
  assert.equal(checklist.steps[0].limits, "测试环境");
  const state = f.store.read();
  const recovery = f.wf.recovery(state, state.roles.find(role => role.kind === "controller"));
  assert.deepEqual(recovery.tasks, []);
  assert.deepEqual(recovery.rounds, [{ requirementId, state: "ready", trialCount: 2, pendingCount: 0 }]);
  assert.equal(task(f).state, "trial");
  assert.deepEqual(checklist.afterUserAcceptance.requiredParameters, ["evidence"]);
  const receipt = f.call("Lead", checklist.afterUserAcceptance.command, { ...checklist.afterUserAcceptance.args, evidence });
  assert.deepEqual(receipt.accepted.map(row => row.taskId), [f.taskId, second]);
  assert.equal(review(f).state, "accepted");
});
