import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { Store } from "../src/store.mjs";
import { Workflow } from "../src/workflow.mjs";
import { fixture } from "./helpers/evidence-fixture.mjs";

const file = "src/exam/AdminPage.cjs", original="module.exports = 'current';";
const regression = "e2e/legacy.test.cjs";
async function setup(t,mode=true) {
  const f = await fixture(t,"AssertionError",{initialFiles:{[file]:original,[regression]:"// legacy"},reads:[file]});
  if (mode) f.store.change(s=>{
    s.requirements[0].testMode = true;
    Object.assign(s.tasks[0],{testMode:true,scopePolicy:{allow:["src/exam","e2e"]}});
    for (const role of s.roles) {
      if (role.kind==="controller") role.seenSupervisionPolicy = 21;
      if (role.kind==="developer") role.seenSupervisionPolicy = 14;
    }
  });
  const taskId=f.taskId;
  const ask = args=>f.call("Dev","question",{taskId,text:"AC2 需要调整 AdminPage.cjs，能否改？",...args});
  const answer = (q,extra={},id)=>f.call("Lead","answer",{taskId,questionId:q.questionId,text:"采用同步刷新",...extra},id);
  return {...f,ask,answer,get:()=>f.store.read().tasks[0]};
}

test("restarting on an in-flight test ticket keeps session identities and upgrades both policies",async t=>{
  const f=await setup(t);
  const old=f.store.read().roles.map(({id,sessionId})=>[id,sessionId]);
  const q=f.ask({text:"同时更改页面和原回归吗？",scopeRequest:{writes:[file],regressionWrites:[regression]}});
  f.close();
  const db=new Store(join(f.dir,"workflow.sqlite"));
  t.after(()=>db.close());
  const wf=new Workflow(db);
  assert.ok(db.read().roles.every(r=>!r.enabled));
  for (const [roleId] of old) wf.call("ui","enable",{roleId,enabled:true},"restart-"+roleId);
  wf.heartbeat(old.map(([,id])=>({id,state:"idle",pending:0,jobs:0})));
  const lead=wf.call("Lead","inbox");
  const dev=wf.call("Dev","inbox");
  assert.deepEqual(db.read().roles.map(({id,sessionId})=>[id,sessionId]),old);
  assert.match(JSON.stringify(lead.context),/approveScope/);
  assert.match(JSON.stringify(dev.context),/scopeRequest/);
  assert.match(JSON.stringify(lead.context),/confirmForeignDirty/);
  assert.match(JSON.stringify(lead.context),/recoverRegistration/);
  assert.match(JSON.stringify(dev.context),/controllerNotified/);
  assert.match(JSON.stringify(dev.context),/writeBlocked/);
  assert.match(dev.context.duties,/按本票指引申请文件/);
  assert.doesNotMatch(dev.context.duties,/范围或资源扩充交主控/);
  const answer=wf.call("Lead","schema",{command:"answer"}).optional;
  const question=wf.call("Dev","schema",{command:"question"}).optional;
  assert.ok(answer.approveScope && answer.resume);
  assert.ok(question.scopeRequest && question.blocking);
  const action=lead.scopeGuide.active[0].scopeCheck.approvalAction;
  assert.equal(action.args.questionId,q.questionId);
  const result=wf.call("Lead",action.command,{...action.args,text:"同时改动，保留完整回归。"},"after-restart");
  assert.equal(result.scopeGrant.state,"applied");
  assert.deepEqual(result.scopeGrant.addedWrites.toSorted(),[file,regression].sort());
  const after=wf.call("Dev","inbox");
  assert.equal(after.context,undefined);
  assert.ok(after.tasks[0].scopeGuide);
  assert.ok(after.tasks[0].writes.includes(file) && after.tasks[0].writes.includes(regression));
});

test("existing windows get a fresh policy once and actionable guidance even after reading notices",async t=>{
  const f=await setup(t);
  const first = f.call("Dev","inbox");
  assert.match(JSON.stringify(first.context),/scopeRequest/);
  assert.deepEqual(first.tasks[0].scopeGuide.fields,["writes","regressionWrites"]);
  assert.equal(first.tasks[0].scopeGuide.command,undefined);
  assert.equal(first.tasks[0].scopeGuide.expansionCommand,"registerScope");
  assert.deepEqual(first.tasks[0].scopeGuide.readsInModule,[file]);
  const q=f.ask();
  assert.equal(q.scopeCheck.state,"eligible",q.scopeCheck.reason);
  assert.equal(q.scopeCheck.source,"mentioned-read");
  assert.deepEqual(q.scopeCheck.request,{writes:[file]});
  const inbox=f.call("Lead","inbox");
  assert.match(JSON.stringify(inbox.context),/approveScope/);
  assert.ok(inbox.notices.some(n=>n.summary.includes("approveScope")));
  const second=f.call("Lead","inbox");
  assert.equal(second.context,undefined);
  assert.equal(second.scopeGuide.active[0].questionId,q.questionId);
  assert.deepEqual(second.scopeGuide.active[0].scopeCheck.approvalAction.args,
    {taskId:f.taskId,questionId:q.questionId,approveScope:{writes:[file]}});
  assert.ok(!f.get().writes.includes(file));
  const reply = {approveScope:{writes:[file]}};
  const result=f.answer(q,reply,"explicit");
  assert.deepEqual(f.answer(q,reply,"explicit"),result);
  const task=f.get();
  assert.equal(task.state,"assigned");
  assert.equal(task.scopeGrants.length,1);
  assert.equal(task.scopeGrants[0].by,task.dispatchedBy);
  assert.equal(task.scheduleHistory.at(-1).by,task.dispatchedBy);
  assert.ok(!task.controllerActions.some(action=>action.addedWrites?.length));
  assert.equal(task.scopeGrants[0].questionId,q.questionId);
  assert.ok(task.writes.includes(file));
  assert.deepEqual(result.scopeGrant.addedWrites,[file]);
  assert.equal(f.call("Lead","inbox").scopeGuide.active[0].questionId,undefined);
  assert.ok(f.call("Dev","inbox").tasks[0].writes.includes(file));
  assert.equal(f.call("Dev","inspect",{taskId:f.taskId}).scopeGuide.readsInModule,undefined);
});

test("a proposal cannot grant rights, bypass policy, or answer a question when a file later drifts",async t=>{
  const f=await setup(t);
  const q=f.ask({blocking:true,scopeRequest:{writes:[file]}});
  assert.equal(q.scopeCheck.source,"developer");
  assert.equal(q.scopeCheck.state,"eligible",q.scopeCheck.reason);
  assert.throws(()=>f.answer(q,{approveScope:true}),/具体文件/);
  assert.throws(()=>f.answer(q,{approveScope:{writes:["src/shared.cjs"]}}),/预授权/);
  assert.throws(()=>f.answer(q,{approveScope:{writes:["../other"]}}),/越界/);
  assert.throws(()=>f.call("Dev","answer",{taskId:f.taskId,questionId:q.questionId,text:"批准",approveScope:{writes:[file]}}),/主控/);
  f.put(file,"// subsequent unrelated edit");
  assert.throws(()=>f.answer(q,{approveScope:{writes:[file]}}),/已有改动/);
  assert.equal(f.get().questions[0].answer,null);
  assert.equal(f.answer(q,{text:"同意改 AdminPage.cjs"}).scopeCheck.state,"needs-review");
  assert.ok(!f.get().writes.includes(file));
  assert.equal(f.get().scopeGrants.length,0);
});

test("the controller can approve an existing regression only in its proper field and stage",async t=>{
  const f=await setup(t);
  const q=f.ask({text:"同步旧断言",scopeRequest:{regressionWrites:[regression]}});
  assert.equal(q.scopeCheck.state,"eligible",q.scopeCheck.reason);
  assert.throws(()=>f.answer(q,{approveScope:{writes:[regression]}}),/regressionWrites/);
  const result=f.answer(q,{approveScope:q.scopeCheck.request});
  assert.deepEqual(result.scopeGrant.addedTestWrites,[regression]);
  assert.ok(f.get().verification.checks.find(c=>c.stage==="full").inputs.includes(regression));
  const plain=f.ask({text:"用户意图是否要改？"});
  assert.equal(plain.scopeCheck,undefined);
  f.answer(plain);
});

test("ordinary tickets and stopped tickets retain plain questions and cannot gain rights by answer",async t=>{
  const f=await setup(t,false);
  const plain=f.ask();
  assert.equal(plain.scopeCheck,undefined);
  assert.equal(f.call("Lead","schema",{command:"answer"}).approveScope,undefined);
  assert.equal(f.call("Dev","schema",{command:"question"}).scopeRequest,undefined);
  assert.equal(f.call("Lead","inbox").scopeGuide,undefined);
  assert.throws(()=>f.answer(plain,{approveScope:{writes:[file]}}),/预授权/);
  assert.equal(f.answer(plain).state,"stored");
  f.store.change(s=>Object.assign(s.tasks[0],{testMode:true,scopePolicy:{allow:["src/exam"]}}));
  const q=f.ask({scopeRequest:{writes:[file]}});
  f.store.change(s=>Object.assign(s.tasks[0],{state:"paused",assignee:null}));
  assert.throws(()=>f.answer(q,{approveScope:{writes:[file]}}),/预授权/);
  assert.equal(f.answer(q).state,"stored");
  assert.ok(!f.get().writes.includes(file));
});
