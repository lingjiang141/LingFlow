import test from "node:test";
import assert from "node:assert/strict";
import { setup,dimensions } from "./helpers/approval-fixture.mjs";

test("an answered approval question and its blocked receipt outlive a read inbox and a service restart",t=>{
  const f=setup(t);
  const {questionId}=f.question();
  f.lead("inbox");
  f.receipt("可见游戏窗口预检在创建进程前被自动审批拒绝。主控转述的许可未获认可，未生成截图。");
  const answer=f.answer(questionId);
  assert.equal(answer.resume.attempted,false);
  assert.equal(f.task().state,"assigned");
  f.dev("inbox"); f.lead("inbox"); f.reopen();
  for (const role of [f.controller,f.member]) f.ui("enable",{roleId:role.id,enabled:true});
  f.beat(); f.lead("inbox"); f.dev("inbox");
  const now=Date.now()+720000;
  f.beat(now);
  const result=f.lead("inbox");
  assert.equal(result.notices.length,0);
  assert.equal(result.pendingApprovals?.length,1,"inbox lost the open user decision, owner="+f.task().ownerState);
  const [pending]=result.pendingApprovals;
  assert.equal(pending.taskId,f.taskId);
  assert.equal(pending.threadLink,"codex://threads/"+f.thread);
  assert.equal(pending.state,"waiting-user");
  assert.match(pending.confirmation,/游戏视口/);
  assert.equal(f.task().ownerState,"waiting-user");
  assert.equal(f.task().blockedReports.length,1);
  assert.equal(f.wf.workbenchSummary(f.projectId,{compact:true}).projects[0].pendingApprovals.length,1);
  assert.equal(f.lead("context").pendingApprovals.length,1);
  assert.equal(f.lead("diagnoseTask",{taskId:f.taskId}).classification,"waiting-user");
  assert.equal(f.beat(now+1000).length,0);
});

import { approvalGateway } from "../src/approval-gateway.mjs";
import { createCodexAdapter } from "../adapters/codex/index.mjs";
import { bindHeadlessCheck } from "../src/headless-check.mjs";
import { randomUUID } from "node:crypto";
import { denial } from "./helpers/approval-fixture.mjs";

const request={operation:"游戏测量",scope:"独立副本的游戏窗口、游戏视口截图、进程内操作和帧率",
  reason:"执行审批要求本人确认",effects:["window","viewport","input","fps"]};
function makeHost(f,decision="allow") {
  const {approval:args}=f.question(denial,{approvalRequest:request});
  const target=f.wf.approvalTarget(args);
  const native={key:target.key,sessionId:f.thread,requestId:randomUUID(),
    originalText:"原始游戏窗口请求 / 仅本次",expiresAt:Date.now()+60000};
  const metrics={launches:0,prompts:0};
  const host={
    pending:()=>native,
    async present(req,consume,preview) {
      metrics.prompts++;
      const attemptId=await consume(decision);
      if (decision==="allow") metrics.launches++;
      return {attemptId,...req,preview,decision,resolved:true};
    },
  };
  const gateway=approvalGateway(f.wf,host);
  async function preview() {
    const shown=await gateway.open(args);
    assert.equal(shown.originalText,native.originalText);
    return {...args,preview:shown.preview};
  }
  return {args,native,metrics,host,gateway,preview};
}

test("only the native host can resolve its original request once, even with double click and reconnect",async t=>{
  const f=setup(t),h=makeHost(f);
  const args=await h.preview();
  assert.equal(h.metrics.launches,0);
  const results=await Promise.allSettled([h.gateway.present(args),h.gateway.present(args)]);
  assert.deepEqual(results.filter(r=>r.status==="fulfilled").map(r=>r.value),[{state:"host-continued"}]);
  assert.equal(h.metrics.prompts,1);
  assert.equal(h.metrics.launches,1);
  assert.equal(f.task().state,"assigned");
  assert.equal(f.task().executionWait.attempt.requestId,h.native.requestId);
  assert.equal(f.lead("inbox").pendingApprovals,undefined);
  f.reopen();
  const current=approvalGateway(f.wf,h.host);
  await assert.rejects(()=>current.present(args));
  assert.equal(h.metrics.launches,1);
});

test("Codex fallback only navigates to the bound local thread, never posts a message or launches",async t=>{
  const f=setup(t),args=f.question().approval;
  const navigated=[],sent=[];
  let wrongThread=false;
  const adapter=createCodexAdapter({
    async codexBindings(){return [];},
    approvalTarget:a=>f.wf.approvalTarget(a),
  },{appToolsFactory:()=>({
    read:id=>({thread:{id:wrongThread?randomUUID():id,kind:"codex",hostId:"local"}}),
    navigate:id=>navigated.push(id), send:(...args)=>sent.push(args),close(){},
  })});
  t.after(()=>adapter.close());
  await adapter.attach({pipe:"fixture"});
  const gateway=approvalGateway(f.wf,undefined,adapter);
  assert.deepEqual(await gateway.open({...args,sessionId:randomUUID(),decision:"allow"}),{opened:true});
  wrongThread=true;
  await assert.rejects(()=>gateway.open(args));
  await assert.rejects(()=>gateway.present({...args,decision:"allow",preview:"pretend"}));
  assert.deepEqual(navigated,[f.thread]);
  assert.equal(sent.length,0);
  assert.equal(f.task().executionWait.status,"waiting-user");
});

test("equal text from lead and member is never a credential, direct progress retires the wait without any restart",t=>{
  const f=setup(t);
  const quote="同意本次游戏开窗、游戏截图、进程内操作及帧率测试。";
  const first=f.receipt().approval;
  const q=f.question();
  assert.equal(q.approval.id,first.id);
  assert.equal(f.lead("inbox").notices.length,1);
  f.lead("answer",{taskId:f.taskId,questionId:q.questionId,text:quote});
  f.dev("progress",{taskId:f.taskId,text:quote});
  f.dev("progress",{taskId:f.taskId,text:"主控转述本人已收到许可，继续等待。"});
  assert.equal(f.task().executionWait.status,"waiting-user");
  assert.equal(f.lead("inbox").pendingApprovals.length,1);
  f.dev("inbox");
  f.dev("progress",{taskId:f.taskId,text:"本会话已直接收到负责人「"+quote+"」复核原副本一致，继续原只读调查，沿正常执行审批。"});
  assert.equal(f.task().executionWait.status,"member-continuing");
  assert.equal(f.task().executionWait.attempt,undefined);
  assert.equal(f.lead("inbox").pendingApprovals,undefined);
  f.receipt(); f.question(); f.beat();
  assert.equal(f.lead("inbox").notices.length,0);
  assert.equal(f.task().questions.length,1);
  assert.equal(f.task().ownerState,undefined);
  assert.equal(f.task().state,"assigned");
  assert.equal(f.beat().length,0);
  assert.throws(()=>f.dev("report",{taskId:f.taskId,summary:"缺证据"}),/必要检查/);
  f.dev("report",{taskId:f.taskId,summary:"独立夹具已验证",checks:[{command:"fixture",exitCode:0,evidence:"validated in fixture"}],dimensions:dimensions("pass")});
  assert.equal(f.task().state,"ready");
  assert.equal(f.task().blockedReports.length,2);
});

test("defer is persistent and project preferences are versioned, revocable and UI-only",async t=>{
  const f=setup(t),h=makeHost(f),args=await h.preview();
  const change={projectId:f.projectId,mode:"headless",expectedVersion:0};
  assert.throws(()=>f.lead("setScreenPreference",change),/工作台/);
  assert.throws(()=>f.dev("deferApproval",{...args,defer:true}),/工作台/);
  f.ui("deferApproval",{...args,defer:true});
  const pending=()=>f.lead("inbox").pendingApprovals[0];
  assert.equal(pending().state,"deferred");
  assert.throws(()=>f.dev("progress",{taskId:f.taskId,text:"已继续",approvalUpdate:{id:args.id,state:"continuing"}}));
  f.ui("deferApproval",{...pending(),defer:false});
  await assert.rejects(()=>h.gateway.present(args));
  f.ui("setScreenPreference",{...change,mode:"allow"});
  assert.equal(pending().state,"waiting-user");
  assert.throws(()=>f.ui("setScreenPreference",change));
  f.ui("setScreenPreference",{...change,expectedVersion:1});
  assert.equal(pending().state,"restricted");
  assert.throws(()=>f.wf.approvalTarget(pending()));
  const project=f.store.read().projects[0];
  assert.deepEqual(project.screenPreferenceHistory.map(p=>p.mode),["allow","headless"]);
  const job={root:f.root,check:{argv:["godot.exe"]}};
  assert.throws(()=>bindHeadlessCheck(f.task(),job,{},project),/无窗口/);
  assert.throws(()=>bindHeadlessCheck(f.task(),job,{},{}),/无窗口/);
  assert.equal(h.metrics.launches,0);
});

test("assignment, command, version, pause, expiry, cross-project and revocation invalidate outstanding confirmations",async t=>{
  const f=setup(t),h=makeHost(f),args=await h.preview();
  await assert.rejects(()=>h.gateway.present({...args,projectId:randomUUID()}));
  for (const key of ["originalText","sessionId","requestId","key","expiresAt"]) {
    const prev=h.native[key];
    h.native[key]=key==="expiresAt"?Date.now()-1:randomUUID();
    await assert.rejects(()=>h.gateway.present(args));
    h.native[key]=prev;
  }
  for (const [field,value] of [["state","paused"],["scheduleVersion",123],["revision",99],["assignee",randomUUID()],["developerId",randomUUID()]]) {
    const prev=f.task()[field];
    f.store.change(s=>{s.tasks[0][field]=value;});
    await assert.rejects(()=>h.gateway.present(args));
    f.store.change(s=>{s.tasks[0][field]=prev;});
  }
  const expanded=f.question(denial,{approvalRequest:{...request,scope:"改为桌面截图"}}).approval;
  assert.notEqual(expanded.id,args.id);
  assert.doesNotMatch(expanded.confirmation,/同意/);
  await assert.rejects(()=>h.gateway.present(args));
  f.store.change(s=>{s.roles.find(m=>m.id===f.member.id).bindingGeneration++;});
  assert.equal(f.lead("inbox").pendingApprovals[0].state,"assignment-changed");
  assert.throws(()=>f.wf.approvalTarget(expanded));
  assert.equal(h.metrics.launches,0);
});

test("revoke or stop while the native UI is open prevents consumption",async t=>{
  const f=setup(t),h=makeHost(f),args=await h.preview();
  const present=h.host.present;
  h.host.present=async (...inputs)=>{
    f.ui("setScreenPreference",{projectId:f.projectId,mode:"headless",expectedVersion:0});
    return present(...inputs);
  };
  await assert.rejects(()=>h.gateway.present(args));
  assert.equal(h.metrics.launches,0);
});

test("denied, unknown and late decisions never launch or retry",async t=>{
  for (const outcome of ["denied","unknown"]) {
    const f=setup(t),h=makeHost(f,"deny"),args=await h.preview();
    const present=h.host.present;
    let late;
    h.host.present=async(...inputs)=>{
      const receipt=await present(...inputs);
      late=receipt;
      return outcome==="denied"?receipt:{...receipt,sessionId:randomUUID()};
    };
    assert.equal((await h.gateway.present(args)).state,outcome);
    f.receipt(denial,{approvalRequest:request});
    assert.equal(f.task().executionWait.status,outcome);
    assert.equal(f.wf.finishApproval(f.task().executionWait.attempt,late).state,"stale");
    await assert.rejects(()=>h.gateway.present(args));
    assert.equal(h.metrics.launches,0);
  }
});

test("ordinary questions, offline owners, manual pauses and reported failures remain distinct",t=>{
  const f=setup(t);
  f.question("规格里模式 A 和 B 有矛盾，由主控决定采用哪个。");
  f.beat();
  assert.equal(f.task().ownerState,"waiting-controller");
  assert.equal(f.lead("inbox").pendingApprovals,undefined);
  const {approval}=f.question();
  f.dev("progress",{taskId:f.taskId,text:"前置执行失败",approvalUpdate:{id:approval.id,state:"failed"}});
  assert.equal(f.lead("inbox").pendingApprovals[0].state,"failed");
  f.store.change(s=>{s.tasks[0].state="paused";});
  assert.equal(f.lead("inbox").pendingApprovals[0].state,"paused");
  f.reopen();
  assert.equal(f.wf.workbenchSummary(f.projectId,{compact:true}).projects[0].pendingApprovals[0].connected,false);
});

test("test mode read-only investigation: early receipt, later question, direct recovery and stale retry",async t=>{
  const f=setup(t,{testMode:true});
  const receipt=f.receipt("可见游戏窗口预检在创建进程前被自动审批拒绝。转述屏幕验证和截图许可未被认可。");
  assert.equal(f.lead("inbox").notices.length,1);
  const q=f.question("游戏窗口、游戏视口截图、进程内操作及帧率需要负责人直接确认，审批已拒绝。");
  assert.match(q.approval.confirmation,/帧率/);
  assert.throws(()=>f.wf.approvalTarget(receipt.approval));
  assert.equal(receipt.approval.id,q.approval.id);
  assert.equal(f.lead("inbox").notices.length,0);
  assert.equal(f.task().testMode,true);
  assert.equal(f.task().readOnly,true);
  assert.equal(f.task().verification,null);
  f.answer(q.questionId);
  assert.throws(()=>f.lead("redeliver",{taskId:f.taskId,reason:"不能重复投递"}),/pendingApprovals/);
  assert.match(f.lead("context").stateDigest,/pendingApprovals/);
  assert.match(f.dev("schema",{command:"question"}).optional.approvalRequest,/登记/);
  assert.equal(f.dev("inbox").tasks[0].approval.id,q.approval.id);
  f.dev("progress",{taskId:f.taskId,approvalUpdate:{id:q.approval.id,state:"continuing"},text:"已由原会话接续"});
  assert.equal(f.lead("list").pendingApprovals,undefined);
  assert.throws(()=>f.dev("progress",{taskId:f.taskId,approvalUpdate:{id:q.approval.id,state:"continuing"},text:"迟到"}));
});

test("an actual yieldForSchedule while the approval is shown cannot be undone by an answer or native decision",async t=>{
  const f=setup(t),h=makeHost(f),args=await h.preview();
  const present=h.host.present;
  h.host.present=async(...input)=>{
    f.dev("yieldForSchedule",{taskId:f.taskId,reason:"主动暂停，保留原现场"});
    return present(...input);
  };
  await assert.rejects(()=>h.gateway.present(args));
  assert.equal(h.metrics.launches,0);
  const answer=f.answer(args.questionId,true);
  assert.equal(answer.resume.attempted,false);
  assert.equal(f.task().state,"paused");
  assert.equal(f.lead("inbox").pendingApprovals[0].state,"paused");
  assert.throws(()=>f.dev("progress",{taskId:f.taskId,approvalUpdate:{id:args.id,state:"continuing"},text:"已继续"}));
});

test("a lost host receipt survives restart and cannot cause a second consumption",async t=>{
  const f=setup(t),h=makeHost(f),args=await h.preview();
  const reservation=f.wf.reserveApproval(args,{...h.native,preview:args.preview},"allow");
  f.reopen();
  assert.equal(f.task().executionWait.status,"unknown");
  assert.equal(f.wf.finishApproval(reservation,{...reservation,resolved:true}).state,"stale");
  assert.equal(f.task().executionWait.status,"unknown");
  await assert.rejects(()=>approvalGateway(f.wf,h.host).present(args));
});

test("later project preference cannot waive a frozen restriction even on read-only work",t=>{
  const f=setup(t,{testMode:true,requirementText:"游戏测试全程无窗口无声"});
  const change={projectId:f.projectId,mode:"allow",expectedVersion:0};
  f.ui("setScreenPreference",change);
  const {approval}=f.question();
  assert.equal(approval.state,"restricted");
  assert.equal(approval.canAct,false);
  assert.equal(approval.confirmation,undefined);
  assert.throws(()=>f.wf.approvalTarget(approval));
});

test("identical explicit wording cannot transfer another session's native request",async t=>{
  const quote="同意本次游戏开窗、游戏截图、进程内操作及帧率测试。";
  const f=setup(t),h=makeHost(f);
  h.native.originalText=quote;
  h.native.sessionId=f.controller.sessionId??"Lead";
  await assert.rejects(()=>h.gateway.open(h.args));
  assert.equal(h.metrics.launches,0);
  h.native.sessionId=f.thread;
  const shown=await h.gateway.open(h.args);
  assert.equal(shown.originalText,quote);
  assert.equal(h.metrics.launches,0);
  await h.gateway.present({...h.args,preview:shown.preview});
  assert.equal(h.metrics.launches,1);
});
