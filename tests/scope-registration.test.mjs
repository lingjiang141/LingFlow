import assert from "node:assert/strict";
import test from "node:test";
import { fixture, reviewedDimensions } from "./helpers/evidence-fixture.mjs";

test("known files skip empty registration on new and legacy developer-defined tickets",async t=>{
  const entry="src/exam/list.cjs", example="tests/exam/show.test.cjs";
  const f=await fixture(t,"AssertionError",{initialFiles:{[entry]:"module.exports=1;"}});
  const projectId=f.store.read().projects[0].id;
  const member=f.call("ui","addRole",{projectId,kind:"developer",name:"Second"});
  const binding=f.wf.request({roleId:member.id,sessionId:"Second",cwd:f.root});
  f.call("ui","confirmBinding",{requestId:binding.id});
  f.call("ui","enable",{roleId:member.id,enabled:true});
  f.wf.heartbeat(f.store.read().roles.map(role=>({id:role.name,state:"idle",pending:0,jobs:0})));
  f.call("ui","setTestMode",{projectId,enabled:true});
  const {id:requirementId}=f.call("Lead","approve",{text:"展示已有列表",source:"本轮已确认"});
  const file=".lingflow/planning/issues/EXAM-01.md";
  const contract={ticket:"EXAM-01",requiredWrites:[entry],requiredTestWrites:[example],requiredAcceptance:["AC-1"],
    scopePolicy:{allow:["src/exam","tests/exam"]},developerChecks:true};
  const probe={id:"probe",stage:"independent",inputs:[entry],covers:["AC-1"],
    argv:["node","-e","require('node:assert/strict').equal(require('./src/exam/list.cjs'),2)"]};
  const markdown=["# 票 EXAM-01：展示列表","","## 需求与 AC","**AC-1** 返回列表。","","## riskAssessment","等级：medium","",
    "```lingflow-contract",JSON.stringify(contract),"```","```lingflow-checks",JSON.stringify({checks:[probe]}),"```"].join("\n");
  const saved=f.call("Lead","saveTicket",{requirementId,file,markdown});
  assert.equal(saved.state,"saved",JSON.stringify(saved.violations));
  const sources={spec:"spec.md",attempts:"attempts.md",tickets:[file]};
  f.call("Lead","planIntake",{requirementId,sources});
  const schema=f.call("Lead","schema",{command:"dispatchPlan",requirementId,...sources,developerIds:{"EXAM-01":member.id}});
  assert.equal(schema.state,"valid",JSON.stringify(schema.violations));
  const plan=schema.args;
  const preview=f.call("Lead","previewPlan",plan);
  assert.ok(!preview.tickets[0].scopePending);
  const {tasks:[{taskId}]}=f.call("Lead","dispatchPlan",plan);
  const get=s=>s.tasks.find(t=>t.id===taskId);
  const inbox=()=>get(f.call("Second","inbox"));
  assert.equal(inbox().evidenceProgress.nextAction.command,"registerChecks");
  assert.equal(get(f.store.read()).baseline.initialTests[example],null);
  assert.deepEqual(inbox().scopeGuide.registration.acceptanceIds,["AC-1"]);
  assert.equal(inbox().scopeGuide.registration.independent[0].id,"probe");
  assert.ok(!get(f.store.read()).scopePending);
  f.store.change(s=>{get(s).scopePending=true;});
  assert.equal(inbox().scopePending,false);
  assert.equal(inbox().scopeGuide.command,"registerChecks");
  f.put(entry,"module.exports=2;");
  const q=f.call("Second","question",{taskId,text:"需新增辅助文件吗？",scopeRequest:{writes:["src/exam/helper.cjs"]}});
  assert.equal(q.scopeCheck.state,"needs-review");
  assert.match(q.scopeCheck.reason,/保持原取红实现/);
  assert.equal(q.scopeCheck.approvalAction,undefined);
  const reply=f.call("Lead","answer",{taskId,questionId:q.questionId,text:"按原方案继续。"});
  assert.equal(reply.scopeCheck.state,"needs-review");
  f.put(entry,"module.exports=1;");
  assert.equal(f.call("Lead","diagnoseTask",{taskId}).nextAction.command,"registerChecks");
  const checks=["red","green","full"].map(stage=>({id:stage,stage,argv:["node",example],inputs:[entry,example],
    covers:["AC-1"],...(stage==="red"&&{expectedOutput:"AssertionError"})}));
  assert.equal(f.call("Second","registerChecks",{taskId,checks}).state,"stored");
  assert.ok(!get(f.store.read()).scopePending);
  assert.equal(get(f.store.read()).scopeGrants?.length ?? 0,0);
  assert.equal(inbox().evidenceProgress.stage,"red");
});

for (const widened of [false, true]) test(widened ?
  "a prior controller grant keeps the frozen red baseline verifiable during automatic registration" :
  "a new test-mode ticket registers files before checks and reaches trial with real developer and independent evidence", async t => {
  const entry = "src/exams/list.cjs", helper = "src/exams/visible.cjs", data = "tests/exams/rows.cjs";
  const example = "tests/exams/check-list.cjs";
  const outside = "src/shared/display.cjs";
  const f = await fixture(t, "AssertionError", { initialFiles: {
    [outside]: "module.exports = String;",
    [entry]: "module.exports = require('./visible.cjs');",
    [helper]: "module.exports = rows => rows;",
    [data]: "module.exports = [{student:1},{student:2}];",
  } });
  const projectId = f.store.read().projects[0].id;
  const member = f.call("ui", "addRole", { projectId, kind: "developer", name: "Second" });
  const binding = f.wf.request({ roleId: member.id, sessionId: "Second", cwd: f.root });
  f.call("ui", "confirmBinding", { requestId: binding.id });
  f.call("ui", "enable", { roleId: member.id, enabled: true });
  f.wf.heartbeat(f.store.read().roles.map(role => ({ id: role.name, state: "idle", pending: 0, jobs: 0 })));
  f.call("ui", "setTestMode", { projectId, enabled: true });
  const { id: requirementId } = f.call("Lead", "approve", { text: "学生可查询本人成绩", source: "用户确认本轮" });
  f.call("Lead", "setScopeModule", { requirementId, name: "考试", allow: ["src/exams", "tests/exams", "implementation.cjs"] });
  const file = ".lingflow/planning/issues/EXAM-01.md";
  const contract = { ticket: "EXAM-01", requiredWrites: [entry], requiredTestWrites: [], requiredAcceptance: ["AC-1"],
    developerChecks: true, scopePolicy: { module: "考试" } };
  const probe = { id: "probe", stage: "independent", inputs: [entry, helper], covers: ["AC-1"],
    argv: ["node", "-e", "require('node:assert/strict').deepEqual(require('./src/exams/list.cjs')([{student:3}],4),[])"] };
  const markdown = [
    "# 票 EXAM-01：学生成绩列表", "", "## 需求与 AC", "**AC-1** 查询只返回本人的成绩。", "",
    "## riskAssessment", "等级：medium", "",
    "```lingflow-contract", JSON.stringify(contract), "```",
    "```lingflow-checks", JSON.stringify({ checks: [probe] }), "```",
  ].join("\n");
  const saved = f.call("Lead", "saveTicket", { requirementId, file, markdown });
  assert.equal(saved.state, "saved", JSON.stringify(saved.violations));
  const sources = { spec: "spec.md", attempts: "attempts.md", tickets: [file] };
  f.call("Lead", "planIntake", { requirementId, sources });
  f.call("ui", "setTestMode", { projectId, enabled: false });
  const plan = f.call("Lead", "schema", { command: "dispatchPlan", requirementId, ...sources,
    developerIds: { "EXAM-01": member.id } });
  assert.equal(plan.state, "valid", JSON.stringify(plan.violations));
  assert.equal(f.call("Lead", "previewPlan", plan.args).tickets[0].scopePending, true);
  const { tasks: [{ taskId }] } = f.call("Lead", "dispatchPlan", plan.args);
  const task = () => f.store.read().tasks.find(item => item.id === taskId);
  const inbox = () => f.call("Second", "inbox").tasks.find(item => item.id === taskId);
  assert.equal(inbox().evidenceProgress.nextAction.command, "registerScope");
  assert.equal(inbox().scopeGuide.command, "registerScope");
  assert.equal(f.call("Lead", "diagnoseTask", { taskId }).nextAction.command, "registerScope");
  assert.deepEqual(task().writes, [entry]);
  if (widened) {
    f.wf.heartbeat(f.store.read().roles.map(role => ({ id: role.name, state: role.id === member.id ? "running" : "idle", pending: 0, jobs: 0 })));
    f.call("Lead","reviseSchedule",{taskId,writes:[entry,outside],reason:"核对共享显示函数的归属"});
    assert.equal(task().redBaseline.head, task().baseline.head);
  }
  const checks = ["red", "green", "full"].map(stage => ({
    id: stage, stage, argv: ["node", example], inputs: [example, data, entry, helper, ...(widened ? [outside] : [])], covers: ["AC-1"],
    ...(stage === "red" && { expectedOutput: "AssertionError" }),
  }));
  assert.throws(() => f.call("Second", "registerChecks", { taskId, checks }), /registerScope/);
  const request = { taskId, reason: "定位到列表筛选函数和测试数据", reads: [data], writes: [entry,helper], testWrites: [example] };
  if (!widened) {
    const waiting=f.call("Second","registerScope",{...request,writes:["implementation.cjs"]});
    assert.equal(waiting.state,"waiting");
    assert.equal(task().scopeWait.peerId,f.taskId);
  }
  const result = f.call("Second", "registerScope", request, "initial-grant");
  assert.ok(!task().scopeWait,"a revised request must release the superseded wait");
  assert.ok(!task().writes.includes("implementation.cjs"));
  assert.equal(result.state, "applied", JSON.stringify(result));
  assert.deepEqual(f.call("Second", "registerScope", request, "initial-grant"), result);
  assert.equal(task().scopeGrants.length, 1);
  assert.deepEqual(task().verification.testWrites, [example]);
  assert.equal(f.call("Second","registerScope",request).unchanged,true);
  assert.equal(task().scopeGrants.length,1);
  assert.equal(inbox().evidenceProgress.nextAction.command, "registerChecks");
  const incomplete = checks.map(check => check.stage === "full" ? { ...check, inputs: [entry, helper] } : check);
  assert.throws(() => f.call("Second", "registerChecks", { taskId, checks: incomplete }), /full/);
  assert.equal(f.call("Second", "registerChecks", { taskId, checks }).state, "stored");
  f.put(example, "const rows=require('./rows.cjs');" +
    "require('node:assert/strict').deepEqual(require('../../src/exams/list.cjs')(rows,1),[rows[0]]);");
  const run = (stage, actor = "Second") => f.run(stage, false, actor, taskId);
  const red = await run("red");
  assert.equal(red.state, "passed", red.error);
  assert.equal(red.receipt.failureOutputSeen, true);
  f.put(helper, "module.exports = (rows, id) => rows.filter(row => row.student === id);");
  for (const stage of ["green", "full"]) {
    const job = await run(stage);
    assert.equal(job.state, "passed", job.error);
  }
  const dimensions = Object.fromEntries(["requirements", "implementation", "system"].map(key =>
    [key, { state: "pass", evidence: "双用户样例中仅返回本人记录", checkIds: ["full"] }]));
  assert.equal(f.call("Second", "report", { taskId, summary: "已按学生筛选", dimensions }).state, "stored");
  assert.equal((await run("probe", "Lead")).state, "passed");
  const resultSummary = f.call("Lead", "summarize", { taskId, instructions: "学生查询自己的成绩列表", decision: {
    candidate: task().candidate, limits: "未验证真实浏览器", dimensions: reviewedDimensions("probe"),
    testReview: "已核对两个学生测试及无本人记录时返回空数组的独立探针",
    acceptance: [{ id: "AC-1", evidence: "其他学生的记录不可见", checkIds: ["probe"] }],
  } });
  assert.equal(resultSummary.state, "awaiting_user");
  assert.equal(task().state, "trial");
  assert.equal(task().testMode, true);
  assert.equal(f.store.read().tasks.find(item => item.id === f.taskId).state, "assigned");
  const comparison = f.wf.workbenchSummary(projectId).modeComparison;
  assert.equal(comparison.standard.pending, 1);
  assert.equal(comparison.test.completed, 1);
  assert.equal(comparison.test.completionMs.tickets, 1);
  assert.equal(comparison.test.automaticGrants.value, 1);
  assert.equal(comparison.test.manualGrants.value, widened ? 1 : 0);
});
