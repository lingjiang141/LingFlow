import assert from "node:assert/strict";
import test from "node:test";
import { fixture, reviewedDimensions } from "./helpers/evidence-fixture.mjs";
import { fileSha256 } from "../src/files.mjs";

const api = "api.cjs", other = "other.cjs", testFile = "e2e/api.cjs";
const checks = ["red", "green", "full", "independent"].map(stage => ({ id: stage, stage,
  argv: stage === "independent" ? ["node", "-e", "require('node:assert/strict').equal(require('./api.cjs'), 2)"] :
    ["node", testFile],
  inputs: stage === "independent" ? [api] : [api, testFile], covers: ["AC1"],
  ...(stage === "red" && { expectedOutput: "AssertionError" }) }));
const dimensions = Object.fromEntries(["requirements", "implementation", "system"].map(axis =>
  [axis, { state: "pass", evidence: "验证新增字段", checkIds: ["full"] }]));

async function setup(t, { mode = true, readChecks = false } = {}) {
  const readerChecks = ["old", "affected"].flatMap(name => ["red", "green"].map(stage => ({
    id: name + stage, stage, argv: ["node", "e2e/new-case.cjs", name], covers: ["AC1"],
    inputs: ["implementation.cjs", "e2e/new-case.cjs", name === "affected" ? api : other],
    ...(stage === "red" && { expectedOutput: "AssertionError" }),
  })));
  const f = await fixture(t, "AssertionError", { initialFiles: { [api]: "module.exports=1;", [other]: "module.exports=true;" },
    ...(readChecks ? { checks: [...readerChecks, { ...readerChecks[0], id: "full", stage: "full" }] } : { reads: [api, other] }) });
  if (mode) f.store.change(state => {
    state.requirements[0].testMode = true;
    state.tasks[0].testMode = true;
  });
  const task = (id = f.taskId) => f.store.read().tasks.find(item => item.id === id);
  const reader = task();
  const plan = { requirementId: reader.requirementId,
    sources: { spec: "spec.md", tickets: "tickets.md", attempts: "attempts.md" }, tickets: [{
      key: "R38-09", developerId: reader.developerId, title: "字段补票", description: "补齐接口返回值", risk: "medium",
      writes: [api, testFile], verification: { testWrites: [testFile], checks, acceptance: [{ id: "AC1", text: "返回2" }] },
    }] };
  const heartbeat = (jobs = 0) => f.wf.heartbeat(f.roles.map(role =>
    ({ id: role.name, state: "idle", pending: 0, jobs: role.kind === "developer" ? jobs : 0 })));
  const dispatch = () => {
    heartbeat();
    f.call("Dev", "yieldForSchedule", { taskId: f.taskId, reason: "等接口补齐" });
    const { tasks: [{ taskId: forTaskId }] } = f.call("Lead", "dispatchPlan", plan);
    assert.equal(task(forTaskId).state, "queued");
    assert.equal(task(forTaskId).scopeConflict.kind, "write/read");
    return { taskId: f.taskId, forTaskId, reason: "补票先补接口，原票继续停写" };
  };
  return { ...f, task, plan, heartbeat, dispatch };
}

test("only a named supplemental ticket gets access, then proof rebinds the paused reader and invalidates affected checks", async t => {
  const f = await setup(t, { readChecks: true });
  f.put(f.testFile, "require('node:assert/strict').equal(require('../implementation.cjs'), 'new');");
  const red = await f.run("oldred"), affected = await f.run("affectedred");
  assert.equal(red.state, "passed", red.error);
  assert.equal(affected.state, "passed", affected.error);
  const args = f.dispatch();
  const { taskId, forTaskId } = args;
  const before = f.task();
  const next = f.call("Lead", "diagnoseTask", { taskId: forTaskId }).nextAction;
  assert.equal(next.command, "suspendReads");
  assert.equal(next.args.taskId, taskId);
  assert.equal(next.args.forTaskId, forTaskId);
  const grant = f.call("Lead", "suspendReads", args, "let-api-go-first");
  assert.deepEqual(grant.paths, [api]);
  assert.deepEqual(f.call("Lead", "suspendReads", args, "let-api-go-first"), grant);
  assert.equal(f.task(forTaskId).state, "assigned", f.task(forTaskId).waitReason);
  assert.equal(f.task().state, "paused");
  assert.equal(f.call("Lead", "diagnoseTask", { taskId }).classification, "reads-suspended");
  assert.throws(() => f.call("Lead", "resumeTask", { taskId, reason: "试图提前恢复" }), /让出/);
  assert.throws(() => f.call("Lead", "suspendReads", { ...args, cancel: true }), /收口/);
  const writer = f.task(forTaskId);
  const conflict = modifier => f.wf.scopeConflict(f.store.read(), { ...writer, ...modifier }, f.task());
  assert.equal(conflict({}), undefined);
  assert.equal(conflict({ id: "third" }).kind, "write/read");
  assert.equal(conflict({ writes: [other] }).kind, "write/read");
  assert.equal(conflict({ writes: [...writer.writes, ...before.writes] }).kind, "write/write");
  assert.equal(conflict({ reads: before.writes }).kind, "read/write");
  const run = (id, actor = "Dev") => f.run(id, false, actor, forTaskId);
  f.put(testFile, "require('node:assert/strict').equal(require('../api.cjs'), 2);");
  const failure = await run("red");
  assert.equal(failure.state, "passed", failure.error);
  f.put(api, "module.exports=2;");
  for (const stage of ["green", "full"]) {
    const job = await run(stage);
    assert.equal(job.state, "passed", job.error);
  }
  const report = f.call("Dev", "report", { taskId: forTaskId, summary: "补字段", dimensions });
  assert.equal((await run("independent", "Lead")).state, "passed");
  f.heartbeat(1);
  f.call("Lead", "summarize", { taskId: forTaskId, instructions: "试用接口", decision: {
    candidate: report.candidate, limits: "隔离测试", dimensions: reviewedDimensions("independent"),
    acceptance: [{ id: "AC1", evidence: "已核对", checkIds: ["independent"] }],
  } });
  assert.equal(f.task(forTaskId).state, "trial");
  assert.equal(f.task().state, "paused");
  f.put(api, "module.exports=3;");
  f.heartbeat();
  assert.equal(f.task().state, "paused");
  assert.equal(f.task().sharedInputs, undefined);
  assert.deepEqual(f.task().baseline, before.baseline);
  assert.equal(f.call("Lead", "diagnoseTask", { taskId }).nextAction.args.retry, true);
  f.put(api, "module.exports=2;");
  f.call("Lead", "suspendReads", { ...args, retry: true });
  assert.equal(f.task().state, "queued", f.task().readSuspension?.error);
  assert.deepEqual(f.task().retainedWrites, before.writes);
  assert.equal(conflict({ id: "third" }).kind, "write/read");
  f.heartbeat();
  assert.equal(f.task().state, "assigned", f.task().waitReason);
  assert.equal(f.task().readSuspension, undefined);
  for (const key of ["reads", "writes", "resources", "dependencies", "verification"]) assert.deepEqual(f.task()[key], before[key]);
  assert.deepEqual(f.task().sharedInputs, [{ taskId: forTaskId, file: api, reportId: f.task(forTaskId).reports.at(-1).id,
    sha256: fileSha256(f.root, api) }]);
  const job = id => f.store.read().checkJobs.find(item => item.id === id);
  assert.equal(job(affected.id).invalidatedBy, "read-drift");
  assert.ok(!job(red.id).invalidated);
  assert.deepEqual(f.task().scheduleHistory.at(-1).changed, [api]);
  assert.equal((await f.run("oldred")).id, red.id);
  const fresh = await f.run("affectedred");
  assert.equal(fresh.state, "passed", fresh.error);
  assert.notEqual(fresh.id, affected.id);
});

test("suspension requires an idle owner, a single round and a safe dependency graph, and cancels before work starts", async t => {
  const f = await setup(t);
  const args = f.dispatch(), { taskId, forTaskId } = args;
  const apply = extra => f.call("Lead", "suspendReads", { ...args, ...extra });
  for (const actor of ["ui", "Dev", "Review"])
    assert.throws(() => f.call(actor, "suspendReads", args), /主控/);
  assert.throws(() => apply({ paths: [api] }), /只可/);
  const edit = fn => f.store.change(state => fn(state, state.tasks.find(task => task.id === forTaskId),
    state.tasks.find(task => task.id === taskId)));
  edit((state, writer) => { writer.requirementId = "other"; });
  assert.throws(() => apply(), /同一测试模式/);
  edit((state, writer, reader) => { writer.requirementId = reader.requirementId; writer.dependencies = [reader.id]; });
  assert.throws(() => apply(), /循环/);
  edit((state, writer, reader) => { writer.dependencies = []; writer.resources = reader.resources = ["db"]; });
  assert.throws(() => apply(), /资源/);
  edit((state, writer, reader) => { writer.resources = []; state.checkJobs.push({ id: "pending", taskId, state: "uncertain" }); });
  assert.throws(() => apply(), /在途检查/);
  edit(state => { state.checkJobs.pop(); });
  f.heartbeat(1);
  assert.throws(() => apply(), /宿主作业/);
  f.heartbeat();
  edit((state, writer) => { writer.dependencies = ["waiting"]; state.tasks.push({ ...writer, id: "waiting", ticketKey: "WAIT",
    state: "queued", dependencies: [], scopeConflict: null, writes: [other] }); });
  assert.equal(apply().state, "suspended");
  assert.equal(f.task(forTaskId).state, "queued");
  assert.equal(f.call("Lead", "diagnoseTask", { taskId }).cancelAction.args.cancel, true);
  assert.throws(() => f.call("Lead", "insertSchedule", { taskId: forTaskId,
    after: [{ taskId }], reason: "新增反向依赖" }), /循环/);
  assert.equal(apply({ cancel: true }).state, "cancelled");
  assert.equal(f.task().readSuspension, undefined);
  assert.equal(f.task().state, "paused");
  assert.deepEqual(f.task().reads, [api, other]);
  assert.ok(f.task().scheduleHistory.at(-1).cancelledReadSuspension);
});

test("standard rounds keep the original paused read lock", async t => {
  const f = await setup(t, { mode: false });
  const args = f.dispatch();
  assert.throws(() => f.call("Lead", "suspendReads", args), /测试模式/);
  assert.equal(f.task(args.forTaskId).state, "queued");
  assert.notEqual(f.task(args.forTaskId).scopeConflict.nextAction.command, "suspendReads");
});
