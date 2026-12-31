import { createHash, randomUUID } from "node:crypto";
import { approvalTarget, closeWaitQuestions, currentTarget } from "./approval-wait.mjs";

// Only a trusted in-process host adapter can supply a pending request, open
// its own native decision UI and consume the original pending execution.
// A workbench click requests presentation. It never carries a decision.
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const invalid = () => { throw Error("原审批不再有效，未重投。请刷新并核对原执行会话"); };
function validTarget(target) {
  if (!target.structured || !target.connected || target.blocked) invalid();
}
function validate(target, request) {
  validTarget(target);
  if (!request || request.key!==target.key || request.sessionId!==target.sessionId ||
      typeof request.requestId!=="string" || !request.requestId.trim() || request.requestId.length>256 ||
      !Number.isSafeInteger(request.expiresAt) || request.expiresAt<=Date.now() ||
      typeof request.originalText!=="string" || !request.originalText.trim() || request.originalText.length>16384) invalid();
  const {requestId,expiresAt,key,sessionId,originalText}=request;
  return {requestId,expiresAt,key,sessionId,preview:hash([requestId,expiresAt,key,sessionId,originalText])};
}

export function approvalGateway(workflow,host,codex) {
  const presenting=new Set();
  async function lookup(args) {
    const target=await workflow.approvalTarget(args);
    const request=host && target.connected && target.structured && !target.blocked ? await host.pending(target) : null;
    if (!request) return {target};
    return {target,request,identity:validate(target,request)};
  }
  return {
    async open(args) {
      const {target,request,identity}=await lookup(args);
      if (request) return {originalText:request.originalText,expiresAt:identity.expiresAt,preview:identity.preview};
      if (target.provider!=="codex") throw Error("当前宿主要求本人进入原成员会话确认");
      return codex.navigateApproval(args,target.key);
    },
    async present(args) {
      const {target,request,identity}=await lookup(args);
      if (!identity || args.preview!==identity.preview || presenting.has(target.id)) invalid();
      presenting.add(target.id);
      let active=true, reserved, attempted=false;
      try {
        const receipt=await host.present(request,async decision=>{
          // Called by the native adapter after user input, at the point it
          // can atomically resolve this exact request once or discard it.
          if (!active || attempted || !["allow","deny"].includes(decision)) invalid();
          attempted=true;
          reserved=await workflow.reserveApproval(args,identity,decision);
          if (!active || Date.now()>=identity.expiresAt) invalid();
          return reserved.attemptId;
        },identity.preview);
        if (!reserved) invalid();
        return await workflow.finishApproval(reserved,receipt);
      } catch (error) {
        if (reserved) await workflow.finishApproval(reserved,null);
        throw error;
      } finally {
        active=false;
        presenting.delete(target.id);
      }
    },
  };
}

// Writer-only commands. A durable reservation precedes host resolution, so
// a timeout or lost receipt can never be interpreted as permission to retry.
export function reserveApproval(state,args,identity,decision) {
  const target=approvalTarget(state,args);
  validTarget(target);
  const {task,w}=currentTarget(state,args);
  if (target.key!==identity.key || identity.expiresAt<=Date.now()) invalid();
  for (const task of state.tasks) {
    if ([task.executionWait,...(task.approvalHistory??[])].some(item=>item?.provider===w.provider &&
        item.sessionId===w.sessionId && [item.attempt,...(item.pastAttempts??[])].some(a=>a?.requestId===identity.requestId)))
      invalid();
  }
  w.attempt={...identity,attemptId:randomUUID(),at:Date.now(),decision};
  w.status="submitting";
  task.ownerState="submitting";
  return {...w.attempt,taskId:w.taskId,id:w.id};
}

export function finishApproval(state,reservation,receipt) {
  const task=state.tasks.find(t=>t.id===reservation.taskId);
  const w=task?.executionWait, a=w?.attempt;
  if (!a || a.attemptId!==reservation.attemptId || w.status!=="submitting") return {state:"stale"};
  let current;
  try {
    // Recompute the original binding without restoring the pending state.
    const copy={...task,executionWait:{...w,status:"waiting-user"}};
    current=approvalTarget({...state,tasks:[copy]},{
      projectId:w.projectId,taskId:w.taskId,id:w.id,generation:w.generation,
      preferenceVersion:state.projects.find(p=>p.id===w.projectId).screenPreference?.version??0,
    });
    validTarget(current);
  } catch { current=undefined; }
  const confirmed=current?.key===a.key && Date.now()<a.expiresAt &&
    ["key","sessionId","attemptId","requestId","decision","preview"].every(k=>receipt?.[k]===a[k]) &&
    receipt.resolved===true;
  w.status=confirmed ? a.decision==="allow" ? "host-continued" : "denied" : "unknown";
  w.generation++;
  a.finishedAt=Date.now();
  if (w.status==="host-continued") {
    delete task.ownerState;
    closeWaitQuestions(task,w);
  } else if (task.ownerState==="submitting") task.ownerState=w.status;
  return {state:w.status};
}
