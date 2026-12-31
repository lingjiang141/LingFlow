import test from "node:test";
import assert from "node:assert/strict";
import {boundaryChecklist, estimateChecks, planningAdvice} from "../src/validation-planning.mjs";
import {knowledgeCommand, knowledgeContext, knowledgeSummary, recordValidationLessons} from "../src/project-knowledge.mjs";

const enabled = {testMode:true,validationVersion:1,automationVersion:1};
const projectId = "p";
const lead = {id:"lead",kind:"controller",projectId};
const ids = result => (result.boundaryChecklist ?? []).map(row=>row.id);

test("game projects use state, input, reaction and timing boundaries without inventing account or export risks",()=>{
  const body = "角色技能、兽化权限，轮盘按键，战斗横扫，模式切换、即时追击、跨房存档、窗口宽度。申请授权只读依赖，导出试玩包。没有账号权限、在线服务或旧存档迁移。";
  const advice = boundaryChecklist(body,enabled);
  assert.equal(advice.projectType,"game");
  assert.deepEqual(ids(advice),["game-state","game-input","game-combat","game-time","game-target","game-reaction","game-save","game-layout"]);
  assert.ok(ids(boundaryChecklist("角色权限、管理员导出统计报表",enabled,"游戏")).includes("permissions"));
  assert.deepEqual(ids(boundaryChecklist("员工表格，角色权限和分页",enabled)),["layout","permissions","data"]);
  assert.ok(!ids(boundaryChecklist(body,{...enabled,automationVersion:undefined})).includes("game-state"));
  const state = {requirements:[{id:"r",projectId,text:"Godot 4"}],checkJobs:[]};
  const task = {...enabled,projectId,title:"同帧按键与隐形排队",requirementId:"r"};
  assert.deepEqual(ids(planningAdvice(state,task)),["game-input","game-time","game-reaction"]);
  assert.equal(planningAdvice(state,{...task,projectId:"other"}).projectType,undefined);
  assert.equal(planningAdvice(state,{...task,requirementId:"other",writes:["combat/fight.gd"]}).projectType,"game");
});

const check = (dir,stage="full",mode="full") => ({id:dir,stage,argv:["C:/tools/python/python.exe","tests/"+dir+"/verify.py",mode]});
const sample = (dir,elapsedMs,overrides={}) => ({projectId,state:"passed",check:check(dir),receipt:{elapsedMs},...overrides});

test("a new module gets only a low-confidence estimate from distinct similar successful entries in this project",()=>{
  const checkJobs = [
    sample("a",10),sample("b",200),sample("a",100),
    sample("other",1,{projectId:"other"}),sample("bad",2,{state:"failed"}),sample("stale",3,{invalidated:true}),
    sample("timeout",4,{receipt:{timedOut:true,elapsedMs:2000}}),sample("green",5,{check:check("green","green")}),
    sample("mode",6,{check:check("mode","full","focused")}),
    sample("cmd",7,{check:{...check("cmd"),argv:["node","tests/run/verify.py","full"]}}),
  ];
  const fresh=check("fresh");
  const cost = estimateChecks({checkJobs},projectId,[fresh],enabled);
  assert.equal(cost.detail[0].bodySource,"similar-entry");
  assert.equal(cost.detail[0].referenceSamples,2);
  assert.equal(cost.referenceColdMs,150);
  assert.equal(cost.coldMs,null);
  assert.deepEqual(cost.unknown,["fresh"]);
  assert.equal(estimateChecks({checkJobs},projectId,[fresh]).referenceColdMs,undefined);
  const mixed = estimateChecks({checkJobs},projectId,[fresh,check("new","red","focused")],enabled);
  assert.equal(mixed.referenceColdMs,null);
  assert.equal(mixed.detail[1].bodySource,"unknown");
  const withBuild = {...fresh,preSteps:[{argv:["npm","run","build"],outputs:["dist"]}]};
  assert.equal(estimateChecks({checkJobs},projectId,[withBuild],enabled).referenceColdMs,null);
  checkJobs.push(sample("fresh",490));
  const exact=estimateChecks({checkJobs},projectId,[fresh],enabled);
  assert.equal(exact.detail[0].bodySource,"same-command");
  assert.equal(exact.coldMs,490);
  assert.equal(exact.referenceColdMs,undefined);
});

test("technical observations link only current report and approved review; rework withdraws, final acceptance promotes",()=>{
  const requirement = {...enabled,id:"next",projectId};
  const project = {id:projectId,testMode:true};
  const task = {...enabled,projectId,id:"t",ticketKey:"S1",requirementId:"r",state:"trial",candidate:"v2",revision:2,
    verification:{testWrites:[]},risk:"high",deliveryVerification:{reportId:"report2",checks:[]},
    controllerEvidence:{candidate:"v2",at:Date.now()},writes:["game/play.gd"],title:"战斗追击",
    reviews:[{id:"rejected",verdict:"changes",candidate:"v1",findings:"SECRET"},
      {id:"review",verdict:"pass",candidate:"v2",revision:2,openItems:[{text:"SECRET-review",blocking:false}]}],
    reports:[{id:"report1",candidate:"v1",revision:1,openItems:[{blocking:false}]},
      {id:"report2",candidate:"v2",revision:2,openItems:[{text:"SECRET-report",blocking:false}]}]};
  const state={projects:[project],tasks:[task],checkJobs:[],requirements:[requirement,{...requirement,id:"r"}]};
  const logged=recordValidationLessons(state,task);
  assert.equal(logged.length,2);
  assert.deepEqual(recordValidationLessons(state,task),[]);
  const note=project.lessons.find(item=>item.observation.kind==="open-items");
  assert.deepEqual(note.observation.refs,[{section:"reports",id:"report2",index:0},{section:"reviews",id:"review",index:0}]);
  assert.doesNotMatch(JSON.stringify(project.lessons),/SECRET/);
  assert.equal(note.status,"technical");
  assert.match(knowledgeContext(state,lead,undefined,requirement),/待跟进/);
  assert.equal(knowledgeContext(state,lead,undefined,{...requirement,automationVersion:undefined}),"");
  assert.equal(knowledgeContext(state,lead,{...task,automationVersion:undefined}),"");
  const query=()=>knowledgeCommand(state,lead,"knowledge",{requirementId:"next",query:note.id}).lessons[0];
  assert.equal(query().current,true);
  const actualReview=task.reviews.at(-1);
  actualReview.openItems[0].blocking=true;
  assert.equal(query().current,false);
  actualReview.openItems[0].blocking=false;
  task.reviews.push({...actualReview,id:"withdrawn",verdict:"changes"});
  assert.equal(query().current,false);
  assert.deepEqual(recordValidationLessons(state,task),[]);
  task.reviews.pop();
  const review={taskId:task.id,id:note.id,evidence:"verified by reviewer"};
  assert.throws(()=>knowledgeCommand(state,lead,"reviewLesson",{...review,status:"verified"}),/自动经验/);
  task.state="rework";
  assert.equal(query().current,false);
  assert.equal(knowledgeSummary(project,state).lessons[0].status,"excluded");
  assert.equal(knowledgeContext(state,lead,undefined,requirement),"");
  task.state="trial";
  task.deliveryVerification.reportId="other";
  assert.equal(query().current,false);
  assert.deepEqual(recordValidationLessons(state,task),[]);
  task.deliveryVerification.reportId="report2";
  task.state="accepted"; task.acceptedAt=Date.now();
  assert.deepEqual(recordValidationLessons(state,task),logged);
  assert.equal(note.status,"verified");
  assert.equal(query().current,true);
  knowledgeCommand(state,lead,"reviewLesson",{...review,status:"retired"});
  assert.equal(query().current,false);
  assert.deepEqual(recordValidationLessons(state,task),[]);
  assert.equal(project.lessons.length,2);
  assert.equal(note.status,"retired");
  assert.equal(knowledgeContext(state,lead,undefined,requirement),"");
});
