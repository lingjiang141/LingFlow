import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  dispatchPlan, dispatchReadOnlyTask, materializePlan, planIntake, previewPlan, readsFor,
} from "../src/dispatch-plan.mjs";
import { parseHiveTicket } from "../src/hive-plan.mjs";
import { assertScopeGrant, normalizeScopePolicy, verifyRegisteredFiles } from "../src/scope-policy.mjs";
import { saveTicket } from "../src/ticket-authoring.mjs";

const modulePolicy = { allow: ["src/exams", "tests"], deny: ["src/exams/permissions.ts"] };
const file = "issues/EXAM-01.md";
const leader = { id: "lead", kind: "controller", projectId: "p" };
const implementation = "src/exams/list.ts";
const probe = { id: "probe", stage: "independent", covers: ["AC-1"],
  argv: ["node", "-e", "require('node:assert').ok(1)"], inputs: [implementation] };
const options = { developerAvailability: () => "idle" };

function sample() {
  mkdirSync(".validation", { recursive: true });
  const root = realpathSync(mkdtempSync(resolve(".validation/scope-policy-")));
  execFileSync("git", ["init", "--quiet"], { cwd: root, windowsHide: true });
  mkdirSync(join(root, "src/exams"), { recursive: true });
  mkdirSync(join(root, "tests"));
  writeFileSync(join(root, implementation), "export const list = []");
  writeFileSync(join(root, "spec.md"), "Version: 1\n\n## 变更记录\n");
  writeFileSync(join(root, "attempts.md"), "approved");
  const project = { id: "p", root, testMode: false,
    scopeModules: [{ name: "考试", ...structuredClone(modulePolicy) }] };
  const state = { projects: [project], tasks: [], validationBatches: [], plans: [], plannedTickets: [],
    requirements: [{ id: "old", projectId: "p" }, { id: "new", projectId: "p", testMode: true }],
    roles: [leader, { id: "dev", projectId: "p", kind: "developer", enabled: true }] };
  const plan = { requirementId: "new", sources: { spec: "spec.md", attempts: "attempts.md", tickets: [file] } };
  const save = (markdown, requirementId = "new") => saveTicket(state, leader, { file, markdown, requirementId });
  return { project, state, root, plan, save };
}

function draft(scopePolicy = { module: "考试" }, checks = [probe]) {
  const contract = { ticket: "EXAM-01", requiredWrites: [implementation], requiredTestWrites: [],
    requiredAcceptance: ["AC-1"], developerChecks: true, scopePolicy };
  return [
    "# 票 EXAM-01：学生成绩列表", "## 需求与 AC", "**AC-1** 查询结果只返回本人本学期成绩。",
    "## riskAssessment", "等级：medium",
    "```lingflow-contract", JSON.stringify(contract), "```",
    ...(checks.length ? ["```lingflow-checks", JSON.stringify({ ticket: contract.ticket, checks }), "```"] : []),
  ].join("\n");
}

test("R38 dependency notes do not add edges, but a parenthesized dependency list remains effective", () => {
  const parse = line => parseHiveTicket({ text: "# 票 R38-09：补票\n## 依赖与归属\n- 前置：" + line })
    .after.map(dep => dep.ticket);
  assert.deepEqual(parse("R38-01、R38-02、R38-03（均已 verified）（本票在 R38-04 暂停期间补做）。"),
    ["R38-01", "R38-02", "R38-03"]);
  assert.deepEqual(parse("R38-01 (see R38-04（R38-06）), R38-02、AC-1、R38-01"), ["R38-01", "R38-02"]);
  assert.deepEqual(parse("（R38-01、R38-02）"), ["R38-01", "R38-02"]);
  assert.deepEqual(parse("R38-01（R38-02"), ["R38-01", "R38-02"]);
  assert.deepEqual(parse("无（补票解锁 R38-04）"), []);
});

test("test-mode re-intake of a directory skips frozen dispatches and registers only new tickets", () => {
  const { state, plan, save, project } = sample();
  save(draft());
  dispatchPlan(state, leader, materializePlan(state, leader, plan, options).args);
  const original = structuredClone(state.tasks);
  const ticket = "EXAM-09", followUp = "issues/EXAM-09.md";
  const markdown = draft().replaceAll("EXAM-01", ticket) + "\n## 依赖与归属\n- 前置：EXAM-01（本票在 EXAM-04 暂停期间补做）";
  saveTicket(state, leader, { requirementId: plan.requirementId, file: followUp, markdown });
  const sources = { spec: "spec.md", attempts: "attempts.md", ticketsDir: "issues" };
  const result = planIntake(state, leader, { requirementId: plan.requirementId, sources });
  assert.deepEqual(result.skippedDispatched, ["EXAM-01"]);
  assert.deepEqual(result.added, [ticket]);
  assert.deepEqual(result.updated, []);
  assert.deepEqual(result.plannedTickets[0].dependsOn, ["EXAM-01"]);
  const repeat = planIntake(state, leader, { ...plan, tickets: [{ key: "EXAM-01" }] });
  assert.deepEqual(repeat.skippedDispatched, ["EXAM-01"]);
  assert.deepEqual(repeat.added, []);
  assert.deepEqual(state.tasks, original);
  const args = { requirementId: plan.requirementId, sources, tickets: [{ key: ticket, developerId: "dev" }] };
  assert.throws(() => previewPlan(state, leader, args), error => {
    const [issue] = error.violations;
    assert.equal(issue.path, "tickets[EXAM-09].scopePolicy");
    assert.equal(issue.repair.requiresInput, true);
    assert.match(issue.remedy, /schema.*allow.*deny/);
    const { command, args: schema } = issue.repair.nextAction;
    assert.equal(command, "schema");
    assert.equal(schema.command, "dispatchPlan");
    assert.deepEqual(schema.tickets, [followUp]);
    const { spec, attempts, tickets, requirementId, developerIds } = schema;
    const resolved = materializePlan(state, leader, { requirementId, developerIds, sources: { spec, attempts, tickets } }, options);
    assert.deepEqual(resolved.args.tickets[0].scopePolicy, modulePolicy);
    return true;
  });
  assert.throws(() => dispatchPlan(state, leader, args), /schema.*scopePolicy/);
  args.tickets[0].scopePolicy = modulePolicy;
  assert.deepEqual(previewPlan(state, leader, args).tickets[0].after, [{ ticket: "EXAM-01", stage: "verified" }]);
  dispatchPlan(state, leader, args);
  assert.deepEqual(state.tasks[1].dependencies, [state.tasks[0].id]);
  assert.deepEqual(state.tasks[0], original[0]);
  assert.equal(project.testMode, false);
});

test("re-intake cannot silently change a dispatched ticket, use a different source or borrow another round", () => {
  const { root, state, plan, save } = sample();
  save(draft());
  dispatchPlan(state, leader, materializePlan(state, leader, plan, options).args);
  const before = structuredClone(state.tasks);
  const intake = override => planIntake(state, leader, { ...plan, ...override });
  state.requirements.push({ ...state.requirements[1], id: "other" });
  assert.throws(() => intake({ requirementId: "old" }), /已派发/);
  assert.throws(() => intake({ requirementId: "other" }), /已派发|原需求/);
  assert.throws(() => intake({ tickets: [{ key: "EXAM-01", dependsOn: ["EXAM-04"] }] }), /已派发/);
  assert.throws(() => intake({ tickets: [{ key: "EXAM-01" }, { key: "EXAM-01" }] }), /重复/);
  const renamed = "issues/renamed.md";
  writeFileSync(join(root, renamed), draft());
  assert.throws(() => intake({ sources: { ...plan.sources, tickets: [renamed] } }), /冻结票面/);
  writeFileSync(join(root, renamed), draft().replaceAll("EXAM-01", "EXAM-09"));
  writeFileSync(join(root, file), draft() + "\n更新了说明");
  assert.throws(() => intake({ sources: { ...plan.sources, tickets: [renamed, file] } }), /冻结票面/);
  assert.equal(state.plannedTickets.length, 0);
  writeFileSync(join(root, file), draft().replaceAll("EXAM-01", "EXAM-07"));
  assert.throws(() => intake(), /冻结票面/);
  writeFileSync(join(root, file), draft());
  assert.deepEqual(state.tasks, before);
  execFileSync("git", ["add", "--", file], { cwd: root, windowsHide: true, stdio: "ignore" });
  assert.throws(() => intake(), /冻结票面在暂存区/);
  delete state.tasks[0].sources.tickets;
  assert.throws(() => intake(), /冻结票面/);
  assert.equal(state.plannedTickets.length, 0);
});

test("test-mode scope is confirmed at dispatch, copied from the module, and never acquired as a directory", () => {
  const { project, state, plan, save } = sample();
  assert.equal(save(draft()).state, "saved");
  const planned = planIntake(state, leader, plan).plannedTickets[0];
  assert.equal(planned.testMode, true);
  assert.deepEqual(planned.scopePolicy, modulePolicy);
  const { args } = materializePlan(state, leader, plan, options);
  const ticket = args.tickets[0];
  assert.deepEqual(ticket.scopePolicy, modulePolicy);
  const proposed = previewPlan(state, leader, args).tickets[0];
  assert.deepEqual(proposed.scopePolicy, modulePolicy);
  assert.equal(proposed.scopePending, true);
  assert.deepEqual(proposed.verification.testWrites, []);
  assert.deepEqual(proposed.verification.checks.map(check => check.id), ["probe"]);
  assert.throws(() => dispatchPlan(state, leader, { ...args, tickets: [{ ...ticket, scopePolicy: undefined }] }), /schema.*scopePolicy/);
  assert.throws(() => dispatchPlan(state, leader, { ...args, tickets: [{ ...ticket, scopePolicy: { module: "考试" } }] }), /schema.*scopePolicy/);
  assert.throws(() => dispatchPlan(state, leader, { ...args, tickets: [{ ...ticket, scopePolicy: { allow: ["src/exams"] } }] }), /scopePolicy/);
  project.scopeModules[0].deny.push("src/exams/extra.ts");
  assert.throws(() => dispatchPlan(state, leader, args), /scopePolicy/);
  assert.equal(state.tasks.length, 0);
  assert.equal(state.plannedTickets.length, 1);
  const fresh = materializePlan(state, leader, plan, options);
  dispatchPlan(state, leader, fresh.args);
  const task = state.tasks[0];
  project.scopeModules[0].deny.length = 0;
  assert.equal(task.testMode, true);
  assert.equal(task.scopePending, true);
  assert.equal(task.developerChecksPending, true);
  assert.equal(task.scopePolicy.deny.length, 2);
  assert.deepEqual(task.writes, [implementation]);
  assert.deepEqual(readsFor(task), [implementation]);
  assert.deepEqual(task.controllerActions, []);
  assert.deepEqual(task.scopeGrants, []);
});

test("older rounds and read-only work cannot acquire dynamic writes, even after the project switches modes", () => {
  const { project, state, root, plan, save } = sample();
  project.testMode = true;
  assert.throws(() => save(draft(), "old"), /测试模式/);
  assert.throws(() => save(draft({ module: "不存在" })), /未找到/);
  assert.throws(() => save(draft({ module: "考试", deny: [] })), /只填 module/);
  assert.throws(() => save(draft({ allow: ["tests"], deny: [implementation] })), /deny/);
  assert.throws(() => save(draft(modulePolicy, [])), /独立验收/);
  assert.throws(() => save(draft({ allow: ["src"] })), /精确/);
  assert.throws(() => save(draft({ allow: ["apps/web/src"] })), /精确/);
  assert.throws(() => save(draft({ allow: modulePolicy.allow }).replace(implementation, "src/exams")), /目录/);
  assert.throws(() => save(draft(modulePolicy).replace(implementation, file)), /冻结规划文件/);
  assert.throws(() => save(draft(modulePolicy).replace(JSON.stringify([implementation]), "[]")), /入口/);
  assert.equal(existsSync(join(root, file)), false);
  save(draft());
  const legacy = { ...plan, requirementId: "old" };
  assert.throws(() => planIntake(state, leader, legacy), /测试模式/);
  assert.throws(() => materializePlan(state, leader, legacy, options), /测试模式/);
  planIntake(state, leader, plan);
  assert.throws(() => dispatchPlan(state, leader, { ...legacy, tickets: [{ key: "EXAM-01", developerId: "dev" }] }), /原需求/);
  const read = { requirementId: "new", title: "调查", description: "查阅现有行为", risk: "low",
    developerId: "dev", readOnly: true, writes: [] };
  assert.throws(() => dispatchReadOnlyTask(state, leader, { ...read, scopePolicy: modulePolicy }), /实施票/);
  dispatchReadOnlyTask(state, leader, read);
  assert.equal(state.tasks[0].testMode, true);
  dispatchReadOnlyTask(state, leader, { ...read, requirementId: "old" });
  assert.equal(state.tasks[1].testMode, undefined);
});

test("only approved concrete files can be claimed and declared test paths cannot hide production changes", () => {
  const { root } = sample();
  const task = { testMode: true, scopePolicy: modulePolicy, verification: { testWrites: [] }, writes: [implementation],
    sources: { tickets: { file: "tests/frozen.md" } } };
  const grant = args => assertScopeGrant(root, task, args);
  grant({ writes: ["src/exams/student.ts", "tests/score.test.ts"], testWrites: ["tests/score.test.ts"] });
  assert.throws(() => grant({ writes: ["src/exams/new.ts", "src/exams/new.ts/hidden.ts"] }), /目录/);
  const newFile = "src/exams/missing.ts";
  const registered = { ...task, writes:[...task.writes,newFile], scopeGrants:[{addedWrites:[newFile]}] };
  verifyRegisteredFiles(root, registered);
  mkdirSync(join(root,newFile));
  assert.throws(() => verifyRegisteredFiles(root, registered), /目录/);
  for (const file of ["src", "src/exams", "src/exams-extra/x.ts", "src/exams/../other.ts", "src/exams/.env",
    "src/exams/Permissions.ts", "src/exams/secret.key", "tests/node_modules/reused.ts", "tests/CON.ts",
    "tests/frozen.md", "tests/tsconfig.json", "tests/AGENTS.md", "tests/dir./foo.ts", "tests/alias~1/t.cjs"]) {
    assert.throws(() => grant({ writes: [file] }), undefined, file);
  }
  assert.throws(() => grant({ reads: ["src/exams/permissions.ts"] }), /预授权/);
  assert.throws(() => grant({ writes: [implementation], testWrites: [implementation] }), /测试文件/);
  assert.throws(() => grant({ writes: ["src/exams/latest.ts"], testWrites: ["src/exams/latest.ts"] }), /测试文件/);
  assert.throws(() => grant({ testWrites: ["tests/only.test.ts"] }), /测试文件/);
  assert.throws(() => grant({ writes: ["tests/only.test.ts"] }), /testWrites/);
  assert.throws(() => grant({ writes: ["src/exams/directory"] }), /具体路径/);
  assert.throws(() => normalizeScopePolicy({ allow: ["src/exams"], denny: ["src/exams/permissions.ts"] }), /allow/);
  assert.throws(() => normalizeScopePolicy({ allow: [] }), /至少/);
  assert.throws(() => normalizeScopePolicy({ allow: ["src/exams/scores"], deny: ["src/exams"] }), /冲突/);
  symlinkSync(join(root, "src/exams"), join(root, "tests/link"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => grant({ writes: ["tests/link/new.ts"] }), /链接/);
});
