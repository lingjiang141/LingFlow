import { createHash } from "node:crypto";
import { checkInput, deliveryCheck, sameCheckRecipe } from "./check-receipts.mjs";
import { activeTaskIntervention } from "./task-intervention.mjs";
import { assertContractCurrent } from "./project-knowledge.mjs";

export const automated = task => task?.testMode === true && task.validationVersion === 1;
export const sequenceArgs = task => automated(task) ? { sequence: true } : {};
export const sequenceHint = "本组检查由后台依次执行。保持停写，结束当前等待回合，等结果回投。无需休眠、轮询或另跑同一命令。";
const stages = phase => phase === "red" ? ["red"] : ["green", "full", "regression"];
const ordered = (task, phase) => stages(phase).flatMap(stage => task.verification.checks.filter(c => c.stage === stage));
const guard = (condition, message) => {
  if (!condition) throw Object.assign(Error(message), { verificationCode: "contract-invalid" });
};

// Pin the entire frozen delivery, even for a scoped green. A continuation
// cannot silently switch to another candidate while resources are occupied.
function freeze(root, task) {
  const inputs = task.verification.checks.flatMap(check => check.inputs);
  return createHash("sha256").update(JSON.stringify([
    checkInput(root, task, { inputs }), task.verification, task.redBaseline, task.contractAcks,
    task.revision, task.scheduleVersion ?? 0, task.developerId,
  ])).digest("hex");
}

export function beginSequence(state, task, root, role, check, id) {
  guard(automated(task) && role.kind === "developer" && role.id === task.developerId &&
    ["assigned","rework"].includes(task.state), "仅新版测试票的责任开发可发起连续检查");
  const phase = check.stage === "red" ? "red" : "candidate";
  const checks = ordered(task, phase);
  guard(checks.some(c => c.id === check.id), "连续检查不包含主控探针");
  const next = checks.find(c => !deliveryCheck(state, task, c));
  if (!next) return {};
  guard(!state.checkJobs.some(j => (j.taskId === task.id || j.taskIds?.includes(task.id)) &&
    ["queued","launching","uncertain"].includes(j.state)), "已有在途检查，等回投后再执行");
  return { next, sequence: { id, phase, total: checks.length, index: checks.indexOf(next) + 1,
    pin: freeze(root, task), sessionId: role.sessionId } };
}

export function assertSequence(state, task, job) {
  const role = state.roles.find(r => r.id === job.requester);
  guard(automated(task) && role?.kind === "developer" && task.developerId === role.id && task.assignee === role.id &&
    role.projectId === task.projectId && state.projects.find(p => p.id === task.projectId)?.root === job.root &&
    role.enabled && !role.archivedAt && role.sessionId === job.sequence.sessionId &&
    ["assigned","rework"].includes(task.state) && !task.scopeConflict && !task.scopeWait &&
    !task.redBaselinePending && !task.readSuspension && !task.questions?.some(q => q.blocking && !q.answer) &&
    !activeTaskIntervention(task), "责任、停写或阻塞状态变化，连续检查已停止");
  assertContractCurrent(state, task);
  const checks = ordered(task, job.sequence.phase);
  guard(sameCheckRecipe(job.check, checks[job.sequence.index - 1] ?? {}) &&
    freeze(job.root, task) === job.sequence.pin, "候选、配方或基线发生变化，连续检查已停止");
  guard(checks.slice(0, job.sequence.index - 1).every(c => deliveryCheck(state, task, c)),
    "前序检查证据失效，连续检查已停止");
  return checks;
}

export function continueSequence(state, task, job) {
  const checks = assertSequence(state, task, job);
  guard(deliveryCheck(state, task, job.check, job.id), "本次检查证据已变化，连续检查已停止");
  const check = checks.slice(job.sequence.index).find(c => !deliveryCheck(state, task, c));
  if (!check) return;
  return { check, sequence: { ...job.sequence, index: checks.indexOf(check) + 1 } };
}

export function sequenceStatus(state, job) {
  if (!job?.sequence) return {};
  const last = state.checkJobs.findLast(x => x.sequence?.id === job.sequence.id && x.taskId === job.taskId);
  const waiting = ["queued","launching"].includes(last.state);
  return { sequenceStatus: { id:last.sequence.id, phase:last.sequence.phase, index:last.sequence.index,
    total:last.sequence.total, jobId:last.id, checkId:last.check.id, state:last.state,
    ...(waiting && {writeBlocked:true,waitForNotice:true, instruction:sequenceHint}),
    ...(last.sequenceStopped && { stopped:last.sequenceStopped }) } };
}
