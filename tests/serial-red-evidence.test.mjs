import assert from "node:assert/strict";
import test from "node:test";
import { fileSha256 } from "../src/files.mjs";
import { gitState } from "../src/quality.mjs";
import { selectWakeNotices } from "../src/controller-notices.mjs";
import { fixture, reviewedRisk } from "./helpers/evidence-fixture.mjs";

const writerFile = "implementation.cjs";
const readerFile = "e2e/editor.cjs";
const testFile = "e2e/editor-case.cjs";
const added = "e2e/editor-data.cjs";
const ticketFile = "reader.md";
const ticketText = `# 票 R63-02：编辑器
## 需求与 AC
**AC-1** 显示修改结果
## 依赖与归属
- 写集：\`${readerFile}\`
- 测试：\`${testFile}\`
`;
const heartbeat = f => f.wf.heartbeat(f.roles.map(role => ({ id: role.name, state: "idle", pending: 0, jobs: 0 })));
const commit = (f, ...files) => {
  f.git("add", "--", ...files);
  f.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "deliver fixture changes");
  return gitState(f.root).head;
};
const dimensions = Object.fromEntries(["requirements", "implementation", "system"].map(axis =>
  [axis, { state: "pass", evidence: "行为断言已验证", checkIds: ["full"] }]));

test("summarize admits both readers without a commit and preserves their shared input through isolated red and a disjoint rebind", async t => {
  const f = await fixture(t, "AssertionError", { initialFiles: { [readerFile]: "module.exports = 'old';",
    [added]: "module.exports = 0;\n", [ticketFile]: ticketText } });
  const task = id => f.store.read().tasks.find(item => item.id === id);
  const writer = task(f.taskId);
  const checks = ["red", "green", "full"].map(stage => ({ id: stage, stage, argv: ["node", testFile],
    inputs: [testFile], covers: ["AC-1"], ...(stage === "red" && { redMode: "auto-revert", expectedOutput: "AssertionError" }) }));
  const request = { requirementId: writer.requirementId,
    sources: { spec: "spec.md", tickets: [ticketFile], attempts: "attempts.md" },
    tickets: [{ key: "R63-02", developerId: writer.developerId, title: "编辑器", description: "更改显示",
      risk: "high", riskReason: "独立审查", writes: [readerFile, testFile], reads: [writerFile],
      verification: { testWrites: [testFile], acceptance: [{ id: "AC-1", text: "显示修改结果" }], checks } }] };
  const reader = { developerId: writer.developerId, title: "调查", description: "读取共享文件", risk: "low", readOnly: true, writes: [] };
  const preview = f.call("Lead", "previewPlan", { ...request, tickets: [...request.tickets,
    { ...reader, key: "READ-1", reads: [readerFile, writerFile] }, { ...reader, key: "READ-2", reads: [writerFile] }] });
  assert.equal(preview.state, "valid", JSON.stringify(preview.violations));
  const warnings = preview.warnings.filter(item => item.kind === "shared-read-write");
  assert.deepEqual(warnings.map(item => [item.writer, item.reader, item.paths]), [["R63-02", "READ-1", [readerFile]]]);
  const plan = f.call("Lead", "dispatchPlan", request);
  const id = plan.tasks[0].taskId;
  const analyst = f.call("ui", "addRole", { projectId: writer.projectId, kind: "developer", name: "Analyst" });
  const binding = f.wf.request({ roleId: analyst.id, sessionId: "Analyst", cwd: f.root });
  if (!binding.bound) f.call("ui", "confirmBinding", { requestId: binding.id });
  f.call("ui", "enable", { roleId: analyst.id, enabled: true });
  f.roles.push(f.store.read().roles.find(role => role.id === analyst.id));
  heartbeat(f);
  const observer = f.call("Lead", "dispatch", { ...reader, developerId: analyst.id, requirementId: writer.requirementId, reads: [writerFile] });
  const lead = (command, args = {}) => f.call("Lead", command, { taskId: id, ...args });
  assert.equal(task(id).state, "queued");
  f.put(f.testFile, "require('node:assert/strict').equal(require('../implementation.cjs'), 'new');");
  assert.equal((await f.run("red")).state, "passed");
  f.put(writerFile, "module.exports = 'new';");
  for (const stage of ["green", "full"]) assert.equal((await f.run(stage)).state, "passed");
  const report = f.call("Dev", "report", { taskId: writer.id, summary: "交付共享输入", dimensions });
  heartbeat(f);
  f.call("Review", "inbox");
  f.call("Review", "review", { taskId: writer.id, candidate: report.candidate, verdict: "pass", findings: "已独立核对",
    dimensions, riskAssessment: reviewedRisk });
  assert.equal(task(id).state, "queued");
  const waiting = lead("diagnoseTask");
  assert.deepEqual(waiting.scopeConflict.paths, [writerFile]);
  assert.equal(waiting.nextAction.command, "summarize");
  const beforeHandoff = gitState(f.root);
  const summary = f.call("Lead", "summarize", { taskId: writer.id, instructions: "试用共享行为", decision: { candidate: report.candidate,
    limits: "隔离项目", riskNote: "独立复核通过", acceptance: [{ id: "AC1", evidence: "通过", checkIds: ["full"] }] } });
  assert.equal(task(id).state, "assigned", task(id).waitReason);
  assert.equal(summary.round.pending.find(item => item.taskId === id).state, "assigned");
  assert.deepEqual(summary.round.pending.find(item => item.taskId === id).sharedInputs, [writerFile]);
  const receipt = { file: writerFile, sha256: fileSha256(f.root, writerFile), taskId: writer.id, reportId: task(writer.id).reports.at(-1).id };
  assert.deepEqual(task(id).sharedInputs, [receipt]);
  assert.deepEqual(task(observer.taskId).sharedInputs, [receipt]);
  const base = writer.baseline.head;
  const afterHandoff = gitState(f.root);
  assert.equal(afterHandoff.head, base);
  assert.equal(afterHandoff.index, beforeHandoff.index);
  assert.deepEqual(afterHandoff.shortStatus, beforeHandoff.shortStatus);
  assert.ok(afterHandoff.dirty.includes(writerFile));
  assert.equal(task(id).baseline.head, base);
  assert.equal(task(observer.taskId).state, "assigned");
  f.put(testFile, "if (require('../implementation.cjs') !== 'new') throw Error('wrong shared input');\n" +
    "require('node:assert/strict').equal(require('./editor.cjs'), 'new');");
  const red = await f.run("red", false, "Dev", id);
  assert.equal(red.state, "passed");
  assert.equal(red.receipt.redProofDiagnostics.redObservedImplementation[writerFile], receipt.sha256);
  const head = commit(f, writerFile, f.testFile);
  const diagnosis = lead("diagnoseTask");
  assert.deepEqual(diagnosis.historyAdvance.conflicts, []);
  const state = f.store.read();
  const note = state.notices.find(item => item.taskId === id && item.drift?.to === head);
  assert.equal(note.suppressed, true);
  assert.equal(note.actionable, false);
  assert.deepEqual(selectWakeNotices(state, state.roles.find(role => role.id === note.roleId), [note]).notices, []);
  assert.ok(!state.wakes.some(wake => wake.noticeIds?.includes(note.id)));
  f.call("Dev", "yieldForSchedule", { taskId: id, reason: "核对提交及测试工作树归属" });
  const rebound = lead("rebindCommittedWork", { expectedHead: head, expectedBase: base, confirmPaths: [],
    confirmOwnedDirty: { [testFile]: fileSha256(f.root, testFile) }, reason: "前票仅提交了其余测试" });
  assert.deepEqual(rebound.rerunRed, []);
  assert.equal(rebound.rebind.redBaselineRebound, false);
  assert.equal(rebound.rebind.redBaselineHead, base);
  assert.deepEqual(rebound.rebind.confirmedOwnedDirty, [testFile]);
  heartbeat(f);
  f.put(ticketFile, ticketText.replace("显示修改结果", "在编辑器显示修改结果"));
  assert.notEqual(lead("diagnoseTask").classification, "contract-invalid");
  assert.equal(task(id).ticketSourceReview.by, "lingflow");
  assert.equal((await f.run("red", false, "Dev", id)).id, red.id);
  f.wf.heartbeat(f.roles.map(role => ({ id: role.name, state: role.name === "Dev" ? "running" : "idle", pending: 0, jobs: 0 })));
  const grant = lead("reviseSchedule", { writes: [...task(id).writes, added], reason: "扩充编辑器读取数据的实现" });
  assert.deepEqual(grant.addedWrites, [added]);
  assert.deepEqual(grant.rerunRed, []);
  assert.equal(grant.redBaselineReused, true);
  assert.equal(grant.redBaselineHead, base);
  f.put(added, "module.exports = 1;");
  f.put(readerFile, "module.exports = 'new';");
  assert.equal((await f.run("green", false, "Dev", id)).state, "passed");
  assert.equal((await f.run("full", false, "Dev", id)).state, "passed");
  assert.equal((await f.run("red", false, "Dev", id)).id, red.id);
  assert.equal(f.store.read().checkJobs.filter(job => job.taskId === id && job.check.stage === "red").length, 1);
  for (const edit of [ticketText.replace("AC-1", "AC-2"), ticketText.replace(readerFile, added)]) {
    f.put(ticketFile, edit);
    assert.equal(lead("diagnoseTask").classification, "contract-invalid");
  }
});

test("a dirty addition needs ownership and a new red, and a committed overlap routes the grant to rebind first", async t => {
  const f = await fixture(t, "AssertionError", { initialFiles: { [added]: "original" },
    externalDirty: { [added]: "already changed at admission" } });
  const args = { taskId: f.taskId, reason: "核对新增文件" };
  const lead = (command, extra) => f.call("Lead", command, { ...args, ...extra });
  f.put(f.testFile, "require('node:assert/strict').equal(require('../implementation.cjs'), 'new');");
  const red = await f.run("red");
  assert.equal(red.state, "passed");
  f.call("Dev", "yieldForSchedule", args);
  const writes = [...f.store.read().tasks[0].writes, added];
  f.put(added, "changed");
  assert.throws(() => lead("reviseSchedule", { writes }), /归属/);
  const grant = lead("reviseSchedule", { writes, ownedDirty: [added] });
  assert.deepEqual(grant.addedWrites, [added]);
  assert.deepEqual(grant.rerunRed, ["red"]);
  assert.equal(grant.invalidatedBy, "scope-overlap");
  assert.equal(grant.invalidatedChecks.find(job => job.jobId === red.id).invalidatedBy, "scope-overlap");
  heartbeat(f);
  f.call("Dev", "yieldForSchedule", args);
  f.put(writerFile, "module.exports = 'new';");
  commit(f, writerFile);
  const next = lead("reviseSchedule", { writes: [...writes, "extra.cjs"] });
  assert.equal(next.state, "rebind-required");
  assert.equal(next.nextAction.command, "rebindCommittedWork");
  assert.deepEqual(next.nextAction.args.confirmPaths, [writerFile]);
  assert.ok(!f.store.read().tasks[0].writes.includes("extra.cjs"));
});

test("a changed test or a missing historical observation explains exactly which red must rerun", async t => {
  const extra = "e2e/other-data.cjs";
  const f = await fixture(t, "AssertionError", { initialFiles: { [added]: "unchanged", [extra]: "also unchanged" } });
  const fail = "require('node:assert/strict').equal(require('../implementation.cjs'), 'new');";
  f.put(f.testFile, fail);
  const first = await f.run("red");
  assert.equal(first.state, "passed");
  const grant = file => f.call("Lead", "reviseSchedule", { taskId: f.taskId, reason: "核实新增写入授权",
    writes: [...f.store.read().tasks[0].writes, file] });
  const running = () => f.wf.heartbeat(f.roles.map(role => ({
    id: role.name, state: role.name === "Dev" ? "running" : "idle", pending: 0, jobs: 0 })));
  running();
  f.put(f.testFile, fail + "\n// changed assertion source");
  const changed = grant(added);
  assert.deepEqual(changed.rerunRed, ["red"]);
  assert.equal(changed.invalidatedBy, "test-change");
  assert.equal(changed.invalidatedChecks[0].jobId, first.id);
  const second = await f.run("red");
  assert.equal(second.state, "passed");
  assert.notEqual(second.id, first.id);
  f.store.change(state => { delete state.checkJobs.find(job => job.id === second.id).worktreeObservation; });
  running();
  const legacy = grant(extra);
  assert.deepEqual(legacy.rerunRed, ["red"]);
  assert.equal(legacy.invalidatedBy, "red-baseline-behind");
  assert.equal(legacy.invalidatedChecks[0].jobId, second.id);
});
