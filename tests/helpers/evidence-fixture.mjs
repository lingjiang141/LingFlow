import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Store } from "../../src/store.mjs";
import { Workflow } from "../../src/workflow.mjs";
import { startCheckRunner } from "../../src/check-runner.mjs";

export const versionedSpec = (body = "approved") => `Version: v1\n\n${body}\n\n## 变更记录\n`;
export const reviewedDimensions = checkId => Object.fromEntries(["requirements", "implementation", "system"]
  .map(name => [name, { state: "pass", note: "独立核对开发报告、候选及同票实测回执", checkIds: [checkId] }]));
export const reviewedRisk = [{ id: "RISK-1", verdict: "covered", evidence: "核对候选差异及 full 对该行为的断言", checkIds: ["full"] }];

export async function fixture(t, marker = "AssertionError", options = {}) {
  mkdirSync(".validation", { recursive: true });
  const dir = mkdtempSync(path.resolve(".validation/red-evidence-"));
  const root = path.join(dir, "project");
  mkdirSync(root); mkdirSync(path.join(root, "e2e"));
  const put = (file, text) => {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  };
  const sources = { spec: "spec.md", tickets: "tickets.md", attempts: "attempts.md" };
  for (const file of Object.values(sources)) put(file, "approved");
  put(sources.spec, versionedSpec());
  put("implementation.cjs", options.implementation ?? "module.exports = 'old';");
  const testFile = options.testFile ?? "e2e/new-case.cjs";
  if (options.existingTest) put(testFile, options.existingTest);
  const git = (...args) => execFileSync("git", args, { cwd: root, windowsHide: true, stdio: "ignore" });
  git("init"); git("add", "spec.md", "tickets.md", "attempts.md", "implementation.cjs");
  for (const [file, contents] of Object.entries(options.initialFiles ?? {})) {
    put(file, contents);
    git("add", "--", file);
  }
  if (options.existingTest) git("add", testFile);
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "fixture");
  for (const [file, contents] of Object.entries(options.externalDirty ?? {})) put(file, contents);
  for (const [file, contents] of Object.entries(options.ownedDirty ?? {})) put(file, contents);
  for (let i = 0; i < (options.untrackedFiles ?? 0); i++) put(`outside-${i}.txt`, "user-owned baseline");
  const store = new Store(path.join(dir, "workflow.sqlite"));
  const wf = new Workflow(store);
  const stop = startCheckRunner(wf, dir);
  let closed = false;
  const close = () => { if (!closed) { stop(); store.close(); closed = true; } };
  t.after(close);
  let op = 0;
  const call = (who, command, args = {}, operationId = "red-" + ++op) => wf.call(who, command, args, operationId);
  call("ui", "createProject", { name: "Red", root, members: [
    { kind: "controller", name: "Lead" }, { kind: "developer", name: "Dev" }, { kind: "reviewer", name: "Review" },
  ] });
  const roles = store.read().roles;
  if (options.artifactRoots) wf.execution = {projects:{[roles[0].projectId]:{artifactRoots:options.artifactRoots}}};
  for (const role of roles) {
    const req = wf.request({ roleId: role.id, sessionId: role.name, cwd: root });
    if (!req.bound) call("ui", "confirmBinding", { requestId: req.id });
    call("ui", "enable", { roleId: role.id, enabled: true });
  }
  wf.heartbeat(roles.map(r => ({ id: r.name, state: "idle", pending: 0, jobs: 0 })));
  for (const role of roles) call(role.name, "inbox");
  if (options.testMode) call("ui", "setTestMode", { projectId:roles[0].projectId, enabled:true });
  const requirement = call("Lead", "approve", { text: "New behavior and new test", source: "approved" });
  const checks = options.checks ?? ["red", "green", "full", ...(options.risk && options.risk !== "high" ? ["independent"] : [])].map(stage => ({ id: stage, stage,
    argv: stage==='independent' ? ['node','-e',"require('node:assert/strict').equal(require('./implementation.cjs'),'new')"] : options.argv ?? ["node", testFile],
    inputs: stage==='independent'?['implementation.cjs']:[testFile, "implementation.cjs"], covers: ["AC1"],
    ...(stage === "red" && { expectedOutput: marker }),
  }));
  const plan = call("Lead", "dispatchPlan", { requirementId: requirement.id, sources, tickets: [{
    key: "NEW-TEST", developerId: roles.find(r => r.kind === "developer").id,
    title: "New test", description: "New assertion", risk: options.risk ?? "high", riskReason: "critical behavior",
    ...(options.riskItems !== undefined && { riskItems: options.riskItems }),
    writes: options.testOnly ? [testFile] : ["implementation.cjs", testFile],
    reads: options.reads ?? (options.testOnly ? ["implementation.cjs"] : []), ownedDirty: Object.keys(options.ownedDirty ?? {}),
    verification: { testWrites: [testFile], checks, ...(options.browserE2E && {browserE2E:options.browserE2E}), acceptance: [{ id: "AC1", text: "new behavior" }] },
  }] });
  const taskId = plan.tasks[0].taskId;
  const run = async (checkId, async = false, actor = "Dev", targetTaskId = taskId) => {
    const result = call(actor, "check", { taskId: targetTaskId, checkId, async });
    for (let i = 0; i < 100; i++) {
      const job = store.read().checkJobs.find(j => j.id === result.jobId);
      if (!["queued", "launching"].includes(job.state)) return job;
      await delay(50);
    }
    assert.fail("check did not complete");
  };
  return { put, run, call, taskId, testFile, wf, store, root, dir, git, roles, close };
}
