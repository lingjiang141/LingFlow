import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "./helpers/evidence-fixture.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const implementation = "implementation.cjs";
async function trial(t,options={}) {
  const f=await fixture(t,"AssertionError",options);
  f.store.change(s=>{
    s.requirements[0].testMode=true;
    Object.assign(s.tasks[0],{testMode:true,scopePolicy:{allow:[implementation,"e2e"]}});
  });
  return f;
}
test("manual historical red uses a private tree for registration and checking, never asks to swap the working file",async t=>{
  const current="module.exports = 'new';";
  const f=await trial(t,{ownedDirty:{[implementation]:current}});
  const {taskId}=f;
  const {checks}=f.store.read().tasks[0].verification;
  f.store.change(s=>{
    const task=s.tasks[0];
    task.developerChecksPending=true;
    task.verification.checks=[];
  });
  const head=f.store.read().tasks[0].baseline.head;
  f.call("Lead","reviseSchedule",{taskId,realignRedBaseline:true,expectedHead:head,redBaselineHead:head,reason:"original implementation"});
  const registration=f.call("Dev","registerChecks",{taskId,checks});
  assert.equal(registration.isolatedRed,true);
  f.put(f.testFile,"require('node:assert/strict').equal(require('../implementation.cjs'),'new');");
  const queued=f.call("Dev","check",{taskId,checkId:"red"});
  assert.equal(queued.writeBlocked,true);
  assert.match(queued.instruction,/停写/);
  const status=args=>f.call("Dev","checkStatus",args);
  assert.equal(status({jobId:queued.jobId}).writeBlocked,true);
  assert.equal(status({taskId})[0].writeBlocked,true);
  assert.equal(status({taskId,fullOnly:true}).writeBlocked,true);
  assert.equal(f.call("Dev","inbox").tasks.find(x=>x.id===taskId).evidenceProgress.writeBlocked,true);
  const job=await f.run("red");
  assert.equal(job.state,"passed",job.error);
  assert.equal(job.receipt.redProofDiagnostics.verdict,"valid");
  assert.equal(readFileSync(join(f.root,implementation),"utf8"),current);
  assert.ok(f.store.read().notices.some(n=>n.key==="check:"+job.id+":passed" && n.summary.includes("红证据有效")));
  assert.equal((await f.run("green")).state,"passed");
  const ids=status({taskId,fullOnly:true});
  assert.deepEqual(ids.checkIds,["green"]);
  assert.deepEqual(ids.byAcceptance.AC1,["green"]);
});

test("same unresolved question reuses one notice, retains escalation, new evidence remains separate",async t=>{
  const f=await trial(t), taskId=f.taskId;
  const ask=(text,blocking=false)=>f.call("Dev","question",{taskId,text,blocking});
  const a=ask("需要保留旧月份吗？");
  assert.equal(ask("需要保留旧月份吗？").questionId,a.questionId);
  const raised=ask("需要保留旧月份吗？",true);
  assert.equal(raised.questionId,a.questionId);
  assert.equal(raised.blocking,true);
  assert.equal(f.store.read().tasks[0].questions.length,1);
  assert.equal(f.store.read().notices.filter(n=>n.key==="question:"+a.questionId).length,1);
  assert.notEqual(ask("旧月份没有记录，是否沿用历史成绩？").questionId,a.questionId);
  f.call("Lead","answer",{taskId,questionId:a.questionId,text:"保留"});
  assert.notEqual(ask("需要保留旧月份吗？").questionId,a.questionId);
});

test("early creation of a frozen missing test can proceed, altered original assertions require a single decision",async t=>{
  for(const existingTest of [undefined,"// previous assertions"]) {
    const f=await trial(t,{existingTest});
    const {taskId,testFile}=f;
    const checks=f.store.read().tasks[0].verification.checks.map(({inputs, ...rest})=>rest);
    f.store.change(s=>{
      const task=s.tasks[0];
      task.developerChecksPending=true;
      task.verification.checks=[];
      task.baseline.initialTests={[testFile]:existingTest ? "old" : null};
    });
    f.put(testFile,"require('node:assert/strict').equal(require('../implementation.cjs'),'new');");
    if (existingTest) {
      assert.throws(()=>f.call("Dev","registerChecks",{taskId,checks}),/既有测试/);
      const diagnosis=f.call("Dev","diagnoseTask",{taskId});
      assert.equal(diagnosis.problem,"existing-tests");
      assert.equal(diagnosis.nextAction.command,"yieldForSchedule");
      assert.equal(diagnosis.actionRequired.args.refreshBaseline,true);
      const stats = f.wf.workbenchSummary(f.store.read().projects[0].id).modeComparison.test;
      assert.equal(stats.checkRegistrations.failed.value,1);
      const pause=diagnosis.nextAction, refresh=diagnosis.actionRequired;
      assert.equal(f.call("Dev",pause.command,pause.args).state,"paused");
      f.call("Lead",refresh.command,{...refresh.args,reason:"Reviewed old assertions and the new test"});
      f.wf.heartbeat(f.roles.map(role=>({id:role.name,state:"idle",pending:0,jobs:0})));
      assert.equal(f.call("Dev","registerChecks",{taskId,checks}).state,"stored");
      assert.equal(f.store.read().tasks.length,1);
    } else {
      const response=f.call("Dev","registerChecks",{taskId,checks});
      assert.equal(response.state,"stored");
      assert.equal(response.warnings.filter(w=>w.message?.includes("补齐")).length,3);
      assert.ok(f.store.read().tasks[0].verification.checks.every(c=>c.inputs.includes(testFile)));
    }
  }
});

test("registration derives build outputs only for explicitly built ignored artifacts in the same package",async t=>{
  const {buildArtifact,prepareRecipes}=await import("../src/trial-checks.mjs");
  const f=await trial(t,{initialFiles:{".gitignore":"apps/web/dist/\napps/other/dist/\n"}});
  const task={writes:["apps/web/src/view.ts"],reads:[],scopePolicy:{allow:["apps/web/src"]},ticketContract:{checkResources:["port:4174"]}};
  const warnings=[];
  const [check]=prepareRecipes(task,[{id:"build",stage:"full",inputs:[...task.writes,"apps/web/dist"],
    requiredArtifacts:["apps/web/dist"],preSteps:[{argv:["npm","run","build"]}]}],warnings);
  assert.deepEqual(check.inputs,task.writes);
  assert.deepEqual(check.resources,["port:4174"]);
  const git={tracked:new Set(),dirty:[]};
  assert.equal(buildArtifact(f.root,task,git,check,"apps/web/dist"),true);
  assert.equal(buildArtifact(f.root,task,git,check,"apps/web/src"),false);
  const make=file=>buildArtifact(f.root,task,git,{preSteps:[{outputs:[file]}]},file);
  assert.equal(make("apps/other/dist"),false);
  assert.equal(make("apps/web/out"),false);
  git.tracked.add("apps/web/dist/owned.js");
  assert.equal(make("apps/web/dist"),false);
});

test("scoped check registration pins authorized extra reads atomically and does not promote them to writes",async t=>{
  const file="e2e/input.cjs";
  const f=await trial(t,{initialFiles:{[file]:"module.exports=1;"}});
  const taskId=f.taskId;
  const checks=f.store.read().tasks[0].verification.checks;
  f.store.change(s=>{
    s.tasks[0].developerChecksPending=true;
    s.tasks[0].verification.checks=[];
  });
  const extra=file=>checks.map(check=>({...check,inputs:[...check.inputs,file]}));
  assert.throws(()=>f.call("Dev","registerChecks",{taskId,checks:extra("config/private.env")}),/超出|预授权|保护/);
  assert.deepEqual(f.store.read().tasks[0].reads,[]);
  f.store.change(s=>{s.tasks[0].baseline.initialTests={[f.testFile]:null};});
  f.put(f.testFile,"// new test written before registration");
  const response=f.call("Dev","registerChecks",{taskId,checks:extra(file)});
  assert.deepEqual(response.addedReads,[file]);
  const after=f.store.read().tasks[0];
  assert.ok(after.reads.includes(file));
  assert.ok(!after.writes.includes(file));
});
