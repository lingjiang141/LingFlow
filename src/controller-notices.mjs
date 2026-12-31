import { parseCommandArgs } from './command-arguments.mjs';
import { activeWake, selfDiagnosticNotice } from './wake-state.mjs';
import { malformedResumeKey, malformedResumePrefix, stalledTurnId } from './wake-policy.mjs';
import { obsoleteMemberNotice } from "./member-notices.mjs";
import { waitingOwner } from "./approval-wait.mjs";
import { runningMemberCheck } from "./recovery.mjs";
import { releasedTaskScope } from "./task-scope.mjs";
export const inspectionCommands = new Set(['inspect','list','checkStatus','checkEvidence','diagnoseTask','deliveryEvidence']);
export const inspectionMetadata = Symbol.for('lingflow.inspection.metadata');
export const silentResumeText = '角色开启时没有待续责任。';
export const resumeText = '角色已开启或请求续接。读取收件箱内原责任和恢复索引，核对实际工作区、候选与检查回执后续接。';
const reviewWakeKinds = /^(review|question|answer|message):/;
export const admissionNoticeKind = key => /^(preflight-ready|dependency-ready):/.exec(key)?.[1];
export const controllerPassiveNotice = notice => Boolean(admissionNoticeKind(notice.key)) ||
  notice.key.startsWith("turn-stale:") && notice.diagnostic !== "stalled-turn";
export const isCheckRevisionNotice = notice => /^check-revision-(requested|registered):/.test(notice.key);
export function currentCheckRevisionNotice(task, notice) {
  if (task?.state !== "paused" || task.releasedScope || task.candidate) return false;
  const approval = task.checkRevisionApproval;
  if (notice.key.startsWith("check-revision-registered:"))
    return !approval && notice.key === `check-revision-registered:${task.id}:${task.scheduleVersion}`;
  return task.assignee === notice.roleId && task.developerId === notice.roleId &&
    approval?.id && !approval.revokedAt && approval.scheduleVersion === (task.scheduleVersion ?? 0) &&
    notice.key === `check-revision-requested:${task.id}:${approval.id}`;
}

export function roleHasOpenResponsibility(role, state) {
  const reviewer = role.kind === 'reviewer';
  if (state.tasks.some(task => task.assignee === role.id && !waitingOwner(state,task) && (['assigned', 'rework', 'reviewing'].includes(task.state) ||
    !reviewer && task.state === 'waiting_verification' && !task.candidate && task.fingerprintRecovery) &&
    (!reviewer || task.candidate && task.state === 'reviewing'))) return true;
  // A question may already have an answer even if its inbox entry is unread.
  const wakeKinds = reviewer ? reviewWakeKinds : /^(question|answer|dispatch|review|check|check-revision-requested):/;
  const pending = state.notices.filter(notice => notice.roleId === role.id && !notice.readAt &&
    !notice.workConfirmedAt && !notice.expiredAt && wakeKinds.test(notice.key));
  if (!pending.length) return false;
  // Check results are passive during normal delivery. Reopening still restores
  // the controller's verification work until the ticket has been summarized.
  if (role.kind === 'controller' && pending.some(n => n.key.startsWith('check:') &&
      state.tasks.some(task => task.id === n.taskId && !releasedTaskScope(task) && !['trial', 'accepted'].includes(task.state)))) return true;
  return selectWakeNotices(state, role, pending, { ignoreFailed: true }).actionable;
}

export function isSilentNotice(role, notice) {
  const taskPatrol = notice.taskId && notice.key.startsWith('patrol-resume:');
  return notice.silent === true || role.kind === 'reviewer' && !notice.key.startsWith('resume:') &&
    !taskPatrol && !notice.key.startsWith(malformedResumePrefix) && !reviewWakeKinds.test(notice.key);
}
export function inspectedEntities(command, raw, result) {
  if (command === "messages") return result?.[inspectionMetadata] ?? null;
  if (!inspectionCommands.has(command) || !result || ['missing-argument','not-found','invalid-argument-json','invalid-arguments-shape'].includes(result.error)) return null;
  const args = parseCommandArgs(raw), tasks = new Set(), jobs = new Set();
  if (typeof args.taskId === 'string') tasks.add(args.taskId);
  if (typeof args.jobId === 'string') jobs.add(args.jobId);
  if (command === 'list') for (const task of result.tasks ?? []) tasks.add(task.id);
  for (const job of Array.isArray(result) ? result : result.items ?? []) {
    if (job.id) jobs.add(job.id); if (job.taskId) tasks.add(job.taskId);
  }
  if (['checkStatus','checkEvidence'].includes(command) && result.id) jobs.add(result.id);
  if (result.taskId) tasks.add(result.taskId);
  return { tasks: [...tasks], jobs: [...jobs], ...(command === "diagnoseTask" && { diagnosedTaskId: args.taskId }), ...result[inspectionMetadata] };
}

export function selectWakeNotices(s, role, unread, { ignoreFailed = false } = {}) {
  const reads = s.controllerReads?.[role.id];
  const controller = role.kind === 'controller';
  const abandoned = new Set(ignoreFailed ? [] : (s.wakes ?? []).filter(wake => wake.state === "failed" && !wake.consumedAt && wake.roleId === role.id)
    .flatMap(wake => wake.failedNoticeIds ?? wake.noticeIds));
  for (const wake of s.wakes ?? []) if (wake.roleId === role.id && activeWake(wake))
    for (const id of wake.noticeIds) abandoned.delete(id);
  const notices = unread.filter(notice => !notice.workConfirmedAt).map(notice => {
    if (selfDiagnosticNotice(notice)) return { ...notice, actionable: false, suppress: true, suppressionReason: "wake-diagnostic" };
    const silent = isSilentNotice(role, notice);
    const [kind, ref, phase] = notice.key.split(':');
    if (notice.key.startsWith(malformedResumePrefix) && notice.key !== malformedResumeKey(role))
      return { ...notice, actionable: false, critical: false, suppress: true, suppressionReason: "resolved" };
    if (kind === "git-drift" && notice.suppressed)
      return { ...notice, actionable: false, critical: false, suppress: true, suppressionReason: "disjoint-commit" };
    if (controller && notice.diagnostic === "stalled-turn") {
      const member = s.roles.find(item => item.id === notice.blockedRoleId);
      const active = member?.enabled && !member.archivedAt && member.bridgePresent !== false &&
        member.sessionId === notice.blockedSessionId && member.jobs === 0 && ["running", "idle"].includes(member.state) &&
        member.observation?.pendingQuestionId === notice.blockedQuestionId && !runningMemberCheck(s, member.id) &&
        stalledTurnId(member.observation, member.observation?.at, notice) === notice.blockedTurnId;
      const suppress = !active || abandoned.has(notice.id);
      return { ...notice, critical: Boolean(active), actionable: !suppress, suppress,
        suppressionReason: !active ? "resolved" : suppress ? "delivery-loss-limit" : null };
    }
    if (controller && controllerPassiveNotice(notice)) {
      let suppressionReason = "admission-broadcast";
      if (kind === "turn-stale") {
        const member = s.roles.find(member => member.id === (notice.blockedRoleId ?? ref));
        const startedAt = notice.blockedTurnStartedAt ?? Number(phase);
        const turn = member?.observation?.turn;
        const active = member?.bridgePresent !== false && member?.deliveryBlock?.code === "stale-turn" &&
          member.deliveryBlock.turnStartedAt === startedAt && turn?.startedAt === startedAt && !(turn.endedAt >= startedAt);
        suppressionReason = active ? "stale-turn-diagnostic" : "resolved";
      }
      return { ...notice, actionable: false, critical: false, suppress: true,
        suppressionReason };
    }
    const task = s.tasks.find(task => task.id === notice.taskId);
    const obsolete = obsoleteMemberNotice(notice, task, role);
    if (obsolete) return { ...notice, actionable: false, critical: false, suppress: true, suppressionReason: obsolete };
    const checkedAt = Math.max(reads?.tasks?.[notice.taskId] ?? 0, ['check','batch'].includes(kind) ? reads?.jobs?.[ref] ?? 0 : 0);
    const controllerChecked = Boolean(controller && reads && reads.sinceInbox === (role.lastInboxAt ?? 0) &&
      (reads.notices ? reads.notices[notice.id] : checkedAt >= notice.at));
    const critical = /^(question|report-blocked|review-blocked|preflight|preflight-blocked|check-reconcile|batch-stale|delivery-blocked|owner-silent|patrol-alert|wake-stuck|wake-abandoned|schedule)$/.test(kind) ||
      kind === 'check-revision-registered' || kind === 'review' && task?.state === 'changes_requested';
    const abnormal = ['failed','transient'].includes(role.observation?.turn?.outcome) ||
      s.tasks.some(task => task.projectId === role.projectId && (task.ownerState === 'silent' || task.state === 'blocked' || task.deliveryIssue));
    const quietPatrol = controller && kind === 'patrol-resume' && !abnormal;
    const informational = controller && (['check','batch','context','git-drift'].includes(kind) || quietPatrol ||
      kind === "wake-abandoned" && s.wakes.some(wake => wake.id === ref && wake.roleId === role.id));
    const noMemberWork = !controller && task && (task.state === "trial" || task.state === "accepted" ||
      task.candidate && task.developerId === role.id && !["assigned", "rework"].includes(task.state)) &&
      !["message", "question", "answer", "verification-resume"].includes(kind);
    const expiredRevision = isCheckRevisionNotice(notice) && !currentCheckRevisionNotice(task, notice);
    const resolved = expiredRevision ||
      kind === 'intervention' && (task?.intervention?.id!==ref || task.intervention.state!=="requested" ||
        task.intervention.sessionId!==role.sessionId || task.assignee!==role.id) ||
      kind === 'preflight' && task && !task.preflightFailure ||
      kind === 'question' && task?.questions?.some(question => question.id === ref && question.answer) ||
      kind === 'report-blocked' && task?.executionWait &&
        task.blockedReports?.some(report=>report.id===ref && report.approvalId &&
          (report.approvalId!==task.executionWait.id || !waitingOwner(s,task))) ||
      kind === 'owner-silent' && task && task.deliveryIssue?.reason !== 'member-silent' ||
      kind === 'wake-stuck' && !s.wakes.some(wake=>wake.id===ref&&wake.state!=="failed"&&wake.lostAt&&!wake.consumedAt&&!wake.supersededAt&&
        (!notice.wakeLossAt||notice.wakeLossAt===wake.lostAt));
    const releasedAtTurnEnd = notice.actionable === true && (role.controllerWakeThrough ?? 0) > 0 &&
      Math.max(checkedAt, notice.at) <= role.controllerWakeThrough;
    const alreadyCovered = controllerChecked && !critical && kind !== 'git-drift' && !releasedAtTurnEnd;
    const abandonedDelivery = abandoned.has(notice.id);
    return { ...notice, controllerChecked, ...(silent && { silent }),
      actionable: !silent && !informational && !noMemberWork && !abandonedDelivery && !expiredRevision, critical,
      suppress: Boolean(noMemberWork || abandonedDelivery || resolved || quietPatrol || alreadyCovered),
      suppressionReason: noMemberWork ? "no-member-responsibility" :
        abandonedDelivery ? "delivery-loss-limit" : resolved ? "resolved" :
        quietPatrol ? "healthy-patrol" : alreadyCovered ? "controller-checked" : null };
  });
  const eligible = notices.filter(notice => !notice.suppress);
  return { notices: eligible, diagnostics: notices.filter(notice => notice.suppressionReason === "stale-turn-diagnostic"),
    actionable: eligible.some(notice => notice.actionable), businessActionableCount: eligible.filter(n => n.actionable && !n.diagnostic).length,
    suppressed: notices.length - eligible.length,
    suppressedNotices:notices.filter(notice=>notice.suppress).map(notice=>({id:notice.id,reason:notice.suppressionReason})) };
}
