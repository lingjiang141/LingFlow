import { randomUUID, createHash } from "node:crypto";
import { threadIdPattern } from "../adapters/codex/protocol.mjs";
import { releasedTaskScope } from "./task-scope.mjs";

const active = new Set(["assigned","rework","paused"]);
const unresolved = new Set(["waiting-user","deferred","submitting","denied","failed","unknown"]);
const trim = (text,length=320) => String(text??"").replace(/[\u0000-\u001f]+/g," ").trim().slice(0,length);
const fail = message => { throw Error(message); };
const revision = task => task.scheduleVersion??0;
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const projectFor = (state,task) => state.projects.find(p=>p.id===task.projectId);
const memberFor = (state,task) => state.roles.find(m=>m.id===task.developerId && m.projectId===task.projectId && !m.archivedAt);
const screenEffects = {
  window:"显示游戏窗口（可能短暂获得焦点）", viewport:"仅截取游戏视口", input:"仅在游戏进程内模拟操作", fps:"采集游戏帧率和时延",
};
const exclusions="不截桌面或其他窗口，不发送系统级输入，不访问玩家存档或操作其他应用。";
const denyPattern=/(?:审批|审查器|宿主|执行环境|权限请求).{0,60}(?:拒绝|驳回|不认可|未认可|未获认可|未通过|拦截|本人确认)|(?:需要|等待|请).{0,30}(?:用户|负责人|本人).{0,25}(?:许可|授权|批准|直接确认)|(?:approval|permission).{0,24}(?:denied|rejected|required)/i;
const outside=/桌面截图|全屏截图|全桌面|系统级(?:键鼠|输入)|读取玩家存档|其他应用|其他窗口|系统设置|录屏|麦克风|摄像头|上传|删除/;
const game=/游戏|开窗|有窗|视口|画面取证|屏幕验证|帧率|\b(?:game|viewport|screenshot|visible window|fps)\b/i;
const effectsFor=text=>[
  ...(/窗口|开窗|有窗|屏幕验证/.test(text)?["window"]:[]),
  ...(/截图|截取|视口留图|画面取证|保存游戏视口/.test(text)?["viewport"]:[]),
  ...(/进程内|模拟操作|游戏内输入/.test(text)?["input"]:[]),
  ...(/帧率|时延|fps/i.test(text)?["fps"]:[]),
];

// Detection can only create an informational wait. It never issues a grant.
function describe(task,text,request) {
  if (request===undefined && !denyPattern.test(text)) return;
  if (request!==undefined && (!request || Array.isArray(request) || typeof request!=="object" ||
      !["operation","scope","reason"].every(k=>typeof request[k]==="string" && request[k].trim() && request[k].length<=600) ||
      Object.keys(request).some(k=>!["operation","scope","reason","effects"].includes(k))))
    fail("approvalRequest 须给出 operation、scope、reason，可选 effects。不能代替用户或宿主作决定");
  const content=request ? request.operation+" "+request.scope : text;
  const screen=game.test(content);
  const effects=request?.effects??(screen?effectsFor(content):[]);
  if (!Array.isArray(effects) || effects.length>4 || effects.some(key=>typeof key!=="string" || !Object.hasOwn(screenEffects,key)))
    fail("游戏影响仅可指定 window、viewport、input、fps");
  const gameOnly=screen && !outside.test(content) && effects.length>0 &&
    (!request || effectsFor(content).every(effect=>effects.includes(effect)));
  const operation=request?.operation??(gameOnly?"游戏画面验证":trim(task.title,120));
  const scope=request?.scope??(gameOnly?effects.map(k=>screenEffects[k]).join("、"):trim(text));
  return {operation,scope,reason:request?.reason??trim(text,600),gameOnly,screen:screen||!!effects.length,
    effects:[...new Set(effects)].sort(),structured:Boolean(request)};
}

function sameAssignment(task,w,member) {
  return w.taskId===task.id && w.projectId===task.projectId && w.revision===task.revision &&
    w.schedule===revision(task) && w.memberId===task.developerId && w.memberId===task.assignee &&
    w.sessionId===member?.sessionId && w.binding===(member?.bindingGeneration??0) &&
    w.provider===(member?.provider??"dsh") && !releasedTaskScope(task);
}

export function pendingWait(task) {
  const w=task.executionWait;
  return w && !w.deliveredAt && unresolved.has(w.status) && active.has(task.state) && !releasedTaskScope(task) ? w : undefined;
}

// Reassignment invalidates actions on the old card. It must not hide work
// from a new owner or absorb that owner's questions.
export function waitingOwner(state,task) {
  const w=pendingWait(task);
  return w && sameAssignment(task,w,memberFor(state,task));
}

export function recordWait(state,task,member,entry,request,execution) {
  if (member?.id!==task.developerId || member.id!==task.assignee || !member.sessionId ||
      !active.has(task.state) || !(entry.blocking || entry.outcome==="blocked")) return;
  const desc=describe(task,entry.blocker??entry.text,request);
  if (!desc) return;
  const old=task.executionWait;
  const field=entry.blocking?"questionId":"reportId";
  // A shorter receipt and a more specific question can describe the same
  // stop. Keep one notice but invalidate the prior card if effects grow.
  const paired=old && sameAssignment(task,old,member) && !old[field] && old.gameOnly && desc.gameOnly &&
    !old.structured && !desc.structured && old.status==="waiting-user";
  const same=old && sameAssignment(task,old,member) && (
    (old.structured===desc.structured && old.operation===desc.operation && old.scope===desc.scope &&
      JSON.stringify(old.effects)===JSON.stringify(desc.effects)) ||
    (!desc.structured && old.gameOnly && desc.gameOnly && desc.effects.every(key=>old.effects.includes(key))));
  if (same) {
    if (!pendingWait(task) && entry.blocking && !old.questionId) {
      entry.answer="该事项已由执行会话接续，未重投。";
      entry.resolvedByProgress=true;
    }
    old[field]??=entry.id;
    entry.approvalId=old.id;
    return {wait:old,duplicate:true};
  }
  if (paired) {
    const effects=[...new Set([...old.effects,...desc.effects])].sort();
    old.effects=effects;
    old.scope=effects.map(k=>screenEffects[k]).join("、");
    old.reason=desc.reason;
    old.generation++;
    old[field]=entry.id;
    entry.approvalId=old.id;
    return {wait:old,duplicate:true};
  }
  if (task.executionWait) {
    const prior=task.executionWait;
    (task.approvalHistory??=[]).push({...prior,retiredAt:Date.now()});
    closeWaitQuestions(task,prior,"该事项已由新范围取代，原请求失效。");
  }
  const wait={...desc,id:randomUUID(),projectId:task.projectId,taskId:task.id,memberId:member.id,sessionId:member.sessionId,
    provider:member.provider??"dsh",revision:task.revision,schedule:revision(task),binding:member.bindingGeneration??0,
    status:"waiting-user",at:entry.at,generation:0,[field]:entry.id};
  // A screen decision is never a waiver of the round's frozen restrictions.
  if (wait.screen && (execution?.projects?.[task.projectId]?.headlessOnly ||
      state.requirements?.find(row=>row.id===task.requirementId)?.headlessPolicy)) wait.headlessOnly=true;
  entry.approvalId=wait.id;
  task.executionWait=wait;
  task.ownerState=waitCard(state,task)?.state;
  delete task.ownerSilentSince;
  delete task.ownerSilentForMs;
  delete task.ownerSilentNotified;
  if (task.deliveryIssue?.reason==="member-silent") delete task.deliveryIssue;
  return {wait,duplicate:false};
}

export function waitCard(state,task,now=Date.now()) {
  const w=pendingWait(task);
  if (!w) return;
  const member=memberFor(state,task),project=projectFor(state,task);
  const current=sameAssignment(task,w,member);
  const connected=current && member.enabled && member.bridgePresent!==false && member.state!=="offline" &&
    member.connectedAt>0 && now-member.connectedAt<15000;
  const paused=task.state==="paused" || Boolean(task.readSuspension || task.scopeWait ||
    task.intervention?.mode==="stop" && ["requested","draining"].includes(task.intervention.state));
  const frozen=task.headlessPolicy || w.headlessOnly;
  const restricted=w.screen && (project.screenPreference?.mode==="headless" || frozen);
  const status=paused?"paused":!current?"assignment-changed":restricted?"restricted":w.status;
  const canAct=status==="waiting-user" && current;
  const codex=w.provider==="codex" && threadIdPattern.test(w.sessionId);
  const threadLink=codex && current ? "codex://threads/"+w.sessionId : undefined;
  const next={
    "assignment-changed":"责任、版本或会话已变。请核对原票，由当前责任成员重新申报。",
    paused:"任务已暂停。先由主控核实停写状态，许可不会自动恢复暂停的任务。",
    restricted:"项目或本轮已限制屏幕验证。保留未测记录，不能按旧许可执行。",
    deferred:"已暂缓，不会自动重试。需要时回到此处继续确认。",
    denied:"宿主已拒绝。未获新许可前请勿重试。",
    failed:"执行失败。先核对失败回执，确认原因。",
    submitting:"正在等待宿主确认。不要重复操作。",
    unknown:"审批结果未确认。请核对执行会话中的原请求，禁止重投。",
  }[status] ?? (codex?"当前 Codex 消息桥不能代批。请本人进入原开发会话核对范围，再按宿主提示确认。":"请本人在原执行会话核对操作并按宿主提示确认。");
  const confirmation=w.gameOnly ? "仅本次同意在本项目隔离副本中"+w.effects.map(k=>screenEffects[k]).join("、")+"。"+exclusions :
    "请先向我展示原请求的操作及影响范围，等我确认后再按宿主流程执行。";
  return {id:w.id,projectId:w.projectId,project:project.name,taskId:task.id,title:task.title,ticketKey:task.ticketKey,
    memberId:w.memberId,member:current?member.name:"原责任成员",provider:w.provider,revision:w.revision,schedule:w.schedule,
    operation:w.operation,scope:w.scope,reason:w.reason,effects:w.effects,screen:w.screen,questionId:w.questionId,reportId:w.reportId,
    state:status,waitingSince:w.at,connected:Boolean(connected),canAct,threadLink,next,
    ...(canAct && {confirmation}),generation:w.generation,preferenceVersion:project.screenPreference?.version??0};
}

export function waitingContext(state,projectId) {
  const pendingApprovals=[];
  for (const task of state.tasks) if (task.projectId===projectId && task.executionWait) {
    const card=waitCard(state,task);
    if (card) pendingApprovals.push(card);
  }
  const pref=state.projects.find(row=>row.id===projectId)?.screenPreference;
  return {...(pendingApprovals.length && {pendingApprovals}),...(pref && {screenPreference:pref})};
}

export function updateScreenPreference(state,args) {
  const project=state.projects.find(p=>p.id===args.projectId);
  if (!project || !["ask","allow","headless"].includes(args.mode) ||
      (project.screenPreference?.version??0)!==args.expectedVersion) fail("项目或屏幕偏好版本已变化，请刷新后重新操作");
  const preference={version:args.expectedVersion+1,at:Date.now(),mode:args.mode,source:"workbench",
    scope:Object.values(screenEffects).join("、")+"。"+exclusions,hostApprovalRequired:true};
  (project.screenPreferenceHistory??=[]).push(preference);
  project.screenPreference=preference;
  return preference;
}

export function currentTarget(state,args,allowHold=false) {
  const task=state.tasks.find(t=>t.id===args.taskId && t.projectId===args.projectId);
  const card=task && waitCard(state,task);
  if (!card || card.id!==args.id || args.generation!==card.generation || args.preferenceVersion!==card.preferenceVersion ||
      card.state==="assignment-changed" || (!allowHold && !card.canAct)) fail("确认事项已变化、已处理或当前不可执行，请刷新原票");
  return {task,w:task.executionWait,card};
}

export function holdWait(state,args) {
  const {task,w,card}=currentTarget(state,args,true);
  if (!(args.defer===true && card.canAct || args.defer===false && ["deferred","denied","failed"].includes(card.state)))
    fail("暂缓状态已变化");
  if (w.attempt) {
    (w.pastAttempts??=[]).push(w.attempt);
    delete w.attempt;
  }
  w.status=args.defer?"deferred":"waiting-user";
  w.generation++;
  w.updatedAt=Date.now();
  task.ownerState=w.status;
  return {id:w.id,state:w.status};
}

// Member progress is a report of activity, never a host credential. It cannot
// enqueue work, waive a test, approve another action or resume a suspended task.
export function observeContinuation(state,task,member,args) {
  const w=pendingWait(task), update=args.approvalUpdate;
  if (!w && !update) return;
  if (!w || member.id!==w.memberId || !sameAssignment(task,w,member)) {
    if (update) fail("许可事项或原会话已变");
    return;
  }
  if (update && (update.id!==w.id || !["continuing","failed","denied"].includes(update.state)))
    fail("approvalUpdate 仅可按当前 id 报告 continuing、failed、denied");
  if (!update && !(w.gameOnly && /(?:本会话|本人|直接).{0,40}(?:获|收到|确认).{0,100}(?:许可|同意|批准|授权)/.test(args.text) &&
    /继续|已启动|已执行/.test(args.text) && !/未获|尚未|未执行|未启动|拒绝|禁止|未收到|等待|转述/.test(args.text))) return;
  if (!waitCard(state,task)?.canAct) {
    if (update) fail("当前事项已暂缓、受限或已变化");
    return;
  }
  w.status=update?.state==="failed"?"failed":update?.state==="denied"?"denied":"member-continuing";
  w.observedAt=Date.now();
  if (w.status!=="member-continuing") w.reason=trim(args.text,600);
  w.generation++;
  if (w.status==="member-continuing") {
    delete task.ownerState;
    closeWaitQuestions(task,w);
  } else task.ownerState=w.status;
}

export function closeWaitQuestions(task,w,reason="此审批待办已由执行会话接续。") {
  for (const q of task.questions??[]) if (!q.answer && q.approvalId===w.id && !q.scopeCheck) {
    q.answer=reason+"仅为进度记录，不是用户授权。";
    q.resolvedByProgress=true;
  }
}

export function approvalTarget(state,args) {
  const {task,w,card}=currentTarget(state,args);
  const member=memberFor(state,task);
  const blocked=task.questions?.some(q=>q.blocking && !q.answer && q.approvalId!==w.id) ||
    task.scopePending || task.developerChecksPending || task.intervention?.state==="requested" ||
    state.checkJobs.some(j=>(j.taskId===task.id || j.taskIds?.includes(task.id)) && ["queued","launching","uncertain"].includes(j.state));
  const binding={projectId:w.projectId,taskId:w.taskId,requirementId:task.requirementId,revision:w.revision,schedule:w.schedule,
    memberId:w.memberId,sessionId:w.sessionId,provider:w.provider,binding:w.binding,enabled:member.enabled,enabledAt:member.enabledAt,
    id:w.id,generation:w.generation,preferenceVersion:card.preferenceVersion,
    interventionId:task.intervention?.id??null, operation:w.operation,scope:w.scope,effects:w.effects};
  return {...binding,key:digest(binding),structured:w.structured,connected:card.connected,blocked:Boolean(blocked)};
}
