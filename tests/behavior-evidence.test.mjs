import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { historicalCheck, validCheck } from "../src/check-receipts.mjs";
import { fixture } from "./helpers/evidence-fixture.mjs";

test("bound full checks keep expected values out of the worker and replay the hashed log on live and historical reads", async t => {
  const f = await fixture(t, "AssertionError", {testMode:true});
  const input = {base:2};
  const row = {id:"double",input,expected:{value:4}};
  f.store.change(state=>{
    const task = state.tasks[0];
    state.projects[0].interfaceContracts = [{key:"calc",version:1,requirementId:task.requirementId,
      provider:task.ticketKey,consumers:["CLIENT"],integration:"JOIN",behaviorCases:[row]}];
    task.contractAcks=[{key:"calc",version:1,upstream:[]}];
  });
  f.put(f.testFile, [
    "const assert=require('node:assert/strict');",
    "const request=JSON.parse(require('node:fs').readFileSync(require('node:path').join(process.env.LINGFLOW_TEST_DATA_ROOT,'request.json'),'utf8'));",
    "assert.equal(Object.hasOwn(request,'behaviorCases'),false);",
    "const input={base:2}, calc=require('../implementation.cjs');",
    "assert.equal(typeof calc,'function');",
    "const actual=calc(input);",
    "if(request.check.stage==='full')console.log('LINGFLOW_CASE '+JSON.stringify({contract:'calc',version:1,id:'double',input,actual}));"
  ].join("\n"));
  assert.equal((await f.run("red")).state,"passed");
  f.put("implementation.cjs","module.exports=({base})=>({value:base*2});");
  assert.equal((await f.run("green")).state,"passed");
  const run = await f.run("full");
  assert.equal(run.state,"passed",run.error);
  assert.deepEqual(run.behaviorCases,[{contract:"calc",version:1,...row}]);
  assert.deepEqual(run.receipt.behaviorVerified,[{contract:"calc",version:1,id:"double"}]);
  const request = JSON.parse(readFileSync(path.join(path.dirname(run.output),"request.json"),"utf8"));
  assert.equal(Object.hasOwn(request,"behaviorCases"),false);

  const state=f.store.read(), task=state.tasks[0], contract=state.projects[0].interfaceContracts[0];
  const job=state.checkJobs.find(j=>j.id===run.id), check=task.verification.checks.find(c=>c.id==="full");
  const proof={jobId:run.id,checkId:check.id,outputHash:run.receipt.outputHash};
  task.deliveryVerification={checks:[proof]};
  const verify = valid => {
    const expected=valid ? run.id : undefined;
    const before=structuredClone(job.receipt);
    assert.equal(validCheck(state,task,check,run.id)?.id,expected);
    assert.equal(historicalCheck(state,task,check)?.id,expected);
    assert.equal(historicalCheck(state,task,check,{readProvenance:true})?.id,expected);
    assert.deepEqual(job.receipt,before);
  };
  verify(true);
  delete job.behaviorCases;
  verify(false);
  job.behaviorCases=run.behaviorCases;
  contract.version++;
  verify(false);
  contract.version--;
  contract.behaviorCases=[];
  verify(false);
  contract.behaviorCases=[row];
  job.receipt.truncated=true;
  verify(false);
  job.receipt.truncated=false;
  job.receipt.behaviorVerified=[];
  verify(false);
  job.receipt.behaviorVerified=run.receipt.behaviorVerified;
  verify(true);

  // An internally consistent file hash still cannot substitute for the
  // required observation, a matching version or the correct actual value.
  const log=readFileSync(run.output,"utf8");
  const changed=path.join(f.dir,"replay.txt");
  job.output=changed;
  for (const text of ["passed",log.replace('"value":4','"value":5'),log.replace('"version":1','"version":2'),log+log]) {
    assert.notEqual(text,log);
    writeFileSync(changed,text);
    proof.outputHash=job.receipt.outputHash=createHash("sha256").update(text).digest("hex");
    verify(false);
  }
  writeFileSync(changed,log);
  verify(false);
  proof.outputHash=job.receipt.outputHash=run.receipt.outputHash;
  verify(true);
});
