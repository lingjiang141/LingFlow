import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "./helpers/evidence-fixture.mjs";
import { checkPaths, validCheck } from "../src/check-receipts.mjs";

const readTask = (f, taskId = f.taskId) => f.store.read().tasks.find(task => task.id === taskId);
const beat = (f, devState) => f.wf.heartbeat(f.roles.map(role => ({
  id: role.name, state: role.name === "Dev" ? devState : "idle", pending: 0, jobs: 0,
})));
const revise = (f, taskId, args) => f.call("Lead", "reviseSchedule", { taskId, reason: "已核对原范围与新增文件", ...args });
const added = "historical-export.test.ts";
const fail = "require('node:assert/strict').equal(require('../implementation.cjs'), 'new');";

test("running permission-only expansion preserves the original failure on a multi-file ticket", async t => {
  const f = await fixture(t, "AssertionError", { initialFiles: { [added]: "test('old export', () => {});" } });
  const original = readTask(f);
  f.call("Dev", "yieldForSchedule", { taskId: f.taskId, reason: "停止占用测试文件" });
  f.call("Lead", "releaseSchedule", { taskId: f.taskId, reason: "登记测试后继票" });
  f.put("export-ticket.md", "# 票 R8-03：导出\n\nAC1: adjust export\n");
  f.put("other-ticket.md", "# 票 R8-04：后续\n\nAC1: future work\n");
  const verification = structuredClone(original.verification);
  for (const check of verification.checks) if (!check.expectedOutput) delete check.expectedOutput;
  const plan = f.call("Lead", "dispatchPlan", { requirementId: original.requirementId,
    sources: { spec: "spec.md", tickets: ["export-ticket.md", "other-ticket.md"], attempts: "attempts.md" },
    tickets: [{ key: "R8-03", title: "导出", description: "调整导出", risk: "high", riskReason: "修改权限", writes: original.writes,
      reads: [], developerId: original.developerId, verification }] });
  const taskId = plan.tasks[0].taskId;
  assert.ok(f.store.read().plans.find(item => item.id === readTask(f, taskId).planId).documents["ticket:0"]);
  f.put(f.testFile, fail);
  const red = await f.run("red", false, "Dev", taskId);
  assert.equal(red.state, "passed");
  beat(f, "running");
  const before = readTask(f, taskId);
  const updated = revise(f, taskId, { writes: [...before.writes, added] });
  assert.equal(updated.state, "applied");
  assert.equal(updated.redBaselineRealigned, true);
  assert.deepEqual(updated.rerunRed, []);
  assert.deepEqual(updated.retainedChecks, [{ checkId: "red", jobId: red.id }]);
  assert.equal(updated.invalidatedChecks, undefined);
  assert.equal(f.call("Dev", "check", { taskId, checkId: "red" }).jobId, red.id);
  const event = f.store.db.prepare("SELECT data FROM events WHERE kind='schedule.writes-widened'").get();
  assert.deepEqual(JSON.parse(event.data).added, [added]);
  const after = readTask(f, taskId);
  assert.deepEqual(after.sources, before.sources);
  assert.deepEqual(after.verification, before.verification);
  assert.equal(after.state, before.state);
  assert.equal(after.assignee, before.assignee);
  assert.throws(() => revise(f, taskId, { writes: before.writes }), /成员存在进行中的回合/);
  assert.throws(() => revise(f, taskId, { writes: [...before.writes, "other-ticket.md"] }), /成员存在进行中的回合/);
});

test("a clean grant retains real receipts, then changes rerun only the checks that consume them", async t => {
  const extra = "unrelated.cjs";
  const shared = "shared-config.cjs";
  const f = await fixture(t, "AssertionError", { initialFiles: { [extra]: "module.exports=1;", [shared]: "module.exports={};" } });
  f.store.change(s => { s.tasks[0].reads = [shared]; });
  f.put(f.testFile, fail);
  const red = await f.run("red");
  f.put("implementation.cjs", "module.exports='new';");
  const green = await f.run("green");
  const full = await f.run("full");
  assert.ok([red, green, full].every(job => job.state === "passed"));
  // Old receipts lack an observation of out-of-scope tracked files. Keep their original proof requirements.
  f.store.change(s => s.checkJobs.push({ ...s.checkJobs.find(j => j.id === full.id),
    id: "legacy-full", inputScopeVersion: undefined, worktreeObservation: undefined }));
  const originalHead = readTask(f).baseline.head;
  f.put("other-ticket.txt", "disjoint delivery");
  f.git("add", "--", "other-ticket.txt");
  f.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "other ticket");
  beat(f, "running");
  const grant = revise(f, f.taskId, { writes: [...readTask(f).writes, extra] });
  assert.notEqual(readTask(f).baseline.head, originalHead);
  assert.deepEqual(grant.retainedChecks.map(row => row.jobId), [red.id, green.id, full.id]);
  assert.deepEqual(grant.invalidatedChecks.map(row => row.jobId), ["legacy-full"]);
  assert.equal((await f.run("full")).id, full.id);
  assert.equal(f.store.read().checkJobs.find(j => j.id === full.id).input, full.input);
  f.put(extra, "module.exports=2;");
  assert.equal((await f.run("red")).id, red.id);
  assert.equal((await f.run("green")).id, green.id);
  const newFull = await f.run("full");
  assert.equal(newFull.state, "passed");
  assert.notEqual(newFull.id, full.id);
  const ticket = readTask(f);
  const local = ticket.verification.checks.find(check => check.stage === "green");
  assert.deepEqual(new Set(checkPaths(ticket, local)), new Set([shared, f.testFile, "implementation.cjs"]));
  assert.ok(checkPaths(ticket, { ...local, argv: ["npm", "test"] }).includes(extra));
  assert.ok(checkPaths(ticket, { ...local, inputs: [f.testFile] }).includes(extra));
  assert.ok(checkPaths(ticket, { ...local, preSteps: [{ argv: ["npm", "run", "build"] }] }).includes(extra));
  f.put(shared, "module.exports={changed:true};");
  const state = f.store.read();
  assert.equal(validCheck(state, ticket, local), undefined);
  assert.equal(validCheck(state, ticket, newFull.check), undefined);
  f.put(shared, "module.exports={};");
  f.put("implementation.cjs", "module.exports='new'; // observed by green");
  const newGreen = await f.run("green", true);
  assert.equal(newGreen.state, "passed");
  assert.notEqual(newGreen.id, green.id);
  f.put(f.testFile, fail + "\n// different test bytes");
  assert.throws(() => f.call("Dev", "check", { taskId: f.taskId, checkId: "green" }), /预期失败检查/);
});

test("fresh idle evidence permits a scheduling edit without a persisted silence flag", async t => {
  const f = await fixture(t);
  beat(f, "idle");
  f.store.change(s => { delete s.tasks[0].ownerState; });
  const updated = revise(f, f.taskId, { after: [] });
  assert.equal(updated.state, "stored");
  assert.equal(updated.previousOwnerState, "silent");
});

test("explicitly adding an already covered test keeps an identical red snapshot and receipt", async t => {
  const f = await fixture(t, "AssertionError", { existingTest: fail });
  f.call("Dev", "yieldForSchedule", { taskId: f.taskId, reason: "确认目录范围后恢复" });
  revise(f, f.taskId, { writes: ["implementation.cjs", "e2e"] });
  beat(f, "idle");
  const red = await f.run("red");
  assert.equal(red.state, "passed");
  const before = readTask(f);
  beat(f, "running");
  const updated = revise(f, f.taskId, { writes: [...before.writes, f.testFile] });
  assert.equal(updated.state, "stored");
  assert.equal(updated.redBaselineRealigned, undefined);
  assert.equal(updated.rerunRed, undefined);
  assert.equal(updated.invalidatedChecks, undefined);
  assert.equal(readTask(f).redBaseline.sources, before.redBaseline.sources);
  assert.ok(!f.store.read().checkJobs.find(job => job.id === red.id).invalidated);
});
