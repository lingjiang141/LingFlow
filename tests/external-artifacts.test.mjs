import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fixture, reviewedDimensions, reviewedRisk } from "./helpers/evidence-fixture.mjs";
import { assertArtifactPaths, assertArtifactsPreserved, artifactsMatch, bindArtifactPolicy, prepareExternalArtifacts, sealExternalArtifacts } from "../src/external-artifacts.mjs";
import { assertRoundDeliveryProof, historicalCheck } from "../src/check-receipts.mjs";

function workspace() {
  mkdirSync(".validation",{recursive:true});
  const root=mkdtempSync(path.resolve(".validation/packaging-"));
  const project=path.join(root,"project"), out=path.join(root,"delivery");
  mkdirSync(project); mkdirSync(out);
  return {project,out,file:path.join(out,"demo.bin")};
}
const task = {testMode:true,validationVersion:1,automationVersion:1,projectId:"local"};

test("external artifacts require project permission, real dedicated directories and regular files",()=>{
  const {project,out,file}=workspace();
  const state={projects:[{id:"local",root:project}]};
  const job={check:{stage:"full",externalArtifacts:[file]}};
  const prepare=()=>prepareExternalArtifacts(state,task,job);
  const frozen = { id:"pkg", covers:["AC1"], ...job.check };
  assert.throws(()=>assertArtifactsPreserved([frozen],[{...frozen,externalArtifacts:undefined}]),/保留/);
  assert.throws(()=>assertArtifactsPreserved([frozen],[{...frozen,covers:[]}]),/保留/);
  assertArtifactsPreserved([frozen],[{...frozen,covers:["AC1","AC2"]}]);
  assert.throws(prepare,/artifactRoots/);
  bindArtifactPolicy(state,{projects:{other:{artifactRoots:[out]}}});
  assert.throws(prepare,/artifactRoots/);
  bindArtifactPolicy(state,{projects:{local:{artifactRoots:[out,project]}}});
  assert.throws(()=>prepareExternalArtifacts(state,{...task,automationVersion:undefined},job),/新版测试模式/);
  assert.throws(()=>prepareExternalArtifacts(state,{...task,testMode:false},job),/新版测试模式/);
  assert.throws(()=>assertArtifactPaths(state,task,[{...job.check,stage:"green"}]),/新版测试模式/);
  for (const unsafe of [path.join(project,"x"),out+"-sibling/x",out+"/../x","relative.zip",out]) {
    assert.throws(()=>assertArtifactPaths(state,task,[{stage:"full",externalArtifacts:[unsafe]}]),/外部交付产物/);
  }
  const link=path.join(out,"link");
  symlinkSync(project,link,process.platform==="win32" ? "junction" : "dir");
  assert.throws(()=>assertArtifactPaths(state,task,[{stage:"full",externalArtifacts:[path.join(link,"x")]}]),/符号链接/);
  writeFileSync(file,"old");
  prepare();
  assert.throws(()=>sealExternalArtifacts(job),/启动前/);
  writeFileSync(file,"");
  assert.throws(()=>sealExternalArtifacts(job),/为空/);
  writeFileSync(file,"payload");
  job.receipt={externalArtifacts:sealExternalArtifacts(job)};
  assert.equal(artifactsMatch(state,task,job),true);
  assert.equal(artifactsMatch(state,task,job,{}),false);
  assert.equal(artifactsMatch(state,task,job,job.receipt,{}),false);
  bindArtifactPolicy(state,{projects:{}});
  assert.equal(artifactsMatch(state,task,job),false);
  linkSync(file,path.join(out,"other.bin"));
  assert.throws(()=>sealExternalArtifacts(job),/硬链接/);
});

test("the full job seals package bytes and both live and historical acceptance refuse a changed file",async t=>{
  const {out,file}=workspace();
  const testFile="e2e/new-case.cjs";
  const checks=["red","green","full"].map(stage=>({stage,id:stage,inputs:[testFile,"implementation.cjs"],covers:["AC1"],
    argv:["node",testFile,...(stage==="full" ? ["package"] : [])],
    ...(stage==="red" && {expectedOutput:"AssertionError"}),...(stage==="full" && {externalArtifacts:[file]})}));
  const f=await fixture(t,"AssertionError",{testMode:true,checks,artifactRoots:[out]});
  const {taskId}=f;
  f.put(testFile,"require('node:assert/strict').equal(require('../implementation.cjs'),'new');\n"+
    "if(process.argv[2]==='package') require('node:fs').writeFileSync("+JSON.stringify(file)+",'PACK');");
  assert.equal((await f.run("red")).state,"passed");
  f.put("implementation.cjs","module.exports='new';");
  assert.equal((await f.run("green")).state,"passed");
  const job=await f.run("full");
  assert.equal(job.state,"passed",job.error);
  const packageProof=[{file,bytes:4,sha256:createHash("sha256").update("PACK").digest("hex")}];
  assert.deepEqual(job.receipt.externalArtifacts,packageProof);
  const dimensions=Object.fromEntries(["requirements","implementation","system"].map(key=>
    [key,{state:"pass",evidence:"checked package",checkIds:["full"]}]));
  const {candidate}=f.call("Dev","report",{taskId,summary:"Packaged",dimensions});
  f.wf.heartbeat(f.roles.map(r=>({id:r.name,state:"idle",pending:0,jobs:0})));
  f.call("Review","inbox");
  f.call("Review","review",{taskId,candidate,verdict:"pass",findings:"Inspected package",dimensions,
    riskAssessment:reviewedRisk,testReview:"New behavior tested"});
  f.call("Lead","summarize",{taskId,instructions:"Inspect package",decision:{candidate,limits:"Fixture",
    dimensions:reviewedDimensions("full"),riskNote:"Checked behavior",acceptance:[{id:"AC1",evidence:"Verified",checkIds:["full"]}]}});
  const state=f.store.read();
  const current=state.tasks[0],full=current.verification.checks.find(c=>c.id==="full");
  bindArtifactPolicy(state,f.wf.execution);
  assert.deepEqual(current.deliveryVerification.checks.find(c=>c.jobId===job.id).externalArtifacts,packageProof);
  assert.equal(historicalCheck(state,current,full).id,job.id);
  assertRoundDeliveryProof(state,current);
  writeFileSync(file,"FAKE");
  assert.equal(historicalCheck(state,current,full),undefined);
  assert.throws(()=>assertRoundDeliveryProof(state,current),/冻结交付检查/);
  assert.throws(()=>f.call("Lead","checkEvidence",{jobId:job.id}),/外部交付/);
  assert.throws(()=>f.call("ui","accept",{taskId,evidence:"approved"}),/证据|检查/);
  writeFileSync(file,"PACK");
  f.call("ui","accept",{taskId,evidence:"approved"});
  assert.equal(f.store.read().tasks[0].state,"accepted");
});
