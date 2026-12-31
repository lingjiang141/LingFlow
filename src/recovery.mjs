import { ownerStatus } from "./owner-status.mjs";

// Only a queued or executing check explains an otherwise quiet member turn.
// An uncertain check needs reconciliation and is not evidence of activity.
export function runningMemberCheck(state, memberId) {
  return state.checkJobs?.some(job => job.requester === memberId && ["queued", "launching"].includes(job.state));
}

export function sessionWait(state, task) {
  if (!["assigned", "rework", "reviewing"].includes(task.state)) return;
  const member = state.roles.find(item => item.id === task.assignee);
  const job = state.checkJobs.find(item => ["queued", "launching", "uncertain"].includes(item.state) &&
    (item.taskId === task.id || item.taskIds?.includes(task.id)));
  // Keep the existing check-specific repair (for example, a measured
  // preparation timeout) when no session fault needs to be diagnosed.
  if (!task.deliveryIssue && job?.state === "uncertain" && (job.nextAction || job.classification === "preparation-timeout")) return;
  if (!job && !member?.jobs && !task.deliveryIssue) return;
  const nextAction = job ? { command: "checkStatus", args: { jobId: job.id } } : null;
  if (!member?.connectedAt || member.bridgePresent === false || Date.now() - member.connectedAt >= 15000)
    return { waitingFor: "heartbeat", reason: "原会话心跳已过期。核对宿主连接，收到新心跳前不能续接。", nextAction };
  if (job) return {
    waitingFor: job.state === "uncertain" ? "check-reconciliation" : "unfinished-check",
    reason: job.state === "uncertain" ? "原检查结果待对账，先核对原作业。" : "原检查尚未结束，等待检查回执，无需续接。",
    nextAction,
  };
  if (member.jobs > 0) return { waitingFor: "background-jobs",
    reason: `成员有 ${member.jobs} 个后台作业，等待作业结束和新心跳，无需续接。`, nextAction };
}

export function revokeCheckRevision(task, reason, now) {
  const approval = task.checkRevisionApproval;
  if (!approval || approval.revokedAt) return false;
  approval.revokedAt = now;
  approval.revocationReason = reason;
  return true;
}

export function resumeTask(state, task, role, reason, now = Date.now()) {
  const fail = message => { throw Object.assign(Error(message), { verificationCode: "contract-invalid" }); };
  if (!role || role.kind !== "controller" || role.projectId !== task.projectId) fail("仅本项目主控可 resumeTask");
  if (!["assigned", "rework", "paused", "reviewing", "waiting_review", "waiting_verification"].includes(task.state) || task.releasedScope) fail("仅未释放范围且仍有开发、审查或独立验证责任的原票可恢复");
  const developerStage = ["assigned", "rework", "paused"].includes(task.state) && !task.pausedFrom;
  const ownerId = task.state === "reviewing" ? task.assignee : developerStage ? task.developerId : null;
  const member = state.roles.find(member => member.id === ownerId);
  const status = ownerId ? ownerStatus(state, task, now, ownerId) : null;
  if (status?.awaitingUser && task.state!=="paused") fail(status.approval.next+" 请核对 pendingApprovals，不能重投。");
  if (status && !status.silent && task.state !== "paused")
    fail("责任正在执行或状态未确认：" + status.blockers.map(item => `${item.code}：${item.detail}`).join("；"));
  const previous = { writes: [...task.writes], state: task.state, deliveredAt: task.deliveredAt, deliveryIssue: task.deliveryIssue };
  if (developerStage) {
    task.resumeState = task.state === "rework" || task.reworkReason ? "rework" : "assigned";
    task.state = "queued";
    task.deliveredAt = null;
    task.resumePending = true;
    if (member) {
      member.resumeTaskAfter = now;
      delete member.patrolEpisode;
    }
  } else {
    if (task.pausedFrom && task.candidate && task.reworkReason && !task.reworkEvidence?.length &&
        ["waiting_review", "reviewing", "waiting_verification", "waiting_batch", "ready", "trial"].includes(task.pausedFrom)) {
      previous.pausedFrom = task.pausedFrom;
      previous.reworkReason = task.reworkReason;
      delete task.reworkReason;
    }
    task.state = task.pausedFrom ?? (task.state === "reviewing" ? "waiting_review" : task.state);
    delete task.pausedFrom;
    task.assignee = null;
    task.reviewDeliveredAt = null;
  }
  task.waitReason = null;
  delete task.deliveryIssue;
  task.scheduleVersion = (task.scheduleVersion ?? 0) + 1;
  const checkRevisionRevoked = revokeCheckRevision(task, "resumeTask", now);
  (task.scheduleHistory ??= []).push({ previous, reason, by: role.id, at: now, resumed: true });
  delete task.ownerSilentSince; delete task.ownerSilentForMs; delete task.ownerState; delete task.ownerSilentNotified;
  return { state: "stored", taskId: task.id, scheduleVersion: task.scheduleVersion, recoveredBy: "resume",
    previousOwnerState: status?.ownerState ?? "none", ...(checkRevisionRevoked && { checkRevisionRevoked: true }) };
}
export function sessionIssue(task, reason, detail, now, attempt = 0) {
  task.deliveryIssue = { reason, detail, at: now, attempt };
}

export function rebindResult(receipt, operationId) {
  return { ...receipt, state: "applied", operationId,
    summary: receipt.summary ?? { from: receipt.rebind?.from, to: receipt.rebind?.to, confirmedPaths: receipt.rebind?.overlap } };
}
