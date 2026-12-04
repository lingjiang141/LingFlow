import { ownerStatus } from "./owner-status.mjs";
export function resumeTask(state, task, role, reason, now = Date.now()) {
  const fail = message => { throw Object.assign(Error(message), { verificationCode: "contract-invalid" }); };
  if (!role || role.kind !== "controller" || role.projectId !== task.projectId) fail("仅本项目主控可 resumeTask");
  if (!["assigned", "rework", "paused", "reviewing", "waiting_review", "waiting_verification"].includes(task.state) || task.releasedScope) fail("仅未释放范围且仍有开发、审查或独立验证责任的原票可恢复");
  const developerStage = ["assigned", "rework", "paused"].includes(task.state) && !task.pausedFrom;
  const ownerId = task.state === "reviewing" ? task.assignee : developerStage ? task.developerId : null;
  const member = state.roles.find(member => member.id === ownerId);
  const status = ownerId ? ownerStatus(state, task, now, ownerId) : null;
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
  const approval = task.checkRevisionApproval;
  const checkRevisionRevoked = Boolean(approval && !approval.revokedAt);
  if (checkRevisionRevoked) {
    approval.revokedAt = now;
    approval.revocationReason = "resumeTask";
  }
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
