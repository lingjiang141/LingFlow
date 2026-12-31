import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fixture } from "./helpers/evidence-fixture.mjs";
import { dshWakeSummary, wakeSummary } from "../src/wake-card.mjs";

const extra = ["reports/repository.ts", "web/reportExport.ts"];
const impl = "implementation.cjs";
const current = "module.exports = 'new';";
const reason = "核对新增文件来源、当前实现、原测试断言以及取红提交";
async function scenario(t, options = {}) {
  const f = await fixture(t, "AssertionError", {
    existingTest:"// old assertion",
    initialFiles:Object.fromEntries(extra.map(file => [file, "// old"])), ...options
  });
  const {taskId, testFile} = f;
  const ticket = () => f.store.read().tasks[0];
  const checks = ticket().verification.checks.map(({inputs, ...rest}) => rest);
  f.store.change(s => {
    s.requirements[0].testMode = true;
    const task = s.tasks[0];
    Object.assign(task, {testMode:true, scopePolicy:{allow:[impl,"reports","web/reportExport.ts","e2e"]},
      developerChecksPending:true});
    task.verification.checks = [];
  });
  const call = who => (command, args={}) => f.call(who, command, {taskId, ...args});
  const dev = call("Dev"), lead = call("Lead");
  function edit() {
    f.put(impl, current);
    for (const file of extra) f.put(file, "// new");
    f.put(testFile, "require('node:assert/strict').equal(require('../implementation.cjs'),'new');");
  }
  function heartbeat() {
    f.wf.heartbeat(f.roles.map(r=>({id:r.name,state:"idle",pending:0,jobs:0})));
  }
  return {...f, dev, lead, ticket, checks, edit, heartbeat};
}

test("early edits across approved files, original tests and implementation need one review on the same ticket", async t => {
  const f = await scenario(t);
  f.edit();
  const first = f.dev("diagnoseTask");
  assert.equal(first.nextAction.command, "yieldForSchedule", first.reason);
  assert.deepEqual(first.registrationReview.addedWrites, extra);
  assert.equal(first.registrationReview.implementationChanged, true);
  assert.deepEqual(first.registrationReview.changedTests, [f.testFile]);
  assert.equal(first.registrationReview.redBaselineHead, f.ticket().baseline.head);
  const afterDiagnosis=f.call("Dev","inbox").tasks[0];
  assert.equal(afterDiagnosis.evidenceProgress.nextAction.command,"yieldForSchedule");
  assert.equal(afterDiagnosis.scopeGuide.command,"yieldForSchedule");
  assert.equal(afterDiagnosis.evidencePlan.registerFirst,undefined);
  assert.throws(()=>f.dev("registerScope", {writes:extra,reason}), e=>e.nextAction?.command==="yieldForSchedule");
  const paused = f.dev(first.nextAction.command, first.nextAction.args);
  assert.equal(paused.state, "paused");
  assert.equal(paused.controllerNotified, true);
  f.heartbeat();
  const review = f.lead("diagnoseTask");
  const action = review.nextAction;
  assert.equal(action.command, "reviseSchedule");
  assert.match(action.args.recoverRegistration, /^[a-f0-9]{64}$/);
  const response = f.lead(action.command, {...action.args, reason});
  assert.equal(response.resumed, true);
  assert.deepEqual(response.addedWrites, extra);
  assert.equal(response.nextAction.command, "registerChecks");
  f.heartbeat();
  assert.equal(f.ticket().scheduleHistory.length, 1);
  assert.equal(f.ticket().questions.length, 0);
  assert.equal(f.dev("registerChecks",{checks:f.checks}).isolatedRed,true);
  assert.equal((await f.run("red")).redEvidenceValid, true);
  assert.equal(readFileSync(join(f.root,impl),"utf8"),current);
  assert.equal((await f.run("green")).state, "passed");
});

test("a registration review cannot claim other files or accept bytes changed since diagnosis",async t=>{
  const f=await scenario(t);
  f.edit();
  f.dev("yieldForSchedule",{reason});
  f.heartbeat();
  const {args}=f.lead("diagnoseTask").nextAction;
  assert.ok(args.recoverRegistration);
  const before=f.ticket().writes;
  assert.throws(()=>f.dev("reviseSchedule",{...args,reason}),/主控/);
  assert.throws(()=>f.lead("reviseSchedule",{...args,writes:["not-owned.ts"],reason}),/参数/);
  f.put(extra[0],"changed since review");
  assert.throws(()=>f.lead("reviseSchedule",{...args,reason}),/重新 diagnoseTask/);
  assert.deepEqual(f.ticket().writes,before);
  assert.equal(f.ticket().state,"paused");
  const after=f.lead("diagnoseTask").nextAction;
  assert.notEqual(after.args.recoverRegistration,args.recoverRegistration);
  f.store.change(s=>{s.tasks[0].scopePolicy.deny=[extra[0]];});
  assert.equal(f.lead("diagnoseTask").registrationReview,undefined);
  assert.throws(()=>f.lead("reviseSchedule",{...after.args,reason}),/失效/);
  f.store.change(s=>{
    const original=s.tasks[0];
    delete original.scopePolicy.deny;
    s.tasks.push({...original,id:"queued-peer",ticketKey:"OTHER",state:"queued",writes:[extra[1]],ownedDirty:[],assignee:null});
  });
  assert.equal(f.lead("diagnoseTask").registrationReview,undefined);
  assert.throws(()=>f.lead("reviseSchedule",{...after.args,reason}),/失效/);
  assert.equal(f.ticket().state,"paused");
});

test("check registration reports missing browser declarations together with ownership and baseline problems",async t=>{
  const f=await scenario(t,{testFile:"tests/retake.test.cjs"});
  f.edit();
  f.put(f.testFile, "const test = require('@playwright/test');");
  assert.deepEqual(f.call("Dev","inbox").tasks[0].scopeGuide.registration.browserE2ERequired,[f.testFile]);
  assert.throws(()=>f.dev("registerChecks",{checks:f.checks}),error=>{
    assert.equal(error.nextAction?.command,"yieldForSchedule",error.message);
    assert.match(error.message,/browserE2E/);
    assert.ok(error.violations.some(issue=>issue.path.includes("browserE2E")));
    assert.deepEqual(error.registrationReview.changedTests,[f.testFile]);
    return true;
  });
  assert.equal(f.ticket().developerChecksPending,true);
  assert.ok(extra.every(p=>!f.ticket().writes.includes(p)));
});

test("one pending action across scope guide, evidence and notices, including isolated red with no recipe",async t=>{
  const f=await scenario(t);
  const initial=f.call("Dev","inbox").tasks[0];
  assert.equal(initial.evidenceProgress.nextAction.command,"registerChecks");
  assert.equal(initial.evidenceProgress.writeBlocked,true);
  assert.match(initial.evidenceProgress.message,/先登记|先 registerChecks/);
  assert.match(initial.evidenceProgress.message,/新增|额外/);
  f.edit();
  f.dev("yieldForSchedule",{reason});
  f.heartbeat();
  const action=f.lead("diagnoseTask").nextAction;
  const receipt=f.lead(action.command,{...action.args,reason});
  assert.doesNotMatch(receipt.instruction,/直接执行 check/);
  f.heartbeat();
  const inbox=f.call("Dev","inbox");
  const task=inbox.tasks[0];
  const dispatch=inbox.notices.find(n=>n.key.startsWith("dispatch:"));
  assert.ok(dispatch);
  for (const summary of [dshWakeSummary,wakeSummary]) {
    const text = summary([dispatch],[task],[],f.roles);
    assert.match(text,/registerChecks/);
    assert.doesNotMatch(text,/直接执行 check/);
  }
  assert.match(dispatch.summary,/registerChecks/);
  assert.doesNotMatch(dispatch.summary,/直接执行 check|使用该提交的实现快照/);
  assert.equal(task.evidenceProgress.nextAction.command,"registerChecks");
  assert.equal(task.evidencePlan.registerFirst.command,"registerChecks");
  assert.equal(task.scopeGuide.command,"registerChecks");
  assert.doesNotMatch(task.evidencePlan.instruction,/直接执行 check/);
  assert.equal(f.dev("diagnoseTask").nextAction.command,"registerChecks");
  f.store.change(s=>{s.tasks[0].redBaselinePending=true;});
  const blocked=f.call("Dev","inbox").tasks[0];
  assert.equal(blocked.evidenceProgress.nextAction.command,"diagnoseTask");
  assert.equal(blocked.scopeGuide.command,"diagnoseTask");
  assert.equal(blocked.evidencePlan.registerFirst,undefined);
  assert.doesNotMatch(blocked.evidencePlan.instruction,/直接执行 check/);
});

test("an unread pause and a blocking question share one alert, while a new question remains visible",async t=>{
  const f=await scenario(t);
  f.dev("yieldForSchedule",{reason:"核对导出文件"});
  const ask=f.dev("question",{blocking:true,text:"是否保留已写好的导出文件？"});
  const another=f.dev("question",{blocking:true,text:"统计口径需要拆行吗？"});
  const inbox=f.call("Lead","inbox");
  const notices=inbox.notices.filter(n=>n.taskId===f.taskId);
  assert.equal(notices.length,2);
  assert.ok(notices.some(n=>n.key==="question:"+another.questionId));
  const paired=notices.find(n=>n.key==="question:"+ask.questionId);
  assert.match(paired.summary,/核对导出文件/);
  assert.match(paired.summary,/是否保留/);
  assert.equal(f.ticket().questions.length,2);
  assert.equal(f.ticket().questions.filter(q=>q.answer).length,0);
});

test("test ticket progress ages out on a real transition, preserving prior text for inspection",async t=>{
  const f=await scenario(t);
  f.dev("progress",{text:"等待主控确认范围"});
  f.dev("registerChecks",{checks:f.checks});
  const inspected=f.dev("inspect");
  assert.equal(inspected.progress,undefined);
  assert.equal(f.ticket().previousProgress.text,"等待主控确认范围");
  f.dev("progress",{text:"继续准备新的测试"});
  assert.equal(f.ticket().progress,"继续准备新的测试");
});

test("a stale receipt for a previous commit cannot mask newly modified, currently unowned files",async t=>{
  const f=await scenario(t);
  f.store.change(s=>{
    s.projects[0].foreignFileVersions = {[extra[0]]:{taskId:"old-ticket",head:"a".repeat(40),branch:"master",sha256:"b".repeat(64)}};
  });
  f.edit();
  const diagnosis=f.dev("diagnoseTask");
  assert.deepEqual(diagnosis.registrationReview?.addedWrites,extra);
  assert.equal(diagnosis.nextAction.command,"yieldForSchedule");
});

test("after an earlier foreign confirmation only explicitly requested unowned files can join the review",async t=>{
  const f=await scenario(t);
  f.edit();
  const {files}=f.dev("diagnoseTask").registrationReview;
  f.lead("confirmForeignDirty",{expectedHead:f.ticket().baseline.head,reason,
    confirmForeignDirty:Object.fromEntries(extra.map(file=>[file,{taskId:null,sha256:files[file]}]))});
  assert.ok(extra.every(file=>!f.ticket().writes.includes(file)));
  let pause;
  assert.throws(()=>f.dev("registerScope",{writes:[extra[0]],reason}),error=>{
    pause=error.nextAction;
    return pause?.command==="yieldForSchedule";
  });
  assert.deepEqual(pause.args.registrationWrites,[extra[0]]);
  assert.equal(f.dev(pause.command,pause.args).state,"paused");
  f.heartbeat();
  const review=f.lead("diagnoseTask");
  assert.deepEqual(review.registrationReview.addedWrites,[extra[0]]);
  assert.deepEqual(review.registrationReview.previouslyConfirmed,[extra[0]]);
  const outcome=f.lead("reviseSchedule",{...review.nextAction.args,reason});
  assert.deepEqual(outcome.addedWrites,[extra[0]]);
  assert.ok(!f.ticket().writes.includes(extra[1]));
  assert.equal(f.ticket().registrationRequest,undefined);
  f.heartbeat();
  assert.equal(f.dev("registerChecks",{checks:f.checks}).state,"stored");
});

test("a clean expansion before editing keeps the zero-interruption registration path",async t=>{
  const f=await scenario(t);
  assert.equal(f.dev("registerScope",{writes:extra,reason}).state,"applied");
  assert.equal(f.dev("registerChecks",{checks:f.checks}).state,"stored");
  f.put(f.testFile,"require('node:assert/strict').equal(require('../implementation.cjs'),'new');");
  assert.equal((await f.run("red")).redEvidenceValid,true);
  f.edit();
  assert.equal((await f.run("green")).state,"passed");
  assert.equal(f.ticket().questions.length,0);
  assert.equal(f.ticket().scheduleHistory?.length ?? 0,0);
});

test("classic tickets do not opt into merged alerts or registration recovery",async t=>{
  const f=await fixture(t);
  const {taskId}=f;
  f.call("Dev","progress",{taskId,text:"classic progress"});
  f.call("Dev","yieldForSchedule",{taskId,reason});
  f.call("Dev","question",{taskId,text:"请核对原方案",blocking:true});
  const alerts=f.call("Lead","inbox").notices.filter(n=>n.taskId===taskId);
  assert.equal(alerts.length,2);
  assert.equal(f.store.read().tasks[0].progress,"classic progress");
  assert.throws(()=>f.call("Lead","reviseSchedule",{taskId,recoverRegistration:"a".repeat(64),reason}),/测试票/);
});
