import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fixture, reviewedDimensions } from "./helpers/evidence-fixture.mjs";
import { supplementalSharedInputs } from "../src/shared-inputs.mjs";
import { deliveryLookup, historicalDelivery } from "../src/verified-deliveries.mjs";
const file = "implementation.cjs";
const dimensions = Object.fromEntries(["requirements","implementation","system"].map(name =>
  [name,{state:"pass",evidence:"返回值符合预期",checkIds:["full"]}]));
const source = value => "module.exports = '"+value+"';";
const testSource = value => "require('node:assert/strict').equal(require('../implementation.cjs'),'"+value+"');";
const idle = f => f.wf.heartbeat(f.roles.map(r=>({id:r.name,state:"idle",pending:0,jobs:0})));
const get = (f,id=f.taskId) => f.store.read().tasks.find(t=>t.id===id);
async function finish(f,taskId,value,testFile) {
  f.put(testFile,testSource(value));
  const check = async (id,who="Dev") => {
    const job=await f.run(id,false,who,taskId);
    assert.equal(job.state,"passed",job.error ?? job.receipt?.message);
    return job;
  };
  const red = await check("red");
  f.put(file,source(value));
  for(const id of ["green","full"]) await check(id);
  const report=f.call("Dev","report",{taskId,summary:"返回值已核对",dimensions});
  await check("independent","Lead");
  f.call("Lead","summarize",{taskId,instructions:"核对返回",decision:{candidate:report.candidate,limits:"隔离项目",
    dimensions:reviewedDimensions("independent"),acceptance:[{id:"AC1",evidence:"已验证",checkIds:["independent"]}]}});
  return red;
}

async function first(t) {
  const f=await fixture(t,"AssertionError",{risk:"medium"});
  f.store.change(s=>{s.requirements[0].testMode=true;s.tasks[0].testMode=true;});
  await finish(f,f.taskId,"new",f.testFile);
  idle(f);
  return f;
}

function next(f, key, writes, testFile, options={}) {
  const base=get(f), checks=["red","green","full","independent"].map(stage=>({
    id:stage,stage,covers:["AC1"],inputs:stage==="independent"?[file]:[file,testFile],
    argv:stage==="independent"?["node","-e","require('node:assert/strict').equal(require('./implementation.cjs'),'next')"]:["node",testFile],
    ...(stage==="red"&&{expectedOutput:"AssertionError"}),
  }));
  return f.call("Lead","dispatchPlan",{requirementId:base.requirementId,
    sources:{spec:"spec.md",tickets:"tickets.md",attempts:"attempts.md"},tickets:[{
      key,developerId:base.developerId,risk:"medium",title:key,description:"同文件后继票",reads:[],writes,
      scopePolicy:{allow:[file,"e2e"]},after:[{taskId:base.id,stage:"verified"}],
      verification:{testWrites:[testFile],checks,acceptance:[{id:"AC1",text:"current value"}]},...options}]}).tasks[0].taskId;
}

test("a design answer promotes a pinned read to verified delivery and automatically isolates red",async t=>{
  const f=await first(t), example="e2e/answer.cjs";
  const taskId=next(f,"R2",[example],example,{reads:[file]});
  const q=f.call("Dev","question",{taskId,text:"需要改 implementation.cjs，同步刷新吗？"});
  assert.equal(q.scopeCheck.state,"eligible",q.scopeCheck.reason);
  assert.deepEqual(q.scopeCheck.verifiedFiles,[file]);
  const originalPin=get(f,taskId).sharedInputs[0];
  const setPin=reportId=>f.store.change(s=>{s.tasks.find(t=>t.id===taskId).sharedInputs[0].reportId=reportId;});
  setPin("unrelated");
  assert.throws(()=>f.call("Lead","answer",{taskId,questionId:q.questionId,text:"同步刷新",approveScope:q.scopeCheck.request}),
    /共享输入的交付记录不一致/);
  setPin(originalPin.reportId);
  const result=f.call("Lead","answer",{taskId,questionId:q.questionId,text:"同步刷新",approveScope:q.scopeCheck.request});
  assert.equal(result.scopeGrant.deliveries[0].taskId,f.taskId);
  const after=get(f,taskId);
  assert.equal(after.state,"assigned");
  assert.ok(!after.redBaselinePending);
  assert.equal(after.redBaseline.deliveries[0].sha256,after.deliveryInputs[0].sha256);
  assert.equal(f.call("Dev","inbox").tasks.find(t=>t.id===taskId).scopeGuide.isolatedRed,true);
  f.call("Lead","reviseSchedule",{taskId,realignRedBaseline:true,expectedHead:after.baseline.head,
    redBaselineHead:after.baseline.head,reason:"旧主控重复请求以准入提交取红"});
  assert.deepEqual(get(f,taskId).redBaseline.deliveries,after.redBaseline.deliveries);
  f.put(example,testSource("next"));
  f.put(file,source("next"));
  const red=await f.run("red",false,"Dev",taskId);
  assert.equal(red.state,"passed",red.error ?? red.receipt?.message);
  assert.equal(red.redSnapshot.deliveries[0].sha256,after.deliveryInputs[0].sha256);
  assert.equal(readFileSync(join(f.root,file),"utf8"),source("next"));
  assert.equal((await f.run("green",false,"Dev",taskId)).state,"passed");
});

test("serial uncommitted writes preserve earlier verification and move only restored inputs to a reviewed successor",async t=>{
  const f=await first(t);
  const a=get(f), example="e2e/second.cjs";
  const pin={file,taskId:a.id,reportId:a.deliveryVerification.reportId,sha256:a.reports.at(-1).manifest.files.find(r=>r.file===file).sha256};
  const id=next(f,"R2",[file,example],example);
  const start=get(f,id);
  assert.equal(start.state,"assigned",start.waitReason);
  assert.deepEqual(start.deliveryInputs,[pin]);
  const red=await finish(f,id,"next",example);
  assert.equal(red.redSnapshot.deliveries[0].sha256,pin.sha256);
  const state=f.store.read(), second=get(f,id);
  const target={id:"pending",projectId:a.projectId,requirementId:a.requirementId,testMode:true,
    dependencies:[a.id],reads:[],writes:[],sharedInputs:[pin]};
  let receipt;
  assert.equal(f.wf.dependencyProof(state,target,a,Date.now(),r=>receipt=r),true);
  assert.equal(receipt.deliveryChain[0].taskId,id);
  assert.equal(f.call("Lead","diagnoseTask",{taskId:a.id}).classification,"verified-history");
  const git=f.wf.ownershipGit(state,target);
  const inherited=state.tasks.find(t=>t.id===id);
  const original=structuredClone(inherited);
  inherited.state="reviewing";
  assert.deepEqual(historicalDelivery(state,a,git).pending,[id]);
  assert.equal(f.wf.dependencyProof(state,target,a,Date.now()),false);
  inherited.state="changes_requested";
  assert.deepEqual(historicalDelivery(state,a,git).pending,[id]);
  assert.equal(deliveryLookup(state,target,git).lookup(file),undefined);
  const waiting=f.wf.diagnoseTask(state,a,git);
  assert.equal(waiting.classification,"waiting-successor");
  assert.deepEqual(waiting.nextAction,{command:"diagnoseTask",args:{taskId:id}});
  inherited.state="trial";
  delete inherited.deliveryInputs;
  assert.equal(historicalDelivery(state,a,git).paths[0].chain[0].basis,"admission");
  inherited.baseline.sourceFiles[file]="unknown";
  assert.equal(historicalDelivery(state,a,git).paths[0].chain[0].basis,"reviewed-replacement");
  delete inherited.dependencyReceipts;
  assert.equal(historicalDelivery(state,a,git),undefined);
  inherited.scheduleHistory=[{by:inherited.dispatchedBy,at:inherited.admittedAt,previous:{
    writes:[file],ownedDirty:[],baseline:undefined}}];
  assert.equal(historicalDelivery(state,a,git).paths[0].chain[0].basis,"controller-replacement");
  inherited.baseline.admissionOwnedDirty=[];
  const old=inherited.scheduleHistory[0].previous;
  old.writes=[example];
  old.baseline={head:git.head,other:[[file,a.reports.at(-1).manifest.files.find(row=>row.file===file).fingerprint]]};
  assert.equal(historicalDelivery(state,a,git).paths[0].chain[0].basis,"outside-baseline");
  old.baseline.other[0][1]="different";
  assert.equal(historicalDelivery(state,a,git),undefined);
  state.tasks[state.tasks.indexOf(inherited)]=original;
  const added=supplementalSharedInputs(state,target,{...target,reads:[file]},f.root,git);
  assert.equal(added[0].reportId,second.deliveryVerification.reportId);
  assert.throws(()=>supplementalSharedInputs(state,{...target,reads:[file]},{...target,reads:[file]},f.root,git),/共享输入/);
  assert.equal(get(f).candidate,a.candidate);
  assert.equal(get(f).state,"trial");
  f.put(file,source("unattributed"));
  assert.throws(()=>f.wf.dependencyProof(state,target,a,Date.now()),/共享输入|候选输入/);
  f.put(file,source("next"));
  state.checkJobs.find(j=>j.id===second.deliveryVerification.checks[0].jobId).invalidated=true;
  assert.throws(()=>f.wf.dependencyProof(state,target,a,Date.now()),/回执|冻结交付检查/);
});

test("a test-mode receipt authenticates both untracked tests and tracked files, never a later edit",async t=>{
  const f=await first(t), state=f.store.read(), task={...get(f),id:"next"};
  const lookup=deliveryLookup(state,task,f.wf.ownershipGit(state,task)).lookup;
  assert.equal(lookup(file).taskId,f.taskId);
  assert.equal(lookup(f.testFile).taskId,f.taskId);
  const rows = state.tasks[0].reports.at(-1).manifest.files;
  for (const row of rows) delete row.sha256;
  assert.equal(lookup(file),undefined);
  assert.equal(lookup(f.testFile).sha256,state.tasks[0].deliveredManifest.files[f.testFile]);
  f.put(f.testFile,"// user changed it");
  assert.throws(()=>lookup(f.testFile),/共享输入/);
});

test("registerScope adds existing regression files without re-proving an unrelated targeted red or green",async t=>{
  const extra = "e2e/legacy.test.cjs";
  const f=await fixture(t,"AssertionError",{risk:"medium",initialFiles:{[extra]:testSource("old")}});
  f.store.change(s=>{s.requirements[0].testMode=true; Object.assign(s.tasks[0],{testMode:true,scopePolicy:{allow:["e2e"]}});});
  f.put(f.testFile,testSource("new"));
  assert.equal((await f.run("red")).state,"passed");
  f.put(file,source("new"));
  for (const id of ["green","full"]) assert.equal((await f.run(id)).state,"passed");
  idle(f);
  const before = get(f);
  const request = {taskId:f.taskId,reason:"维护原有断言",regressionWrites:[extra]};
  assert.throws(()=>f.call("Dev","registerScope",{...request,regressionWrites:["e2e/missing.test.cjs"]}),/已有回归测试/);
  assert.throws(()=>f.call("Dev","registerScope",{...request,regressionWrites:["app/server.cjs"]}),/预授权/);
  const result = f.call("Dev","registerScope",request,"more-tests");
  assert.equal(result.state,"applied");
  assert.deepEqual(result.invalidatedChecks.map(r=>r.checkId),["full"]);
  assert.deepEqual(result.retainedChecks.map(r=>r.checkId).sort(),["green","red"]);
  const after=get(f);
  assert.equal(after.scheduleVersion,(before.scheduleVersion??0)+1);
  assert.deepEqual(after.scheduleHistory.at(-1).previous.verification,before.verification);
  assert.deepEqual(after.verification.acceptance,before.verification.acceptance);
  assert.ok(after.verification.checks.find(c=>c.stage==="full").inputs.includes(extra));
  f.put(extra,testSource("new"));
  for (const id of ["red","green"]) assert.ok(f.wf.validCheck(f.store.read(),after,after.verification.checks.find(c=>c.stage===id)));
  assert.equal((await f.run("full")).state,"passed");
  f.put(f.testFile,testSource("weakened"));
  assert.equal(f.wf.validCheck(f.store.read(),after,after.verification.checks.find(c=>c.stage==="red")),undefined);
});

test("a later registration can take over only byte-verified untracked regression tests and dirty implementation",async t=>{
  const f=await first(t), example="e2e/next.cjs";
  const id=next(f,"R2",[example],example,{reads:[file]});
  assert.equal(get(f,id).state,"assigned",get(f,id).waitReason);
  const args={taskId:id,reason:"维护原有断言",writes:[file],regressionWrites:[f.testFile]};
  f.put(f.testFile,"// user edit");
  assert.throws(()=>f.call("Dev","registerScope",args),/共享输入|已有改动/);
  assert.deepEqual(get(f,id).writes,[example]);
  f.put(f.testFile,testSource("new"));
  const result=f.call("Dev","registerScope",args);
  assert.equal(result.state,"applied");
  const after=get(f,id);
  assert.equal(after.state,"assigned");
  assert.deepEqual(after.deliveryInputs.map(r=>r.file).sort(),[file,f.testFile].sort());
  assert.deepEqual(after.redBaseline.deliveries.map(r=>r.file),[file]);
  f.put(example,testSource("next"));
  f.put(file,source("next"));
  const red=await f.run("red",false,"Dev",id);
  assert.equal(red.state,"passed",red.error ?? red.receipt?.message);
  assert.equal(red.receipt.redProofDiagnostics.redObservedImplementation[file],after.redBaseline.deliveries[0].sha256);
  assert.equal((await f.run("green",false,"Dev",id)).state,"passed");
});

test("a suite red without a scoped test argument reruns in isolation after a regression grant",async t=>{
  const extra="e2e/legacy.test.cjs";
  const f=await fixture(t,"AssertionError",{risk:"medium",initialFiles:{[extra]:"// prior suite"},
    argv:["node","-e","require('./e2e/new-case.cjs')"]});
  f.store.change(s=>{s.requirements[0].testMode=true; Object.assign(s.tasks[0],{testMode:true,scopePolicy:{allow:["e2e"]}});});
  f.put(f.testFile,testSource("new"));
  assert.equal((await f.run("red")).state,"passed");
  f.put(file,source("new"));
  idle(f);
  const result=f.call("Dev","registerScope",{taskId:f.taskId,reason:"补充整套回归",regressionWrites:[extra]});
  assert.deepEqual(result.rerunRed,["red"]);
  assert.equal(get(f).redBaseline.isolated,true);
  const rerun=await f.run("red");
  assert.equal(rerun.state,"passed",rerun.error ?? rerun.receipt?.message);
  assert.ok(rerun.redSnapshot);
  assert.equal((await f.run("green")).state,"passed");
});

test("a paused additive schedule inherits a reviewed dirty read alongside both earlier delivery snapshots",async t=>{
  const old=["app/model.cjs","app/routes.cjs"], example="e2e/successor.cjs";
  const f=await fixture(t,"AssertionError",{risk:"medium",initialFiles:Object.fromEntries(old.map(key=>[key,source("old")]))});
  f.store.change(s=>{s.requirements[0].testMode=true;s.tasks[0].testMode=true;});
  f.wf.heartbeat(f.roles.map(r=>({id:r.name,state:r.name==="Dev"?"running":"idle",pending:0,jobs:0})));
  f.call("Lead","reviseSchedule",{taskId:f.taskId,reason:"同一页交付",writes:[...get(f).writes,...old]});
  f.put(f.testFile,testSource("new"));
  assert.equal((await f.run("red")).state,"passed");
  for (const key of old) f.put(key,source("new"));
  await finish(f,f.taskId,"new",f.testFile);
  idle(f);
  const id=next(f,"R2",[...old,example],example,{reads:[file],scopePolicy:{allow:[file,...old,"e2e"]}});
  const before=get(f,id);
  assert.equal(before.state,"assigned",before.waitReason);
  assert.deepEqual(before.deliveryInputs.map(pin=>pin.file).sort(),old);
  assert.deepEqual(before.sharedInputs.map(pin=>pin.file),[file]);
  f.put(example,testSource("next"));
  const prior=await f.run("red",false,"Dev",id);
  assert.equal(prior.state,"passed");
  for (const key of old) f.put(key,source("candidate"));
  const reason="沿原票接手已有页面实现";
  f.call("Dev","yieldForSchedule",{taskId:id,reason});
  idle(f);
  const revise=()=>f.call("Lead","reviseSchedule",{taskId:id,reason,writes:[...before.writes,file],ownedDirty:[file]});
  f.put(file,source("unverified"));
  assert.throws(revise,/共享输入|字节不一致/);
  assert.deepEqual(get(f,id).writes,before.writes);
  f.put(file,source("new"));
  const setReadReport=reportId=>f.store.change(s=>{s.tasks.find(task=>task.id===id).sharedInputs[0].reportId=reportId;});
  setReadReport("another-delivery");
  assert.throws(revise,/共享输入的交付记录不一致/);
  setReadReport(before.sharedInputs[0].reportId);
  const result=revise();
  assert.equal(result.isolatedRed,true);
  assert.deepEqual(result.rerunRed,["red"]);
  assert.equal(result.redBaselinePending,undefined);
  idle(f);
  const after=get(f,id);
  assert.equal(after.redBaselinePending,undefined);
  assert.deepEqual(after.ownedDirty.toSorted(),[...old,file].sort());
  assert.deepEqual(after.deliveryInputs,[...before.deliveryInputs,...before.sharedInputs]);
  assert.deepEqual(after.redBaseline.deliveries.slice(0,2),before.redBaseline.deliveries);
  assert.deepEqual(after.scheduleHistory.at(-1).previous.deliveryInputs,before.deliveryInputs);
  f.put(file,source("next"));
  const red=await f.run("red",false,"Dev",id);
  assert.equal(red.state,"passed",red.error ?? red.receipt?.launchError);
  assert.notEqual(red.id,prior.id);
  for (const pin of after.deliveryInputs) assert.equal(red.receipt.redProofDiagnostics.redObservedImplementation[pin.file],pin.sha256);
  assert.equal((await f.run("green",false,"Dev",id)).state,"passed");
});
