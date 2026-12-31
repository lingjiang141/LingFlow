import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/store.mjs";
import { ScopeActivity } from "../src/scope-activity.mjs";
import { modeComparison } from "../src/mode-comparison.mjs";
import { fixture } from "./helpers/evidence-fixture.mjs";

test("real failed registrations roll back, deduplicate across readers and count retries without exposing inputs", async t => {
  const valid = "src/exams/filter.cjs";
  const outside = "shared/helper.cjs";
  const f = await fixture(t,"AssertionError",{initialFiles:{[valid]:"module.exports = true;",[outside]:"module.exports = 0;"}});
  const { taskId } = f;
  const { projectId, developerId } = f.store.read().tasks[0];
  assert.throws(()=>f.call("Dev","registerScope",{taskId,writes:[valid],reason:"private-reason"}),/预授权/);
  const standard = f.wf.workbenchSummary(projectId).modeComparison.standard.scopeActivity;
  assert.deepEqual(standard.attempts,{value:null,tickets:0});
  assert.deepEqual(standard.takeovers,{value:0,tickets:1});
  f.store.change(s => {
    s.requirements[0].testMode = true;
    Object.assign(s.tasks[0],{testMode:true,scopePolicy:{allow:["src/exams"],deny:[]}});
  });
  const summary = () => f.wf.workbenchSummary(projectId).modeComparison.test.scopeActivity;
  assert.deepEqual(summary().failures,{value:0,tickets:1});
  const args = {taskId,writes:["not-approved/private.cjs"],reason:"private-reason"};
  for (const who of ["ui","Review","Lead"]) assert.throws(()=>f.call(who,"registerScope",args),/责任开发/);
  assert.equal(summary().attempts.value,0);
  const before = f.store.read().tasks[0];
  for (let i=0;i<2;i++) assert.throws(()=>f.call("Dev","registerScope",args,"private-op"),/预授权/);
  assert.deepEqual(f.store.receipt(developerId,"private-op"),{state:"unknown"});
  assert.deepEqual(f.store.read().tasks[0],before);
  assert.equal(summary().failures.value,1);
  assert.equal(summary().retries.value,0);
  const next = {...args,writes:[valid]};
  const grant = f.call("Dev","registerScope",next,"private-next");
  assert.equal(grant.state,"applied");
  assert.deepEqual(f.call("Dev","registerScope",next,"private-next"),grant);
  assert.throws(()=>f.call("Dev","registerScope",args,"private-next"),/operationId/);
  const stats = summary();
  assert.equal(stats.attempts.value,2);
  assert.equal(stats.failures.value,1);
  assert.equal(stats.retries.value,1);
  assert.equal(stats.takeovers.value,0);
  assert.deepEqual(stats.failureReasons,{policy:1});
  assert.deepEqual(f.wf.snapshot().modeComparisons.find(m=>m.projectId===projectId).test.scopeActivity,stats);
  const reader = new Store(join(f.dir,"workflow.sqlite"),{readOnly:true});
  t.after(()=>reader.close());
  assert.deepEqual(reader.scopeActivity.summary(projectId),f.store.scopeActivity.summary(projectId));
  const manual = { taskId, writes:[...f.store.read().tasks[0].writes,outside], reason:"private-reason" };
  f.call("Lead","reviseSchedule",manual,"private-manual");
  f.call("Lead","reviseSchedule",manual,"private-manual");
  assert.deepEqual(summary().takeoverReasons,{writes:1});
  assert.deepEqual(reader.scopeActivity.summary(projectId),f.store.scopeActivity.summary(projectId));
  assert.doesNotMatch(JSON.stringify(reader.db.prepare("SELECT * FROM scope_activity").all()),/private|src\/exams|not-approved/);
});

test("takeovers use actual scope changes and count each committed operation only once", t => {
  const store = new Store(":memory:");
  t.after(()=>store.close());
  store.change(s=>{
    s.roles.push({id:"dev",kind:"developer",projectId:"P"},{id:"lead",kind:"controller",projectId:"P"});
    s.tasks.push({id:"ticket",projectId:"P",readOnly:false,state:"assigned",developerId:"dev",testMode:true,
      reads:["api.ts"],writes:["page.ts"],scopePolicy:{allow:["api.ts"],deny:[]}},
      {id:"legacy",projectId:"P",state:"trial",readOnly:false});
  });
  const doCall = (id,command,fn,args={}) => store.operation(command==="registerScope" ? "dev":"lead",id,
    {command,args:{taskId:"ticket",...args}},fn);
  const summary = () => modeComparison(store.view(),"P",1000,store.scopeActivity.summary("P"));
  assert.deepEqual(summary().standard.scopeActivity.takeovers,{value:null,tickets:0});
  assert.deepEqual(summary().test.scopeActivity.failures,{value:null,tickets:0});
  const failed = (id,reason) => assert.throws(()=>doCall(id,"registerScope",s=>{
    s.tasks[0].writes.push("discarded");
    throw Error(reason);
  }));
  failed("fail-1","新增范围包含已有改动，须核对归属");
  failed("fail-1","相同操作");
  failed("fail-2","请先核对取红基线");
  assert.deepEqual(store.view().tasks[0].writes,["page.ts"]);
  doCall("grant-1","registerScope",()=>({state:"waiting"}));
  doCall("grant-2","registerScope",()=>({state:"applied"}));
  failed("fail-3","超出主控预授权范围：file");
  doCall("answer-1","answer",()=>({scopeGrant:{state:"applied",automatic:true}}));
  doCall("grant-3","registerScope",()=>({state:"applied"}));
  doCall("schedule-1","reviseSchedule",()=>({state:"stored"}),{after:[]});
  for (let i=0;i<2;i++) doCall("schedule-2","reviseSchedule",s=>{
    s.tasks[0].writes.push("extra.ts","another.ts");
    return {state:"stored"};
  });
  doCall("schedule-3","reviseSchedule",()=>({state:"applied",redBaselineRealigned:true}),{realignRedBaseline:true});
  doCall("confirm-1","confirmForeignDirty",()=>({state:"stored",confirmed:[{},{}]}));
  const stats = summary().test.scopeActivity;
  assert.deepEqual(stats.attempts,{value:6,tickets:1});
  assert.equal(stats.retries.value,2);
  assert.equal(stats.waiting.value,1);
  assert.deepEqual(stats.failureReasons,{ownership:1,baseline:1,policy:1});
  assert.deepEqual(stats.takeovers,{value:3,tickets:1});
  assert.deepEqual(stats.takeoverReasons,{writes:1,realign:1,foreign:1});
  assert.equal(stats.partialTickets,1);
  assert.deepEqual(store.scopeActivity.summary("other"),[]);
  const state = store.read();
  state.tasks[0].state="superseded";
  assert.equal(modeComparison(state,"P",1000,store.scopeActivity.summary("P")).test.scopeActivity.attempts.value,6,"replacing a ticket must not erase its coordination cost");
  store.operation("ui","delete-1",{command:"deleteProject",args:{projectId:"P"}},()=>({deleted:true}));
  assert.deepEqual(store.scopeActivity.summary("P"),[]);
});

test("a reused failed operation can recover without double-counting or suggesting an extra retry", t => {
  const store = new Store(":memory:");
  t.after(()=>store.close());
  store.change(s=>{
    s.roles.push({id:"dev",kind:"developer",projectId:"P"});
    s.tasks.push({id:"T",projectId:"P",readOnly:false,state:"assigned",developerId:"dev",testMode:true,scopePolicy:{}});
  });
  const register = (id,fn) => store.operation("dev",id,{command:"registerScope",args:{taskId:"T"}},fn);
  assert.throws(()=>register("my-op",()=>{throw Error("请先收口在途检查")}));
  assert.throws(()=>register("another",()=>{throw Error("冻结检查后仅允许新增实现文件")}));
  register("my-op",()=>({state:"applied"}));
  register("other",()=>({state:"applied"}));
  register("rebind",()=>({state:"rebind-required"}));
  const stats=modeComparison(store.view(),"P",1000,store.scopeActivity.summary("P")).test.scopeActivity;
  assert.equal(stats.attempts.value,4);
  assert.equal(stats.failures.value,3);
  assert.equal(stats.retries.value,1);
  assert.deepEqual(stats.failureReasons,{conflict:1,frozen:1,baseline:1});
});

test("older read-only databases do not require a telemetry migration", t=>{
  const legacy=new DatabaseSync(":memory:");
  t.after(()=>legacy.close());
  assert.deepEqual(new ScopeActivity(legacy,true).summary("P"),[]);
  assert.equal(legacy.prepare("SELECT count(*) AS n FROM sqlite_schema").get().n,0);
});
