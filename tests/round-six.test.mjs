import { reviewedDimensions, reviewedRisk, versionedSpec } from "./helpers/evidence-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fixture } from "./helpers/evidence-fixture.mjs";
import { ownerStatus, recoveryHint } from "../src/owner-status.mjs";

const dimensions = Object.fromEntries(["requirements", "implementation", "system"]
  .map(axis => [axis, { state: "pass", evidence: "实际核对", checkIds: ["full"] }]));
const taskOf = f => f.store.read().tasks[0];

test("new projects audit planning sources without blocking independent code review", async t => {
  const f = await fixture(t, "AssertionError", { initialFiles: { "data.txt": "original actual check input" } });
  const original = taskOf(f);
  f.store.change(state => { state.tasks = []; });
  mkdirSync(path.join(f.root, ".scratch/assessment"), { recursive: true });
  const sources = { spec: ".scratch/assessment/spec.md", attempts: ".scratch/assessment/planned-attempts.md", tickets: "tickets.md" };
  f.put(sources.spec, versionedSpec("Original planning"));
  f.put(sources.attempts, "original ordering");
  f.git("add", "--", sources.spec, sources.attempts);
  f.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "planning sources");

  const checks = ["red", "green", "full"].map(stage => ({ id: stage, stage, argv: ["node", f.testFile],
    inputs: [f.testFile, "implementation.cjs", "data.txt"], covers: ["AC1"],
    ...(stage === "red" && { expectedOutput: "AssertionError" }) }));
  const ticket = { key: "NEW-PLAN", developerId: original.developerId, writes: original.writes, risk: "high",
    title: "New behavior", description: "Implement the frozen AC", riskReason: "critical behavior",
    reads: ["data.txt", sources.spec, sources.attempts], verification: { ...original.verification, checks } };
  const plan = entry => ({ requirementId: original.requirementId, sources, tickets: [entry] });
  const preview = (entry = ticket) => f.call("Lead", "previewPlan", plan(entry));
  assert.equal(f.store.read().projects[0].planningSourcesAuditOnly, true);
  f.wf.execution = { projects: { [original.projectId]: { planningSourcesAuditOnly: false } } };
  assert.deepEqual(preview().tickets[0].reads, [...ticket.reads].sort());
  f.wf.execution = {};
  const proposed = preview();
  assert.deepEqual(proposed.tickets[0].reads, ["data.txt"]);
  assert.deepEqual(proposed.tickets[0].contextReads, [sources.attempts, sources.spec]);
  assert.ok(proposed.warnings.some(warning => warning.kind === "planning-reads-moved-to-context"));
  assert.equal(preview({ ...ticket, reads: [".scratch/assessment"] }).violations[0].path, "tickets[NEW-PLAN].reads");
  const withDeclaredInput = preview({ ...ticket, verification: { ...ticket.verification,
    checks: checks.map(check => ({ ...check, inputs: [...check.inputs, sources.spec] })) } });
  assert.ok(withDeclaredInput.tickets[0].reads.includes(sources.spec));
  assert.ok(withDeclaredInput.tickets[0].verification.checks.every(check => check.inputs.includes(sources.spec)));

  f.store.change(state => { delete state.projects[0].planningSourcesAuditOnly; });
  assert.deepEqual(preview().tickets[0].reads, [...ticket.reads].sort());
  f.wf.execution = { projects: { [original.projectId]: { planningSourcesAuditOnly: true } } };
  assert.deepEqual(preview().tickets[0].reads, proposed.tickets[0].reads);
  f.wf.execution = {};
  f.store.change(state => { state.projects[0].planningSourcesAuditOnly = true; });

  const { tasks: [{ taskId }] } = f.call("Lead", "dispatchPlan", plan(ticket));
  assert.deepEqual(taskOf(f).reads, proposed.tickets[0].reads);
  assert.deepEqual(taskOf(f).contextReads, proposed.tickets[0].contextReads);
  f.put(f.testFile, "require('node:assert/strict').equal(require('../implementation.cjs'),'new');");
  assert.equal((await f.run("red", false, "Dev", taskId)).state, "passed");
  f.put("implementation.cjs", "module.exports='new';");
  for (const stage of ["green", "full"]) {
    const job = await f.run(stage, false, "Dev", taskId);
    assert.equal(job.state, "passed");
    assert.ok(job.files.includes("data.txt"));
    assert.ok(!job.files.some(file => proposed.tickets[0].contextReads.includes(file)));
  }

  const args = { taskId, dimensions };
  const { candidate } = f.call("Dev", "report", { ...args, summary: "实现和验证完成" });
  f.put(sources.spec, versionedSpec("Revised planning").replace("v1", "v2"));
  f.put(sources.attempts, "updated ordering");
  f.git("add", "--", sources.spec);
  const finding = f.call("Lead", "diagnoseTask", { taskId });
  assert.deepEqual(finding.specVersion, { dispatched: "v1", current: "v2" });
  assert.deepEqual(finding.sourceNotes.map(note => note.file).sort(), [sources.attempts, sources.spec]);
  f.wf.heartbeat(f.roles.map(role => ({ id: role.name, state: "idle", pending: 0, jobs: 0 })));
  const review = { ...args, candidate, verdict: "pass", findings: "核对冻结候选与真实检查", riskAssessment: reviewedRisk };

  f.put(sources.tickets, "modified frozen ticket");
  assert.throws(() => f.call("Review", "review", review), /冻结票面已变化/);
  f.put(sources.tickets, "approved");
  f.put("data.txt", "changed actual check input");
  assert.throws(() => f.call("Review", "review", review), /data\.txt|候选输入已变化/);
  f.put("data.txt", "original actual check input");
  assert.equal(f.call("Review", "review", review).state, "stored");
  assert.equal(taskOf(f).candidate, candidate);
});

test("A: state-inapplicable recovery returns concrete commands", async t => {
  const f = await fixture(t);
  const s = f.store.read();
  for (const [state, command] of [["trial", "accept"], ["ready", "summarize"], ["queued", "diagnoseTask"], ["reviewing", "diagnoseTask"]]) {
    const task = { ...s.tasks[0], state };
    if (state !== "reviewing") assert.equal(ownerStatus(s, task).blockers[0].code, "state-not-applicable");
    assert.match(recoveryHint(s, task), new RegExp(command));
    assert.doesNotMatch(recoveryHint(s, task), /：。$/);
  }
});

test("B: ready and trial reconcile the exact live ticket while the original candidate and acceptance stay frozen", async t => {
  const f = await fixture(t, "AssertionError", {risk:"medium"});
  f.put(f.testFile, "require('node:assert/strict').equal(require('../implementation.cjs'),'new');");
  assert.equal((await f.run("red")).state, "passed");
  f.put("implementation.cjs", "module.exports='new';");
  for (const check of ["green", "full"]) assert.equal((await f.run(check)).state, "passed");
  const report = f.call("Dev", "report", {taskId:f.taskId,summary:"原创交付",dimensions});
  await f.run("independent", false, "Lead");
  const frozen = taskOf(f);
  const diagnose = () => f.call("Lead", "diagnoseTask", {taskId:f.taskId});
  const review = args => f.call("Lead", "reviseSchedule", args);
  const assertReviewed = state => {
    const finding = diagnose();
    assert.equal(finding.classification, "contract-invalid");
    assert.equal(finding.nextAction.command, "reviseSchedule");
    assert.equal(finding.nextAction.args.refreshSourceDigest, true);
    const receipt = review(finding.nextAction.args);
    assert.equal(receipt.state, "applied");
    assert.equal(receipt.taskState, state);
    assert.equal(receipt.frozenContractPreserved, true);
    return finding;
  };
  f.put("tickets.md", "AC1: 用户提出不同的后续验收文本");
  assertReviewed("ready");
  f.call("Lead", "summarize", {taskId:f.taskId,instructions:"核对原要求",decision:{candidate:report.candidate,
    acceptance:[{id:"AC1",evidence:"核对派发时的条款",checkIds:["full"]}],limits:"仅覆盖派发口径", dimensions: reviewedDimensions("full")}});
  f.put("tickets.md", "AC1: 后续版本提案");
  const stale = diagnose().nextAction.args;
  f.put("tickets.md", "AC1: 后续版本提案继续修订");
  assert.throws(() => review(stale), /diagnoseTask/);
  const finding = assertReviewed("trial");
  assert.throws(() => review({...finding.nextAction.args,writes:["unexpected.txt"]}), error => {
    assert.equal(error.nextAction.command, "rework");
    assert.match(error.message, /dispatchPlan/);
    return true;
  });
  assert.throws(() => review({taskId:f.taskId,reason:"改变已验证输入",reads:["outside.txt"]}), /reads 会改变|rework/);
  assert.equal(review({taskId:f.taskId,reason:"重申同一读集",reads:frozen.reads,after:[]}).state, "applied");
  const trial = taskOf(f);
  for (const field of ["verification","sources","writes","resources","candidate","baseline"])
    assert.deepEqual(trial[field], frozen[field], field);
  f.put("tickets.md", "再次手改票面");
  assert.throws(() => f.call("ui", "accept", {taskId:f.taskId,evidence:"试用"}), /冻结票面已变化/);
  assertReviewed("trial");
  assert.equal(f.call("ui", "accept", {taskId:f.taskId,evidence:"原候选已试用"}).state, "accepted");
});

test("unsupported verification writes never change the frozen schedule version", async t => {
  const f = await fixture(t);
  f.call("Dev", "yieldForSchedule", {taskId:f.taskId,reason:"停写"});
  const before = taskOf(f);
  const receipt = f.call("Lead", "reviseSchedule", {taskId:f.taskId,reason:"申请预算",verification:{checks:[]}});
  assert.equal(receipt.error, "unsupported");
  assert.equal(receipt.nextAction.args.allowCheckRevision, true);
  assert.deepEqual(taskOf(f), before);
});
