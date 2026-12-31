import test from "node:test";
import assert from "node:assert/strict";
import { boundaryChecklist, estimateChecks, planningAdvice } from "../src/validation-planning.mjs";
import { knowledgeCommand, knowledgeContext, recordValidationLessons } from "../src/project-knowledge.mjs";
import { fixture } from "./helpers/evidence-fixture.mjs";

const projectId="p";
const stageCheck = stage => ({ id:stage,stage,argv:["node","playwright","test","page","--grep","case"],
  preSteps:[{argv:["npm","run","build"],outputs:["dist"],timeoutMs:400000}] });
const checks=["red","green","full","regression"].map(stageCheck);
checks[3].argv=checks[3].argv.slice(0,4);
const history=checks.map((check,i)=>({id:"job"+i,projectId,taskId:"t",check,state:"passed",finishedAt:i+100,
  receipt:{elapsedMs:130000,preparation:{elapsedMs:120000,cached:false}}}));

test("scope planning returns measured cold and conditional reuse without treating missing times as zero",()=>{
  const state={checkJobs:[...history,...history.map(j=>({...j,projectId:"other",receipt:{elapsedMs:2}}))]};
  const cost=estimateChecks(state,projectId,checks);
  assert.equal(cost.coldMs,520000);
  assert.equal(cost.withReuseMs,280000);
  assert.equal(cost.preparationGroups,2);
  const secondRed=[...checks,{...checks[0],id:"red2"}];
  assert.equal(estimateChecks(state,projectId,secondRed).preparationGroups,2);
  assert.equal(estimateChecks(state,projectId,secondRed,{state:"rework"}).preparationGroups,3);
  assert.equal(estimateChecks(state,projectId,secondRed,{redBaseline:{isolated:true}}).preparationGroups,3);
  assert.deepEqual(cost.repeatedGreenFull,[["green","full"]]);
  assert.equal(cost.regressions,1);
  const partial=estimateChecks({checkJobs:history.slice(0,2)},projectId,checks);
  assert.equal(partial.coldMs,null);
  assert.deepEqual(partial.unknown,["full","regression"]);
  assert.deepEqual(planningAdvice(state,{testMode:true}),{});
  assert.deepEqual(boundaryChecklist("更新帮助文案"),{});
  assert.deepEqual(boundaryChecklist("表格布局、角色权限和分页，整文件全绿").boundaryChecklist.map(r=>r.id),
    ["layout","permissions","data","regression"]);
});

test("acceptance stores bounded observations with provenance and no raw review or log content",()=>{
  const project={id:projectId,testMode:true};
  const task={id:"t",projectId,requirementId:"r",ticketKey:"A",state:"trial",testMode:true,validationVersion:1,
    writes:["web/page","e2e/ui"],reads:[],verification:{checks,testWrites:["e2e/ui"]},acceptedAt:Date.now(),
    deliveryVerification:{reportId:"proof"},candidate:"final",description:"响应式布局",
    reviews:[{id:"r1",verdict:"changes",candidate:"first",findings:"SECRET-DO-NOT-INJECT"},{id:"r2",candidate:"final",verdict:"pass"}]};
  const state={projects:[project],requirements:[{id:"r",projectId,testMode:true}],tasks:[task],checkJobs:[
    {...history[3],id:"failed",state:"failed",finishedAt:1,output:"SECRET-DO-NOT-INJECT"},...history]};
  assert.deepEqual(recordValidationLessons(state,task),[]);
  task.state="accepted";
  assert.equal(recordValidationLessons(state,task).length,3);
  assert.deepEqual(recordValidationLessons(state,task),[]);
  assert.doesNotMatch(JSON.stringify(project.lessons),/SECRET/);
  const lead={id:"controller",kind:"controller",projectId};
  const related={...task,id:"t2",state:"assigned",writes:["web/page"]};
  state.tasks.push(related);
  assert.match(knowledgeContext(state,lead,related),/断点/);
  assert.doesNotMatch(knowledgeContext(state,lead,related),/既有回归/);
  assert.equal(knowledgeContext(state,lead,{...related,writes:["other"]}),"");
  const lesson=project.lessons.find(i=>i.observation.kind==="review-layout");
  knowledgeCommand(state,lead,"reviewLesson",{taskId:task.id,id:lesson.id,status:"retired",evidence:"no longer used"});
  assert.doesNotMatch(knowledgeContext(state,lead,related),/断点/);
  task.deliveryVerification.reportId="other";
  assert.equal(knowledgeContext(state,lead,related),"");
});

test("new requirement and schema offer a read-only cost and edge checklist before freezing",async t=>{
  const f=await fixture(t,"AssertionError",{testMode:true});
  const approval=f.call("Lead","approve",{text:"调整试卷表格宽度",source:"用户批准"});
  assert.equal(approval.boundaryChecklist[0].id,"layout");
  const args={command:"registerChecks",taskId:f.taskId,checks};
  const preview=f.call("Dev","schema",args);
  assert.equal(preview.estimateOnly,true);
  assert.equal(preview.validationCost.preparations,4);
  assert.equal(f.store.read().checkJobs.length,0);
  assert.throws(()=>f.call("Review","schema",args));
});
