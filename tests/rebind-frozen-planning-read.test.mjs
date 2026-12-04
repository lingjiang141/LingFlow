import assert from "node:assert/strict";
import test from "node:test";
import { fixture, versionedSpec } from "./helpers/evidence-fixture.mjs";

test("rebind distinguishes an unchanged admitted planning read from new or modified dirty inputs", async t => {
  const f = await fixture(t, "AssertionError", { initialFiles: { ".gitignore": "*.plan.md\n" } });
  const original = f.store.read().tasks.find(task => task.id === f.taskId);
  f.call("Dev", "yieldForSchedule", { taskId: original.id, reason: "切换测试票" });
  f.call("Lead", "releaseSchedule", { taskId: original.id, reason: "保留原票记录" });
  f.wf.execution = { projects: { [original.projectId]: { planningSourcesAuditOnly: false } } };
  const spec = "approved.plan.md", ticket = "frozen-ticket.md";
  const contents = versionedSpec("此规格在准入前已写入工作树");
  f.put(spec, contents);
  f.put(ticket, "验收 AC1");
  const verification = structuredClone(original.verification);
  for (const check of verification.checks) if (!check.expectedOutput) delete check.expectedOutput;
  const { tasks: [{ taskId }] } = f.call("Lead", "dispatchPlan", { requirementId: original.requirementId,
    sources: { spec, tickets: ticket, attempts: "attempts.md" }, tickets: [{ key: "FROZEN-READ",
      developerId: original.developerId, title: "按冻结规格验证", description: "核对原基线",
      risk: "high", riskReason: "冻结范围", writes: original.writes, reads: [spec], verification }] });
  f.call("Dev", "yieldForSchedule", { taskId, reason: "停写以核对提交" });
  const task = () => f.store.read().tasks.find(item => item.id === taskId);
  assert.deepEqual(task().reads, [spec]);
  assert.equal(new Map(task().baseline.other).get(spec), task().sources.spec.digest);
  f.put("implementation.cjs", "module.exports = 'new';");
  f.git("add", "--", ticket, "implementation.cjs");
  f.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "record ticket and work");
  const diagnosis = f.call("Lead", "diagnoseTask", { taskId });
  assert.equal(diagnosis.nextAction?.command, "rebindCommittedWork", diagnosis.reason);
  assert.ok(diagnosis.nextAction.args.confirmRecordedBaseline[ticket]);
  const { args } = diagnosis.nextAction;
  for (const digest of [null, "0".repeat(64)]) {
    const state = f.store.read();
    const saved = state.tasks.find(item => item.id === taskId);
    saved.baseline.other = digest ? [[spec, digest]] : [];
    assert.throws(() => f.wf.runRecovery(state, state.roles.find(role => role.kind === "controller"),
      diagnosis.nextAction, true), /冻结路径工作树仍有残留/);
  }
  f.put(spec, contents + "\n新增一行\n");
  assert.throws(() => f.call("Lead", "rebindCommittedWork", args), /冻结路径工作树仍有残留/);
  f.put(spec, contents);
  const result = f.call("Lead", "rebindCommittedWork", args);
  assert.equal(result.state, "applied");
  assert.deepEqual(result.rebind.unchangedPlanningSources, { [spec]: task().sources.spec.digest });
  assert.deepEqual(task().reads, [spec]);
});
