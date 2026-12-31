import assert from "node:assert/strict";
import test from "node:test";
import { fixture, reviewedDimensions } from "./helpers/evidence-fixture.mjs";
import { wakeDelay } from "../src/wake-policy.mjs";
import { enhanced, mergeOwnershipReport, ownershipIssue, selectReviewer } from "../src/round-automation.mjs";
import { bindBehaviorCases, freezeBehaviorCases, checkBehaviorCases } from "../src/behavior-cases.mjs";

const mode={testMode:true,validationVersion:1,automationVersion:1};
test("only terminal urgent notices bypass normal coalescing, suppressed notices stay quiet",()=>{
  const delay=(extra)=>wakeDelay([{key:"check:x:passed",at:100,...extra}],{seenContextRevision:2},200);
  assert.equal(delay({}),24900);
  assert.equal(delay({urgentResult:true}),0);
  assert.equal(delay({urgentResult:true,suppress:true}),Infinity);
  assert.equal(delay({urgentResult:true,silent:true}),24900);
});

test("review scheduling balances only eligible peers and rotates after repeated returns",()=>{
  const eligible=[{id:"busy"},{id:"other"}], task={...mode,projectId:"p",reviews:[]};
  const state={tasks:[task,{projectId:"p",reviews:[{reviewerId:"busy",at:1}]}]};
  assert.equal(selectReviewer(state,task,eligible).id,"other");
  assert.equal(selectReviewer(state,{...task,automationVersion:undefined},eligible).id,"busy");
  task.reviews=[2,3].map(at=>({reviewerId:"other",verdict:"changes",at}));
  assert.equal(selectReviewer(state,task,eligible).id,"busy");
  assert.equal(selectReviewer(state,task,[eligible[1]]).id,"other");
});

test("only one exact ownership issue shares a notification, never a new risk or a changed file",()=>{
  const question={id:"q",from:"d",blocking:true,text:"a.gd 票外未归属"};
  const task={...mode,revision:1,developerId:"d",questions:[question]};
  const report={developerId:"d",blocker:"归属 a.gd"};
  const diagnostic={outsideOwnership:{files:[{file:"a.gd",sha256:"old"}]},
    nextAction:{command:"confirmForeignDirty",args:{expectedHead:"head"}}};
  question.ownershipIssue=ownershipIssue(task,question,()=>diagnostic);
  assert.equal(mergeOwnershipReport(task,report,diagnostic).waitForNotice,true);
  assert.equal(mergeOwnershipReport(task,{...report,openItems:["risk"]},diagnostic),undefined);
  for(const blocker of ["归属 a.gd，另数据库无法启动","归属 a.gd b.gd","归属 beta.gd"])
    assert.equal(mergeOwnershipReport(task,{...report,blocker},diagnostic),undefined);
  diagnostic.outsideOwnership.files[0].sha256="new";
  assert.equal(mergeOwnershipReport(task,report,diagnostic),undefined);
  question.answer="ok";
  const retry={nextAction:{command:"check"}};
  assert.equal(mergeOwnershipReport(task,report,retry),undefined);
  question.ownershipConfirmed=true;
  assert.equal(mergeOwnershipReport(task,report,retry).resolved,true);
  task.revision++;
  assert.equal(mergeOwnershipReport(task,report,retry),undefined);
});

test("behavior checks require exact version, input and actual output from each assigned full log",()=>{
  const input={hp:8}, row={id:"hp",input,expected:0};
  const keys=["A","B","C"], full={stage:"full",id:"verify"};
  const contract={provider:"A",consumers:["B"],integration:"C",version:3,key:"combat",
    requirementId:"r",behaviorCases:freezeBehaviorCases([row],keys)};
  const project={interfaceContracts:[contract]};
  const task={...mode,requirementId:"r",ticketKey:"A",verification:{checks:[full]}};
  assert.throws(()=>freezeBehaviorCases([{...row,checks:{A:"verify"}}],keys),/checks/);
  assert.throws(()=>freezeBehaviorCases([row,row],keys),/唯一/);
  const bound=bindBehaviorCases(project,task,full);
  assert.equal(bound.length,1);
  const line=more=>"LINGFLOW_CASE "+JSON.stringify({contract:"combat",version:3,id:"hp",input,actual:0,...more});
  for(const s of ["passed",line({version:2}),line({input:8}),line({actual:"0"}),line()+"\n"+line(),"LINGFLOW_CASE {"]) {
    const receipt={};
    assert.equal(checkBehaviorCases(bound,s,receipt),false);
    assert.match(receipt.behaviorFailure,/案例/);
  }
  assert.equal(checkBehaviorCases(bound,line(),{truncated:true}),false);
  assert.equal(checkBehaviorCases(bound,line(),{}),true);
  task.verification.checks.push({...full,id:"slow"});
  assert.throws(()=>bindBehaviorCases(project,task,full),/唯一 full/);
});

async function codexFixture(t) {
  const f=await fixture(t,"AssertionError",{testMode:true});
  f.store.change(s=>{Object.assign(s.roles.find(r=>r.name==="Dev"),{provider:"codex",nativeCodex:true});});
  const heartbeat=(state,jobs=0)=>f.wf.heartbeat([{id:"Dev",state,jobs,pending:0}],Date.now(),"codex").deliveries;
  const task=()=>f.store.read().tasks.find(t=>t.id===f.taskId);
  let i=0;
  const dev=(cmd,args)=>f.wf.call("Dev",cmd,{taskId:f.taskId,...args},"dev-op-"+(++i),"codex");
  return {...f,task,dev,heartbeat};
}

test("Codex stop blocks new checks, uses idle delivery, waits for ack, host drain and idle",async t=>{
  const f=await codexFixture(t);
  const taskId=f.taskId;
  assert.ok(enhanced(f.task()));
  assert.equal(f.task().verification.checks[0].assertionAdapter,"structured-v1");
  f.heartbeat("running");
  const {intervention}=f.call("Lead","interveneTask",{taskId,mode:"stop",reason:"wait for upstream"});
  assert.ok(intervention.codex);
  assert.equal(f.heartbeat("running").length,0);
  assert.throws(()=>f.dev("check",{checkId:"red"}),err=>err.nextAction?.command==="ackTaskIntervention");
  const deliveries=f.heartbeat("idle");
  assert.ok(deliveries.some(d=>d.sessionId==="Dev" && !d.taskIntervention),JSON.stringify(deliveries));
  const wake=deliveries.find(d=>d.sessionId==="Dev");
  assert.ok(f.wf.validWake(wake.id,"Dev",wake.generation??0).valid);
  assert.equal(f.wf.claimCodexWake(wake.id,"Dev",wake.generation??0),"new");
  assert.equal(f.wf.claimCodexWake(wake.id,"Dev",wake.generation??0),"claimed");
  f.dev("inbox");
  assert.equal(f.wf.validWake(wake.id,"Dev",wake.generation??0).valid,false);
  f.heartbeat("running",1);
  f.dev("ackTaskIntervention",{requestId:intervention.id,reason:"no new writes"});
  f.heartbeat("running");
  assert.equal(f.task().state,"assigned");
  f.heartbeat("idle");
  assert.equal(f.task().state,"paused");
  assert.equal(f.task().intervention.state,"stopped");
});

test("a prior approval stays on its original rules even when the project now has test mode enabled",async t=>{
  const f=await codexFixture(t);
  f.store.change(s=>{delete s.tasks[0].automationVersion;delete s.requirements[0].automationVersion;});
  assert.throws(()=>f.call("Lead","interveneTask",{taskId:f.taskId,mode:"stop",reason:"legacy"}),/DSH/);
  assert.equal(f.task().intervention,undefined);
});

test("a real blocking question and blocked receipt retain two records but one actionable notice",async t=>{
  const f=await fixture(t,"AssertionError",{testMode:true});
  const {taskId}=f;
  f.put("outside.txt","foreign content");
  const blocker="票外未归属 outside.txt";
  const question=f.call("Dev","question",{taskId,text:blocker,blocking:true});
  const dimensions=Object.fromEntries(["requirements","implementation","system"].map(k=>[k,{state:"unverified",evidence:blocker}]));
  const report=f.call("Dev","report",{taskId,summary:"waiting",outcome:"blocked",blocker,dimensions});
  const s=f.store.read();
  assert.equal(report.mergedWith,question.questionId,JSON.stringify(s.tasks[0].questions));
  assert.equal(s.tasks[0].blockedReports.length,1);
  assert.equal(s.notices.filter(n=>n.key==="report-blocked:"+report.reportId).length,0);
  assert.equal(s.notices.filter(n=>n.key==="question:"+question.questionId).length,1);
});

test("an offline Codex session after acknowledgment requires controller evidence to close",async t=>{
  const f=await codexFixture(t);
  const {taskId}=f;
  f.heartbeat("running");
  const {intervention}=f.call("Lead","interveneTask",{taskId,mode:"stop",reason:"stop downstream"});
  f.dev("ackTaskIntervention",{requestId:intervention.id,reason:"writes stopped"});
  f.wf.heartbeat([],Date.now(),"codex");
  const result=f.call("Lead","diagnoseTask",{taskId});
  assert.equal(result.actionRequired.args.decision,"confirm-stopped");
  f.call("Lead","resolveTaskIntervention",{taskId,requestId:intervention.id,decision:"confirm-stopped",
    evidence:"work session and all local child jobs confirmed stopped",reason:"manual recovery"});
  assert.equal(f.task().state,"paused");
  assert.equal(f.task().intervention.requeuedAt,undefined);
});

test("a pending blocked report can be upgraded to a question without a second notification",async t=>{
  const f=await fixture(t,"AssertionError",{testMode:true});
  const {taskId}=f;
  const blocker="请确认选中目标为零的规则";
  const dimensions=Object.fromEntries(["requirements","implementation","system"].map(k=>[k,{state:"unverified",evidence:blocker}]));
  const report=f.call("Dev","report",{taskId,summary:"waiting",outcome:"blocked",blocker,dimensions});
  const question=f.call("Dev","question",{taskId,text:blocker,blocking:true});
  const s=f.store.read();
  assert.equal(s.tasks[0].blockedReports[0].mergedWith,question.questionId);
  assert.equal(s.notices.filter(n=>n.key==="report-blocked:"+report.reportId).length,0);
  assert.equal(s.notices.filter(n=>n.key==="question:"+question.questionId).length,1);
  const repeated=f.call("Dev","report",{taskId,summary:"waiting",outcome:"blocked",blocker,dimensions});
  assert.equal(repeated.mergedWith,question.questionId);
});

test("formal upstream rework requests a Codex stop and requeues only after confirmation",async t=>{
  const f=await fixture(t,"AssertionError",{testMode:true,risk:"medium"});
  const {taskId}=f;
  f.put(f.testFile,"require('node:assert/strict').equal(require('../implementation.cjs'),'new')");
  assert.equal((await f.run("red")).state,"passed");
  f.put("implementation.cjs","module.exports='new'");
  for (const stage of ["green","full"]) assert.equal((await f.run(stage)).state,"passed");
  const dimensions=Object.fromEntries(["requirements","implementation","system"].map(k=>[k,{state:"pass",evidence:"checked",checkIds:["full"]}]));
  const {candidate}=f.call("Dev","report",{taskId,summary:"delivered",dimensions});
  assert.equal((await f.run("independent",false,"Lead")).state,"passed");
  f.call("Lead","summarize",{taskId,instructions:"check",decision:{candidate,limits:"fixture",
    dimensions:reviewedDimensions("independent"),testReview:"checked new output",acceptance:[{id:"AC1",evidence:"result",checkIds:["independent"]}]}});
  const up=f.store.read().tasks[0];
  const dev=f.roles.find(r=>r.name==="Dev");
  const downstream=f.call("Lead","dispatchPlan",{requirementId:up.requirementId,sources:{spec:"spec.md",tickets:"tickets.md",attempts:"attempts.md"},
    tickets:[{key:"DOWN",title:"downstream",description:"downstream",developerId:dev.id,
      risk:"high",riskReason:"integration",writes:["other.cjs","other-test.cjs"],reads:["implementation.cjs"],
      after:[{ticket:up.ticketKey,stage:"verified"}],verification:{testWrites:["other-test.cjs"],
        checks:["red","green","full"].map(stage=>({id:stage,stage,covers:["AC1"],argv:["node","other-test.cjs"],
          inputs:["other-test.cjs","other.cjs","implementation.cjs"],...(stage==="red"&&{expectedOutput:"AssertionError"})})),
        acceptance:[{id:"AC1",text:"new integration"}]}}]});
  const downId=downstream.tasks[0].taskId;
  const down=()=>f.store.read().tasks.find(x=>x.id===downId);
  f.store.change(s=>{s.roles.find(r=>r.id===dev.id).provider="codex";});
  const beat=()=>f.wf.heartbeat([{id:"Dev",state:"idle",pending:0,jobs:0}],Date.now(),"codex");
  beat();
  assert.equal(down().state,"assigned",down().waitReason);
  f.wf.call("Dev","inbox",{},"read-down","codex");
  const frozen=down();
  const ret=f.call("Lead","rework",{taskId,reason:"revisit state",evidence:["green","full"]});
  assert.deepEqual(ret.stopping,[downId]);
  const request=down().intervention;
  assert.equal(request.state,"requested");
  f.wf.call("Dev","ackTaskIntervention",{taskId:downId,requestId:request.id,reason:"stopped"},"stopped","codex");
  beat();
  assert.ok(down().intervention.requeuedAt,JSON.stringify(down().intervention));
  assert.equal(down().state,"queued");
  assert.equal(down().developerId,dev.id);
  for (const field of ["writes","reads","verification","revision","dependencies","developerId"]) assert.deepEqual(down()[field],frozen[field]);
  assert.deepEqual(down().retainedWrites,frozen.writes);
  const before=frozen.sharedInputs.find(r=>r.file==="implementation.cjs");
  assert.ok(before.sha256);
  f.store.change(s=>{s.roles.find(r=>r.id===dev.id).provider="dsh";});
  const idle=()=>f.wf.heartbeat(f.roles.map(r=>({id:r.name,state:"idle",pending:0,jobs:0})));
  idle();
  f.call("Dev","inbox");
  f.put("implementation.cjs","module.exports='new'; // revised candidate");
  for (const id of ["red","green","full"]) {
    const job=await f.run(id);
    assert.equal(job.state,"passed",id+" "+job.error);
  }
  const second=f.call("Dev","report",{taskId,summary:"revised",dimensions});
  assert.equal((await f.run("independent",false,"Lead")).state,"passed");
  idle();
  f.call("Lead","summarize",{taskId,instructions:"verify revised",decision:{candidate:second.candidate,limits:"fixture",
    dimensions:reviewedDimensions("independent"),testReview:"verified",acceptance:[{id:"AC1",evidence:"result",checkIds:["independent"]}]}});
  idle();
  assert.equal(down().state,"assigned",down().waitReason);
  assert.ok(down().intervention.refreshedAt);
  const latest=down().sharedInputs.find(r=>r.file===before.file);
  assert.notEqual(latest.reportId,before.reportId);
  assert.notEqual(latest.sha256,before.sha256);
});
