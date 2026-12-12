import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { browserCheckArgv } from "../src/verification-policy.mjs";
import { fixture } from "./helpers/evidence-fixture.mjs";

function draft(key, { regression, path = "followup.cjs" } = {}) {
  const testFile = `e2e/${path}`;
  const checks = ["red", "green", "full"].map(stage => ({ id: stage, stage, argv: ["node", testFile],
    inputs: [path, testFile], covers: ["AC-1"], ...(stage === "red" && { expectedOutput: "AssertionError" }) }));
  if (regression) checks.push(regression);
  return [
    `# 票 ${key}：添加验证结果`, "", "## 需求与 AC", "**AC-1** 提供可观察的新结果。", "",
    "## riskAssessment", "等级：high", "风险理由：修改业务规则。", "",
    "```lingflow-contract", JSON.stringify({ ticket: key, requiredWrites: [path], requiredTestWrites: [testFile], requiredAcceptance: ["AC-1"] }), "```", "",
    "```lingflow-checks", JSON.stringify({ ticket: key, checks }), "```", "",
  ].join("\n");
}

test("a new or mid-flight ticket is validated before filesystem changes and can then be registered and dispatched", async t => {
  const f = await fixture(t);
  const requirementId = f.store.read().requirements[0].id;
  const file = ".lingflow/planning/issues/extra.md";
  const rootFile = join(f.root, file);
  const key = "MORE-01";
  const regressionFile = "e2e/regression.spec.ts";
  const regression = { id: "regression", stage: "regression", argv: [...browserCheckArgv({ file: regressionFile, title: key }).slice(0, 4), "--grep", key],
    inputs: [regressionFile], covers: ["AC-1"] };
  const schema = f.call("Lead", "schema", { command: "saveTicket" });
  assert.match(schema.rules.regression, /covers=\[\]/);
  const bad = f.call("Lead", "saveTicket", { requirementId, file, markdown: draft(key, { regression }) });
  assert.equal(bad.state, "invalid");
  assert.ok(bad.violations.some(issue => issue.path.endsWith(".covers") && issue.repair.value.length === 0));
  assert.ok(bad.violations.some(issue => issue.message.includes("整文件路径")));
  assert.equal(existsSync(rootFile), false);
  assert.equal(existsSync(join(f.root, ".lingflow")), false);

  const markdown = draft(key);
  const args = { requirementId, file, markdown };
  assert.throws(() => f.call("Dev", "saveTicket", args), /本项目主控/);
  const saved = f.call("Lead", "saveTicket", args, "save-approved-draft");
  assert.equal(saved.state, "saved");
  assert.equal(readFileSync(rootFile, "utf8"), markdown);
  assert.deepEqual(f.call("Lead", "saveTicket", args, "save-approved-draft"), saved);
  assert.throws(() => f.call("Lead", "saveTicket", { ...args, markdown: draft("MORE-02") }), /已有不同内容/);
  assert.throws(() => f.call("Lead", "saveTicket", { ...args, file: "../outside.md" }), /越界/);
  assert.equal(readFileSync(rootFile, "utf8"), markdown);

  const sources = { spec: "spec.md", tickets: [file], attempts: "attempts.md" };
  const intake = f.call("Lead", "planIntake", { requirementId, sources });
  assert.equal(intake.validationScope, "structure");
  assert.equal(intake.plannedTickets[0].digest, saved.digest);
  const plan = f.call("Lead", "schema", { command: "dispatchPlan", requirementId, ...sources });
  assert.equal(plan.state, "valid", JSON.stringify(plan.violations));
  const dispatch = f.call("Lead", "dispatchPlan", plan.args);
  assert.equal(dispatch.tasks[0].key, key);
  assert.equal(f.store.read().tasks.find(task => task.id === f.taskId).state, "assigned");
});

test("developer receives evidence steps, next actions after real checks, and a full-only delivery safeguard", async t => {
  const f = await fixture(t);
  const inboxTask = () => f.call("Dev", "inbox").tasks.find(task => task.id === f.taskId);
  const progress = job => f.call("Dev", "checkStatus", { jobId: job.id }).evidenceProgress;
  const fullStatus = () => f.call("Dev", "checkStatus", { taskId: f.taskId, fullOnly: true });
  const admitted = inboxTask();
  assert.deepEqual(admitted.evidencePlan.testWrites, [f.testFile]);
  assert.deepEqual(admitted.evidencePlan.steps.map(step => step.stage), ["red", "green", "full"]);
  assert.deepEqual(admitted.evidencePlan.steps[0].checks, [{ checkId: "red", covers: ["AC1"] }]);
  assert.equal(admitted.evidenceProgress.nextAction.args.checkId, "red");
  assert.deepEqual(fullStatus(), { applicable: true, fullPassed: false, missingFullCheckIds: ["full"] });

  f.put(f.testFile, "require('node:assert/strict').equal(require('../implementation.cjs'), 'new');");
  const red = await f.run("red", true);
  assert.equal(red.state, "passed", red.error);
  assert.equal(progress(red).stage, "green");
  assert.match(progress(red).message, /红证据有效.*实现/);
  assert.ok(f.call("Dev", "inbox").notices.some(notice => notice.key === `check:${red.id}:passed` && notice.summary.includes("运行绿检查")));

  f.put("implementation.cjs", "module.exports = 'new';");
  const green = await f.run("green");
  assert.equal(green.state, "passed", green.error);
  assert.equal(progress(green).nextAction.args.checkId, "full");
  assert.equal(fullStatus().fullPassed, false);
  const full = await f.run("full");
  assert.equal(full.state, "passed", full.error);
  assert.deepEqual(progress(full).checkIds, ["green", "full"]);
  assert.equal(progress(full).nextAction.command, "report");
  assert.equal(fullStatus().fullPassed, true);

  f.put("implementation.cjs", "module.exports = 'different';");
  assert.deepEqual(fullStatus().missingFullCheckIds, ["full"]);
  assert.equal(inboxTask().evidenceProgress.nextAction.args.checkId, "green");

  f.put("implementation.cjs", "module.exports = 'new';");
  const report = f.call("Dev", "report", { taskId: f.taskId, summary: "真实断言及完整检查均已执行",
    dimensions: Object.fromEntries(["requirements", "implementation", "system"].map(name => [name,
      { state: "pass", evidence: "完整检查验证当前候选结果", checkIds: progress(full).checkIds }])) });
  assert.equal(report.state, "stored");
});
