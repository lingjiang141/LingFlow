import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { Store } from "../../src/store.mjs";
import { Workflow } from "../../src/workflow.mjs";

export const denial="自动审批已拒绝创建可见游戏窗口和游戏视口截图。未启动游戏。需要负责人在本开发会话直接确认游戏窗口、游戏视口截图、进程内操作及帧率采样。";
export const dimensions=state=>Object.fromEntries(["requirements","implementation","system"].map(k=>[k,{state,evidence:"fixture observation"}]));
export function setup(t,{testMode=false,requirementText="验证游戏视口"}={}) {
  const root=mkdtempSync(join(tmpdir(),"lf-permission-")), db=join(root,"workflow.sqlite");
  const f={root,db,thread:randomUUID()};
  const reopen=()=>{ f.store?.close(); f.store=new Store(db); f.wf=new Workflow(f.store); };
  reopen();
  t.after(()=>f.store?.close());
  const call=(who,cmd,args={},op=randomUUID())=>f.wf.call(who==="Dev"?f.thread:who,cmd,args,op,who==="Dev"?"codex":"dsh");
  const ui=(...args)=>call("ui",...args),lead=(...args)=>call("Lead",...args),dev=(...args)=>call("Dev",...args);
  const {id:projectId}=ui("createProject",{name:"Tower",root});
  const controller=ui("addRole",{projectId,name:"Lead",kind:"controller",provider:"dsh"});
  const member=ui("addRole",{projectId,name:"Dev",kind:"developer",provider:"codex"});
  const beat=(now=Date.now())=>["dsh","codex"].flatMap(provider=>f.wf.heartbeat([{
    id:provider==="codex"?f.thread:"Lead",state:"idle",jobs:0,pending:0}],now,provider).deliveries);
  for (const [role,sessionId,provider] of [[controller,"Lead","dsh"],[member,f.thread,"codex"]]){
    const request=f.wf.request({roleId:role.id,sessionId,cwd:root},provider);
    if(!request.bound) ui("confirmBinding",{requestId:request.id});
    ui("enable",{roleId:role.id,enabled:true});
  }
  beat();lead("inbox");dev("inbox");
  if (testMode) ui("setTestMode",{projectId,enabled:true});
  const requirement=lead("approve",{text:requirementText,source:"verify the game"});
  const {taskId}=lead("dispatch",{requirementId:requirement.id,developerId:member.id,title:"屏幕验证",
    description:"隔离副本中仅游戏窗口、游戏视口截图、进程内操作和帧率采样。",risk:"low",readOnly:true,writes:[]});
  beat();dev("inbox");
  const receipt=(blocker=denial,args={})=>dev("report",{taskId,outcome:"blocked",summary:"未执行",blocker,dimensions:dimensions("unverified"),...args});
  const question=(text=denial,args={})=>dev("question",{taskId,blocking:true,text,...args});
  const answer=(questionId,resume=false)=>lead("answer",{taskId,questionId,text:"保留副本。等待本人许可。本回复不构成开窗授权。",resume});
  const task=()=>f.store.read().tasks.find(row=>row.id===taskId);
  return Object.assign(f,{taskId,task,controller,member,projectId,ui,dev,lead,receipt,question,answer,beat,reopen});
}
