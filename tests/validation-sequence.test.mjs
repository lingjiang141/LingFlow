import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Store } from "../src/store.mjs";
import { Workflow } from "../src/workflow.mjs";
import { startCheckRunner } from "../src/check-runner.mjs";
import { fixture, reviewedDimensions, reviewedRisk } from "./helpers/evidence-fixture.mjs";

const file = "e2e/new-case.cjs";
const source = "implementation.cjs";
const fixed = "module.exports = 'new';";
const assertion = "require('node:assert/strict').equal(require('../implementation.cjs'),'new');";
const inputs = [file,source];
const checks = ["red","green","full","regression"].map(stage => ({ id:stage, stage,
  argv:["node", file], inputs, covers:stage === "regression" ? [] : ["AC1"],
  ...(stage === "red" && {expectedOutput:"AssertionError"}) }));
async function setup(t, options = {}) {
  const f = await fixture(t, "AssertionError", { testMode:true,checks, ...options });
  f.put(file,assertion);
  const run = (checkId,more={})=>f.call("Dev","check",{taskId:f.taskId,checkId,sequence:true,...more});
  const jobs = ()=>f.store.read().checkJobs;
  async function settle() {
    for(let i=0;i<400;i++){
      if(!jobs().some(j=>["launching","queued"].includes(j.state))) return jobs();
      await delay(50);
    }
    assert.fail("job did not settle");
  }
  return {...f,run,jobs,settle};
}

test("developer explicitly starts two durable groups and only gets terminal notices; evidence never includes gates",async t=>{
  const f = await setup(t);
  const {taskId}=f;
  assert.equal(f.call("Dev","inbox").tasks[0].evidenceProgress.nextAction.args.sequence,true);
  const red=f.run("red");
  assert.equal(red.sequenceStatus.phase,"red");
  assert.deepEqual((await f.settle()).map(j=>j.state),["passed"]);
  const redNotice=f.store.read().notices.find(n=>n.key.startsWith("check:"));
  const beat=state=>f.wf.heartbeat(f.roles.map(role=>({id:role.name,state:role.name==="Dev"?state:"idle",pending:0,jobs:0})),
    redNotice.at+1).deliveries.filter(d=>d.sessionId==="Dev");
  assert.equal(beat("running").length,0);
  const wake=beat("idle");
  assert.equal(wake.length,1);
  assert.ok(f.wf.validWake(wake[0].id,"Dev",wake[0].generation??0).valid);
  f.call("Dev","inbox");
  assert.equal(beat("idle").length,0);
  f.put(source,fixed);
  const green=f.run("green");
  assert.equal(green.sequenceStatus.phase,"candidate");
  assert.equal(f.run("full").jobId,green.jobId);
  const jobs=await f.settle();
  assert.deepEqual(jobs.map(j=>j.check.id),["red","green","full","regression"]);
  assert.ok(jobs.every(j=>j.state==="passed"));
  const terminal=f.store.read().notices.filter(n=>n.key.startsWith("check:"));
  assert.equal(terminal.length,2);
  assert.ok(terminal.every(n=>n.urgentResult===true));
  const status=f.call("Dev","checkStatus",{jobId:green.jobId});
  assert.equal(status.sequenceStatus.index,3);
  const evidence=f.call("Dev","checkStatus",{taskId,fullOnly:true});
  assert.deepEqual(evidence.byAcceptance.AC1,["green","full"]);
  assert.deepEqual(evidence.byRisk["RISK-1"],[]);
  assert.deepEqual(evidence.unmappedRiskIds,["RISK-1"]);
  assert.deepEqual(evidence.regressionGates,[{id:"regression",passed:true}]);
  assert.deepEqual(evidence.missingDeveloperCheckIds,[]);
  f.run("green");
  assert.equal(f.jobs().length,4);
  assert.throws(()=>f.call("Dev","report",{taskId,summary:"invalid",dimensions:Object.fromEntries(["requirements","implementation","system"].map(k=>[k,{state:"pass",evidence:"verified",checkIds:["regression"]}]))}),/checkIds/);
});

test("risk references follow only the checks explicitly mapped to the frozen risk",async t=>{
  const f=await setup(t,{riskItems:[{id:"RISK-1",reason:"availability",impact:"action fails",coveredBy:["AC1"],verifiedBy:["full"]}]});
  f.run("red"); await f.settle();
  f.put(source,fixed);
  f.run("green");
  assert.equal(f.call("Dev","checkStatus",{taskId:f.taskId,fullOnly:true}).writeBlocked,true);
  await f.settle();
  const proof=f.call("Dev","checkStatus",{taskId:f.taskId,fullOnly:true});
  assert.deepEqual(proof.byRisk["RISK-1"],["full"]);
  assert.deepEqual(proof.unmappedRiskIds,[]);
  f.put(source,fixed+" // changed");
  const invalid=f.call("Dev","checkStatus",{taskId:f.taskId,fullOnly:true});
  assert.deepEqual(invalid.byRisk["RISK-1"],[]);
  assert.equal(invalid.regressionGates[0].passed,false);
});

test("a failing green stops automatic execution and never launches full or regression",async t=>{
  const f=await setup(t);
  f.run("red"); await f.settle();
  f.run("green");
  assert.deepEqual((await f.settle()).map(j=>j.state),["passed","failed"]);
  assert.ok(f.jobs()[1].sequenceStopped);
  assert.throws(()=>f.run("full",{sequence:false}),/局部绿/);
});

test("isolate a repeated red after test edits without touching the candidate, including async checks",async t=>{
  const f=await setup(t);
  f.run("red"); await f.settle();
  f.put(source,fixed);
  f.put(file,assertion+" // revised test");
  const result=f.run("red",{sequence:false,async:true});
  assert.ok(result.jobId);
  const red=(await f.settle()).at(-1);
  assert.equal(red.automaticIsolation,true);
  assert.equal(red.receipt.redProofDiagnostics?.verdict,"valid",red.error ?? red.receipt.launchError);
  assert.equal(readFileSync(path.join(f.root,source),"utf8"),fixed);
  f.run("green");
  assert.equal((await f.settle()).at(-1).check.stage,"regression");
  const taskId=f.taskId;
  const dimensions=Object.fromEntries(["requirements","implementation","system"].map(k=>
    [k,{state:"pass",evidence:"Candidate verified against the revised assertion",checkIds:["full"]}]));
  const {candidate}=f.call("Dev","report",{taskId,summary:"Candidate verified",dimensions});
  f.wf.heartbeat(f.roles.map(role=>({id:role.name,state:"idle",pending:0,jobs:0})));
  const review=f.call("Review","inbox").tasks[0];
  assert.deepEqual(review.evidenceReferences.byAcceptance.AC1,["green","full"]);
  f.call("Review","review",{taskId,candidate,verdict:"pass",findings:"Inspected the new case",dimensions,
    riskAssessment:reviewedRisk,testReview:"New assertion exercises the new behavior"});
  const summary={taskId,instructions:"Verify the behavior",decision:{candidate,
    limits:"Isolated fixture",dimensions:reviewedDimensions("full"),
    acceptance:[{id:"AC1",evidence:"Verified",checkIds:["full"]}]}};
  assert.throws(()=>f.call("Lead","summarize",summary),/riskNote/);
  summary.decision.riskNote="Confirmed the new assertion on the exact candidate, verified review coverage";
  f.call("Lead","summarize",summary);
  const preview=f.call("Lead","knowledge",{taskId}).lessons;
  assert.equal(preview.length,1);
  assert.equal(preview[0].status,"technical");
  assert.equal(preview[0].current,true);
  f.call("ui","accept",{taskId,evidence:"Fixture confirmed"});
  const lessons=f.call("Lead","knowledge",{taskId}).lessons;
  assert.equal(lessons.length,1);
  assert.equal(lessons[0].id,preview[0].id);
  assert.equal(lessons[0].status,"verified");
  assert.equal(lessons[0].observation.kind,"isolated-red");
  assert.deepEqual(lessons[0].observation.jobIds,[red.id]);
  assert.equal(lessons[0].current,true);
});

test("change after queuing invalidates the whole sequence before launch",async t=>{
  const f=await setup(t);
  const job=f.run("red");
  f.put(source,fixed);
  assert.equal(f.wf.claimCheck(job.jobId),null);
  assert.equal(f.jobs()[0].state,"stale");
  assert.equal(f.jobs().length,1);
});

test("an older requirement retains single checks and its original red preconditions",async t=>{
  const f=await setup(t,{testMode:false});
  f.store.change(s=>{s.tasks[0].testMode=true;s.requirements[0].testMode=true;});
  assert.throws(()=>f.run("red"),/新版测试票/);
  f.put(source,fixed);
  assert.throws(()=>f.run("red",{sequence:false}),/红阶段必须/);
});

test("two isolated reds use the pinned original; a stop before the next job prevents launch",async t=>{
  const more = checks.slice(0,2).map(c=>({...c,id:c.id+"2",argv:["node","--no-warnings",file]}));
  const f=await setup(t,{checks:[...checks,...more]});
  f.put(source,fixed);
  assert.equal(f.run("red").isolatedRed,true);
  const jobs=await f.settle();
  assert.deepEqual(jobs.map(j=>j.state),["passed","passed"]);
  assert.ok(jobs.every(j=>j.automaticIsolation && j.receipt.redProofDiagnostics?.verdict==="valid"));
  const job=f.run("green");
  f.call("Lead","interveneTask",{taskId:f.taskId,mode:"stop",reason:"pause before launch"});
  assert.equal(f.wf.claimCheck(job.jobId),null);
  assert.equal(f.jobs().at(-1).state,"interrupted");
  assert.equal(f.jobs().length,3);
});

test("a fresh runner with a re-enabled binding resumes queued work on the original pinned candidate exactly once",async t=>{
  const f=await setup(t);
  f.run("red"); await f.settle();
  f.put(source,fixed);
  const job=f.run("green");
  assert.equal(f.run("full").writeBlocked,true);
  f.close();
  const store=new Store(path.join(f.dir,"workflow.sqlite"));
  const wf=new Workflow(store);
  // A service restart disables all members. Respect that switch; only resume
  // the queued sequence if the same binding is enabled before launch.
  const developer=f.roles.find(r=>r.kind==="developer");
  assert.equal(store.read().roles.find(r=>r.id===developer.id).enabled,false);
  wf.call("ui","enable",{roleId:developer.id,enabled:true},"reenable-before-runner");
  const stop=startCheckRunner(wf,f.dir);
  t.after(()=>{stop();store.close();});
  for(let i=0;i<400 && store.read().checkJobs.some(j=>["launching","queued"].includes(j.state));i++) await delay(50);
  const jobs=store.read().checkJobs;
  assert.equal(jobs[1].id,job.jobId);
  assert.deepEqual(jobs.map(j=>[j.check.id,j.state]),checks.map(c=>[c.id,"passed"]));
  assert.equal(store.read().notices.filter(n=>n.key.startsWith("check:")).length,2);
});

test("large ignored inputs permit reuse within one candidate but each check still executes",async t=>{
  const outputs=["web/dist"];
  const preSteps=[{argv:["node","build.cjs"],outputs,timeoutMs:15000}];
  const f=await setup(t,{checks:checks.map(c=>({...c,preSteps,requiredArtifacts:outputs,timeoutMs:30000})),
    initialFiles:{"web/source.txt":"tracked parent",".gitignore":"web/dist/\n.data/\n",
      "build.cjs":"const fs=require('node:fs');fs.mkdirSync('web/dist',{recursive:true});fs.copyFileSync('implementation.cjs','web/dist/actual.cjs');"}});
  f.put(".data/fixture.bin",Buffer.alloc(21*1024*1024,1));
  f.put(file,assertion.replace("../implementation.cjs","../web/dist/actual.cjs"));
  f.run("red"); await f.settle();
  f.put(source,fixed);
  f.run("green");
  const jobs=await f.settle();
  assert.deepEqual(jobs.map(j=>[j.check.id,j.state]),checks.map(c=>[c.id,"passed"]));
  assert.deepEqual(jobs.map(j=>j.receipt.preparation.cacheReason),["cold","cold","hit","hit"]);
  assert.deepEqual(jobs.map(j=>j.receipt.exitCode),[1,0,0,0]);
  assert.equal(new Set(jobs.map(j=>j.receipt.preparation.cacheKey)).size,2);
});
