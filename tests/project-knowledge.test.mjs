import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { Store } from "../src/store.mjs";
import { fixture, reviewedDimensions } from "./helpers/evidence-fixture.mjs";
import { assertContractCurrent, knowledgeCommand, knowledgeContext, knowledgeSummary, pendingLessonSummary, validateContractPlan } from "../src/project-knowledge.mjs";

const lead = { id: "lead", projectId: "p", kind: "controller" };
const dev = { id: "dev", projectId: "p", kind: "developer" };
const declaration = { requirementId: "r", key: "score", provider: "R1-01", consumers: ["R1-02"], integration: "R1-03",
  definition: "GET /scores -> { score: number }" };
const keys = [declaration.provider, ...declaration.consumers, declaration.integration];
const ack = (s, taskId, version = 1) => knowledgeCommand(s, dev, "ackContract", { taskId, key: "score", version });
const publish = (s, args = {}) => knowledgeCommand(s, lead, "publishContract", { ...declaration, ...args });
const note = { taskId: "t0", title: "成绩导出", tags: ["export"], lesson: "先核对权限测试" };

function setup() {
  const project = { id: "p", testMode: true };
  const requirement = { id: "r", projectId: "p", testMode: true };
  const tasks = keys.map((ticketKey, i) => ({
    testMode: true, id: "t" + i, ticketKey, requirementId: "r", projectId: "p",
    assignee: "dev", developerId: "dev", state: "assigned", dependencies: i === 2 ? ["t0", "t1"] : [],
    writes: ["module" + i + "/index.ts", "module" + i + "/test.ts"],
    verification: { testWrites: ["module" + i + "/test.ts"], checks: [{ id: "full", stage: "full", inputs: ["module0", "module1"] }] },
  }));
  return { projects: [project], requirements: [requirement], tasks, checkJobs: [],
    plannedTickets: keys.map(key => ({ projectId: "p", requirementId: "r", key })) };
}

test("a behavior case cannot delegate integration to another full that only runs a mock",()=>{
  const s=setup();
  for (const task of [...s.tasks,...s.requirements]) Object.assign(task,{automationVersion:1,validationVersion:1});
  s.tasks[2].verification.checks.push({id:"mock",stage:"full",inputs:["module2/test.ts"]});
  const checks=Object.fromEntries(keys.map(key=>[key,"full"]));
  const row={id:"target",input:0,expected:0,checks};
  checks[keys[2]]="mock";
  assert.throws(()=>publish(s,{behaviorCases:[row]}),/集成 full/);
  checks[keys[2]]="full";
  assert.equal(publish(s,{behaviorCases:[row]}).contract.behaviorCases.length,1);
  assert.throws(()=>publish(s,{expectedVersion:1}),/重传完整 behaviorCases/);
  assert.throws(()=>publish(s,{expectedVersion:1,behaviorCases:[{...row,id:"other"}]}),/保留原/);
});

test("draft lessons stay private to the project and are never injected as verified knowledge", () => {
  const s = setup();
  const result = knowledgeCommand(s, dev, "remember", note);
  assert.equal(result.status, "pending");
  assert.equal(knowledgeContext(s, lead), "");
  assert.equal(knowledgeCommand(s, dev, "knowledge", { taskId: "t0" }).lessons.length, 0);
  assert.equal(knowledgeCommand(s, lead, "knowledge", { query: "Export" }).lessons[0].id, result.id);
  assert.equal(knowledgeCommand(s, lead, "knowledge", { query: "unrelated" }).lessons.length, 0);
  const review = { taskId: "t0", id: result.id, status: "verified", evidence: "test" };
  assert.throws(() => knowledgeCommand(s, lead, "reviewLesson", review), /技术交付/);
  assert.throws(() => knowledgeCommand(s, dev, "reviewLesson", review), /主控/);
  assert.throws(() => knowledgeCommand(s, { ...dev, id: "wrong" }, "remember", note), /原责任票/);
  assert.throws(() => knowledgeCommand(s, { ...lead, projectId: "elsewhere" }, "knowledge", {}), /仅本项目/);
  assert.throws(() => knowledgeCommand(s, lead, "reviewLesson", { ...review, taskId: "t1" }), /经验不存在/);
  assert.equal(knowledgeCommand(s, lead, "reviewLesson", { ...review, status: "retired" }).status, "retired");
  assert.equal(knowledgeSummary(s.projects[0]).lessons[0].lesson, undefined);
});

test("pending lesson summaries are bounded and restricted to a controller's delivered test tickets", () => {
  const s = setup();
  const source = s.tasks[0];
  for (let i = 0; i < 7; i++) knowledgeCommand(s, dev, "remember", { ...note, title: "建议" + i, lesson: "文".repeat(300) });
  const summary = (role = lead, taskId) => pendingLessonSummary(s, role, "r", taskId);
  assert.deepEqual(summary(), {});
  Object.assign(source, { state: "trial", candidate: "frozen", deliveryVerification: { reportId: "verified" } });
  assert.deepEqual(summary(dev), {});
  assert.deepEqual(summary({ ...lead, projectId: "other" }), {});
  assert.deepEqual(summary(lead, s.tasks[1].id), {});
  const { count, items } = summary().pendingLessons;
  assert.equal(count, 7);
  assert.equal(items.length, 5);
  assert.equal(items[0].title, "建议6");
  assert.equal(items[0].summary.length, 160);
  assert.deepEqual(items[0].nextAction.requiredParameters, ["status", "evidence"]);
  const detail = items[0].detailAction;
  assert.deepEqual(knowledgeCommand(s, lead, detail.command, detail.args).lessons.map(item => item.id), [items[0].id]);
  assert.deepEqual(knowledgeCommand(s, dev, detail.command, detail.args).lessons, []);
  const { command, args } = items[0].nextAction;
  knowledgeCommand(s, lead, command, { ...args, status: "retired", evidence: "outdated" });
  assert.equal(summary().pendingLessons.count, 6);
  assert.equal(knowledgeContext(s, lead), "");
  s.requirements[0].testMode = false;
  assert.deepEqual(summary(), {});
});

test("mode is pinned to the round, never inferred from a project's new preference", () => {
  const s = setup();
  s.projects[0].testMode = false;
  publish(s);
  assert.deepEqual(knowledgeSummary(s.projects[0]), {});
  assert.ok(knowledgeContext(s, dev, s.tasks[0]).includes("score v1"));
  assert.throws(() => knowledgeCommand(s, lead, "knowledge"), /默认关闭/);
  assert.equal(knowledgeCommand(s, lead, "knowledge", { requirementId: "r" }).contracts.length, 1);
  s.projects[0].testMode = true;
  s.requirements[0].testMode = false;
  delete s.tasks[0].testMode;
  assert.equal(knowledgeContext(s, lead, s.tasks[0]), "");
  assert.throws(() => publish(s), /测试轮次/);
  assert.throws(() => knowledgeCommand(s, dev, "remember", note), /原责任票/);
  assert.doesNotThrow(() => assertContractCurrent(s, s.tasks[0]));
});

test("planIntake can precede publication and dispatch; integration requires direct verified dependencies", () => {
  const s = setup();
  const tasks = s.tasks.splice(0);
  assert.throws(() => publish(s, { provider: "OTHER" }), /planIntake/);
  assert.throws(() => publish(s, { consumers: ["R1-01"] }), /不同票号/);
  assert.throws(() => knowledgeCommand(s, dev, "publishContract", { ...declaration, taskId: "t0" }), /原责任票/);
  assert.equal(publish(s).contract.version, 1);
  s.tasks.push(...tasks);
  validateContractPlan(s, "r");
  s.tasks[2].dependencyStages = { t0: "accepted" };
  assert.throws(() => validateContractPlan(s, "r"), /verified/);
  s.tasks[2].dependencies = ["t1"];
  assert.throws(() => validateContractPlan(s, "r"), /verified/);
  s.tasks[0].testMode = false;
  assert.throws(() => validateContractPlan(s, "r"), /测试模式实施票/);
});

test("fieldChecks separates response methods, paths and refresh scenarios for every planned consumer", () => {
  const s = setup();
  s.tasks = [];
  s.plannedTickets.push({ projectId: "p", requirementId: "r", key: "R1-04" });
  const consumers = ["R1-02", "R1-04"];
  const endpoint = { method: "GET", path: "/jobs", scenario: "refresh" };
  const fields = ["rows[].retryable", "rows[].errors[].id"];
  const fieldChecks = {
    provides: [
      { ...endpoint, method: "POST", fields },
      { ...endpoint, path: "/other", fields },
      { ...endpoint, scenario: "initial", fields },
      { ...endpoint, fields: ["rows[].id", "rows[].Retryable", "rows[].errors"] },
    ],
    requires: consumers.map((consumer, i) => ({ ...endpoint, consumer, fields: ["rows[].id", fields[i]] })),
  };
  assert.throws(() => publish(s, { consumers, fieldChecks }), error => {
    assert.equal(error.verificationCode, "contract-invalid");
    assert.match(error.message, /R1-01.*GET \/jobs.*refresh.*R1-02.*retryable/);
    assert.deepEqual(error.violations.map(g => [g.provider, g.consumer, g.missingFields, g.missingEndpoint]), [
      ["R1-01", "R1-02", [fields[0]], false], ["R1-01", "R1-04", [fields[1]], false],
    ]);
    return true;
  });
  assert.equal(s.projects[0].interfaceContracts, undefined);
  fieldChecks.provides.pop();
  assert.throws(() => publish(s, { consumers, fieldChecks }), error =>
    error.violations.length === 2 && error.violations.every(g => g.missingEndpoint && g.endpointPath === "/jobs"));
  fieldChecks.provides.push({ ...endpoint, method: "get", fields: ["rows[].id", ...fields] });
  assert.equal(publish(s, { consumers, fieldChecks }).contract.version, 1);
  fieldChecks.provides.at(-1).fields.pop();
  const saved = knowledgeCommand(s, lead, "knowledge", { requirementId: "r" }).contracts[0].fieldChecks;
  assert.deepEqual(saved.provides.at(-1), { ...endpoint, fields: ["rows[].id", ...fields] });
  assert.deepEqual(saved.requires, fieldChecks.requires);
});

test("fieldChecks rejects missing consumers or ambiguous rows and leaves unstructured contracts optional", () => {
  const s = setup();
  const row = { method: "GET", path: "/scores", fields: ["score"] };
  const need = { consumer: "R1-02", ...row };
  const fields = (requires, provides = [row]) => publish(s, { fieldChecks: { provides, requires } });
  assert.throws(() => fields([]), /R1-02/);
  assert.throws(() => fields([{ ...need, consumer: "R1-03" }]), /消费票号/);
  assert.throws(() => fields([{ ...need, fields: [] }]), /fields/);
  assert.throws(() => fields([{ ...need, scenerio: "refresh" }]), /scenario/);
  assert.throws(() => fields([need, need]), /重复/);
  assert.throws(() => fields([need], [row, { ...row, method: "get" }]), /重复/);
  assert.throws(() => fields([need], [{ ...row, fields: [false] }]), /fields/);
  assert.throws(() => fields([need], [{ ...row, path: "GET scores" }]), /接口路径/);
  assert.throws(() => publish(s, { fieldChecks: null }), /fieldChecks/);
  assert.equal(publish(s).contract.fieldChecks, undefined);
  assert.equal(publish(s, { expectedVersion: 1 }).contract.version, 2);
});

test("a failed field precheck preserves the active version, acknowledgements and prior receipts", () => {
  const s = setup();
  const row = { method: "GET", path: "/scores", fields: ["score"] };
  const fieldChecks = { provides: [row], requires: [{ ...row, consumer: "R1-02" }] };
  publish(s, { fieldChecks });
  ack(s, "t1");
  s.checkJobs.push({ id: "job", taskId: "t1", check: { id: "full" }, state: "passed" });
  const original = structuredClone(s);
  assert.throws(() => publish(s, { expectedVersion: 1 }), /fieldChecks/);
  assert.throws(() => publish(s, { expectedVersion: 1, fieldChecks: { ...fieldChecks, provides: [] } }), /score/);
  assert.deepEqual(s, original);
  assertContractCurrent(s, s.tasks[1]);
  assertContractCurrent(s, { testMode: true, projectId: "p", requirementId: "r", ticketKey: "OTHER" });
  s.requirements[0].testMode = false;
  assert.throws(() => publish(s, { expectedVersion: 1, fieldChecks }), /测试轮次/);
  validateContractPlan(s, "r");
  assertContractCurrent(s, { ...s.tasks[0], testMode: false });
});

test("contract revisions revoke old checks and require a fresh acknowledgement on each participant", () => {
  const s = setup();
  assert.deepEqual(publish(s).notifyTaskIds, ["t0", "t1", "t2"]);
  assert.throws(() => assertContractCurrent(s, s.tasks[1]), /ackContract/);
  assert.throws(() => ack(s, "t2"), /真实技术交付/);
  ack(s, "t0");
  ack(s, "t1");
  const job = { id: "job", taskId: "t0", check: { id: "full" }, state: "passed" };
  s.checkJobs.push(job);
  assert.equal(ack(s, "t0").state, "unchanged");
  assert.equal(job.invalidated, undefined);
  assert.throws(() => publish(s, { key: "Score", expectedVersion: 1 }), /版本/);
  assert.throws(() => publish(s), /版本/);
  s.checkJobs.push({ taskId: "t1", state: "uncertain" });
  assert.throws(() => publish(s, { expectedVersion: 1 }), /未收口检查/);
  assert.equal(job.invalidated, undefined);
  s.checkJobs.pop();
  const next = publish(s, { expectedVersion: 1, definition: "GET /scores -> { score: number | null }" });
  assert.equal(next.contract.version, 2);
  assert.equal(job.invalidated, true);
  assert.equal(next.invalidatedChecks[0].jobId, job.id);
  assert.throws(() => ack(s, "t0"), /版本/);
  assert.throws(() => assertContractCurrent(s, s.tasks[1]), /v2/);
  ack(s, "t1", 2);
  assertContractCurrent(s, s.tasks[1]);
  s.tasks[0].candidate = "already submitted";
  assert.throws(() => publish(s, { expectedVersion: 2 }), /退回/);
});

test("one full check covers implementations or declared artifacts of all parties, not just tests or mocks", () => {
  const s = setup(), [server, , integration] = s.tasks;
  publish(s);
  const full = integration.verification.checks[0];
  full.inputs = ["module0/test.ts", "module1", "mock.ts"];
  assert.throws(() => validateContractPlan(s, "r"), /full/);
  integration.verification.checks.push({ id: "separate", stage: "full", inputs: ["module0"] });
  assert.throws(() => validateContractPlan(s, "r"), /full/);
  full.inputs = ["module1\\index.ts", "MODULE0/"];
  validateContractPlan(s, "r");
  full.inputs = ["module1"];
  full.requiredArtifacts = ["build/server.js"];
  server.verification.checks[0].requiredArtifacts = ["build/server.js"];
  validateContractPlan(s, "r");
  server.verification.checks[0].requiredArtifacts = [];
  integration.developerChecksPending = true;
  validateContractPlan(s, "r");
  integration.developerChecksPending = false;
  assert.throws(() => assertContractCurrent(s, integration), /full/);
});

test("a newer provider report invalidates the integration acknowledgement even without an API revision", () => {
  const s = setup();
  publish(s);
  for (const task of s.tasks.slice(0, 2)) {
    ack(s, task.id);
    Object.assign(task, { state: "trial", candidate: "A", deliveryVerification: { reportId: task.id } });
  }
  ack(s, "t2");
  assertContractCurrent(s, s.tasks[2]);
  s.tasks[0].deliveryVerification.reportId = "new";
  assert.throws(() => assertContractCurrent(s, s.tasks[2]), /重验/);
  assert.equal(ack(s, "t2").state, "stored");
  assertContractCurrent(s, s.tasks[2]);
});

test("the guide example catches a missing refresh response between planIntake and dispatch", async t => {
  const f = await fixture(t);
  const projectId = f.store.read().projects[0].id;
  f.call("ui", "setTestMode", { projectId, enabled: true });
  const { id: requirementId } = f.call("Lead", "approve", { text: "retry failed jobs", source: "fixture" });
  const { example, optional } = f.call("Lead", "schema", { command: "publishContract" });
  assert.ok(optional.includes("fieldChecks"));
  assert.match(f.call("Lead", "guide").guide, /fieldChecks.*仅检查声明/);
  const writes = ["server/routes/jobs.ts", "web/Jobs.tsx", "integration.cjs"];
  for (const [i, ticket] of keys.entries()) {
    const contract = { ticket, requiredWrites: [writes[i]], requiredTestWrites: [ticket + ".test.cjs"],
      requiredAcceptance: ["AC1"], developerChecks: true };
    f.put("issues/" + ticket + ".md", [
      "# 票 " + ticket + "：重试", "## 需求与 AC", "**AC1** 刷新后可重试失败项。",
      "## 依赖与归属", "- 前置：" + (i === 1 ? keys[0] : "无"), "## riskAssessment", "等级：medium",
      "```lingflow-contract", JSON.stringify(contract), "```",
    ].join("\n"));
  }
  const sources = { spec: "spec.md", attempts: "attempts.md", ticketsDir: "issues" };
  const intake = f.call("Lead", "planIntake", { requirementId, sources });
  assert.deepEqual(intake.added?.sort(), keys, JSON.stringify(intake.violations));
  const hints = intake.warnings.filter(item => item.kind === "interface-fields-unchecked");
  assert.equal(hints.length, 1);
  assert.equal(hints[0].consumer, keys[1]);
  assert.deepEqual(hints[0].providers, [keys[0]]);
  assert.deepEqual(f.call("Lead", hints[0].nextAction.command, hints[0].nextAction.args).example, example);
  const { provides, requires } = example.fieldChecks;
  assert.throws(() => f.call("Lead", "publishContract", { ...example, requirementId,
    fieldChecks: { provides: [provides[0]], requires } }), /GET \/jobs.*refresh.*retryable/);
  assert.deepEqual(f.call("Lead", "knowledge", { requirementId }).contracts, []);
  assert.equal(f.store.read().tasks.some(row => row.requirementId === requirementId), false);
  assert.equal(f.call("Lead", "publishContract", { ...example, requirementId }).state, "stored");
  assert.deepEqual(f.call("Lead", "knowledge", { requirementId }).contracts[0].fieldChecks, example.fieldChecks);
  const repeated = f.call("Lead", "planIntake", { requirementId, sources });
  assert.equal(repeated.warnings.some(item => item.kind === "interface-fields-unchecked"), false);
});

test("real workflow verifies both modules and their integration, then recalls verified lessons after SQLite reopen", async t => {
  const modules = ["server", "client", "integration"];
  const f = await fixture(t, "AssertionError", { risk: "medium",
    initialFiles: Object.fromEntries(modules.map(name => [name + ".cjs", "module.exports = () => 0;"])) });
  const { call } = f;
  const task = id => f.store.read().tasks.find(row => row.id === id);
  const { projectId, developerId } = task(f.taskId);
  const idle = () => f.wf.heartbeat(f.roles.map(role => ({ id: role.name, state: "idle", pending: 0, jobs: 0 })));
  call("Dev", "yieldForSchedule", { taskId: f.taskId, reason: "park original mode" });
  call("Lead", "releaseSchedule", { taskId: f.taskId, reason: "relinquish untouched responsibility" });
  call("ui", "setTestMode", { projectId, enabled: true });
  const { id: requirementId } = call("Lead", "approve", { text: "integrated score", source: "fixture" });
  const tickets = modules.map((name, i) => {
    const file = name + ".cjs", testFile = name + ".test.cjs";
    const reads = i === 2 ? ["client.cjs", "server.cjs"] : [];
    const checks = ["red", "green", "full", "independent"].map(stage => ({
      id: stage, stage, covers: ["AC1"],
      argv: stage === "independent" ? ["node", "-e", "require('node:assert/strict').equal(require('./" + file + "')(42),42)"] : ["node", "--test-reporter=tap", testFile],
      inputs: [file, ...reads, ...(stage === "independent" ? [] : [testFile])],
      ...(stage === "red" && { expectedOutput: "AssertionError" }),
    }));
    return { key: keys[i], title: name, description: "score", developerId, risk: "medium", riskReason: "bounded",
      reads, writes: [file, testFile], after: i === 2 ? keys.slice(0, 2).map(ticket => ({ ticket, stage: "verified" })) : [],
      verification: { checks, testWrites: [testFile], acceptance: [{ id: "AC1", text: "returns score" }] } };
  });
  idle();
  const plan = call("Lead", "dispatchPlan", { requirementId, sources: { spec: "spec.md", tickets: "tickets.md", attempts: "attempts.md" }, tickets });
  const ticketId = i => plan.tasks.find(item => item.key === keys[i]).taskId;
  const { contract } = call("Lead", "publishContract", { ...declaration, requirementId, definition: "score(input) returns the input score",
    behaviorCases:[{id:"normal",input:7,expected:7}] });
  assert.equal(contract.version, 1);
  assert.throws(() => call("Dev", "check", { taskId: ticketId(0), checkId: "red" }), /ackContract/);
  call("ui", "setTestMode", { projectId, enabled: false });
  const { id } = call("Dev", "remember", { ...note, taskId: ticketId(0) });
  for (const [index, name] of modules.entries()) {
    idle();
    const taskId = ticketId(index);
    assert.equal(task(taskId).state, "assigned", task(taskId).waitReason);
    assert.equal(call("Dev", "knowledge", { taskId }).contracts[0].version, 1);
    call("Dev", "ackContract", { taskId, key: "score", version: 1 });
    // This subprocess is a standalone test, not a nested node --test worker.
    f.put(name + ".test.cjs", `delete process.env.NODE_TEST_CONTEXT;
      require('node:test')('score', () => {
        const actual=require('./${name}.cjs')(7);
        console.log('LINGFLOW_CASE '+JSON.stringify({contract:'score',version:1,id:'normal',input:7,actual}));
        require('node:assert/strict').equal(actual,7);
      });`);
    const run = async (id, who = "Dev") => {
      const job = await f.run(id, false, who, taskId);
      assert.equal(job.state, "passed", JSON.stringify({ name, id, reason: job.reason, output: job.output, receipt: job.receipt }));
    };
    await run("red");
    f.put(name + ".cjs", index === 2
      ? "module.exports = value => require('./client.cjs')(require('./server.cjs')(value));" : "module.exports = value => value;");
    await run("green");
    await run("full");
    const receiptFull=f.store.read().checkJobs.find(j=>j.taskId===taskId && j.check.id==="full");
    assert.deepEqual(receiptFull.receipt.behaviorVerified,[{contract:"score",version:1,id:"normal"}]);
    const dimensions = Object.fromEntries(["requirements", "implementation", "system"].map(key =>
      [key, { state: "pass", evidence: "score exercised", checkIds: ["full"] }]));
    call("Dev", "report", { taskId, dimensions, summary: "checked" });
    await run("independent", "Lead");
    const receipt = call("Lead", "summarize", { taskId, instructions: "check scores", decision: {
      candidate: task(taskId).candidate, limits: "fixture", dimensions: reviewedDimensions("independent"),
      testReview: "asserts the score returned by this module", acceptance: [{ id: "AC1", evidence: "checked", checkIds: ["independent"] }],
    } });
    assert.equal(receipt.pendingLessons?.items[0].id, index === 1 ? undefined : id);
    if (index === 2) assert.equal(receipt.nextAction.command, "roundAcceptance");
    if (index === 0) assert.throws(() => assertContractCurrent(f.store.read(), task(taskId), true), /联合验证/);
  }
  const review = call("Lead", "roundAcceptance", { requirementId });
  assert.equal(review.state, "ready", JSON.stringify(review.skipped));
  const taskId = ticketId(0);
  assert.equal(review.pendingLessons.count, 1);
  assert.equal(call("ui", "roundAcceptance", { requirementId }).pendingLessons, undefined);
  const closed = call("Lead", "closeRound", { requirementId, reviewId: review.reviewId, evidence: "checked scores" });
  assert.equal(closed.state, "accepted", JSON.stringify(closed));
  assert.deepEqual(closed.pendingLessons, review.pendingLessons);
  const { detailAction, nextAction, summary: excerpt } = closed.pendingLessons.items[0];
  assert.equal(excerpt, note.lesson);
  assert.equal(call("Lead", detailAction.command, detailAction.args).lessons[0].status, "pending");
  assert.deepEqual(nextAction.args, { id, taskId });
  call("Lead", nextAction.command, { ...nextAction.args, status: "verified", evidence: "checked integration" });
  assert.equal(call("Lead", "roundAcceptance", { requirementId }).pendingLessons, undefined);
  assert.equal(call("Lead", "knowledge", { requirementId, query: "export" }).lessons[0].current, true);
  assert.equal(f.wf.workbenchSummary(projectId).projects[0].lessons, undefined);
  call("ui", "setTestMode", { projectId, enabled: true });
  const summary = f.wf.workbenchSummary(projectId).projects[0];
  assert.equal(summary.lessons[0].id, id);
  assert.equal(summary.interfaceContracts[0].definition, undefined);
  f.close();
  const reopened = new Store(path.join(f.dir, "workflow.sqlite"));
  t.after(() => reopened.close());
  const nextController = { ...lead, projectId, id: "new-controller" };
  assert.match(knowledgeContext(reopened.read(), nextController), /先核对权限测试/);
  reopened.change(s => knowledgeCommand(s, nextController, "reviewLesson", { taskId, id, status: "retired", evidence: "updated contract" }));
  assert.equal(knowledgeContext(reopened.read(), nextController), "");
});

test("obsolete red workarounds stay auditable but cannot be automatically recalled",()=>{
  const s=setup();
  const legacy={...note,title:"取红提交=git HEAD 快照",lesson:"先备份工作树实现并切回 HEAD 才能 registerChecks"};
  const {id}=knowledgeCommand(s,dev,"remember",legacy);
  const item=s.projects[0].lessons[0];
  item.status="verified";
  assert.equal(knowledgeSummary(s.projects[0]).lessons[0].status,"excluded");
  const read=()=>knowledgeCommand(s,lead,"knowledge",{taskId:"t0",query:id}).lessons[0];
  assert.match(read().excluded,/隔离/);
  assert.equal(item.status,"verified");
  assert.throws(()=>knowledgeCommand(s,lead,"reviewLesson",{taskId:"t0",id,status:"verified",evidence:"old"}),/隔离/);
  assert.throws(()=>knowledgeCommand(s,dev,"remember",{...note,expiresAt:1}),/expiresAt/);
  const tagged=knowledgeCommand(s,dev,"remember",{...note,appliesTo:["module1"],expiresAt:Date.now()+60000});
  const lookup=taskId=>knowledgeCommand(s,lead,"knowledge",{taskId,query:tagged.id}).lessons[0];
  assert.match(lookup("t0").excluded,/路径/);
  assert.equal(lookup("t1").excluded,undefined);
  s.projects[0].lessons[1].expiresAt=1;
  assert.match(lookup("t1").excluded,/到期/);
});
