import assert from "node:assert/strict";
import test from "node:test";
import { fileSha256 } from "../src/files.mjs";
import { fixture, reviewedRisk } from "./helpers/evidence-fixture.mjs";

const read = "shared.cjs";
const peerTest = "e2e/shared-case.cjs";
const source = "implementation.cjs";
const localTest = "e2e/new-case.cjs";
const sources = { spec: "spec.md", tickets: "tickets.md", attempts: "attempts.md" };
const dimensions = Object.fromEntries(["requirements", "implementation", "system"].map(key =>
  [key, { state: "pass", evidence: "核对行为断言与完整检查", checkIds: ["full"] }]));

function checks(testFile, implementation) {
  return ["red", "green", "full"].map(stage => ({
    id: stage, stage, argv: ["node", testFile], inputs: [testFile, implementation], covers: ["AC1"],
    ...(stage === "red" && { expectedOutput: "AssertionError" }),
  }));
}

function heartbeat(f) {
  f.wf.heartbeat(f.roles.map(role => ({ id: role.name, state: "idle", pending: 0, jobs: 0 })));
}

function deliver(f, taskId) {
  const report = f.call("Dev", "report", { taskId, summary: "行为已验证", dimensions });
  heartbeat(f);
  f.call("Review", "inbox");
  f.call("Review", "review", { taskId, candidate: report.candidate, verdict: "pass",
    findings: "独立核对用例与结果", dimensions, riskAssessment: reviewedRisk });
  f.call("Lead", "summarize", { taskId, instructions: "试用本票行为", decision: { candidate: report.candidate,
    limits: "在测试项目内核对", riskNote: "独立审查已通过",
    acceptance: [{ id: "AC1", evidence: "通过行为断言", checkIds: ["full"] }],
  } });
}

test("round acceptance recovers the original ticket after a peer commits a frozen read", async t => {
  const originalChecks = checks(localTest, source);
  for (const check of originalChecks) check.inputs.push(read);
  originalChecks.find(check => check.stage === "red").redMode = "auto-revert";
  const f = await fixture(t, "AssertionError", { reads: [read], checks: originalChecks,
    initialFiles: { [read]: "module.exports = 1;" } });
  const task = (id = f.taskId) => f.store.read().tasks.find(item => item.id === id);
  const run = async (id, taskId = f.taskId) => {
    const job = await f.run(id, false, "Dev", taskId);
    assert.equal(job.state, "passed", job.error);
    return job.id;
  };
  const commit = (message, ...files) => {
    f.git("add", "--", ...files);
    f.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", message);
  };
  const { requirementId, developerId } = task();
  const round = () => f.call("Lead", "roundAcceptance", { requirementId });
  const diagnose = () => f.call("Lead", "diagnoseTask", { taskId: f.taskId });
  const follow = action => f.call("Lead", action.command, action.args);

  f.put(localTest, "require('node:assert/strict').equal(require('../implementation.cjs'), 'new');");
  const red = await run("red");
  // The local test calls the implementation, which itself consumes the frozen shared file.
  f.put(source, "module.exports = require('./shared.cjs') > 0 ? 'new' : 'old';");
  const oldGreen = await run("green"), oldFull = await run("full");
  deliver(f, f.taskId);
  commit("deliver the original ticket", source, localTest);

  const { tasks: [{ taskId: peerId }] } = f.call("Lead", "dispatchPlan", { requirementId, sources, tickets: [{
    key: "SHARED", developerId, title: "更新共享实现", description: "提高共享版本", risk: "high",
    riskReason: "影响多票", writes: [read, peerTest], reads: [],
    verification: { acceptance: [{ id: "AC1", text: "共享版本升级" }], testWrites: [peerTest], checks: checks(peerTest, read) },
  }] });
  heartbeat(f);
  f.put(peerTest, "require('node:assert/strict').equal(require('../shared.cjs'), 2);");
  await run("red", peerId);
  f.put(read, "module.exports = 2;");
  await run("green", peerId);
  await run("full", peerId);
  deliver(f, peerId);
  commit("deliver the peer ticket", read, peerTest);
  const peer = task(peerId);
  assert.equal(peer.state, "trial");
  const { state, skipped } = round();
  assert.equal(state, "blocked");
  assert.deepEqual(skipped.map(({ taskId, cause }) => [taskId, cause]), [[f.taskId, "evidence-missing"]]);

  const trialRecovery = diagnose();
  assert.equal(trialRecovery.nextAction?.command, "rework", trialRecovery.reason);
  // Previously attempted manual rework leaves the ticket queued with all old receipts invalidated.
  const manual = structuredClone(f.store.read());
  const lead = manual.roles.find(role => role.kind === "controller");
  f.wf.runRecovery(manual, lead, { command: "rework", args: { taskId: f.taskId,
    reason: "在原票重取证据", evidence: ["red", "green", "full"] } }, true);
  assert.equal(manual.tasks.find(item => item.id === f.taskId).state, "queued");
  const queued = f.wf.runRecovery(manual, lead, { command: "diagnoseTask", args: { taskId: f.taskId } }, true);
  assert.equal(queued.recovery.executable, true);
  assert.equal(queued.nextAction.command, "rebindCommittedWork");
  const manualRebind = f.wf.runRecovery(manual, lead, queued.nextAction, true);
  assert.deepEqual(manualRebind.rebind.rerunRed, ["red"]);

  follow(trialRecovery.nextAction);
  const recovery = diagnose();
  assert.equal(recovery.nextAction?.command, "rebindCommittedWork", recovery.reason);
  assert.equal(recovery.recovery.executable, true);
  const args = recovery.nextAction.args;
  assert.deepEqual(args.confirmPaths, [localTest, source]);
  const deliveredDigest = fileSha256(f.root, read);
  assert.deepEqual(Object.entries(args.confirmReadDrift), [[read, deliveredDigest]]);
  const rebind = options => f.call("Lead", "rebindCommittedWork", options);
  const { confirmReadDrift, ...withoutRead } = args;
  assert.throws(() => rebind(withoutRead), /confirmReadDrift/);
  assert.throws(() => rebind({ ...args, confirmReadDrift: { [read]: "0".repeat(64) } }), /confirmReadDrift/);
  // Simulate older records and ambiguous ownership against the same real Git bytes.
  for (const change of [
    (state, original) => { original.verification.checks.find(check => check.stage === "full").requiredArtifacts = [read]; },
    (state, original, owner) => { state.tasks.push({ ...owner, id: "second-delivery" }); },
    (state, original, owner) => { owner.baseline.branch = "different-branch"; },
    (state, original, owner) => { delete owner.reports.at(-1).manifest.files.find(item => item.file === read).sha256; },
  ]) {
    const saved = structuredClone(f.store.read());
    change(saved, saved.tasks.find(item => item.id === f.taskId), saved.tasks.find(item => item.id === peerId));
    assert.throws(() => f.wf.runRecovery(saved, lead, recovery.nextAction, true), /提交触及只读输入/);
  }
  f.put(read, "module.exports = 3;");
  assert.throws(() => rebind(args), /工作树|只读/);
  commit("a third change with no peer delivery", read);
  assert.notEqual(diagnose().nextAction?.command, "rebindCommittedWork");
  // Restore the delivered version in the fixture using another ordinary commit.
  f.put(read, "module.exports = 2;");
  commit("restore the delivered peer version", read);
  assert.throws(() => rebind(args), /expectedHead/);

  const rebound = follow(diagnose().nextAction);
  assert.equal(rebound.state, "applied");
  assert.deepEqual(Object.entries(rebound.rebind.confirmedReadDrift), [[read, deliveredDigest]]);
  const delivery = rebound.rebind.checkInputDrift.find(item => item.path === read).delivery;
  assert.equal(delivery.taskId, peerId);
  assert.equal(delivery.reportId, peer.reports.at(-1).id);
  assert.equal(delivery.sha256, deliveredDigest);
  heartbeat(f);
  assert.equal(task().state, "rework", task().waitReason);
  assert.deepEqual(task().reads, [read]);
  assert.throws(() => f.call("Dev", "report", { taskId: f.taskId, summary: "尝试复用旧回执", dimensions }),
    /仍有效的程序检查/);
  const newRed = await run("red"), green = await run("green"), full = await run("full");
  assert.notEqual(newRed, red);
  assert.notEqual(green, oldGreen);
  assert.notEqual(full, oldFull);
  deliver(f, f.taskId);
  assert.deepEqual(task().reports.at(-1).checks.map(item => item.jobId), [newRed, green, full]);
  assert.deepEqual(task(peerId).reports, peer.reports);
  const checklist = round();
  assert.equal(checklist.state, "ready");
  assert.deepEqual(checklist.steps.map(item => item.taskId), [f.taskId, peerId]);
  const accepted = f.call("ui", "closeRound", { requirementId, reviewId: checklist.reviewId, evidence: "已试用两票行为" });
  assert.deepEqual(accepted.accepted.map(item => item.taskId), [f.taskId, peerId]);
});
