import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setup,denial } from "./helpers/approval-fixture.mjs";
import { startServer } from "../src/server.mjs";
import { readConfig } from "../src/config.mjs";

test("bridge cannot grant, UI can only ask for presentation, host callback is guarded in SQLite writer",async t=>{
  const f=setup(t);
  f.question(denial,{approvalRequest:{operation:"显示游戏窗口",scope:"隔离游戏窗口",reason:"等待本人确认",effects:["window"]}});
  f.lead("inbox");
  f.store.close();
  f.store=null;
  const {bridgeToken}=readConfig(f.root);
  const expiresAt=Date.now()+120000, requestId=randomUUID();
  let presented=0,executed=0;
  const approvalHost={
    pending:target=>({sessionId:f.thread,key:target.key,expiresAt,requestId,originalText:"本地模拟宿主原文"}),
    async present(request,consume,preview) {
      presented++;
      const attemptId=await consume("allow");
      await assert.rejects(()=>consume("allow"));
      executed++;
      return {...request,attemptId,decision:"allow",resolved:true,preview};
    },
  };
  const codexOptions={pollMs:100,appToolsFactory:()=>({
    read:id=>({thread:{id,kind:"codex",hostId:"local",cwd:f.root,status:"idle"},turns:[]}),
    close(){},
  })};
  const app=await startServer({port:0,dataDir:f.root,approvalHost,codexOptions});
  t.after(()=>app.close());
  async function post(route,body,expected=200,bearer=app.uiToken) {
    const res=await fetch("http://127.0.0.1:"+app.port+"/api/"+route,{method:"POST",
      headers:{Authorization:"Bearer "+bearer,"Content-Type":"application/json"},body:JSON.stringify(body)});
    const result=await res.json();
    assert.equal(res.status,expected,JSON.stringify(result));
    return result;
  }
  for (const role of [f.controller,f.member]) await post("ui/call",{
    command:"enable",operationId:randomUUID(),args:{roleId:role.id,enabled:true},
  });
  await post("bridge/codex/attach",{pipe:"fixture"},200,bridgeToken);
  const summary=()=>post("ui/summary",{projectId:f.projectId,compact:true});
  let before=await summary();
  for (let i=0;i<60 && !before.projects[0].pendingApprovals?.[0]?.connected;i++) {
    await new Promise(resolve=>setTimeout(resolve,50));
    before=await summary();
  }
  const [target]=before.projects[0].pendingApprovals;
  assert.equal(target.connected,true);
  await post("ui/open-approval",target,401,bridgeToken);
  await post("bridge/call",{sessionId:"ui",command:"setScreenPreference",operationId:randomUUID(),
    args:{projectId:f.projectId,expectedVersion:0,mode:"allow"}},400,bridgeToken);
  await post("bridge/call",{sessionId:"Lead",command:"finishApproval",operationId:randomUUID(),args:target},400,bridgeToken);
  const preview=await post("ui/open-approval",{...target,sessionId:randomUUID(),decision:"allow"});
  assert.equal(preview.originalText,"本地模拟宿主原文");
  await post("ui/present-approval",{...target,decision:"allow",preview:randomUUID()},400);
  assert.equal(presented,0);
  const args={...target,preview:preview.preview};
  await post("ui/present-approval",args,401,bridgeToken);
  assert.equal(executed,0);
  assert.equal((await post("ui/present-approval",args)).state,"host-continued");
  await post("ui/present-approval",args,400);
  assert.equal(executed,1);
  const after=await summary();
  assert.notEqual(after.revision,before.revision);
  assert.equal(after.projects[0].pendingApprovals,undefined);
  assert.equal(after.tasks.find(task=>task.id===f.taskId).state,"assigned");
});
