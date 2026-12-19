import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { mkdirSync, readFileSync } from "node:fs";
import { Store } from "../src/store.mjs";
import { Workflow } from "../src/workflow.mjs";
import { fixture } from "./helpers/evidence-fixture.mjs";

const approve = f => f.call("Lead","approve",{text:"跨轮保留协作规则", source:"new requirement"});
const toggle = (f, enabled) => f.call("ui","setTestMode",{projectId:f.roles[0].projectId,enabled});
const readTask = (f, id=f.taskId) => f.store.read().tasks.find(t => t.id === id);
const readOnly = (f, requirementId) => f.call("Lead","dispatch",{requirementId,readOnly:true,writes:[],
  title:"补充定位",description:"读取接口约束",risk:"low",developerId:readTask(f).developerId});
const proposal = {name:"考试",allow:["src/exam","tests"],deny:["src/exam/permissions.ts"]};

test("the workbench switch freezes each round, including later tickets, across project and session boundaries",async t => {
  const f = await fixture(t);
  const before = readTask(f);
  const projectId = before.projectId;
  assert.equal(f.wf.workbenchSummary(projectId).modeComparison.standard.pending,1);
  assert.notEqual(before.testMode,true);
  assert.throws(()=>f.call("Lead","setTestMode",{projectId,enabled:true}),/工作台/);
  assert.throws(()=>f.call("ui","setTestMode",{projectId,enabled:"false"}),/布尔/);
  assert.throws(()=>f.call("Lead","setScopeModule",{...proposal,requirementId:before.requirementId}),/测试模式/);
  const other = join(f.dir,"other");
  mkdirSync(other);
  f.call("ui","createProject",{name:"other",root:other});
  const contextBefore = f.call("Lead","context");
  assert.doesNotMatch(f.call("Lead","guide").guide,/scopePending/);
  assert.equal(f.call("Lead","schema",{command:"saveTicket"}).optionalContractFields.scopePolicy,undefined);
  assert.equal(toggle(f,true).enabled,true);
  const contextAfter = f.call("Lead","context");
  assert.match(contextAfter.rules,/测试模式/);
  assert.equal(contextAfter.identityPrompt,contextBefore.identityPrompt);
  assert.equal(contextAfter.duties,contextBefore.duties);
  assert.deepEqual(readTask(f),before);
  const first = approve(f);
  assert.equal(first.testMode,true);
  assert.match(f.call("Lead","guide").guide,/scopePending/);
  assert.equal(f.call("Lead","schema",{command:"saveTicket",requirementId:before.requirementId}).modeGuide,undefined);
  assert.match(f.call("Lead","schema",{command:"saveTicket",requirementId:first.id}).optionalContractFields.scopePolicy,/模块/);
  const module = f.call("Lead","setScopeModule",{...proposal,requirementId:first.id});
  assert.equal(module.module.version,1);
  assert.throws(()=>f.call("Lead","setScopeModule",{...proposal,requirementId:first.id}),/版本/);
  const projects = f.wf.workbenchSummary(projectId).projects;
  assert.equal(projects.filter(p => p.testMode).length,1);
  assert.equal(projects.find(p => p.id===projectId).testMode,true);
  assert.notEqual(readTask(f,readOnly(f,before.requirementId).taskId).testMode,true);
  toggle(f,false);
  const later = readTask(f,readOnly(f,first.id).taskId);
  assert.equal(later.testMode,true);
  assert.equal(f.wf.workbenchSummary(projectId).tasks.find(row=>row.id===later.id).testMode,true);
  assert.notEqual(approve(f).testMode,true);
  assert.throws(()=>f.call("Lead","knowledge"),/关闭/);
  assert.deepEqual(f.call("Lead","knowledge",{requirementId:first.id}).scopeModules[0].allow,proposal.allow);
  assert.equal(f.wf.workbenchSummary(projectId).modeComparison.test.pending,0);
  const reader = new Store(join(f.dir,"workflow.sqlite"), {readOnly:true});
  try {
    const otherView = new Workflow(reader,{readOnly:true}).workbenchSummary(projectId);
    assert.equal(otherView.projects.find(p=>p.id===projectId).testMode,false);
    assert.equal(otherView.tasks.find(row=>row.id===later.id).testMode,true);
  } finally {reader.close();}
});

test("only the active developer can add clean preauthorized files, even after switching back",async t => {
  const extra = "src/exam/extra.cjs", dirty = "src/exam/dirty.cjs";
  const f = await fixture(t, "AssertionError", {initialFiles:{[extra]:"module.exports = 1;",[dirty]:"before"}});
  const taskId = f.taskId;
  const args = {taskId,reason:"补充实现",writes:[extra]};
  assert.throws(()=>f.call("Dev","registerScope",args),/预授权/);
  f.store.change(s=>{
    s.requirements[0].testMode=true;
    Object.assign(s.tasks[0], {testMode:true,scopePolicy:{allow:proposal.allow,deny:proposal.deny}});
  });
  f.wf.heartbeat(f.roles.map(r=>({id:r.name,state:r.name==="Dev"?"running":"idle",pending:0,jobs:0})));
  for (const who of ["Review","Lead","ui"]) assert.throws(()=>f.call(who,"registerScope",args),/责任开发/);
  for (const file of ["src/exam/permissions.ts","src/other.cjs","src/exam/../other.ts"]) {
    assert.throws(()=>f.call("Dev","registerScope",{...args,writes:[file]}));
  }
  assert.throws(()=>f.call("Dev","registerScope",{...args,ownedDirty:[extra]}),/新增/);
  const original = readTask(f);
  const granted = f.call("Dev","registerScope",args,"extra-file");
  assert.equal(granted.state,"applied");
  assert.deepEqual(f.call("Dev","registerScope",args,"extra-file").addedWrites,[extra]);
  const now = readTask(f);
  assert.deepEqual(now.writes.sort(),[...original.writes,extra].sort());
  assert.equal(now.scopeGrants.length,1);
  assert.deepEqual(now.controllerActions,[]);
  f.put(dirty,"user edit");
  assert.throws(()=>f.call("Dev","registerScope",{...args,writes:[dirty]}),/已有改动/);
  assert.equal(readFileSync(join(f.root,dirty),"utf8"),"user edit");
  assert.equal(readTask(f).scopeGrants.length,1);
});

test("a reservation is not an occupation, conflict queues without transferring a file and notifies once",async t => {
  const f=await fixture(t);
  const file="src/exam/extra.cjs";
  f.store.change(s=>{
    const task=s.tasks[0];
    Object.assign(task,{testMode:true,scopePolicy:{allow:proposal.allow,deny:[]}});
    s.tasks.push({...task,id:"peer",ticketKey:"EXAM-12",assignee:"peer-id",developerId:"peer-id",writes:[file],reads:[],
      verification:{checks:[],testWrites:[]},state:"assigned"});
  });
  const request = {taskId:f.taskId,reason:"新增实现文件",writes:[file]};
  f.store.change(s=>{s.tasks[1].scopeWait={peerId:f.taskId,reads:[],writes:s.tasks[0].writes};});
  assert.throws(()=>f.call("Dev","registerScope",request),/相互等待/);
  assert.equal(readTask(f).scopeWait,undefined);
  f.store.change(s=>{
    const peer=s.tasks[1];
    delete peer.scopeWait;
    peer.batchId="batch";
    s.tasks.push({...peer,id:"queued",state:"queued",dependencies:[f.taskId],writes:["src/exam/batch.cjs"]});
    s.validationBatches.push({id:"batch",taskIds:["peer","queued"]});
  });
  assert.throws(()=>f.call("Dev","registerScope",request),/相互等待/);
  assert.equal(readTask(f).scopeWait,undefined);
  f.store.change(s=>{
    s.validationBatches.pop();
    s.tasks.pop();
    delete s.tasks[1].batchId;
  });
  const response=f.call("Dev","registerScope",request);
  assert.equal(response.state,"waiting");
  assert.equal(readTask(f).scopeWait.peerId,"peer");
  assert.equal(f.call("Dev","inbox").tasks[0].evidenceProgress.stage,"waiting");
  assert.ok(!readTask(f).writes.includes(file));
  f.store.change(s=>{
    s.tasks[1].writes=["src/exam/other.cjs"];
    f.wf.schedule(s);
    f.wf.schedule(s);
  });
  assert.equal(readTask(f).scopeWait,undefined);
  assert.ok(!readTask(f).writes.includes(file));
  assert.equal(f.store.read().notices.filter(n=>n.key.startsWith("scope-available:")).length,1);
});
