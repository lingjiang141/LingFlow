import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fixture } from "./helpers/evidence-fixture.mjs";
import { assertDeliveryProof } from "../src/check-receipts.mjs";

const marker="rejected case: dodge changed attack ticks";
const initial="const assert=require('node:assert/strict');const v=require('../implementation.cjs');assert.equal(v.open,true,'missing startup');";
const revised=initial+"assert.equal(v.fixed,true,'"+marker+"');";
const fixed="module.exports={open:true,fixed:true};";
const dimensions=Object.fromEntries(["requirements","implementation","system"].map(k=>
  [k,{state:"pass",evidence:"Verified the behavior on this candidate",checkIds:["full"]}]));

async function setup(t,target) {
  const f=await fixture(t,target ? "missing startup" : "AssertionError",{testMode:true,initialFiles:{"package.json":"{}"},implementation:"module.exports={};"});
  const {taskId}=f;
  const report=()=>f.call("Dev","report",{taskId,summary:"tested",dimensions});
  f.put(f.testFile,initial);
  assert.equal((await f.run("red")).state,"passed");
  f.put("implementation.cjs","module.exports={open:true};");
  for(const c of ["green","full"]) assert.equal((await f.run(c)).state,"passed");
  const {candidate}=report();
  f.wf.heartbeat(f.roles.map(role=>({id:role.name,state:"idle",pending:0,jobs:0})));
  f.call("Review","inbox");
  f.call("Review","review",{taskId,candidate,verdict:"changes",findings:"dodge changed attack ticks",
    classification:"quality-failed",dimensions});
  const rework=repro=>f.call("Lead","rework",{taskId,reason:"Fix only dodge behavior",evidence:["green","full"],...(repro && {repro})});
  assert.throws(()=>rework({redId:"red",greenId:"full",marker}),/repro/);
  const result=rework(target ? {redId:"red",greenId:"green",marker:target} : undefined);
  assert.ok(result.reworkCheck);
  assert.equal(f.store.read().tasks[0].reworkProbe.snapshot.deliveries.length,1);
  f.put(f.testFile,revised);
  f.put("implementation.cjs",fixed);
  const red=await f.run("red");
  assert.equal(red.state,"passed",red.error);
  assert.match(readFileSync(red.output,"utf8"),/missing startup/);
  assert.equal(readFileSync(path.join(f.root,"implementation.cjs"),"utf8"),fixed);
  for(const c of ["green","full"]) assert.equal((await f.run(c)).state,"passed");
  return {...f,report,red,candidate};
}

test("targeted rework keeps the initial red, separately reproduces the new case and binds both receipts",async t=>{
  const f=await setup(t,marker);
  assert.equal(f.red.receipt.reworkProbe.state,"target-hit");
  const result=f.report();
  assert.equal(result.reworkCheck.state,"target-verified");
  assert.equal(result.reworkCheck.candidate,f.candidate);
  assert.notEqual(result.candidate,f.candidate);
  const state=f.store.read();
  assertDeliveryProof(state,state.tasks[0]);
  const green=state.checkJobs.find(j=>j.id===result.reworkCheck.greenJobId);
  const proof=green.reworkTestProof;
  green.reworkTestProof="changed";
  assert.throws(()=>assertDeliveryProof(state,state.tasks[0]),/指定反例/);
  green.reworkTestProof=proof;
  const output=path.join(path.dirname(f.red.output),"rework","output.txt");
  assert.match(readFileSync(output,"utf8"),/dodge changed attack ticks/);
  writeFileSync(output,"corrupted differential output");
  assert.throws(()=>assertDeliveryProof(state,state.tasks[0]),/指定反例/);
});

test("a successful original red and green cannot stand in for an unrelated required marker",async t=>{
  const f=await setup(t,"unrelated-review-case");
  assert.equal(f.red.receipt.reworkProbe.state,"not-reproduced");
  assert.throws(f.report,/指定反例/);
});

test("automatic comparison records an observation without claiming a specific case",async t=>{
  const f=await setup(t);
  assert.equal(f.report().reworkCheck.state,"assertion-observed");
});
