import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { assertHeadlessCheck, bindHeadlessCheck, freezeHeadless, headlessPolicy, headlessProofCurrent, requiresHeadless } from "../src/headless-check.mjs";
import { fileSha256, fingerprint } from "../src/files.mjs";
import { fixture } from "./helpers/evidence-fixture.mjs";

const instruction="开发、复查、导出和旧版回归均须从进程启动起全程无窗口、无声、不抢焦点。";
const engine=path.resolve("Godot_v4.5.1-stable_win64.exe");
const flags=["--headless","--audio-driver","Dummy"];
const latest={testMode:true,validationVersion:1,automationVersion:1};
const check=argv=>({id:"quiet",stage:"full",argv,timeoutMs:10000,expectedExit:0,inputs:[]});
function project() {
  mkdirSync(".validation",{recursive:true});
  const dir=mkdtempSync(path.resolve(".validation/quiet-"));
  mkdirSync(path.join(dir,"project"));
  const root=realpathSync(path.join(dir,"project"));
  const put=(name,text)=>writeFileSync(path.join(root,name),text);
  put("package.json","{}");
  const policy=(...scripts)=>{
    const headlessCommands=scripts.map(file=>({argv:["node",file],files:{[file]:fileSha256(root,file)}}));
    const req={...latest,text:"Game verification"};
    freezeHeadless({root,id:"p"},req,{projects:{p:{headlessOnly:true,headlessCommands}}});
    return headlessPolicy(req,headlessCommands);
  };
  const run=(command,headlessPolicy)=>{
    const id=path.basename(mkdtempSync(path.join(dir,"check-")));
    const location=path.join(dir,id);
    const input=JSON.stringify([fingerprint(root,[])]);
    writeFileSync(path.join(location,"request.json"),JSON.stringify({id,headlessPolicy,root,
      check:command,files:[],input,rawPaths:[]}));
    execFileSync(process.execPath,[path.resolve("src/check-worker.mjs"),location],{windowsHide:true,timeout:20000});
    return JSON.parse(readFileSync(path.join(location,"result.json"),"utf8"));
  };
  return {put,policy,run,root};
}

test("only explicit headless instructions or execution settings on new test-mode approvals become frozen",()=>{
  for (const text of [instruction,"所有测试必须全程无头运行。","Tests must always run headless","Godot 使用 --headless。"])
    assert.equal(requiresHeadless(text),true,text);
  for (const text of ["可以用无头运行","headless is optional","不必强制无头","修复窗口缩放","后台测试","No Windows support","登录页面禁止弹出新窗口"])
    assert.equal(requiresHeadless(text),false,text);
  const {root,put}=project();
  put("AGENTS.md",instruction);
  for (const stale of [{testMode:true,validationVersion:1},{...latest,testMode:false},{...latest,validationVersion:0}]) {
    freezeHeadless({root,id:"p"},stale,{projects:{p:{headlessOnly:true}}});
    assert.equal(stale.headlessPolicy,undefined);
  }
  const req={...latest,text:"required to run headless"};
  freezeHeadless({root,id:"p"},req);
  assert.equal(req.headlessPolicy.source,"requirement");
});

test("Godot requires effective no-window and dummy-audio flags even in preparation",()=>{
  const {policy,root}=project();
  const p=policy();
  assertHeadlessCheck(root,check([engine,...flags,"--path",".","--","level1"]),p);
  for(const args of [[],["--headless"],["--audio-driver","Dummy"],["--",...flags],["++",...flags],
    ["--path",...flags],[...flags,"--windowed"],[...flags,"--display-driver","windows"],
    [...flags,"--audio-driver","WASAPI"],[...flags,"--headless=false"]]) {
    assert.throws(()=>assertHeadlessCheck(root,check([engine,...args]),p),/未测/);
    assert.throws(()=>assertHeadlessCheck(root,{...check([engine,...flags]),preSteps:[{argv:[engine,...args]}]},p),/未测/);
  }
  assert.throws(()=>assertHeadlessCheck(root,check([path.resolve("unreviewed.exe"),...flags]),p),/包装命令/);
});

test("workflow reads AGENTS.md only at approval and rejects unknown launchers before dispatch",async t=>{
  const options={testMode:true,initialFiles:{"AGENTS.md":instruction}};
  await assert.rejects(fixture(t,"AssertionError",options),/未测|包装命令/);
  const legacy=await fixture(t,"AssertionError",{...options,testMode:false});
  assert.equal(legacy.store.read().tasks[0].headlessPolicy,undefined);
  const f=await fixture(t,"AssertionError",{...options,argv:[engine,...flags]});
  assert.equal(f.store.read().tasks[0].headlessPolicy.source,"AGENTS.md");
  f.put("AGENTS.md","no restriction now");
  assert.equal(f.store.read().tasks[0].headlessPolicy.source,"AGENTS.md");
  const approved=f.call("Lead","approve",{text:instruction,source:"approved"});
  const argv=[path.resolve("python.exe"),"verify.py"];
  const args={requirementId:approved.id,sources:{spec:"spec.md",tickets:"tickets.md",attempts:"attempts.md"},tickets:[{
    key:"SECOND",title:"new script",description:"new script",developerId:f.roles.find(r=>r.kind==="developer").id,
    risk:"high",riskReason:"critical",writes:["impl2.cjs","verify.py"],
    verification:{testWrites:["verify.py"],acceptance:[{id:"AC1",text:"safe"}],
      checks:["red","green","full"].map(stage=>({id:stage,stage,argv,inputs:["impl2.cjs","verify.py"],
        covers:["AC1"],...(stage==="red" && {expectedOutput:"AssertionError"})}))}
  }]};
  f.put("verify.py","print('quiet verification')");
  assert.throws(()=>f.call("Lead","dispatchPlan",args),/headlessCommands/);
  const headlessCommands=[{argv,files:{"verify.py":fileSha256(f.root,"verify.py")}}];
  f.wf.execution={projects:{[approved.projectId]:{headlessCommands}}};
  const plan=f.call("Lead","dispatchPlan",args);
  assert.equal(f.store.read().tasks.find(t=>t.id===plan.tasks[0].taskId).headlessPolicy.source,"requirement");
});

test("worker rejects unreviewed or changed wrappers and takes the exact approved command only",()=>{
  const {root,run,put,policy}=project();
  put("quiet.cjs","require('node:fs').writeFileSync('passed.txt','ok')");
  const p=policy("quiet.cjs");
  const blocked=run(check(["node","quiet.cjs","extra"]),p);
  assert.equal(blocked.launchErrorCode,"headless-required");
  assert.equal(blocked.membersCanRetry,false);
  assert.equal(blocked.nextAction.command,"checkEvidence");
  assert.equal(existsSync(path.join(root,"passed.txt")),false);
  assert.equal(run(check(["node","quiet.cjs"]),p).exitCode,0);
  assert.equal(readFileSync(path.join(root,"passed.txt"),"utf8"),"ok");
  put("quiet.cjs","require('node:fs').writeFileSync('unsafe.txt','changed')");
  assert.equal(run(check(["node","quiet.cjs"]),p).launchErrorCode,"headless-required");
  assert.equal(existsSync(path.join(root,"unsafe.txt")),false);
});

test("new scripts can be reviewed after approval, but already queued jobs retain their original hash",()=>{
  const {root,put}=project();
  const config={projects:{p:{headlessOnly:true}}};
  const task={...latest,projectId:"p"};
  freezeHeadless({root,id:"p"},task,config);
  config.projects.p.headlessOnly=false;
  const argv=[path.resolve("python.exe"),"verify.py"];
  const job=()=>({root,check:check(argv)});
  put("verify.py","print('first')");
  const rule={argv,files:{"verify.py":fileSha256(root,"verify.py")}};
  const first=job();
  assert.throws(()=>bindHeadlessCheck(task,job(),config),e=>e.message.includes(rule.files["verify.py"]) && e.message.includes("headlessCommands"));
  config.projects.p.headlessCommands=[rule];
  bindHeadlessCheck(task,first,config);
  assert.equal(headlessProofCurrent(task,first),true);
  put("verify.py","print('second')");
  rule.files["verify.py"]=fileSha256(root,"verify.py");
  assert.throws(()=>bindHeadlessCheck(task,first,config),/未测/);
  assert.equal(headlessProofCurrent(task,first),false);
  const second=job();
  bindHeadlessCheck(task,second,config);
  assert.equal(headlessProofCurrent(task,second),true);
  assert.notDeepEqual(first.headlessPolicy,second.headlessPolicy);
});

test("worker rechecks step bytes after an earlier pre-step changes the next launcher",()=>{
  const {root,run,put,policy}=project();
  put("prepare.cjs","require('node:fs').appendFileSync('later.cjs','\\n//edited');require('node:fs').writeFileSync('built.txt','ok')");
  put("later.cjs","require('node:fs').writeFileSync('unsafe.txt','edited')");
  put("quiet.cjs","console.log('must not execute')");
  const result=run({...check(["node","quiet.cjs"]),preSteps:[
    {argv:["node","prepare.cjs"],outputs:["built.txt"],timeoutMs:5000},
    {argv:["node","later.cjs"],outputs:["unsafe.txt"],timeoutMs:5000}
  ]},policy("prepare.cjs","later.cjs","quiet.cjs"));
  assert.equal(result.launchErrorCode,"headless-required",result.launchError);
  assert.equal(existsSync(path.join(root,"built.txt")),true);
  assert.equal(existsSync(path.join(root,"unsafe.txt")),false);
});

test("workbench revocation after enqueue blocks the real runner's next claim without losing previous evidence",async t=>{
  const f=await fixture(t);
  const {projectId}=f.roles[0];
  const job=f.call("Dev","check",{taskId:f.taskId,checkId:"red",async:true});
  const before=f.store.read().checkJobs.find(j=>j.id===job.jobId);
  assert.equal(before.state,"queued");
  f.call("ui","setScreenPreference",{projectId,mode:"headless",expectedVersion:0});
  assert.equal(f.wf.claimCheck(job.jobId),null);
  const after=f.store.read().checkJobs.find(j=>j.id===job.jobId);
  assert.equal(after.state,"stale");
  assert.equal(after.startedAt,undefined);
  assert.deepEqual(after.check,before.check);
  assert.match(after.error,/无窗口/);
  assert.throws(()=>f.call("Dev","check",{taskId:f.taskId,checkId:"red",async:true}),/无窗口/);
});
