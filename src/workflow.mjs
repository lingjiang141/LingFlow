import { createHash, randomUUID } from "node:crypto";
import { excerpt, handoffLines, handoffRecord } from "../ui/handoff-card.js";
import { noticeQualitySummary } from "../ui/quality-summary.js";
import { roundProgress } from "../ui/spec-board.js";
import { petProgress } from "../ui/pet-model.js";
import { roundInputBlockers, roundInterventionBlocker } from "./round-acceptance.mjs";
import { reserveApproval, finishApproval } from "./approval-gateway.mjs";
import { recordWait, waitingOwner, waitCard, waitingContext, updateScreenPreference, holdWait, observeContinuation, approvalTarget } from "./approval-wait.mjs";
import { enhanced, selectReviewer, ownershipIssue, mergeOwnershipReport, blockingStamp, mergePriorBlock } from "./round-automation.mjs";
import { attachFileOwnership, rememberFileVersions, attachReworkOwnership, pinReworkOwnership, shouldAuditReworkOwnership } from "./file-ownership.mjs";
import { rebindSharedInputs, sharedInputReview, sharedReadHandoff, supplementalSharedInputs, verifySharedInputs } from "./shared-inputs.mjs";
import { committedRedReplay, redReplayReceipt } from "./committed-red-replay.mjs";
import { captureReworkProbe, attachReworkProbe, reworkProof } from "./rework-probe.mjs";
import { assertHeadlessCheck, bindHeadlessCheck, freezeHeadless, headlessPolicy } from "./headless-check.mjs";
import { bindMemberMessage, belongsToTicket, obsoleteMemberNotice, soleMessageRecipient, stopMessageTaskId } from "./member-notices.mjs";
import { admissionNoticeKind, controllerPassiveNotice, currentCheckRevisionNotice, isCheckRevisionNotice, inspectedEntities, selectWakeNotices, inspectionMetadata, inspectionCommands, roleHasOpenResponsibility, isSilentNotice, resumeText, silentResumeText } from "./controller-notices.mjs";
import { operationIdIssue, commandSignature, summaryRequirements, writeSignatures, summarizeExample, testReviewEvidence } from "./compliance-errors.mjs";
import { currentSharedInputs, dispatchPlan, dispatchReadOnlyTask, materializePlan, planIntake, prepareDependencyEdit, previewPlan, readsFor, retainDependencyReceipts, verificationMode } from "./dispatch-plan.mjs";
import { saveTicket } from "./ticket-authoring.mjs";
import { boundaryChecklist, planningAdvice } from "./validation-planning.mjs";
import { automated, sequenceArgs, beginSequence, assertSequence, continueSequence, sequenceHint, sequenceStatus } from "./validation-sequence.mjs";
import { redWait, deliveryRedInstruction, developerEvidencePlan, developerEvidenceProgress, fullCheckStatus, evidenceReferences, registrationStep } from "./developer-evidence.mjs";
import { needsFileRegistration } from "./scope-policy.mjs";
import { createRequire } from "node:module";
import { automationInstructions, modeGuide, modeInstructions, recordControllerAction, setScopeModule, usesTestMode } from "./test-mode-policy.mjs";
import { knowledgeCommand, knowledgeContext, recordValidationLessons, knowledgeGuide, knowledgeSchemas, knowledgeSummary,
  assertContractCurrent, validateContractPlan, pendingLessonSummary } from "./project-knowledge.mjs";
import { readSuspensionGuide, readSuspensionRemedy, resumeSuspendedReads, sharedReadBaseline, suspendedRead, suspendReads, suspensionDiagnosis } from "./read-suspension.mjs";
import { deliveryLookup, historicalDelivery } from "./verified-deliveries.mjs";

// Workflows also run synchronously inside SQLite transactions. Defer these
// modules until the ticket or the requested view needs them, never based on
// the current project toggle (older tickets retain their original mode).
const require = createRequire(import.meta.url);
const trialChecks = () => require("./trial-checks.mjs");
const registrationRecovery = () => require("./registration-recovery.mjs");
const grants = () => require("./scope-grants.mjs");
const assistance = () => require("./scope-assistance.mjs");
const modeComparison = (...args) => require("./mode-comparison.mjs").modeComparison(...args);

function retireProgress(task, transition) {
  if (!task.testMode || !task.progress) return;
  task.previousProgress = {text:task.progress,at:task.progressAt,transition,retiredAt:Date.now()};
  delete task.progress;
  delete task.progressAt;
}

function workbenchProject(project, state) {
  const {checkPolicy, allowedChecks, proposedChecks, foreignFileVersions, lessons, interfaceContracts, scopeModules, screenPreferenceHistory, ...visible} = project;
  return { ...visible, ...knowledgeSummary(project,state), ...waitingContext(state,project.id) };
}

// These are the only delivery blockers shown on ticket cards. Owner telemetry,
// check history and per-notice diagnostics belong to the full ticket view.
function ticketDeliveryBlocker(task, role) {
  if (role?.archivedAt && ["queued", "assigned", "rework", "reviewing", "paused", "blocked"].includes(task.state))
    return { code: "member-archived", reason: "member-archived", roleId: role.id,
      detail: `原责任成员「${role.name}」已归档，原票等待主控处理。` };
  return task.state === "accepted" ? null : bridgeToolsBlocker(role);
}

const terminalRequirementStates = new Set(["accepted", "abandoned", "superseded"]);
function plannedTicketsView(s, projectId = null) {
  const byReq = new Map();
  for (const task of s.tasks) {
    if (projectId && task.projectId !== projectId) continue;
    let entries = byReq.get(task.requirementId);
    if (!entries) {
      entries = [];
      byReq.set(task.requirementId, entries);
    }
    entries.push(task);
  }
  return (s.plannedTickets ?? [])
    .filter((item) => !projectId || item.projectId === projectId)
    .map((item) => {
      const linked = byReq.get(item.requirementId) ?? [];
      return {
        ...item,
        digestShort: item.digest.slice(0, 8),
        requirementClosed: linked.length > 0 && linked.every((task) => terminalRequirementStates.has(task.state)),
      };
    });
}
import { checkStatusResponse } from "./check-status-response.mjs";
import { proveCommitPartition } from "./commit-partition.mjs";
import { checkEvidenceFacts, fullTimeoutDiagnosis } from "./check-evidence.mjs";
import { dependencyReceipt, dependencyReceiptValid, recoverAdmittedDependency } from "./dependency-receipts.mjs";
import { cacheDiagnostics, promptMetrics, recordPromptAdmission } from "./cache-diagnostics.mjs";
import { activeWake, normalizeWake, consumeWake, requeueWake, mergeWakeNotices, recoverLostWakes, rearmLostWake, auditWakeCoverage, wakeHealth, countDeliveryAttempts,
  consolidateActiveWakes, noticeHandoff, noticeOverdue, noticesToOffer, recordNoticeHandoffs, selfDiagnosticNotice, wakeGeneration, wakeRecipientBusy } from "./wake-state.mjs";
import { relatedTestWarnings } from "./test-scope-hints.mjs";
import { detectEnvironmentFailure, environmentRetry, taskEnvironmentFailure } from "./environment-failure.mjs";
import { commandCall, findRecord, commandExamples, objectCommandExamples, requireText as text, requireValue as need, textLengthLimit } from "./command-arguments.mjs";
import { bridgeToolsBlocker, recordBridgeTools } from "./bridge-tools.mjs";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { assertPaths, coversPath, fileSha256, fingerprint, fingerprintEntries, fingerprintEol, implementationFingerprint, overlaps, scopePaths, sharedInputBytes } from "./files.mjs";
import { redEvidence, redFailureObservation, redReceiptValid, redSnapshotSpec, redSnapshotValid, usesDeliveryRed, usesIsolatedRed } from "./red-evidence.mjs";
import { assertRedDeliveryScope } from "./red-delivery-snapshot.mjs";
import { scheduleDelivery } from "./red-schedule-delivery.mjs";
import { rebindResult, resumeTask, revokeCheckRevision, runningMemberCheck, sessionWait } from "./recovery.mjs";
import { freezeRiskItems, reviewRiskItems, summarizeDimensions, summarizeRisk } from "./review-contract.mjs";
import { ownerStatus, recoveryHint, needsOwnerUpdate, updateOwnerSilence, recordOwnerHeartbeat, SILENCE_THRESHOLD_MS } from "./owner-status.mjs";
import { inspectResponse } from "./inspect-response.mjs";
import { isDshController, malformedResumeKey, malformedResumePrefix, roleWakeJobBlockReason, staleTurnMs, stalledTurnId, turnInProgress, turnStallMs, wakeDelay } from "./wake-policy.mjs";
import { assessDeliveredReads, assertDeliveryProof, assertRoundDeliveryProof, checkContentMatches, checkInput, checkPaths, checkReference, checkWorktreeObservation, currentReceiptInputs, deliveryCheck,
  evidenceBase, hashCandidate, historicalCheck, intactOutput, invalidateCheckReceipts, invalidatedReceiptReason, leadCheck,
  recordDeliveryVerification, retainWidenedCheck, sameCheckRecipe, upstreamRed, validCheck } from "./check-receipts.mjs";
import { buildCacheStats } from "./build-cache.mjs";
import { reconcileRoleDuplicates } from "./role-duplicates.mjs";
import { activeMemberTicket, assertStoppedTask, dispatchNotice, includeIgnoredScopeWrites, occupiesTaskScope as occupied, originalTaskWrites, releasedTaskScope, releaseStoppedScope, supersedeStoppedTask, abandonStoppedTask, supersessionHint, reworkHandoffOption, scopeConflictRemedy, scopeReplacementRemedy, taskScopeSchemas } from "./task-scope.mjs";
import { releaseHandoff, projectGovernance, evidenceNextAction, takeoverMessage, releasedConfirmationMessage, developerEvidenceMessage } from './controller-governance.mjs';
import { probeSeparationIssues } from './probe-separation.mjs';
import { preparationRecovery,preparationActionView,preparationRevision } from './check-recovery.mjs';
import { checkWithoutBudgets, preparationTiming } from './preparation-budget.mjs';
import { artifactsMatch, assertArtifactPaths, assertArtifactsPreserved, bindArtifactPolicy, prepareExternalArtifacts } from "./external-artifacts.mjs";
import { commandProgress, commandTimeout, executionPolicy } from "./execution-policy.mjs";
import {
  CONTROLLER_POLICY,
  CONTROLLER_TURN_RULE,
  ROLE_IDENTITIES,
  ROLE_LABELS,
  contextRevision,
  digestNextAction,
  hasCurrentContext,
  markContextSeen,
  roleContext,
  roleLabel,
  savedPrompt,
  wakeText,
  dshWakeText,
} from "./role-context.mjs";
import { planSchema, ticketAuthoringSchema } from "./plan-schema.mjs";
import { dshWakeSummary, wakeSummary } from "./wake-card.mjs";
import { bindBehaviorCases, checkBehaviorCases } from "./behavior-cases.mjs";
import { activeTaskIntervention, interventionHostJobsSettled, interventionPrompt } from "./task-intervention.mjs";
import { formatQualitySummary } from "../ui/quality-summary.js";
import { planningDecisionOptions, readSpecVersion, specVersionSummary } from "./spec-revision.mjs";
import { assertCheckOwnership, browserCheckArgv, CONTROLLER_WAKE_BOUNDARY } from "./verification-policy.mjs";
import { inspectRole, recordObservation } from "./patrol.mjs";
import { assertTicketContract } from "./planning-contract.mjs";
import {
  assertScope,
  assertFingerprintMode,
  assertOutsideScope,
  baselineDrift,
  deliveredReadWindow,
  evidenceJobs,
  gitState,
  withRoundGitHistory,
  candidateDiff,
  candidateFiles,
  candidateFingerprint,
  candidateTreeFingerprint,
  snapshotFingerprint,
  admittedReadPromotions,
  protectsAdmittedWrites,
  changedFromBaseline,
  committedFiles,
  convertImplementationBaseline,
  convertOutsideBaseline,
  implementationAtCommit,
  implementationSnapshotAtCommit,
  implementationScopeMatches,
  projectImplementationBaseline,
  summarizePaths,
  key,
  list,
  planSources,
  readVerification,
  scopeBaseline,
  unownedWriteError,
  scopeNotes,
  readGit,
  planningSourceNotes,
  assertFrozenTicket,
  ticketSourceObservation,
  ticketSourceReviewStates,
  inspectPlanningDocument,
  recordedBaselineChanges,
  committedOutsideBaseline,
  missingOutsideBaseline,
  committedReadDelivery,
  threeDimensions,
  verificationCodes,
  verify,
} from "./quality.mjs";

const id = () => randomUUID();
function diagnosisForDigest(state, task, diagnosis, blocker) {
  const jobs = state.checkJobs.filter(job => job.taskId === task.id);
  const last = jobs.at(-1);
  return {
    taskId: task.id, state: task.state, revision: task.revision, scheduleVersion: task.scheduleVersion ?? 0,
    head: diagnosis.to ?? task.baseline?.head, jobCount: jobs.length, lastJob: last && [last.id, last.state],
    ...(diagnosis.registrationReview && diagnosis.nextAction?.command==="yieldForSchedule" && {registrationPause:true}),
    passed: jobs.filter(job => job.state === "passed").length, action: digestNextAction(task, diagnosis.nextAction), blocker,
  };
}

function assertCommitReference(value, sha, field) {
  verify(typeof value === "string" && /^[0-9a-f]{7,64}$/i.test(value) && sha.startsWith(value.toLowerCase()),
    "contract-invalid", `${field} 预期 ${sha}，收到 ${JSON.stringify(value)}；请按当前 Git 状态重试`);
}
const isController = (role, task) => role?.kind === "controller" && role.projectId === task.projectId;

function handoffFields(args) {
  const request = args.request === undefined ? undefined : text(args.request, "需要收信者处理的事项");
  const openItems = list(args.openItems ?? [], "开放事项", 20).map((item) => {
    need(typeof item?.blocking === "boolean", "开放事项须明确 blocking");
    return { text: text(item.text, "开放事项"), blocking: item.blocking,
      ...Object.fromEntries(["trigger", "impact", "evidence"].filter((field) => item[field] !== undefined)
        .map((field) => [field, text(item[field], field)])) };
  });
  const artifacts = scopePaths(list(args.artifacts ?? [], "证据文件", 20));
  return { ...(request && { request }), ...(openItems.length && { openItems }), ...(artifacts.length && { artifacts }) };
}
export function exactConfirmations(input, expected) {
  const actual = input ?? {};
  return actual && typeof actual === "object" && !Array.isArray(actual) &&
    Object.keys(actual).length === Object.keys(expected).length &&
    Object.entries(expected).every(([file, digest]) => typeof digest === "string" && /^[a-f0-9]{64}$/i.test(digest) &&
      Object.hasOwn(actual, file) && actual[file] === digest);
}
function samePaths(left, right) {
  return Array.isArray(left) && JSON.stringify(scopePaths(left)) === JSON.stringify(scopePaths(right));
}
function worktreeDirtyDigest(root, relative) {
  const [file] = scopePaths([relative]);
  const fileDigests = Object.create(null);
  const tree = fingerprint(root, [file], [], undefined, { eol: "raw", fileDigests });
  const digest = fileDigests[file];
  return typeof digest === "string" && /^[a-f0-9]{64}$/i.test(digest) ? digest : tree;
}
function unchangedDirtyPlanningSources(root, task, git, drift) {
  const unchanged = new Map();
  if (!git.dirty.length) return unchanged;
  const admitted = new Map(task.baseline.other);
  for (const [file, digest] of Object.entries(task.baseline.recordedDirtySources ?? {})) admitted.set(file, digest);
  const dirty = new Set(git.shortStatus.filter(row => ["??", " M"].includes(row.status)).map(row => row.file));
  const excluded = [...task.writes, ...task.verification.checks.flatMap(check => check.requiredArtifacts ?? [])];
  for (const { file, digest } of Object.values(task.sources ?? {})) {
    if (!dirty.has(file) || admitted.get(file) !== digest || drift.committedBetween.includes(file) ||
        overlaps([file], excluded)) continue;
    if (fingerprint(root, [file], [], undefined, { eol: "raw" }) === digest) unchanged.set(file, digest);
  }
  return unchanged;
}
const find = findRecord;
const controller = (s, projectId) => {
  const project = find(s.projects, projectId);
  const controllers = s.roles.filter(
    (r) =>
      r.projectId === projectId && r.kind === "controller" && !r.archivedAt,
  );
  return (
    controllers.find((r) => r.id === project.primaryControllerId) ??
    controllers[0]
  );
};
const activeRole = (s, id) => {
  const role = find(s.roles, id);
  need(!role.archivedAt, "成员已归档");
  return role;
};
const activeCheck = (job) => ["queued", "launching", "uncertain"].includes(job.state);
const teamMessageRole = role => ["developer", "reviewer", "planner", "tester"].includes(role?.kind);
function recordAdmissionWait(task, kind, now) {
  const current = task.admissionWait?.current;
  if ((current?.kind ?? null) === kind) return;
  const wait = task.admissionWait ??= { trackedSince: now, totalsMs: {} };
  if (current) wait.totalsMs[current.kind] = (wait.totalsMs[current.kind] ?? 0) + Math.max(0, now - current.since);
  wait.current = kind ? { kind, since: Math.max(now, current?.since ?? now) } : null;
}
function checkQueueDuration(job, now) {
  const end = job.startedAt ?? job.finishedAt ?? (job.state === "queued" ? now : undefined);
  return Number.isFinite(job.createdAt) && Number.isFinite(end) ? Math.max(0, end - job.createdAt) : 0;
}
function waitTimings(task, checkQueueMs, now) {
  const wait = task.admissionWait;
  const elapsed = kind => (wait?.totalsMs[kind] ?? 0) + (wait?.current?.kind === kind ? Math.max(0, now - wait.current.since) : 0);
  return { trackedSince: wait?.trackedSince ?? null, dependencyMs: elapsed("dependency"),
    resourceMs: elapsed("resource"), memberMs: elapsed("member"), checkQueueMs, current: wait?.current ?? null };
}
const recoveringFingerprint = task => task.state === "waiting_verification" && !task.candidate && task.fingerprintRecovery;
const terminalDependency = ["ready", "trial", "accepted"];
const needsScheduling = task => task.state === "queued" || task.state === "waiting_review" ||
  task.readSuspension || task.scopeWait || task.intervention?.state === "draining" || task.admissionWait?.current;
const waitingBatch = batch => batch.state === "waiting";
function idleHeartbeat(s, provider) {
  // An empty poll can still be a disconnect, a job draining, or a lost
  // delivery. Only omit the write transaction when nothing can advance.
  return !s.roles.some(role => role.enabled || role.patrolStatus ||
      providerOf(role) === provider && role.sessionId && role.bridgePresent !== false) &&
    !s.tasks.some(task => needsScheduling(task) || needsOwnerUpdate(task)) &&
    !s.validationBatches.some(waitingBatch) &&
    !s.wakes.some(wake => activeWake(wake) || wake.state === "failed" && !wake.consumedAt) &&
    !s.notices.some(notice => !notice.expiredAt && !notice.workConfirmedAt &&
      (!notice.readAt || typeof notice.actionable !== "boolean"));
}
const reviewNotice = task => `review:${task.id}:${task.revision}` + (task.scheduleVersion ? `:${task.scheduleVersion}` : "");
const interventionPauseReason = "成员已停写，等待主控调整或释放原票";
const pausedByIntervention = task => task.state === "paused" && task.waitReason === interventionPauseReason && !task.releasedScope;
const jobIncludes = (job, taskId) => job.taskId === taskId || job.taskIds?.includes(taskId);

const frozenReadsFor = task => [...task.reads,
  ...(task.verification?.checks.flatMap(check => check.requiredArtifacts ?? []) ?? [])];

const leadCheckReplacementFields = ["argv", "inputs", "timeoutMs", "expectedOutput", "failureOutput"];
function probeContractReview(task) {
  const review = task.reviews?.at(-1);
  return task.state === "changes_requested" && task.risk === "high" && task.verification && task.candidate && review?.candidate === task.candidate &&
    review.revision === task.revision && review.verdict === "changes" && review.classification === "contract-invalid" &&
    ["requirements", "implementation", "system"].every(axis => review.dimensions?.[axis]?.state === "pass") ? review : undefined;
}
function leadCheckRevisionToken(task, check) {
  const last = task.scheduleHistory?.findLast(entry => entry.leadCheckRevision?.checkId === check.id);
  return createHash("sha256").update(JSON.stringify([check, last?.leadCheckRevision.id])).digest("hex");
}
// App interventions use inbox notices and wait for an idle conversation after acknowledgement.
// Preserve the codex flag on requests already stored in the activity log.
const interventionApp = request => request.codex ? "codex" : request.antigravity ? "antigravity" : null;
function interventionSettled(s, request, now=Date.now()) {
  return interventionHostJobsSettled(s,request) && (!interventionApp(request) || request.evidence ||
    s.roles.some(member=>member.id===request.memberId && member.sessionId===request.sessionId &&
      connected(member,now) && member.state==="idle" && member.pending===0 && !turnInProgress(member.observation)));
}
const connected = (role, now = Date.now()) => Boolean(role.sessionId && role.connectedAt &&
  now - role.connectedAt < 15000 && role.state !== "offline" && role.bridgePresent !== false);
const validQueueFingerprint = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const queueDrainDelayMs = 6000;
function queueFingerprintForDelivery(role) {
  if (isDshController(role)) return null;
  const fingerprint = role.pendingInputFingerprint;
  if (!(role.pending > 0) || !validQueueFingerprint(fingerprint)) return null;
  if (role.pendingInputKinds?.length === 1 && role.pendingInputKinds[0] === "lingflow" ||
      role.queuedInputApproval?.sessionId === role.sessionId && role.queuedInputApproval.fingerprint === fingerprint ||
      role.queueIdle?.fingerprint === fingerprint && role.queueIdle.lastAt - role.queueIdle.since >= queueDrainDelayMs) return fingerprint;
  return null;
}
function pendingInputStatus(role, wake) {
  const pendingInputCount = Number.isSafeInteger(role?.pending) && role.pending >= 0 ? role.pending : null;
  return { pendingInputCount, pendingInputKinds: role?.pendingInputKinds ?? (pendingInputCount > 0 ? ["unknown"] : []),
    blockReason: pendingInputCount > 0 && !queueFingerprintForDelivery(role) ? "queued-input" : null,
    blockingWakeId: role?.inputDrop?.id ?? wake?.id ?? null,
    lastTurnState: role?.observation?.turn?.outcome ?? role?.state ?? "unknown" };
}
function queuedInputRecovery(task, role, wake, now = Date.now()) {
  if (!role?.enabled || !connected(role, now) || role.state !== "idle" || !(role.pending > 0) ||
      task.deliveredAt || !["queued", "assigned", "rework"].includes(task.state)) return null;
  const nextAction = validQueueFingerprint(role.pendingInputFingerprint) && role.jobs === 0 && !role.resumeWake &&
    !role.pendingToolHealthCheck && !bridgeToolsBlocker(role) && !queueFingerprintForDelivery(role) ? {
      command: "unblock", args: { taskId: task.id, reason: "核对原会话排队输入后，允许保留输入并与原票同轮处理",
        drainQueuedInput: true, expectedQueueFingerprint: role.pendingInputFingerprint },
    } : null;
  const dropAction = role.canDropPendingInput && validQueueFingerprint(role.pendingInputFingerprint) ? {
    command: "dropPendingInput", args: { roleId: role.id, expectedQueueFingerprint: role.pendingInputFingerprint, reason: "已确认快照中的排队输入均为误投" },
  } : null;
  const status = pendingInputStatus(role, wake);
  const hint = `${nextAction ? `${nextAction.command} ${JSON.stringify(nextAction.args)}` : "执行 list 核对自动排空进度"}。 ${JSON.stringify(status)}`;
  return { state: queueFingerprintForDelivery(role) ? "pending" : "blocked", taskId: task.id,
    blocker: "queued-input", ...status, hint, nextAction: nextAction ?? { command: "list", args: {} }, ...(dropAction && { dropAction }) };
}
const recoveryNotice = notice => !notice.silent && (/^(answer|resume):/.test(notice.key) || notice.resumedDispatch === true);

function memberStall(s, role, now, execution) {
  if (!teamMessageRole(role) || role.archivedAt || providerOf(role) !== "dsh" || !role.enabled || !connected(role, now) ||
      !["running", "idle"].includes(role.state) || role.jobs !== 0) return null;
  const turnId = stalledTurnId(role.observation, now, execution);
  if (turnId) {
    const active=s.tasks.filter(t=>t.assignee===role.id && activeMemberTicket(t));
    if (active.length && active.every(t=>waitingOwner(s,t))) return null;
  }
  return turnId && runningMemberCheck(s, role.id) ? null : turnId;
}

function dispatchAvailability(role, now = Date.now(), allowResume = false, recoveryTurn = null) {
  if (bridgeToolsBlocker(role)) return "bridge-tools-missing";
  if (!role.sessionId) return "unbound";
  if (!role.enabled) return "disabled";
  if (!connected(role, now)) return "offline";
  const jobBlock = roleWakeJobBlockReason(role);
  if (!recoveryTurn && (role.state !== "idle" || turnInProgress(role.observation)) ||
      role.pending !== 0 && (recoveryTurn || !queueFingerprintForDelivery(role)) || jobBlock === "background-jobs" || role.inputDrop) return "busy";
  if (role.resumeWake && !allowResume) return "resuming";
  return jobBlock;
}
const deliveryLabels = {
  "role-running": "原会话的当前回合尚未结束",
  "stale-turn": "原会话仍未结束，业务通知等待已超过阈值",
  "task-intervention": "原票的干预请求优先处理",
  "bridge-health-check": "等待桥接确认会话工具健康",
  "bridge-tools-missing": "bridge-tools-missing：成员工具尚未恢复，等待 DSH 桥接重新注册后投递",
  unbound: "尚未绑定成员会话",
  disabled: "成员的新投递已暂停",
  offline: "成员会话未连接。请在宿主中打开原绑定会话",
  busy: "等待原会话空闲且没有待处理输入",
  "session-busy": "等待原会话空闲",
  "controller-turn": "主控当前回合或上下文压缩尚未结束",
  "turn-boundary-changed": "主控已切换回合，等待下一次投递校验",
  "inbox-not-empty": "原会话仍有待处理输入",
  "queued-input": "原会话仍有待处理输入",
  "background-jobs": "原会话的后台作业仍在运行",
  "jobs-unknown": "无法确认原会话的后台作业，请检查桥接或打开原会话",
  "ledger-unavailable": "投递账本暂不可写，正在等待本地存储恢复",
  "validation-unavailable": "投递校验暂不可用，系统会沿原唤醒重新校验",
  "host-rejected": "宿主明确拒绝投递，系统将按原编号重试",
  "retry-limit": "宿主多次拒绝投递，可沿原票重试",
  uncertain: "宿主是否已接收仍待对账，可在原会话读取 inbox",
  stalled: "没有收到桥接的投递回执，请核对原会话和 LingFlow 连接",
};
const reviewedState = (task) => task.verification?.checks.some(leadCheck) ? "waiting_verification" : task.batchId ? "waiting_batch" : "ready";

const requireContract = (task) => verify(task.verification || task.readOnly === true, "contract-invalid",
  `旧实施票没有冻结契约，不能走原生验收。保留原票历史，为剩余工作用 dispatchPlan 登记新的唯一票 key 和 verification；用 diagnoseTask ${JSON.stringify({ taskId: task.id })} 核对。`);

function scopeConflict(task, peer, peerRole, remedyFor) {
  if (releasedTaskScope(peer)) return;
  const writes = peer.state === "queued" ? peer.retainedWrites : peer.writes;
  // Keep the reader's locks across the fresh heartbeat required by resumeTask.
  const restoringReads = peer.state === "queued" && peer.resumePending && peer.testMode &&
    peer.scheduleHistory?.at(-1)?.readSuspension;
  const reads = peer.state === "queued" && !restoringReads ? [] : readsFor(peer);
  const details = { taskId: peer.id, ...(peer.ticketKey && { ticketKey: peer.ticketKey }), peerRole, peerState: peer.state };
  const peerLabel = `${peer.ticketKey ? peer.ticketKey + " / " : ""}${peer.id}（${peerRole}，state=${peer.state}）`;
  if (peer.projectId === task.projectId) {
    for (const [kind, left, right] of [
      ["write/write", task.writes, writes],
      ["write/read", task.writes, reads],
      ["read/write", readsFor(task), writes],
    ]) {
      const pairs = [];
      let total = 0;
      for (const file of new Set(left ?? [])) for (const other of new Set(right ?? [])) {
        if (kind === "write/read" && suspendedRead(peer, task, file)) continue;
        if (!overlaps([file], [other])) continue;
        if (++total <= 8) pairs.push([file, other]);
      }
      if (total) {
        const remedy = remedyFor(kind);
        return { ...details, kind, paths: pairs[0], pairs, total, remedy, nextAction: remedy,
          message: `写入、读取或共享资源冲突：${kind} · ${peerLabel} · ${pairs.map((pair) => pair.join(" ↔ ")).join("、")}（共 ${total} 对）；下一步：${remedy.command} ${JSON.stringify(remedy.args)}。也可在责任人停写后用 reviseSchedule 修正实际范围。` };
      }
    }
    if ((task.readScopeKnown === false && writes?.length) ||
        (peer.state !== "queued" && peer.readScopeKnown === false && task.writes.length)) {
      const currentUnknown = task.readScopeKnown === false;
      const refine = { command: "scopePreview", args: { writes: [], readOnly: true, reads: ["替换为实际读取的相对路径"] } };
      const remedy = remedyFor("read-scope-unknown");
      return { ...details, kind: "read-scope-unknown", paths: (currentUnknown ? writes : task.writes).slice(0, 8),
        remedy, nextAction: currentUnknown ? refine : remedy,
        message: `read-scope-unknown：${currentUnknown ? "本票未声明 reads，遇到写入中的对端" : "对端未声明 reads"} ${peerLabel}。${currentUnknown ? `先替换示例路径：scopePreview ${JSON.stringify(refine.args)}；确实不读工作区才填 reads:[]。已排队票用 reviseSchedule 补同一份 reads。` : `下一步：${remedy.command} ${JSON.stringify(remedy.args)}；主控核对对端实际 reads。`}`,
      };
    }
  }
  const resource = (occupied(peer) || restoringReads) && task.resources.find((item) => peer.resources.includes(item));
  if (resource) {
    const remedy = remedyFor("resource");
    return { ...details, kind: "resource", resource, remedy, nextAction: remedy,
      message: `写入、读取或共享资源冲突：resource · ${peerLabel} · ${resource}；${remedy.message}` };
  }
}

function activeScope(task) {
  if (releasedTaskScope(task)) return false;
  return occupied(task) || task.state === "waiting_batch" ||
    (task.state === "queued" && task.retainedWrites?.length);
}

function rebindRedChecks(state, task, root, git, { paths, checkInputDrift, dirtyWrites }) {
  let implementation = paths.filter(file => !coversPath(task.verification.testWrites, file));
  // Committing the exact delivered candidate is a Git advance, not a second implementation change.
  const snapshot = task.deliveredManifest;
  const report = task.reports.at(-1);
  if (implementation.length && !Object.keys(dirtyWrites).length &&
      task.candidateScope === 2 && snapshot?.files && report?.id === snapshot.reportId &&
      task.deliveryVerification?.reportId === report.id && report.revision === snapshot.revision &&
      report.manifest?.head === snapshot.head && (!task.candidate || task.candidate === report.candidate) &&
      snapshotFingerprint(snapshot.files) === report.candidate &&
      candidateTreeFingerprint(root, task, git.head) === report.candidate) implementation = [];
  const decisions = [];
  for (const check of task.verification.checks.filter(item => item.stage === "red")) {
    const inputs = checkInputDrift.filter(item => item.checkIds.includes(check.id)).map(item => item.path);
    if (inputs.length)
      decisions.push({ checkId: check.id, invalidatedBy: "read-drift", paths: scopePaths(inputs) });
    else if (implementation.length)
      decisions.push({ checkId: check.id, invalidatedBy: "scope-overlap", paths: implementation });
    else if (paths.length && !validCheck(state, task, check))
      decisions.push({ checkId: check.id, invalidatedBy: "test-change", paths });
  }
  return decisions;
}

function rebindDeliveryReport(task) {
  if (task.batchId || !task.candidate || !["ready", "trial"].includes(task.state)) return;
  const report = task.reports.at(-1);
  if (report?.candidate === task.candidate && report.revision === task.revision) return report.id;
}

function writeExpansionRemedy(root, task) {
  if (!/写集|write\s*(?:set|scope)/i.test(task.waitReason ?? "")) return null;
  const suggestedTests = relatedTestWarnings(root, task);
  if (!suggestedTests.length) return null;
  return { suggestedTests, nextAction: { command: "reviseSchedule", ownerRole: "controller",
    args: { taskId: task.id, writes: scopePaths([...task.writes, ...suggestedTests.map(item => item.file)]),
      reason: "已核对旧测试断言与本票批准的行为变化" } } };
}

function saveRoleProfile(s, role, args) {
  const name = text(args.name === undefined ? role.name : args.name, "成员名称");
  const identityPrompt = args.identityPrompt ?? role.identityPrompt ?? "";
  const customLabel =
    args.customLabel === undefined
      ? (role.customLabel ?? "")
      : text(args.customLabel, "自定义角色名称");
  need(name.length <= 80, "成员名称不能超过 80 个字符");
  need(customLabel.length <= 80, "自定义角色名称不能超过 80 个字符");
  need(
    typeof identityPrompt === "string" && identityPrompt.length <= 16000,
    "身份提示词不能超过 16000 个字符",
  );
  need(
    !s.roles.some(
      (r) =>
        r.id !== role.id &&
        r.projectId === role.projectId &&
        !r.archivedAt &&
        r.name.toLowerCase() === name.toLowerCase(),
    ),
    "同一项目已有同名成员",
  );
  const changed =
    role.name !== name ||
    (role.identityPrompt ?? "") !== identityPrompt ||
    (role.customLabel ?? "") !== customLabel;
  if (changed && role.name) role.contextRevision = contextRevision(role) + 1;
  Object.assign(role, { name, identityPrompt });
  if (customLabel) role.customLabel = customLabel;
  return changed;
}
function addRole(s, projectId, args) {
  need(args && typeof args === "object", "成员资料无效");
  need(
    typeof args.kind === "string" && Object.hasOwn(ROLE_LABELS, args.kind),
    "新成员的工作流职责必须为主控、开发、审查或监管",
  );
  const provider = args.provider ?? "dsh";
  need(provider === "dsh" || isAppProvider(provider), "未知会话类型");
  const role = {
    id: id(),
    projectId,
    kind: args.kind,
    provider,
    sessionId: null,
    enabled: false,
    connectedAt: 0,
    state: "offline",
  };
  saveRoleProfile(s, role, args);
  s.roles.push(role);
  return role;
}

const providerOf = (role) => role.provider ?? "dsh";
const isAppProvider = provider => provider === "codex" || provider === "antigravity";
const sameProjectDirectory = (left, right) =>
  process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;

export class Workflow {
  constructor(store, { readOnly = false, execution } = {}) {
    this.store = store;
    this.readOnly = readOnly;
    this.execution = execution;
    if (readOnly) return;
    store.change((s) => {
      s.promptPresets ??= [];
      s.checkJobs ??= [];
      s.validationBatches ??= [];
      s.plans ??= [];
      s.plannedTickets ??= [];
      s.messages ??= [];
      reconcileRoleDuplicates(s);
      for (const task of s.tasks) {
        if (task.executionWait?.status==="submitting") task.executionWait.status="unknown";
        if (!task.reworkEvidenceRevisions) continue;
        for (const job of s.checkJobs)
          if (job.taskId === task.id && job.revision < (task.reworkEvidenceRevisions[job.check.id] ?? 0)) job.invalidated = true;
        delete task.reworkEvidenceRevisions;
      }
      for (const task of s.tasks) for (const question of task.questions ?? []) {
        if (question.answer || Object.hasOwn(question, "scope") && typeof question.blocking === "boolean") continue;
        question.scope = this.questionScope(s, task, question);
        question.blocking = question.blocking === true;
        this.store.event("question-scope-backfill", { taskId: task.id, questionId: question.id,
          scope: question.scope, blocking: question.blocking, source: "legacy-author-and-explicit-blocking" });
      }
      this.normalizeNotices(s);
      const oldLosses = s.wakes.some(wake => wake.deliveryLosses === undefined && (wake.lostAt || wake.deliveryRetry))
        ? this.store.wakeLossCounts() : new Map();
      for (const wake of s.wakes) {
        wake.deliveryLosses ??= oldLosses.get(wake.id) ?? 0;
        normalizeWake(wake, Date.now());
      }
      for (const role of s.roles) {
        role.enabled = false;
        role.connectedAt = 0;
        delete role.observation;
        delete role.patrolStatus;
      }
    });
  }
  normalizeNotices(s) {
    let legacyMessages;
    for(const notice of s.notices)if(!notice.readAt || typeof notice.actionable!=='boolean') {
      const role=s.roles.find(role=>role.id===notice.roleId);
      if (notice.expiredAt || notice.workConfirmedAt) continue;
      if (notice.trialWakeId) {
        const wake=s.wakes.find(w=>w.id===notice.trialWakeId);
        const abandoned=notice.key.startsWith("wake-abandoned:");
        if (!wake || wake.consumedAt || wake.supersededAt || wake.lostAt!==notice.wakeLossAt ||
            (abandoned ? wake.state!=="failed" : !activeWake(wake))) {
          this.expireNotice(notice,"wake-resolved");
          continue;
        }
      }
      if (!notice.readAt && notice.key.startsWith(malformedResumePrefix) && role?.observation?.turn &&
          notice.key !== malformedResumeKey(role) && !s.wakes.some(wake => wake.roleId === role.id && noticeHandoff(wake, notice.id))) {
        this.expireNotice(notice, "turn-superseded");
        continue;
      }
      if (role && !notice.readAt && teamMessageRole(role)) {
        if (!notice.assignment && notice.key.startsWith("message:")) {
          legacyMessages ??= new Map(s.messages.map(message => [message.id, message]));
          const message = legacyMessages.get(notice.key.slice(8));
          if (message && role.kind === "reviewer" && notice.silent) {
            delete notice.silent;
            notice.actionable = true;
          }
          const taskId = stopMessageTaskId(message?.text);
          const task = taskId && s.tasks.find(t => t.id === taskId && t.projectId === role.projectId && t.developerId === role.id);
          if (task && s.roles.some(r => r.id === message.from && r.kind === "controller"))
            bindMemberMessage(notice, task, message, true);
        }
        const reason = notice.taskId && obsoleteMemberNotice(notice, s.tasks.find(t => t.id === notice.taskId), role);
        if (reason) { this.expireNotice(notice, reason); continue; }
      }
      if (this.confirmSummarizedHandoff(s, role, notice)) continue;
      if(selfDiagnosticNotice(notice)) Object.assign(notice,{selfDiagnostic:true,actionable:false});
      else if(role && notice.diagnostic === "stalled-turn") notice.actionable = selectWakeNotices(s, role, [notice]).actionable;
      else if(role && isSilentNotice(role,notice)) Object.assign(notice,{silent:true,actionable:false});
      else if(role?.kind === "controller" && controllerPassiveNotice(notice)) notice.actionable = false;
      else if(typeof notice.actionable!=='boolean') notice.actionable=role?Boolean(selectWakeNotices(s,role,[notice]).notices[0]?.actionable):false;
    }
  }
  expireNotice(notice, reason) {
    if (notice.expiredAt || notice.readAt || notice.workConfirmedAt) return;
    Object.assign(notice, { expiredAt: Date.now(), expiryReason: reason, actionable: false });
    this.store.event("notice.expired", { noticeId: notice.id, roleId: notice.roleId, taskId: notice.taskId, reason });
  }
  actor(s, sessionId, provider = "dsh") {
    return need(
      s.roles.find(
        (r) => !r.archivedAt && providerOf(r) === provider && r.sessionId === sessionId && r.enabled,
      ),
      "当前会话未绑定或角色未开启",
    );
  }
  notice(s, roleId, key, summary, taskId = null, silent = false) {
    const admissionKind = admissionNoticeKind(key);
    const existing = s.notices.find(notice => notice.roleId === roleId && (notice.key === key ||
      admissionKind && taskId && taskId === notice.taskId && admissionNoticeKind(notice.key) === admissionKind));
    if (!existing) {
      const notice = {
        id: id(),
        roleId,
        key,
        summary,
        taskId,
        readAt: null,
        at: Date.now(),
        ...(silent && { silent }),
      };
      const role=s.roles.find(role=>role.id===roleId);
      if (taskId && /^(?:dependency-ready|preflight-ready|verification-resume):/.test(key) &&
          enhanced(s.tasks.find(task=>task.id===taskId))) notice.urgentResult=true;
      if (selfDiagnosticNotice(notice)) notice.selfDiagnostic = true;
      if (role && isSilentNotice(role, notice)) notice.silent = true;
      notice.actionable=role ? Boolean(selectWakeNotices(s,role,[notice]).notices[0]?.actionable) : false;
      s.notices.push(notice);
      return notice;
    }
    return existing;
  }
  pauseNotice(s,task,key,summary) {
    const target = controller(s,task.projectId).id;
    if (!task.testMode) return this.notice(s,target,key,summary,task.id);
    const version = [task.revision,task.scheduleVersion ?? 0,task.candidate ?? "",target].join("/");
    const pending = task.questions.findLast(q=>q.contextVersion===version && q.from===task.developerId &&
      !q.answer && q.blocking);
    const unread = pending && s.notices.find(n=>n.key==="question:"+pending.id && n.roleId===target &&
      !n.readAt && !n.expiredAt && !n.pauseVersion);
    const detail = summary + "。"+task.waitReason + (task.developerChecksPending ? "。先 diagnoseTask 核对登记恢复方案。" : "");
    const notice = unread || this.notice(s,target,key,detail,task.id);
    if (unread) notice.summary += "\n"+detail;
    notice.pauseVersion = version;
    retireProgress(task,"paused");
    return notice;
  }
  noticeMessage(s, notice) {
    const [kind, ref] = notice.key.split(":");
    const task = s.tasks.find(task => task.id === notice.taskId);
    const question = task?.questions?.find(question => question.id === ref);
    const from = kind === "message" ? s.messages.find(message => message.id === ref)?.from :
      kind === "question" ? question?.from :
      kind === "answer" ? question?.answeredBy :
      kind === "report" ? task?.reports?.find(report => report.id === ref)?.developerId :
      kind === "report-blocked" ? task?.blockedReports?.find(report => report.id === ref)?.developerId :
      kind === "review" ? task?.reviews?.find(review => review.id === ref)?.reviewerId : null;
    return { ...notice, kind: "notice", from: from ?? null, to: notice.roleId,
      projectId: s.roles.find(role => role.id === notice.roleId)?.projectId,
      text: notice.summary, canReply: Boolean(from && from !== notice.roleId) };
  }
  specNotices(s, task, notes) {
    const spec = notes.find(note => note.specVersion);
    if (!spec) return [];
    const root = find(s.projects, task.projectId).root;
    const notices = [];
    for (const peer of s.tasks) {
      if (peer.projectId !== task.projectId || peer.sources?.spec?.file !== spec.file ||
          !peer.admittedAt || peer.state === "accepted" || releasedTaskScope(peer)) continue;
      const note = peer.id === task.id ? spec : planningSourceNotes(root, peer, s.plans.find(plan => plan.id === peer.planId))
        .find(note => note.specVersion && note.toDigest === spec.toDigest);
      if (!note) continue;
      const impacted = Boolean(note.impact);
      notices.push({ kind: impacted ? "spec-impact" : "spec-revision", file: spec.file, digest: spec.toDigest,
        affectedTickets: [{ taskId: peer.id, ticketKey: peer.ticketKey, ...(note.impact ?? { acceptance: [], named: false }) }],
        options: impacted ? planningDecisionOptions(peer) : [] });
    }
    return notices;
  }
  recordSpecNotices(s, task, notices) {
    const lead = controller(s, task.projectId);
    if (!lead) return;
    for (const details of notices) {
      const [{ taskId, ticketKey, acceptance }] = details.affectedTickets;
      const summary = details.kind === "spec-impact"
        ? `spec 变更影响在飞票 ${ticketKey}${acceptance.length ? "（" + acceptance.join("、") + "）" : ""}。主控可保持冻结口径、追加票或作废重派。`
        : `spec 已更新。${ticketKey} 继续按冻结票面收口。执行 inspectPlan {planId,document:"spec"} 核对差异。`;
      const notice = this.notice(s, lead.id, `spec-impact:${taskId}:${details.digest}`, summary, taskId);
      notice.details = details;
    }
  }
  retire(s, taskId) {
    for (const n of s.notices)
      if (n.taskId === taskId && !n.readAt && !n.assignment && !/^(question|answer|spec-impact):/.test(n.key)) n.readAt = Date.now();
  }
  retireRoleSession(s, target, now, reason) {
    delete target.pendingWakeRearm;
    delete target.controllerWakeThrough;
    for (const wake of s.wakes)
      if (wake.roleId === target.id && !wake.consumedAt && (activeWake(wake) || wake.state === "failed"))
        consumeWake(wake, now, reason);
    for (const request of s.requests)
      if (request.roleId === target.id && !request.confirmed && !request.cancelledAt) request.cancelledAt = now;
  }
  recordDelivery(s, notice, roleId, at) {
    if (!notice.taskId) return;
    const task = find(s.tasks, notice.taskId);
    if (
      roleId === task.developerId &&
      notice.key === dispatchNotice(task)
    )
      { task.deliveredAt ??= at; task.firstDeliveredAt ??= at; }
    if (
      roleId === task.assignee &&
      (notice.key === reviewNotice(task) || notice.key === `review:${task.id}:${task.revision}`)
    )
      task.reviewDeliveredAt ??= at;
  }
  responsibilityNotice(s, role, taskId) {
    if (!["developer", "reviewer"].includes(role?.kind)) return;
    const task = s.tasks.find(item => item.id === taskId && item.projectId === role.projectId && item.assignee === role.id);
    if (!task || releasedTaskScope(task)) return;
    const key = role.kind === "reviewer" && task.state === "reviewing" && task.candidate ? reviewNotice(task) :
      role.kind === "developer" && (["assigned", "rework"].includes(task.state) || recoveringFingerprint(task)) ? dispatchNotice(task) : null;
    return key && s.notices.find(notice => notice.roleId === role.id && notice.taskId === task.id &&
      notice.key === key && !notice.readAt && !notice.workConfirmedAt);
  }
  confirmSummarizedHandoff(s, role, notice, task) {
    if (role?.kind !== "controller" || notice.readAt || notice.workConfirmedAt || !/^(review|report):/.test(notice.key)) return false;
    task ??= s.tasks.find(item => item.id === notice.taskId);
    if (!["trial", "accepted"].includes(task?.state)) return false;
    this.confirmResponsibility(s, role, notice, "summarize");
    return true;
  }
  confirmResponsibility(s, role, notice, command, at = Date.now()) {
    notice.workConfirmedAt = at;
    notice.actionable = false;
    this.recordDelivery(s, notice, role.id, at);
    role.consecutiveWakeLosses = 0;
    const wakes = s.wakes.filter(wake => wake.roleId === role.id && wake.noticeIds.includes(notice.id) &&
      (activeWake(wake) || wake.state === "failed" && !wake.consumedAt));
    for (const wake of wakes) {
      normalizeWake(wake, at);
      const unread = s.notices.filter(item => wake.noticeIds.includes(item.id) && !item.readAt && !item.workConfirmedAt);
      const remaining = role.kind === "controller"
        ? selectWakeNotices(s, role, unread, { ignoreFailed: true }).actionable
        : unread.length > 0;
      if (!remaining) consumeWake(wake, at, "work-confirmed");
      else if (wake.state === "pending" && wake.text && wake.payloadGeneration === wakeGeneration(wake))
        requeueWake(wake, at, "work-confirmed");
    }
    this.store.event("wake.work-confirmed", { taskId: notice.taskId, roleId: role.id, noticeId: notice.id,
      command, wakeIds: wakes.map(wake => wake.id) });
  }
  logWakeDelivery(s, wake, result, attempt, at = Date.now()) {
    const payload = wake.payloadNoticeIds ?? wake.noticeIds;
    const taskIds = s.notices.filter((notice) => payload.includes(notice.id) && notice.taskId).map((notice) => notice.taskId);
    for (const taskId of new Set(taskIds.length ? taskIds : [null]))
      this.store.event("deliver", { wakeId: wake.id, taskId, roleId: wake.roleId, attempt, result, at,
        generation: wakeGeneration(wake), deliveryRetry: wake.deliveryRetry, deliveryAttempts: wake.deliveryAttempts });
  }
  trackWakeAttempts(s, wake, data) {
    if (data?.generation !== wakeGeneration(wake) || !Array.isArray(data.outcomes)) return;
    for (const outcome of data.outcomes.slice(0, 64)) {
      if (!Number.isSafeInteger(outcome?.attempt) || outcome.attempt <= (wake.loggedAttempt ?? 0) ||
          !["rejected", "uncertain"].includes(outcome.result)) continue;
      countDeliveryAttempts(wake,outcome.attempt);
      this.logWakeDelivery(s, wake, outcome.result, outcome.attempt, Number.isSafeInteger(outcome.at) ? outcome.at : undefined);
      wake.loggedAttempt = outcome.attempt;
    }
  }
  wakeBlockReason(s, role, now, recoveryTurn = null) {
    if (role.pendingToolHealthCheck) return "bridge-health-check";
    if (bridgeToolsBlocker(role)) return "bridge-tools-missing";
    if (!role.sessionId) return "unbound";
    if (!role.enabled) return "disabled";
    if (!connected(role, now)) return "offline";
    if (role.inputDrop) return "queued-input";
    if (s.tasks.some(task => task.assignee === role.id && activeTaskIntervention(task)?.mode === "stop" &&
        (!interventionApp(task.intervention) || task.intervention.state !== "requested"))) return "task-intervention";
    if (!recoveryTurn && turnInProgress(role.observation)) return isDshController(role) ? "controller-turn" : "role-running";
    if (!recoveryTurn && role.state !== "idle") return "role-running";
    if (role.pending !== 0 && (recoveryTurn || !queueFingerprintForDelivery(role))) return "queued-input";
    return roleWakeJobBlockReason(role);
  }
  rearmWake(s, role, now, reason) {
    return rearmLostWake(s, role, now, (kind, data) => this.store.event(kind, data),
      (recipient, unread) => selectWakeNotices(s, recipient, unread, { ignoreFailed: true }).notices,
      { reason, manual: true });
  }
  finishControllerTurnDelivery(s, role, now) {
    const turn = role.observation?.turn;
    if (!turn?.startedAt || !(turn.endedAt >= turn.startedAt) || this.wakeBlockReason(s, role, now)) return;
    // The next selection can reconsider unread notices inspected during this turn.
    role.controllerWakeThrough = Math.max(role.controllerWakeThrough ?? 0, turn.endedAt);
    const request = role.pendingWakeRearm;
    if (!request || request.sessionId !== role.sessionId || turn.endedAt < request.requestedAt) return;
    const rearmed = this.rearmWake(s, role, now, request.reason);
    delete role.pendingWakeRearm;
    this.store.event("wake.rearm-after-turn", { roleId: role.id, operationId: request.operationId,
      turnId: turn.id, state: rearmed ? "pending" : "no-failed-wake", wakeId: rearmed?.wakeId });
  }
  deliveryBlock(s, role, now = Date.now(), reason) {
    reason ??= this.wakeBlockReason(s, role, now);
    if (!reason || reason === "coalescing-window") return;
    const handedOff = new Set(s.wakes.filter(wake => wake.roleId === role.id && wake.sessionId === role.sessionId &&
      activeWake(wake)).flatMap(wake => wake.noticeIds.filter(id => noticeHandoff(wake, id))));
    const unread = s.notices.filter(notice => notice.roleId === role.id && !notice.readAt && !handedOff.has(notice.id));
    const turnId = memberStall(s, role, now, this.execution);
    const canSteer = turnId && !this.wakeBlockReason(s, role, now, turnId);
    const notices = selectWakeNotices(s, role, unread).notices.filter(notice => notice.actionable && !(canSteer && recoveryNotice(notice)));
    if (!notices.length) return;
    const since = Math.min(...notices.map(notice => notice.at));
    const waitedMs = Math.max(0, now - since);
    const turn = role.observation?.turn;
    const openTurn = turn?.startedAt && turnInProgress(role.observation);
    const threshold = staleTurnMs(this.execution);
    if (reason === "role-running" && (role.jobs > 0 || runningMemberCheck(s, role.id))) reason = "background-jobs";
    const stale = ["role-running", "controller-turn"].includes(reason) && openTurn &&
      now - turn.startedAt >= threshold && waitedMs >= threshold;
    const previous = role.deliveryBlock;
    return { code: stale ? "stale-turn" : reason, since, waitedMs, noticeIds: notices.map(notice => notice.id),
      blockedHeartbeats: previous?.since === since ? previous.blockedHeartbeats ?? 0 : 0,
      ...(openTurn && { turnId: turn.id, turnStartedAt: turn.startedAt }) };
  }
  updateDeliveryBlock(s, role, now = Date.now(), reason, heartbeat = false) {
    const block = this.deliveryBlock(s, role, now, reason);
    if (block && heartbeat) block.blockedHeartbeats++;
    if (block) role.deliveryBlock = block;
    else delete role.deliveryBlock;
    return block;
  }
  reportMemberStall(s, member, now) {
    const turnId = memberStall(s, member, now, this.execution);
    if (!turnId) return;
    const tasks = s.tasks.filter(t => t.assignee === member.id && activeMemberTicket(t));
    const task = tasks.length === 1 ? tasks[0] : null;
    const question = member.observation.pendingQuestion;
    if (!tasks.length && !question && !s.notices.some(n => n.roleId === member.id && !n.readAt && n.actionable && !n.workConfirmedAt)) return;
    const lead = controller(s, member.projectId);
    if (!lead) return;
    const startedAt = member.observation.turn.startedAt;
    if (s.notices.some(n => n.roleId === lead.id && n.diagnostic === "stalled-turn" &&
        n.blockedSessionId === member.sessionId && n.blockedTurnStartedAt === startedAt && n.blockedRoleId === member.id)) return;
    const noticeKey = `turn-stale:${member.id}:${startedAt}:${member.sessionId}`;
    const questionId = member.observation.pendingQuestionId;
    const summary = `${member.name} 的原回合持续无活动。${question ? "宿主提问：" + question + "。" : ""}请主控核对原会话，裁决是否需要中断。`;
    const notice = this.notice(s, lead.id, noticeKey, summary, task?.id);
    Object.assign(notice, { summary, taskId: task?.id ?? null, diagnostic: "stalled-turn", actionable: true,
      blockedRoleId: member.id, blockedSessionId: member.sessionId, blockedTurnId: turnId, blockedTurnStartedAt: startedAt,
      ...(questionId && { blockedQuestionId: questionId }),
      turnStallMs: turnStallMs(this.execution), nextAction: task ? { command: "diagnoseTask", args: { taskId: task.id } } : { command: "list", args: {} } });
    this.store.event("turn-stale", { roleId: member.id, turnId, taskId: notice.taskId, noticeId: notice.id, diagnostic: notice.diagnostic });
  }
  messageDelivery(s, message, notice, now = Date.now()) {
    const role = s.roles.find(item => item.id === message.to);
    if (!notice || !role) return { state: "queued" };
    const noticeId = notice.id;
    const expiry = obsoleteMemberNotice(notice, notice.taskId && s.tasks.find(t => t.id === notice.taskId), role);
    if (!notice.readAt && !notice.workConfirmedAt && expiry)
      return { state: "expired", noticeId, reason: expiry, ...(notice.expiredAt && { at: notice.expiredAt }) };
    if (notice.readAt || notice.workConfirmedAt) return { state: "read", noticeId, at: notice.readAt ?? notice.workConfirmedAt };
    const wake = s.wakes.findLast(item => item.roleId === role.id && item.sessionId === role.sessionId &&
      activeWake(item) && noticeHandoff(item, noticeId) && !item.retryNoticeIds?.includes(noticeId));
    if (wake) return { state: "handed-off", noticeId, at: noticeHandoff(wake, noticeId),
      ...(wake.stalledTurnId && { mode: "steer", detail: "宿主已接收，等待成员在原回合读取 inbox。" }) };
    const failed = s.wakes.some(wake => wake.roleId === role.id && wake.state === "failed" && !wake.consumedAt &&
      wake.closeReason === "delivery-loss-limit" && (wake.failedNoticeIds ?? wake.noticeIds).includes(noticeId)) &&
      !s.wakes.some(wake => wake.roleId === role.id && activeWake(wake) && wake.noticeIds.includes(noticeId));
    const recoveryTurn = recoveryNotice(notice) && memberStall(s, role, now, this.execution);
    const queue = { noticeId, since: notice.at, waitedMs: Math.max(0, now - notice.at),
      ...(role.deliveryBlock?.noticeIds.includes(noticeId) && { blockedHeartbeats: role.deliveryBlock.blockedHeartbeats ?? 0 }) };
    const pendingWake = recoveryTurn && s.wakes.findLast(item => item.roleId === role.id && item.sessionId === role.sessionId &&
      item.state === "pending" && item.payloadNoticeIds?.includes(noticeId));
    const reason = failed ? "delivery-loss-limit" : pendingWake?.diagnostic?.reason ?? dispatchAvailability(role, now, Boolean(recoveryTurn), recoveryTurn) ?? this.wakeBlockReason(s, role, now, recoveryTurn) ??
      (notice.silent ? "manual-inbox" : null);
    if (recoveryTurn) {
      const nextAction = notice.taskId ? { command: "diagnoseTask", args: { taskId: notice.taskId } } : { command: "list", args: {} };
      return { state: reason ? "blocked" : "queued", mode: "steer", ...(reason && { reason }), ...queue, nextAction,
        detail: reason ? (deliveryLabels[reason] ?? reason) + "。核对原会话和投递回执。" :
          "已安排向原回合投递。宿主接收后，由成员在下一步读取 inbox；旧提问框仍开放时请核对是否中断原回合。" };
    }
    return { state: reason ? "blocked" : "queued", ...(reason && { reason }), ...queue };
  }
  deliveryDiagnostic(s, role, since) {
    const wake = s.wakes.find(item => item.roleId === role.id && item.state === "pending");
    const failed = s.wakes.findLast(item => item.roleId === role.id && item.state === "failed" && !item.consumedAt && item.closeReason === "delivery-loss-limit");
    if (failed) {
      const nextAction = { command: "rearmWake", args: { roleId: role.id, reason: "恢复原会话未读责任" } };
      return { reason: "delivery-loss-limit", wakeId: failed.id, at: failed.failedAt, attempt: failed.deliveryLosses,
        actions: ["rearmWake", "resumeTask", "inbox-from-original-session"], nextAction,
        detail: `投递异常，原唤醒已达重投上限。执行 rearmWake ${JSON.stringify(nextAction.args)} 或在原会话读取 inbox。` };
    }
    const block = this.deliveryBlock(s, role);
    const availability = dispatchAvailability(role);
    const input = pendingInputStatus(role, wake);
    if (block) return { ...block, reason: block.code, at: block.since, detail: `${deliveryLabels[block.code] ?? block.code}。 ${JSON.stringify(input)}`,
      ...input, ...(wake && { wakeId: wake.id }) };
    const reason = ["bridge-tools-missing", "offline", "unbound", "disabled", "jobs-unknown"].includes(availability) ? availability :
      (role.state === "idle" ? input.blockReason : null) ?? wake?.diagnostic?.reason ??
      (role.pending > 0 ? "queued-input" : role.deliveryIssue?.startsWith("投递结果待对账") ? "uncertain" :
        Date.now() - (wake?.at ?? since ?? Date.now()) >= 10000 ? (availability === "busy" ? "busy" : "stalled") : null);
    return reason ? { reason, at: wake?.diagnostic?.at ?? wake?.at ?? since ?? role.connectedAt ?? Date.now(),
      attempt: wake?.diagnostic?.attempt ?? 0, detail: `${reason === "offline" ? "连接未确认。执行 list 检查绑定状态" : deliveryLabels[reason] ?? reason}。 ${JSON.stringify(input)}`, ...input,
      ...(wake && { wakeId: wake.id }) } : null;
  }
  resumeStatus(s, role) {
    if (!role.enabled) return null;
    if (this.deliveryDiagnostic(s, role)?.reason === "delivery-loss-limit") return "delivery-issue";
    const notice = s.notices.findLast((item) => item.roleId === role.id && item.key.startsWith("resume:"));
    if (!notice) return null;
    if (notice.silent) return "silent";
    if (notice.readAt) return "read";
    if (role.deliveryIssue || s.wakes.some(wake => wake.roleId === role.id && wake.state === "failed" && !wake.consumedAt &&
      wake.noticeIds.includes(notice.id))) return "delivery-issue";
    if (role.resumeWake) return dispatchAvailability(role, Date.now()) === "offline" ? "offline" : "waiting-idle";
    return s.wakes.some((wake) => wake.roleId === role.id && wake.state === "enqueued" && wake.noticeIds.includes(notice.id))
      ? "delivered" : "pending";
  }
  snapshot() {
    const s = this.store.read({ lazy: true });
    const now = Date.now(), checkWait = new Map();
    for (const job of s.checkJobs ?? []) {
      const ms = checkQueueDuration(job, now);
      for (const taskId of job.taskIds ?? [job.taskId]) checkWait.set(taskId, (checkWait.get(taskId) ?? 0) + ms);
    }
    const { plans, projects, controllerReads, promptAdmissions, toolsRepairHistory, roleIdentityConflicts, ...workbench } = s;
    return {
      ...workbench,
      plannedTickets: plannedTicketsView(s),
      tasks: s.tasks.map(task => ({ ...task, ...this.taskDelivery(s, task), waitTimings: waitTimings(task, checkWait.get(task.id) ?? 0, now) })),
      projects: projects.map(p=>workbenchProject(p,s)),
      modeComparisons: projects.map(project => modeComparison(s, project.id, now, this.store.scopeActivity?.summary(project.id))),
      controllerPolicyDefault: CONTROLLER_POLICY,
      roleIdentityDefaults: ROLE_IDENTITIES,
      notices: s.notices.slice(-100),
      wakes: s.wakes.slice(-100),
      roles: s.roles.map(r => {
        const { deliveryBlock: storedBlock, ...role } = r;
        const deliveryBlock = this.deliveryBlock(s, r, now);
        return {
        ...role,
        ...(deliveryBlock && { deliveryBlock }),
        wakeHealth:wakeHealth(s,r.id),
        provider: providerOf(r),
        identityPrompt: savedPrompt(r.identityPrompt),
        isPrimary: controller(s, r.projectId)?.id === r.id,
        connected: connected(r),
        ...pendingInputStatus(r),
        resumeStatus: this.resumeStatus(s, r),
        deliveryDiagnostic: r.enabled ? this.deliveryDiagnostic(s, r) : null,
        };
      }),
    };
  }
  // Revisions are local to one reader, so a restart or a different database
  // cannot validate a token issued for another snapshot with the same number.
  #readerId = randomUUID();
  #viewRevision(...key) {
    const revision = this.store.businessRevision?.();
    if (revision == null) return undefined;
    return createHash("sha256").update(JSON.stringify([this.#readerId, revision, ...key])).digest("hex");
  }
  workbenchComparison(projectId) {
    const s = this.store.view();
    find(s.projects, projectId);
    return modeComparison(s, projectId, Date.now(), this.store.scopeActivity?.summary(projectId));
  }
  petProgress({ projectId, specKey, compact = false, revision: previous } = {}) {
    // No counters or labels shown by the pet depend on heartbeat telemetry.
    const revision = this.#viewRevision("pet", projectId, specKey, compact);
    if (revision && previous === revision) return { unchanged: true, revision };
    const s = this.store.view();
    const project = s.projects.find(item => item.id === projectId) ?? s.projects[0];
    const snapshot = { projects: s.projects, tasks: s.tasks,
      roles: compact ? undefined : s.roles.filter(role => role.projectId === project?.id),
      plannedTickets: compact ? s.plannedTickets : plannedTicketsView(s, project?.id) };
    return { ...petProgress(snapshot, { projectId, specKey }, { compact }), revision };
  }
  workbenchSummary(projectId, { compact = false, revision: previous, diagnostics } = {}) {
    const s = this.store.view(), now = Date.now();
    const project = s.projects.find(item => item.id === projectId) ?? s.projects[0];
    const roles = s.roles.filter(role => role.projectId === project?.id);
    const issues = diagnostics && new Map(diagnostics);
    // Role availability can change on telemetry-only writes, adapter errors
    // or simply crossing a deadline. Always recompute it inside this snapshot.
    const cards = roles.map(role => {
      const { observation, connectedAt, ownerIdleSince, queueIdle, pendingInputIds, deliveryBlock: storedBlock, ...visible } = role;
      const diagnostic = role.enabled ? this.deliveryDiagnostic(s, role) : null;
      // Observation times and elapsed wait counters change on every poll.
      const deliveryDiagnostic = compact && diagnostic ? {
        reason: diagnostic.reason, detail: diagnostic.detail, nextAction: diagnostic.nextAction,
      } : diagnostic;
      const issue = isAppProvider(role.provider) && issues?.get(role.id);
      return { ...visible, isPrimary: controller(s, role.projectId)?.id === role.id,
        connected: connected(role, now), ...pendingInputStatus(role), resumeStatus: this.resumeStatus(s, role),
        deliveryDiagnostic, ...(issue && { [role.provider + "DeliveryIssue"]: issue }) };
    });
    const revision = compact && this.#viewRevision("summary", project?.id, cards);
    if (revision && previous === revision) return { unchanged: true, revision };
    const projects = s.projects.map(p=>workbenchProject(p,s));
    const roleIds = new Set(roles.map(role => role.id));
    const byRole = new Map(s.roles.map(role => [role.id, role]));
    const tasks = s.tasks.filter(task => task.projectId === project?.id);
    const byId = new Map(tasks.map(task => [task.id, task]));
    return {
      projectId: project?.id, projects, controllerPolicyDefault: CONTROLLER_POLICY, roleIdentityDefaults: ROLE_IDENTITIES,
      ...(compact ? { revision, comparisonAvailable: Boolean(project) } :
        project && { modeComparison: modeComparison(s, project.id, now, this.store.scopeActivity?.summary(project.id)) }),
      promptPresets: s.promptPresets,
      requests: s.requests.filter(request => roleIds.has(request.roleId)),
      plannedTickets: project ? plannedTicketsView(s, project.id) : [],
      roles: cards,
      tasks: tasks.map(task => {
        const { id, projectId, requirementId, ticketKey, title, risk, state, sources, deliveredAt, waitReason, progress,
          scopeReleased, releasedScope, assignee, developerId } = task;
        const blocker = developerId && !releasedTaskScope(task) && ticketDeliveryBlocker(task, byRole.get(assignee ?? developerId));
        return { id, projectId, requirementId, ticketKey, title, risk, state, sources: { spec: sources?.spec }, deliveredAt, waitReason, progress,
          ...(task.testMode && {testMode:true}),
          scopeReleased: Boolean(scopeReleased || releasedScope), assignee, developerId,
          brief: excerpt(task.brief || task.description || task.verification?.acceptance?.[0]?.text, 180),
          blockedBy: blocker ? [{ code: blocker.code }] : undefined };
      }),
      checkJobs: (s.checkJobs ?? []).filter(job => job.projectId === project?.id).slice(-20).map(job => ({
        id: job.id, projectId: job.projectId, taskId: job.taskId, taskIds: job.taskIds, state: job.state, check: { id: job.check?.id },
      })),
      notices: s.notices.filter(notice => roleIds.has(notice.roleId)).slice(-8).map(notice => {
        const task = byId.get(notice.taskId), record = handoffRecord(notice, task);
        const { id, roleId, taskId, key, summary, readAt } = notice;
        return { id, roleId, taskId, key, summary, readAt, ...(notice.suppressed && { suppressed: true }), presentation: {
          quality: noticeQualitySummary(notice, task), lines: handoffLines(notice, task, roles),
          ...(record && { report: { summary: excerpt(record.summary ?? record.findings, 600), verdict: record.verdict,
            openItems: record.openItems?.filter(item => item.blocking).slice(0, 1).map(() => ({ blocking: true })),
            blocker: excerpt(record.blocker, 220), ...(record.gate && { gate: {
              conflicts: record.gate.conflicts, reason: excerpt(record.gate.reason, 220),
            } }), ...(record.manifest?.files?.length && { manifest: { files: record.manifest.files.map(({ file }) => ({ file })) } }) } }),
        } };
      }),
    };
  }
  workbenchTask(taskId) {
    const s = this.store.view(), task = find(s.tasks, taskId), now = Date.now();
    const jobs = (s.checkJobs ?? []).filter(job => jobIncludes(job, task.id));
    const queueMs = jobs.reduce((total, job) => total + checkQueueDuration(job, now), 0);
    return { task: { ...task, ...this.taskDelivery(s, task), waitTimings: waitTimings(task, queueMs, now) },
      requirement: s.requirements.find(item => item.id === task.requirementId), checkJobs: jobs };
  }
  commandPolicy(sessionId, command, args, provider = "dsh") {
    const projectId = sessionId === "ui" ? args?.projectId : this.actor(this.store.view(), sessionId, provider).projectId;
    return { timeoutMs: commandTimeout(command, executionPolicy(this.execution, projectId)) };
  }
  matchingReceipt(sessionId, command, args, operationId, provider) {
    const scope = sessionId === "ui" ? "ui" : this.actor(this.store.view(), sessionId, provider).id;
    return commandCall(command, args, parameters => this.store.receipt(scope, operationId, { command, args: parameters }));
  }
  call(sessionId, command, args = {}, operationId, provider = "dsh", partialReason, source) {
    const operationIssue = operationIdIssue(command, operationId);
    if (operationIssue) return operationIssue;
    const observedAt = Date.now();
    this.inspectionContext = undefined;
    const result = commandCall(command, args, parameters => {
      try {
        return this.callValidated(sessionId, command, parameters, operationId, provider, partialReason, source);
      } catch (error) {
        if (!this.readOnly && ["check", "report"].includes(command) && error.verificationCode === "contract-invalid") {
          this.store.change(s => {
            const task = s.tasks.find(item => item.id === parameters.taskId);
            const actor = sessionId === "ui" ? null : this.actor(s, sessionId, provider);
            if (task && actor?.projectId === task.projectId && (actor.id === task.developerId || actor.kind === "controller"))
              this.recordContract(s, task, true, error.drift);
          });
        }
        throw error;
      }
    }, sessionId === "ui" && command === "scopePreview" ? ["projectId"] : []);
    if (this.inspectionContext && result && typeof result === "object") {
      Object.defineProperty(result, inspectionMetadata, { value: this.inspectionContext });
      if (!this.readOnly) this.recordInspection(sessionId, inspectedEntities(command, args, result), observedAt, provider);
    }
    return result;
  }
  recordInspection(sessionId, observed, at, provider = "dsh") {
    if (!observed) return;
    if (observed.messageNoticeId) return this.store.change(s => {
      const role = s.roles.find(r => r.id === observed.roleId && r.sessionId === sessionId && providerOf(r) === provider && !r.archivedAt);
      const notice = role && s.notices.find(n => n.roleId === role.id && n.id === observed.messageNoticeId);
      if (notice && !notice.readAt && !notice.workConfirmedAt && !notice.expiredAt)
        this.confirmResponsibility(s, role, notice, "messages", at);
    });
    if (observed.workNotice) {
      return this.store.change(s => {
        const role = s.roles.find(item => item.sessionId === sessionId && providerOf(item) === provider && !item.archivedAt &&
          item.id === observed.workNotice.roleId);
        const notice = this.responsibilityNotice(s, role, observed.workNotice.taskId);
        if (notice?.id === observed.workNotice.id) this.confirmResponsibility(s, role, notice, "inspect", at);
      });
    }
    if (observed.contractObservation || observed.digestDiagnosis || observed.specNotices || observed.ticketSourceReview || observed.outsideMissingPrune) {
      const { contractObservation: observation, digestDiagnosis } = observed;
      this.store.change(s => {
        const missing = observed.outsideMissingPrune;
        const task = s.tasks.find(item => item.id === (observation ?? digestDiagnosis ?? observed.specNotices ?? observed.ticketSourceReview ?? missing).taskId);
        if (!task) return;
        const review = observed.ticketSourceReview;
        if (review && task.sources?.tickets?.digest === review.frozenDigest && task.ticketSourceReview?.digest !== review.digest &&
            ticketSourceReviewStates.includes(task.state) && !releasedTaskScope(task)) {
          const live = ticketSourceObservation(find(s.projects, task.projectId).root, task, this.ownershipGit(s, task));
          if (!live.staged && live.expected === review.previousDigest && live.digest === review.digest) {
            const { taskId, ...audit } = review;
            task.ticketSourceReview = audit;
            this.store.event("ticket.source-reviewed", review);
          }
        }
        if (observed.specNotices) this.recordSpecNotices(s, task, observed.specNotices.items);
        if (missing && !releasedTaskScope(task) && task.state !== "accepted" && task.revision === missing.revision &&
            (task.scheduleVersion ?? 0) === missing.scheduleVersion && task.baseline?.other?.length) {
          const git = this.ownershipGit(s, task);
          if (git.head === missing.head) this.retireMissingOutside(task, git);
        }
        if (observed.outsidePruneHead && ["paused", "trial"].includes(task.state) &&
            !releasedTaskScope(task) && task.baseline?.other.length) {
          const git = this.ownershipGit(s, task);
          if (git.head === observed.outsidePruneHead) {
            try { this.pruneOutside(s, task, git); }
            catch (error) { if (error.verificationCode !== "contract-invalid") throw error; }
          }
        }
        if (observation && !releasedTaskScope(task) && task.state !== "accepted" && task.baseline?.head === observation.head &&
          (task.scheduleVersion ?? 0) === observation.scheduleVersion && task.revision === observation.revision) {
          this.recordContract(s, task, observation.blocked, observation.drift, observation.at);
        }
        if (digestDiagnosis && task.state === digestDiagnosis.state && task.revision === digestDiagnosis.revision &&
          (task.scheduleVersion ?? 0) === digestDiagnosis.scheduleVersion) task.digestDiagnosis = digestDiagnosis;
      });
    }
    if (sessionId === "ui") return;
    const state = this.store.read({ lazy: true });
    if (!state.roles.some(role => role.kind === "controller" && role.sessionId === sessionId && providerOf(role) === provider && !role.archivedAt)) return;
    this.store.change(s => {
      const role = s.roles.find(role => role.kind === "controller" && role.sessionId === sessionId && providerOf(role) === provider && !role.archivedAt);
      if (!role || at < (role.lastInboxAt ?? 0) || observed.generation !== (role.inboxGeneration ?? 0)) return;
      s.controllerReads ??= {};
      const reads = s.controllerReads[role.id] ??= { sinceInbox: role.lastInboxAt ?? 0, tasks: {}, jobs: {}, notices: {} };
      const taskIds = new Set(observed.tasks), jobIds = new Set(observed.jobs), visible = new Set(observed.noticeIds ?? []);
      for (const notice of s.notices) if (notice.roleId === role.id && !notice.readAt && visible.has(notice.id) &&
          (taskIds.has(notice.taskId) || ["check", "batch"].includes(notice.key.split(":")[0]) && jobIds.has(notice.key.split(":")[1]))) {
        reads.notices[notice.id] = true;
        if (notice.diagnostic === "stalled-turn" && !notice.workConfirmedAt && notice.taskId === observed.diagnosedTaskId)
          this.confirmResponsibility(s, role, notice, "diagnoseTask", at);
      }
      for (const id of observed.tasks) reads.tasks[id] = Math.max(reads.tasks[id] ?? 0, at);
      for (const id of observed.jobs) reads.jobs[id] = Math.max(reads.jobs[id] ?? 0, at);
    });
  }
  callValidated(sessionId, command, args = {}, operationId, provider = "dsh", partialReason, source) {
    need(
      args !== null && typeof args === "object" && !Array.isArray(args),
      "args 必须为 JSON 对象",
    );
    const state = this.store.read({ lazy: true });
    bindArtifactPolicy(state, this.execution);
    const role = sessionId === "ui" ? null : this.actor(state, sessionId, provider);
    if (role?.kind === "controller" && inspectionCommands.has(command)) this.inspectionContext = {
      generation: role.inboxGeneration ?? 0, noticeIds: state.notices.filter(notice => notice.roleId === role.id && !notice.readAt).map(notice => notice.id),
    };
    if (role?.kind === "supervisor")
      need(["guide", "context", "inbox", "messages", "message", "operation"].includes(command), "监管者使用独立消息频道");
    const scope = role?.id ?? "ui";
    const controllerBoundary = role?.kind === "controller" ? {
      controllerBoundary: CONTROLLER_WAKE_BOUNDARY,
      ...(["list","inbox","inspect","diagnoseTask"].includes(command) && waitingContext(state,role.projectId)),
    } : {};
    if (partialReason) {
      const evidence = { available: false, reason: partialReason, at: Date.now() };
      if (command === "roundAcceptance") {
        const requirement = find(state.requirements, args.requirementId);
        need(!role || isController(role, requirement), "仅工作台或本项目主控可读取整轮验收");
        return { ...roundProgress(state.tasks, state.plannedTickets, requirement.id), state: "unavailable", evidence,
          unverified: this.roundTrialTickets(state, requirement.id).map(task => ({ taskId: task.id, ticketKey: task.ticketKey ?? null })) };
      }
      if (command === "previewPlan") {
        need(role?.kind === "controller" && find(state.requirements, args.requirementId).projectId === role.projectId, "仅本项目主控可预检计划");
        return { state: "unavailable", evidence };
      }
      if(command==='governance') {
        need(!role||role.kind==='controller'&&(args.projectId===undefined||args.projectId===role.projectId),'仅本项目主控可读取治理记录');
        return {state:'unavailable',records:[],evidence,nextAction:{command:'governance',args}};
      }
      if (command === "checkEvidence") {
        const job = find(state.checkJobs, args.jobId);
        need(!role || job.projectId === role.projectId, "不可跨项目读取");
        return { ...job, log: null, evidence };
      }
      const task = find(state.tasks, args.taskId);
      need(!role || task.projectId === role.projectId, "不可跨项目读取");
      return { taskId: task.id, state: task.state, candidate: task.candidate, deliveredAt: task.deliveredAt ?? null, ...this.taskDelivery(state, task),
        ...this.taskTimes(state, task),
        classification: "evidence-missing", reason: "本地 Git 或文件证据暂不可用", evidence,
        ...controllerBoundary, nextAction: null, reference: { command: "inspect", ownerRole: "developer", ownerId: task.developerId,
          args: { taskId: task.id, ticketKey: task.ticketKey }, message: developerEvidenceMessage } };
    }
    if (command === "operation") return { ...controllerBoundary, ...this.store.receipt(scope, args.id) };
    if (command === "knowledge") {
      need(role, "请从项目角色会话查询");
      const knowledge = knowledgeCommand(state, role, command, args);
      return { ...knowledge, ...(role.kind === "controller" && { scopeModules:find(state.projects,role.projectId).scopeModules ?? [] }) };
    }
    if (command === "guide") {
      const showMode = role && usesTestMode(state, find(state.projects,role.projectId), role);
      return { guide: showMode ? GUIDE + modeGuide + readSuspensionGuide + knowledgeGuide : GUIDE,
        examples: isAppProvider(provider) ? commandExamples : objectCommandExamples };
    }
    if (command === "roundAcceptance") {
      const requirement = find(state.requirements, args.requirementId);
      need(!role || isController(role, requirement), "仅工作台或本项目主控可读取整轮验收");
      return { ...this.roundAcceptance(state, requirement), ...pendingLessonSummary(state, role, requirement.id) };
    }
    if (command === "context") {
      need(role, "请从角色会话读取上下文");
      return roleContext(
        find(state.projects, role.projectId),
        role,
        controller(state, role.projectId)?.id === role.id,
        state,
      );
    }
    if (command === "checkStatus") {
      if (args.jobId !== undefined) {
        const job = find(state.checkJobs, args.jobId);
        need(!role || job.projectId === role.projectId, "不可跨项目读取");
        const task = state.tasks.find(item => item.id === job.taskId);
        const evidenceProgress = role?.kind === "developer" && role.id === task?.developerId && !leadCheck(job.check) &&
          !["queued", "launching"].includes(job.state) && job.revision === task.revision &&
          (job.scheduleVersion ?? 0) === (task.scheduleVersion ?? 0)
          ? developerEvidenceProgress(state, task, job) : undefined;
        if(job.classification==='preparation-timeout') {
          const nextAction=preparationActionView(state,job,task);
          const timing=preparationTiming(job.check,job.receipt);
          return {...job,...sequenceStatus(state,job),...timing,nextAction,hint:nextAction?.message??job.hint, ...(evidenceProgress && { evidenceProgress }),
            receipt:{...job.receipt,...timing,nextAction,hint:nextAction?.message??job.hint}};
        }
        if (job.sequence) return { ...job, ...sequenceStatus(state,job), ...redWait(task,job),
          ...(evidenceProgress && {evidenceProgress}) };
        if (task?.testMode && activeCheck(job) && job.check.stage==="red") return {...job,...redWait(task,job)};
        return evidenceProgress ? { ...job, evidenceProgress } : job;
      }
      const task = find(state.tasks, args.taskId);
      need(!role || task.projectId === role.projectId, "不可跨项目读取");
      if (args.fullOnly === true) return fullCheckStatus(state, task, role);
      return checkStatusResponse(state.checkJobs.filter((job) => jobIncludes(job, task.id)), args, task);
    }
    if (command === "inspectPlan") {
      const plan = find(state.plans, args.planId);
      need(!role || plan.projectId === role.projectId, "不可跨项目读取");
      if (args.document !== undefined) {
        const document = Object.hasOwn(plan.documents, args.document) ? plan.documents[args.document] :
          Object.values(plan.documents).find((item) => item.file === args.document);
        need(document, "没有该规划文档；多票计划用文档相对路径或索引键");
        const root = find(state.projects, plan.projectId).root;
        const inspected = inspectPlanningDocument(root, document);
        const tickets = state.tasks.filter(task => task.planId === plan.id && task.sources?.tickets?.file === document.file);
        const selected = args.taskId === undefined ? tickets : tickets.filter(task => task.id === args.taskId);
        if (args.taskId !== undefined) need(selected.length, "该票不使用此计划文档");
        const git = selected.length ? this.ownershipGit(state, selected[0]) : undefined;
        const ticketSources = selected.map(task => {
          const live = ticketSourceObservation(root, task, git, inspected.currentDigest);
          return { taskId: task.id, ticketKey: task.ticketKey, taskState: task.state,
            frozenDigest: live.source.digest, expectedDigest: live.expected, liveDigest: live.digest,
            status: live.staged ? "staged" : !live.digest ? "unavailable" : live.digest === live.expected ? "unchanged" : "changed" };
        });
        return { ...inspected, ...(ticketSources.length && { ticketSources }),
          ...(ticketSources.length === 1 && { ticketSource: ticketSources[0] }) };
      }
      return { ...plan, documents: Object.fromEntries(Object.entries(plan.documents).map(([name, doc]) => [name, { file: doc.file, digest: doc.digest }])) };
    }
    if (command === "checkEvidence") {
      const job = find(state.checkJobs, args.jobId);
      need(!role || job.projectId === role.projectId, "不可跨项目读取");
      if (!job.output) return { ...job, log: null };
      let bytes;
      try {
        bytes = readFileSync(job.output);
      } catch {
        verify(false, "evidence-missing", "检查日志无法读取：" + job.id);
      }
      verify(createHash("sha256").update(bytes).digest("hex") === job.receipt?.outputHash,
        "evidence-missing", "检查日志已变化，须重新核对：" + job.id);
      if (job.state==="passed" && job.check?.externalArtifacts) verify(artifactsMatch(state,find(state.tasks,job.taskId),job),
        "evidence-missing", "外部交付产物已变化或目录已取消授权：" + job.id);
      const output = bytes.toString("utf8");
      const currentDiagnosis = job.state === "failed" && job.classification === "evidence-missing" && job.check?.stage === "full" && job.receipt.truncated
        ? fullTimeoutDiagnosis(job, job.receipt, checkEvidenceFacts(job.check, job.receipt, output)) : undefined;
      const review = sharedInputReview(state, state.tasks.find(task => task.id === job.taskId), job);
      return { ...job, ...(currentDiagnosis && { currentDiagnosis }), ...(review && { sharedInputReview: review }), log: output.slice(0, 24000) };
    }
    if (command === "messages") {
      need(["controller", "supervisor"].includes(role?.kind) || teamMessageRole(role), "该角色没有独立频道");
      const messageNotices = new Map(state.notices.filter(notice => notice.key.startsWith("message:"))
        .map(notice => [notice.key.slice("message:".length), notice]));
      const channel = state.messages.filter(item => item.projectId === role.projectId &&
        (item.from === role.id || item.to === role.id)).map(item => ({ ...item, kind: "message",
          delivery: this.messageDelivery(state, item, messageNotices.get(item.id)) }));
      const notices = state.notices.filter(item => item.roleId === role.id).map(item => this.noticeMessage(state, item));
      if (args.messageId !== undefined) {
        const item = find([...channel, ...notices], args.messageId);
        const incoming = item.to === role.id && messageNotices.get(item.id);
        if (incoming && !incoming.readAt && !incoming.workConfirmedAt && !incoming.expiredAt)
          this.inspectionContext = { messageNoticeId: incoming.id, roleId: role.id };
        return item;
      }
      // Bound the sidebar history, while always retaining the role's unread inbox entries.
      const history = [...channel, ...notices.filter(notice => notice.readAt)].sort((a, b) => a.at - b.at).slice(-50);
      return [...history, ...notices.filter(notice => !notice.readAt)].sort((a, b) => a.at - b.at);
    }
    if (command === "list") return { ...controllerBoundary, ...this.view(state, role) };
    if (command === 'governance') {
      need(!role || role.kind==='controller', '仅本项目主控可读取治理记录');
      need(!role || args.projectId===undefined || args.projectId===role.projectId, '不可跨项目读取');
      const limit=args.limit??50;
      need(Number.isSafeInteger(limit)&&limit>=1&&limit<=50, 'governance limit 必须为 1–50');
      const projectId=role?.projectId??args.projectId;
      if(projectId!==undefined)find(state.projects,projectId);
      const projects=state.projects.filter(project=>projectId===undefined||project.id===projectId).map(project=>({projectId:project.id,
        ...projectGovernance(project.root,state.tasks.filter(task=>task.projectId===project.id),limit)}));
      return {limit,projects,records:projects.flatMap(project=>project.records.map(record=>({projectId:project.projectId,...record})))};
    }
    if (command === 'cacheDiagnostics') {
      const member=find(state.roles,args.roleId);
      need(!role||member.projectId===role.projectId,'不可跨项目读取');
      return cacheDiagnostics(state, member.id, Date.now(), this.store);
    }
    if (command === 'buildCache') {
      const project = find(state.projects, args.projectId);
      need(!role || project.id === role.projectId, "不可跨项目读取");
      return buildCacheStats(this.store.directory, project.id);
    }
    if (command === "scopePreview") {
      const projectId = role?.projectId ?? args.projectId;
      need(!role || role.kind === "controller", "仅主控可预检草案范围");
      find(state.projects, projectId);
      const task = {
        projectId, writes: scopePaths(args.writes), reads: scopePaths(args.reads ?? []),
        ...(args.readOnly === true && { readScopeKnown: Array.isArray(args.reads) || scopePaths(args.contextReads ?? []).length > 0 }),
        resources: list(args.resources ?? [], "共享资源").map((resource) => text(resource, "资源").toLowerCase()),
      };
      if (args.taskId) need(find(state.tasks, args.taskId).projectId === projectId, "不可跨项目调整");
      return { conflicts: state.tasks.filter((peer) => peer.id !== args.taskId && activeScope(peer))
        .map((peer) => this.scopeConflict(state, task, peer)).filter(Boolean) };
    }
    if (command === "schema") {
      const name = typeof args === "string" ? args : args.command;
      if (name === "summarize" && args.taskId !== undefined) {
        const task = find(state.tasks, args.taskId);
        need(!role || isController(role, task), "仅工作台或本项目主控可读取票据的汇总参数");
        return { ...commandSignature(name, task), ...evidenceReferences(state, task, role) };
      }
      const signature = commandSignature(name);
      if (name === "check") return {...signature,optional:["sequence","async"],
        sequence:"仅 validationVersion=1 的测试票。开发显式提交 sequence:true，红组与候选组分段自动执行，回投前停写。"};
      if (name === "registerChecks" && args.taskId && args.checks !== undefined) {
        const task = find(state.tasks,args.taskId);
        need(automated(task) && role?.projectId === task.projectId && (role.kind==="controller" || role.id===task.developerId),
          "仅新版测试票的主控或责任开发可估算拟登记检查");
        const checks = list(args.checks,"拟登记检查",20);
        need(checks.every(c=>c && typeof c.id==="string" && ["red","green","full","regression"].includes(c.stage) &&
          Array.isArray(c.argv) && c.argv.every(a=>typeof a==="string") &&
          (c.preSteps===undefined || Array.isArray(c.preSteps) && c.preSteps.every(p=>p && Array.isArray(p.argv)))),
          "估算需要每项检查的 id、stage、argv 和实际 preSteps");
        return { ...signature, estimateOnly:true, ...planningAdvice(state,task,{...task.verification,checks}) };
      }
      if (["question","answer"].includes(name) && role && usesTestMode(state,find(state.projects,role.projectId),role)) {
        const field = name==="answer" ? "approveScope" : "scopeRequest";
        return {...signature,optional:{...signature.optional,[field]:name==="answer" ?
          "按选定方案批准文件。校验失败时答复和登记均不生效" : "随原票问题提交所需文件，仅预检"},
          [field]:{writes:["src/exam/query.ts"]},
          guide:"仅测试轮预授权票。开发在 question.scopeRequest 提交所需新增文件，主控用 answer.approveScope 明确选择具体文件。支持 registerScope 的路径字段。批准时重新核验，文字答复不改变范围。"};
      }
      if (Object.hasOwn(knowledgeSchemas, name)) return { ...signature, ...knowledgeSchemas[name] };
      if (name === "registerScope" || name === "setScopeModule") return { ...signature,
        optional:name === "registerScope" ? ["reads","writes","testWrites","regressionWrites"] : ["deny","expectedVersion"], guide:modeGuide };
      const testPlanning = ["saveTicket","previewPlan","dispatchPlan"].includes(name) && role?.kind === "controller" &&
        (args.requirementId ? state.requirements.some(item => item.id === args.requirementId &&
          item.projectId === role.projectId && item.testMode) : usesTestMode(state,find(state.projects,role.projectId),role));
      if (name === "saveTicket") return { ...signature, ...ticketAuthoringSchema, ...(testPlanning && {
        optionalContractFields: { ...ticketAuthoringSchema.optionalContractFields,
          scopePolicy: "仅测试轮。填写 {module:项目模块名} 或 {allow:[模块路径],deny:[例外路径]}。配合 developerChecks:true 时可先留空 requiredTestWrites。" },
        modeGuide }) };
      if (name === "dispatchPlan" && ["requirementId", "spec", "ticketsDir", "tickets", "attempts"].some(field => args[field] !== undefined)) {
        try {
          const sources = Object.fromEntries(["spec", "ticketsDir", "tickets", "attempts"]
            .filter(field => args[field] !== undefined).map(field => [field, args[field]]));
          return materializePlan(state, role, { requirementId: args.requirementId, developerIds: args.developerIds, sources },
            { ...executionPolicy(this.execution, role?.projectId),
              assignmentWarnings: tasks => this.parallelAssignmentWarnings(state, tasks, args.developerIds),
              developerAvailability: member => {
                const block = dispatchAvailability(member);
                if (member.resumeTaskAfter || (block && block !== "busy")) return "unavailable";
                if (block || state.tasks.some(task => task.assignee === member.id && occupied(task)) ||
                    state.checkJobs.some(job => job.requester === member.id && activeCheck(job))) return "busy";
                return "idle";
              } });
        } catch (error) {
          if (!error.violations) throw error;
          return { state: "invalid", violations: error.violations, warnings: error.warnings ?? [] };
        }
      }
      if (name === "resumeTask") return { ...signature, required: ["taskId", "reason"], states: ["assigned", "rework", "paused", "reviewing", "waiting_review", "waiting_verification"],
        preconditions: ["本项目主控", "原票的后台检查已收口", "活动责任须确认成员静默，已暂停的开发票可先排队", "空闲心跳后正常准入"], preserves: ["baseline", "candidate", "reports", "checkJobs"],
        reworkReason: "开发返工保留原因。原候选通过校验并恢复已交付阶段时，范围暂停原因移入 scheduleHistory。" };
      if (name === "interveneTask") return { ...signature, role: "controller", modes: ["guide", "stop"],
        preconditions: ["同项目在飞开发票且责任成员已绑定 DSH 会话，或新版测试票的 Codex、Antigravity 会话"], effect: "DSH 运行中递交给下一执行步骤，Codex 和 Antigravity 空闲时投递。stop 即时冻结新检查和成功交付" };
      if (name === "ackTaskIntervention") return { ...signature, role: "developer",
        effect: "原绑定成员确认纠偏或停写。stop 等宿主作业及 LingFlow 检查收口后进入 paused" };
      if (name === "resolveTaskIntervention") return { ...signature, role: "controller",
        decisions: ["retry", "withdraw", "confirm-stopped"],
        evidence: "confirm-stopped 必填，说明如何证实原会话及外部写入进程已停止" };
      if (name === "unblock") return { ...signature, queuedInput: {
        args: { taskId: "<taskId>", reason: "核对并保留原会话输入", drainQueuedInput: true, expectedQueueFingerprint: "<复制 redeliver.nextAction.args>" },
        effect: "等待原绑定会话的空闲心跳，保留当前输入并与未送达的原票同轮处理" } };
      if (name === "reviseSchedule") return { ...signature,
        recoverRegistration: {states:["paused"],args:{taskId:"<taskId>",recoverRegistration:"<复制 diagnoseTask 的摘要>",reason:"核对归属、断言和原提交的依据"},
          effect:"测试票首次登记前按 registrationReview 一次确认写集与隔离取红基线。复核失败保持暂停，不与其他调整混用。"},
        widenWrites: { args: { taskId: "<taskId>", reason: "新增文件用途", writes: ["原路径", "新增路径"] },
          receipt: "retainedChecks 列出复用的原作业，rerunRed 列出须重取的红检查，invalidatedBy 给出程序判据。冻结范围已有提交漂移时返回 rebind-required，先执行 nextAction，完成重绑后重试原扩写请求。" }, pruneOutside: {
        args: { taskId: "<taskId>", reason: "清理已核实的票外旧指纹", pruneOutside: true },
        states: ["queued", "paused", "trial", "assigned", "rework"], effect: "移除已核实收口的旧指纹。缺失路径的清理记录 baseline-other-auto-pruned，其余记录 baseline-other-pruned。",
        combined: "可与 refreshBaseline 一起使用，同时满足基线刷新状态和校验门槛" },
        redBaselineHead: { optional: true, requires: ["refreshBaseline:true", "expectedHead", "reason"],
          effect: "显式选定与现有实现一致的当前 Git HEAD 为取红快照，仍须取得真实断言失败" },
        allowCheckRevision: { optional: true, effect: "停写后向责任开发投递检查修订。授权绑定当前调度版本，须在 paused 状态登记。resumeTask 会撤销授权。" },
        reviseLeadCheck: { args: { taskId: "<taskId>", reason: "核对原验收条款与探针误判的依据",
          reviseLeadCheck: { checkId: "<checkId>", candidate: "<候选摘要>", expectedRecipe: "<诊断中的配方摘要>",
            replacement: { argv: ["node", "-e", "<核对实际可观察结果的断言>"] } } },
          replacementFields: leadCheckReplacementFields,
          effect: "主控替换原票的一项短探针，保留编号、阶段和 AC 覆盖，旧探针回执留档并失效" },
        realignRedBaseline: { args: { taskId: "<taskId>", realignRedBaseline: true, expectedHead: "<当前 HEAD>",
          redBaselineHead: "<已核对的原分支提交>", reason: "核对未实现版本" },
          effect: "续接取红快照并保留已有回执。原开发票已暂停时，记录恢复调度并等原成员空闲后投递" },
        refreshSourceDigest: { states: ticketSourceReviewStates, requires: ["expectedSourceDigest", "reason"],
          effect: "能核对写集、AC 编号与执行契约的措辞变更自动对账。其余变更由主控核对诊断给出的摘要，沿用派发时的验收和检查" } };
      if (name === "registerChecks") return { ...signature, role: "developer", optional: ["browserE2E", "resources", "replace", "reason"],
        check: planSchema.tickets[0].verification.checks[0],
        preconditions: ["原票选择 developerChecks:true 且已准入", "保持原实现基线", "冻结 AC、testWrites、主控探针和已批准范围保持有效"] };
      if (name === "suspendReads") return { ...signature, role: "controller", optional: ["retry", "cancel"], guide: readSuspensionGuide };
      if (Object.hasOwn(taskScopeSchemas, name)) return { ...signature, ...taskScopeSchemas[name] };
      if (name === "planIntake") return { ...signature, sources: planSchema.sources, optional: ["tickets", "remove"],
        validationScope: "structure", receipt: "登记计划票及其摘要。新票先用 saveTicket 校验语义并保存，派发前仍核对计划。" };
      if (["previewPlan","dispatchPlan"].includes(name)) return { ...signature, ...planSchema, ...(testPlanning && {modeGuide}) };
      return signature;
    }
    if (command === "previewPlan") {
      try {
        return previewPlan(state, role, args, { ...executionPolicy(this.execution, role?.projectId),
          assignmentWarnings: tasks => this.parallelAssignmentWarnings(state, tasks) });
      } catch(error) {
        if (!error.violations) throw error;
        return { state:"invalid", verificationCode: error.verificationCode, violations:error.violations, warnings:error.warnings ?? [] };
      }
    }
    if (command === "diagnoseTask") {
      const task = find(state.tasks, args.taskId);
      need(!role || task.projectId === role.projectId, "不可跨项目读取");
      const priorReview = task.ticketSourceReview;
      const diagnosis = this.diagnoseTask(state, task);
      if (task.ticketSourceReview !== priorReview) this.inspectionContext = { ...this.inspectionContext,
        ticketSourceReview: { taskId: task.id, ...task.ticketSourceReview } };
      if (args.supersedeConflict !== undefined) {
        need(role?.kind === "controller", "仅本项目主控可核对冲突承接");
        const peer = find(state.tasks, args.supersedeConflict);
        const conflict = this.scopeConflict(state, task, peer);
        const handoff = reworkHandoffOption(state, peer, task);
        need(handoff || conflict?.kind === "write/write", "仅可为真实写集冲突或尚未派发的返工核对承接");
        const nextAction = handoff ?? scopeReplacementRemedy(state, task, peer, this.scopeReleaseGit(state, peer));
        Object.assign(diagnosis, { classification: handoff ? "rework-handoff-available" : "scope-conflict", reason: nextAction.message,
          ...(conflict && { scopeConflict: { ...conflict, message: nextAction.message, remedy: nextAction, nextAction } }), nextAction });
      } else if (diagnosis.nextAction?.command === "rebindCommittedWork") {
        const handoff = reworkHandoffOption(state, task);
        if (handoff) diagnosis.handoffReview = { command: "diagnoseTask",
          args: { taskId: handoff.args.supersededBy, supersedeConflict: task.id }, message: handoff.message };
      }
      const lead = controller(state, task.projectId);
      const recovery = this.recoveryPlan(state, task, diagnosis, lead);
      if (recovery.candidate || diagnosis.recovery)
        diagnosis.recovery = { ...diagnosis.recovery, ...recovery };
      if (diagnosis.classification === "session-recovery-needed" && !recovery.executable) {
        diagnosis.nextAction = null;
        diagnosis.reason = recovery.remainingBlockers.join("。");
      }
      if (diagnosis.nextAction?.command === "supersede" && !recovery.executable) {
        diagnosis.actionRequired = diagnosis.nextAction;
        diagnosis.nextAction = null;
      }
      if (recovery.executable && diagnosis.nextAction?.ownerRole !== "developer" &&
          diagnosis.nextAction?.command !== "yieldForSchedule" &&
          (diagnosis.nextAction || diagnosis.reference?.returnToOwner))
        diagnosis.nextAction = recovery.candidate;
      else if (diagnosis.classification !== "scope-conflict" && ["inspect", "guide", "checkEvidence"].includes(diagnosis.nextAction?.command)) {
        diagnosis.reference = diagnosis.nextAction;
        diagnosis.nextAction = null;
      }
      const blocked = ["contract-invalid", "baseline-drift-blocked", "unrecoverable"].includes(diagnosis.classification);
      if (this.inspectionContext || role?.id===task.developerId && (diagnosis.registrationReview || task.digestDiagnosis?.registrationPause)) {
        this.inspectionContext ??= {};
        this.inspectionContext.digestDiagnosis = diagnosisForDigest(state, task, diagnosis, blocked ? diagnosis.classification : undefined);
      }
      if (diagnosis.notices?.length && isController(role, task))
        this.inspectionContext = { ...this.inspectionContext, specNotices: { taskId: task.id, items: diagnosis.notices } };
      const drift = diagnosis.from && diagnosis.to && diagnosis.from !== diagnosis.to ? {
        from: diagnosis.from, to: diagnosis.to, committedBetween: diagnosis.committedBetween, conflicts: diagnosis.conflicts,
        historyAdvance: Boolean(diagnosis.historyAdvance && !diagnosis.recordedBaseline?.length && !diagnosis.blockingCondition),
      } : undefined;
      if (task.baseline && !releasedTaskScope(task) && task.state !== "accepted" && (blocked || drift))
        this.inspectionContext = { ...this.inspectionContext, contractObservation: { taskId: task.id, head: task.baseline.head,
          scheduleVersion: task.scheduleVersion ?? 0, revision: task.revision, blocked, drift, at: Date.now() } };
      return { ...controllerBoundary, ...diagnosis, ...this.taskDelivery(state, task), ...this.taskTimes(state, task) };
    }
    if (command === "describeDrift") {
      const task = find(state.tasks, args.taskId);
      need(!role || task.projectId === role.projectId, "不可跨项目读取");
      if (args.partitionPeerTaskId !== undefined) {
        need(isController(role, task), "仅本项目主控可核对部分提交");
        const peer = find(state.tasks, args.partitionPeerTaskId);
        const { git, partition } = this.commitPartition(state, task, peer);
        return { state: "verified", taskId: task.id, peerTaskId: peer.id, expectedBase: git.head, ...partition };
      }
      const root = find(state.projects, task.projectId).root;
      const git = task.baseline && this.ownershipGit(state, task);
      const drift = git && baselineDrift(root, task, git, [...task.writes, ...readsFor(task)],
        { compareCandidate: true });
      return { taskId: task.id, from: task.baseline?.head ?? null, to: task.baseline?.head ?? null,
        committedBetween: [], conflicts: [], ...(git && deliveredReadWindow(root, task, git, drift) || drift), origin: "unattributed", ...this.taskTimes(state, task) };
    }
    if (command === "inspect") {
      const task = find(state.tasks, args.taskId);
      need(!role || task.projectId === role.projectId, "不可跨项目读取");
      if(args.section==='events') return this.store.taskEvents(task.id,args);
      const events=this.store.taskEvents(task.id);
      const response = inspectResponse({
        ...task,
        ...supersessionHint(state,task),events:events.items,eventCount:events.total,
        ...ownerStatus(state, task),
        ...this.taskDelivery(state, task),
        ...this.taskTimes(state, task),
        ...taskEnvironmentFailure(state.checkJobs.filter(job => jobIncludes(job, task.id) && (job.batchId || job.revision === task.revision))),
        ...(!task.candidate && { evidence: { available: false, reason: "no-candidate", at: Date.now() } }),
        verificationMode: verificationMode(task),
        requirement: find(state.requirements, task.requirementId),
        checkJobs: state.checkJobs.filter((job) => jobIncludes(job, task.id)),
        batch: state.validationBatches.find((batch) => batch.id === task.batchId),
      }, args);
      if (response.assignee === role?.id && (args.section === undefined || args.section === "full")) {
        const notice = this.responsibilityNotice(state, role, task.id);
        if (notice) this.inspectionContext = { ...this.inspectionContext,
          workNotice: { taskId: task.id, roleId: role.id, id: notice.id } };
      }
      const scopeGuide = role && (role.kind==="controller" || role.id===task.developerId) && task.testMode &&
        assistance().taskScopeGuide(task,find(state.projects,task.projectId).root);
      return { ...controllerBoundary, ...response,
        ...(scopeGuide && (!args.section || args.section==="full") && {scopeGuide,
          ...(task.scopePending && !needsFileRegistration(task) && {scopePending:false})}),
        ...(role && task.testMode && !args.section && {projectKnowledge:knowledgeContext(state,role,task), ...evidenceReferences(state,task,role), ...planningAdvice(state,task)}) };
    }
    if (command === "deliveryEvidence") {
      const task = find(state.tasks, args.taskId);
      need(!role || task.projectId === role.projectId, "不可跨项目读取");
      if (!task.verification || !task.candidate) return { taskId: task.id, state: task.state, ...this.taskDelivery(state, task),
        evidence: { available: false, reason: "no-candidate", at: Date.now() } };
      return this.deliveryEvidence(state, task, args);
    }
    if (command === "inbox")
      return this.store.change((s) => {
        bindArtifactPolicy(s, this.execution);
        need(role, "请从角色会话读取收件箱");
        this.normalizeNotices(s);
        const current = activeRole(s, role.id);
        let context;
        if (!hasCurrentContext(current)) {
          context = roleContext(
            find(s.projects, current.projectId),
            current,
            controller(s, current.projectId)?.id === current.id,
            s,
          );
          markContextSeen(current);
        }
        current.lastInboxAt = Date.now();
        current.inboxGeneration = (current.inboxGeneration ?? 0) + 1;
        s.controllerReads ??= {};
        delete s.controllerReads[current.id];
        const notices = s.notices.filter(
          (n) => n.roleId === role.id && !n.readAt && !n.expiredAt &&
            (!isCheckRevisionNotice(n) || currentCheckRevisionNotice(s.tasks.find(task => task.id === n.taskId), n)),
        );
        const resuming = current.sessionRecoveryPending || notices.some((n) => n.key.startsWith("resume:") && !n.silent);
        delete current.sessionRecoveryPending;
        delete current.resumeWake;
        current.consecutiveWakeLosses = 0;
        delete current.pendingToolHealthCheck;
        for (const n of notices) {
          n.readAt = Date.now();
          this.recordDelivery(s, n, role.id, n.readAt);
        }
        this.updateDeliveryBlock(s, current);
        for (const wake of s.wakes)
          if (wake.roleId === role.id && !wake.consumedAt && (activeWake(wake) || wake.state === "failed"))
            consumeWake(wake,Date.now());
        const messageIds = new Set(notices.filter((n) => n.key.startsWith("message:")).map((n) => n.key.slice(8)));
        const admissions = new Set();
        const projectKnowledge = !context && role.kind === "controller" && knowledgeContext(s,current);
        const scopeGuide = current.kind === "controller" && s.tasks.some(t => t.projectId === current.projectId && t.testMode) &&
          assistance().controllerScopeGuide(s,current);
        return {
          ...controllerBoundary,
          ...(current.kind==="developer" && {screenPreference:find(s.projects,current.projectId).screenPreference}),
          ...(scopeGuide && {scopeGuide}),
          ...(projectKnowledge && {projectKnowledge}),
          notices: notices.filter(notice => {
            // Startup status belongs to the workbench, never to a later assignment.
            if (notice.silent && notice.key.startsWith("resume:")) return false;
            const kind = admissionNoticeKind(notice.key);
            if (!kind || !notice.taskId) return true;
            const key = kind + ":" + notice.taskId;
            if (admissions.has(key)) return false;
            admissions.add(key);
            return true;
          }),
          ...(resuming && { recovery: this.recovery(s, current) }),
          ...(messageIds.size ? { messages: s.messages.filter((item) => item.to === role.id && messageIds.has(item.id)) } : {}),
          tasks: role.kind === "supervisor" ? [] : s.tasks.filter(
            (t) =>
              t.assignee === role.id &&
              ["assigned", "reviewing", "rework"].includes(t.state),
          ).map(task=>task.executionWait ? {...task,approval:waitCard(s,task)} : task)
          .map(task => current.kind === "developer" && task.verification ? {
            ...task, ...planningAdvice(s,task), evidencePlan: developerEvidencePlan(task), evidenceProgress: developerEvidenceProgress(s, task),
            ...(task.testMode && {modeInstructions:modeInstructions(find(s.projects,task.projectId),current)+
              (enhanced(task)?"\n"+automationInstructions(current,task):""),
              ...(task.scopePolicy && {scopeGuide:assistance().taskScopeGuide(task,find(s.projects,task.projectId).root),
                scopePending:needsFileRegistration(task)}),
              projectKnowledge:knowledgeContext(s,current,task)}),
          } : automated(task) ? {...task,...planningAdvice(s,task),...evidenceReferences(s, task, current),
            ...(enhanced(task) && {modeInstructions:automationInstructions(current,task)})} : task),
          ...(context ? { context } : {}),
        };
      });
    const receipt = this.store.operation(scope, operationId, { command, args }, (s) => {
      bindArtifactPolicy(s, this.execution);
      const currentRole = role ? this.actor(s, sessionId, provider) : null;
      if (["check", "registerChecks", "registerScope", "ackContract", "reviseSchedule", "confirmForeignDirty", "rework", "resumeTask", "redeliver", "insertSchedule"].includes(command) ||
          command === "report" && args.outcome !== "blocked") {
        const task = s.tasks.find(task => task.id === args.taskId && task.projectId === currentRole?.projectId);
        if (activeTaskIntervention(task)?.mode === "stop") {
          const stop=task.intervention;
          const nextAction = interventionApp(stop) && stop.state==="requested" && currentRole?.id===stop.memberId && stop.sessionId===currentRole.sessionId
            ? {command:"ackTaskIntervention",args:{taskId:task.id,requestId:stop.id},message:"已请求停写。先停止写入并确认自己启动的进程已收口，再附 reason 确认。"+stop.reason}
            : { command: "diagnoseTask", args: { taskId: task.id } };
          throw Object.assign(Error("原票已请求停止。完成停写回执及作业收口后再调整。执行 diagnoseTask 核对。"),
            { verificationCode: "contract-invalid", nextAction });
        }
      }
      const workNotice = ["check", "registerChecks", "registerScope", "progress", "report", "review", "yieldForSchedule"].includes(command)
        ? this.responsibilityNotice(s, currentRole, args.taskId) : null;
      const ui = () => need(!currentRole, "仅用户工作台可执行");
      const lead = (projectId) =>
        need(
          !currentRole ||
            (currentRole.kind === "controller" &&
              currentRole.projectId === projectId),
          "仅本项目主控可执行",
        );
      const previousWrites = command === "reviseSchedule" && s.tasks.find(t => t.id === args.taskId)?.writes;
      const subject = args.taskId && s.tasks.find(t => t.id === args.taskId && t.projectId === currentRole?.projectId);
      if (args.taskId && ["registerChecks", "rebindCommittedWork", "reviseSchedule", "confirmForeignDirty", "rework",
        "resumeTask", "redeliver", "releaseSchedule", "supersede", "abandonTask", "insertSchedule"].includes(command))
        need(!s.tasks.find(task => task.id === args.taskId)?.readSuspension, "原票已临时让出读取，请先用 diagnoseTask 核对补票交付或撤销让出");
      if (subject?.testMode && (["check","review","summarize"].includes(command) || command === "report" && args.outcome !== "blocked"))
        assertContractCurrent(s, subject);
      let result;
      switch (command) {
        case "setScreenPreference":
          ui();
          return updateScreenPreference(s,args);
        case "deferApproval":
          ui();
          return holdWait(s,args);
        case "setTestMode": {
          ui();
          const project = find(s.projects, args.projectId);
          need(typeof args.enabled === "boolean", "测试模式须为布尔值");
          if ((project.testMode === true) !== args.enabled) {
            project.testMode = args.enabled;
            for (const member of s.roles.filter(r => r.projectId === project.id && !r.archivedAt && r.kind === "controller"))
              member.contextRevision = contextRevision(member) + 1;
          }
          return { enabled: project.testMode === true, effective:"next-requirement" };
        }
        case "setScopeModule":
          return setScopeModule(s, currentRole, args);
        case "remember":
        case "reviewLesson":
        case "ackContract":
        case "publishContract": {
          result = knowledgeCommand(s, currentRole, command, args);
          for (const taskId of result.notifyTaskIds ?? []) {
            const task = find(s.tasks,taskId);
            if (["assigned","rework"].includes(task.state))
              this.notice(s,task.developerId,`contract:${task.id}:${result.contract.key}:${result.contract.version}`,
                "接口契约已更新，先用 knowledge 核对当前票，再 ackContract 确认版本。",task.id);
          }
          return result;
        }
        case "createProject": {
          ui();
          const directory = text(args.root, "项目目录");
          need(isAbsolute(directory), "请选择项目的绝对目录");
          const root = realpathSync(directory);
          need(statSync(root).isDirectory(), "项目目录无效");
          need(
            !s.projects.some((p) =>
              overlaps(
                [p.root.replaceAll("\\", "/")],
                [root.replaceAll("\\", "/")],
              ),
            ),
            "项目目录已存在或与已有项目重叠",
          );
          const project = { id: id(), name: text(args.name, "项目名称"), root, planningSourcesAuditOnly: true };
          s.projects.push(project);
          const members = args.members ?? [];
          need(Array.isArray(members), "团队成员必须为列表");
          for (const member of members) addRole(s, project.id, member);
          const primary = controller(s, project.id);
          if (primary) project.primaryControllerId = primary.id;
          result = project;
          break;
        }
        case "deleteProject": {
          ui();
          const project = find(s.projects, args.projectId);
          need(!s.checkJobs.some((job) => job.projectId === project.id && activeCheck(job)), "项目有后台检查或待对账检查，需先收口");
          const roleIds = new Set(
            s.roles.filter((role) => role.projectId === project.id).map((role) => role.id),
          );
          s.projects = s.projects.filter((p) => p.id !== project.id);
          s.roles = s.roles.filter((role) => !roleIds.has(role.id));
          s.requirements = s.requirements.filter((r) => r.projectId !== project.id);
          s.tasks = s.tasks.filter((task) => task.projectId !== project.id);
          s.notices = s.notices.filter((notice) => !roleIds.has(notice.roleId));
          s.wakes = s.wakes.filter((wake) => !roleIds.has(wake.roleId));
          s.requests = s.requests.filter((request) => !roleIds.has(request.roleId));
          s.checkJobs = s.checkJobs.filter((job) => job.projectId !== project.id);
          s.validationBatches = s.validationBatches.filter((batch) => batch.projectId !== project.id);
          s.plans = s.plans.filter((plan) => plan.projectId !== project.id);
          s.plannedTickets = (s.plannedTickets ?? []).filter((item) => item.projectId !== project.id);
          s.messages = s.messages.filter((item) => item.projectId !== project.id);
          result = { deleted: true };
          break;
        }
        case "renameProject": {
          ui();
          const project = find(s.projects, args.projectId);
          const name = text(args.name, "项目名称");
          need(name.length <= 80, "项目名称不能超过 80 个字符");
          if (project.name !== name) {
            project.name = name;
            // 项目名写进成员上下文与唤醒文本：递增上下文版本，已开启成员从 inbox 读取新名称。
            for (const member of s.roles.filter((r) => r.projectId === project.id && !r.archivedAt)) {
              member.contextRevision = contextRevision(member) + 1;
              if (member.enabled)
                this.notice(s, member.id, `context:${contextRevision(member)}`, "项目名称已更新，读取 inbox 应用。");
            }
          }
          result = { id: project.id, name: project.name };
          break;
        }
        case "addRole": {
          ui();
          find(s.projects, args.projectId);
          result = addRole(s, args.projectId, args);
          break;
        }
        case "setControllerPolicy": {
          ui();
          const project = find(s.projects, args.projectId);
          const policy = args.policy ?? "";
          need(typeof policy === "string" && policy.length <= 16000, "主控提示词过长");
          if (project.controllerPolicy !== policy) {
            project.controllerPolicy = policy;
            for (const member of s.roles.filter((r) => r.projectId === project.id && r.kind === "controller" && !r.archivedAt)) {
              member.contextRevision = contextRevision(member) + 1;
              if (member.enabled)
                this.notice(s, member.id, `context:${contextRevision(member)}`, "主控行为规范已更新，读取 inbox 应用。");
            }
          }
          result = { policy };
          break;
        }
        case "setAutoPatrol": {
          ui();
          const project = find(s.projects, args.projectId);
          need(typeof args.enabled === "boolean", "巡检状态必须为布尔值");
          project.autoPatrol = args.enabled;
          if (!project.autoPatrol) {
            const roles = new Set(s.roles.filter((member) => member.projectId === project.id).map((member) => member.id));
            for (const member of s.roles.filter((member) => roles.has(member.id))) delete member.patrolStatus;
            for (const notice of s.notices)
              if (roles.has(notice.roleId) && !notice.readAt && notice.key.startsWith("patrol-"))
                notice.readAt = Date.now();
          }
          result = { enabled: project.autoPatrol };
          break;
        }
        case "publishPlan":
        case "message": {
          const planner = command === "publishPlan";
          const sender = currentRole;
          need(sender && (planner ? sender.kind === "planner" :
            ["controller", "supervisor"].includes(sender.kind) || teamMessageRole(sender)), "该角色不能向此频道发送消息");
          const notice = s.notices.find(item => item.id === args.replyTo && item.roleId === sender.id);
          const previous = args.replyTo === undefined ? null : s.messages.find(message => message.id === args.replyTo) ??
            (notice ? this.noticeMessage(s, notice) : null);
          if (args.replyTo !== undefined) verify(previous?.from && previous.from !== sender.id &&
            previous.to === sender.id && previous.projectId === sender.projectId,
            "contract-invalid", "replyTo 必须是本角色收到、且能核对发件角色的消息或通知。系统通知请按其操作指引处理。");
          const lead = sender.kind === "controller";
          if (!previous && (lead && args.roleId === undefined || !lead && sender.kind !== "supervisor" && !planner))
            verify(false, "contract-invalid", "主控直达成员须指定 roleId；回复须用 replyTo 引用实际收到的原消息");
          const target = previous ? s.roles.find(role => role.id === previous.from) :
            lead ? s.roles.find(role => role.id === args.roleId) : controller(s, sender.projectId);
          if (lead && target?.kind === "supervisor")
            verify(previous, "contract-invalid", "主控回复须引用原监管消息 replyTo；用 messages 查询并复制原消息 id。");
          need(target && target.projectId === sender.projectId &&
            !target.archivedAt && (lead ? target.kind === "supervisor" || teamMessageRole(target) : target.kind === "controller") &&
            (args.roleId === undefined || args.roleId === target.id), "频道成员无效：请核对同项目 roleId");
          const message = { id: id(), projectId: sender.projectId, from: sender.id, to: target.id,
            text: text(args.text, "消息"), replyTo: args.replyTo ?? null,
            ...(previous && { replyToKind: previous.kind ?? "message" }), at: Date.now() };
          if (planner) message.sources = planSources(find(s.projects, sender.projectId).root, args.sources);
          s.messages.push(message);
          const label = planner ? "规划已交付：" : sender.kind === "supervisor" ? "监管者转达用户消息：" :
            target.kind === "supervisor" ? "主控已回复监管消息：" : lead ? "主控直达消息：" : "成员回复：";
          const storedNotice = this.notice(s, target.id, "message:" + message.id, label + message.id);
          if (lead && teamMessageRole(target)) {
            const boundId = args.taskId ?? stopMessageTaskId(message.text);
            const task = boundId && s.tasks.find(t => t.id === boundId && t.projectId === target.projectId &&
              (t.developerId === target.id || t.assignee === target.id || t.reviewerId === target.id));
            if (args.taskId !== undefined) need(task, "taskId 必须是本项目该成员的原票");
            if (task) {
              bindMemberMessage(storedNotice, task, message);
              const reason = obsoleteMemberNotice(storedNotice, task, target);
              if (reason) this.expireNotice(storedNotice, reason);
            }
          } else need(args.taskId === undefined, "按票发消息只适用于主控直达责任成员");
          if (args.supersedesMessageId !== undefined) {
            const old = s.messages.find(m => m.id === args.supersedesMessageId && m.from === sender.id && m.to === target.id && m.id !== message.id);
            const prior = old && s.notices.find(n => n.key === "message:" + old.id && n.roleId === target.id);
            need(prior, "supersedesMessageId 必须是本人向同一收件人发出的旧消息");
            this.expireNotice(prior, "message-replaced");
          }
          if (previous) {
            const answered = notice ?? s.notices.find(n => n.roleId === sender.id && n.key === "message:" + previous.id);
            if (answered?.key.startsWith("message:") && !answered.workConfirmedAt && !answered.readAt && !answered.expiredAt)
              this.confirmResponsibility(s, sender, answered, "message-reply");
          }
          this.updateDeliveryBlock(s, target);
          result = { state: "stored", messageId: message.id, delivery: this.messageDelivery(s, message, storedNotice) };
          break;
        }
        case "savePromptPreset": {
          ui();
          const name = text(args.name, "预设名称");
          const identityPrompt = args.identityPrompt;
          need(name.length <= 80, "预设名称不能超过 80 个字符");
          need(
            typeof identityPrompt === "string" &&
              identityPrompt.trim() &&
              identityPrompt.length <= 16000,
            "预设提示词不能为空，且不能超过 16000 个字符",
          );
          const preset =
            args.presetId === undefined
              ? { id: id() }
              : find(s.promptPresets, args.presetId);
          need(
            !s.promptPresets.some(
              (p) =>
                p.id !== preset.id &&
                p.name.toLowerCase() === name.toLowerCase(),
            ),
            "已有同名提示词预设",
          );
          Object.assign(preset, { name, identityPrompt });
          if (args.presetId === undefined) s.promptPresets.push(preset);
          result = preset;
          break;
        }
        case "deletePromptPreset": {
          ui();
          const preset = find(s.promptPresets, args.presetId);
          s.promptPresets = s.promptPresets.filter((p) => p.id !== preset.id);
          result = { deleted: true };
          break;
        }
        case "editRole": {
          ui();
          const target = activeRole(s, args.roleId);
          if (saveRoleProfile(s, target, args) && target.enabled) {
            this.notice(
              s,
              target.id,
              `context:${contextRevision(target)}`,
              "角色资料已更新。读取收件箱中的新上下文。",
            );
          }
          result = target;
          break;
        }
        case "setPrimaryController": {
          ui();
          const target = activeRole(s, args.roleId);
          need(target.kind === "controller", "只能将主控设为通知负责人");
          const project = find(s.projects, target.projectId);
          const previous = controller(s, project.id);
          if (previous.id !== target.id) {
            project.primaryControllerId = target.id;
            for (const role of [previous, target])
              role.contextRevision = contextRevision(role) + 1;
            for (const notice of s.notices.filter(
              (n) =>
                n.roleId === previous.id &&
                !n.readAt &&
                /^(requirement|report|review|question|schedule|preflight|message|batch|batch-stale|check|check-reconcile|review-blocked|patrol-alert):/.test(n.key),
            )) {
              notice.readAt = Date.now();
              this.notice(
                s,
                target.id,
                notice.key,
                notice.summary,
                notice.taskId,
              );
            }
            if (target.enabled)
              this.notice(
                s,
                target.id,
                `context:${contextRevision(target)}`,
                "你已成为项目通知负责人。读取收件箱查看当前事项。",
              );
            if (previous.enabled)
              this.notice(
                s,
                previous.id,
                `context:${contextRevision(previous)}`,
                "项目通知负责人已切换。读取收件箱查看当前职责。",
              );
          }
          result = { roleId: target.id };
          break;
        }
        case "archiveRole": {
          ui();
          const target = activeRole(s, args.roleId);
          need(
            controller(s, target.projectId)?.id !== target.id,
            "请先指定另一位主控为通知负责人",
          );
          need(
            !target.enabled,
            "请先暂停该成员的新投递，并确认会话已空闲",
          );
          need(
            target.state !== "running" && !turnInProgress(target.observation) && !target.inputDrop &&
              !(target.pending > 0) &&
              !(target.jobs > 0),
            "该成员的会话仍有运行或待处理输入",
          );
          target.archivedAt = Date.now();
          target.archivedSessionId = target.sessionId;
          target.sessionId = null;
          this.retireRoleSession(s, target, target.archivedAt, "role-archived");
          result = { archived: true };
          break;
        }
        case "approve": {
          need(
            currentRole?.kind === "controller",
            "请在已开启的 DSH 主控会话登记用户确认的需求",
          );
          const projectId = currentRole.projectId;
          need(
            args.projectId === undefined || args.projectId === projectId,
            "不可登记其他项目的需求",
          );
          const requirement = {
            id: id(),
            projectId,
            ...(find(s.projects,projectId).testMode === true && {testMode:true, validationVersion:1, automationVersion:1}),
            text: text(args.text, "需求及验收条件"),
            source: text(args.source, "用户确认的对话摘录或引用"),
            recordedBy: currentRole.id,
            approvedAt: Date.now(),
          };
          if (enhanced(requirement)) freezeHeadless(find(s.projects,projectId),requirement,this.execution);
          s.requirements.push(requirement);
          const primary = controller(s, projectId);
          if (primary.id !== currentRole.id) {
            this.notice(
              s,
              primary.id,
              "requirement:" + requirement.id,
              "协同主控已登记需求：" + requirement.text,
            );
          }
          result = requirement.testMode ? {...requirement, modeGuide:modeGuide+(enhanced(requirement)?'\n'+automationInstructions(currentRole,requirement):''), ...boundaryChecklist(requirement.text,requirement), projectKnowledge:knowledgeContext(s,currentRole,undefined,requirement)} : requirement;
          break;
        }
        case "confirmBinding": {
          ui();
          const request = find(s.requests, args.requestId),
            target = activeRole(s, request.roleId);
          const bindingProvider = request.provider ?? "dsh";
          need(providerOf(target) === bindingProvider, "会话类型不匹配");
          need(!request.cancelledAt && (!request.confirmed || target.sessionId === request.sessionId),
            "绑定申请已失效，请在要绑定的会话重新申请");
          if (request.confirmed) {
            result = { bound: true, started: target.enabled };
            break;
          }
          need(
            !target.sessionId || target.sessionId === request.sessionId,
            "角色已绑定其他会话",
          );
          need(
            !s.roles.some(
              (r) => r.id !== target.id && providerOf(r) === bindingProvider && r.sessionId === request.sessionId,
            ),
            "会话已绑定其他角色",
          );
          target.sessionId = request.sessionId;
          target.bindingGeneration = (target.bindingGeneration??0)+1;
          target.enabled = false;
          if (bindingProvider === "codex") target.nativeCodex = true;
          request.confirmed = true;
          result = { bound: true, started: false };
          break;
        }
        case "unbindRole": {
          ui();
          const target = activeRole(s, args.roleId);
          need(target.sessionId && target.sessionId === args.expectedSessionId, "当前会话绑定已变化，请刷新成员卡后再操作");
          need(target.state !== "running" && !turnInProgress(target.observation) &&
            !(target.pending > 0) && !(target.jobs > 0) && !target.inputDrop,
            "原会话仍有运行回合、排队输入或后台作业，请在原会话处理完再解绑");
          const now = Date.now();
          this.retireRoleSession(s, target, now, "role-unbound");
          if (s.controllerReads) delete s.controllerReads[target.id];
          for (const field of [
            "observation", "pending", "jobs", "pendingInputKinds", "pendingInputFingerprint", "pendingInputIds",
            "queuedInputApproval", "queueIdle", "queueDrainWakeId", "canDropPendingInput", "deliveryBlock", "deliveryIssue",
            "resumeWake", "seenContextRevision", "seenSupervisionPolicy", "lastInboxAt", "ownerIdleSince",
            "patrolStatus", "patrolEpisode", "toolsVersion", "toolsMissing", "lastToolsRepairId", "toolHealthSupported",
            "pendingToolHealthCheck", "consecutiveWakeLosses", "lastReportedStaleTurn", "nativeCodex",
          ]) delete target[field];
          Object.assign(target, { sessionId: null, enabled: false, connectedAt: 0, bridgePresent: false, state: "offline",
            sessionRecoveryPending: true, inboxGeneration: (target.inboxGeneration ?? 0) + 1 });
          this.store.event("role.session-unbound", { roleId: target.id, sessionId: args.expectedSessionId, provider: providerOf(target) });
          result = { roleId: target.id, sessionId: null, enabled: false };
          break;
        }
        case "enable": {
          ui();
          const target = activeRole(s, args.roleId);
          need(target.sessionId, "请先绑定成员会话");
          need(typeof args.enabled === "boolean", "enabled 必须是布尔值");
          need(!args.enabled || providerOf(target) !== "codex" || target.nativeCodex,
            "请先解绑旧会话，再从 Codex App 申请绑定");
          need(args.resume === undefined || (args.resume === true && args.enabled), "续接必须开启角色");
          const starting = args.enabled && (!target.enabled || args.resume);
          target.enabled = args.enabled;
          if (starting) {
            // Reopening a long-lived session needs fresh context even when the profile is unchanged.
            delete target.seenContextRevision;
            target.resumeWake = true;
            target.enabledAt = Date.now();
            for (const notice of s.notices)
              if (notice.roleId === target.id && !notice.readAt && /^(resume|patrol-resume):/.test(notice.key))
                notice.readAt = target.enabledAt;
            delete target.patrolEpisode;
            const recovery = target.sessionRecoveryPending && target.kind === "controller" && this.recovery(s, target);
            const recoveringProject = recovery && (recovery.tasks.length > 0 || recovery.rounds?.length > 0);
            const silent = !recoveringProject && !roleHasOpenResponsibility(target, s);
            this.notice(
              s,
              target.id,
              "resume:" + operationId,
              silent ? silentResumeText : resumeText,
              null, silent,
            );
          } else if (!target.enabled) {
            delete target.resumeWake;
            delete target.patrolStatus;
            for (const notice of s.notices)
              if (notice.roleId === target.id && !notice.readAt && notice.key.startsWith("patrol-resume:"))
                notice.readAt = Date.now();
          }
          result = { enabled: target.enabled };
          break;
        }
        case "saveTicket":
          try { return saveTicket(s, currentRole, args); }
          catch (error) {
            if (!error.violations) throw error;
            return { state: "invalid", verificationCode: error.verificationCode, violations: error.violations, warnings: error.warnings ?? [] };
          }
        case "planIntake":
          need(currentRole?.kind === "controller", "请在本项目已开启的 DSH 主控会话执行");
          try {
            result = planIntake(s, currentRole, args);
          } catch (error) {
            if (!error.violations) throw error;
            return { state: "invalid", verificationCode: error.verificationCode, violations: error.violations, warnings: error.warnings ?? [] };
          }
          for (const changed of result.digestChanged ?? []) {
            this.notice(
              s,
              currentRole.id,
              `plan-intake-digest:${args.requirementId}:${changed.key}:${changed.digest.slice(0, 8)}`,
              `计划票面已变更：${changed.key} (${changed.digest.slice(0, 8)})`,
              null,
              true,
            );
          }
          break;
        case "dispatchPlan":
          result = dispatchPlan(s, currentRole, args, executionPolicy(this.execution, currentRole?.projectId));
          for (const {taskId} of result.tasks) {
            const task=find(s.tasks,taskId);
            if (task.testMode && task.scopePolicy && task.ownedDirty?.length)
              grants().pinQueuedTests(this,s,task);
          }
          break;
        case "rearmWake": {
          const target = activeRole(s, args.roleId);
          need(!currentRole || isController(currentRole, target), "仅工作台或本项目主控可续接失效唤醒");
          const reason = text(args.reason, "续接依据");
          const now = Date.now();
          // Tool execution can precede the first heartbeat of the new DSH turn.
          if (currentRole?.id === target.id && isDshController(target) &&
              (source === "dsh-adapter" || turnInProgress(target.observation))) {
            target.pendingWakeRearm = { sessionId, operationId, reason, requestedAt: now };
            result = { state: "queued", roleId: target.id, executeAfter: "turn-end" };
            break;
          }
          const blocker = dispatchAvailability(target, now, true) ?? this.wakeBlockReason(s, target, now);
          if (blocker || target.pendingToolHealthCheck) {
            const code = blocker ?? "bridge-health-check";
            const block = this.updateDeliveryBlock(s, target, now);
            return { state: "blocked", roleId: target.id, blockedBy: [{ code, detail: deliveryLabels[block?.code ?? code] }],
              since: block?.since ?? null, waitedMs: block?.waitedMs ?? 0, blockedNoticeIds: block?.noticeIds ?? [],
              nextAction: { command: "inbox", args: {}, ownerRole: target.kind, ownerId: target.id },
              detail: "由原绑定会话读取 inbox。若原会话当前无法执行工具，普通消息将在回合结束后投递。停写应使用原票的 interveneTask。" };
          }
          const rearmed = this.rearmWake(s, target, now, reason);
          result = rearmed ? { state: "pending", ...rearmed } : { state: "no-failed-wake", roleId: target.id,
            nextAction: { command:"list",args:{} } };
          break;
        }
        case "redeliver": {
          const task = find(s.tasks, args.taskId);
          need(currentRole?.kind === "controller" && currentRole.projectId === task.projectId, "仅本项目主控可重试投递");
          if (task.deliveredAt && ["assigned","rework"].includes(task.state)) {
            result = this.resumeSilentTask(s, task, currentRole, args.reason ?? "member-silent：主控重投已送达但静默的原票");
            break;
          }
          const recipient = s.roles.find(role => role.id === (task.assignee ?? task.developerId));
          const queued = queuedInputRecovery(task, recipient, s.wakes.find(item => item.roleId === recipient?.id && activeWake(item)));
          if (queued) return queued;
          need(task.assignee && ["assigned", "rework"].includes(task.state) && !task.deliveredAt, `no-pending-delivery：当前 state=${task.state}，执行 inspect {"taskId":"${task.id}"}。 ${JSON.stringify(pendingInputStatus(recipient))}`);
          const wake = s.wakes.find(item => item.roleId === task.assignee && item.state === "pending" &&
            s.notices.some(notice => item.noticeIds.includes(notice.id) && notice.key === dispatchNotice(task)));
          if (wake?.diagnostic?.reason !== "retry-limit") return { state: "pending", taskId: task.id,
            blocker: wake?.diagnostic?.reason ?? (recipient && dispatchAvailability(recipient)) ?? "heartbeat-pending",
            ...pendingInputStatus(recipient, wake), nextAction: { command: "diagnoseTask", args: { taskId: task.id } },
            detail: `执行 diagnoseTask {"taskId":"${task.id}"} 核对原票。 ${JSON.stringify(pendingInputStatus(recipient, wake))}` };
          requeueWake(wake,Date.now(),'controller-retry');
          result = { state: "pending", taskId: task.id, wakeId: wake.id };
          break;
        }
        case "dropPendingInput": {
          const recipient = find(s.roles, args.roleId);
          need(currentRole?.kind === "controller" && currentRole.projectId === recipient.projectId, "仅本项目主控可取消排队输入");
          const status = pendingInputStatus(recipient);
          if (!recipient.enabled || !connected(recipient) || recipient.state !== "idle" || recipient.jobs !== 0 ||
              !recipient.canDropPendingInput || bridgeToolsBlocker(recipient) || !validQueueFingerprint(args.expectedQueueFingerprint) ||
              args.expectedQueueFingerprint !== recipient.pendingInputFingerprint || recipient.inputDrop) {
            return { state: "blocked", roleId: recipient.id, ...status, nextAction: { command: "list", args: {} },
              detail: `队列待对账。执行 list 核对当前绑定、空闲状态和队列。 ${JSON.stringify(status)}` };
          }
          const drop = { id: id(), sessionId: recipient.sessionId, fingerprint: args.expectedQueueFingerprint,
            count: recipient.pending, requestedIds: [...recipient.pendingInputIds], by: currentRole.id,
            reason: text(args.reason, "取消排队输入的依据"), at: Date.now(), operationId };
          const active = s.tasks.find(task => task.assignee === recipient.id && ["assigned", "rework"].includes(task.state) && !task.deliveredAt);
          if (active) drop.taskId = active.id;
          recipient.inputDrop = drop;
          this.store.event("input.drop-requested", { roleId: recipient.id, ...drop });
          result = { state: "pending", roleId: recipient.id, dropId: drop.id, ...pendingInputStatus(recipient),
            nextAction: { command: "list", args: {} } };
          break;
        }
        case "dispatch":
          result = dispatchReadOnlyTask(s, currentRole, args);
          break;
        case "unblock": {
          const task = find(s.tasks, args.taskId);
          need(isController(currentRole, task), "仅本项目主控可 unblock");
          const reason = text(args.reason, "恢复原因");
          const recipient = s.roles.find(role => role.id === (task.assignee ?? task.developerId));
          const queued = queuedInputRecovery(task, recipient, s.wakes.find(item => item.roleId === recipient?.id && activeWake(item)));
          if (args.drainQueuedInput === true) {
            if (queued?.nextAction?.command !== "unblock" || queued.nextAction.args.expectedQueueFingerprint !== args.expectedQueueFingerprint) {
              return queued ? { ...queued, detail: "队列或会话状态已变，请按当前回执重新核对" } :
                { state: "blocked", taskId: task.id, blocker: "queue-changed", ...pendingInputStatus(recipient),
                  hint: "重新读取原票投递状态，当前队列无需授权或会话状态已变化" };
            }
            recipient.queuedInputApproval = { sessionId: recipient.sessionId, fingerprint: recipient.pendingInputFingerprint };
            this.store.event("task.queue-drain-authorized", { taskId: task.id, roleId: recipient.id, by: currentRole.id,
              pendingInputCount: recipient.pending, fingerprint: recipient.pendingInputFingerprint, reason });
            result = { state: "pending", taskId: task.id, ...pendingInputStatus(recipient), recovery: "drain-queued-input" };
            break;
          }
          if (queued) return queued;
          const diagnosis = this.diagnoseTask(s, task);
          const recovery = this.recoveryPlan(s, task, diagnosis, currentRole, reason);
          if (diagnosis.classification === "session-waiting")
            return { state: "waiting", taskId: task.id, chosen: null, waitingFor: diagnosis.waitingFor,
              remainingBlockers: recovery.remainingBlockers, nextAction: diagnosis.nextAction };
          if (!recovery.executable) return { state: "blocked", taskId: task.id, chosen: recovery.candidate,
            remainingBlockers: recovery.remainingBlockers, nextAction: diagnosis.classification === "session-recovery-needed" ? null :
              recovery.candidate ?? diagnosis.nextAction ??
              diagnosis.reference?.returnToOwner ?? diagnosis.actionRequired ?? { command: "inspect", args: { taskId: task.id } } };
          const chosen = recovery.candidate;
          if (recovery.requiresConfirmation) return { state: "confirmation-required", taskId: task.id, chosen,
            nextAction: chosen, remainingBlockers: [chosen.command === "supersede" ? "请主控核对承接票与剩余范围并明确执行替代" : "请主控核对实际提交归属并明确执行所列命令"] };
          result = this.runRecovery(s, currentRole, chosen);
          this.store.event("task.unblocked", { taskId: task.id, command: chosen.command, by: currentRole.id, reason });
          const current = this.diagnoseTask(s, task);
          const after = this.recoveryPlan(s, task, current, currentRole);
          return { state: "applied", taskId: task.id, taskState: task.state, waitReason: task.waitReason ?? null, chosen, result,
            nextAction: current.nextAction ?? after.candidate,
            remainingBlockers: after.requiresConfirmation && after.executable ? ["待主控确认提交归属"] :
              after.candidate || ["contract-invalid", "baseline-drift-blocked", "scope-conflict"].includes(current.classification)
                ? after.remainingBlockers : [] };
        }
        case "resumeTask": {
          const task = find(s.tasks, args.taskId);
          result = this.resumeSilentTask(s, task, currentRole, text(args.reason, "恢复原因"));
          break;
        }
        case "supersede": {
          const task = find(s.tasks, args.taskId);
          need(currentRole?.kind === "controller" && currentRole.projectId === task.projectId, "仅本项目主控可替代原票");
          const successor = find(s.tasks, args.supersededBy);
          const git = this.scopeReleaseGit(s, task);
          const audit = { reason: text(args.reason, "替代原因"), by: currentRole.id, at: Date.now(), head: git.head };
          result = supersedeStoppedTask(s, task, successor, git, audit, args.confirmUncoveredWrites);
          this.recordContract(s, task, false);
          Object.assign(result,releaseHandoff(s,task,git));
          this.retire(s, task.id);
          if (task.supersession.stopProof) this.store.event("supersede-task", { taskId: task.id, supersededBy: successor.id,
            ...audit, stopProof: task.supersession.stopProof });
          this.notice(s, task.developerId, "superseded:" + task.id, "原票已被替代，停止原票工作并保留证据：" + task.title, task.id);
          break;
        }
        case 'abandonTask': {
          const task=find(s.tasks,args.taskId);
          need(currentRole?.kind==='controller'&&currentRole.projectId===task.projectId,'仅本项目主控可终止原票');
          const git=this.scopeReleaseGit(s,task);
          const audit={reason:text(args.reason,'终止原因'),by:currentRole.id,at:Date.now(),head:git.head};
          result=abandonStoppedTask(s,task,git,audit);
          this.recordContract(s, task, false);
          Object.assign(result,releaseHandoff(s,task,git));
          this.retire(s,task.id);this.store.event('abandon-task',{taskId:task.id,...task.abandonment});
          break;
        }
        case "recordSourceAppend": {
          const task = find(s.tasks, args.taskId);
          need(isController(currentRole, task), "仅本项目主控可登记规划追加");
          const file = scopePaths([args.file])[0];
          verify(task.sources?.tickets?.file !== file, "contract-invalid", "冻结票面不可追加记录，请更新 spec 或 planned attempts");
          const root = find(s.projects, task.projectId).root;
          const note = planningSourceNotes(root, task, s.plans.find(item => item.id === task.planId))
            .find(note => note.file === file && note.kind === "source-appended");
          verify(note?.toDigest, "contract-invalid", "只可登记能证明保留冻结原文的行边界追加");
          const receipt = { file, fromDigest: note.fromDigest, toDigest: note.toDigest,
            summary: text(args.summary, "追加内容"), at: Date.now(), by: currentRole.id };
          (task.sourceAppends ??= []).push(receipt);
          this.store.event("source.appended", { taskId: task.id, ...receipt });
          result = { state: "stored", taskId: task.id, ...receipt };
          break;
        }
        case 'confirmCommit': {
          const task=find(s.tasks,args.taskId);lead(task.projectId);
          need(currentRole?.kind==='controller','仅本项目主控可确认提交');
          result=this.confirmCommit(s,task,args,currentRole,operationId);
          break;
        }
        case "releaseSchedule": {
          result = this.releaseSchedule(s, currentRole, args);
          break;
        }
        case "proposeOwnedDirty": {
          const task = find(s.tasks, args.taskId);
          need(currentRole?.id === task.developerId && !releasedTaskScope(task) &&
            ["assigned", "rework", "queued", "paused"].includes(task.state), "仅本票责任开发者可提报写集归属");
          const files = list(args.files, "归属文件", 100);
          need(files.length, "须提供至少一个写集文件");
          const hashes = Object.create(null);
          for (const item of files) {
            const [file] = scopePaths([item?.file]);
            need(coversPath(task.writes, file) && !Object.hasOwn(hashes, file), "文件超出冻结写集或重复：" + file);
            need(typeof item.sha256 === "string" && /^[a-f0-9]{64}$/.test(item.sha256), "须填写小写 SHA-256：" + file);
            hashes[file] = item.sha256;
          }
          this.verifyOwnedDirty(s, task, hashes);
          const proposal = { files: hashes, state: "pending", by: currentRole.id, at: Date.now(),
            ...(args.reason !== undefined && { reason: text(args.reason, "归属提报说明") }) };
          task.ownedDirtyProposal = proposal;
          this.notice(s, controller(s, task.projectId).id, "schedule:owned-dirty:" + id(),
            "责任成员提报写集归属，须核对 SHA-256 后确认或拒绝：" + task.title, task.id);
          result = { state: "pending", taskId: task.id, proposal };
          break;
        }
        case "insertSchedule": {
          const task = find(s.tasks, args.taskId);
          need(currentRole?.kind === "controller" && currentRole.projectId === task.projectId, "仅本项目主控可调整前置");
          need(task.state === "queued" && !releasedTaskScope(task), "insertSchedule 仅允许未释放的 queued 票");
          need(Object.keys(args).every(key => ["taskId", "after", "reason"].includes(key)), "insertSchedule 只调整前置依赖");
          const next = prepareDependencyEdit(s, task, args.after);
          const previous = { dependencies: task.dependencies, stages: task.dependencyStages, writes: [...task.writes] };
          const reason = text(args.reason, "调整原因");
          retainDependencyReceipts(task, next);
          Object.assign(task, next, { scheduleVersion: (task.scheduleVersion ?? 0) + 1 });
          (task.scheduleHistory ??= []).push({ previous, reason, by: currentRole.id, at: Date.now() });
          result = { state: "stored", taskId: task.id, ...next, scheduleVersion: task.scheduleVersion };
          break;
        }
        case "interveneTask":
        case "ackTaskIntervention":
        case "resolveTaskIntervention": {
          const task = find(s.tasks, args.taskId);
          result = this.taskIntervention(s, task, currentRole, command, args);
          break;
        }
        case "suspendReads":
          result = suspendReads(this, s, currentRole, args);
          break;
        case "yieldForSchedule": {
          const task = find(s.tasks, args.taskId);
          if (currentRole && currentRole.id === task.assignee && task.state === "paused")
            return { state: "paused", taskId: task.id, noop: true };
          need(currentRole?.id === task.assignee && ["assigned", "rework"].includes(task.state), "只有已停写的责任成员可以交回调度");
          const request = activeTaskIntervention(task);
          if (request?.mode === "stop") {
            result = this.taskIntervention(s, task, currentRole, "ackTaskIntervention", { ...args, requestId: request.id });
            break;
          }
          need(!s.checkJobs.some((job) => jobIncludes(job, task.id) && activeCheck(job)), "先等待或对账后台检查，再交回调度");
          if (task.testMode && task.scopePolicy && task.developerChecksPending && args.registrationWrites !== undefined) {
            const writes = scopePaths(args.registrationWrites);
            need(writes.length && writes.length<=20 && writes.every(file=>Object.hasOwn(task.baseline?.confirmedForeignDirty ?? {},file)),
              "仅可提报本票已确认的票外文件，由主控重新核对");
            task.registrationRequest = {writes,revision:task.revision,scheduleVersion:task.scheduleVersion ?? 0};
          }
          task.state = "paused";
          task.waitReason = text(args.reason, "现场冲突或调度原因");
          this.pauseNotice(s,task,"schedule:"+id(),"待调整调度："+task.title);
          const remedy = writeExpansionRemedy(find(s.projects, task.projectId).root, task);
          result = { state: "paused", taskId: task.id, reason: task.waitReason, ...remedy,
            ...(task.testMode && {controllerNotified:true, instruction:"已通知主控。调度问题无需再发 question，等原票回投。"}) };
          break;
        }
        case "rebindCommittedWork": {
          const task = find(s.tasks, args.taskId);
          lead(task.projectId);
          need(currentRole?.kind === "controller", "仅本项目主控可确认提交归属");
          verify(!releasedTaskScope(task),'contract-invalid',releasedConfirmationMessage);
          const returningDelivery = args.expectedDeliveryReportId !== undefined;
          const reportId = rebindDeliveryReport(task);
          const canRebind = returningDelivery ? reportId && reportId === args.expectedDeliveryReportId :
            ["paused", "queued"].includes(task.state) && !task.candidate;
          if (!canRebind) throw Object.assign(
            Error(`当前状态 ${task.state} 或交付版本与本次重绑不匹配。请执行 diagnoseTask 并使用当前 nextAction。`),
            { verificationCode: "contract-invalid", nextAction: { command: "diagnoseTask", args: { taskId: task.id } } });
          const reason = text(args.reason, "主控确认提交归属的理由");
          need(reason !== "填写核对提交差异和归属的实际依据", "请填写主控核对提交差异和归属的实际依据");
          const root = find(s.projects, task.projectId).root;
          const git = this.ownershipGit(s, task);
          const drift = baselineDrift(root, task, git, [...task.writes, ...readsFor(task)]);
          const plan = s.plans.find((item) => item.id === task.planId);
          const sourceNotes = planningSourceNotes(root, task, plan);
          assertFrozenTicket(root, task, git, plan);
          const records = recordedBaselineChanges(root, task, plan, git, drift);
          const scope = this.committedRebindScope(s, task, root, git, drift, records,
            { allowDirtyWrites: true, allowPromotedReads: true, allowReadDrift: true, allowDisjoint: true });
          const { paths: overlap, checkInputDrift, readDrift, unchangedSources, pruned, dirtyWrites, promotedReads } = scope;
          verify(exactConfirmations(args.confirmReadDrift, readDrift), "contract-invalid",
            "confirmReadDrift 必须逐项对应已核实的别票只读文件及其 SHA-256；请重新用 diagnoseTask 核对");
          const dirtyWritePaths = Object.keys(dirtyWrites);
          if (dirtyWritePaths.length && args.confirmOwnedDirty === undefined)
            verify(false, "contract-invalid", "冻结路径工作树仍有残留：" + summarizePaths(dirtyWritePaths) + "；请用 diagnoseTask 核对原票并在确认归属后传入 confirmOwnedDirty");
          verify(exactConfirmations(args.confirmOwnedDirty, dirtyWrites), "contract-invalid",
            dirtyWritePaths.length
              ? '请按 diagnoseTask 精确确认写集内工作树改动；confirmOwnedDirty 必须是对象 {"写集相对路径":"<sha256>"}，文件变化须重新 diagnoseTask。'
              : "工作树写集干净，未要求确认时请省略 confirmOwnedDirty。");
          if (promotedReads.length && args.confirmReadPromotion === undefined)
            verify(false, "contract-invalid", "写集包含准入时列为只读输入后扩入的路径：" + summarizePaths(promotedReads) + "；请用 diagnoseTask 核对原票并在确认归属后传入 confirmReadPromotion");
          if (promotedReads.length || args.confirmReadPromotion !== undefined)
            verify(
              Array.isArray(args.confirmReadPromotion) &&
              JSON.stringify(scopePaths(args.confirmReadPromotion)) === JSON.stringify(scopePaths(promotedReads)),
              "contract-invalid",
              promotedReads.length
                ? "confirmReadPromotion 必须精确对应诊断的读转写扩围路径；请重新用 diagnoseTask 核对"
                : "没有需要确认的读转写扩围路径，请省略 confirmReadPromotion");
          const expectedRecords = Object.fromEntries(records.map(({ file, toDigest }) => [file, toDigest]));
          verify(exactConfirmations(args.confirmRecordedBaseline, expectedRecords), "contract-invalid",
            '请按 diagnoseTask 确认已入库规划记录；confirmRecordedBaseline 必须是对象 {"规划相对路径":"<sha256>"}，不是布尔值；从 diagnoseTask.nextAction.args 复制实际路径与指纹，未要求确认时省略该字段。');
          assertCommitReference(args.expectedHead, drift.to, "expectedHead");
          assertCommitReference(args.expectedBase, drift.from, "expectedBase");
          verify(
            JSON.stringify(scopePaths(args.confirmPaths)) === JSON.stringify(scopePaths(overlap)),
            "contract-invalid", "基线或重叠文件与确认不一致；请重新用 diagnoseTask 核对");
          const previous = { writes: [...task.writes], ownedDirty: [...(task.ownedDirty ?? [])], baseline: structuredClone(task.baseline) };
          const nextOwnedDirty = scopePaths([...(task.ownedDirty ?? []), ...dirtyWritePaths]);
          const redInvalidations = rebindRedChecks(s, task, root, git, scope);
          const replay = committedRedReplay(s, task, root, git, scope, redInvalidations);
          if (replay?.blocked) verify(false, "contract-invalid", "隔离取红暂不能证明归属：" + replay.blocked + "。沿原票核对交付及范围，保留共享工作树。");
          verify(!returningDelivery || Object.keys(readDrift).length || replay, "contract-invalid",
            "一步重绑需要已核实的别票交付与文件变动，请重新用 diagnoseTask 核对");
          const rerunRed = redInvalidations.map(item => item.checkId);
          const redBaseline = task.redBaseline ?? { head: task.baseline.sourcesHead ?? task.baseline.head, sources: task.baseline.sources, sourceFiles: task.baseline.sourceFiles };
          const needsNewRedHead = redInvalidations.some(({ invalidatedBy, paths }) =>
            invalidatedBy !== "read-drift" || paths.some(file => !Object.hasOwn(readDrift, file)));
          const committedRed = !replay && needsNewRedHead && implementationSnapshotAtCommit(root, task, git.head);
          const redBaselineRebound = Boolean(committedRed && committedRed.sources === redBaseline.sources);
          const deliveryBase = task.baseline.deliveryBase ?? task.baseline.head;
          const baseline = { ...scopeBaseline(root, { ...task, ownedDirty: nextOwnedDirty }, this.foreignWrites(s, task), git), deliveryBase };
          const readImpact = returningDelivery && Object.keys(readDrift).length ? assessDeliveredReads(s, task, root, drift.from, readDrift) : undefined;
          const current = this.ownershipGit(s, task);
          verify(current.head === git.head && current.branch === git.branch && current.index === git.index &&
            JSON.stringify(current.dirty) === JSON.stringify(git.dirty), "contract-invalid", "核对期间 Git 状态已变化，请重新运行 diagnoseTask");
          for (const [file, digest] of Object.entries(dirtyWrites))
            verify(worktreeDirtyDigest(root, file) === digest, "contract-invalid", "核对期间写集文件内容已变化，请重新运行 diagnoseTask：" + file);
          for (const [file, digest] of Object.entries(readDrift))
            verify(fileSha256(root, file) === digest, "contract-invalid", "核对期间只读输入已变化，请重新运行 diagnoseTask：" + file);
          for (const [file, digest] of unchangedSources)
            verify(fingerprint(root, [file], [], undefined, { eol: "raw" }) === digest, "contract-invalid",
              "核对期间准入时的规划文件已变化，请重新运行 diagnoseTask：" + file);
          assertFrozenTicket(root, task, current, plan);
          verify(JSON.stringify(recordedBaselineChanges(root, task, plan, current, drift)) === JSON.stringify(records),
            "contract-invalid", "核对期间规划来源已变化，请重新运行 diagnoseTask");
          this.retireMissingOutside(task, current);
          for (const { jobId, ...proof } of readImpact?.equivalents ?? []) find(s.checkJobs, jobId).confirmedReadInput = proof;
          task.baseline = baseline;
          rebindSharedInputs(task, checkInputDrift);
          task.ownedDirty = nextOwnedDirty;
          delete task.preflightFailure;
          this.auditOutsidePrune(task, drift, pruned);
          this.recordContract(s, task, false);
          delete task.pausedFrom;
          task.candidate = null;
          task.controllerEvidence = null;
          task.reportedAt = null;
          task.resumeState = "rework";
          task.state = "queued";
          task.redBaseline = replay ? { ...redBaseline, replay } : redBaselineRebound ?
            { head: git.head, writes: [...task.writes], ...committedRed, ...(redBaseline.isolated && { isolated: true }) } : redBaseline;
          const invalidatedChecks = [];
          if (returningDelivery) {
            task.assignee = task.developerId;
            task.reviewDeliveredAt = null;
            task.trialInstructions = null;
            task.reworkReason = reason;
          }
          if (returningDelivery || rerunRed.length) task.revision++;
          for (const { checkId, invalidatedBy, paths } of redInvalidations) {
            invalidatedChecks.push(...invalidateCheckReceipts(s, task, [checkId], "提交改变取红输入：" + summarizePaths(paths), invalidatedBy));
          }
          const preservedChecks = [], rerunChecks = [];
          for (const check of task.verification.checks) {
            if (!returningDelivery && !checkInputDrift.length && !rerunRed.includes(check.id)) {
              const retained = check.stage === "red" && task.deliveredManifest && deliveryCheck(s, task, check);
              if (retained) preservedChecks.push(retained.id);
              continue;
            }
            const inputChanged = checkInputDrift.some(item => item.checkIds.includes(check.id));
            const job = !inputChanged && !rerunRed.includes(check.id) && deliveryCheck(s, task, check);
            if (job) preservedChecks.push(job.id);
            else rerunChecks.push(check.id);
          }
          invalidatedChecks.push(...invalidateCheckReceipts(s, task,
            task.verification.checks.filter(check => check.stage !== "red" && rerunChecks.includes(check.id)).map(check => check.id),
            "重绑定后检查的输入或回执已改变"));
          task.retainedWrites = [];
          task.waitReason = null;
          task.deliveredAt = null;
          task.scheduleVersion = (task.scheduleVersion ?? 0) + 1;
          const rebind = { from: drift.from, to: drift.to, overlap, reason, at: Date.now(), by: currentRole.id,
            redBaselineRebound, redBaselineHead: task.redBaseline.head,
            ...(replay && { redReplay: redReplayReceipt(replay) }),
            rerunRed, rerunChecks, preservedChecks, ...(rerunRed.length && { invalidatedBy: redInvalidations[0].invalidatedBy, redInvalidations }),
            ...(invalidatedChecks.length && { invalidatedChecks }),
            ...(returningDelivery && { returnedReportId: args.expectedDeliveryReportId }),
            redBaselineReason: !rerunRed.length ? "仅基线前移，原红证据仍按原取证版本核验" :
              replay ? "在包含别票改动的隔离副本中仅撤去本票实现，运行当前冻结红检查" :
              redBaselineRebound ? "当前提交与原取红实现等价，红基线已重绑" : "按原取红实现和当前失败用例重新取证",
            ...(dirtyWritePaths.length && { confirmedOwnedDirty: dirtyWritePaths }),
            ...(promotedReads.length && { confirmedReadPromotion: promotedReads }),
            ...(Object.keys(readDrift).length && { confirmedReadDrift: { ...readDrift } }),
            ...(unchangedSources.size && { unchangedPlanningSources: Object.fromEntries(unchangedSources) }),
            ...(checkInputDrift.length && { checkInputDrift }),
            ...(sourceNotes.length && { sourceNotes }),
            ...(records.length && { recordedBaseline: records }),
            ...(rerunRed.length && {
              nextAction: { command: "check", args: { taskId: task.id, checkId: rerunRed[0] },
                message: replay ? "直接运行原票红检查。LingFlow 在临时副本保留别票改动并反演本票实现。" :
                  "按原票取红基线及冻结用例补验。先核对隔离取红配方，保留共享工作树和提交。" } }) };
          (task.scheduleHistory ??= []).push({ previous, reason, by: currentRole.id, at: rebind.at, rebind });
          this.retire(s, task.id);
          result = { state: "applied", taskId: task.id, rebind, rerunRed, rerunChecks, preservedChecks,
            ...(rerunRed.length && { invalidatedBy: rebind.invalidatedBy }), ...(invalidatedChecks.length && { invalidatedChecks }), operationId,
            scannedFiles: git.ownershipMetrics?.scannedFiles ?? 0, ownership: git.ownershipMetrics,
            summary: { from: rebind.from, to: rebind.to, confirmedPaths: overlap, scheduleVersion: task.scheduleVersion } };
          break;
        }
        case "confirmForeignDirty":
        case "registerScope":
        case "reviseSchedule": {
          const task = find(s.tasks, args.taskId);
          let automaticGrant, registration;
          if (command === "registerScope") {
            let request;
            try { request = grants().prepareScopeGrant(this,s,currentRole,args); }
            catch (error) {
              if (task.testMode && task.developerChecksPending && currentRole?.id === task.developerId &&
                  error.scopeOwnership) this.explainRegistrationFailure(s,task,error,args.writes);
              throw error;
            }
            if (request.result) {
              result = request.result;
              break;
            }
            // Only a validated additive change enters the existing evidence-preserving path.
            automaticGrant = request.grant;
            args = request.args;
          } else need(currentRole?.kind === "controller" && currentRole.projectId === task.projectId, "仅本项目 DSH 主控可调整调度");
          if (command === "reviseSchedule" && args.recoverRegistration !== undefined) {
            need(task.testMode && task.scopePolicy && task.developerChecksPending && task.state === "paused",
              "仅已停写的测试票可在首次登记前合并恢复");
            assertStoppedTask(s,task);
            const diagnosis = this.diagnoseTask(s,task);
            registration = {digest:args.recoverRegistration,review:diagnosis.registrationReview};
            args = registrationRecovery().recoverySchedule(task,args,diagnosis);
          }
          if (command === "reviseSchedule" && args.reviseLeadCheck !== undefined) {
            result = this.reviseLeadCheck(s, task, args, currentRole);
            break;
          }
          if (command === "confirmForeignDirty" || ["confirmForeignDirty", "confirmByOwnership", "byTask"].some(field => args[field] !== undefined)) {
            need(Object.keys(args).every(key => ["taskId", "reason", "confirmForeignDirty", "confirmByOwnership", "byTask", "expectedHead"].includes(key)),
              "确认票外归属须单独执行");
            result = this.confirmForeignDirty(s, task, args, currentRole);
            break;
          }
          if (args.realignRedBaseline === true) {
            result = this.realignRedBaseline(s, task, args, currentRole);
            break;
          }
          if (Object.hasOwn(args, "verification")) {
            return { error: "unsupported", path: "args.verification", taskId: task.id,
              message: "reviseSchedule.verification 不支持直接替换检查。停写后由主控授权，再由责任开发 registerChecks {replace:true}",
              nextAction: { command: "reviseSchedule", args: { taskId: task.id, allowCheckRevision: true, reason: args.reason } } };
          }
          if (args.refreshSourceDigest === true) {
            result = this.refreshTicketSource(s, task, args, currentRole);
            break;
          }
          if (args.allowCheckRevision === true) {
            need(Object.keys(args).every(key => ["taskId", "reason", "allowCheckRevision", "preparationJobId"].includes(key)),
              "授权修订检查须单独执行");
            need(task.verification && task.baseline && task.state === "paused" && !task.candidate && task.assignee === task.developerId,
              "仅可授权已准入、停写且责任未转移的原票。先用 diagnoseTask 核对原票阶段");
            assertStoppedTask(s, task);
            const reason = text(args.reason, "修订检查的授权依据");
            const approval = { id: id(), reason, by: currentRole.id, at: Date.now(), scheduleVersion: task.scheduleVersion ?? 0 };
            const registration = { taskId: task.id, replace: true };
            let nextAction = { command: "registerChecks", args: registration, ownerRole: "developer",
              ownerId: task.developerId, requiredParameters: ["reason", "checks"] };
            if (args.preparationJobId !== undefined) {
              const job = s.checkJobs.find(item => item.id === args.preparationJobId);
              const proposal = verify(preparationRevision(s, task, job), "contract-invalid",
                "该构建超时记录已变化或缺少同配方历史。执行 diagnoseTask 核对原票");
              approval.preparationJobId = job.id;
              nextAction = proposal.registration;
            }
            for (const notice of s.notices)
              if (notice.taskId === task.id && isCheckRevisionNotice(notice)) notice.readAt ??= approval.at;
            task.checkRevisionApproval = approval;
            const notice = this.notice(s, task.developerId, `check-revision-requested:${task.id}:${approval.id}`,
              `版本 ${approval.scheduleVersion} 已授权。请在 paused 状态执行 registerChecks ${JSON.stringify(registration)}，补齐 reason 和全套开发 checks。` +
                (approval.preparationJobId ? "先用 diagnoseTask 核对批准的预算参数。" : "") +
                "登记前不要执行 resumeTask，该命令会撤销授权。主控修订依据：" + reason, task.id);
            this.store.event("checks.revision-approved", { taskId: task.id, ...approval, noticeId: notice.id });
            result = { state: "stored", taskId: task.id, checkRevisionApproval: approval, noticeId: notice.id, nextAction };
            break;
          }
          need(args.redBaselineHead === undefined || args.refreshBaseline === true && args.expectedHead !== undefined,
            "显式确认取红 HEAD 须同时填写 refreshBaseline:true 和 expectedHead");
          if (args.pruneOutside === true && args.refreshBaseline !== true || task.state === "trial" && args.refreshBaseline === true &&
              task.baseline?.fingerprintEol === fingerprintEol) {
            need(Object.keys(args).every(key => ["taskId", "reason", "pruneOutside", "expectedHead", "refreshBaseline"].includes(key)),
              "单独清理票外指纹时只接受清理和 Git 快照参数");
            need(task.baseline && !releasedTaskScope(task),
              "仅可清理仍持有冻结基线的原票");
            text(args.reason, "清理原因");
            const git = this.ownershipGit(s, task);
            if (args.expectedHead !== undefined) assertCommitReference(args.expectedHead, git.head, "expectedHead");
            const prunedOutside = this.pruneOutside(s, task, git);
            result = { state: "stored", taskId: task.id, prunedOutside,
              ...(!prunedOutside.length && { pruneOutsideReason: !task.baseline.other.length
                ? "票外基线为空，没有可证明可清理的记录。冻结票面入库请用 diagnoseTask 核对。"
                : task.baseline.other.every(([file]) => overlaps([file], git.protectedPaths))
                  ? "现有记录均属于冻结来源、写集或检查输入，票外清理不会移除这些记录。"
                  : "没有可证明已收口、可从票外基线移除的文件" }) };
            break;
          }
          if (task.state === "trial" && args.refreshBaseline === true) {
            need(Object.keys(args).every(key => ["taskId", "reason", "refreshBaseline", "expectedHead", "pruneOutside"].includes(key)),
              "试用票口径续接只接受口径续接和清理参数");
            result = this.realignTrialFingerprint(s, task, args, currentRole);
            break;
          }
          if (["trial", "ready"].includes(task.state)) {
            result = this.reviseDeliveredSchedule(s, task, args, currentRole);
            break;
          }
          if (task.admittedAt && task.baseline?.fingerprintEol === fingerprintEol && !task.pausedFrom &&
              !task.redBaselinePending && task.verification && implementationScopeMatches(task, task.redBaseline ?? task.baseline) &&
              ["queued", "paused"].includes(task.state) && !releasedTaskScope(task) && args.refreshBaseline === true &&
              Object.keys(args).every(key => ["taskId", "reason", "refreshBaseline", "expectedHead"].includes(key))) {
            const root = find(s.projects, task.projectId).root;
            const git = this.ownershipGit(s, task);
            if (args.expectedHead !== undefined) assertCommitReference(args.expectedHead, git.head, "expectedHead");
            const scope = assertScope(root, task, this.foreignWrites(s, task), git, [], s.plans.find(plan => plan.id === task.planId));
            const drift = scope.drift;
            const plan = s.plans.find(item => item.id === task.planId);
            if (drift && drift.from !== drift.to && !recordedBaselineChanges(root, task, plan, git, drift).length) {
              const reason = text(args.reason, "调整原因");
              verify(this.advanceScope(s, task, scope, { by: currentRole.id, reason }), "contract-invalid",
                "票外旧脏文件仍有工作区版本，已保留原基线，请确认其归属");
              task.scheduleVersion = (task.scheduleVersion ?? 0) + 1;
              task.state = "queued";
              task.waitReason = null;
              task.deliveredAt = null;
              delete task.preflightFailure;
              this.retire(s, task.id);
              result = { state: "stored", taskId: task.id, scheduleVersion: task.scheduleVersion,
                rebind: { from: drift.from, to: drift.to, committedBetween: drift.committedBetween }, redBaselineReused: true };
              break;
            }
          }
          if (!task.readOnly && Array.isArray(args.writes) && args.writes.length === 0) {
            if (["assigned", "rework"].includes(task.state))
              need(false, recoveryHint(s, task) + " 活动票不可用空 writes 调整；符合静默条件时用 releaseSchedule。");
            need(Object.keys(args).every(key => ["taskId", "reason", "writes"].includes(key)), "释放范围请单独传 taskId、writes:[]、reason；其他调度调整另行核对。");
            result = this.releaseSchedule(s, currentRole, args);
            break;
          }
          const silentOwner = this.silentScheduleOwner(s, task, "reviseSchedule");
          need(!releasedTaskScope(task), "原票已释放或被替代，不再准入；剩余工作请登记后继票。");
          const root = find(s.projects, task.projectId).root;
          const reason = text(args.reason, "调整原因");
          const nextReads = args.reads === undefined ? task.reads : scopePaths(args.reads);
          const keepPaused = task.state === "paused" && task.baseline && task.verification && !task.pausedFrom &&
            !task.candidate && args.reads !== undefined && Object.keys(args).every(key => ["taskId", "reason", "reads"].includes(key));
          if (keepPaused) assertStoppedTask(s, task);
          const nextContextReads = args.contextReads === undefined ? task.contextReads ?? [] : scopePaths(args.contextReads);
          const nextWrites = args.writes === undefined ? task.writes : scopePaths(args.writes);
          const addedWrites = nextWrites.filter(file => !task.writes.includes(file));
          const wideningScopeOnly = addedWrites.length > 0 && task.writes.every(file => nextWrites.includes(file)) &&
            Object.keys(args).every(key => ["taskId", "reason", "writes", "ownedDirty", "confirmOwnedDirty"].includes(key));
          const pureWiden = wideningScopeOnly && args.ownedDirty === undefined && args.confirmOwnedDirty === undefined;
          const grantGit = wideningScopeOnly && task.baseline && task.verification ?
            this.ownershipGit(s, { ...task, writes: nextWrites }) : null;
          if (grantGit) assertFrozenTicket(root, task, grantGit, s.plans.find(plan => plan.id === task.planId));
          if (grantGit && grantGit.head !== task.baseline.head) {
            const drift = baselineDrift(root, task, grantGit, [...task.writes, ...readsFor(task)]);
            if (drift && drift.from !== drift.to && (drift.blockingCondition ||
                recordedBaselineChanges(root, task, s.plans.find(plan => plan.id === task.planId), grantGit, drift).length)) {
              const diagnosis = this.diagnoseTask(s, task);
              result = { state: "rebind-required", taskId: task.id, reason: diagnosis.reason,
                nextAction: diagnosis.nextAction ?? { command: "diagnoseTask", args: { taskId: task.id } },
                ...(diagnosis.afterStop && { afterStop: diagnosis.afterStop }), retry: { command: "reviseSchedule", args } };
              break;
            }
          }
          const member = s.roles.find(role => role.id === task.assignee);
          // Additive authorization retains all current paths and never transfers
          // peer ownership. New paths still need clean Git scope and proof.
          const widening = pureWiden && !task.readOnly && task.verification && task.baseline && !task.candidate && !task.pausedFrom &&
            ["assigned", "rework"].includes(task.state) && member?.id === task.developerId &&
            ((member?.state === "running" && connected(member)) || ownerStatus(s, task).silent);
          const recovered = widening ? null : silentOwner;
          need(!automaticGrant || widening, "自动扩写要求活动责任开发，其他情况请主控处理");
          if (recovered) need((args.after !== undefined || args.reads !== undefined) &&
            Object.keys(args).every(key => ["taskId", "reason", "after", "reads"].includes(key)),
            recoveryHint(s, task) + " 静默恢复调整 after 或 reads 时不得改写集；纯扩写集请单独执行。");
          need(widening || recovered || ["queued", "paused"].includes(task.state),
            recoveryHint(s, task) + "。成员运行时仅允许经核对的纯增写集。");
          if (widening) {
            const active = s.checkJobs.find(job => jobIncludes(job, task.id) && activeCheck(job));
            if (active || member.jobs !== 0) throw Object.assign(Error("先收口已运行或待对账的检查和宿主作业，再扩写集"), {
              verificationCode: "contract-invalid", nextAction: active ? { command: "checkStatus", args: { jobId: active.id } } :
                { command: "list", args: {}, ownerId: member.id }, retry: { command: "reviseSchedule", args } });
            const target = { ...task, writes: nextWrites };
            const peer = s.tasks.find(item => item.id !== task.id && activeScope(item) && this.scopeConflict(s, target, item));
            need(!peer, "新增写集与在飞责任冲突：" + (peer?.ticketKey ?? peer?.id ?? ""));
            const sources = Object.values(task.sources ?? {}).map(source => source.file);
            need(!overlaps(addedWrites, sources), "新增写集不能覆盖冻结的规划文件");
          }
          let nextOwnedDirty = args.ownedDirty === undefined ? task.ownedDirty ?? [] : scopePaths(args.ownedDirty);
          need(args.rejectOwnedDirty === undefined || typeof args.rejectOwnedDirty === "boolean", "rejectOwnedDirty 须为布尔值");
          const disposition = args.confirmOwnedDirty !== undefined ? "confirmed" : args.rejectOwnedDirty === true ? "rejected" : null;
          if (disposition) {
            const proposal = task.ownedDirtyProposal;
            need(proposal?.state === "pending", "没有待核对的写集归属提报");
            need(!(args.confirmOwnedDirty !== undefined && args.rejectOwnedDirty === true), "不得同时确认与拒绝归属提报");
            if (disposition === "confirmed") {
              verify(exactConfirmations(args.confirmOwnedDirty, proposal.files), "contract-invalid", "须精确确认成员提报的路径和 SHA-256");
              this.verifyOwnedDirty(s, task, proposal.files);
              nextOwnedDirty = scopePaths([...nextOwnedDirty, ...Object.keys(proposal.files)]);
            }
            Object.assign(proposal, { state: disposition, reviewedBy: currentRole.id, reviewedAt: Date.now(), reviewReason: reason });
          }
          need(task.readOnly ? !nextWrites.length : nextWrites.length, "调整后仍须保留正确的写入范围");
          need(nextOwnedDirty.every((file) => coversPath(nextWrites, file)), "已有改动授权必须在调整后的写入范围内");
          const nextResources = args.resources === undefined ? task.resources : [...new Set(list(args.resources, "共享资源").map((r) => text(r, "资源").toLowerCase()))];
          const previous = { reads: task.reads, contextReads: task.contextReads ?? [], writes: [...task.writes], resources: task.resources, dependencies: task.dependencies, stages: task.dependencyStages, ownedDirty: task.ownedDirty };
          const next = args.after === undefined ? { dependencies: task.dependencies, dependencyStages: task.dependencyStages } :
            prepareDependencyEdit(s, task, args.after);
          const { dependencies: nextDependencies, dependencyStages: nextStages } = next;
          if (task.batchId) {
            const batch = find(s.validationBatches, task.batchId);
            const peers = batch.taskIds.filter((id) => id !== task.id).map((id) => find(s.tasks, id));
            const batchAncestor = (id) => batch.taskIds.includes(id) || find(s.tasks, id).dependencies.some(batchAncestor);
            need(!nextDependencies.some(batchAncestor), "调度会使同批次互等，请主控先调整累计验证的分组方案");
            const nextTask = { ...task, reads: nextReads, writes: nextWrites };
            need(!peers.some((peer) => overlaps(nextWrites, [...peer.writes, ...readsFor(peer)]) ||
              overlaps(readsFor(nextTask), peer.writes)), "实际写入与同批候选冲突，请主控重新安排累计验证");
          }
          assertTicketContract({ ...task, writes: nextWrites });
          let rebind, redBaselineResult, prunedOutside, addedInputs = [];
          const invalidatedChecks = [];
          const retainedChecks = [];
          if (args.refreshBaseline === true) verify(task.verification && task.baseline, "contract-invalid", "尚无可重绑的冻结基线；请用 diagnoseTask 核对原票");
          if (task.verification) {
            need(task.verification.testWrites.every((file) => nextWrites.some((write) => file === write || file.startsWith(write + "/"))), "调整不能移除冻结的测试文件");
            if (task.baseline) {
              const modeChanged = task.baseline.fingerprintEol !== fingerprintEol;
              if (modeChanged && !args.refreshBaseline) assertFingerprintMode(task);
              const targetScope = { ...task, reads: nextReads, contextReads: nextContextReads, writes: nextWrites };
              const git = grantGit ?? this.ownershipGit(s, targetScope);
              if (args.reads !== undefined) {
                addedInputs = supplementalSharedInputs(s, task, targetScope, root, git);
                if (addedInputs.length) previous.sharedInputs = task.sharedInputs ?? [];
                if (keepPaused && !addedInputs.length && JSON.stringify(task.reads) === JSON.stringify(nextReads)) {
                  result = { state: "unchanged", taskId: task.id, taskState: "paused", scheduleVersion: task.scheduleVersion ?? 0,
                    sharedInputs: currentSharedInputs(task).map(input => input.file) };
                  break;
                }
              }
              if (pureWiden && !modeChanged && git.head !== task.baseline.head)
                this.verifyScope(s, task, currentRole, true, git);
              const previousBaseline = structuredClone(task.baseline);
              if (widening) {
                need(git.head === task.baseline.head && git.branch === task.baseline.branch && git.indexClean &&
                  addedWrites.every(file => git.tracked.has(file.toLowerCase())) && !overlaps(addedWrites, git.dirty),
                  "运行中只可添加当前冻结分支上未改动的已跟踪文件。其他情况请停写后对账");
              }
              const touched = git.dirty.filter((file) => coversPath(task.writes, file));
              need(touched.every((file) => nextWrites.some((write) => file === write || file.startsWith(write + "/"))), "调整会释放仍有修改的文件，请先处理写入归属");
              const expanded = git.dirty.filter((file) => coversPath(nextWrites, file) && !coversPath(task.writes, file));
              need(expanded.every((file) => nextOwnedDirty.includes(file)), "新增写入包含已有改动，需先核实用户授权与归属");
              task.retainedWrites = [...new Set([...touched, ...expanded])];
              const sameWrites = JSON.stringify(scopePaths(task.writes)) === JSON.stringify(scopePaths(nextWrites));
              const readsChanged = addedInputs.length > 0 || JSON.stringify(scopePaths(task.reads)) !== JSON.stringify(scopePaths(nextReads));
              const reference = task.redBaseline ?? previousBaseline;
              const needsRedRepair = task.redBaselinePending || !implementationScopeMatches(task, reference);
              const scopeEdited = !sameWrites || readsChanged;
              let projected;
              if (scopeEdited || needsRedRepair || args.redBaselineHead !== undefined || args.refreshBaseline === true && reference.writes) {
                previous.baseline = previousBaseline;
                previous.redBaseline = task.redBaseline;
                const target = { ...task, writes: nextWrites };
                if (args.redBaselineHead !== undefined) {
                  verify(!modeChanged, "contract-invalid", "请先续接指纹口径，再显式确认取红提交");
                  projected = this.redCommitSnapshot(root, target, git, args);
                } else if (!modeChanged && (!sameWrites || needsRedRepair)) {
                  const confirmedAdditions = expanded.filter(file => nextOwnedDirty.includes(file) &&
                    !git.fileOwners(file).length && !Object.hasOwn(task.baseline.confirmedForeignDirty ?? {}, file));
                  const inherited = wideningScopeOnly && task.testMode && args.ownedDirty !== undefined && !disposition &&
                    task.state === "paused" && expanded.length && !needsRedRepair && member?.jobs === 0 &&
                    !s.tasks.some(peer => peer.id !== task.id && activeScope(peer) && this.scopeConflict(s, target, peer)) &&
                    !s.checkJobs.some(job => job.projectId === task.projectId && activeCheck(job) && overlaps(addedWrites, job.files ?? []))
                    ? scheduleDelivery(this, s, task, root, git, { target, added: addedWrites, dirty: expanded, owned: nextOwnedDirty }) : null;
                  if (inherited) {
                    previous.deliveryInputs = task.deliveryInputs;
                    task.deliveryInputs = inherited.deliveryInputs;
                    nextOwnedDirty = inherited.ownedDirty;
                  }
                  projected = inherited?.projected ?? projectImplementationBaseline(root, task, nextWrites, reference, confirmedAdditions);
                  if (!projected && !reference.replay && !usesDeliveryRed(task) && args.refreshBaseline === true && args.expectedHead !== undefined) {
                    assertCommitReference(args.expectedHead, git.head, "expectedHead");
                    const proof = implementationSnapshotAtCommit(root, target, git.head);
                    if (proof) projected = { head: git.head, writes: [...nextWrites], ...proof, ...(reference.isolated && { isolated: true }) };
                  }
                } else if (reference.writes && args.refreshBaseline === true && !modeChanged) {
                  const proof = implementationSnapshotAtCommit(root, target, reference.head);
                  if (proof?.sources === reference.sources) projected = { ...reference, ...proof };
                }
                if (projected) {
                  if (task.testMode && projected.isolated && task.developerChecksPending) {
                    projected.registrationSources = this.sourceInput(root,target);
                  }
                  task.redBaseline = projected;
                  Object.assign(task.baseline, { sources: projected.sources, sourceFiles: projected.sourceFiles, sourcesHead: projected.head });
                  delete task.redBaselinePending;
                  if (projected.sources !== reference.sources || !pureWiden) {
                    const rerunRed = task.verification.checks.filter(check => check.stage === "red").map(check => check.id);
                    redBaselineResult = { redBaselineRealigned: true, redBaselineHead: projected.head,
                      previousSources: reference.sources, newSources: projected.sources, rerunRed,
                      ...(usesIsolatedRed(task) && { isolatedRed: true, instruction: deliveryRedInstruction }),
                      invalidatedBy: expanded.length ? "scope-overlap" : readsChanged ? "read-drift" : "red-baseline-behind" };
                  }
                } else if (!sameWrites || needsRedRepair) {
                  need(!widening, "新增范围无法从原取红快照证明。请停写后确认取红基线");
                  task.redBaseline ??= { ...reference, writes: [...task.writes] };
                  task.redBaselinePending = true;
                   redBaselineResult = { redBaselinePending: true, invalidatedBy: "red-baseline-behind",
                     reason: "无法证明原取红快照在当前写集下的内容；请核对取红提交或登记承接票" };
                }
                if (scopeEdited || projected && (projected.sources !== reference.sources || needsRedRepair)) {
                  const checkIds = task.verification.checks.filter(check =>
                    check.stage !== "red" || !pureWiden || projected?.sources !== reference.sources).map(check => check.id);
                  const before = { ...task, baseline: previousBaseline, redBaseline: previous.redBaseline };
                  const after = { ...task, writes: nextWrites, reads: nextReads,
                    ...(addedInputs.length && {sharedInputs:[...previous.sharedInputs.filter(old =>
                      !addedInputs.some(input => input.file === old.file)), ...addedInputs]}) };
                  const cleanGrant = wideningScopeOnly && projected && !needsRedRepair && !modeChanged && git.indexClean &&
                    git.branch === previousBaseline.branch && git.head === previousBaseline.head &&
                    addedWrites.every(file => coversPath(before.writes, file) ||
                      git.tracked.has(file.toLowerCase()) && !overlaps([file], git.dirty));
                  for (const job of s.checkJobs) {
                    if (job.taskId !== task.id || job.state !== "passed" || job.invalidated || !checkIds.includes(job.check.id)) continue;
                    const check = task.verification.checks.find(item => item.id === job.check.id);
                    const entry = { checkId: check.id, jobId: job.id };
                    if (task.testMode && sameWrites && readsChanged && !needsRedRepair && !modeChanged &&
                        !args.refreshBaseline && !args.redBaselineHead && validCheck(s,after,check,job.id) ||
                        cleanGrant && (pureWiden || check.stage === "red") && retainWidenedCheck(s, before, after, check, job, git, addedWrites)) {
                      retainedChecks.push(entry);
                      continue;
                    }
                    job.invalidated = true;
                    const testChanged = check.stage === "red" && job.redTestProof &&
                      job.redTestProof !== fingerprint(root, task.verification.testWrites, [], undefined, { eol: "raw" });
                    const changedAdditions = scopePaths([...expanded, ...(job.worktreeObservation?.dirty ?? [])
                      .filter(file => coversPath(addedWrites, file))]);
                    job.invalidatedBy = testChanged ? "test-change" : changedAdditions.length ? "scope-overlap" :
                      readsChanged ? "read-drift" : check.stage === "red" ? "red-baseline-behind" : "scope-overlap";
                    job.invalidationReason = testChanged ? "冻结测试的字节已变化" : changedAdditions.length ?
                      "新增写入已有改动：" + summarizePaths(changedAdditions) :
                      readsChanged ? "检查的只读范围已变化" : "无法从原检查回执证明扩容前后的输入等价";
                    invalidatedChecks.push({ ...entry, reason: job.invalidationReason, invalidatedBy: job.invalidatedBy });
                  }
                  if (redBaselineResult?.rerunRed) {
                    const redIds = redBaselineResult.rerunRed;
                    redBaselineResult.rerunRed = redIds.filter(id => !retainedChecks.some(item => item.checkId === id) &&
                      (!cleanGrant || invalidatedChecks.some(item => item.checkId === id)));
                    const invalid = invalidatedChecks.find(item => redBaselineResult.rerunRed.includes(item.checkId));
                    if (invalid) redBaselineResult.invalidatedBy = invalid.invalidatedBy;
                    const changedTestsOnly = redBaselineResult.rerunRed.every(id =>
                      invalidatedChecks.some(item => item.checkId === id && item.invalidatedBy === "test-change"));
                    if (cleanGrant && changedTestsOnly) {
                      redBaselineResult.redBaselineRealigned = false;
                      redBaselineResult.redBaselineReused = true;
                      redBaselineResult.redBaselineReason = redBaselineResult.rerunRed.length
                        ? "沿用原取红实现；测试内容已变化，须按当前用例重新取证" : "写集扩展，取红基线不变";
                    }
                    if (!redBaselineResult.rerunRed.length) delete redBaselineResult.invalidatedBy;
                  }
                }
              }
              if (!recovered) task.baseline.other = task.baseline.other.filter(([file]) => !coversPath(nextWrites, file));
              if (!args.refreshBaseline && !sameWrites) {
                task.baseline.admissionWrites ??= [...task.writes];
                if (addedWrites.length && task.writes.every(file => coversPath(nextWrites, file))) {
                  const sameHead = git.head === task.baseline.head;
                  const priorReads = [
                    ...frozenReadsFor(task),
                    ...(task.scheduleHistory ?? [])
                      .filter(({ previous }) => previous?.reads && (!previous.baseline || previous.baseline.head === task.baseline.head))
                      .flatMap(({ previous }) => previous.reads),
                  ];
                  const committed = sameHead ? [] : (baselineDrift(root, task, git, addedWrites)?.conflicts ?? []);
                  const laundered = sameHead ? [] : addedWrites.filter(file =>
                    overlaps([file], committed) && overlaps([file], priorReads));
                  const authorized = addedWrites.filter(file => !laundered.includes(file));
                  if (laundered.length)
                    task.baseline.postDriftReadPromotions = scopePaths([...(task.baseline.postDriftReadPromotions ?? []), ...laundered]);
                  if (authorized.length)
                    task.baseline.widenedWrites = scopePaths([...(task.baseline.widenedWrites ?? []), ...authorized]);
                }
              }
              if (args.refreshBaseline === true) {
                const drift = baselineDrift(root, task, git, [...task.writes, ...nextWrites, ...readsFor(task), ...nextReads]);
                if (args.expectedHead !== undefined) assertCommitReference(args.expectedHead, git.head, "expectedHead");
                verify(!drift?.blockingCondition, "contract-invalid", `${drift?.blockingCondition}；请主控先核对 Git 或用 dispatchPlan 建立后继票，保留原票证据`);
                const pruned = committedOutsideBaseline(root, task, drift, git, [...nextWrites, ...nextReads, ...nextContextReads]);
                prunedOutside = pruned.map(([file]) => file);
                const records = recordedBaselineChanges(root, task, s.plans.find((item) => item.id === task.planId), git, drift);
                verify(!records.length, "contract-invalid", "前移包含冻结时未提交的规划记录：" + summarizePaths(records.map((note) => note.file)) + "；请用 diagnoseTask 核对显式接纳条件");
                const nextProtected = [...nextWrites, ...nextReads, ...nextContextReads];
                assertOutsideScope(root, { ...task, writes: nextWrites }, this.foreignWrites(s, task), git, pruned, nextProtected);
                prunedOutside = [...new Set([...prunedOutside, ...this.retireMissingOutside(task, git, nextProtected)])];
                need(touched.every((file) => nextOwnedDirty.includes(file)), "重新绑定基线前须逐项确认现有改动归属");
                previous.baseline = previousBaseline;
                const { sources, sourceFiles, sourcesHead, deliveryBase } = task.baseline;
                const sameScope = JSON.stringify([task.writes, task.reads, task.dependencies, task.dependencyStages, task.resources]) ===
                  JSON.stringify([nextWrites, nextReads, nextDependencies, nextStages, nextResources]);
                const preservedEvidenceBase = sameScope && !modeChanged ? evidenceBase(task) : null;
                if (modeChanged) {
                  const reference = task.redBaseline ?? task.baseline;
                  verify(sameWrites &&
                    reference.sources === this.sourceInput(root, task, task.baseline.fingerprintEol ?? "raw"), "contract-invalid",
                    "切换指纹口径前须恢复原取红实现内容并保持冻结写集；不能从已推进的实现静默重算。");
                  if (task.redBaseline) Object.assign(task.redBaseline, implementationFingerprint(root, task));
                  task.revision++;
                  invalidateCheckReceipts(s, task, task.verification.checks.map(check => check.id), "基线指纹口径已变更：" + reason);
                }
                const refreshed = scopeBaseline(root, { ...task, writes: nextWrites, ownedDirty: nextOwnedDirty }, this.foreignWrites(s, task), git);
                const redBaseline = task.redBaseline ?? previousBaseline;
                const rerunRed = task.verification.checks.filter(check => check.stage === "red").map(check => check.id);
                const proof = !redBaselineResult && !modeChanged && !usesDeliveryRed(task) && sameWrites && rerunRed.length && redBaseline.head === previousBaseline.head
                  ? implementationAtCommit(root, task, previousBaseline.head) : null;
                const realigned = proof && proof.sources === refreshed.sources;
                const sourceChanged = realigned && (sources !== proof.sources || redBaseline.sources !== proof.sources);
                if (realigned) {
                  task.redBaseline = { head: previousBaseline.head, ...proof };
                  if (sourceChanged) {
                    task.revision++;
                    invalidateCheckReceipts(s, task, task.verification.checks.map(check => check.id), "刷新基线后取红实现快照已改变", "red-baseline-behind");
                  }
                  const missingRed = rerunRed.filter(id => !deliveryCheck(s, task, task.verification.checks.find(check => check.id === id)));
                  redBaselineResult = { redBaselineRealigned: true, previousSources: sources !== proof.sources ? sources : redBaseline.sources,
                    newSources: proof.sources, rerunRed: missingRed, ...(missingRed.length && { invalidatedBy: "red-baseline-behind",
                      nextAction: { command: "check", args: { taskId: task.id, checkId: missingRed[0] } } }) };
                } else if (!modeChanged && !redBaselineResult) {
                  redBaselineResult = { redBaselineReused: true, reason: "实现文件仍与基线提交不同",
                    nextAction: { command: "diagnoseTask", args: { taskId: task.id } } };
                }
                task.baseline = {
                  ...refreshed,
                  ...(!modeChanged && !realigned && { sources, sourceFiles, ...(sourcesHead && { sourcesHead }) }),
                  ...(deliveryBase && { deliveryBase }),
                  ...(preservedEvidenceBase && !sourceChanged && { evidenceBase: preservedEvidenceBase }),
                };
                if (task.testMode && task.redBaseline && !task.redBaseline.deliveries?.length && !task.redBaseline.replay &&
                    realigned && proof) task.redBaseline.isolated = true;
                this.recordContract(s, task, false);
                if (drift) rebind = { from: drift.from, to: drift.to, committedBetween: drift.committedBetween };
                this.auditOutsidePrune(task, drift, pruned);
              }
            }
          }
          if (task.testMode && task.baseline && addedInputs.length)
            task.baseline = sharedReadBaseline(root,task.baseline,addedInputs);
          if (task.baseline && !args.refreshBaseline && JSON.stringify(task.writes) !== JSON.stringify(nextWrites))
            task.baseline.admissionWrites ??= [...task.writes];
          if (disposition === "confirmed") {
            for (const [file, sha256] of Object.entries(task.ownedDirtyProposal.files))
              verify(fileSha256(root, file) === sha256, "contract-invalid", "核对期间文件 SHA-256 已变，须重新提报：" + file);
          }
          if (registration) {
            const files = Object.create(null);
            fingerprint(root,nextWrites,[],undefined,{eol:"raw",fileDigests:files});
            verify(JSON.stringify(files) === JSON.stringify(registration.review.files), "contract-invalid",
              "核对期间文件已变化，请重新 diagnoseTask");
          }
          if (args.after !== undefined) retainDependencyReceipts(task, next);
          const resumed = task.state === "paused" && !keepPaused;
          if (resumed) delete task.registrationRequest;
          if (resumed) retireProgress(task,"reviseSchedule");
          const now = Date.now();
          const checkRevisionRevoked = revokeCheckRevision(task, "reviseSchedule", now);
          if (recovered || resumed)
            Object.assign(previous, { state: task.state, deliveredAt: task.deliveredAt });
          if (recovered || resumed && !ownerStatus(s, task, now).silent)
            find(s.roles, task.developerId).resumeTaskAfter = now;
          Object.assign(task, {
            reads: nextReads, contextReads: nextContextReads, writes: nextWrites, resources: nextResources, ownedDirty: nextOwnedDirty,
            ...(task.readOnly && (args.reads !== undefined || nextContextReads.length > 0) && { readScopeKnown: true }),
            dependencies: nextDependencies, dependencyStages: nextStages,
            ...(addedInputs.length && { sharedInputs: [...previous.sharedInputs.filter(old =>
              !addedInputs.some(input => input.file === old.file)), ...addedInputs] }),
            ...(!widening && !keepPaused ? { state: "queued", waitReason: null, deliveredAt: null } : {}),
            ...(task.pausedFrom && { candidate: null, controllerEvidence: null, reportedAt: null, pausedFrom: null, resumeState: "rework" }),
            scheduleVersion: (task.scheduleVersion ?? 0) + 1,
          });
          if (task.testMode && task.scopePolicy && args.ownedDirty !== undefined)
            grants().pinQueuedTests(this,s,task);
          (task.scheduleHistory ??= []).push({ previous, reason, by: currentRole.id, at: now, ...recovered,
            ...(registration && {registration}),
            ...(checkRevisionRevoked && { revokedApproval: { ...task.checkRevisionApproval } }),
            ...(addedInputs.length && { addedSharedInputs: addedInputs.map(input => input.file) }),
            ...(resumed && { resumed }), ...(rebind && { rebind }) });
          if (!widening) this.retire(s, task.id);
          if (pureWiden) {
            if (automaticGrant) (task.scopeGrants ??= []).push(automaticGrant);
            this.store.event("schedule.writes-widened", { taskId: task.id, added: addedWrites, by: currentRole.id, reason, scheduleVersion: task.scheduleVersion,
              ...(invalidatedChecks.length && { invalidatedChecks }), ...(retainedChecks.length && { retainedChecks }) });
            if (!automaticGrant) this.notice(s, task.developerId, `schedule:${task.id}:${task.scheduleVersion}`,
              "写集已扩：" + summarizePaths(addedWrites) + "。" + (redBaselineResult?.rerunRed?.length ?
                "须重取红：" + redBaselineResult.rerunRed.join("、") : redBaselineResult?.redBaselineReason ?? "继续原责任。"), task.id);
          }
          result = { state: automaticGrant || redBaselineResult?.redBaselineRealigned || wideningScopeOnly && redBaselineResult?.redBaselineReused ? "applied" : "stored",
            ...(automaticGrant && {automatic:true}),
            taskId: task.id, scheduleVersion: task.scheduleVersion,
            ...(args.reads !== undefined && task.baseline && { sharedInputs: currentSharedInputs(task).map(input => input.file) }),
            ...(addedInputs.length && { addedSharedInputs: addedInputs.map(input => input.file) }),
            ...(checkRevisionRevoked && { checkRevisionRevoked, revokedApprovalVersion: task.checkRevisionApproval.scheduleVersion }),
            ...(keepPaused && { taskState: "paused", resumed: false, nextAction: checkRevisionRevoked
              ? { command: "reviseSchedule", args: { taskId: task.id, allowCheckRevision: true }, requiredParameters: ["reason"] }
              : { command: "resumeTask", args: { taskId: task.id }, requiredParameters: ["reason"] } }),
            ...(addedWrites.length > 0 && { addedWrites }),
            ...(retainedChecks.length && { retainedChecks }),
            ...(invalidatedChecks.length && { invalidatedChecks }),
            ...(args.pruneOutside === true && { prunedOutside: prunedOutside ?? [],
              ...(!prunedOutside?.length && { pruneOutsideReason: "没有可证明已收口、可从票外基线移除的文件" }) }),
            ...recovered, ...(resumed && { resumed }), ...(rebind && { rebind }), ...redBaselineResult };
          if (registration) Object.assign(result, {registrationRecovered:true,isolatedRed:true});
          const step = registrationStep(task);
          if (step && !keepPaused && (resumed || widening || registration)) {
            result.instruction = step.message;
            result.nextAction = step.nextAction && {...step.nextAction,ownerRole:"developer"};
          }
          break;
        }
        case "registerChecks": {
          const task = find(s.tasks, args.taskId);
          need(!needsFileRegistration(task), "先用 registerScope 登记本票实际读写与测试文件，再登记检查");
          need(!task.scopeWait,"新增范围仍在等待，先等待占用解除并重新登记");
          const replacing = args.replace === true;
          const initial = Boolean(task.developerChecksPending);
          const approval = task.checkRevisionApproval;
          need(currentRole?.kind === "developer" && currentRole.projectId === task.projectId &&
            currentRole.id === task.developerId && currentRole.id === task.assignee, "仅原票责任开发可登记或修订检查");
          verify(replacing ? approval : task.developerChecksPending, "contract-invalid",
            "该票的检查已冻结或未选择开发登记模式；修订须先停写并由主控明确授权");
          if (replacing) {
            const version = task.scheduleVersion ?? 0;
            verify(!approval.revokedAt && approval.scheduleVersion === version, "contract-invalid",
              `检查修订授权已过期（授权版本 ${approval.scheduleVersion}，当前版本 ${version}）。请主控在 paused 态重新授权，resumeTask 会撤销授权。`);
          }
          verify(task.baseline && task.verification && !releasedTaskScope(task) && (replacing
            ? task.state === "paused" && !task.candidate : ["assigned", "rework"].includes(task.state)), "contract-invalid",
          replacing ? "检查修订须在原票停写的 paused 状态登记" : "初次登记须在原票准入后执行");
          need(Object.keys(args).every(key => ["taskId", "checks", "browserE2E", "resources", "replace", "reason"].includes(key)),
            "只能登记检查、浏览器用例和已批准的共享资源");
          if (replacing) need(!s.checkJobs.some(job => jobIncludes(job, task.id) && activeCheck(job)), "修订前先收口所有在途检查");
          if (replacing && approval.preparationJobId) {
            result = this.registerPreparationBudgets(s, task, args, currentRole);
            break;
          }
          const checks = list(args.checks, "开发检查", 20);
          verify(checks.every(check => check && !leadCheck(check)), "contract-invalid", "主控探针由主控冻结和修订，请沿原票交主控处理");
          const resources = list(args.resources ?? [], "检查共享资源").map(resource => text(resource, "资源名称").toLowerCase());
          const frozen = task.verification;
          const approvedResources = new Set([...task.resources, ...(task.ticketContract?.checkResources ?? []),
            ...frozen.checks.flatMap(check => check.resources ?? [])]);
          const undeclared = resources.filter(resource => !approvedResources.has(resource));
          verify(!undeclared.length, "contract-invalid", "检查资源尚未获批：" + undeclared.join("、") + "；请停写后由主控调整原票");
          const root = find(s.projects, task.projectId).root;
          const warnings = [];
          const assisted = initial && task.testMode && task.scopePolicy;
          const probes = frozen.checks.filter(leadCheck).map(check => {
            const { expectedOutput, ...recipe } = check;
            return expectedOutput ? check : recipe;
          });
          const browserE2E = [...(replacing && args.browserE2E !== undefined ? [] : frozen.browserE2E ?? []),
            ...list(args.browserE2E ?? [], "浏览器用例", 20)];
          const recipes = target => readVerification({ ...frozen, browserE2E, checks: [...probes,
            ...(assisted ? trialChecks().prepareRecipes(target,checks,warnings) : checks)] },
            { root, writes: target.writes, risk: task.risk, warnings, automationVersion:task.automationVersion });
          let git, requiresRebind;
          try {
            ({git,requiresRebind} = replacing ? this.checkRevisionScope(s, task, currentRole, root) :
              { git: this.verifyScope(s, task, currentRole, true) });
            if (assisted) {
              const problem = trialChecks().registrationProblem(root,task);
              if (problem) {
                const remedy = trialChecks().registrationRecovery(task,problem,git);
                throw Object.assign(Error(remedy.reason),{verificationCode:"contract-invalid",...remedy});
              }
            }
          } catch (error) {
            if (assisted && (error.outsideFile || error.problem)) {
              this.explainRegistrationFailure(s,task,error);
              // Collect recipe defects in the same reply. No scope or recipe is stored on failure.
              const added = error.registrationReview?.addedWrites ?? [];
              try { recipes({...task,writes:scopePaths([...task.writes,...added])}); }
              catch (recipeError) {
                error.message += " 同时修正检查参数："+recipeError.message;
                if (recipeError.violations) error.violations = recipeError.violations;
              }
            }
            throw error;
          }
          const verification = recipes(task);
          const preference=find(s.projects,task.projectId).screenPreference;
          if (enhanced(task) && task.headlessPolicy || preference?.mode==="headless") {
            const policy=headlessPolicy(task,this.execution?.projects?.[task.projectId]?.headlessCommands,preference);
            for (const check of verification.checks) assertHeadlessCheck(root,check,policy);
          }
          assertArtifactPaths(s, task, verification.checks);
          assertArtifactsPreserved(frozen.checks, verification.checks);
          const redPairs = verification.checks.filter(check => check.stage === "red");
          const lostRed = frozen.checks.find(check => check.stage === "red" &&
            !redPairs.some(replacement => check.covers.every(ac => replacement.covers.includes(ac)) &&
              (check.redMode !== "auto-revert" || replacement.redMode === "auto-revert")));
          verify(!lostRed, "contract-invalid",
            "修订不能移除原取红覆盖或隔离模式：" + lostRed?.id + "。保留配对红绿及已有 redMode: auto-revert。");
          if (task.riskItems?.some(item => item.verifiedBy.length))
            freezeRiskItems(task, verification, warnings, "ticket");
          const previousChecks = new Map(frozen.checks.map(check => [check.id, check]));
          const replacements = new Map(verification.checks.map(check => [check.id, check]));
          const sameRecipe = (left, right) => right && left.stage === right.stage && sameCheckRecipe(left, right);
          const invalidatedChecks = frozen.checks.filter(check => !sameRecipe(check, replacements.get(check.id)));
          if (initial || !replacing || invalidatedChecks.some(check => check.stage === "red") ||
              verification.checks.some(check => check.stage === "red" && !sameRecipe(check, previousChecks.get(check.id)))) {
            const basis = task.redBaseline ?? task.baseline;
            // A separate historical commit is read by the worker. The
            // developer must preserve the admitted worktree, not replace it.
            const expected = initial && usesIsolatedRed(task) ? basis.registrationSources ?? task.baseline.sources : basis.sources;
            if (task.redBaselinePending || !implementationScopeMatches(task, basis) || expected !== this.sourceInput(root, task)) {
              const nextAction = this.redBaselineRecovery(s, task, root, git) ??
                { command: "diagnoseTask", args: { taskId: task.id } };
              throw Object.assign(Error("须在原取红实现未变化时登记新红检查。先保留当前实现和测试，再按诊断核对取红基线。"),
                { verificationCode: "contract-invalid", nextAction });
            }
          }
          verify(verification.checks.every(check => (check.resources ?? []).every(resource => approvedResources.has(resource))),
            "contract-invalid", "修订检查只能使用已批准的共享资源");
          const approvedPaths = [...task.writes, ...task.reads];
          const unapproved = scopePaths(verification.checks.filter(check => !leadCheck(check)).flatMap(check => {
            const previous = replacing ? previousChecks.get(check.id) : undefined;
            return ["inputs", "requiredArtifacts"].flatMap(field => (check[field] ?? []).filter(file =>
              !coversPath(approvedPaths, file) && !previous?.[field]?.includes(file) &&
              !(assisted && field === "requiredArtifacts" && trialChecks().buildArtifact(root,task,git,check,file))));
          }));
          let addedReads;
          if (assisted && unapproved.length && !replacing &&
              !verification.checks.some(check=>overlaps(check.requiredArtifacts ?? [],unapproved))) {
            // Run the normal scope gates inside the same transaction. A
            // failed registration cannot leave a partially widened scope.
            const readRequest={taskId:task.id,reads:unapproved,reason:"冻结开发检查的预授权只读输入"};
            const registration=grants().prepareScopeGrant(this,s,currentRole,readRequest).result;
            if (registration?.state==="waiting") throw Object.assign(Error("检查输入正在被占用，沿原票登记读取范围后等待释放"),
              {verificationCode:"contract-invalid",nextAction:{command:"registerScope",args:readRequest}});
            if (registration?.state==="applied") addedReads=registration.addedReads;
          }
          verify(!unapproved.length || addedReads && unapproved.every(file=>coversPath(task.reads,file)),
            "contract-invalid", "检查输入或产物超出已批准读写范围：" + unapproved.join("、") + "；请停写后由主控调整原票");
          assertTicketContract({ ...task, verification, developerChecksPending: false });
          if (replacing) {
            const audit = { previous: { writes: [...task.writes], verification: frozen }, approval: { ...approval, consumedAt: Date.now() },
              invalidatedChecks: invalidatedChecks.map(check => check.id),
              reason: text(args.reason, "检查修订依据"), at: Date.now(), by: currentRole.id };
            (task.scheduleHistory ??= []).push(audit);
            invalidateCheckReceipts(s, task, audit.invalidatedChecks, "检查配方已修订：" + audit.reason);
            task.revision++;
            task.scheduleVersion = (task.scheduleVersion ?? 0) + 1;
            delete task.checkRevisionApproval;
            this.retire(s, task.id);
            this.store.event("checks.revised", { taskId: task.id, ...audit });
          }
          if (enhanced(task)) for (const check of verification.checks)
            bindBehaviorCases(find(s.projects,task.projectId),{...task,verification,developerChecksPending:false},check);
          task.verification = verification;
          delete task.developerChecksPending;
          delete task.scopePending;
          task.checksRegisteredAt = Date.now();
          retireProgress(task,"registerChecks");
          const checkIds = verification.checks.filter(check => !leadCheck(check)).map(check => check.id);
          const followUp = replacing
            ? this.finishCheckRevision(s, task, git, requiresRebind, "检查修订已登记")
            : { nextAction: { command: "check", args: { taskId: task.id, checkId: verification.checks.find(check => check.stage === "red").id, ...sequenceArgs(task) } } };
          this.store.event("checks.registered", { taskId: task.id, by: currentRole.id, checkIds, at: task.checksRegisteredAt });
          result = { state: "stored", taskId: task.id, checkIds, ...followUp, warnings, ...planningAdvice(s,task), ...(addedReads && {addedReads}),
            ...(automated(task) && {instruction:"按 nextAction 分组执行。先写测试再取红，收到红组通过后实施，候选准备好再启动绿组。已改实现时平台自动隔离取红，不得覆盖现场。"}),
            ...(usesIsolatedRed(task) && {isolatedRed:true,instruction:deliveryRedInstruction}) };
          break;
        }
        case "check": {
          const task = find(s.tasks, args.taskId);
          need(task.verification && currentRole?.projectId === task.projectId, "只有本项目责任成员可以提交冻结检查");
          verify(!task.scopePending, "contract-invalid", "先用 registerScope 登记本票实际读写与测试文件");
          verify(!task.developerChecksPending, "contract-invalid", "责任开发须先用 registerChecks 冻结检查");
          let check = find(task.verification.checks, args.checkId);
          this.checkResponsibility(task, check, currentRole);
          need(args.sequence === undefined || typeof args.sequence === "boolean", "sequence 须为布尔值");
          const ongoing = s.checkJobs.find(j => j.taskId === task.id && j.sequence && activeCheck(j));
          if (ongoing) {
            result = { jobId:ongoing.id, state:ongoing.state, ...sequenceStatus(s,ongoing), writeBlocked:true,
              instruction:ongoing.state==="uncertain" ? "结果待对账。停写并沿原作业诊断。" : sequenceHint, ...redWait(task,ongoing) };
            break;
          }
          let sequence;
          if (args.sequence) {
            const start = beginSequence(s,task,find(s.projects,task.projectId).root,currentRole,check,id());
            sequence = start.sequence;
            if (start.next) check = start.next;
          }
          if (check.externalArtifacts) assertArtifactPaths(s, task, [check]);
          const inheritedRed = upstreamRed(s, task, check);
          if (inheritedRed) {
            this.verifyScope(s, task, currentRole, true);
            result = { state: "red-not-applicable", redNotApplicable: true, jobId: inheritedRed.id, upstreamTaskId: inheritedRed.taskId,
              evidenceProgress: developerEvidenceProgress(s, task) };
            break;
          }
          need(args.async === undefined || typeof args.async === "boolean", "async 须为布尔值");
          const project = find(s.projects, task.projectId);
          const running = s.checkJobs.find((job) => job.taskId === task.id && job.check.id === check.id && activeCheck(job));
          const job = { id: id(), taskId: task.id, ticketKey:task.ticketKey, projectId: task.projectId, root: project.root,
            check, files: checkPaths(task, check), inputScopeVersion: 2, revision: task.revision, scheduleVersion: task.scheduleVersion ?? 0, requester: currentRole.id,
            fingerprintEol, rawPaths: task.verification.testWrites,
            state: "queued", createdAt: Date.now(), ...(source && { source }) };
          if (sequence) job.sequence = sequence;
          if (!running) bindHeadlessCheck(task,job,this.execution,project);
          if (automated(task)) job.buildDomain = check.stage === "red" ? "baseline" : "candidate";
          if (args.async && !args.sequence) {
            if (running) { result = { jobId: running.id, state: running.state }; break; }
            job.preparing = true;
            s.checkJobs.push(job);
            result = { jobId: job.id, state: job.state };
            break;
          }
          // Keep pre-policy frozen responsibilities resumable under their original terms.
          if (leadCheck(check) || task.verification.browserE2E) assertCheckOwnership(project.root, check, task.verification.browserE2E);
          const scope = this.verifyScope(s, task, currentRole, true);
          const input = checkInput(project.root, task, check);
          const notes = planningSourceNotes(project.root, task, s.plans.find((item) => item.id === task.planId));
          const advisory = { ownership: scope.ownershipMetrics, ...(notes.length && { sourceNotes: notes }) };
          if (running) { result = { jobId: running.id, state: running.state, ...advisory, ...redWait(task,running) }; break; }
          if (check.stage !== "red") this.checkPrerequisites(s, task, check, project.root);
          const cached = validCheck(s, task, check);
          if (cached) {
            if (leadCheck(check)) this.completeIndependentChecks(s, task);
            this.recordContract(s, task, false);
            result = { jobId: cached.id, state: "passed", ...advisory,
              ...(!leadCheck(check) && { evidenceProgress: developerEvidenceProgress(s, task, cached) }) };
            break;
          }
          if (check.stage === "red") this.checkPrerequisites(s, task, check, project.root, job);
          Object.assign(job, { input, ownership: scope.ownershipMetrics });
          if (check.stage === "red") {
            Object.assign(job, redEvidence(project.root, task, check, task.redBaseline?.sources));
            const snapshot = redSnapshotSpec(task, check, job);
            if (snapshot) job.redSnapshot = snapshot;
          }
          this.recordContract(s, task, false);
          s.checkJobs.push(job);
          result = { jobId: job.id, state: job.state, ...advisory, ...redWait(task,job),
            ...sequenceStatus(s,job), ...(sequence && {writeBlocked:true, instruction:sequenceHint}),
            ...(job.automaticIsolation && {isolatedRed:true}),
            ...(job.redProofVersion && { redProofScope: job.redProofScope, excludedTestWrites: job.excludedTestWrites }) };
          break;
        }
        case "reconcileCheck": {
          const job = find(s.checkJobs, args.jobId);
          need(!currentRole||currentRole.kind==='controller'&&currentRole.projectId===job.projectId,'仅本项目主控或用户工作台可对账检查；不可跨项目操作');
          need(job.state === "uncertain", "只有待对账的检查可人工收口");
          job.reconciliation = text(args.evidence, "已确认旧进程退出及资源安全的依据");
          job.state = "interrupted";
          job.finishedAt = Date.now();
          if(currentRole)Object.assign(job,{reconciledBy:'controller',reconciledById:currentRole.id,reconciledAt:job.finishedAt});
          if (job.batchId) find(s.validationBatches, job.batchId).state = "interrupted";
          result = { state: job.state,...(currentRole&&{jobId:job.id,reconciledBy:'controller',reconciledById:currentRole.id}) };
          break;
        }
        case "report": {
          const task = find(s.tasks, args.taskId);
          need(
            currentRole?.id === task.developerId &&
              (["assigned", "rework"].includes(task.state) || recoveringFingerprint(task) ||
                args.outcome === "blocked" && task.state === "paused" && !releasedTaskScope(task)),
            "仅责任开发者可以交付活动任务；暂停时可回报阻塞",
          );
          need(args.outcome === undefined || ["success", "blocked"].includes(args.outcome), "report outcome 为 success 或 blocked");
          const handoff = handoffFields(args);
          if (args.outcome === "blocked") {
            const diagnostic = this.diagnoseTask(s, task);
            const sourceNotes = diagnostic.sourceNotes ?? [];
            const planning = specVersionSummary(sourceNotes);
            const notices = diagnostic.notices ?? [];
            if (["contract-invalid", "baseline-drift-blocked"].includes(diagnostic.classification))
              this.recordContract(s, task, true, diagnostic);
            const report = {
              id: id(), revision: task.revision, developerId: currentRole.id, outcome: "blocked",
              summary: text(args.summary, "实现与自测结果"), blocker: text(args.blocker, "未交付原因"),
              ...handoff, dimensions: threeDimensions(args.dimensions), at: Date.now(),
              ...(sourceNotes.length && { sourceNotes, ...planning }),
              ...(task.verification && { gate: { classification: diagnostic.classification, reason: diagnostic.reason, nextAction: diagnostic.nextAction,
                ...Object.fromEntries(["checkId", "from", "to", "committedBetween", "conflicts", "blockingCondition", "blockingConditions", "sourceNotes", "afterStop", "recovery", "shortStatus", "recordedBaseline"].filter((key) => diagnostic[key] !== undefined).map((key) => [key, diagnostic[key]])) } }),
            };
            if (enhanced(task)) {
              report.blockingStamp=blockingStamp(s,task);
              const issue=ownershipIssue(task,{from:currentRole.id,text:report.blocker,blocking:true},()=>diagnostic);
              if (issue) report.ownershipIssue=issue;
            }
            const approval=recordWait(s,task,currentRole,report,args.approvalRequest,this.execution);
            (task.blockedReports ??= []).push(report);
            task.digestDiagnosis = diagnosisForDigest(s, task, diagnostic, diagnostic.classification);
            this.recordSpecNotices(s, task, notices);
            const merged=approval ? approval.duplicate && {
              mergedWith:approval.wait.questionId??approval.wait.reportId,waitForNotice:Boolean(waitCard(s,task)),
            } : mergeOwnershipReport(task,report,diagnostic);
            if (merged) {
              Object.assign(report,merged);
              this.store.event("report.blocked-merged",{taskId:task.id,reportId:report.id,...merged});
            } else this.notice(s, controller(s, task.projectId).id, "report-blocked:" + report.id, "开发报告 · 交付受阻：" + task.title, task.id);
            result = { state: "stored", outcome: "blocked", ...merged, ...(approval && {approval:waitCard(s,task)}), reportId: report.id, taskId: task.id, qualitySummary: formatQualitySummary(report),
              ...(sourceNotes.length && { sourceNotes, ...planning }), ...(notices.length && { notices }) };
            break;
          }
          verify(!task.scopePending, "contract-invalid", "先用 registerScope 登记本票实际读写与测试文件");
          verify(!task.developerChecksPending, "contract-invalid", "责任开发须先用 registerChecks 冻结检查并取得真实检查回执");
          need(!handoff.openItems?.some((item) => item.blocking), "有阻塞项请用 report outcome=blocked，不能作为成功交付");
          this.assertQuestionsAnswered(s, task, "developer");
          let checks = args.checks, findings, manifest, deliveredFiles;
          if (task.verification) {
            const git = this.verifyScope(s, task, currentRole, true);
            checks = task.verification.checks.filter((check) => !leadCheck(check)).map((check) => {
              const job = verify(deliveryCheck(s, task, check), "evidence-missing", "缺少通过且仍有效的程序检查：" + check.id);
              return checkReference(check, job, task);
            });
            findings = threeDimensions(args.dimensions, checks);
            this.recordContract(s, task, false);
            verify(Object.values(findings).every((item) => item.state === "pass"), "evidence-missing", "交付前需收口三维检查中的阻塞或未验证项");
            const root = find(s.projects, task.projectId).root;
            const deliveryBase = task.baseline.deliveryBase;
            const changed = [...new Set([...(deliveryBase ? changedFromBaseline(root, deliveryBase) : []), ...git.dirty])]
              .filter((file) => coversPath(task.writes, file)).sort();
            const originallyTracked = deliveryBase ? committedFiles(root, deliveryBase) : git.tracked;
            const versions = new Map(changed.map(file => [file, null]));
            if (task.candidateScope === 2) deliveredFiles = candidateFiles(root, task, fingerprintEol, (file, bytes) => {
              if (versions.has(file)) versions.set(file, createHash("sha256").update(bytes).digest("hex"));
            });
            manifest = {
              head: git.head,
              ...(deliveryBase && { deliveryBase }),
              scopeNotes: scopeNotes(root, task, this.foreignWriteOwners(s, task), git, s.plans.find((item) => item.id === task.planId)),
              files: changed.map(file => ({ file, fingerprint: fingerprint(root, [file], [], undefined, { rawPaths: task.verification.testWrites }),
                ...(versions.get(file) && { sha256: versions.get(file) }) })),
              testChanges: changed.filter((file) =>
                originallyTracked.has(file.toLowerCase()) && coversPath(task.verification.testWrites, file)),
            };
          } else {
            assertFrozenTicket(find(s.projects, task.projectId).root, task, task.sources?.tickets && this.ownershipGit(s, task),
              s.plans.find(plan => plan.id === task.planId));
            need(Array.isArray(checks) && checks.length && checks.every((c) =>
              typeof c.command === "string" && c.command.trim() && c.exitCode === 0 &&
              typeof c.evidence === "string" && c.evidence.trim()), "请提供通过的必要检查 command/exitCode/evidence");
            if (task.dimensionsRequired || args.dimensions !== undefined) findings = threeDimensions(args.dimensions);
          }
          const candidate = deliveredFiles ? snapshotFingerprint(deliveredFiles) : this.hash(s, task);
          const reworkCheck = reworkProof(s, task, checks);
          delete task.reworkReason;
          const sourceNotes = manifest ? manifest.scopeNotes.filter(note => note.kind !== "foreign-in-flight") :
            planningSourceNotes(find(s.projects, task.projectId).root, task, s.plans.find(item => item.id === task.planId));
          const planning = specVersionSummary(sourceNotes);
          const citedSpec = args.specVersion === undefined ? task.specVersion : readSpecVersion(`Version: ${args.specVersion}`);
          const currentSpec = planning.specVersion?.current ?? (planning.specVersion ? null : task.specVersion);
          verify(args.specVersion === undefined || citedSpec && [task.specVersion, currentSpec].includes(citedSpec),
            "contract-invalid", "report.specVersion 须引用派发或当前规格版本。先执行 diagnoseTask {taskId} 核对版本");
          const implementationSpec = citedSpec ? { implementedSpecVersion: citedSpec, implementationSummary: `按 spec ${citedSpec} 实现。` } : {};
          const notices = this.specNotices(s, task, sourceNotes);
          const report = {
            id: id(),
            revision: task.revision,
            candidate,
            summary: text(args.summary, "交付说明"),
            developerId: currentRole.id, ...handoff,
            ...(reworkCheck && { reworkCheck }),
            checks,
            ...(checks.some(check => check.redNotApplicable) && { redNotApplicable: checks.filter(check => check.redNotApplicable) }),
            verificationMode: verificationMode(task),
            ...implementationSpec,
            ...(manifest && { manifest }),
            ...(sourceNotes.length && { sourceNotes, ...planning }),
            ...(findings && { dimensions: findings }),
            at: Date.now(),
          };
          task.reports.push(report);
          if (manifest) rememberFileVersions(find(s.projects, task.projectId),
            manifest.files.map(file => ({ ...file, taskId: task.id })), task.baseline.branch, manifest.head,
            () => this.legacyFileVersions(s, task.projectId));
          task.candidate = candidate;
          if (deliveredFiles) {
            task.deliveredManifest = { reportId: report.id, revision: task.revision, head: manifest.head, files: deliveredFiles };
            delete task.deliveryVerification;
          }
          if (task.fingerprintRecovery) {
            delete task.fingerprintRecovery;
            task.waitReason = null;
          }
          task.reportedAt = report.at;
          if (task.executionWait) task.executionWait.deliveredAt=report.at;
          task.state = task.risk === "high" ? "waiting_review" : task.verification ? "waiting_verification" : "ready";
          task.assignee = null;
          if (task.state === "waiting_verification") this.completeIndependentChecks(s, task);
          this.retire(s, task.id);
          this.recordSpecNotices(s, task, notices);
          if (task.state !== "waiting_review") this.notice(
            s,
            controller(s, task.projectId).id,
            "report:" + report.id,
            (task.state === "waiting_verification" ? "免审候选待独立验证：" : "开发已报告：") + task.title,
            task.id,
          );
          result = {
            state: "stored",
            taskId: task.id,
            candidate,
            verificationMode: verificationMode(task),
            reviewRequired: task.risk === "high",
            qualitySummary: formatQualitySummary(report),
            ...(reworkCheck && { reworkCheck }),
            ...implementationSpec,
            ...(report.redNotApplicable && { redNotApplicable: report.redNotApplicable }),
            ...(sourceNotes.length && { sourceNotes, ...planning }),
            ...(notices.length && { notices }),
            independentRequired: task.state === "waiting_verification",
          };
          break;
        }
        case "review": {
          const task = find(s.tasks, args.taskId);
          const previousReview = args.recheckCandidate === true ? probeContractReview(task) : undefined;
          const reviewedAmendment = previousReview && task.scheduleHistory?.findLast(entry =>
            entry.leadCheckRevision?.reviewId === previousReview.id);
          need(
            currentRole?.kind === "reviewer" && currentRole.projectId === task.projectId &&
              (task.state === "reviewing" && currentRole.id === task.assignee ||
                reviewedAmendment && currentRole.id === previousReview.reviewerId && !releasedTaskScope(task)),
            "仅已派审的独立审查者可报告",
          );
          if (reviewedAmendment)
            verify(args.leadCheckRevisionId === reviewedAmendment.leadCheckRevision.id,
              "contract-invalid", "探针修订记录已变化，请用 diagnoseTask 获取当前复核参数");
          verify(
            args.candidate === task.candidate &&
              this.hash(s, task) === task.candidate,
            "contract-invalid",
            "候选输入已变化，需主控返工并重新交付",
          );
          need(
            ["pass", "changes"].includes(args.verdict),
            "审查 verdict 为 pass 或 changes",
          );
          const handoff = handoffFields(args);
          if (args.verdict === "pass") this.assertQuestionsAnswered(s, task, "reviewer");
          need(args.verdict !== "pass" || !handoff.openItems?.some((item) => item.blocking), "审查通过不能含阻塞项，请用 verdict=changes");
          let dimensions, testReview, classification;
          let checks = [];
          if (task.verification) {
            if (args.verdict === "pass") {
              this.verifyScope(s, task, undefined, true);
              checks = assertDeliveryProof(s, task);
              dimensions = threeDimensions(args.dimensions, checks);
              testReview = this.reviewTestChanges(task, args.testReview);
            } else {
              classification = args.classification ?? "evidence-missing";
              need(verificationCodes.includes(classification), "未知审查结论分类");
              dimensions = threeDimensions(args.dimensions);
            }
          } else if (task.dimensionsRequired || args.dimensions !== undefined) {
            dimensions = threeDimensions(args.dimensions);
          }
          if (args.verdict === "pass" && dimensions)
            verify(Object.values(dimensions).every((item) => item.state === "pass"), "evidence-missing", "审查通过需要三维证据全部通过");
          if (Array.isArray(args.riskAssessment) && args.riskAssessment.some(item => item?.checkIds !== undefined)) {
            const remaining = (task.verification?.checks ?? []).filter(check => !checks.some(proof => proof.checkId === check.id));
            for (const check of remaining) {
              const job = leadCheck(check) ? validCheck(s, task, check) : deliveryCheck(s, task, check);
              if (job) checks.push(checkReference(check, job, task));
            }
          }
          const riskAssessment = reviewRiskItems(task, args.riskAssessment, args.verdict === "pass", checks);
          const review = {
            revision: task.revision,
            id: id(),
            reviewerId: currentRole.id,
            candidate: task.candidate,
            verdict: args.verdict,
            findings: text(args.findings, "审查证据及反例"),
            ...handoff,
            ...(dimensions && { dimensions }),
            ...(classification && { classification }),
            ...(testReview && { testReview }),
            ...(riskAssessment && { riskAssessment }),
            ...(reviewedAmendment && { rechecksReviewId: previousReview.id, leadCheckRevisionId: reviewedAmendment.leadCheckRevision.id }),
            at: Date.now(),
          };
          task.reviews.push(review);
          task.state = args.verdict === "pass" ? reviewedState(task) : "changes_requested";
          if (task.state === "ready") recordDeliveryVerification(s, task);
          task.assignee = null;
          this.retire(s, task.id);
          this.notice(
            s,
            controller(s, task.projectId).id,
            "review:" + review.id,
            "审查" +
              (args.verdict === "pass" ? "通过" : "需返工") +
              "：" +
              task.title + (task.state === "waiting_verification" ? " · 待主控收口检查" : ""),
            task.id,
          );
          result = { state: "stored", qualitySummary: formatQualitySummary(review), ...(classification && { classification }) };
          break;
        }
        case "rework": {
          const task = find(s.tasks, args.taskId);
          lead(task.projectId);
          verify(!releasedTaskScope(task),'contract-invalid',releasedConfirmationMessage);
          const allowedEvidence=(task.verification?.checks??[]).filter(check=>!leadCheck(check)).map(check=>check.id);
          need(args.evidence===undefined || Array.isArray(args.evidence)&&args.evidence.length<=allowedEvidence.length&&
            args.evidence.every(checkId=>typeof checkId==='string'&&allowedEvidence.includes(checkId))&&new Set(args.evidence).size===args.evidence.length,
            'evidence 必须是本票冻结的非主控检查 id 数组；可选 id：'+allowedEvidence.join('、'));
          const reworkEvidence=args.evidence??[];
          const evidenceItems=reworkEvidence.map(checkId=>{
            const job=s.checkJobs.findLast(job=>job.taskId===task.id&&job.check.id===checkId);
            return {checkId,classification:job?.classification??(job?.state==='passed'?'passed':'evidence-missing'),
              reason:job?.error??job?.reason??job?.receipt?.reason??job?.environmentFailureReason??'未取得可核对的有效回执'};
          });
          need(
            [
              "assigned",
              "queued",
              "paused",
              "blocked",
              "changes_requested",
              "ready",
              "trial",
              "waiting_review",
              "waiting_verification",
              "waiting_batch",
              "reviewing",
            ].includes(task.state),
            "当前状态不能返工；" + recoveryHint(s, task),
          );
          need(!s.checkJobs.some((job) => jobIncludes(job, task.id) && activeCheck(job)), "请先收口后台检查");
          if (["assigned", "rework"].includes(task.state))
            need(ownerStatus(s, task).silent, recoveryHint(s, task));
          if (["reviewing"].includes(task.state))
            need(ownerStatus(s, task, Date.now(), task.assignee).silent, "独立审查正在执行或状态未确认，等原回合结束后返工");
          const dependencyStage = task.state;
          const hadCandidate = Boolean(task.candidate);
          const sameContent = !hadCandidate || this.candidateFingerprint(s, task, task.baseline?.fingerprintEol ?? fingerprintEol) === task.candidate;
          const retain = sameContent && !reworkEvidence.length;
          captureReworkProbe(this.store, find(s.projects,task.projectId).root, task, args, sameContent, retain);
          if (!retain) task.revision++;
          if (task.batchId && (!retain || hadCandidate && !args.adjustScope)) {
            const batch = find(s.validationBatches, task.batchId);
            const members = batch.taskIds.map((id) => find(s.tasks, id));
            need(!members.some((member) => member.state === "accepted"), "批次已有业务验收，请通过后继票处理，保留已验收历史");
            for (const member of members) {
              if (["ready", "trial"].includes(member.state)) {
                member.state = "waiting_batch";
                member.trialInstructions = null;
                member.controllerEvidence = null;
              }
            }
            batch.state = "waiting";
          }
          need(args.adjustScope === undefined || typeof args.adjustScope === "boolean", "adjustScope 必须为布尔值");
          const previousStage = task.state;
          if (args.adjustScope && retain && hadCandidate) task.pausedFrom = task.pausedFrom ?? previousStage;
          else delete task.pausedFrom;
          if (!args.adjustScope) task.resumeState = "rework";
          task.state = args.adjustScope ? "paused" : "queued";
          task.waitReason = args.adjustScope ? "等待主控在原票调整范围" : null;
          task.assignee = task.developerId;
          if (!task.pausedFrom) {
            task.candidate = null;
            task.controllerEvidence = null;
            task.reportedAt = null;
          }
          task.deliveredAt = null;
          task.reviewDeliveredAt = null;
          task.scheduleVersion = (task.scheduleVersion ?? 0) + 1;
          task.reworkReason = text(args.reason, "返工原因");
          pinReworkOwnership(find(s.projects, task.projectId), task, hadCandidate && sameContent && !args.adjustScope);
          task.reworkEvidence=[...reworkEvidence];
          task.reworkEvidenceDetails=evidenceItems;
          invalidateCheckReceipts(s, task, reworkEvidence, "主控要求重新取证：" + task.reworkReason);
          this.retire(s, task.id);
          if(evidenceItems.length)this.notice(s,task.developerId,`rework-evidence:${task.id}:${task.revision}`,
            `返工证据清单 ${task.ticketKey??task.id}：`+evidenceItems.map(item=>`${item.checkId} · ${item.classification} · ${item.reason}`).join('\n'),task.id);
          const stopping=[];
          if (enhanced(task) && currentRole?.kind==="controller" && !args.adjustScope && ["trial","ready"].includes(dependencyStage)) {
            for (const down of s.tasks) {
              if (!enhanced(down) || down.requirementId!==task.requirementId || !down.dependencies.includes(task.id)) continue;
              const pending=down.intervention;
              if (pending?.waitForDependency && !pending.refreshedAt && pending.revision===down.revision &&
                  (activeTaskIntervention(down) || down.state==="queued" && down.resumePending && pending.requeuedAt &&
                    pending.queuedSchedule===(down.scheduleVersion??0))) {
                pending.waitForDependencies=[...new Set([...(pending.waitForDependencies??[pending.waitForDependency]),task.id])];
                stopping.push(down.id);
                continue;
              }
              if (!["assigned","rework"].includes(down.state) || down.readSuspension || down.releasedScope ||
                  activeTaskIntervention(down)?.mode==="stop" || down.assignee!==down.developerId) continue;
              const member=s.roles.find(r=>r.id===down.assignee && !r.archivedAt && r.enabled && r.sessionId);
              if (!member || !isAppProvider(providerOf(member))) continue;
              const stop=this.taskIntervention(s,down,currentRole,"interveneTask",{mode:"stop",
                reason:"直接依赖 "+task.ticketKey+" 已返工。保留现场，确认停写后系统按原依赖重新排队。"});
              stop.intervention.waitForDependency=task.id;
              stopping.push(down.id);
            }
          }
          result = { taskId: task.id, revision: task.revision, ...(stopping.length && {stopping}), ...(args.adjustScope && { state: "paused" }),
            ...(task.reworkProbe && { reworkCheck: task.reworkProbe.guidance }) };
          break;
        }
        case "summarize": {
          const task = find(s.tasks, args.taskId);
          lead(task.projectId);
          requireContract(task);
          verify(task.state === "ready", "evidence-missing", "尚未满足交付门槛");
          if (task.verification) need(currentRole?.kind === "controller", "实施票须由 DSH 主控核对证据并汇总");
          const required = summaryRequirements(task);
          const testReview = required.testReview
            ? this.reviewTestChanges(task, args.decision?.testReview, { command: "summarize", path: "decision.testReview" }) : undefined;
          const riskNote = summarizeRisk(task, args.decision?.riskNote);
          let historicalCommit;
          if (task.verification) {
            historicalCommit = this.verifyScope(s, task, undefined, true).drift?.historicalCommit;
            const checks = assertDeliveryProof(s, task, true, historicalCommit);
            const decision = args.decision;
            verify(decision?.candidate === task.candidate, "contract-invalid", "decision.candidate 须引用当前已核对的候选");
            const acceptance = list(decision.acceptance, "decision.acceptance 主控核对的验收证据").map((item, index) => ({
              id: key(item?.id, `decision.acceptance[${index}].id`), evidence: text(item?.evidence, `decision.acceptance[${index}].evidence`),
              evidenceJobs: evidenceJobs(item?.checkIds, checks, `decision.acceptance[${index}].checkIds`, item?.id),
            }));
            need(acceptance.length === task.verification.acceptance.length &&
              task.verification.acceptance.every((ac) => acceptance.filter((item) => item.id === ac.id).length === 1),
              "decision.acceptance 须逐项核对冻结的验收条款");
            const report = task.reports.findLast(item => item.revision === task.revision && item.candidate === task.candidate);
            const dimensions = required.dimensions ? summarizeDimensions(task, decision.dimensions, report, checks) : undefined;
            task.controllerEvidence = { candidate: task.candidate, acceptance,
              limits: text(decision.limits, `decision.limits（主控核对后的剩余限制，1–${textLengthLimit} 字符）`), by: currentRole.id, at: Date.now(),
              ...(riskNote && { riskNote }),
              ...(dimensions && { dimensions, dimensionsReportId: report.id }),
              ...(historicalCommit && { deliveryCommit: historicalCommit }) };
            if (task.risk !== "high") {
              if (testReview) task.controllerEvidence.testReview = testReview;
            }
          } else if (riskNote) task.controllerEvidence = { candidate: task.candidate, riskNote, by: currentRole?.id ?? "ui", at: Date.now() };
          if (task.batchId) this.verifyBatchReceipt(s, task, historicalCommit);
          verify(
            historicalCommit || this.hash(s, task) === task.candidate,
            "contract-invalid",
            "候选输入已变化，需重新交付",
          );
          task.trialInstructions = text(args.instructions, "试用步骤");
          task.summarizedAt??=Date.now();
          task.state = "trial";
          const lessonIds = recordValidationLessons(s,task);
          if (lessonIds.length) this.store.event("knowledge.technical",{taskId:task.id,lessonIds});
          for (const notice of s.notices.filter(item => item.taskId === task.id && /^(review|report):/.test(item.key)))
            this.confirmSummarizedHandoff(s, s.roles.find(role => role.id === notice.roleId), notice, task);
          const notes = task.verification ? planningSourceNotes(find(s.projects, task.projectId).root, task, s.plans.find((item) => item.id === task.planId)) : [];
          const planning = specVersionSummary(notes);
          const notices = this.specNotices(s, task, notes);
          this.recordSpecNotices(s, task, notices);
          result = { verificationMode: verificationMode(task), ...(notes.length && { sourceNotes: notes, ...planning }),
            ...(notices.length && { notices }), ...(historicalCommit && { deliveryCommit: historicalCommit }) };
          break;
        }
        case "accept": {
          const task = find(s.tasks, args.taskId);
          need(!currentRole || isController(currentRole, task), "仅用户工作台或本项目主控可验收");
          requireContract(task);
          const evidence = text(args.evidence, "用户试用验收记录");
          if (task.state !== "trial") throw Object.assign(
            Error(`本票当前为 ${task.state}。单票验收须先由主控在 ready 时用 summarize 汇总试用步骤，进入 trial。用 diagnoseTask 核对本票当前步骤。`),
            { nextAction: { command: "diagnoseTask", args: { taskId: task.id } } });
          const historicalCommit = this.verifyAcceptance(s, task, true);
          const notes = task.sources ? planningSourceNotes(find(s.projects, task.projectId).root, task,
            s.plans.find(item => item.id === task.planId)) : [];
          const planning = specVersionSummary(notes);
          const acceptance = { evidence, acceptedBy: currentRole?.id ?? "ui", candidate: task.candidate, at: Date.now(),
            ...(historicalCommit && { deliveryCommit: historicalCommit }) };
          this.recordAcceptance(s, task, acceptance);
          result = { state: "accepted", acceptedBy: acceptance.acceptedBy, ...planning,
            ...(historicalCommit && { deliveryCommit: historicalCommit }) };
          break;
        }
        case "closeRound": {
          result = this.closeRound(s, currentRole, args, operationId);
          Object.assign(result, pendingLessonSummary(s, currentRole, result.requirementId));
          break;
        }
        case "question": {
          const task = find(s.tasks, args.taskId);
          need(isController(currentRole, task) || currentRole &&
            [task.developerId, task.assignee].includes(currentRole.id), "仅本项目主控或责任成员可提问");
          need(!releasedTaskScope(task) && task.state !== "accepted", "已退出执行的票请使用 message");
          need(args.blocking === undefined || typeof args.blocking === "boolean", "blocking 须为布尔值");
          const questionText = text(args.text, "问题");
          if (args.fromHostQuestion === true) {
            need(teamMessageRole(currentRole) && task.assignee === currentRole.id && activeMemberTicket(task) &&
              !s.tasks.some(t => t.id !== task.id && t.assignee === currentRole.id && activeMemberTicket(t)),
              "当前责任已变化，请确认原票后用 question 提问");
            const previous = task.questions.find(q => q.from === currentRole.id && !q.answer && q.blocking && q.text === questionText);
            if (previous) {
              result = { state: "stored", questionId: previous.id, blocking: previous.blocking, scope: previous.scope };
              break;
            }
          }
          const question = {
            id: id(), from: currentRole.id, text: questionText, answer: null,
            blocking: args.blocking === true, scope: currentRole.kind, at: Date.now(),
          };
          const scopeCheck = (task.testMode || args.scopeRequest !== undefined) &&
            assistance().previewQuestionScope(this,s,task,question,args.scopeRequest);
          if (scopeCheck) question.scopeCheck = scopeCheck;
          const approval=!scopeCheck && recordWait(s,task,currentRole,question,args.approvalRequest,this.execution);
          if (approval?.duplicate && approval.wait.questionId!==question.id) {
            const card=waitCard(s,task);
            result={state:"stored",questionId:approval.wait.questionId,blocking:Boolean(card),scope:question.scope,
              deduplicated:true,approval:card};
            break;
          }
          const target = isController(currentRole, task) ? task.assignee ?? task.developerId : controller(s, task.projectId).id;
          if (task.testMode && !approval) {
            const version = [task.revision,task.scheduleVersion ?? 0,task.candidate ?? "",target].join("/");
            question.contextVersion = version;
            const previous = task.questions.findLast(q => !q.answer && q.from === currentRole.id &&
              q.contextVersion === version && q.text === question.text &&
              JSON.stringify(q.scopeCheck?.request) === JSON.stringify(scopeCheck?.request) &&
              q.scopeCheck?.state === scopeCheck?.state && q.scopeCheck?.reason === scopeCheck?.reason);
            if (previous) {
              if (question.blocking && !previous.blocking) {
                previous.blocking = true;
                const notice = this.notice(s,target,"question:"+previous.id,"",task.id);
                Object.assign(notice,{at:question.at,readAt:null,actionable:true,
                  summary:"任务阻塞：" + previous.text + (previous.scopeCheck ? "\n"+assistance().scopeHint(previous.scopeCheck) : "")});
              }
              result = {state:"stored",questionId:previous.id,blocking:previous.blocking,scope:previous.scope,
                deduplicated:true,...(previous.scopeCheck && {scopeCheck:previous.scopeCheck})};
              break;
            }
          }
          if (enhanced(task) && question.blocking) question.blockingStamp=blockingStamp(s,task);
          const issue=ownershipIssue(task,question,()=>this.diagnoseTask(s,task));
          if (issue) question.ownershipIssue=issue;
          task.questions.push(question);
          const summary = (question.blocking ? "任务阻塞：" : "任务提问：") + question.text +
            (scopeCheck ? "\n"+assistance().scopeHint(scopeCheck) : "");
          // Only pair an unread pause on this exact version. A new decision
          // always has its own question id and still needs a real answer.
          const pause = task.testMode && task.state==="paused" && currentRole.id===task.developerId &&
            question.blocking && s.notices.findLast(n=>n.taskId===task.id && n.roleId===target &&
              n.key.startsWith("schedule:") && n.pauseVersion===question.contextVersion && !n.readAt && !n.expiredAt);
          const matched=approval ? approval.duplicate && s.notices.find(n=>n.roleId===target && !n.readAt &&
            n.taskId===task.id && n.key==="report-blocked:"+approval.wait.reportId) : mergePriorBlock(task,question,s.notices,target);
          if (matched) {
            const reportId=matched.key.slice("report-blocked:".length);
            Object.assign(matched,{key:"question:"+question.id,summary,actionable:true});
            this.store.event("report.blocked-merged",{taskId:task.id,reportId,mergedWith:question.id});
          }
          else if (pause) Object.assign(pause,{key:"question:"+question.id,summary:summary+"\n"+pause.summary});
          else if (!approval?.duplicate) this.notice(s, target, "question:" + question.id, summary, task.id);
          result = { state: "stored", questionId: question.id, blocking: question.blocking, scope: question.scope,
            ...(approval && {approval:waitCard(s,task)}),
            ...(scopeCheck && {scopeCheck, instruction:"等主控裁决。预检通过不授予写入权限。"}) };
          break;
        }
        case "answer": {
          const task = find(s.tasks, args.taskId);
          const q = find(task.questions, args.questionId);
          need(isController(currentRole, task) || currentRole?.projectId === task.projectId &&
            (currentRole.id === q.from || this.questionScope(s, task, q) === "controller" &&
              [task.developerId, task.assignee].includes(currentRole.id)), "仅本项目主控、提问者或主控点名的责任成员可答复");
          need(!q.answer, "问题已经答复");
          need(args.resume === undefined || typeof args.resume === "boolean", "resume 须为布尔值");
          q.answer = text(args.text, "答复");
          q.answeredBy = currentRole.id;
          if (q.blocking && !q.approvalId && !this.blockingQuestions(s,task,"developer").length) retireProgress(task,"answer");
          const receipt = { state: "stored" };
          let scopeNote = "";
          if (args.approveScope !== undefined) {
            need(isController(currentRole,task),"仅主控可明确批准文件");
            const grant = assistance().applyAnswerScope(this,s,task,q,currentRole,args.approveScope);
            validateContractPlan(s,task.requirementId);
            receipt.scopeGrant = grant;
            q.approvedScope = {at:grant.at,addedWrites:grant.addedWrites,addedReads:grant.addedReads};
            scopeNote = "\n已核验登记，请按 inbox 最新范围和检查回执继续。新增写入 " +
              (summarizePaths(grant.addedWrites) || "无") + "。" +
              (registrationStep(task)?.message ?? (usesIsolatedRed(task) ? deliveryRedInstruction : ""));
          } else if (isController(currentRole,task) && q.from===task.developerId) {
            const check = task.testMode && assistance().previewQuestionScope(this,s,task,q,q.scopeCheck?.source==="developer" ? q.scopeCheck.request : undefined);
            if (check) {
              receipt.scopeCheck = check;
              scopeNote = "\n本次答复没有新增写权限。" + (check.state==="eligible" ?
                "若裁决要求修改且符合票面授权，请先用 registerScope " + JSON.stringify({taskId:task.id,...check.request,reason:"按主控裁决申请新增范围"}) +
                "，收到 applied 后才写。" : assistance().scopeHint(check));
            }
          }
          const approval=waitCard(s,task);
          if (approval) receipt.approval=approval;
          const blocked = args.resume === false ? "resume-disabled" : approval ? "user-approval-pending" : !isController(currentRole, task) ? "answerer-not-controller" :
            this.questionScope(s, task, q) !== "developer" ? "question-not-developer" : !q.blocking ? "question-not-blocking" :
            task.state !== "paused" ? "task-not-paused" : this.blockingQuestions(s, task, "developer").length ? "other-blocking-questions" : null;
          if (blocked) receipt.resume = { attempted: false, result: task.state, reason: blocked };
          else {
            const action = { command: "resumeTask", args: { taskId: task.id, reason: "责任开发的阻塞问题已答复" } };
            const recovery = this.tryRecovery(s, currentRole, action);
            if (recovery.executable) receipt.recovery = this.resumeSilentTask(s, task, currentRole, action.args.reason);
            else receipt.remainingBlockers = recovery.remainingBlockers;
            receipt.resume = { attempted: true, result: task.state, ...(!recovery.executable && { reason: "recovery-blocked" }) };
          }
          if (q.from !== currentRole.id) {
            const recipient = s.roles.find(role => role.id === q.from);
            const notice = this.notice(s, q.from, "answer:" + q.id, "问题已答复：" + q.answer + scopeNote, task.id);
            if (recipient) this.updateDeliveryBlock(s, recipient);
            receipt.delivery = this.messageDelivery(s, { to: q.from }, notice);
          }
          result = receipt;
          break;
        }
        case "progress": {
          const task = find(s.tasks, args.taskId);
          need(currentRole?.id === task.assignee, "仅责任成员可更新进度");
          observeContinuation(s,task,currentRole,args);
          task.progress = text(args.text, "进度");
          if (task.testMode) task.progressAt = Date.now();
          result = { state: "stored" };
          break;
        }
        case "retryBatch": {
          const batch = find(s.validationBatches, args.batchId);
          need(currentRole?.kind === "controller" && currentRole.projectId === batch.projectId, "仅本项目 DSH 主控可重新安排累计检查");
          need(["failed", "stale", "interrupted"].includes(batch.state), "累计检查尚未失败或待对账");
          batch.retryReason = text(args.reason, "重跑依据");
          batch.state = "waiting";
          result = { state: "waiting", batchId: batch.id };
          break;
        }
        case "reviseBatch": {
          const batch = find(s.validationBatches, args.batchId);
          need(currentRole?.kind === "controller" && currentRole.projectId === batch.projectId, "仅本项目 DSH 主控可调整累计验证");
          need(["waiting", "failed", "stale", "interrupted"].includes(batch.state), "请先收口进行中的累计检查");
          const reason = text(args.reason, "调整批次依据");
          const remaining = new Set(batch.taskIds);
          const groups = list(args.groups, "调整后的检查分组", 15).map((input) => {
            const members = list(input?.tickets, "分组成员").map((ticket) => {
              const member = s.tasks.find((task) => task.batchId === batch.id && task.ticketKey === ticket);
              need(member && remaining.delete(member.id), "分组必须逐票分配原成员一次");
              return member;
            });
            need(members.length, "分组至少一张票");
            const ids = new Set(members.map((member) => member.id));
            const dependsOnGroup = (dep) => ids.has(dep) || find(s.tasks, dep).dependencies.some(dependsOnGroup);
            need(!members.some((member) => member.dependencies.some(dependsOnGroup)), "分组内前置依赖会导致互等");
            for (const a of members) for (const b of members)
              need(a === b || !overlaps(a.writes, [...b.writes, ...readsFor(b)]), "分组候选仍有读写冲突");
            const check = cumulativeCheck(input, members, find(s.projects, batch.projectId).root);
            for (const member of members) {
              const covered = check.covers.filter((entry) => entry.taskId === member.id).flatMap((entry) => entry.acceptance);
              need(batch.check.covers.filter((entry) => entry.taskId === member.id).flatMap((entry) => entry.acceptance).every((ac) => covered.includes(ac)), "调整不能丢弃原累计检查的验收范围");
            }
            return { id: id(), projectId: batch.projectId, taskIds: [...ids], check, state: "waiting", supersedes: batch.id, reason };
          });
          need(!remaining.size, "还有原批次成员缺少累计验证");
          batch.state = "superseded";
          s.validationBatches.push(...groups);
          for (const group of groups)
            for (const id of group.taskIds) find(s.tasks, id).batchId = group.id;
          result = { state: "stored", batches: groups.map((group) => group.id) };
          break;
        }
        default:
          throw Error("未知命令");
      }
      if (["planIntake", "dispatchPlan"].includes(command)) validateContractPlan(s, args.requirementId);
      if (subject?.testMode && ["registerScope","registerChecks","insertSchedule","reviseSchedule",
          "supersede","releaseSchedule","abandonTask"].includes(command)) validateContractPlan(s, subject.requirementId);
      if (subject?.executionWait && ["interveneTask","ackTaskIntervention","resolveTaskIntervention","resumeTask",
          "suspendReads","yieldForSchedule","reviseSchedule"].includes(command)) subject.executionWait.generation++;
      recordControllerAction(s,currentRole,command,args,result,previousWrites);
      if (workNotice) this.confirmResponsibility(s, currentRole, workNotice, command);
      // Round acceptance preserves frozen baselines. Scheduling runs on its own loop.
      if (!["unbindRole", "closeRound"].includes(command) && (command !== "check" || !args.async)) this.schedule(s);
      if (command === "summarize") {
        const requirementId = find(s.tasks, args.taskId).requirementId;
        const round = roundProgress(s.tasks, s.plannedTickets, requirementId);
        result.round = round;
        result.state = round.state === "ready" ? "awaiting_user" : "waiting_round";
        if (round.state === "ready") result.nextAction = { command: "roundAcceptance", args: { requirementId } };
        Object.assign(result, pendingLessonSummary(s, currentRole, requirementId, round.state === "ready" ? undefined : args.taskId));
        for (const item of round.pending) {
          if (!item.taskId) continue;
          const reader = find(s.tasks, item.taskId);
          const inputs = reader.sharedInputs?.filter(input => input.taskId === args.taskId);
          if (inputs?.length) item.sharedInputs = inputs.map(input => input.file);
          if (reader.scopeConflict?.sharedInput) Object.assign(item, { waitReason: reader.scopeConflict.message,
            nextAction: reader.scopeConflict.nextAction });
        }
      }
      if (result.intervention?.mode === "stop" && result.intervention.state === "stopped") result.state = result.intervention.requeuedAt ? "queued" : "paused";
      if (command === "enable") result.resumeStatus = this.resumeStatus(s, activeRole(s, args.roleId));
      if (["planIntake", "abandonTask", "supersede", "releaseSchedule"].includes(command)) {
        const requirementId = args.requirementId ?? find(s.tasks, args.taskId).requirementId;
        const round = roundProgress(s.tasks, s.plannedTickets, requirementId);
        if (round.state === "ready") result.round = { ...round, nextAction: { command: "roundAcceptance", args: { requirementId } } };
      }
      if (command === "supersede") {
        const successor = find(s.tasks, result.supersededBy);
        result.successor = { taskId: successor.id, state: successor.state,
          runnable: ["assigned", "rework"].includes(successor.state) && !dispatchAvailability(find(s.roles, successor.developerId)),
          waitReason: successor.waitReason ?? null };
      }
      if (command === "dispatch" || command === "dispatchPlan") {
        result.confirmationRequired = false;
        for (const item of result.tasks ?? [result]) {
          const task = find(s.tasks, item.taskId);
          if (task.scopeConflict) item.scopeConflict = task.scopeConflict;
          item.state = task.state;
          const target = find(s.roles, task.developerId);
          const unavailable = dispatchAvailability(target);
          const reason = unavailable ?? (["assigned","rework"].includes(task.state) ? null : task.waitReason ?? task.state);
          item.runnable = !reason;
          item.blockedBy = reason ? [{ role: target.name, roleId: target.id, reason, ...(deliveryLabels[reason] && { detail: deliveryLabels[reason] }), ...(reason === "bridge-tools-missing" && bridgeToolsBlocker(target)) }] : [];
          item.deliveredAt = task.deliveredAt ?? null;
        }
        if (command === "dispatchPlan") {
          result.runnable = result.tasks.every((item) => item.runnable);
          result.blockedBy = result.tasks.flatMap((item) => item.blockedBy.map((blocker)=>({...blocker,taskId:item.taskId,ticket:item.key})));
        }
      }
      return result;
    });
    if (command === "rebindCommittedWork") return rebindResult(receipt, operationId);
    if (role?.kind === "controller" && ["dispatch", "dispatchPlan", "check"].includes(command))
      return { ...receipt, turnRule: CONTROLLER_TURN_RULE };
    if (role?.kind === "controller" && ["rework", "unblock", "redeliver", "insertSchedule", "answer",
      "supersede", "abandonTask", "releaseSchedule"].includes(command))
      return { ...controllerBoundary, ...receipt };
    return receipt;
  }
  hash(s, task) {
    if (!task.verification && task.sharedInputs?.length) verifySharedInputs(find(s.projects, task.projectId).root, task);
    return hashCandidate(s, task);
  }
  verifyAcceptance(s, task, adopt, git) {
    if (adopt && task.testMode) assertContractCurrent(s,task,true);
    let historicalCommit;
    if (task.verification) {
      historicalCommit = this.verifyScope(s, task, undefined, adopt, git).drift?.historicalCommit;
      assertDeliveryProof(s, task, true, historicalCommit);
    }
    if (task.batchId) this.verifyBatchReceipt(s, task, historicalCommit);
    verify(historicalCommit || this.hash(s, task) === task.candidate,
      "contract-invalid", "试用候选已变化，不能验收旧候选");
    return historicalCommit;
  }
  recordAcceptance(s, task, acceptance, operationId) {
    task.acceptance = acceptance;
    task.acceptedAt = acceptance.at;
    task.state = "accepted";
    const lessonIds = recordValidationLessons(s,task);
    if (lessonIds.length) this.store.event("knowledge.observed",{taskId:task.id,lessonIds});
    this.retire(s, task.id);
    this.store.event("task.accepted", { taskId: task.id, ...acceptance, ...(operationId && { operationId }) });
  }
  roundAcceptance(s, requirement) {
    const round = roundProgress(s.tasks, s.plannedTickets, requirement.id);
    if (round.state !== "ready") {
      for (const item of round.pending) {
        const ticket = item.taskId && s.tasks.find(row => row.id === item.taskId);
        if (ticket?.intervention) Object.assign(item, roundInterventionBlocker(ticket));
      }
      return round;
    }
    return withRoundGitHistory(() => this.verifyRoundTickets(s, requirement, round));
  }
  roundTrialTickets(s, requirementId) {
    return s.tasks.filter(task => task.requirementId === requirementId && task.state === "trial" && !releasedTaskScope(task));
  }
  verifyRoundTickets(s, requirement, round) {
    const steps = [], skipped = [];
    const tickets = this.roundTrialTickets(s, requirement.id);
    for (const task of tickets) {
      const ticket = { taskId: task.id, ticketKey: task.ticketKey ?? null };
      commandProgress({ phase: "round-acceptance", phaseDetail: "ticket-preconditions", ...ticket,
        checkedTickets: steps.length + skipped.length, totalTickets: tickets.length, scannedFiles: 0 });
      let git;
      try {
        if (task.testMode) assertContractCurrent(s,task,true);
        verify(!task.acceptance, "contract-invalid", "票据已有验收记录");
        const job = s.checkJobs.find(row => jobIncludes(row, task.id) && activeCheck(row));
        if (job) {
          const detail = `仍有在途或待对账检查 ${job.id}（${job.state}）`;
          skipped.push({ ...ticket, cause: "active-check", detail, reason: detail,
            nextAction: { command: "checkStatus", args: { taskId: task.id } } });
          continue;
        }
        const assignee = s.roles.find(member => member.id === task.assignee);
        const blockers = roundInputBlockers(task, assignee);
        if (blockers.length) {
          skipped.push({ ...ticket, ...blockers[0], reason: blockers.map(item => item.detail).join("；"), blockers });
          continue;
        }
        requireContract(task);
        commandProgress({ phaseDetail: "candidate-fingerprint" });
        const candidateAtClose = this.hash(s, task);
        let deliveryCommit;
        if (candidateAtClose !== task.candidate) {
          commandProgress({ phaseDetail: "frozen-delivery-receipts" });
          assertRoundDeliveryProof(s, task);
          if (task.batchId) {
            const job = find(s.checkJobs, task.batchReceiptId);
            verify(job.batchId === task.batchId && jobIncludes(job, task.id) && !job.receipt?.environmentFailure,
              "evidence-missing", "原交付的累计检查证据与票据不匹配或已失效");
            this.verifyFrozenBatchReceipt(task, job);
          }
        } else {
          if (task.verification) git = this.ownershipGit(s, task);
          commandProgress({ phaseDetail: "delivery-verification" });
          deliveryCommit = this.verifyAcceptance(s, task, false, git);
        }
        steps.push({ ...ticket, title: task.title, revision: task.revision, reportId: task.reports.at(-1)?.id,
          scheduleVersion: task.scheduleVersion ?? 0, candidate: task.candidate, candidateAtClose,
          ...(deliveryCommit && { deliveryCommit }), instructions: task.trialInstructions,
          expected: task.verification?.acceptance ?? [], limits: task.controllerEvidence?.limits ?? null });
      } catch (error) {
        if (error.verificationCode === "ownership-timeout") throw error;
        if (!error.verificationCode && !error.recordNotFound && !["ENOENT", "EACCES", "EPERM"].includes(error.code)) throw error;
        const blocked = { ...ticket, reason: error.message, detail: error.message, cause: error.verificationCode ?? error.code ?? "missing-record",
          nextAction: error.nextAction ?? { command: "diagnoseTask", args: { taskId: task.id } } };
        skipped.push(blocked);
        if (!error.nextAction && error.verificationCode === "evidence-missing") {
          commandProgress({ phaseDetail: "ticket-diagnostics", roundTicket: { skipped: blocked }, checkedTickets: steps.length + skipped.length });
          const diagnosis = this.diagnoseTask(s, task, git);
          if (diagnosis?.nextAction) blocked.nextAction = diagnosis.nextAction;
        }
      } finally {
        if (steps.at(-1)?.taskId === task.id || skipped.at(-1)?.taskId === task.id) {
          const roundTicket = steps.at(-1)?.taskId === task.id ? { step: steps.at(-1) } : { skipped: skipped.at(-1) };
          commandProgress({ roundTicket, checkedTickets: steps.length + skipped.length });
        }
      }
    }
    if (skipped.length) return { ...round, state: "blocked", checkedSteps: steps, skipped };
    const reviewId = createHash("sha256").update(JSON.stringify([requirement.id, steps])).digest("hex");
    const drifted = steps.filter(step => step.candidate !== step.candidateAtClose).map(step => step.ticketKey ?? step.taskId);
    return { ...round, reviewId, steps, drifted, afterUserAcceptance: { command: "closeRound",
      args: { requirementId: requirement.id, reviewId, ...(!drifted.length && { reason: "用户集中验收本轮汇总版本" }) },
      requiredParameters: drifted.length ? ["evidence", "reason", "confirmDrift"] : ["evidence"] } };
  }
  closeRound(s, role, args, operationId) {
    need(!role || role.kind === "controller" && (args.projectId === undefined || args.projectId === role.projectId),
      "仅工作台或本项目主控可整轮收口");
    const plan = args.planId === undefined ? null : find(s.plans, args.planId);
    need(!plan || args.requirementId === undefined || args.requirementId === plan.requirementId, "计划与本轮需求不一致");
    const requirementId = args.requirementId ?? plan?.requirementId;
    need(requirementId, "请指定本轮 requirementId，使用 roundAcceptance 取得整轮验收清单");
    const requirement = find(s.requirements, requirementId);
    need((!role || isController(role, requirement)) && (!args.projectId || requirement.projectId === args.projectId),
      "仅工作台或本项目主控可整轮收口");
    const evidence = text(args.evidence, "用户整轮试用验收记录");
    need(args.confirmDrift === undefined || typeof args.confirmDrift === "boolean", "confirmDrift 须为布尔值");
    const review = this.roundAcceptance(s, requirement);
    const nextAction = { command: "roundAcceptance", args: { requirementId } };
    const blocked = { state: "blocked", requirementId, accepted: [], skipped: review.skipped ?? [], pending: review.pending, nextAction };
    if (review.state !== "ready") return { ...blocked, reason: review.skipped?.[0]?.reason ??
      (review.pending.length ? "本轮仍有待派发、实施或汇总的票" : "本轮没有待验收的票") };
    if (args.reviewId !== review.reviewId) return { ...blocked, reason: "请重新查看本轮验收步骤，按最新清单与候选确认试用结果" };
    if (review.drifted.length && args.confirmDrift !== true)
      return { ...blocked, reason: "未确认候选漂移", drifted: review.drifted };
    const reason = review.drifted.length ? text(args.reason, "候选漂移成因") : undefined;
    const acceptedBy = role?.id ?? "ui", at = Date.now();
    const accepted = [];
    for (const { taskId, ticketKey, candidate, candidateAtClose, deliveryCommit } of review.steps) {
      const task = find(s.tasks, taskId);
      const acceptance = { evidence, acceptedBy, candidate, at, reviewId: review.reviewId,
        ...(deliveryCommit && { deliveryCommit }),
        ...(candidate !== candidateAtClose && { candidateAtClose, driftAccepted: true, driftReason: reason }) };
      this.recordAcceptance(s, task, acceptance, operationId);
      accepted.push({ taskId, ticketKey, candidate, candidateAtClose });
    }
    return { state: "accepted", requirementId, reviewId: review.reviewId, accepted, skipped: [], acceptedBy, at };
  }
  candidateFingerprint(s, task, eol) {
    return candidateFingerprint(find(s.projects, task.projectId).root, task, eol);
  }
  trialFingerprintScope(s, task, git) {
    const fail = (path, message) => {
      throw Object.assign(Error(message), { verificationCode: "contract-invalid", violations: [{ path, message }] });
    };
    const baseline = task.baseline;
    const oldEol = baseline?.fingerprintEol ?? "raw";
    if (!baseline || oldEol !== "raw" && oldEol !== "normalize" || baseline.fingerprintEol === fingerprintEol)
      fail("baseline.fingerprintEol", "试用票没有可续接的指纹口径差异");
    if (!task.verification || !task.candidate || releasedTaskScope(task))
      fail("candidate", "试用票缺少已冻结的候选或写入责任");
    const root = find(s.projects, task.projectId).root;
    const drift = baselineDrift(root, task, git, [...task.writes, ...readsFor(task)]);
    if (drift && (drift.blockingCondition || !drift.historyAdvance ||
        recordedBaselineChanges(root, task, s.plans.find(plan => plan.id === task.planId), git, drift).length)) {
      const path = git.branch !== baseline.branch ? "baseline.branch" : git.head !== baseline.head ? "baseline.head" : "baseline.index";
      fail(path, drift.blockingCondition ?? "Git HEAD 已离开冻结基线，须先处理提交漂移");
    }
    const pruned = committedOutsideBaseline(root, task, drift, git);
    try { assertOutsideScope(root, task, this.foreignWrites(s, task), git, pruned); }
    catch (error) { fail("baseline.other", error.message); }
    if (this.candidateFingerprint(s, task, oldEol) !== task.candidate)
      fail("candidate", "写集或候选输入已变化，原口径下无法证明试用候选与当前内容一致");
    if (s.checkJobs.some(job => jobIncludes(job, task.id) && activeCheck(job)))
      fail("checkJobs", "原票还有活动检查，须先完成或对账");
    for (const peer of s.tasks) {
      if (peer.id === task.id || peer.projectId !== task.projectId || !activeScope(peer)) continue;
      const conflict = this.scopeConflict(s, task, peer);
      if (conflict || peer.assignee === task.developerId)
        fail("schedule", conflict?.message ?? `开发成员仍负责 ${peer.ticketKey ?? peer.id}，请在该责任结束后续接`);
    }
    const batch = task.batchId && find(s.validationBatches, task.batchId);
    if (batch?.taskIds.some(id => find(s.tasks, id).state === "accepted"))
      fail("batch", "批次已有用户已验收票，须保留原批次并通过后继票处理");
    const redChecks = task.verification.checks.filter(check => check.stage === "red");
    if (!redChecks.length) fail("verification.checks", "试用票没有冻结的红检查");
    const convert = previous => {
      let snapshot;
      try { snapshot = convertImplementationBaseline(root, task, previous, oldEol); }
      catch (error) { fail("baseline.sources", "无法读取原取红实现快照：" + error.message); }
      if (!snapshot) fail("baseline.sources", "工作树和 Git 快照均无法证明原取红实现指纹，须先找回原快照");
      return snapshot;
    };
    const snapshot = convert(baseline);
    const redSnapshot = task.redBaseline && { ...task.redBaseline, ...convert(task.redBaseline) };
    return { oldEol, root, snapshot, redSnapshot, batch, redChecks, drift };
  }
  realignTrialFingerprint(s, task, args, role) {
    const git = this.ownershipGit(s, task);
    const { oldEol, root, snapshot, redSnapshot, batch, redChecks, drift } = this.trialFingerprintScope(s, task, git);
    const reason = text(args.reason, "续接口径原因");
    if (args.expectedHead !== undefined) assertCommitReference(args.expectedHead, git.head, "expectedHead");
    const current = this.ownershipGit(s, task);
    verify(current.head === git.head && current.branch === git.branch && current.index === git.index &&
      JSON.stringify(current.dirty) === JSON.stringify(git.dirty) && this.candidateFingerprint(s, task, oldEol) === task.candidate,
      "contract-invalid", "续接核对期间 Git 或原候选已变化，请重新运行 diagnoseTask");
    const prunedOutside = this.pruneOutside(s, task, current);
    if (drift) verify(this.advanceScope(s, task, { ...current, drift }), "contract-invalid", "票外文件仍有工作区版本，须先确认归属");
    const other = convertOutsideBaseline(root, task, current);
    const at = Date.now();
    const checks = task.verification.checks;
    const invalidatedChecks = [...new Set([...checks.map(check => check.id), ...(batch ? [batch.check.id] : [])])];
    for (const job of s.checkJobs)
      if (jobIncludes(job, task.id) && job.state === "passed" && !job.invalidated) job.invalidated = true;
    if (batch) {
      batch.state = "waiting";
      for (const id of batch.taskIds) {
        const peer = find(s.tasks, id);
        if (id !== task.id && ["ready", "trial"].includes(peer.state) && peer.baseline?.fingerprintEol === fingerprintEol)
          Object.assign(peer, { state: "waiting_batch", trialInstructions: null, controllerEvidence: null });
      }
      delete task.batchReceiptId;
    }
    Object.assign(task.baseline, snapshot, { fingerprintEol, other });
    if (redSnapshot) task.redBaseline = redSnapshot;
    (task.fingerprintEolHistory ??= []).push({ from: oldEol, to: fingerprintEol, at });
    task.revision++;
    task.scheduleVersion = (task.scheduleVersion ?? 0) + 1;
    const nextAction = { command: "check", args: { taskId: task.id, checkId: redChecks[0].id } };
    Object.assign(task, { state: "waiting_verification", assignee: task.developerId, candidate: null, controllerEvidence: null,
      trialInstructions: null, deliveredAt: null, reviewDeliveredAt: null, reportedAt: null,
      fingerprintRecovery: true, waitReason: "口径已续接，等待责任开发重取红绿证据并交付", reworkReason: reason });
    this.recordContract(s, task, false, null, at);
    this.retire(s, task.id);
    this.notice(s, task.developerId, dispatchNotice(task), `口径已切换，请按新口径重跑 ${redChecks[0].id}：先核对并恢复原取红实现快照，保留测试；执行 check ${JSON.stringify(nextAction.args)}。取红后恢复候选实现，重跑候选检查，再 report 重新交付。`, task.id);
    const receipt = { state: "stored", cipherRealigned: true, taskId: task.id, previousFingerprintEol: oldEol,
      newFingerprintEol: fingerprintEol, invalidatedChecks, nextAction,
      ...(args.pruneOutside === true && { prunedOutside,
        ...(!prunedOutside.length && { pruneOutsideReason: "没有可证明已收口、可从票外基线移除的文件" }) }) };
    this.store.event("fingerprint.realign", { ...receipt, by: role.id, at, reason });
    return receipt;
  }
  questionScope(s, task, question) {
    return question.scope ?? s.roles.find(role => role.id === question.from)?.kind ??
      (question.from === task.developerId ? "developer" : null);
  }
  blockingQuestions(s, task, scope) {
    const ownerId = scope === "developer" ? task.developerId : task.assignee;
    return task.questions.filter(question => !question.answer && question.blocking === true &&
      question.from === ownerId && this.questionScope(s, task, question) === scope);
  }
  assertQuestionsAnswered(s, task, scope) {
    const pending = this.blockingQuestions(s, task, scope);
    if (pending.length) {
      const message = "当前责任有待答复的阻塞问题：" + pending.map(q => q.text).join("、");
      throw Object.assign(Error(message), { verificationCode: "contract-invalid",
        violations: pending.map(q => ({ path: `questions.${q.id}`, message: q.text, ownerRole: "controller",
          remedy: { command: "answer", args: { taskId: task.id, questionId: q.id },
            requiredParameters: ["text"] } })) });
    }
  }
  resumeSilentTask(s, task, role, reason) {
    need(isController(role, task), "仅本项目主控可 resumeTask");
    need(task.state==="paused" || !waitingOwner(s,task),"请核对 pendingApprovals，等待本人确认期间不能重投");
    need(!task.readSuspension, "原票已临时让出读取，请先核对补票交付或撤销让出");
    need(activeTaskIntervention(task)?.mode !== "stop", "停写请求正在收口，请先用 diagnoseTask 核对");
    need(!s.checkJobs.some(job => jobIncludes(job, task.id) && activeCheck(job)), "原票仍有未完成检查，请等检查收口");
    const stage = task.pausedFrom ?? task.state;
    if (stage !== "waiting_verification" || !recoveringFingerprint(task)) {
      if (["reviewing", "waiting_review", "waiting_verification", "ready", "trial"].includes(stage))
        verify(task.candidate, "evidence-missing", "原阶段须有同候选的交付报告才可恢复");
      const scope = task.baseline && this.verifyScope(s, task, undefined, true);
      if (task.candidate && task.verification)
        assertDeliveryProof(s, task, ["ready", "trial"].includes(stage), scope?.drift?.historicalCommit);
    }
    if (["assigned", "paused", "rework"].includes(stage))
      this.assertQuestionsAnswered(s, task, "developer");
    const member = s.roles.find(item => item.id === task.assignee);
    const turnId = member && memberStall(s, member, Date.now(), this.execution);
    if (turnId && !releasedTaskScope(task) && ["assigned", "rework", "reviewing"].includes(task.state)) {
      const notice = this.notice(s, member.id, `resume:${task.id}:${task.scheduleVersion ?? 0}:${turnId}`,
        "主控要求沿原票续接：" + reason, task.id);
      return { state: "stored", taskId: task.id, scheduleVersion: task.scheduleVersion, recoveredBy: "resume",
        delivery: this.messageDelivery(s, { to: member.id }, notice) };
    }
    if (task.pausedFrom === "reviewing") task.pausedFrom = "waiting_review";
    const result = resumeTask(s, task, role, reason);
    for (const notice of s.notices)
      if (notice.taskId === task.id && (isCheckRevisionNotice(notice) || /^(dispatch|review|check|owner-silent|delivery-blocked):/.test(notice.key)))
        notice.readAt ??= Date.now();
    if (task.state === "waiting_verification") {
      const member = recoveringFingerprint(task) ? task.developerId : role.id;
      this.notice(s, member, `verification-resume:${task.id}:${task.scheduleVersion}`,
        "原票待按冻结检查续接：" + task.title, task.id);
    }
    return result;
  }
  sourceInput(root, task, eol = fingerprintEol) {
    return fingerprint(root, task.writes, task.verification.testWrites, undefined, { eol });
  }
  taskTimes(s, task, now = Date.now()) {
    const elapsed = since => since == null ? null : Math.max(0, now - since);
    let lastCheck = 0, checkQueueMs = 0;
    for (const job of s.checkJobs) {
      if (!jobIncludes(job, task.id)) continue;
      lastCheck = Math.max(lastCheck, job.finishedAt ?? job.startedAt ?? job.createdAt ?? 0);
      checkQueueMs += checkQueueDuration(job, now);
    }
    return { elapsedSinceDeliveryMs: elapsed(task.firstDeliveredAt ?? task.deliveredAt),
      elapsedSinceLastCheckMs: lastCheck ? elapsed(lastCheck) : null,
      blockedOnContractMs: (task.contractBlockedMs ?? 0) + (elapsed(task.contractBlockedSince) ?? 0),
      waitTimings: waitTimings(task, checkQueueMs, now) };
  }
  recordContract(s, task, blocked, drift, now = Date.now()) {
    if (blocked) task.contractBlockedSince ??= now;
    else if (task.contractBlockedSince !== undefined) {
      task.contractBlockedMs = (task.contractBlockedMs ?? 0) + Math.max(0, now - task.contractBlockedSince);
      delete task.contractBlockedSince;
    }
    if (!drift?.from || !drift.to || drift.from === drift.to) return;
    const lead = controller(s, task.projectId);
    if (!lead) return;
    const key = `git-drift:${task.id}:${drift.from}:${drift.to}`;
    const suppressed = !blocked && !drift.blockingCondition && drift.conflicts?.length === 0 && Boolean(drift.historyAdvance);
    const existing = s.notices.find(notice => notice.roleId === lead.id && notice.key === key);
    if (existing) {
      if (suppressed && !existing.suppressed && existing.drift?.conflicts?.length === 0) {
        Object.assign(existing, { suppressed: true, actionable: false,
          summary: `${task.ticketKey ?? task.id} · Git 提交前移（仅提示）：${JSON.stringify(existing.drift)}` });
      }
      return;
    }
    let commits;
    if ([drift.from, drift.to].every(head => /^[a-f0-9]{40,64}$/.test(head))) {
      try {
        const root = find(s.projects, task.projectId).root;
        commits = readGit(root, ["log", "--format=%H", "--max-count=100", `${drift.from}..${drift.to}`, "--"]).trim().split(/\r?\n/).filter(Boolean);
        if (!commits.length) return;
      } catch {}
    }
    const details = { from: drift.from, to: drift.to, committedBetween: drift.committedBetween,
      conflicts: drift.conflicts, ...(commits && { commits }), origin: "unattributed" };
    const label = suppressed ? "Git 提交前移（仅提示）" : "Git 提交漂移（提交者未知）";
    const notice = this.notice(s, lead.id, key, `${task.ticketKey ?? task.id} · ${label}：${JSON.stringify(details)}`, task.id);
    if (suppressed) Object.assign(notice, { suppressed: true, actionable: false });
    notice.drift = details;
    this.store.event("git.drift", { taskId: task.id, ...details });
  }
  foreignWrites(s, task) {
    return this.foreignWriteOwners(s, task).flatMap(({ writes }) => writes);
  }
  foreignWriteOwners(s, task) {
    return s.tasks.filter((peer) => !releasedTaskScope(peer) && peer.id !== task.id && peer.projectId === task.projectId && peer.admittedAt &&
      (peer.admittedAt >= (task.admittedAt ?? Date.now()) || occupied(peer) || task.concurrentPeers?.includes(peer.id)))
      .map(peer => {
        const origin = `票 ${peer.ticketKey ?? peer.id}`;
        assertPaths(peer.writes, `${origin}.writes`);
        const historicalWrites = (peer.scheduleHistory ?? []).flatMap((record, index) => {
          const writes = record?.previous?.writes ?? [];
          assertPaths(writes, `${origin}.scheduleHistory[${index}].previous.writes`);
          return writes;
        });
        return { taskId: peer.id, ticketKey: peer.ticketKey, writes: [...peer.writes, ...historicalWrites] };
      });
  }
  outsideOwnership(s, task, file, git, capture = false) {
    if (overlaps([file], git.protectedInputs ?? git.protectedPaths)) return { file, reason: "protected-input" };
    if (!git.dirty.includes(file)) return { file, reason: "not-dirty" };
    const peers = s.tasks.filter(peer => peer.projectId === task.projectId && peer.id !== task.id &&
      !releasedTaskScope(peer) && coversPath(peer.writes, file));
    const candidates = peers.filter(peer => (activeScope(peer) || ["queued", "trial", "ready"].includes(peer.state)) &&
      (peer.state !== "queued" || coversPath(peer.ownedDirty ?? [], file) ||
        coversPath(peer.retainedWrites ?? [], file)));
    const root = find(s.projects, task.projectId).root;
    try {
      const digests = Object.create(null);
      let bytes;
      const raw = fingerprint(root, [file], [], undefined, { eol: "raw", fileDigests: digests,
        onFileBytes: (relative, content) => { if (relative === file) bytes = content; } });
      if (!bytes) return { file, reason: "vanished" };
      const snapshotAt = Date.now();
      const eol = task.baseline?.fingerprintEol ?? "raw";
      const snapshot = capture ? { raw,
        normalized: eol === "raw" ? raw : fingerprintEntries([file], [], undefined, { eol, rawPaths: [] }, () => bytes) } : {};
      return { file, sha256: digests[file], snapshotAt, ...snapshot, unowned: !peers.some(peer => activeScope(peer) ||
          ["trial", "ready", "waiting_batch"].includes(peer.state)) && !candidates.length,
        candidates: candidates.map(peer => ({ taskId: peer.id, ticketKey: peer.ticketKey, state: peer.state })) };
    } catch { return { file, reason: "vanished" }; }
  }
  canConfirmForeignDirty(s, task) {
    return Boolean(task.baseline && !releasedTaskScope(task) &&
      (["queued", "paused", "assigned", "rework"].includes(task.state) ||
        task.testMode && task.state==="trial" && task.deliveryVerification && task.controllerEvidence?.candidate===task.candidate) &&
      !s.checkJobs.some(job => jobIncludes(job, task.id) && activeCheck(job)));
  }
  foreignDirtyPause(task) {
    if (!task.baseline || releasedTaskScope(task) ||
        !["reviewing", "changes_requested", "trial"].includes(task.state)) return;
    return { command: "rework", args: { taskId: task.id, adjustScope: true, reason: "暂停原票以重新核对票外文件归属" },
      ownerRole: "controller" };
  }
  confirmForeignDirty(s, task, args, role) {
    if (!this.canConfirmForeignDirty(s, task)) {
      const pending = s.checkJobs.some(job => jobIncludes(job, task.id) && activeCheck(job));
      const nextAction = !pending && this.foreignDirtyPause(task);
      const message = "确认票外归属须在待准入、暂停或开发阶段，且无在途检查。";
      if (nextAction) throw Object.assign(Error(message + "由主控用 rework {adjustScope:true} 暂停原票，再用 diagnoseTask 核对最新归属并执行 confirmForeignDirty。"),
        { verificationCode: "contract-invalid", nextAction });
      throw Error(message + "用 diagnoseTask 核对当前可执行动作");
    }
    const reason = text(args.reason, "确认票外归属依据");
    const git = this.ownershipGit(s, task);
    assertCommitReference(args.expectedHead, git.head, "expectedHead");
    verify(git.branch === task.baseline.branch && git.branch !== "HEAD" && git.indexClean, "contract-invalid",
      "确认票外归属须在原分支且暂存区干净");
    const entries = field => Object.entries(verify(args[field] === undefined ? {} :
      args[field] && typeof args[field] === "object" && !Array.isArray(args[field]) && args[field],
    "contract-invalid", `${field} 须为对象`));
    const strict = entries("confirmForeignDirty");
    const byOwnership = entries("confirmByOwnership");
    const byTask = entries("byTask");
    verify(strict.length + byOwnership.length <= 20 && strict.length + byOwnership.length + byTask.length > 0,
      "contract-invalid", "逐文件最多确认 20 项，至少提供一种确认方式");
    const declared = new Map();
    for (const [mode, entries] of [["sha256", strict], ["ownership", byOwnership]]) {
      for (const [path, claim] of entries) {
        const [file] = scopePaths([path]);
        verify(!declared.has(file.toLowerCase()), "contract-invalid", "同一文件只可声明一种确认方式：" + file);
        declared.set(file.toLowerCase(), { file, claim, mode });
      }
    }
    for (const [taskId, included] of byTask) {
      const peer = s.tasks.find(peer => peer.id === taskId && peer.id !== task.id && peer.projectId === task.projectId && !releasedTaskScope(peer));
      verify(peer && included === true, "contract-invalid", "byTask 须指定同项目未释放责任的其他票并设为 true：" + taskId);
      for (const file of git.dirty) {
        if (!coversPath(peer.writes, file) || overlaps([file], git.protectedPaths)) continue;
        const previous = declared.get(file.toLowerCase());
        verify(!previous || previous.claim?.taskId === taskId, "contract-invalid", "同一文件声明了多个责任票：" + file);
        if (!previous) declared.set(file.toLowerCase(), { file, claim: { taskId }, mode: "ownership" });
      }
    }
    verify(declared.size, "contract-invalid", "所选责任票没有可确认的票外改动");
    if (task.state==="trial") {
      verify(git.head===task.baseline.head && this.hash(s,task)===task.candidate,"contract-invalid","候选已变化，请先核对技术交付");
      assertRoundDeliveryProof(s,task);
    }
    const outside = new Map(task.baseline.other);
    const confirmed = [], rejected = [];
    const missing = strict.some(([, claim]) => claim?.deleted === true) ? new Map(missingOutsideBaseline(find(s.projects, task.projectId).root, task, git)) : new Map();
    const retired = [];
    const raw = new Map(Object.entries(task.baseline.confirmedForeignDirty ?? {}));
    const peerOwners = new Map(Object.entries(task.baseline.confirmedForeignOwners ?? {}));
    for (const { file, claim, mode } of declared.values()) {
      if (claim?.deleted === true) {
        if (mode === "sha256" && claim.taskId === null && claim.sha256 === undefined && missing.has(file)) {
          retired.push([file, missing.get(file)]);
          confirmed.push({ file, taskId: null, mode: "deleted", attributed: "deleted" });
        } else rejected.push({ file, reason: "unsafe-missing-path" });
        continue;
      }
      const observation = this.outsideOwnership(s, task, file, git, true);
      const { candidates = [], sha256, snapshotAt } = observation;
      const ownerMatches = claim?.taskId === null ? mode === "sha256" && observation.unowned :
        candidates.some(peer => peer.taskId === claim?.taskId);
      const failure = observation.reason ?? (!ownerMatches ? "unknown-owner" :
        mode === "sha256" && sha256 !== claim?.sha256 ? "sha-mismatch" : null);
      if (failure) {
        rejected.push({ file, reason: failure, expected: sha256 ?? null, submitted: claim?.sha256 ?? null, candidates });
        continue;
      }
      outside.set(file, observation.normalized);
      raw.set(file, observation.raw);
      if (mode === "ownership") peerOwners.set(file, claim.taskId);
      else peerOwners.delete(file);
      confirmed.push({ file, taskId: claim.taskId, sha256, snapshotAt, mode, ...(claim.taskId === null && { attributed: "unowned" }) });
    }
    if (!confirmed.length) throw Object.assign(Error("票外文件确认失败：" + rejected.map(item =>
      `${item.file} · ${item.reason}${item.reason === "sha-mismatch" ? "（文件已变化）" : ""}`).join("；")),
    { verificationCode: "contract-invalid", rejected });
    task.baseline.other = [...outside];
    task.baseline.confirmedForeignDirty = Object.fromEntries(raw);
    if (task.digestDiagnosis?.registrationPause) delete task.digestDiagnosis;
    if (peerOwners.size) task.baseline.confirmedForeignOwners = Object.fromEntries(peerOwners);
    else delete task.baseline.confirmedForeignOwners;
    this.retireMissingOutside(task, git, [], retired);
    rememberFileVersions(find(s.projects, task.projectId), confirmed, git.branch, git.head, () => this.legacyFileVersions(s, task.projectId));
    delete task.preflightFailure;
    if (!rejected.length && task.testMode) this.recordContract(s,task,false);
    if (enhanced(task) && !rejected.length) for (const question of task.questions) {
      const issue=question.ownershipIssue;
      if (issue && issue.revision===task.revision && issue.schedule===(task.scheduleVersion??0) &&
          issue.head===git.head && issue.files.every(([file,sha])=>confirmed.some(c=>c.file===file && c.sha256===sha)))
        question.ownershipConfirmed=true;
    }
    const mode = confirmed.every(item => item.mode === confirmed[0].mode) ? confirmed[0].mode : "mixed";
    this.store.event("baseline-foreign-ownership-confirmed", { taskId: task.id, head: git.head, by: role.id, reason, mode, confirmed, rejected });
    return { state: "stored", taskId: task.id, confirmed, rejected };
  }
  pruneOutside(s, task, git) {
    const root = find(s.projects, task.projectId).root;
    const drift = baselineDrift(root, task, git, [...task.writes, ...readsFor(task)]);
    verify(!drift?.gitBlocker, "contract-invalid", drift?.gitBlocker);
    const missing = this.retireMissingOutside(task, git);
    const pruned = committedOutsideBaseline(root, task, drift, git);
    assertOutsideScope(root, task, this.foreignWrites(s, task), git, pruned);
    const removed = new Set(pruned.map(([file]) => file));
    task.baseline.other = task.baseline.other.filter(([file]) => !removed.has(file));
    this.auditOutsidePrune(task, drift, pruned);
    return [...missing, ...removed];
  }
  retireMissingOutside(task, git, protectedPaths = [], confirmedEntries) {
    const entries = confirmedEntries ?? missingOutsideBaseline(git.ownershipRoot, task, git, protectedPaths);
    if (!entries.length) return [];
    const removed = new Set(entries.map(([file]) => file));
    const baseline = task.baseline;
    baseline.other = baseline.other.filter(([file]) => !removed.has(file));
    for (const field of ["confirmedForeignDirty", "confirmedForeignOwners"]) {
      if (baseline[field]) {
        baseline[field] = Object.fromEntries(Object.entries(baseline[field]).filter(([file]) => !removed.has(file)));
        if (!Object.keys(baseline[field]).length) delete baseline[field];
      }
    }
    this.store.event("baseline-other-auto-pruned", { taskId: task.id, head: git.head, removed: entries,
      reason: confirmedEntries ? "confirmed-absent" : "missing-untracked-unclaimed", remainingOutsidePaths: baseline.other.length });
    return [...removed];
  }
  auditOutsidePrune(task, drift, entries) {
    if (entries.length) this.store.event("baseline-other-pruned", {
      taskId: task.id, from: drift?.from ?? task.baseline.sourcesHead ?? task.baseline.head,
      to: drift?.to ?? task.baseline.head, removed: entries,
      remainingOutsidePaths: task.baseline.other.length, preservedSources: task.baseline.sources,
    });
  }
  advanceScope(s, task, git, audit = {}) {
    this.retireMissingOutside(task, git);
    const drift = git.drift;
    if (!drift || drift.historicalCommit) return;
    this.recordContract(s, task, false, drift);
    if (drift.from === drift.to) return;
    const old = task.baseline;
    const root = find(s.projects, task.projectId).root;
    const pruned = committedOutsideBaseline(root, task, drift, git);
    const removed = new Set(pruned.map(([file]) => file));
    const committed = new Set(drift.committedBetween.map(file => file.toLowerCase()));
    // Retain the comparison point while a previously dirty path has another local version.
    if (old.other.some(([file]) => committed.has(file.toLowerCase()) && !removed.has(file) && !git.matchesFileVersion?.(file))) return false;
    task.baseline = { ...old, head: git.head, index: git.index,
      sourcesHead: old.sourcesHead ?? old.head, deliveryBase: old.deliveryBase ?? old.head,
      evidenceBase: evidenceBase(task), other: old.other.filter(([file]) => !removed.has(file)) };
    (task.scheduleHistory ??= []).push({ previous: { writes: [...task.writes], baseline: old },
      historyAdvance: { from: drift.from, to: drift.to, ...(drift.candidateEquivalent && { candidateEquivalent: true, conflicts: drift.conflicts }) },
      at: Date.now(), ...audit });
    this.auditOutsidePrune(task, drift, pruned);
    return true;
  }
  blockedReportAction(task, blocker) {
    return { command: "report", args: { taskId: task.id, outcome: "blocked", summary: "契约校验阻塞，保留当前文件",
      blocker, dimensions: Object.fromEntries(["requirements", "implementation", "system"]
        .map(axis => [axis, { state: "unverified", evidence: "未完成验证：" + blocker }])) } };
  }
  leadCheckRevisionAction(task, check) {
    return { command: "reviseSchedule", ownerRole: "controller",
      args: { taskId: task.id, reviseLeadCheck: { checkId: check.id, candidate: task.candidate,
        expectedRecipe: leadCheckRevisionToken(task, check) } },
      requiredParameters: ["reason", "reviseLeadCheck.replacement"],
      message: "核对失败是否源于探针自身。确认误判后，以原验收条款的可观察结果修订探针。" };
  }
  probeReviewAction(task, review, amendment) {
    return { command: "review", ownerRole: "reviewer", ownerId: review.reviewerId,
      args: { taskId: task.id, candidate: task.candidate, recheckCandidate: true, leadCheckRevisionId: amendment.id } };
  }
  reviseLeadCheck(s, task, args, role) {
    verify(Object.keys(args).every(field => ["taskId", "reason", "reviseLeadCheck"].includes(field)),
      "contract-invalid", "主控探针修订须单独执行");
    const priorReview = probeContractReview(task);
    verify(task.verification && task.candidate && !releasedTaskScope(task) &&
      (task.state === "waiting_verification" || priorReview), "contract-invalid",
      "仅已交付且待主控检查，或原审查仅有契约异议的候选可修订探针");
    verify(!s.checkJobs.some(job => jobIncludes(job, task.id) && activeCheck(job)),
      "contract-invalid", "须先收口或对账原票的在途检查");
    const revision = args.reviseLeadCheck;
    verify(revision && typeof revision === "object" && revision.candidate === task.candidate &&
      Object.keys(revision).every(field => ["checkId", "candidate", "expectedRecipe", "replacement"].includes(field)),
      "contract-invalid", "请引用当前候选及诊断中的探针配方摘要");
    const frozen = task.verification;
    const previous = frozen.checks.find(check => check.id === revision.checkId && leadCheck(check));
    verify(previous, "contract-invalid", "只能修订原票冻结的主控探针");
    verify(revision.expectedRecipe === leadCheckRevisionToken(task, previous),
      "contract-invalid", "原探针配方已变化，请重新 diagnoseTask 核对");
    const replacement = revision.replacement;
    verify(replacement && typeof replacement === "object" && !Array.isArray(replacement) && Object.keys(replacement).length &&
      Object.keys(replacement).every(field => leadCheckReplacementFields.includes(field)),
      "contract-invalid", "探针编号、阶段、AC 覆盖和资源保持冻结，仅可调整 argv、inputs、timeoutMs、expectedOutput、failureOutput");
    const reason = text(args.reason, "探针误判及对应原验收条款的修订理由");
    const proposed = { ...previous, ...replacement };
    const oldScope = [...task.writes, ...task.reads, ...previous.inputs];
    verify(Array.isArray(proposed.inputs) && scopePaths(proposed.inputs).every(file => coversPath(oldScope, file)),
      "contract-invalid", "探针输入须落在原探针输入或原票读写范围");
    const root = find(s.projects, task.projectId).root;
    const warnings = [];
    const cleanCheck = check => Object.fromEntries(Object.entries(check).filter(([field, value]) =>
      !(["expectedOutput", "failureOutput"].includes(field) && (value === "" || value == null)) && field !== "derivedFrom"));
    const contract = readVerification({ ...frozen, checks: frozen.checks.map(check => cleanCheck(check === previous ? proposed : check)) },
      { root, writes: task.writes, risk: task.risk, warnings, automationVersion:task.automationVersion });
    const revised = contract.checks.find(check => check.id === previous.id);
    assertHeadlessCheck(root,revised,headlessPolicy(task,this.execution?.projects?.[task.projectId]?.headlessCommands,
      find(s.projects,task.projectId).screenPreference));
    verify(!sameCheckRecipe(previous, revised), "contract-invalid", "新旧探针配方相同");
    assertDeliveryProof(s, task);
    const updated = { ...task, verification: { ...frozen, checks: frozen.checks.map(check => check === previous ? revised : check) } };
    this.verifyScope(s, updated, role, true);
    verify(this.hash(s, updated) === task.candidate, "contract-invalid", "新探针须继续核验同一交付候选");
    const invalidated = s.checkJobs.filter(job => job.taskId === task.id && job.check?.id === previous.id && !job.invalidated);
    const at = Date.now();
    const audit = { id: id(), checkId: previous.id, candidate: task.candidate, previous, revised,
      invalidatedJobIds: invalidated.map(job => job.id), ...(priorReview && { reviewId: priorReview.id }) };
    for (const job of invalidated) job.invalidated = { at, reason, by: role.id, leadCheckRevisionId: audit.id };
    task.verification = updated.verification;
    (task.scheduleHistory ??= []).push({ reason, by: role.id, at, leadCheckRevision: audit });
    this.store.event("checks.lead-revised", { taskId: task.id, reason, by: role.id, at, ...audit });
    const nextAction = priorReview ? this.probeReviewAction(task, priorReview, audit) :
      { command: "check", args: { taskId: task.id, checkId: revised.id } };
    if (priorReview) this.notice(s, priorReview.reviewerId, `probe-review:${audit.id}`,
      "原候选的主控探针已修订，请核对原异议并提交 review " + JSON.stringify(nextAction.args), task.id);
    return { state: "stored", taskId: task.id, leadCheckRevision: audit, nextAction, warnings };
  }
  registerPreparationBudgets(s, task, args, role) {
    const approval = task.checkRevisionApproval;
    const job = s.checkJobs.find(item => item.id === approval.preparationJobId);
    const proposal = verify(preparationRevision(s, task, job), "contract-invalid",
      "预算修订依据已失效。执行 diagnoseTask 核对原检查");
    verify(args.browserE2E === undefined && args.resources === undefined, "contract-invalid",
      "预算授权仅调整 timeoutMs。用 reviseSchedule {allowCheckRevision:true} 单独授权其他检查修订");
    const root = find(s.projects, task.projectId).root;
    const { git, requiresRebind } = this.checkRevisionScope(s, task, role, root, false);
    const before = task.verification;
    const proposed = new Map(list(args.checks, "开发检查").map(check => {
      verify(check && typeof check === "object" && (check.preSteps === undefined || (
        Array.isArray(check.preSteps) && check.preSteps.every(step => step && typeof step === "object")
      )), "contract-invalid", "预算修订配方无效。按授权回执提交完整的 registerChecks 参数");
      return [check.id, check];
    }));
    const permitted = new Map(proposal.registration.args.checks.map(check => [check.id, check]));
    const validBudget = (value, previous) => Number.isSafeInteger(value) && value >= previous && value <= 3600000;
    const changed = [];
    const checks = before.checks.map(check => {
      if (leadCheck(check)) return check;
      const revision = proposed.get(check.id);
      const allowed = permitted.get(check.id);
      const budgetOnly = revision && sameCheckRecipe(checkWithoutBudgets(check), checkWithoutBudgets(revision)) &&
        validBudget(revision.timeoutMs, check.timeoutMs) && (check.preSteps ?? []).every((step, index) =>
          validBudget(revision.preSteps[index].timeoutMs, step.timeoutMs));
      verify(budgetOnly, "contract-invalid", `预算授权只允许提高冻结配方超时：${check.id}。按 reviseSchedule 授权回执中的 registerChecks 调用`);
      if (revision.timeoutMs !== check.timeoutMs || check.preSteps?.some((step, index) => step.timeoutMs !== revision.preSteps[index].timeoutMs)) {
        verify(allowed.timeoutMs !== check.timeoutMs || check.preSteps?.some((step, index) => step.timeoutMs !== allowed.preSteps[index].timeoutMs),
          "contract-invalid", `检查 ${check.id} 未获本次预算调整授权。按授权回执提交`);
        changed.push(check.id);
      }
      return { ...check, timeoutMs: revision.timeoutMs, ...(check.preSteps && { preSteps: check.preSteps.map((step, index) =>
        ({ ...step, timeoutMs: revision.preSteps[index].timeoutMs })) }) };
    });
    verify(proposed.size === permitted.size && args.checks.length === permitted.size && changed.includes(job.check.id),
      "contract-invalid", "须提交全套冻结开发检查并提高超时检查的预算。按授权回执执行 registerChecks");
    const retained = new Set(task.budgetReceiptIds ?? []);
    for (const record of s.checkJobs)
      if (record.taskId === task.id && record.state === "passed" && !record.invalidated &&
          before.checks.some(check => changed.includes(check.id) && check.id === record.check.id && sameCheckRecipe(check, record.check)))
        retained.add(record.id);
    task.budgetReceiptIds = [...retained];
    task.verification = { ...before, checks };
    task.scheduleVersion = (task.scheduleVersion ?? 0) + 1;
    delete task.checkRevisionApproval;
    const audit = { previous: { verification: before }, approval: { ...approval, consumedAt: Date.now() }, budgetChangedChecks: changed,
      reason: text(args.reason, "预算修订依据"), by: role.id, at: Date.now() };
    (task.scheduleHistory ??= []).push(audit);
    this.store.event("checks.budget-revised", { taskId: task.id, ...audit });
    return { state: "stored", taskId: task.id, budgetChangedChecks: changed,
      ...this.finishCheckRevision(s, task, git, requiresRebind, "检查预算修订已登记") };
  }
  deliveredScheduleError(task, message) {
    const nextAction = { command: "rework", args: { taskId: task.id, adjustScope: true, reason: "重新核对调度与冻结证据" } };
    throw Object.assign(Error(`${message}。先执行 rework ${JSON.stringify(nextAction.args)}，再用 reviseSchedule 调整范围。修改 AC 时，用 abandonTask 或 supersede 处理原票，并用 dispatchPlan 登记后继票。`),
      { verificationCode: "contract-invalid", nextAction });
  }
  refreshTicketSource(s, task, args, role) {
    verify(!releasedTaskScope(task) && ticketSourceReviewStates.includes(task.state),
      "contract-invalid", recoveryHint(s, task));
    if (!Object.keys(args).every(key => ["taskId", "reason", "refreshSourceDigest", "expectedSourceDigest", "writes"].includes(key)) ||
        args.writes !== undefined && JSON.stringify(args.writes) !== JSON.stringify(task.writes))
      this.deliveredScheduleError(task, "票面摘要对账只接受原写集及诊断参数");
    const reason = text(args.reason, "票面对账依据");
    const root = find(s.projects, task.projectId).root;
    const live = ticketSourceObservation(root, task, this.ownershipGit(s, task));
    verify(live?.digest && !live.staged && args.expectedSourceDigest === live.digest, "contract-invalid",
      `票面已变化或无法核对。执行 diagnoseTask ${JSON.stringify({taskId:task.id})} 获取当前摘要及命令`);
    const audit = { file: live.source.file, frozenDigest: live.source.digest, previousDigest: live.expected,
      digest: live.digest, by: role.id, reason, at: Date.now() };
    if (live.digest !== live.expected) {
      task.ticketSourceReview = audit;
      this.store.event("ticket.source-reviewed", { taskId: task.id, ...audit });
    }
    return { state: "applied", taskId: task.id, taskState: task.state, frozenContractPreserved: true,
      ticketSourceReview: task.ticketSourceReview ?? audit };
  }
  reviseDeliveredSchedule(s, task, args, role) {
    if (releasedTaskScope(task) || !Object.keys(args).every(key => ["taskId", "reason", "reads", "after"].includes(key)) ||
        args.reads === undefined && args.after === undefined)
      this.deliveredScheduleError(task, `当前状态 ${task.state} 只允许票面对账和保持原证据的 reads 或 after 调整`);
    const reason = text(args.reason, "调整原因");
    const reads = args.reads === undefined ? task.reads : scopePaths(args.reads);
    const next = args.after === undefined ? { dependencies: task.dependencies, dependencyStages: task.dependencyStages } :
      prepareDependencyEdit(s, task, args.after);
    if (args.after !== undefined) {
      for (const id of next.dependencies) {
        const peer = find(s.tasks, id);
        if (next.dependencyStages[id] === "accepted" ? peer.state !== "accepted" :
          !terminalDependency.includes(peer.state) || peer.verification &&
            !dependencyReceiptValid(task.dependencyReceipts?.[id], peer, s.checkJobs, job => intactOutput(job)) && peer.state !== "accepted")
          this.deliveredScheduleError(task, "新增或调整的前置票需要先满足对应门槛");
      }
    }
    const proposed = { ...task, reads, ...next };
    if (task.verification) {
      const paths = (ticket, check) => JSON.stringify(scopePaths(checkPaths(ticket, check)));
      if (task.verification.checks.some(check => paths(task, check) !== paths(proposed, check)))
        this.deliveredScheduleError(task, "reads 会改变已验证的检查输入");
      const scope = this.verifyScope(s, proposed);
      try {
        assertDeliveryProof(s, proposed, true, scope.drift?.historicalCommit);
        if (task.batchId) this.verifyBatchReceipt(s, proposed, scope.drift?.historicalCommit);
      } catch (error) {
        this.deliveredScheduleError(task, error.message);
      }
    }
    const previous = { reads: task.reads, dependencies: task.dependencies, stages: task.dependencyStages };
    retainDependencyReceipts(task, next);
    Object.assign(task, { reads, ...next, scheduleVersion: (task.scheduleVersion ?? 0) + 1 });
    (task.scheduleHistory ??= []).push({ previous, reason, by: role.id, at: Date.now() });
    return { state: "applied", taskId: task.id, taskState: task.state, scheduleVersion: task.scheduleVersion };
  }
  verifyScope(s, task, actor, adopt = false, git = this.ownershipGit(s, task)) {
    const root = find(s.projects, task.projectId).root;
    try {
      const scope = assertScope(root, task, this.foreignWrites(s, task), git, [], s.plans.find(plan => plan.id === task.planId));
      try { verifySharedInputs(root, task); }
      catch (error) {
        if (scope.drift?.from !== scope.drift?.to && error.verificationCode === "contract-invalid") error.drift = scope.drift;
        throw error;
      }
      if (scope.drift && recordedBaselineChanges(root, task, s.plans.find(item => item.id === task.planId), git, scope.drift).length)
        throw Object.assign(Error("Git 前移含原基线未入库的规划记录，须核对记录来源"), {
          verificationCode: "contract-invalid", drift: scope.drift,
        });
      if (adopt) this.advanceScope(s, task, scope);
      if (adopt && shouldAuditReworkOwnership(task, git)) this.store.event("ownership.rework-auto-confirmed", {
        taskId:task.id, revision:task.revision, scheduleVersion:task.scheduleVersion ?? 0, head:git.head, files:git.reworkOwnership });
      return scope;
    } catch(error) {
      if (error.drift) {
        const diagnosis=this.diagnoseTask(s,task,git);
        const drift = diagnosis.from ? diagnosis : baselineDrift(root, task, git, [...task.writes, ...readsFor(task)]);
        error.drift = drift;
        const own = drift?.conflicts.filter(file => coversPath(task.writes, file)) ?? [];
        if (actor?.kind === "developer" && own.length) {
          const blocker = `baseline-drift-blocked：你或他人在票在途时提交了 ${own.length} 个写集文件；提交者未知。`;
          const describe = { command: "describeDrift", args: { taskId: task.id } };
          const report = this.blockedReportAction(task, blocker);
          error.message = blocker + " 冻结 HEAD 与当前 HEAD 不同，禁止自行 commit 或回退 Git；保留当前文件，运行 describeDrift，使用 report outcome=blocked 交主控重绑。";
          error.nextAction = report;
          error.violations = [{ path: "baseline.head", message: error.message, expected: drift.from, actual: drift.to,
            conflicts: own, remedy: { describe, report } }];
          throw error;
        }
        const rerun=diagnosis.rerunChecks ?? diagnosis.rerunRed;
        error.message+='；保留当前文件，按诊断核对实际提交及失效的检查'+
          '；nextAction='+JSON.stringify(diagnosis.nextAction)+'；afterStop='+JSON.stringify(diagnosis.afterStop??null);
        if (diagnosis.nextAction && !["inspect", "guide"].includes(diagnosis.nextAction.command))
          error.nextAction = diagnosis.nextAction;
        error.violations=[{path:'baseline',message:'冻结 Git 基线漂移',expected:{head:task.baseline?.head},
          remedy:{nextAction:diagnosis.nextAction,afterStop:diagnosis.afterStop,...(rerun && {rerunCheckIds:rerun})}}];
      }
      throw error;
    }
  }
  checkRevisionScope(s, task, role, root, adopt = true) {
    const git = this.ownershipGit(s, task);
    const drift = baselineDrift(root, task, git, [...task.writes, ...readsFor(task)]);
    if (drift && drift.from !== drift.to && !drift.gitBlocker) {
      const plan = s.plans.find(item => item.id === task.planId);
      const records = recordedBaselineChanges(root, task, plan, git, drift);
      if (drift.conflicts.length || records.length) {
        assertFingerprintMode(task);
        this.committedRebindScope(s, task, root, git, drift, records, { allowDirtyWrites: true, allowPromotedReads: true });
        return { git, requiresRebind: true };
      }
    }
    return { git: this.verifyScope(s, task, role, adopt, git) };
  }
  finishCheckRevision(s, task, git, requiresRebind, summary) {
    const args = { taskId: task.id, reason: summary + "，沿原票恢复调度" };
    // Keep the developer's schedule handoff compatible. Only the controller can resume.
    let nextAction = { command: "reviseSchedule", args };
    if (requiresRebind) {
      const diagnosis = this.diagnoseTask(s, task, git);
      if (diagnosis.historyAdvance?.historyAdvance)
        Object.assign(args, { refreshBaseline: true, expectedHead: git.head });
      else nextAction = diagnosis.nextAction ?? { command: "diagnoseTask", args: { taskId: task.id } };
    }
    const action = requiresRebind ? nextAction : { ownerRole: "controller", command: "resumeTask", args };
    const notice = this.notice(s, controller(s, task.projectId).id, `check-revision-registered:${task.id}:${task.scheduleVersion}`,
      `${summary}，原票仍暂停。请主控核对后执行 ${action.command}。`, task.id);
    notice.nextAction = action;
    return { nextAction, controllerNoticeId: notice.id };
  }
  confirmCommit(s, task, args, role, operationId) {
    if (args.confirmReadDrift !== undefined) {
      verify(!args.partition, "contract-invalid", "只读漂移确认与部分提交须分别执行");
      const reason = text(args.reason, "主控核对只读变动与实际检查依赖的依据");
      const root = find(s.projects, task.projectId).root;
      const git = this.ownershipGit(s, task);
      const drift = baselineDrift(root, task, git, [...task.writes, ...readsFor(task)], { compareCandidate: true });
      const proposal = this.deliveredReadConfirmation(s, task, root, git, drift);
      verify(proposal, "contract-invalid", "当前工作树、交付证据或只读范围已变化；请重新 diagnoseTask");
      assertCommitReference(args.expectedBase, proposal.window.from, "expectedBase");
      assertCommitReference(args.expectedHead, git.head, "expectedHead");
      verify(exactConfirmations(args.confirmReadDrift, proposal.readDrift) &&
        samePaths(args.paths, proposal.window.conflicts), "contract-invalid", "paths 与 confirmReadDrift 须精确对应诊断中的路径和 SHA-256");
      const previous = task.baseline;
      const current = this.ownershipGit(s, task);
      verify(current.head === git.head && current.branch === git.branch && current.index === git.index &&
        samePaths(current.dirty, git.dirty) && this.hash(s, task) === task.candidate &&
        Object.entries(proposal.readDrift).every(([file, digest]) => fileSha256(root, file) === digest),
      "contract-invalid", "核对期间提交、候选或只读文件已变化；请重新 diagnoseTask");
      for (const { jobId, ...proof } of proposal.equivalents) find(s.checkJobs, jobId).confirmedReadInput = proof;
      invalidateCheckReceipts(s, task, proposal.rerunChecks, "已确认的别票变动影响本项检查，或原检查缺少可复用的证据");
      const pruned = new Set(proposal.pruned.map(([file]) => file));
      task.baseline = { ...previous, head: git.head, index: git.index, sourcesHead: previous.sourcesHead ?? previous.head,
        deliveryBase: previous.deliveryBase ?? previous.head, evidenceBase: evidenceBase(task),
        other: previous.other.filter(([file]) => !pruned.has(file)) };
      const audit = { from: proposal.window.from, to: git.head, deliveryCommit: proposal.window.deliveryCommit,
        reportId: task.deliveryVerification.reportId, paths: proposal.window.conflicts, confirmedReadDrift: proposal.readDrift,
        readDeliveries: proposal.readDeliveries, preservedChecks: proposal.retainedChecks, rerunChecks: proposal.rerunChecks,
        reason, by: role.id, at: Date.now(), origin: "controller-confirmed" };
      rebindSharedInputs(task, proposal.readDeliveries.map(delivery => ({ path: delivery.path, delivery })));
      task.confirmedCommit = audit;
      (task.scheduleHistory ??= []).push({ previous: { writes: [...task.writes], baseline: previous }, ...audit, confirmedCommit: true });
      this.auditOutsidePrune(task, drift, proposal.pruned);
      this.store.event("delivery.read-drift-confirmed", { taskId: task.id, ...audit });
      return { state: "applied", taskId: task.id, operationId, ...audit };
    }
    if (args.partition !== undefined) {
      const peer = find(s.tasks, args.partition?.peerTaskId);
      const reason = text(args.reason, "确认部分提交依据");
      const { root, git, partition } = this.commitPartition(s, task, peer, true);
      assertCommitReference(args.expectedBase, peer.baseline.head, "expectedBase");
      assertCommitReference(args.expectedHead, git.head, "expectedHead");
      verify(partition.proof === args.partition.proof && JSON.stringify(scopePaths(args.paths)) === JSON.stringify(partition.paths),
        "contract-invalid", "提交或余留改动与提交前核对的分区证据不同");
      const drift = baselineDrift(root, peer, git, [...peer.writes, ...readsFor(peer)]);
      verify(drift && !drift.gitBlocker && !recordedBaselineChanges(root, peer,
        s.plans.find(plan => plan.id === peer.planId), git, drift).length, "contract-invalid", "部分提交包含未确认的基线漂移");
      const audit = { by: role.id, reason, operationId, from: drift.from, to: drift.to, ...partition, peerTaskId: peer.id };
      verify(this.advanceScope(s, peer, { ...git, drift }, { partitionedCommit: audit }),
        "contract-invalid", "对方票仍含未对账的票外版本");
      peer.baseline.deliveryBase = git.head;
      this.verifyScope(s, peer);
      this.store.event("commit.partition-confirmed", { taskId: task.id, ...audit });
      return { state: "applied", taskId: task.id, ...audit };
    }
    const reason = text(args.reason, "确认提交依据");
    const { root, git, drift, paths, preserved, baseline } = this.confirmCommitEvidence(s, task, args);
    const notes = planningSourceNotes(root, task, s.plans.find(item => item.id === task.planId));
    if (notes.length) this.store.event("source.changed-after-dispatch", {
      taskId: task.id, files: notes.map(({ file, kind, toDigest }) => ({ file, kind, toDigest })),
    });
    const previous = { writes: [...task.writes], baseline: structuredClone(task.baseline) };
    const old = task.baseline;
    const current=this.ownershipGit(s,task);
    verify(current.head===git.head&&current.branch===git.branch&&current.index===git.index&&JSON.stringify(current.dirty)===JSON.stringify(git.dirty)&&
      this.hash(s,task)===task.candidate,'contract-invalid','核对期间 Git 或候选输入变化，确认已停止；请重新 diagnoseTask');
    task.baseline=baseline;
    this.auditOutsidePrune(task, drift, committedOutsideBaseline(root, { ...task, baseline: old }, drift, git));
    const audit={from:drift.from,to:drift.to,paths,reason,by:role.id,at:Date.now(),preservedChecks:preserved,origin:'controller-confirmed'};
    task.confirmedCommit=audit;(task.scheduleHistory??=[]).push({previous,...audit,confirmedCommit:true});
    return {state:'applied',taskId:task.id,operationId,...audit,scannedFiles:git.ownershipMetrics?.scannedFiles??0};
  }
  commitPartition(s, task, peer, committed = false) {
    verify(task.state === "accepted" && task.verification && task.candidate &&
      peer.id !== task.id && peer.projectId === task.projectId && peer.state === "paused" &&
      !releasedTaskScope(peer) && peer.verification && peer.baseline && protectsAdmittedWrites(peer) &&
      !task.batchId && !peer.batchId, "contract-invalid",
      "部分提交需要已验收的原候选，以及同项目已停写并持有冻结基线的实施票");
    assertFingerprintMode(task);
    assertFingerprintMode(peer);
    assertStoppedTask(s, peer);
    const root = find(s.projects, task.projectId).root;
    const scopes = { ...peer, writes: [...peer.writes, ...task.writes] };
    const git = this.ownershipGit(s, scopes);
    const base = peer.baseline.head;
    verify(/^[0-9a-f]{40,64}$/.test(base) && git.branch === peer.baseline.branch && git.branch !== "HEAD",
      "contract-invalid", "部分提交须留在两票共同的冻结分支");
    verify(committed ? git.indexClean && readGit(root, ["rev-list", "--parents", "-n", "1", git.head]).trim() === git.head + " " + base :
      git.head === base, "contract-invalid", "部分提交须以对方冻结 HEAD 为唯一父提交");
    const { peerWorkspace, ...partition } = proveCommitPartition(root, task, peer, git, { base, committed });
    verify(partition.paths.every(file => !overlaps([file], readsFor(peer)) || partition.shared.includes(file)) &&
      !s.tasks.some(other => other.id !== task.id && other.id !== peer.id && other.projectId === task.projectId &&
        (activeScope(other) || ["trial", "ready"].includes(other.state) && !releasedTaskScope(other)) &&
        overlaps(partition.paths, [...other.writes, ...readsFor(other)])),
    "contract-invalid", "部分提交还触及其他冻结输入或第三张在途票");
    if (peer.candidate)
      verify(peerWorkspace === peer.candidate, "contract-invalid", "对方候选已经改变，须重新交付");
    const current = this.ownershipGit(s, scopes);
    verify(current.head === git.head && current.branch === git.branch && current.index === git.index &&
      JSON.stringify(current.dirty) === JSON.stringify(git.dirty) && this.hash(s, peer) === peerWorkspace,
    "contract-invalid", "核对期间 Git 状态或对方工作内容已变化");
    return { root, git, partition };
  }
  legacyFileVersions(s, projectId) {
    return this.store.foreignFileVersions?.(s.tasks.filter(task => task.projectId === projectId).map(task => task.id)) ?? new Map();
  }
  ownershipGit(s, task) {
    const project = find(s.projects, task.projectId);
    const git = gitState(project.root, task, executionPolicy(this.execution, task.projectId).ownershipIgnores);
    const projectTasks = s.tasks.filter(peer => peer.projectId === task.projectId);
    if (!releasedTaskScope(task) && task.state !== "accepted") {
      git.ownershipRoot = project.root;
      git.outsideWriteClaims = projectTasks.filter(peer => peer.id !== task.id && !releasedTaskScope(peer) && peer.state !== "accepted")
        .flatMap(peer => [...(peer.writes ?? []), ...(peer.retainedWrites ?? [])]);
    }
    const holders = projectTasks.filter(peer => peer.id !== task.id && !releasedTaskScope(peer) &&
      (activeScope(peer) || ["queued", "trial", "ready"].includes(peer.state)));
    attachFileOwnership(git, project, task, holders, () => this.legacyFileVersions(s, task.projectId));
    if (task.testMode && task.baseline && git.indexClean && git.branch === task.baseline.branch && git.head === task.baseline.head) {
      const ordinary = git.matchesFileVersion;
      const history = deliveryLookup(s,task,git);
      git.matchesFileVersion = file => {
        if (overlaps([file],git.protectedInputs)) return false;
        if (ordinary(file)) return true;
        if (!git.hasFileVersion(file)) {
          if (task.state!=="trial" || !git.dirty.includes(file) || git.tracked.has(file.toLowerCase())) return false;
          const owners=git.fileOwners(file), successor=owners[0];
          if (owners.length!==1 || !successor.testMode || successor.state!=="queued" || successor.baseline ||
              successor.requirementId!==task.requirementId || !successor.dependencies.includes(task.id)) return false;
          const pin=successor.queuedTestPins?.find(p=>p.file===file && p.head===git.head && p.branch===git.branch);
          return Boolean(pin && fileSha256(project.root,file)===pin.sha256);
        }
        try { return Boolean(history.lookup(file)); }
        catch (error) {
          if (error.verificationCode === "ownership-timeout") throw error;
          return false;
        }
      };
    }
    const peerOwners = Object.entries(task.baseline?.confirmedForeignOwners ?? {});
    if (peerOwners.length) {
      const peers = new Map(s.tasks.filter(peer => peer.id !== task.id && peer.projectId === task.projectId && activeScope(peer))
        .map(peer => [peer.id, peer]));
      git.confirmedPeerFiles = new Set(peerOwners.filter(([file, owner]) => {
        const peer = peers.get(owner);
        return peer && git.fileOwners(file).length === 1 && coversPath(peer.writes, file) &&
          (peer.state !== "queued" || coversPath(peer.retainedWrites ?? [], file) || coversPath(peer.ownedDirty ?? [], file));
      }).map(([file]) => file));
    }
    attachReworkOwnership(git, s, project, task, holders);
    return git;
  }
  verifyOwnedDirty(s, task, hashes) {
    const root = find(s.projects, task.projectId).root;
    const git = includeIgnoredScopeWrites(root, task, this.ownershipGit(s, task));
    for (const [file, sha256] of Object.entries(hashes)) {
      verify(git.dirty.includes(file) && coversPath(task.writes, file) && fileSha256(root, file) === sha256,
        "contract-invalid", "写集文件状态或 SHA-256 已变，须重新提报：" + file);
    }
  }
  silentScheduleOwner(s, task, command) {
    if (task.state !== "assigned") return null;
    const status = ownerStatus(s, task);
    if (!status.silent || command === "releaseSchedule" && task.ownerState !== "silent") return null;
    return { recoveredBy: command, previousOwnerState: status.ownerState };
  }
  releaseSchedule(s, role, args) {
    const task = find(s.tasks, args.taskId);
    need(role?.kind === "controller" && role.projectId === task.projectId, "仅本项目主控可释放原票范围");
    need(activeTaskIntervention(task)?.mode !== "stop", "停写请求正在收口，请先用 diagnoseTask 核对");
    const recovered = this.silentScheduleOwner(s, task, "releaseSchedule");
    if (!recovered) assertStoppedTask(s, task);
    const git = this.scopeReleaseGit(s, task);
    const audit = { reason: text(args.reason, "释放原因"), by: role.id, at: Date.now(), head: git.head, ...recovered };
    if (recovered) task.state = "paused";
    const result = releaseStoppedScope(s, task, git, audit);
    this.recordContract(s, task, false);
    Object.assign(result,releaseHandoff(s,task,git));
    this.retire(s, task.id);
    return { ...result, ...recovered };
  }
  taskIntervention(s, task, role, command, args) {
    const previous = activeTaskIntervention(task);
    const member = s.roles.find(item => item.id === task.assignee && !item.archivedAt);
    const reason = text(args.reason, "实施干预依据");
    let request = previous;
    if (command === "interveneTask") {
      need(isController(role, task), "仅本项目主控可干预实施");
      const app = enhanced(task) && member && isAppProvider(member.provider);
      need(member?.kind === "developer" && (providerOf(member) === "dsh" || app) && member.sessionId &&
        ["assigned", "rework"].includes(task.state) && !releasedTaskScope(task), "仅可干预已绑定 DSH 会话的在飞开发票或新版测试票的 Codex、Antigravity 责任开发");
      need(["guide", "stop"].includes(args.mode), "mode 为 guide 或 stop");
      need(previous?.mode !== "stop", "已有停写请求，请先用 diagnoseTask 核对原请求");
      request = { id: id(), mode: args.mode, state: "requested", reason, by: role.id, at: Date.now(),
        memberId: member.id, sessionId: member.sessionId, revision: task.revision, scheduleVersion: task.scheduleVersion ?? 0,
        ...(app && { [member.provider]: true }) };
      task.intervention = request;
      if (request.mode === "stop") for (const job of s.checkJobs) {
        if (job.state !== "queued" || !jobIncludes(job, task.id)) continue;
        Object.assign(job, { state: "interrupted", finishedAt: request.at, error: "原票已请求停止，检查尚未启动" });
        if (job.batchId) find(s.validationBatches, job.batchId).state = "interrupted";
      }
    } else {
      need(request && request.id === args.requestId, "当前实施干预已变化，请用 diagnoseTask 核对");
      if (command === "ackTaskIntervention") {
        need(role && role.id === member?.id && role.sessionId === request.sessionId, "仅原绑定的责任成员可确认干预");
        need(request.state === "requested", "已登记停写，正在等待检查收口");
        request.state = request.mode === "guide" ? "acknowledged" : "draining";
        request.confirmedAt = Date.now();
      } else {
        need(isController(role, task), "仅本项目主控可对账实施干预");
        if (args.decision === "confirm-stopped") {
          need(request.mode === "stop" && (request.state === "requested" || !interventionSettled(s, request)),
            "原会话已确认停写，请对账剩余的 LingFlow 检查");
          if (member?.sessionId === request.sessionId && connected(member))
            need(member.state === "idle" && member.pending === 0 && !turnInProgress(member.observation),
              "原会话尚有回合或排队输入，不能确认停写");
          request.evidence = text(args.evidence, "已核实原会话及本票写入进程停止的证据。若宿主仍有作业，须写明如何核实这些作业与本票无关");
          request.state = "draining";
          request.confirmedAt = Date.now();
        } else {
          need(request.state === "requested" && ["withdraw", "retry"].includes(args.decision),
            "仅可撤回或重投尚未确认的干预。已确认停写的票须完成检查收口");
          if (args.decision === "withdraw") request.state = "withdrawn";
          else {
            need(member?.sessionId === request.sessionId, "原绑定会话已变化，请先核实原会话是否停写");
            const { admittedAt, delivery, ...current } = request;
            request = { ...current, id: id(), at: Date.now() };
            task.intervention = request;
          }
        }
      }
      request.resolution = { by: role.id, reason, at: Date.now(), ...(args.decision && { decision: args.decision }) };
    }
    if (interventionApp(request)) {
      if (previous && (previous.id!==request.id || request.state!=="requested"))
        for (const n of s.notices) if (n.key==="intervention:"+previous.id) n.readAt ??=Date.now();
      if (request.state==="requested") this.notice(s,member.id,"intervention:"+request.id,interventionPrompt(task,request),task.id).urgentResult=true;
    }
    this.store.event("task.intervention", { taskId: task.id, ...request, ...(previous && previous.id !== request.id && { previousId: previous.id }) });
    return { state: request.state, taskId: task.id, intervention: request };
  }
  finishTaskStop(s, task, now) {
    const request = activeTaskIntervention(task);
    if (request?.state !== "draining" || !interventionSettled(s, request, now) ||
        s.checkJobs.some(job => jobIncludes(job, task.id) && activeCheck(job))) return;
    request.state = "stopped";
    request.stoppedAt = now;
    task.state = "paused";
    task.waitReason = interventionPauseReason;
    this.retire(s, task.id);
    this.store.event("task.intervention", { taskId: task.id, ...request });
    if (request.waitForDependency && enhanced(task) && !request.evidence && request.confirmedAt &&
        s.roles.some(r=>r.id===request.memberId && r.sessionId===request.sessionId && r.enabled && !r.archivedAt) &&
        task.dependencies.includes(request.waitForDependency)) {
      try {
        const lead=controller(s,task.projectId);
        need(lead?.id===request.by && lead.enabled, "原调度主控已变化");
        this.resumeSilentTask(s,task,lead,"上游返工，原开发确认停写并收口，重新核对依赖后回投。");
        task.retainedWrites=[...task.writes];
        request.requeuedAt=now;
        request.queuedSchedule=task.scheduleVersion??0;
        this.store.event("task.dependency-requeued",{taskId:task.id,dependency:request.waitForDependency});
        return;
      } catch (error) { request.requeueBlocked=String(error.message).slice(0,240); }
    }
    this.pauseNotice(s,task,"schedule:"+request.id,"停写已收口："+task.title);
  }
  interventionDelivery(task, member, now) {
    const request = activeTaskIntervention(task);
    if (request?.state !== "requested" || request.admittedAt || request.sessionId !== member?.sessionId ||
        providerOf(member) !== "dsh" || !member.enabled || !connected(member, now) ||
        bridgeToolsBlocker(member) || member.pendingToolHealthCheck || member.inputDrop || member.observation?.compacting) return null;
    const queuedInputFingerprint = member.state === "idle" ? queueFingerprintForDelivery(member) : null;
    if (!(member.state === "running" || member.state === "idle" && !turnInProgress(member.observation) &&
        (member.pending === 0 || queuedInputFingerprint))) return null;
    return { id: request.id, sessionId: request.sessionId, taskIntervention: true, text: interventionPrompt(task, request),
      ...(queuedInputFingerprint && { queuedInputFingerprint }) };
  }
  deliveredReadConfirmation(s, task, root, git, drift) {
    if (task.batchId || releasedTaskScope(task)) return;
    const window = deliveredReadWindow(root, task, git, drift);
    if (!window) return;
    const records = recordedBaselineChanges(root, task, s.plans.find(plan => plan.id === task.planId), git, drift);
    if (records.length) return;
    const { readDrift, checkInputDrift, pruned } = this.committedRebindScope(s, task, root, git, window, [],
      { allowReadDrift: true, allowDirtyWrites: true, confirmationOnly: true });
    if (Object.keys(readDrift).length !== window.conflicts.length) return;
    const impact = assessDeliveredReads(s, task, root, window.from, readDrift);
    // If every candidate check needs a fresh run, keep the ordinary rework path.
    if (task.verification.checks.filter(check => check.stage !== "red").every(check => impact.rerunChecks.includes(check.id))) return;
    return { window, readDrift, readDeliveries: checkInputDrift.map(({ path, delivery }) => ({ path, ...delivery })), pruned, ...impact };
  }
  confirmCommitEvidence(s, task, args, observed) {
    verify(!releasedTaskScope(task), "contract-invalid", releasedConfirmationMessage);
    verify(task.candidate && ["waiting_verification", "waiting_review", "reviewing", "waiting_batch", "ready", "trial"].includes(task.state),
      "contract-invalid", "confirmCommit 仅确认已交付候选的等价提交；没有候选时请 diagnoseTask 后沿原 rebindCommittedWork 路径重跑。");
    const root = find(s.projects, task.projectId).root;
    const git = observed?.git ?? this.ownershipGit(s, task);
    const drift = observed?.drift ?? baselineDrift(root, task, git, [...task.writes, ...readsFor(task)]);
    verify(drift, "contract-invalid", "没有需要确认的提交漂移");
    assertCommitReference(args.expectedBase, drift.from, "expectedBase");
    assertCommitReference(args.expectedHead, drift.to, "expectedHead");
    const plan = s.plans.find(item => item.id === task.planId);
    const records = observed?.records ?? recordedBaselineChanges(root, task, plan, git, drift);
    const { paths } = this.committedRebindScope(s, task, root, git, drift, records, { preserveChecks: true });
    verify(!records.length, "contract-invalid", "本次提交还含入库的冻结规划记录，请按 diagnoseTask 核对记录归属");
    verify(JSON.stringify(scopePaths(args.paths)) === JSON.stringify(scopePaths(paths)),
      "contract-invalid", "paths 必须精确对应诊断的提交重叠路径");
    verify(this.hash(s, task) === task.candidate && (task.candidateScope !== 2 || candidateTreeFingerprint(root, task, git.head) === task.candidate),
      "contract-invalid", "提交内容与已交付候选指纹不等价，不能保留原检查；请沿原票重新交付并重跑绿/完整检查。");
    const preserved = assertDeliveryProof(s, task).map(proof => proof.jobId);
    const old = task.baseline;
    const baseline = { ...scopeBaseline(root, task, this.foreignWrites(s, task), git), sources: old.sources, sourceFiles: old.sourceFiles,
      sourcesHead: old.sourcesHead ?? old.head, tests: old.tests, deliveryBase: old.deliveryBase ?? old.head, evidenceBase: evidenceBase(task) };
    return { root, git, drift, paths, preserved, baseline };
  }

  scopeReleaseGit(s, task) {
    if (!originalTaskWrites(task).length) return { dirty: [] };
    const git = this.ownershipGit(s, { ...task, writes: originalTaskWrites(task) });
    return includeIgnoredScopeWrites(find(s.projects, task.projectId).root, task, git);
  }
  committedRebindScope(s, task, root, git, drift, records = [], { preserveChecks = false, allowDirtyWrites = false,
    allowPromotedReads = false, allowReadDrift = false, allowDisjoint = false, confirmationOnly = false } = {}) {
    assertFrozenTicket(root, task, git, s.plans.find(plan => plan.id === task.planId));
    const reject = (message) => verify(false, "contract-invalid", message + "；请用 diagnoseTask 核对原票");
    if (!task.verification || !task.baseline || releasedTaskScope(task) ||
        !["queued", "assigned", "rework", "paused", "changes_requested", "ready", "trial", "waiting_review", "waiting_verification", "waiting_batch", "reviewing"].includes(task.state))
      reject("仅支持未验收且仍有原责任的实施票");
    if (drift?.gitBlocker) reject(drift.gitBlocker);
    if (!drift || drift.from === drift.to || (!drift.conflicts.length && !records.length && !(allowDisjoint && drift.historyAdvance)))
      reject("没有可核对的提交前移，请用普通基线对账");
    if (git.branch === "HEAD") reject("游离 HEAD 无法确认原分支");
    const paths = drift.conflicts.filter(file => coversPath(task.writes, file));
    const observedOnly = drift.conflicts.filter(file => !coversPath(task.writes, file));
    const peers = s.tasks.filter(peer => peer.id !== task.id && peer.projectId === task.projectId);
    const observed = observedOnly.map(file => ({
      path: file,
      checkIds: task.verification.checks.filter(check =>
        overlaps([file], [...check.inputs, ...(check.requiredArtifacts ?? [])])).map(check => check.id),
      owners: peers.filter(peer => coversPath(originalTaskWrites(peer), file)).map(peer => ({ taskId: peer.id, ticketKey: peer.ticketKey })),
    }));
    const readConflicts = observed.filter(({ path }) => overlaps([path], frozenReadsFor(task)));
    const requiredArtifacts = task.verification.checks.flatMap(check => check.requiredArtifacts ?? []);
    const unchangedSources = allowReadDrift && !preserveChecks ? unchangedDirtyPlanningSources(root, task, git, drift) : new Map();
    const remainingDirty = git.dirty.filter(file => !unchangedSources.has(file));
    const pinned = new Set();
    for (const input of currentSharedInputs(task)) {
      if (remainingDirty.includes(input.file) && !drift.conflicts.includes(input.file)) {
        sharedInputBytes(root, input);
        pinned.add(input.file);
      }
    }
    const dirtyReads = remainingDirty.filter(file => !pinned.has(file) && !coversPath(task.writes, file) && overlaps([file], readsFor(task)));
    if (dirtyReads.length) reject("冻结路径工作树仍有残留：" + summarizePaths(dirtyReads));
    const readDrift = Object.create(null);
    for (const item of readConflicts) {
      if (!allowReadDrift || preserveChecks || overlaps([item.path], requiredArtifacts)) continue;
      const delivery = committedReadDelivery(root, git, drift.from, item.path, peers);
      if (delivery) {
        try {
          // Read ownership depends on the source's frozen technical delivery, not on
          // its current live inputs or the requirement's user acceptance.
          const peer = find(peers, delivery.taskId);
          const report = find(peer.reports, delivery.reportId);
          assertRoundDeliveryProof(s, { ...peer, candidate: report.candidate, revision: report.revision }, { readProvenance: true });
          item.delivery = delivery;
          readDrift[item.path] = delivery.sha256;
        } catch (error) {
          if (error.verificationCode !== "evidence-missing") throw error;
        }
      }
    }
    const unprovenReads = readConflicts.filter(item => !item.delivery);
    if (unprovenReads.length) reject("提交触及只读输入：" + unprovenReads.slice(0, 8).map(({ path, checkIds, owners }) =>
      `${path}（检查 ${checkIds.join("、") || "无"}，${owners.length
        ? "列入别票写集 " + owners.map(owner => owner.ticketKey ?? owner.taskId).join("、") : "未列入别票写集"}）`).join("、") +
      "。重绑只读文件须匹配同分支唯一已交付并验证的别票文件版本；必需产物的变化须先核对契约");
    if (preserveChecks && observed.length)
      reject("检查输入已随提交变化：" + summarizePaths(observedOnly) + "。请沿原票重绑并重新运行受影响的检查");
    const canPromoteReads = !preserveChecks && allowPromotedReads;
    if (paths.length && !protectsAdmittedWrites(task, { allowPromotedReads: canPromoteReads }))
      reject("无法证明原始写集及承接归属与准入时一致");
    const promotedReads = canPromoteReads && paths.length
      ? scopePaths(admittedReadPromotions(task).filter(file => overlaps([file], paths))) : [];
    const dirtyWriteFiles = git.dirty.filter((file) => coversPath(task.writes, file));
    if (dirtyWriteFiles.length && (preserveChecks || !allowDirtyWrites))
      reject("冻结路径工作树仍有残留：" + summarizePaths(dirtyWriteFiles));
    const unproven = records.filter((note) => !note.proven);
    if (unproven.length) reject("无法证明已入库规划记录保留冻结正文或仅追加受认可记录：" + summarizePaths(unproven.map((note) => note.file)));
    // A file the controller already confirmed by ownership (confirmForeignDirty)
    // is proven foreign in-flight work: assertOutsideScope accepts it by digest,
    // so it must not be counted as an unowned leftover here either.
    const confirmedForeign = new Set(Object.keys(task.baseline?.confirmedForeignDirty ?? {}));
    const nonWriteDirty = remainingDirty.filter((file) => !pinned.has(file) && !coversPath(task.writes, file) && !confirmedForeign.has(file) &&
      !git.matchesFileVersion?.(file));
    if (records.length && (allowDirtyWrites ? nonWriteDirty.length : remainingDirty.length))
      reject("工作树仍有未提交文件，请保留改动并核对归属：" + summarizePaths(allowDirtyWrites ? nonWriteDirty : remainingDirty));
    if (s.checkJobs.some((job) => jobIncludes(job, task.id) && activeCheck(job))) reject("仍有未完成检查，请等待或对账原作业");
    const conflict = s.tasks.filter((peer) => peer.id !== task.id && activeScope(peer))
      .map((peer) => this.scopeConflict(s, task, peer))
      .find(item => item && (!confirmationOnly || item.kind !== "resource"));
    if (conflict) reject(conflict.message);
    const pruned = committedOutsideBaseline(root, task, drift, git, [], { confirmedCheckInputs: observedOnly });
    assertOutsideScope(root, task, this.foreignWrites(s, task), git, pruned);
    const dirtyWrites = Object.fromEntries(dirtyWriteFiles.map(file => [file, worktreeDirtyDigest(root, file)]));
    return { paths, checkInputDrift: observed, readDrift, unchangedSources, pruned, dirtyWrites, promotedReads };
  }
  runRecovery(state, role, action, preview = false) {
    const engine = new Workflow({
      read: () => state,
      foreignFileVersions: ids => this.store.foreignFileVersions?.(ids) ?? new Map(),
      operation: (_scope, _id, _input, run) => run(state),
      event: preview ? () => {} : (kind, details) => this.store.event(kind, details),
    }, { readOnly: true, execution: this.execution });
    return engine.callValidated(role.sessionId, action.command, action.args, "recovery-step", providerOf(role));
  }
  tryRecovery(state, role, candidate) {
    const summarize = message => ({ candidate, executable: false, remainingBlockers: [message] });
    if (!candidate) return summarize("当前没有可自动执行的恢复步骤");
    if (!role?.enabled || !role.sessionId) return summarize("须由本项目已开启并绑定的主控执行");
    try {
      this.runRecovery(structuredClone(state), role, candidate, true);
      return { candidate, executable: true, remainingBlockers: [] };
    } catch (error) {
      return summarize(error.message);
    }
  }
  recoveryPlan(s, task, diagnosis, role, reason) {
    if (task.readSuspension || diagnosis.nextAction?.command === "suspendReads")
      return { candidate: null, executable: false, remainingBlockers: [diagnosis.reason] };
    if (pausedByIntervention(task) || ["task-stop-requested", "session-waiting"].includes(diagnosis.classification))
      return { candidate: null, executable: false, remainingBlockers: [diagnosis.reason] };
    const make = (command, args = {}) => ({ command, args: { taskId: task.id, reason: reason ?? "按原票诊断恢复", ...args } });
    const suggestion = diagnosis.nextAction;
    const manualRed = diagnosis.actionRequired ?? diagnosis.afterChecks;
    if (manualRed?.args?.realignRedBaseline && manualRed.requiredParameters?.includes("redBaselineHead"))
      return { candidate: suggestion?.command === "checkStatus" ? suggestion : manualRed,
        executable: false, remainingBlockers: [diagnosis.reason] };
    if (suggestion?.args?.refreshSourceDigest === true || suggestion?.args?.realignRedBaseline === true || diagnosis.unownedWrites || diagnosis.suggestedTests ||
        suggestion?.command === "confirmForeignDirty" || suggestion?.args?.confirmForeignDirty !== undefined)
      return { ...this.tryRecovery(s, role, suggestion), requiresConfirmation: true };
    if (diagnosis.violations?.some(violation => violation.path === "sources.tickets"))
      return { candidate: suggestion, executable: false, remainingBlockers: [diagnosis.reason] };
    let candidate;
    const explicit = ["confirmCommit", "rebindCommittedWork", "supersede"].includes(suggestion?.command);
    if (["reviseSchedule", "rework", "resumeTask", "redeliver"].includes(suggestion?.command) || explicit)
      candidate = { ...suggestion, args: { ...suggestion.args, ...(reason && { reason }) } };
    const returnToOwner = diagnosis.reference?.returnToOwner;
    if (!candidate && returnToOwner)
      candidate = make("rework", { ...returnToOwner.args, ...(reason && { reason }) });
    if (suggestion?.command === "yieldForSchedule")
      candidate = make("rework", { adjustScope: true });
    if (["assigned", "rework"].includes(task.state) && !task.deliveredAt &&
        s.wakes.some(wake => wake.roleId === task.assignee && wake.state === "pending" && wake.diagnostic?.reason === "retry-limit" &&
          s.notices.some(notice => wake.noticeIds.includes(notice.id) && notice.key === dispatchNotice(task))))
      candidate = make("redeliver");
    if (!candidate && ["assigned", "rework"].includes(task.state) && task.deliveryIssue)
      candidate = make("resumeTask");
    if (!candidate && ["reviewing", "waiting_review", "waiting_verification"].includes(task.state) &&
        ["review-missing", "evidence-missing"].includes(diagnosis.blocker ?? diagnosis.classification) && !diagnosis.checkId)
      candidate = make("resumeTask");
    if (!candidate && task.state === "paused" && !["contract-invalid", "baseline-drift-blocked", "check-revision-authorized"].includes(diagnosis.classification))
      candidate = make("resumeTask");
    if (!candidate) return { candidate: null, executable: false, remainingBlockers: [diagnosis.reason] };
    return { ...this.tryRecovery(s, role, candidate), ...(explicit && { requiresConfirmation: true }) };
  }
  explainRegistrationFailure(s, task, error, writes = []) {
    const confirmed = scopePaths(writes).filter(file=>Object.hasOwn(task.baseline?.confirmedForeignDirty ?? {},file));
    const target = !confirmed.length ? task : {...task,registrationRequest:{writes:confirmed,
      revision:task.revision,scheduleVersion:task.scheduleVersion ?? 0}};
    const {registrationReview,reason,nextAction} = this.diagnoseTask(s,target);
    if (registrationReview) {
      if (confirmed.length && nextAction.command==="yieldForSchedule") nextAction.args.registrationWrites=confirmed;
      delete error.actionRequired;
      Object.assign(error,{registrationReview,reason,nextAction,verificationCode:"contract-invalid",
        message:reason+" 停写后交回调度，无需另发问题。"});
    }
  }
  reserveApproval(...args) {
    return this.store.change(state=>reserveApproval(state,...args));
  }
  finishApproval(...args) {
    return this.store.change(state=>finishApproval(state,...args));
  }
  approvalTarget(args) {
    return approvalTarget(this.store.read({lazy:true}),args);
  }

  diagnoseTask(s, task, knownGit) {
    if (task.readSuspension) return suspensionDiagnosis(s, task);
    const action = (command, fields = {}) => ({ command, args: { taskId: task.id, ...fields } });
    const interventionPause = pausedByIntervention(task);
    const stopChoices = interventionPause ? { intervention: task.intervention, stopRemedies: [
      { ...action("releaseSchedule"), requiredParameters: ["reason"], effect: "取消剩余责任，保留文件和历史" },
      { ...action("reviseSchedule"), requiredParameters: ["reason"], effect: "核对后在冻结契约内调整调度" },
      { ...action("supersede"), requiredParameters: ["supersededBy", "reason"], effect: "由已批准的后继票承接变更后的契约" },
      { ...action("resumeTask"), requiredParameters: ["reason"], effect: "明确恢复原票的冻结责任" },
    ] } : {};
    let sourceNotes = [], notices = [], historyAdvance, outsidePrune, ownershipIgnoreDetails, scannedGit;
    const result = (classification, reason, nextAction, extra = {}) => {
      if(nextAction&&!nextAction.ownerRole&&['evidence-missing','environment-failed','checks-missing'].includes(classification)) {
        nextAction={...nextAction,ownerRole:'developer',ownerId:task.developerId,args:{...nextAction.args,ticketKey:task.ticketKey},
          message:developerEvidenceMessage};
      }
      return {taskId: task.id, state: task.state, classification, reason, nextAction, ...(outsidePrune && { outsidePrune }),
        ...(ownershipIgnoreDetails && { ownershipIgnoreDetails }), ...(sourceNotes.length && { sourceNotes, ...specVersionSummary(sourceNotes) }),
        ...(notices.length && { notices }), ...(historyAdvance && { ...historyAdvance, historyAdvance }), ...stopChoices, ...extra};
    };
    const userWait=waitCard(s,task);
    if (userWait && userWait.state!=="paused")
      return result(userWait.state,userWait.next,action("inspect"),{approval:userWait});
    const scopeRemedies = () => [
      { ...action("supersede"), requiredParameters: ["supersededBy", "reason"],
        effect: "由已核对的后继票承接，保留原票冻结契约和依赖门槛" },
      ...(task.state === "paused" ? [{ ...action("releaseSchedule"), requiredParameters: ["reason"],
        effect: "释放原票写集并保留证据和工作文件，等待另行确认剩余范围" }] : []),
    ];
    const blockedTrial = (classification, reason, extra = {}) => {
      const pending = s.checkJobs.find(job => jobIncludes(job, task.id) && activeCheck(job));
      if (pending) return result(classification, reason, action("checkStatus"), extra);
      if (task.assignee != null) return result(classification, reason, action("inspect"), extra);
      if (classification === "baseline-drift-blocked") {
        const remedies = scopeRemedies();
        return result(classification, reason, action("describeDrift"), { ...extra, actionRequired: remedies[0], scopeRemedies: remedies,
          resolution: "核对后继票的当前基线与依赖，再由主控确认是否替代原票。冻结契约和历史证据保留。" });
      }
      return result(classification, reason, action("abandonTask", { reason: "主控已核对试用票及剩余责任，确认终止并保留历史" }), {
        ...extra, resolution: "仅在确认结束原票责任时执行终止；冻结证据和工作文件会保留。"
      });
    };
    if(releasedTaskScope(task)) {
      const handoff=releaseHandoff(s,task,this.scopeReleaseGit(s,task));
      if(handoff.handoff)return result('controller-takeover-risk',takeoverMessage,handoff.nextAction,{message:takeoverMessage,handoff:handoff.handoff});
    }
    if (task.state === "superseded") return result("superseded", "原票已被替代，全部调度范围已释放；历史证据保留，不代表已验收。",
      { command: "inspect", args: { taskId: task.supersededBy } }, { supersededBy: task.supersededBy });
    if(task.state==='abandoned') return result('abandoned','原票已终止，范围已释放，历史保留；不代表已验收。',null,{abandonment:task.abandonment});
    if (task.releasedScope) return result("scope-released", "原票范围已释放且不再准入，剩余工作由后继票承担；冻结证据保留。", action("inspect"), {
      resolution: "沿原票核对冻结证据，再按当前基线和本轮批准范围拟定后继票。用 previewPlan 核对每个前置是否仍必要、满足后才能放行；确认后用 dispatchPlan 登记。",
    });
    const intervention = activeTaskIntervention(task);
    if (intervention) {
      const jobs = s.checkJobs.filter(job => jobIncludes(job, task.id) && activeCheck(job));
      const uncertain = jobs.find(job => job.state === "uncertain");
      const resolution = decision => action("resolveTaskIntervention", { requestId: intervention.id, decision });
      const member = s.roles.find(item => item.id === intervention.memberId);
      const hostJobsSettled = Boolean(interventionSettled(s, intervention));
      const awaitingStop = intervention.mode === "stop" && (intervention.state === "requested" || !hostJobsSettled);
      const fallback = awaitingStop && (member?.sessionId !== intervention.sessionId || !connected(member) ||
        member.state === "idle" && member.pending === 0 && !turnInProgress(member.observation));
      return result(intervention.mode === "stop" ? "task-stop-requested" : "task-guidance-requested",
        intervention.state === "draining" ? "已登记停写回执，等待宿主作业和 LingFlow 检查收口后自动进入 paused。" :
          intervention.admittedAt ? "宿主已接收指令，等待原责任成员提交处理回执。" :
            "指令待投递，成员离线时保留请求。",
        uncertain ? { command: "checkStatus", args: { jobId: uncertain.id } } : jobs.length ? action("checkStatus") : action("inspect"),
        { intervention, hostJobsSettled, ...pendingInputStatus(member), activeChecks: jobs.map(job => ({ id: job.id, state: job.state })),
          ...(uncertain && { actionRequired: { command: "reconcileCheck", args: { jobId: uncertain.id }, requiredParameters: ["evidence"] } }),
          ...(fallback && !uncertain && { actionRequired: { ...resolution("confirm-stopped"), requiredParameters: ["reason", "evidence"] } }),
          ...(intervention.state === "requested" && { remedies: (member?.sessionId === intervention.sessionId ? ["retry", "withdraw"] : ["withdraw"]).map(decision =>
            ({ ...resolution(decision), requiredParameters: ["reason"] })) }),
        });
    }
    const approval = task.checkRevisionApproval;
    if (task.state === "paused" && !task.candidate && task.assignee === task.developerId && approval &&
        !approval.revokedAt && approval.scheduleVersion === (task.scheduleVersion ?? 0)) {
      const budget = approval.preparationJobId && preparationRevision(s, task, s.checkJobs.find(job => job.id === approval.preparationJobId));
      const registration = budget?.registration ?? { ...action("registerChecks", { replace: true }),
        ownerRole: "developer", ownerId: task.developerId, requiredParameters: ["reason", "checks"] };
      if (!approval.preparationJobId || budget)
        return result("check-revision-authorized", "责任开发须在 paused 状态登记获批的检查修订", registration,
          { checkRevisionApproval: approval });
    }
    const retiredDependency = task.state === "queued" && task.dependencies.find(id => {
      const predecessor = find(s.tasks, id);
      return predecessor.intervention?.state === "stopped" && releasedTaskScope(predecessor);
    });
    if (retiredDependency) return result("dependency-released", "前置已退出调度。由主控核对该前置是否仍需要，并确认新的依赖条件。",
      { command: "inspect", args: { taskId: retiredDependency } }, {
        actionRequired: { ...action("reviseSchedule"), requiredParameters: ["after", "reason"], ownerRole: "controller" },
      });
    const deliveryIssue = task.deliveryIssue && ["assigned", "rework", "paused"].includes(task.state) && task.deliveryIssue;
    const wait = sessionWait(s, task);
    const sessionIssue = () => wait ? result("session-waiting", wait.reason, wait.nextAction,
      { waitingFor: wait.waitingFor, recovery: {} }) : result("session-recovery-needed", deliveryIssue.detail,
      action("resumeTask", { reason: "宿主会话已恢复，沿原票重新准入与投递" }), { deliveryIssue });
    if ((deliveryIssue || wait) && !task.baseline) return sessionIssue();
    const scopeConflictResult = () => {
      const peer = s.tasks.find(item => item.id === task.scopeConflict.taskId);
      const shared = task.scopeConflict.sharedInput || task.scopeConflict.pendingCommit;
      const conflict = shared
        ? sharedReadHandoff(s, task, find(s.projects, task.projectId).root, () => this.ownershipGit(s, task)).conflict
        : peer && activeScope(peer) && this.scopeConflict(s, task, peer);
      if (!conflict) return shared ? result("waiting-admission", "共享输入已可交接，调度器将自动重新准入", null) :
        result("waiting-admission", "等待调度器重新核对冲突", action("inspect"));
      const needsReads = conflict.kind === "read-scope-unknown" && task.readScopeKnown === false;
      return result("scope-conflict", conflict.message, needsReads ? null : conflict.nextAction, {
        scopeConflict: conflict,
        ...(needsReads && {
          actionRequired: { ...action("reviseSchedule", { reason: "补齐实际读集" }), requiredParameters: ["reads"] },
        }),
      });
    };
    if (task.state === "queued" && task.scopeConflict && !task.baseline) return scopeConflictResult();
    if (!task.verification) {
      if (task.readOnly && task.state !== "accepted" && !releasedTaskScope(task)) {
        try { verifySharedInputs(find(s.projects, task.projectId).root, task); }
        catch (error) { return result("contract-invalid", error.message, error.nextAction ?? action("inspect")); }
      }
      if (task.readOnly === true) return result("read-only", "只读票不适用原生实施门槛", null);
      const reason = "旧实施票缺少冻结契约，保留历史；剩余工作使用 dispatchPlan 建立后继票";
      return task.state === "trial" ? blockedTrial("unrecoverable", reason) : result("contract-invalid", reason, { command: "guide", args: {} });
    }
    if (task.state === "accepted") return result("accepted", "保留原验收结论；当前工作区不代表历史候选", null);
    const root = find(s.projects, task.projectId).root;
    try {
      sourceNotes = planningSourceNotes(root, task, s.plans.find((item) => item.id === task.planId));
      if (!task.baseline) {
        const unownedAdmission = task.preflightFailure?.unownedWrites ||
          task.preflightFailure?.reason?.startsWith("写入范围内存在未分配的已有改动");
        const preflightGit = task.sources?.tickets || unownedAdmission ? this.ownershipGit(s, task) : undefined;
        assertFrozenTicket(root, task, preflightGit, s.plans.find(plan => plan.id === task.planId));
        if (unownedAdmission) {
          const error = unownedWriteError(task, preflightGit.dirty.filter(file => coversPath(task.writes, file)));
          if (error) throw error;
        }
        return task.state === "trial" ? blockedTrial("unrecoverable", "试用票缺少冻结基线") :
          result(task.preflightFailure?.classification ?? "waiting-admission", task.waitReason ?? "等待建立冻结基线", action("inspect"));
      }
      notices = this.specNotices(s, task, sourceNotes);
      const git = knownGit ?? this.ownershipGit(s, task);
      scannedGit = git;
      assertFrozenTicket(root, task, git, s.plans.find(plan => plan.id === task.planId));
      ownershipIgnoreDetails = git.ownershipIgnoreDetails;
      if (task.testMode && task.state === "trial" && this.hash(s,task) !== task.candidate) {
        const history = historicalDelivery(s,task,git);
        if (history?.pending) {
          const attention = s.tasks.find(peer => history.pending.includes(peer.id) &&
            ["changes_requested","blocked","paused","ready"].includes(peer.state));
          return result("waiting-successor", attention ? "请先核对后继票 " + attention.ticketKey + " 的待处理事项，保留原交付。" :
            "后继票尚在处理共享写入，等其汇总后重新核对。",
            attention ? {command:"diagnoseTask",args:{taskId:attention.id}} : null,
            {waitingFor:attention?.id ?? history.pending[0],pendingTasks:history.pending});
        }
        if (history) return result("verified-history",
          "原票交付和后继版本均已核对。保留原回执，整轮验收仍须核对当前版本。",
          { command:"roundAcceptance", args:{requirementId:task.requirementId} }, { deliveryChain:history.paths });
      }
      if (task.state === "paused" && !task.candidate) {
        const job = s.checkJobs.findLast(item => preparationRevision(s, task, item));
        if (job) {
          const nextAction = preparationRevision(s, task, job);
          return result("preparation-timeout", nextAction.message, nextAction, {
            checkId: job.check.id, hint: nextAction.message, ...preparationTiming(job.check,job.receipt),
            evidence: { command: "checkStatus", args: { jobId: job.id } },
          });
        }
      }
      let drift = baselineDrift(root, task, git, [...task.writes, ...readsFor(task)], { compareCandidate: true });
      const historicalCommit = drift?.historicalCommit;
      const pruned = committedOutsideBaseline(root, task, drift, git);
      const missing = missingOutsideBaseline(root, task, git).map(([file]) => file);
      if (pruned.length || missing.length) {
        const files = [...new Set([...pruned.map(([file]) => file), ...missing])];
        outsidePrune = { files, ...(missing.length && { missing }),
          message: missing.length ? "已排除确已缺失、Git 未跟踪且无在途写入责任的票外旧指纹。" :
            "这些票外文件已核实与当前提交一致，本次核对已排除 baseline.other 的旧指纹。",
          remedy: action("reviseSchedule", { pruneOutside: true, reason: "清理已核实的票外旧指纹", expectedHead: git.head }) };
      }
      if (missing.length && this.inspectionContext)
        this.inspectionContext.outsideMissingPrune = { taskId: task.id, head: git.head, revision: task.revision, scheduleVersion: task.scheduleVersion ?? 0 };
      if (pruned.length && ["paused", "trial"].includes(task.state) && this.inspectionContext)
        this.inspectionContext.outsidePruneHead = git.head;
      try { assertFingerprintMode(task); }
      catch (error) {
        if (task.state === "trial") {
          try { this.trialFingerprintScope(s, task, git); }
          catch (blocked) {
            const path = blocked.violations?.[0]?.path;
            const lacksProof = ["baseline.sources", "verification.checks", "candidate", "batch"].includes(path) ||
              path === "baseline.head" && drift?.conflicts.length && !drift.gitBlocker;
            return blockedTrial(lacksProof ? "unrecoverable" : "contract-invalid", blocked.message,
              { ...drift, violations: [...error.violations, ...(blocked.violations ?? [{ path: "baseline", message: blocked.message }])] });
          }
          return result("contract-invalid", "试用票待口径续接；续接后由原开发重取证据，重新交付后再试用。",
            action("reviseSchedule", { refreshBaseline: true, expectedHead: git.head, reason: "核对原候选后续接指纹口径" }),
            { violations: error.violations });
        }
        return result("contract-invalid", error.message, error.nextAction, { ...drift, violations: error.violations });
      }
      const records = drift ? recordedBaselineChanges(root, task, s.plans.find((item) => item.id === task.planId), git, drift) : [];
      if (task.candidate && drift && !records.length) {
        let proposal;
        try { proposal = this.deliveredReadConfirmation(s, task, root, git, drift); }
        catch (error) { if (error.verificationCode !== "contract-invalid") throw error; }
        if (proposal) {
          const { window, readDrift, retainedChecks, rerunChecks, readDeliveries } = proposal;
          return result("delivered-read-drift", "交付提交及别票文件版本已核实。请核对这些文件是否仅供参考；真实运行依赖仍须重验。",
            { ...action("confirmCommit", { expectedBase: window.from, expectedHead: window.to, paths: window.conflicts,
              confirmReadDrift: readDrift, reason: "已核对别票只读变动与各项检查的实际依赖" }), ownerRole: "controller" },
            { ...window, readDeliveries, retainedChecks, rerunChecks });
        }
      }
      // Candidate hashes can cover only writes. Check the frozen inputs before
      // deciding whether the original delivery can keep its evidence.
      if (task.candidate && drift?.committedBetween.some(file =>
        !drift.conflicts.includes(file) && overlaps([file], readsFor(task)))) {
        const scope = baselineDrift(root, task, git, [...task.writes, ...readsFor(task)]);
        drift = { ...drift, conflicts: scope.conflicts, inheritedConflicts: scope.inheritedConflicts,
          blockingCondition: drift.blockingCondition ?? scope.blockingCondition };
      }
      if (task.candidate && drift?.conflicts.length && !drift.gitBlocker && !drift.contentDrift && !records.length) {
        const confirmation = action("confirmCommit", { expectedBase: drift.from, expectedHead: drift.to,
          paths: drift.conflicts, reason: "核对候选内容与提交完全等价" });
        try {
          this.confirmCommitEvidence(s, task, confirmation.args, { git, drift, records });
          return result("baseline-drift-content-equivalent", "提交与已交付候选等价，主控确认后可保留原检查和交付。提交者身份未知。",
            confirmation, { ...drift, shortStatus: git.shortStatus.slice(0, 20), statusCount: git.shortStatus.length,
              origin: "unattributed", preservableChecks: true });
        } catch (error) {
          if (error.verificationCode === "ownership-timeout") throw error;
        }
      }
      const redBasis = task.redBaseline ?? task.baseline;
      const failedRed = task.verification.checks.filter(check => check.stage === "red").map(check =>
        s.checkJobs.findLast(job => job.taskId === task.id && job.revision === task.revision &&
          !job.invalidated && sameCheckRecipe(job.check, check)))
        .find(job => job?.state === "failed" && job.receipt?.exitCode === 0 && !job.receipt.environmentFailure &&
          (!job.redImplementationBaseline || job.redImplementationBaseline === redBasis.sources));
      const redScopeUnverified = task.redBaselinePending || !implementationScopeMatches(task, redBasis);
      const legacyHandoff = !task.candidate && !task.redBaseline && task.baseline.admissionOwnedDirty?.some(file =>
        !coversPath(task.verification.testWrites, file)) && !(task.testMode && task.scopePolicy &&
        task.developerChecksPending && task.baseline.sources === this.sourceInput(root,task)) &&
        (task.developerChecksPending || task.verification.checks.some(check => check.stage === "red" && !deliveryCheck(s, task, check)));
      if (failedRed || redScopeUnverified || legacyHandoff) {
        const repair = this.redBaselineRecovery(s, task, root, git);
        if (repair) {
          const pending = s.checkJobs.find(job => jobIncludes(job, task.id) && activeCheck(job));
          const reason = failedRed ? "红检查退出码 0，用例通过。请核对取红提交是否仍是未实现版本，并单独续接取红快照。" :
            redScopeUnverified ? "取红基线与当前写集不一致，可从已核对的历史提交续接取红快照。" :
              "准入时写集已有在途实现。请核对未实现版本所在提交后，单独续接取红快照。";
          return result("red-baseline-unverified", reason, pending ? action("checkStatus") : repair,
            { ...(pending && { afterChecks: repair }), ...(failedRed && { checkId: failedRed.check.id }) });
        }
        const manual = this.manualRedBaselineRecovery(task, git);
        const pending = manual && s.checkJobs.some(job => jobIncludes(job, task.id) && activeCheck(job));
        if (failedRed) {
          const reason = "红检查退出码 0，未取得目标断言失败。请核对原日志，确认用例执行了目标断言，以及取红实现是否已经包含待验证行为。";
          return result("red-exit-zero", reason, { command: "checkEvidence", args: { jobId: failedRed.id } },
            { checkId: failedRed.check.id, ...(manual && (pending ? { afterChecks: manual } : { actionRequired: manual })) });
        }
        if (manual) {
          const message = "无法自动定位取红快照。请核对包含必要前置、尚未实现本票行为的提交，填写 redBaselineHead 和核对依据。";
          return result("red-baseline-unverified", message, action(pending ? "checkStatus" : "describeDrift"),
            pending ? { afterChecks: manual } : { actionRequired: manual });
        }
      }
      if (drift?.contentDrift && drift.from === drift.to && !drift.gitBlocker)
        return result("contract-invalid", "候选输入已变化，须按原票重新交付",
          action("rework", { reason: "已核对候选输入变化，按原票重新交付" }), drift);
      if (drift && !drift.blockingCondition && !records.length) {
        historyAdvance = drift;
        if ((task.preflightFailure || pruned.length) && task.state === "queued" && drift.from !== drift.to) {
          assertOutsideScope(root, task, this.foreignWrites(s, task), git, pruned);
          return result("history-advance", "Git 前移未触及冻结范围，原票可重新准入",
            action("reviseSchedule", { reason: "已提交的票外改动完成对账", refreshBaseline: true, expectedHead: drift.to }));
        }
      } else if (drift) {
        const status = git.shortStatus.slice(0, 20);
        const gitContext = { shortStatus: status, statusCount: git.shortStatus.length };
        const explicit = drift.conflicts.length || records.length;
        let blockingCondition = drift.blockingCondition;
        const blockingConditions = [];
        if (drift.gitBlocker) blockingConditions.push({ condition: "git-baseline-unsafe", reason: drift.gitBlocker, remedy: action("inspect"), effect: "核对冻结分支和基线；程序不改变 Git 历史" });
        if (drift.conflicts.length) blockingConditions.push({ condition: "committed-scope-overlap", paths: drift.conflicts.slice(0, 8), pathCount: drift.conflicts.length });
        if (records.length) blockingConditions.push({ condition: "recorded-baseline", paths: records.map((item) => item.file),
          remedies: sourceNotes.filter((note) => records.some((item) => item.file === note.file)).map((note) => note.nextAction),
          effect: "核对已入库文件保留冻结正文或仅追加受认可记录，逐文件确认提交指纹" });
        if (explicit) {
          try {
            const scope = this.committedRebindScope(s, task, root, git, drift, records, { allowDirtyWrites: true, allowPromotedReads: true, allowReadDrift: true });
            const { paths: overlap, checkInputDrift, dirtyWrites, promotedReads, readDrift } = scope;
            const dirtyWritePaths = Object.keys(dirtyWrites);
            const hasReadDrift = Object.keys(readDrift).length > 0;
            const redInvalidations = rebindRedChecks(s, task, root, git, scope);
            const replay = committedRedReplay(s, task, root, git, scope, redInvalidations);
            if (replay?.blocked) return result("contract-invalid", replay.blocked, action("inspect"),
              { ...drift, ...gitContext, redInvalidations, redReplay: replay, blockingConditions: [
                ...blockingConditions, { condition: "unproven-red-replay", reason: replay.blocked }] });
            const reportId = (hasReadDrift || replay) && rebindDeliveryReport(task);
            const rerunRed = redInvalidations.map(item => item.checkId);
            const resume = { ownerRole: "controller", ...action("rebindCommittedWork", { reason: hasReadDrift
              ? "核对本票写集与别票交付的只读文件版本后，沿原票在新基线上重新取证"
              : "主控核对提交差异与原票写集归属后沿原票重绑",
              expectedBase: drift.from, expectedHead: drift.to, confirmPaths: overlap,
              ...(reportId && { expectedDeliveryReportId: reportId }),
              ...(dirtyWritePaths.length && { confirmOwnedDirty: dirtyWrites }),
              ...(hasReadDrift && { confirmReadDrift: { ...readDrift } }),
              ...(promotedReads.length && { confirmReadPromotion: promotedReads }),
              ...(records.length && { confirmRecordedBaseline: Object.fromEntries(records.map(({ file, toDigest }) => [file, toDigest])) }) }) };
            for (const item of blockingConditions) item.remedy = resume;
            const stopped = ["paused", "queued"].includes(task.state) && !task.candidate;
            const changedEvidence = task.candidate && !drift.contentDrift && task.verification.checks.find(check =>
              check.stage !== "red" && !leadCheck(check) && (hasReadDrift || checkInputDrift.some(item => item.checkIds.includes(check.id))) &&
              !deliveryCheck(s, task, check));
            const evidence = task.candidate && (hasReadDrift || checkInputDrift.length)
              ? [changedEvidence?.id ?? task.verification.checks.find(check => check.stage === "full").id] : [];
            const next = stopped || reportId ? resume : ["assigned", "rework"].includes(task.state)
              ? action("yieldForSchedule", { reason: "写集已提交，停写后交主控核对归属" })
              : { ...action("rework", { reason: "归档旧交付证据，暂停并核对提交归属", adjustScope: true,
                ...(evidence.length && { evidence }) }), ownerRole: "controller" };
            const classification = changedEvidence ? "evidence-missing" :
              records.length && !drift.conflicts.length ? "baseline-drift-record-rebindable" : "baseline-drift-owned-rebindable";
            return result(classification,
              (hasReadDrift ? "其他票已交付冻结只读输入的新版本。主控核对路径和版本后可沿原票重绑。" : "主控显式确认后可沿原票重绑。") +
                (replay ? "按原票 check 在隔离副本验证本票与别票改动。" :
                  rerunRed.length ? "须在原实现基线上重取失效的红，再补齐新 HEAD 的失效检查。" : "核对重绑回执，在新 HEAD 补齐失效的检查。"),
              next,
              { ...drift, ...gitContext, blockingConditions, ...(checkInputDrift.length && { checkInputDrift }),
                ...(dirtyWritePaths.length && { dirtyWrites: dirtyWritePaths }),
                ...(promotedReads.length && { promotedReads }),
                ...(changedEvidence && { checkId: changedEvidence.id }), ...(replay && { redReplay: redReplayReceipt(replay) }),
                 rerunRed, ...(rerunRed.length && { invalidatedBy: redInvalidations[0].invalidatedBy, redInvalidations }), ...(records.length && { recordedBaseline: records }),
                recovery: { candidate: resume, executable: false, requiredParameters: ["reason"], remainingBlockers: stopped || reportId ? [] : ["先交回并暂停原票"],
                  effect: "保留原票及历史，更新工作基线和待补检查清单" },
                ...(stopped ? {} : { afterStop: resume }) });
          } catch (error) {
            blockingCondition = [drift.blockingCondition, error.message].filter(Boolean).join("；");
            if (!drift.gitBlocker) {
              const dirtyPaths = git.dirty.slice(0, 8);
              blockingConditions.push({ condition: "owned-rebind-precondition", reason: error.message,
                ...(dirtyPaths.length && { paths: dirtyPaths, pathCount: git.dirty.length }), remedy: action("inspect"),
                effect: "保留当前文件；核对原票和 Git 状态，剩余业务改动另行确认处理" });
            }
          }
        }
        if (!blockingCondition) {
          try { assertOutsideScope(root, task, this.foreignWrites(s, task), git, pruned); }
          catch (error) { blockingCondition = error.message; }
        }
        const unconfirmed = git.dirty.filter((file) => coversPath(task.writes, file) && !task.ownedDirty.includes(file));
        if (!blockingCondition && unconfirmed.length) blockingCondition = "须先核实已有改动归属并填写 ownedDirty：" + unconfirmed.join("、");
        if (blockingCondition && task.state === "trial")
          return blockedTrial(drift.contentDrift && !drift.gitBlocker ? "unrecoverable" : "baseline-drift-blocked",
            blockingCondition, { ...drift, ...gitContext, blockingCondition, blockingConditions });
        const handoff = blockingCondition && reworkHandoffOption(s, task);
        if (handoff) return result("baseline-drift-blocked", blockingCondition, handoff,
          { ...drift, ...gitContext, blockingCondition, blockingConditions, resolution: handoff.message });
        const refresh = action("reviseSchedule", { reason: "核对后重绑 Git 基线", refreshBaseline: true, expectedHead: drift.to });
        const remedies = blockingCondition && task.state === "paused" &&
          !s.checkJobs.some(job => jobIncludes(job, task.id) && activeCheck(job)) ? scopeRemedies() : [];
        const nextAction = blockingCondition ? action("describeDrift") : ["queued", "paused"].includes(task.state) ? refresh :
          ["assigned", "rework"].includes(task.state) ? action("yieldForSchedule", { reason: "Git 基线漂移，停写后交回" }) :
          action("rework", { reason: "Git 基线漂移，保留旧证据后续接", adjustScope: true });
        return result(blockingCondition ? "baseline-drift-blocked" : "baseline-drift-rebindable",
          blockingCondition ?? "HEAD 已前移，提交差异未触及冻结读写或检查输入", nextAction,
          { ...drift, ...gitContext, blockingCondition, ...(records.length && { recordedBaseline: records }),
            recovery: { candidate: blockingCondition ? null : refresh, executable: !blockingCondition && nextAction === refresh,
              requiredParameters: [], remainingBlockers: blockingCondition ? [blockingCondition] : nextAction !== refresh ? ["先交回并暂停原票"] : [],
              effect: "仅在满足安全前移条件时保留原票并重绑" },
            ...(blockingConditions.length && { blockingConditions }),
            ...(remedies.length && { scopeRemedies: remedies }),
            ...(blockingCondition && { resolution: "保留当前文件和原票证据。只有取得新的范围授权、核对规划与派发参数后，才能用 previewPlan 和 dispatchPlan 建立后继票；当前诊断不会生成重建命令。" }),
            ...(nextAction && nextAction !== refresh && { afterStop: refresh }) });
      }
      verifySharedInputs(root, task);
      let outside, registrationChanges;
      try { assertOutsideScope(root, task, this.foreignWrites(s, task), git, pruned); }
      catch (error) {
        if (!error.outsideFile) throw error;
        outside = error;
      }
      if (task.testMode && task.scopePolicy && task.developerChecksPending && !redScopeUnverified) {
        if (!outside && !needsFileRegistration(task)) registrationChanges = trialChecks().registrationChanges(root,task);
        const review = registrationRecovery().registrationReview(this,s,task,root,git,outside,registrationChanges);
        if (review) return result("contract-invalid",review.reason,review.nextAction,review);
      }
      if (outside) throw outside;
      if (interventionPause) return result("task-stopped", interventionPauseReason, action("inspect"));
      const confirmed = task.confirmedCommit;
      if (["ready", "trial"].includes(task.state) && confirmed?.reportId && confirmed.reportId === task.deliveredManifest?.reportId) {
        const pending = task.verification.checks.filter(check => confirmed.rerunChecks?.includes(check.id) && !deliveryCheck(s, task, check));
        if (pending.length) {
          const checkIds = pending.map(check => check.id);
          const evidence = pending.filter(check => !leadCheck(check)).map(check => check.id);
          return result("checks-invalidated", "已核对别票文件，原票只需补齐这些检查：" + checkIds.join("、"),
            { ...action("rework", { reason: "在确认过的基线上补齐受影响的冻结检查", evidence }), ownerRole: "controller" },
            { checkId: checkIds[0], rerunChecks: checkIds, retainedChecks: confirmed.preservedChecks });
        }
      }
      const suggested = task.state === "paused" && writeExpansionRemedy(root, task);
      if (suggested) return result("write-scope-review", task.waitReason, suggested.nextAction,
        { suggestedTests: suggested.suggestedTests, actionRequired: { ...suggested.nextAction, requiredParameters: ["reason"] } });
      if (task.state === "queued" && task.scopeConflict) return scopeConflictResult();
      if (deliveryIssue || wait) return sessionIssue();
      if (redScopeUnverified) {
        const pending = s.checkJobs.some(job => jobIncludes(job, task.id) && activeCheck(job));
        return result("red-baseline-unverified", "无法证明原取红快照覆盖当前写集。核对未实现版本的历史提交后，单独续接取红快照。",
          action(pending ? "checkStatus" : "describeDrift"),
          { actionRequired: { ...action("reviseSchedule", { realignRedBaseline: true, expectedHead: git.head }),
            requiredParameters: ["redBaselineHead", "reason"], ownerRole: "controller" } });
      }
      if (task.scopeWait) return result("scope-waiting",
        "新增文件仍被占用，收到变更通知后由原责任开发用新操作编号重新登记。", null, {peerId:task.scopeWait.peerId});
      if (needsFileRegistration(task)) return result("scope-not-registered",
        "责任开发须先只读定位，再用 registerScope 登记预授权内的具体文件和理由。",
        { ...action("registerScope"), ownerRole:"developer", ownerId:task.developerId, requiredParameters:["reason"] },
        { scopePending:true });
      if (task.testMode && task.developerChecksPending && task.scopePolicy) {
        const problem = trialChecks().registrationProblem(root,task,registrationChanges);
        if (problem) {
          const remedy = trialChecks().registrationRecovery(task,problem,git);
          return result("contract-invalid",remedy.reason,remedy.nextAction,{...remedy,developerChecksPending:true});
        }
      }
      if (task.developerChecksPending) return result("checks-not-registered",
        registrationStep(task)?.message ?? "责任开发应在保持原取红实现的情况下用 registerChecks 冻结检查；原票的验收、资源与读写边界已冻结",
        { ...(task.testMode && task.scopePolicy
          ? { ...action("registerChecks"), requiredParameters:["checks"] }
          : action("inspect", { section: "full" })), ownerRole:"developer", ownerId:task.developerId },
        { developerChecksPending: true });
      if (task.candidate && !historicalCommit && this.hash(s, task) !== task.candidate) return result("contract-invalid",
        "候选输入已变化，须按原票重新交付", action("rework", { reason: "已核对候选输入变化，按原票重新交付" }));
      const checkBlocker = (check) => {
        const inputFor = currentReceiptInputs(root, task, check);
        const job = s.checkJobs.findLast(item => item.taskId === task.id && item.check.id === check.id &&
          (item.state === "passed" || item.state !== "reused" && !item.invalidated && sameCheckRecipe(item.check, check) &&
            (item.preparing || checkContentMatches(item, inputFor(item)))));
        const invalidation = job?.state === "passed" && (invalidatedReceiptReason(task, check, job, inputFor(job), root) ||
          check.externalArtifacts && !artifactsMatch(s,task,job) && "外部交付文件、授权或摘要已变化，须重新生成并验证");
        const blocker = invalidation ? { blocker: "checks-invalidated", checkId: check.id, previousJobId: job.id, invalidationReason: invalidation,
          ...(job.invalidatedBy && { invalidatedBy: job.invalidatedBy }) }
          : { blocker: "checks-missing", checkId: check.id };
        const expired = invalidation ? `检查 ${check.id} 的已通过回执 ${job.id} 已失效：${invalidation}。须按原编号重跑。` : "";
        const failedProbe = leadCheck(check) && job?.state === "failed" && !job.environmentFailure;
        const suggestion = failedProbe ? { command: "checkEvidence", args: { jobId: job.id } } :
          job?.classification === "preparation-timeout" ? preparationActionView(s, job, task) :
          job?.redFailureReason && job.nextAction ? job.nextAction : evidenceNextAction(task, check, controller(s, task.projectId)?.id);
        const inactiveDeveloper = suggestion.command === "check" && !leadCheck(check) &&
          !this.canRunDeveloperCheck(task, suggestion.ownerId ?? task.developerId);
        if (inactiveDeveloper) {
          if (task.state === "paused") {
            const pending = s.checkJobs.some(job => jobIncludes(job, task.id) && activeCheck(job));
            return result("check-paused", expired + "原票已暂停，恢复调度后由责任开发执行冻结检查。",
              pending ? action("checkStatus") : { ...action("resumeTask", { reason: "沿原票恢复冻结检查" }), ownerRole: "controller" }, blocker);
          }
          if (task.state === "queued")
            return result("waiting-admission", expired + (task.waitReason ?? "等待重新准入后执行冻结检查"), null, blocker);
        }
        if (invalidation) {
          const rerun = evidenceNextAction(task, check, controller(s, task.projectId)?.id);
          const next = inactiveDeveloper ? rerun.returnToOwner ?? action("inspect") : rerun;
          return result("checks-invalidated", expired, next, { ...blocker, actionRequired: next,
            evidence: { command: "checkEvidence", args: { jobId: job.id } } });
        }
        const review = sharedInputReview(s, task, job);
        return result(job?.classification ?? "evidence-missing", `检查 ${check.id}：${job?.error ?? "缺少有效回执"}`,
          inactiveDeveloper && suggestion.returnToOwner ? { ...suggestion.returnToOwner, ownerRole: "controller" } : suggestion, { message:suggestion.message,blocker: "checks-missing", checkId: check.id,
              ...(job?.receipt?.redProofDiagnostics && { redProofDiagnostics: job.receipt.redProofDiagnostics }),
              ...(review && { sharedInputReview: review }),
              ...(leadCheck(check) && (!job || failedProbe) &&
                !s.checkJobs.some(item => jobIncludes(item, task.id) && activeCheck(item)) &&
                { actionRequired: this.leadCheckRevisionAction(task, check) }),
              ...(inactiveDeveloper && { reference: evidenceNextAction(task, check, controller(s, task.projectId)?.id) }),
              ...(job&&{evidence:{command:activeCheck(job)?'checkStatus':'checkEvidence',args:activeCheck(job)?{taskId:task.id}:{jobId:job.id}}}),
          ...(job?.environmentFailure && { environmentFailure: true, environmentFailureReason: job.environmentFailureReason,
            hint: job.receipt?.redProofDiagnostics?.verdict === "preparation-failed" ? job.hint : suggestion.message ?? job.hint,
            membersCanRetry: job.membersCanRetry }),
          ...(job?.classification==='preparation-timeout' && preparationTiming(job.check,job.receipt)) });
      };
      if (task.state === "changes_requested") {
        const review = task.reviews.at(-1);
        const probeReview = probeContractReview(task);
        const amended = probeReview && task.scheduleHistory?.findLast(entry => entry.leadCheckRevision?.reviewId === probeReview.id);
        const actions = probeReview ? task.verification.checks.filter(leadCheck).map(check => this.leadCheckRevisionAction(task, check)) : [];
        return result(review?.classification ?? "evidence-missing", review?.findings ?? "审查未通过",
          amended ? this.probeReviewAction(task, probeReview, amended.leadCheckRevision) : action("inspect"),
          { ...(actions.length === 1 && { actionRequired: actions[0] }), ...(actions.length > 1 && { remedies: actions }) });
      }
      const developerChecks = task.verification.checks.filter(item => !leadCheck(item));
      if (recoveringFingerprint(task)) {
        const order = { red: 0, green: 1 };
        developerChecks.sort((a, b) => (order[a.stage] ?? 2) - (order[b.stage] ?? 2));
      }
      if (!historicalCommit) {
        for (const check of developerChecks) {
          if (!deliveryCheck(s, task, check)) return checkBlocker(check);
        }
      }
      if (!task.candidate) return result("evidence-missing", "尚未提交同候选的交付报告", action("inspect"));
      assertDeliveryProof(s, task, false, historicalCommit);
      if (["reviewing", "waiting_review"].includes(task.state))
        return result("evidence-missing", task.waitReason ?? "缺少当前候选的独立审查通过回执", action("inspect"), { blocker: "review-missing" });
      if (task.state === "waiting_verification") {
        const pending = task.verification.checks.find((item) => leadCheck(item) && !validCheck(s, task, item));
        if (pending) return checkBlocker(pending);
      }
      if (task.batchId && task.state === "waiting_batch") {
        const batch = find(s.validationBatches, task.batchId);
        const job = s.checkJobs.findLast((item) => item.batchId === batch.id);
        return result(job?.classification ?? "evidence-missing", `累计验证：${job?.error ?? batch.state}`,
          job ? { command: "checkEvidence", args: { jobId: job.id } } : action("inspect"));
      }
      if (["ready", "trial"].includes(task.state)) {
        assertDeliveryProof(s, task, true, historicalCommit);
        if (task.batchId) this.verifyBatchReceipt(s, task, historicalCommit);
        if (task.state === "trial") {
          const round = roundProgress(s.tasks, s.plannedTickets, task.requirementId);
          return round.state === "ready"
            ? result("awaiting-user", "本轮已全部汇总，可准备集中验收步骤", null,
              { round, actionRequired: { command: "roundAcceptance", args: { requirementId: task.requirementId } } })
            : result("waiting-round", "本票试用步骤已收集，继续推进本轮剩余票", null, { round });
        }
        return result("ready", "当前候选证据满足程序门槛，待主控汇总", null,
          { actionRequired: { command: "summarize", args: { taskId: task.id }, requiredParameters: ["instructions", "decision"] } });
      }
      return result("evidence-missing", task.waitReason ?? "当前流程尚未达到交付门槛", action("inspect"));
    } catch (error) {
      if (error.outsideFile && scannedGit) {
        const files = (error.outsideFiles ?? [error.outsideFile]).map(file => this.outsideOwnership(s, task, file, scannedGit));
        const outsideOwnership = files.find(item => !item.reason) ?? files[0];
        if (!outsideOwnership.reason) {
          const { unowned, snapshotAt } = outsideOwnership;
          const pending = s.checkJobs.some(job => jobIncludes(job, task.id) && activeCheck(job));
          const canConfirmOwnership = files.some(item => item.unowned || item.candidates?.length) &&
            scannedGit.indexClean && scannedGit.branch === task.baseline.branch && scannedGit.branch !== "HEAD";
          const canConfirmNow = canConfirmOwnership && this.canConfirmForeignDirty(s, task);
          const pause = !pending && canConfirmOwnership && !canConfirmNow && this.foreignDirtyPause(task);
          const confirmation = { ...action("confirmForeignDirty", { expectedHead: scannedGit.head,
            reason: unowned ? "已核对该票外改动没有活动责任票，确认保留其当前字节" : "已核对票外文件的责任票" }),
            ownerRole: "controller", snapshotAt, snapshotStaleMs: Math.max(0, Date.now() - snapshotAt),
            message: unowned ? "核对后确认当前字节，取样之后字节可能变化。" : "责任方仍在写入时请用 confirmByOwnership，由平台读取当前字节。" };
          const strict = files.filter(item => item.unowned).map(item => [item.file, { taskId: null, sha256: item.sha256 }]);
          const owned = files.filter(item => item.candidates?.length === 1).map(item => [item.file, { taskId: item.candidates[0].taskId }]);
          if (strict.length) confirmation.args.confirmForeignDirty = Object.fromEntries(strict);
          if (owned.length) confirmation.args.confirmByOwnership = Object.fromEntries(owned);
          const ambiguous = files.filter(item => item.candidates?.length > 1);
          const choices = ambiguous.flatMap(item => item.candidates.map(peer => ({
            ...peer, file: item.file, ...(ambiguous.length === 1 && { args: { ...confirmation.args,
              confirmByOwnership: { ...confirmation.args.confirmByOwnership, [item.file]: { taskId: peer.taskId } } } }),
          })));
          const chooseOwner = choices.length ? { ...confirmation, choices, requiredParameters: ["confirmByOwnership"],
            requiredOwnerByFile: Object.fromEntries(ambiguous.map(item => [item.file, item.candidates.map(peer => peer.taskId)])),
            message: "逐文件选定责任票，把选择合并到 confirmByOwnership 后一次提交。" } : null;
          const nextAction = pending ? action("checkStatus") : pause ||
            (canConfirmNow && !chooseOwner ? confirmation : action("inspect"));
          const remedy = pending ? "先等原票检查结束或对账，再重新诊断获取最新文件摘要。" :
            pause ? "先由主控暂停原票，再重新诊断并执行 confirmForeignDirty 核对最新归属。" :
            canConfirmNow && unowned ? "核对该文件的来源。需入库时由授权人提交；需保留现有字节时，用 confirmForeignDirty 确认当前 SHA-256。" :
            canConfirmNow ? "核实责任票后可对账。责任方仍在写入时请用 confirmByOwnership，由平台读取当前字节。" :
              "请核对责任票、原分支和暂存区。当前阶段无法确认该文件归属。";
          return result("contract-invalid", `发现未归属的改动：${summarizePaths(files.map(item => item.file))}。${remedy}`, nextAction, {
            outsideOwnership: { ...outsideOwnership, files, hasMore: Boolean(error.moreOutsideFiles), canConfirmNow, snapshotStaleMs: confirmation.snapshotStaleMs },
            ...(pause && { afterStop: chooseOwner ?? confirmation }),
            ...(canConfirmNow && chooseOwner && { actionRequired: chooseOwner }),
          });
        }
        return result("contract-invalid", error.message, action("inspect"), { outsideOwnership: { ...outsideOwnership, files,
          hasMore: Boolean(error.moreOutsideFiles), canConfirmNow: false } });
      }
      if (error.nextAction) return result(error.verificationCode, error.message, error.nextAction,
        { ...(error.violations && { violations: error.violations }), ...(error.unownedWrites && {
          unownedWrites: error.unownedWrites, actionRequired: { ...error.nextAction, requiredParameters: ["reason"] },
        }) });
      if (task.state === "trial" && error.verificationCode === "contract-invalid")
        return blockedTrial("contract-invalid", error.message);
      return result(error.verificationCode ?? "evidence-missing", error.message, action("inspect"));
    }
  }
  reviewTestChanges(task, review, options) {
    return testReviewEvidence(task, review, options);
  }
  deliveryEvidence(s, task, args) {
    verify(task.verification && task.candidate, "evidence-missing", "没有已受理的冻结候选，请先用 diagnoseTask 核对原票");
    verify(args.candidate === undefined || args.candidate === task.candidate, "contract-invalid", "请求的候选与当前原票不一致");
    verify(task.state !== "accepted", "evidence-missing", "已验收票的历史证据请用 inspect 和 checkEvidence 查看；当前工作区不是历史快照");
    const root = find(s.projects, task.projectId).root;
    const git = this.verifyScope(s, task);
    const historicalCommit = git.drift?.historicalCommit;
    verify(historicalCommit || this.hash(s, task) === task.candidate, "contract-invalid", "候选输入已变化，不能复用旧证据；请沿原票重新交付");
    const report = task.reports.findLast((item) => item.revision === task.revision && item.candidate === task.candidate);
    const review = task.reviews.findLast((item) => item.candidate === task.candidate &&
      (item.revision === undefined ? report && item.at >= report.at : item.revision === task.revision));
    const batchJob = task.batchReceiptId && s.checkJobs.find((job) => job.id === task.batchReceiptId);
    let batchValid = false;
    if (batchJob) {
      try { this.verifyBatchReceipt(s, task, historicalCommit); batchValid = true; } catch { /* Leave stale batch evidence marked invalid. */ }
    }
    const result = { taskId: task.id, candidate: task.candidate, head: git.head, reportId: report?.id,
      ...(historicalCommit && { deliveryCommit: historicalCommit }),
      planning: task.sources, sourceNotes: planningSourceNotes(root, task, s.plans.find((item) => item.id === task.planId)),
      files: report?.manifest?.files ?? [], testChanges: report?.manifest?.testChanges ?? [],
      acceptance: task.verification.acceptance,
      independentReview: { required: task.risk === "high", ...(review && { verdict: review.verdict, reportId: review.id }),
        ...(task.riskItems?.length && { riskItems: task.riskItems }),
        ...(review?.riskAssessment && { riskAssessment: review.riskAssessment }) },
      ...(report?.dimensions && { developerDimensions: report.dimensions }),
      ...(task.controllerEvidence?.candidate === task.candidate && { controllerEvidence: task.controllerEvidence }),
      ...(task.batchId && { batch: { batchId: task.batchId, valid: batchValid,
        ...(batchValid && { evidence: { command: "checkEvidence", args: { jobId: batchJob.id } } }) } }),
      checks: task.verification.checks.map((check) => {
        const job = !historicalCommit && deliveryCheck(s, task, check);
        const reusable = Boolean(job && (leadCheck(check) || report?.checks.some((proof) => proof.jobId === job.id)));
        const historical = historicalCommit && historicalCheck(s, task, check);
        return { id: check.id, stage: check.stage, argv: check.argv, covers: check.covers, inputs: check.inputs,
          expectedExit: check.expectedExit, expectedOutput: check.expectedOutput, failureOutput: check.failureOutput,
          ...(check.externalArtifacts && {externalArtifacts:(job || historical)?.receipt?.externalArtifacts ?? []}),
          reusable, owner: leadCheck(check) ? "controller" : "developer",
          ...(job && job.taskId !== task.id && { redNotApplicable: true, upstreamTaskId: job.taskId }),
          ...(historical && { historicalEvidence: { command: "checkEvidence", args: { jobId: historical.id } } }),
          ...(reusable && { exitCode: job.receipt?.exitCode, evidenceHead: JSON.parse(job.input)[0], evidence: { command: "checkEvidence", args: { jobId: job.id } } }) };
      }),
    };
    if (args.file !== undefined) {
      const [file] = scopePaths([args.file]);
      verify(result.files.some((entry) => entry.file === file), "contract-invalid", "只可查看候选交付清单中的相对路径");
      result.change = candidateDiff(root, git, file,
        report?.manifest?.deliveryBase ?? (historicalCommit ? report?.manifest?.head : undefined), historicalCommit);
      if (!historicalCommit) verify(this.hash(s, task) === task.candidate && gitState(root).head === git.head,
          "contract-invalid", "读取差异期间候选或 Git HEAD 已变化");
    }
    return result;
  }
  canRunDeveloperCheck(task, roleId) {
    return roleId === task.developerId && (["assigned", "rework"].includes(task.state) || recoveringFingerprint(task));
  }
  checkResponsibility(task, check, role) {
    need(leadCheck(check)
      ? role.kind === "controller" && task.state === "waiting_verification" && !recoveringFingerprint(task)
      : this.canRunDeveloperCheck(task, role.id),
    "该检查不属于当前角色或阶段");
    if(leadCheck(check)) {
      const issue=probeSeparationIssues(task.verification.checks).find(issue=>issue.checkId===check.id);
      verify(!issue,'contract-invalid',issue?.message);
      verify(check.timeoutMs<=60000,'contract-invalid','主控冻结探针最多 60000ms，不得扩充为开发 full/regression');
    }
  }
  redCommitSnapshot(root, task, git, args) {
    assertCommitReference(args.expectedHead, git.head, "expectedHead");
    const head = args.redBaselineHead;
    verify(typeof head === "string" && /^[a-f0-9]{40,64}$/.test(head),
      "contract-invalid", "redBaselineHead 须是已核对的完整提交哈希");
    assertFingerprintMode(task);
    verify(git.branch === task.baseline.branch && git.branch !== "HEAD" && git.indexClean,
      "contract-invalid", "确认取红提交须在原分支且暂存区干净");
    try { readGit(root, ["merge-base", "--is-ancestor", head, git.head]); }
    catch (error) {
      if (error.verificationCode === "ownership-timeout") throw error;
      verify(false, "contract-invalid", "redBaselineHead 须为当前 HEAD 或其祖先");
    }
    // The recorded Git commit is only the base layer of a verified handoff.
    // A redundant request from an older controller must not discard overlays.
    if (usesDeliveryRed(task) && head === task.redBaseline.head) {
      assertRedDeliveryScope(task);
      const projected = projectImplementationBaseline(root, task, task.writes, task.redBaseline);
      verify(projected, "contract-invalid", "无法核对原交付副本，请保留现场，核对承接记录");
      return projected;
    }
    const proof = implementationSnapshotAtCommit(root, task, head);
    verify(proof, "contract-invalid", "无法从 redBaselineHead 读取当前写集的实现");
    const previous = task.redBaseline;
    if (previous?.replay) {
      if (head === previous.replay.basisHead) {
        const projected = projectImplementationBaseline(root, task, task.writes, previous);
        verify(projected, "contract-invalid", "调整后的范围无法证明原票补丁，请核对交付及取红提交");
        return projected;
      }
      try { readGit(root, ["merge-base", "--is-ancestor", previous.replay.targetHead, head]); }
      catch (error) {
        if (error.status !== 1) throw error;
        verify(false, "contract-invalid", "新的取红提交须包含已核对的别票交付，或选用原隔离取红基线");
      }
    }
    return { head, writes: [...task.writes], ...proof, ...((task.testMode || previous?.replay || previous?.isolated) && { isolated: true }) };
  }
  inheritedRedBaseline(s, task, root, git) {
    const predecessors = s.tasks.filter(peer => peer.projectId === task.projectId &&
      (peer.supersededBy === task.id || peer.id === task.upstreamRedTaskId) &&
      peer.verification && peer.baseline?.fingerprintEol === fingerprintEol);
    for (const peer of predecessors) {
      const prior = { ...peer, writes: originalTaskWrites(peer) };
      const projected = projectImplementationBaseline(root, prior, task.writes, prior.redBaseline ?? prior.baseline);
      if (!projected || !implementationScopeMatches(task, projected)) continue;
      try {
        const snapshot = this.redCommitSnapshot(root, task, git, { expectedHead: git.head, redBaselineHead: projected.head });
        if (snapshot.sources === projected.sources) return snapshot;
      } catch (error) {
        if (error.verificationCode !== "contract-invalid") throw error;
      }
    }
  }
  redBaselineRecovery(s, task, root, git) {
    if (!task.baseline || releasedTaskScope(task) || task.state === "accepted" ||
        git.branch !== task.baseline.branch || git.branch === "HEAD" || !git.indexClean) return null;
    const expected = task.redBaseline ?? task.baseline;
    const needsProjection = task.redBaselinePending || !implementationScopeMatches(task, expected);
    const projection = this.inheritedRedBaseline(s, task, root, git) ??
      (needsProjection ? projectImplementationBaseline(root, task, task.writes, expected) : null);
    if (needsProjection && !projection) return null;
    // A dirty implementation admitted without a separate red snapshot only has a working-tree fingerprint.
    // A different Git fingerprint does not identify which behavior was missing.
    if (!projection && !task.redBaseline && task.baseline.admissionOwnedDirty?.some(file =>
      !coversPath(task.verification.testWrites, file))) return null;
    const head = projection?.head ?? expected.sourcesHead ?? expected.head;
    if (!/^[a-f0-9]{40,64}$/.test(head ?? "")) return null;
    const args = { taskId: task.id, realignRedBaseline: true, expectedHead: git.head, redBaselineHead: head,
      reason: "核对取红提交仍是行为未实现版本，仅续接取红基线" };
    let proposed;
    try { proposed = this.redCommitSnapshot(root, task, git, args); }
    catch (error) {
      if (error.verificationCode !== "contract-invalid") throw error;
      return null;
    }
    if (projection && proposed.sources !== projection.sources || !needsProjection && proposed.sources === expected.sources) return null;
    return { command: "reviseSchedule", args, ownerRole: "controller" };
  }
  manualRedBaselineRecovery(task, git) {
    if (releasedTaskScope(task) || task.state === "accepted" || git.branch !== task.baseline.branch ||
        git.branch === "HEAD" || !git.indexClean || task.baseline.fingerprintEol !== fingerprintEol) return null;
    return {
      command: "reviseSchedule",
      args: { taskId: task.id, realignRedBaseline: true, expectedHead: git.head },
      ownerRole: "controller",
      requiredParameters: ["redBaselineHead", "reason"],
      candidateHeads: { currentHead: git.head, admissionHead: task.baseline.head },
    };
  }
  realignRedBaseline(s, task, args, role) {
    need(Object.keys(args).every(key => ["taskId", "realignRedBaseline", "expectedHead", "redBaselineHead", "reason"].includes(key)),
      "取红快照续接须单独执行");
    const blockers = [];
    if (!task.baseline || !task.verification || releasedTaskScope(task) || task.state === "accepted" ||
        !(task.developerChecksPending || task.verification.checks.some(check => check.stage === "red")))
      blockers.push({ code: "red-baseline-state", detail: `原票 state=${task.state}，须持有未释放的冻结红检查契约` });
    const jobs = s.checkJobs.filter(job => jobIncludes(job, task.id) && activeCheck(job));
    if (jobs.length) blockers.push({ code: "active-checks", detail: "取红快照续接须等在途检查完成或对账", jobIds: jobs.map(job => job.id) });
    if (blockers.length) throw Object.assign(Error(blockers.map(item => item.detail).join("；")), {
      verificationCode: "contract-invalid", blockers,
      ...(jobs.length && { nextAction: { command: "checkStatus", args: { taskId: task.id } } }),
    });
    const root = find(s.projects, task.projectId).root;
    const git = this.ownershipGit(s, task);
    assertFrozenTicket(root, task, git, s.plans.find(plan => plan.id === task.planId));
    const snapshot = this.redCommitSnapshot(root, task, git, args);
    const previous = task.redBaseline ?? task.baseline;
    const reason = text(args.reason, "取红续接依据");
    if (task.testMode && task.developerChecksPending && snapshot.isolated) {
      snapshot.registrationSources = this.sourceInput(root,task);
    }
    task.redBaseline = snapshot;
    delete task.redBaselinePending;
    if (task.digestDiagnosis?.registrationPause) delete task.digestDiagnosis;
    const rerunRed = task.verification.checks.filter(check => check.stage === "red" && !deliveryCheck(s, task, check)).map(check => check.id);
    const resumed = task.state === "paused" && !task.pausedFrom && task.assignee === task.developerId;
    if (resumed) {
      this.assertQuestionsAnswered(s, task, "developer");
      resumeTask(s, task, role, reason);
      task.resumeState = "rework";
      this.retire(s, task.id);
    }
    const audit = { taskId: task.id, redBaselineHead: snapshot.head, previousSources: previous.sources,
      newSources: snapshot.sources, rerunRed, ...(rerunRed.length && { invalidatedBy: "red-baseline-behind" }), reason, by: role.id,
      ...(resumed && { resumed, scheduleVersion: task.scheduleVersion }) };
    this.store.event("baseline.red-realigned", audit);
    const step = registrationStep(task);
    return { state: resumed ? task.state : "applied", taskState: task.state, redBaselineRealigned: true, ...audit,
      ...(step && {isolatedRed:usesIsolatedRed(task),instruction:step.message,nextAction:step.nextAction}),
      ...(resumed && { resumeState: task.resumeState }),
      ...(rerunRed.length && this.canRunDeveloperCheck(task, task.developerId) &&
        { instruction: automated(task) ? "保留当前实现与测试，按 nextAction 提交待补红组。需要隔离时由平台准备副本。" :
          task.verification.checks.some(check => rerunRed.includes(check.id) && redSnapshotSpec(task, check))
          ? deliveryRedInstruction
          : "先保留当前实现和测试，按 redBaselineHead 核对原实现快照。仅在该实现快照上运行待补红检查。" }) };
  }
  checkPrerequisites(s, task, check, root, job) {
    assertFingerprintMode(task);
    const context = `[${task.ticketKey ?? task.id} / ${check.id} / scheduleVersion=${task.scheduleVersion ?? 0}]`;
    const expected = task.redBaseline ?? task.baseline;
    verify(!task.redBaselinePending && implementationScopeMatches(task, expected), "contract-invalid",
      `${context} 取红基线覆盖范围与当前写集不一致，请用 diagnoseTask 获取原票恢复路径`);
    if (check.stage === "red" && !redSnapshotSpec(task, check)) {
      const actual = implementationFingerprint(root, task);
      if (expected.sources !== actual.sources) {
        if (job && automated(task) && redSnapshotSpec(task,check,undefined,true)) {
          // The worker checks the frozen implementation hash inside its private
          // snapshot. A mismatch fails closed; never replace the live files.
          job.automaticIsolation = true;
          return;
        }
        const changedFiles = expected.sourceFiles ? [...new Set([...Object.keys(expected.sourceFiles), ...Object.keys(actual.sourceFiles)])]
          .filter(file => expected.sourceFiles[file] !== actual.sourceFiles[file]) : null;
        const restore = (changedFiles ?? []).filter(file => /^[a-f0-9]{64}$/.test(expected.sourceFiles[file] ?? ""))
          .map(file => ["git", "-c", "core.autocrlf=false", "show", (expected.sourcesHead ?? expected.head) + ":" + file]);
        const expectedAbsent = (changedFiles ?? []).filter(file => expected.sourceFiles[file] === null);
        const refresh = this.redBaselineRecovery(s, task, root, this.ownershipGit(s, task));
        const message = `${context} 红阶段必须在实现文件未变化时运行；期望 sources=${expected.sources}；实际 sources=${actual.sources}；差异文件：${changedFiles?.join("、") || "旧基线缺少逐文件指纹，无法定位"}。` +
          `先保留当前候选，核对 ${expected.sourcesHead ?? expected.head} 的取红实现；取红时需缺席的路径：${expectedAbsent.join("、") || "无"}。` +
          (refresh ? `核对取红提交后，由主控执行 reviseSchedule ${JSON.stringify(refresh.args)}。` :
            "请恢复经过核验的取红快照，或用 diagnoseTask 核对承接路径。");
        throw Object.assign(Error(message), { verificationCode: "contract-invalid", ...(refresh && { nextAction: refresh }),
          violations: [{ path: "baseline.sources", message, expected: expected.sources, actual: actual.sources, changedFiles,
            remedy: { inspectBytes: restore, expectedAbsent, ...(refresh ? { nextAction: refresh } : {}) } }] });
      }
    }
    if (["green", "full"].includes(check.stage))
      need(task.verification.checks.filter((entry) => entry.stage === "red").every((entry) => deliveryCheck(s, task, entry)), context + " 先完成可核对的预期失败检查");
    if (["full", "regression"].includes(check.stage))
      need(task.verification.checks.filter((entry) => entry.stage === "green").every((entry) => validCheck(s, task, entry)), context + " 先完成对应的局部绿阶段");
    if (leadCheck(check)) assertDeliveryProof(s, task);
  }
  validCheck(s, task, check, jobId) {
    bindArtifactPolicy(s, this.execution);
    return validCheck(s, task, check, jobId);
  }
  assertDeliveryProof(s, task, final = false, historicalCommit) {
    bindArtifactPolicy(s, this.execution);
    return assertDeliveryProof(s, task, final, historicalCommit);
  }
  activeChecks() {
    return this.store.view().checkJobs.filter(activeCheck).map(job => structuredClone(job));
  }
  observeActiveChecks(listener) {
    listener(this.activeChecks());
    return this.store.onCommit(s => listener((s.checkJobs ?? []).filter(activeCheck)), "checkJobs");
  }
  claimCheck(jobId) {
    return this.store.change((s) => {
      bindArtifactPolicy(s, this.execution);
      const job = find(s.checkJobs, jobId);
      if (job.state !== "queued") return null;
      const resources = job.check.resources ?? [];
      const artifacts = job.check.requiredArtifacts ?? [];
      const held = s.checkJobs.some(other => {
        if (other.id === job.id || !["launching", "uncertain"].includes(other.state)) return false;
        if (other.check?.resources?.some(resource => resources.includes(resource))) return true;
        const sameTree = job.root && other.root ? relative(job.root, other.root) === "" : job.projectId && job.projectId === other.projectId;
        return sameTree && (job.check.stage === "full" && other.check?.stage === "full" || overlaps(artifacts, other.check?.requiredArtifacts ?? []));
      });
      if (held) return null;
      if (resources.length && s.tasks.some(task => occupied(task) && !jobIncludes(job, task.id) &&
          task.resources.some(resource => resources.includes(resource)))) return null;
      if (job.batchId) {
        try {
          const batch = find(s.validationBatches, job.batchId);
          verify(job.fingerprintEol === fingerprintEol, "contract-invalid", "累计检查的指纹口径已变化，须重新提交");
          verify(this.batchInput(s, batch) === job.input, "contract-invalid", "累计检查输入已变化");
          for (const taskId of batch.taskIds) bindHeadlessCheck(find(s.tasks,taskId),job,this.execution,find(s.projects,batch.projectId));
          if (job.check.ownershipPolicy) assertCheckOwnership(find(s.projects, job.projectId).root, job.check);
        } catch (error) {
          this.closeBatch(s, job, { state: "stale", error: error.message, classification: error.verificationCode ?? "evidence-missing" });
          return null;
        }
        job.state = "launching";
        job.startedAt = Date.now();
        return job;
      }
      if (s.checkJobs.some((peer) => peer.taskId === job.taskId && peer.id !== job.id && ["launching", "uncertain"].includes(peer.state)))
        return null;
      const task = find(s.tasks, job.taskId);
      const project = find(s.projects, job.projectId);
      try {
        verify(task.revision === job.revision && (job.scheduleVersion === undefined || job.scheduleVersion === (task.scheduleVersion ?? 0)),
          "contract-invalid", "检查责任在启动前已变化");
        bindHeadlessCheck(task,job,this.execution,project);
        const scope = this.verifyScope(s, task, s.roles.find(role => role.id === job.requester), true);
        const input = checkInput(project.root, task, job.check, job.inputScopeVersion ?? 1);
        if (leadCheck(job.check) || task.verification.browserE2E) assertCheckOwnership(project.root, job.check, task.verification.browserE2E);
        if (job.sequence) {
          assertSequence(s, task, job);
          this.checkResponsibility(task, job.check, activeRole(s, job.requester));
          if (job.check.stage !== "red") this.checkPrerequisites(s, task, job.check, project.root);
        }
        if (job.preparing) {
          this.checkResponsibility(task, job.check, activeRole(s, job.requester));
          if (job.check.stage !== "red") this.checkPrerequisites(s, task, job.check, project.root);
          const cached = validCheck(s, task, job.check);
          if (cached) {
            if (leadCheck(job.check)) this.completeIndependentChecks(s, task);
            this.recordContract(s, task, false);
            Object.assign(job, { state: "reused", reusedJobId: cached.id, finishedAt: Date.now(), ownership: scope.ownershipMetrics });
            delete job.preparing;
            const progress = leadCheck(job.check) ? undefined : developerEvidenceProgress(s, task);
            this.notice(s, job.requester, `check:${job.id}:reused`, `检查 ${job.check.id} 已复用。` +
              (progress?.message ?? task.title), task.id);
            return null;
          }
          if (job.check.stage === "red") this.checkPrerequisites(s, task, job.check, project.root, job);
          Object.assign(job, { input, ownership: scope.ownershipMetrics });
          const notes = planningSourceNotes(project.root, task, s.plans.find((item) => item.id === task.planId));
          if (notes.length) job.sourceNotes = notes;
          if (job.check.stage === "red") {
            Object.assign(job, redEvidence(project.root, task, job.check, task.redBaseline?.sources));
            const snapshot = redSnapshotSpec(task, job.check, job);
            if (snapshot) job.redSnapshot = snapshot;
          }
          delete job.preparing;
        } else verify(input === job.input, "contract-invalid", "检查输入在启动前已变化");
        const cases=bindBehaviorCases(project,task,job.check);
        if (cases.length) job.behaviorCases=cases;
        prepareExternalArtifacts(s, task, job);
        attachReworkProbe(task, job);
        job.worktreeObservation = checkWorktreeObservation(scope);
      } catch (error) {
        if (error.verificationCode === "contract-invalid") this.recordContract(s, task, true, error.drift);
        this.closeCheck(s, job, { state: "stale", error: error.message, classification: error.verificationCode ?? "evidence-missing",
          ...(error.nextAction && { nextAction: error.nextAction }),
          ...(error.violations && { violations: error.violations }) });
        return null;
      }
      this.recordContract(s, task, false);
      job.state = "launching";
      job.startedAt = Date.now();
      return job;
    });
  }
  completeIndependentChecks(s, task) {
    if (task.state !== "waiting_verification" || recoveringFingerprint(task)) return;
    if (!task.verification.checks.filter(leadCheck).every(check => validCheck(s, task, check))) return;
    task.state = task.batchId ? "waiting_batch" : "ready";
    task.waitReason = null;
    if (task.state === "ready") recordDeliveryVerification(s, task);
  }
  closeCheck(s, job, result) {
    this.classifyCheck(job, result);
    const task = find(s.tasks, job.taskId);
    if (result.redFailureReason === "exit-zero") {
      const root = find(s.projects, task.projectId).root;
      // The receipt is already complete. Resolve the current Git snapshot when
      // available, and leave a diagnostic entry point if Git can't be read.
      const lookup = { command: "diagnoseTask", args: { taskId: task.id }, ownerRole: "controller" };
      let repair;
      try { repair = this.redBaselineRecovery(s, task, root, this.ownershipGit(s, task)); } catch {}
      const pending = s.checkJobs.some(item => item.id !== job.id && jobIncludes(item, task.id) && activeCheck(item));
      result.nextAction = repair && !pending ? repair : lookup;
      result.error += repair
        ? ` 核对取红提交后执行 ${result.nextAction.command} ${JSON.stringify(result.nextAction.args)}。`
        : " 当前没有可证实的替代提交。核对用例是否实际执行并能区分未实现行为，再由主控选择取红提交。";
      result.reason = result.error;
    }
    if(result.environmentFailureReason==='preparation-timeout'&&['failed','uncertain'].includes(result.state)) {
      Object.assign(result,preparationRecovery(s,task,{...job,state:result.state},result.receipt??{}));
      if(result.receipt)Object.assign(result.receipt,{classification:result.classification,hint:result.hint,membersCanRetry:false,nextAction:result.nextAction,
        ...preparationTiming(job.check,result.receipt)});
    }
    Object.assign(job, result, { finishedAt: Date.now() });
    const independent = leadCheck(job.check);
    if(!independent&&job.state==='passed'&&validCheck(s,task,job.check)) {
      if (!task.progressAt || task.progressAt <= job.createdAt) retireProgress(task,"check");
      task.reworkEvidence=(task.reworkEvidence??[]).filter(checkId=>checkId!==job.check.id);
      task.reworkEvidenceDetails=(task.reworkEvidenceDetails??[]).filter(item=>item.checkId!==job.check.id);
    }
    if (independent && job.state === "passed") this.completeIndependentChecks(s, task);
    const receiver = independent ? controller(s, task.projectId)?.id : task.developerId;
    if (job.sequence && job.state === "passed" && !job.sequenceStopped) {
      try {
        const next = continueSequence(s, task, job);
        if (next) {
          const {check,sequence} = next;
          const queued = { id:id(), taskId:task.id, ticketKey:task.ticketKey, projectId:task.projectId,
            requester:job.requester, root:job.root, check, sequence, buildDomain:job.buildDomain,
            files:checkPaths(task,check), rawPaths:task.verification.testWrites, inputScopeVersion:2,
            input:checkInput(job.root,task,check), fingerprintEol, revision:task.revision,
            scheduleVersion:task.scheduleVersion ?? 0, state:"queued", createdAt:Date.now(), source:job.source };
          if (check.stage === "red") {
            this.checkPrerequisites(s,task,check,job.root,queued);
            Object.assign(queued,redEvidence(job.root,task,check,task.redBaseline?.sources));
            const snapshot = redSnapshotSpec(task,check,queued);
            if (snapshot) queued.redSnapshot = snapshot;
          }
          bindHeadlessCheck(task,queued,this.execution,find(s.projects,task.projectId));
          job.nextJobId = queued.id;
          s.checkJobs.push(queued);
          return;
        }
      } catch (error) { job.sequenceStopped = String(error.message).slice(0,300); }
    }
    if (job.sequence && job.state !== "passed") job.sequenceStopped ??= job.error ?? job.state;
    const progress = independent ? undefined : developerEvidenceProgress(s, task, job);
    if (receiver) {
      const notice=this.notice(s, receiver, `check:${job.id}:${job.state}`, `检查 ${job.check.id} ${job.state}。` +
        (job.sequenceStopped ? "连续检查已停止，请核对 checkStatus 和原票。" : progress?.message ?? task.title), task.id);
      if (enhanced(task) && (job.sequence || ["failed","stale","uncertain"].includes(job.state))) notice.urgentResult=true;
    }
    if (!independent && job.state === "uncertain")
      this.notice(s, controller(s, task.projectId).id, "check-reconcile:" + job.id, "后台检查待对账：" + task.title, task.id);
  }
  finishCheck(jobId, receipt, output) {
    return this.store.change((s) => {
      bindArtifactPolicy(s, this.execution);
      const job = find(s.checkJobs, jobId);
      if (!["launching", "uncertain"].includes(job.state) || (job.state === "uncertain" && receipt.uncertain)) return;
      let recordedOutput = "";
      try { if (output) recordedOutput = readFileSync(output, "utf8"); } catch {}
      receipt = { ...receipt, ...detectEnvironmentFailure(receipt, recordedOutput, receipt.startedAt ?? job.startedAt, job.check) };
      receipt = {...receipt,...checkEvidenceFacts(job.check,receipt,recordedOutput)};
      if (receipt.environmentFailure) Object.assign(receipt, { failureOutputSeen: false, classification: "environment-failed", ...environmentRetry(job, receipt) });
    if (receipt.timedOut && !receipt.redProofDiagnostics) receipt = { ...receipt, uncertain: true };
      if (job.check.stage === "red") receipt = { ...receipt,
        redProofScope: job.redProofScope ?? job.files.filter(file => !job.check.inputs.includes(file)),
        excludedTestWrites: job.excludedTestWrites ?? [],
      };
      if (job.state === "uncertain" && receipt.uncertain) return;
      if (job.batchId) {
        const result = { state: receipt.uncertain ? "uncertain" : "failed", output, receipt };
        if (!receipt.uncertain) {
          try {
            verify(job.fingerprintEol === fingerprintEol && !receipt.stale && this.batchInput(s, find(s.validationBatches, job.batchId)) === job.input,
              "contract-invalid", "累计检查输入已变化");
            if (this.passed(job, receipt, output)) result.state = "passed";
          } catch (error) {
            result.state = "stale";
            result.error = error.message;
            result.classification = error.verificationCode;
          }
        }
        this.closeBatch(s, job, result);
        this.schedule(s);
        return;
      }
      const task = find(s.tasks, job.taskId);
      const result = { state: "failed", output, receipt };
      if (receipt.uncertain) {
        result.state = "uncertain";
      } else {
        try {
          const scope = this.verifyScope(s, task, undefined, true);
          if (job.worktreeObservation) job.worktreeObservation = checkWorktreeObservation(scope, job.worktreeObservation);
          verify(!receipt.stale && task.revision === job.revision && checkInput(job.root, task, job.check, job.inputScopeVersion ?? 1) === job.input,
            "contract-invalid", "检查期间输入已变化");
          if (leadCheck(job.check)) assertDeliveryProof(s, task);
          if (this.passed(job, receipt, output)) {
            verify(artifactsMatch(s, task, job, receipt), "evidence-missing",
              receipt.artifactError ?? "外部交付未生成、授权或摘要已变化，请核对后重跑 full");
            result.state = "passed";
          }
        } catch (error) {
          result.state = "stale";
          result.error = error.message;
          result.classification = error.verificationCode;
          if (error.verificationCode === "contract-invalid") this.recordContract(s, task, true, error.drift);
        }
      }
      this.closeCheck(s, job, result);
      this.schedule(s);
    });
  }
  passed(job, receipt, output) {
    return receipt.id === job.id && !receipt.environmentFailure && !receipt.signal && !receipt.timedOut && !receipt.launchError &&
      (receipt.evidenceKind!=='test'||receipt.testCaseSeen===true) &&
      receipt.exitCode === job.check.expectedExit && receipt.expectedOutputSeen && intactOutput({ output, receipt }) &&
      (!job.behaviorCases || checkBehaviorCases(job.behaviorCases,readFileSync(output,"utf8"),receipt)) &&
      (job.check.stage !== "red" || redSnapshotValid(job, receipt) && redReceiptValid(job.check, receipt, readFileSync(output, "utf8")));
  }
  classifyCheck(job, result) {
    const receipt = result.receipt;
    let output = "";
    try { if (result.output) output = readFileSync(result.output, "utf8"); } catch {}
    const environment = detectEnvironmentFailure(receipt, output, receipt?.startedAt ?? job.startedAt, job.check);
    Object.assign(result, environment, ...(receipt ? [checkEvidenceFacts(job.check,{...receipt,...environment},output)] : []));
    if (result.state === "passed") {
      if (job.check.stage === 'red') { result.redEvidenceValid = true; if (receipt) receipt.redEvidenceValid = true; }
      return;
    }
    if (receipt?.behaviorFailure) {
      Object.assign(result,{ classification:"evidence-missing",error:receipt.behaviorFailure,reason:receipt.behaviorFailure,
        nextAction:{command:"checkEvidence",args:{jobId:job.id}} });
      return;
    }
    if (["red-timeout", "snapshot-unavailable", "snapshot-changed", "red-patch-conflict", "red-assertion-changed"].includes(receipt?.redProofDiagnostics?.verdict)) {
      const verdict = receipt.redProofDiagnostics.verdict;
      Object.assign(result, { classification: verdict, redFailureReason: verdict,
        error: receipt.launchError ?? (verdict === "red-timeout" ? "隔离取红超时" : verdict === "red-assertion-changed" ?
          "同一冻结用例出现了不同的断言失败，请核对原红作业 " + receipt.redProofDiagnostics.originalRedJobId : "隔离输入或冻结工作树证据发生变化"),
        nextAction: { command: "checkEvidence", args: { jobId: job.id } } });
      return;
    }
    if (["failed", "uncertain"].includes(result.state) && result.environmentFailure) {
      Object.assign(result, { classification: "environment-failed", error: environment.reason, ...environmentRetry(job, receipt) });
      return;
    }
    if (job.check.stage === "red" && result.state === "failed" && intactOutput(result) &&
        !redReceiptValid(job.check, receipt, output)) {
      const evidence = { command: "checkEvidence", args: { jobId: job.id } };
      const { marker, markerSeen, assertionVerified } = redFailureObservation(job.check, output);
      let redFailureReason, error, nextAction = evidence;
      if (receipt.exitCode === 0) {
        redFailureReason = "exit-zero";
        const diagnostics = receipt.redProofDiagnostics;
        error = diagnostics
          ? `隔离基线 ${diagnostics.baselineHead} 上红检查退出码 0。核对 ${job.check.covers.join("、")} 对应断言和该提交中的行为。`
          : "红检查退出码 0，用例通过。请先核对取红实现是否已经包含待验证行为。";
      } else if (receipt.truncated || !assertionVerified ||
          !Number.isInteger(receipt.exitCode) || receipt.exitCode < 1) {
        redFailureReason = "assertion-unverified";
        error = "红检查未取得可核验的断言失败。请查看原日志，检查用例选择、语法、依赖和日志完整性。";
      } else if (receipt.exitCode !== job.check.expectedExit) {
        redFailureReason = "exit-mismatch";
        error = `红检查实际退出码 ${receipt.exitCode}，冻结预期为 ${job.check.expectedExit}。请在原日志中核对退出原因。`;
      } else if (!markerSeen) {
        redFailureReason = "marker-mismatch";
        error = marker ? "红检查观察到断言失败，但未命中冻结失败标记。请核对原日志；确认是目标断言后，由主控授权修订原票检查。" :
          "红检查观察到断言失败，但检查未声明失败标记。请核对原日志后，由主控授权登记真实断言的标记。";
      } else {
        redFailureReason = "receipt-invalid";
        error = "红检查回执未能证明命中的标记来自真实断言失败。请核对原日志和回执。";
      }
      Object.assign(result, { classification: "evidence-missing", redFailureReason, error, reason: error, nextAction });
      return;
    }
    if(result.state==='failed'&&receipt?.evidenceKind==='test'&&!receipt.testCaseSeen) {
      Object.assign(result,{classification:'evidence-missing',reason:receipt.evidenceReason,error:receipt.evidenceReason,
        membersCanRetry:!job.batchId,nextAction:{command:'check',args:{taskId:job.taskId,checkId:job.check.id}}});
      return;
    }
    const timeout = result.state === "failed" && fullTimeoutDiagnosis(job, receipt, result);
    if (timeout && intactOutput(result)) {
      Object.assign(result, timeout, { error: timeout.reason,
        nextAction: { command: "checkEvidence", args: { jobId: job.id } } });
      return;
    }
    if (result.state === "failed" && receipt?.id === job.id && !receipt.launchError && !receipt.signal &&
      !receipt.timedOut && !receipt.truncated && Number.isInteger(receipt.exitCode) && intactOutput(result)) {
      result.error ??= `检查 ${job.check.id} 实测退出码 ${receipt.exitCode}，预期 ${job.check.expectedExit}` +
        (receipt.expectedOutputSeen ? "" : "；缺少预期输出标记");
      if (receipt.exitCode === 0 && !receipt.expectedOutputSeen && job.check.expectedOutput && result.evidenceKind === "compile")
        result.error += "。静默编译成功时可在授权修订中省略 expectedOutput 或填空串，当前配方仍要求匹配输出";
      if (job.check.stage !== "red" && receipt.exitCode !== job.check.expectedExit &&
        (job.check.failureOutput && receipt.failureOutputSeen || result.evidenceKind === 'probe' && receipt.exitCode !== 0 && result.errorStackSeen || result.evidenceKind === 'compile' && receipt.exitCode !== 0 && result.compileErrorSeen)) {
        result.classification ??= "quality-failed";
        result.error += job.check.failureOutput && receipt.failureOutputSeen ? `；命中冻结的断言失败标记：${job.check.failureOutput}` :
          result.evidenceKind === 'compile' ? '；已观察到编译错误' : '；已观察到进程错误栈';
      }
    }
    result.classification ??= "evidence-missing";
    result.error ??= receipt?.launchError || (result.state === "uncertain" ? "作业结果待对账" : "缺少完整可核验的检查回执");
  }
  batchFiles(s, batch) {
    return [...new Set([...batch.check.inputs, ...batch.taskIds.flatMap((id) => {
      const task = find(s.tasks, id);
      return [...task.writes, ...readsFor(task)];
    })])];
  }
  batchInput(s, batch, delivered = false) {
    const root = find(s.projects, batch.projectId).root;
    const versions = batch.taskIds.map((id) => {
      const task = find(s.tasks, id);
      verify((delivered ? terminalDependency.includes(task.state) : task.state === "waiting_batch") && this.hash(s, task) === task.candidate,
        "contract-invalid", "批次成员候选已变化");
      this.verifyScope(s, task);
      assertDeliveryProof(s, task, true);
      return [task.id, task.revision, task.candidate, ...evidenceBase(task)];
    });
    return JSON.stringify([versions, fingerprint(root, this.batchFiles(s, batch), [], undefined, {
      rawPaths: batch.taskIds.flatMap(taskId => find(s.tasks, taskId).verification.testWrites),
    })]);
  }
  verifyBatchReceipt(s, task, historicalCommit) {
    const batch = find(s.validationBatches, task.batchId);
    const job = find(s.checkJobs, task.batchReceiptId);
    verify(job.state === "passed" && intactOutput(job), "evidence-missing", "累计检查证据已失效");
    if (historicalCommit) return this.verifyFrozenBatchReceipt(task, job);
    verify(job.input === this.batchInput(s, batch, true), "contract-invalid", "累计检查输入已变化");
  }
  verifyFrozenBatchReceipt(task, job) {
    const proof = task.deliveryVerification?.batch;
    verify(job.state === "passed" && !job.invalidated && proof?.jobId === job.id &&
      proof.outputHash === job.receipt?.outputHash && intactOutput(job), "evidence-missing", "原交付的累计检查证据已失效");
  }
  closeBatch(s, job, result) {
    this.classifyCheck(job, result);
    Object.assign(job, result, { finishedAt: Date.now() });
    const batch = find(s.validationBatches, job.batchId);
    batch.state = job.state;
    if (job.state === "passed") {
      for (const taskId of batch.taskIds) {
        const task = find(s.tasks, taskId);
        task.state = "ready";
        task.waitReason = null;
        task.batchReceiptId = job.id;
        recordDeliveryVerification(s, task, job);
      }
    }
    const receiver = controller(s, batch.projectId)?.id;
    if (receiver) this.notice(s, receiver, `batch:${job.id}:${job.state}`, `累计验证 ${batch.check.id} ${job.state}`, batch.taskIds[0]);
  }
  scheduleBatches(s) {
    for (const batch of s.validationBatches.filter(waitingBatch)) {
      const tasks = batch.taskIds.map((id) => find(s.tasks, id));
      if (!tasks.every((task) => task.state === "waiting_batch")) continue;
      const files = this.batchFiles(s, batch);
      const resourceConflict = (resources) => batch.check.resources.some((resource) => resources.includes(resource));
      const inUse = s.tasks.some((task) => occupied(task) && (
        resourceConflict(task.resources) || (task.projectId === batch.projectId && overlaps(files, task.writes))
      )) || s.checkJobs.some((job) => job.batchId && activeCheck(job) && resourceConflict(job.check.resources));
      if (inUse) continue;
      let input, policy;
      try {
        input = this.batchInput(s, batch);
        policy = headlessPolicy(tasks[0],this.execution?.projects?.[batch.projectId]?.headlessCommands,find(s.projects,batch.projectId).screenPreference);
        if (policy) assertHeadlessCheck(find(s.projects,batch.projectId).root,batch.check,policy);
      } catch (error) {
        batch.state = "stale";
        batch.error = error.message;
        const receiver = controller(s, batch.projectId)?.id;
        if (receiver) this.notice(s, receiver, "batch-stale:" + id(), "累计检查需对账：" + error.message, tasks[0].id);
        continue;
      }
      const job = { id: id(), projectId: batch.projectId, taskId: tasks[0].id, taskIds: batch.taskIds,
        batchId: batch.id, root: find(s.projects, batch.projectId).root, check: batch.check, files,
        ...(policy && {headlessPolicy:policy}),
        fingerprintEol, rawPaths: tasks.flatMap(task => task.verification.testWrites),
        input, state: "queued", createdAt: Date.now() };
      batch.state = "queued";
      s.checkJobs.push(job);
    }
  }
  view(s, role) {
    return {
      roleDuplicateDiagnostics: (s.roleDuplicateDiagnostics ?? []).filter(item => !role || s.roles.find(member => member.id === item.roleId)?.projectId === role.projectId),
      projects: s.projects.filter((p) => !role || p.id === role.projectId)
        .map(({lessons,interfaceContracts,scopeModules,...visible}) => visible),
      roles: s.roles
        .filter(
          (r) => !r.archivedAt && (!role || r.projectId === role.projectId),
        )
        .map(member => {
          const deliveryBlock = this.deliveryBlock(s, member);
          return { id: member.id, name: member.name, kind: member.kind,
          label: roleLabel(member),
          enabled: member.enabled,
          connected: connected(member),
          state: member.state,
          ...pendingInputStatus(member),
          ...(deliveryBlock && { deliveryBlock }),
          ...(member.lastInputDrop && { lastInputDrop: member.lastInputDrop }),
          seenContextRevision: member.seenContextRevision ?? null,
          wakeHealth:wakeHealth(s,member.id),
          deliveryDiagnostic: member.enabled ? this.deliveryDiagnostic(s, member) : null,
          };
        }),
      requirements: s.requirements.filter(
        (r) => !role || r.projectId === role.projectId,
      ),
      plannedTickets: plannedTicketsView(s, role?.projectId),
      tasks: s.tasks
        .filter((t) => !role || t.projectId === role.projectId)
        .map((task) => ({
          id: task.id, ticketKey: task.ticketKey, planId: task.planId, requirementId: task.requirementId, dependencies: task.dependencies,
          ...(task.testMode && {testMode:true}),
          title: task.title, state: task.state, assignee: task.assignee, risk: task.risk,
          ...ownerStatus(s,task),
          ...supersessionHint(s,task),
          supersededBy: task.supersededBy, scopeReleased: releasedTaskScope(task),
          waitReason: task.waitReason, deliveredAt: task.deliveredAt ?? null,
          ...this.taskDelivery(s, task),
          scopeConflict: task.scopeConflict,
          verificationMode: verificationMode(task),
        })),
    };
  }
  taskDelivery(s, task) {
    const roleIds=[task.developerId,task.assignee,...s.roles.filter(role=>role.projectId===task.projectId&&role.kind==='controller'&&!role.archivedAt).map(role=>role.id)];
    return {...this.taskDeliveryStatus(s,task),wakeHealth:wakeHealth(s,roleIds,Date.now(),task)};
  }
  taskDeliveryStatus(s, task) {
    const owner=ownerStatus(s,task);
    if (releasedTaskScope(task)) return { deliveryState: ['superseded','abandoned'].includes(task.state) ? task.state : "scope-released" };
    if (!task.developerId) return {};
    const role = s.roles.find((item) => item.id === (task.assignee ?? task.developerId));
    if (!owner.awaitingUser && role && task.assignee === role.id && activeMemberTicket(task) && memberStall(s, role, Date.now(), this.execution)) {
      owner.ownerState = "stalled-turn";
      owner.blockers = owner.blockers.filter(item => item.code !== "running-turn");
      owner.blockers.push({ code: "stalled-turn", detail: "原回合持续无活动，主控可核对提问并向原票答复或续接。" });
      owner.silent = false;
    }
    const blocker = ticketDeliveryBlocker(task, role);
    if (blocker) return { ...(blocker.code === "member-archived" && owner),
      deliveryState: "blocked", blockedBy: [blocker], deliveryIssue: blocker };
    const block = role && ["assigned", "rework", "reviewing", "paused"].includes(task.state) && this.deliveryBlock(s, role);
    const recipient = block && soleMessageRecipient(s.tasks, task);
    if (block && s.notices.some(notice => block.noticeIds.includes(notice.id) && belongsToTicket(notice, task.id, recipient))) {
      const deliveryState = ["offline", "disabled", "unbound", "bridge-health-check", "jobs-unknown"].includes(block.code)
        ? "blocked" : "blocked-busy";
      return { ...owner, deliveryState, deliveryBlock: block, deliveryIssue: this.deliveryDiagnostic(s, role) };
    }
    if (task.deliveredAt) return { deliveryState: "delivered", ...owner, ...(task.deliveryIssue && { deliveryIssue: task.deliveryIssue }) };
    if (task.resumePending) return { deliveryState: "pending", ...(task.deliveryIssue && { deliveryIssue: task.deliveryIssue }) };
    const diagnostic = role && this.deliveryDiagnostic(s, role, task.admittedAt);
    return { deliveryState: task.state === "queued" ? "waiting-admission" : diagnostic?.reason === "retry-limit" ? "undeliverable" : task.assignee ? "pending" : "waiting-admission",
      ...(diagnostic && { deliveryIssue: diagnostic }) };
  }
  recovery(s, role) {
    const primary = role.kind === "controller" && controller(s, role.projectId)?.id === role.id;
    const work = role.kind === "supervisor" ? [] : s.tasks.filter((task) =>
      task.projectId === role.projectId && task.state !== "accepted" && !(primary && task.state === "trial") && !releasedTaskScope(task) &&
      (primary || task.assignee === role.id));
    const tasks = work.sort((a, b) => Number(a.state === "queued") - Number(b.state === "queued")).slice(0, 12).map((task) => ({
      id: task.id, ticketKey: task.ticketKey, title: task.title.slice(0, 140), state: task.state,
      revision: task.revision, candidate: task.candidate, progress: task.progress?.slice(0, 240),
      ...(task.executionWait && {approval:waitCard(s,task)}),
      waitReason: task.waitReason?.slice(0, 240), openQuestions: task.questions.filter((item) => !item.answer).map((item) => item.id),
      checks: s.checkJobs.filter((job) => jobIncludes(job, task.id) &&
        (job.batchId || job.revision === task.revision)).slice(-8)
        .map((job) => ({ id: job.id, checkId: job.check.id, state: job.state })),
    }));
    const result = { tasks, remaining: work.length - tasks.length };
    if (primary) {
      result.rounds = s.requirements.filter(item => item.projectId === role.projectId)
        .map(item => roundProgress(s.tasks, s.plannedTickets, item.id))
        .filter(round => round.state === "ready" || round.state === "in_progress")
        .map(({ requirementId, state, trialCount, pending }) => ({ requirementId, state, trialCount, pendingCount: pending.length }));
    }
    return result;
  }
  scopeConflict(s, task, peer) {
    const peerRole = s.roles.find((role) => role.id === (peer.assignee ?? peer.developerId))?.kind ?? "unknown";
    const remedyFor = kind => (kind === "write/read" && readSuspensionRemedy(s, peer, task)) ||
      scopeConflictRemedy(s, task, peer, kind, after => prepareDependencyEdit(s, task, after));
    return scopeConflict(task, peer, peerRole, remedyFor);
  }
  checkBlocksAdmission(s, task) {
    return s.checkJobs.some(job =>
      job.batchId && activeCheck(job) && ((job.projectId === task.projectId && overlaps(task.writes, job.files)) ||
        task.resources.some(resource => job.check.resources.includes(resource))) ||
      !job.batchId && ["launching", "uncertain"].includes(job.state) &&
        task.resources.some(resource => job.check.resources?.includes(resource)));
  }
  dependencyProof(s, task, predecessor, now, record = () => {}) {
    const dep = predecessor.id;
    if (predecessor.testMode && terminalDependency.includes(predecessor.state)) assertContractCurrent(s,predecessor);
    if (predecessor.state === "trial" && predecessor.verification && predecessor.baseline?.fingerprintEol !== fingerprintEol)
      return false;
    if (task.dependencyStages?.[dep] === "accepted") return predecessor.state === "accepted";
    if (!terminalDependency.includes(predecessor.state) || verificationMode(predecessor) === "missing-contract") return false;
    const historical = task.dependencyReceipts?.[dep] ?? recoverAdmittedDependency(task, predecessor, s.checkJobs, intactOutput);
    if (historical && (!predecessor.testMode || task.admittedAt)) record(historical);
    if (dependencyReceiptValid(historical, predecessor, s.checkJobs, intactOutput) &&
        (!predecessor.testMode || task.admittedAt &&
          historical.jobs.every(p => !s.checkJobs.find(job => job.id === p.id)?.invalidated))) return true;
    if (task.testMode && predecessor.testMode && task.requirementId === predecessor.requirementId &&
        predecessor.state === "trial" && this.hash(s,predecessor) !== predecessor.candidate) {
      const history = historicalDelivery(s,predecessor,this.ownershipGit(s,predecessor));
      if (history?.pending) return false;
      if (history) {
        record({...dependencyReceipt(predecessor,history.jobs,now),deliveryChain:history.paths});
        return true;
      }
    }
    const scope = predecessor.verification && (predecessor.state !== "accepted" || predecessor.candidateScope === 2)
      ? this.verifyScope(s, predecessor) : undefined;
    const historicalCommit = scope?.drift?.historicalCommit;
    if (predecessor.batchId) this.verifyBatchReceipt(s, predecessor, historicalCommit);
    const proofs = predecessor.verification
      ? assertDeliveryProof(s, predecessor, true, historicalCommit).map(proof => find(s.checkJobs, proof.jobId)) : [];
    if (predecessor.batchReceiptId) proofs.push(find(s.checkJobs, predecessor.batchReceiptId));
    record(dependencyReceipt(predecessor, proofs, now));
    return true;
  }
  parallelAssignmentWarnings(s, tasks, explicitDevelopers = {}) {
    const now = Date.now();
    const pinned = task => explicitDevelopers && Object.hasOwn(explicitDevelopers, task.ticketKey) &&
      explicitDevelopers[task.ticketKey] != null;
    const projectId = tasks[0].projectId;
    const active = s.tasks.filter(activeScope);
    const responsibilities = new Map(active.filter(task => task.assignee && !["queued", "paused"].includes(task.state))
      .map(task => [task.assignee, task]));
    const targetIds = tasks.map(task => task.developerId);
    if (new Set(targetIds).size === tasks.length && !targetIds.some(id => responsibilities.has(id))) return [];
    const available = s.roles.filter(role => role.kind === "developer" && role.projectId === projectId &&
      !role.archivedAt && role.pending === 0 && !role.resumeTaskAfter && dispatchAvailability(role, now) === null &&
      !s.tasks.some(task => task.assignee === role.id && occupied(task) ||
        task.developerId === role.id && task.state === "queued") &&
      !s.checkJobs.some(job => job.requester === role.id && activeCheck(job)));
    if (available.length === 0) return [];
    const canRun = task => !active.some(peer => this.scopeConflict(s, task, peer)) && !this.checkBlocksAdmission(s, task);
    const ready = tasks.filter(task => canRun(task) && task.dependencies.every(dep => {
      const predecessor = s.tasks.find(item => item.id === dep);
      if (!predecessor) return false;
      try { return this.dependencyProof(s, task, predecessor, now); }
      catch { return false; }
    }));
    const idle = new Map(available.map(role => [role.id, role]));
    const waiting = [];
    for (const task of ready.sort((left, right) => Number(pinned(right)) - Number(pinned(left)))) {
      if (responsibilities.has(task.developerId)) waiting.push(task);
      else if (idle.has(task.developerId) && canRun(task)) {
        idle.delete(task.developerId);
        responsibilities.set(task.developerId, task);
        active.push({ ...task, state: "assigned" });
      }
    }
    const warnings = [];
    for (const task of waiting) {
      if (pinned(task) || task.assignmentReason || !canRun(task)) continue;
      const developer = idle.values().next().value;
      if (!developer) break;
      idle.delete(developer.id);
      active.push({ ...task, state: "assigned" });
      const parallelWith = responsibilities.get(task.developerId);
      const peerLabel = parallelWith.ticketKey ?? parallelWith.id;
      warnings.push({ kind: "parallel-assignment", path: `tickets[${task.ticketKey}].developerId`,
        ticketKey: task.ticketKey, parallelWith: peerLabel, developerId: task.developerId,
        suggestedDeveloperId: developer.id, suggestedDeveloperName: developer.name,
        message: `${task.ticketKey} 可与 ${peerLabel} 并行，但两票分给同一开发。建议将 ${task.ticketKey} 的 developerId 改为当前空闲的 ${developer.name}。` });
    }
    return warnings;
  }
  admissionBlocker(s, task, conflicts, now) {
    let conflict = null;
    for (const peer of conflicts) {
      conflict = this.scopeConflict(s, task, peer) ?? null;
      if (conflict) break;
    }
    if (conflicts.some(t => t.assignee === task.developerId && !["paused", "queued"].includes(t.state)))
      return { conflict, kind: "member", reason: "开发者已有责任" };
    if (conflict) return { conflict, kind: "resource", reason: conflict.message };
    const target = s.roles.find(role => role.id === task.developerId);
    if (target?.resumeTaskAfter)
      return { kind: "member", reason: "等待成员恢复后的新心跳，再重新准入" };
    const unavailable = target && dispatchAvailability(target);
    if (["offline", "unbound", "disabled", "jobs-unknown"].includes(unavailable))
      return { kind: "member", reason: deliveryLabels[unavailable] };
    if (this.checkBlocksAdmission(s, task))
      return { kind: "resource", reason: "等待检查作业释放输入或共享资源" };
    const oldFailure = task.preflightFailure;
    if (task.verification && oldFailure?.version === (task.scheduleVersion ?? 0) &&
        now - (oldFailure.checkedAt ?? 0) < 30000)
      return { kind: null, reason: oldFailure.reason };
    return { kind: null, reason: null };
  }
  refreshDependencyInputs(s,task,root) {
    const request=task.intervention;
    if (!enhanced(task) || !request?.requeuedAt || request.refreshedAt || !task.resumePending ||
        request.queuedSchedule!==(task.scheduleVersion??0) || request.revision!==task.revision) return;
    const writers=new Map();
    for (const id of request.waitForDependencies??[request.waitForDependency]) {
      const writer=find(s.tasks,id);
      verify(writer.requirementId===task.requirementId && task.dependencies.includes(id) && writer.candidate &&
        !releasedTaskScope(writer), "contract-invalid", "上游返工的责任或候选已变化");
      writers.set(id,writer);
    }
    // Called only after the scheduler has re-checked every dependency proof.
    const {conflict,inputs=[]}=sharedReadHandoff(s,task,root,()=>this.ownershipGit(s,task));
    if (conflict?.nextAction?.command==="summarize") return {wait:conflict};
    verify(!conflict,"contract-invalid",conflict?.message);
    const latest=inputs.filter(row=>writers.has(row.taskId));
    const previous=task.sharedInputs??[];
    const changed=[];
    for (const row of latest) {
      const writer=writers.get(row.taskId);
      const old=previous.find(input=>input.file===row.file);
      verify((!old || old.taskId===writer.id) && !coversPath(task.writes,row.file) &&
        coversPath(writer.writes,row.file),"contract-invalid","共享读文件责任已变化，须重新核实");
      if (old?.sha256!==row.sha256) changed.push(row.file);
    }
    const refreshed={...task,sharedInputs:[...previous.filter(old=>!latest.some(row=>row.file===old.file)),...latest],
      baseline:sharedReadBaseline(root,task.baseline,latest)};
    this.verifyScope(s,refreshed,undefined,true);
    const affected=task.verification.checks.filter(check=>overlaps(changed,[
      ...(check.stage==="red"?check.inputs:checkPaths(task,check)),...(check.requiredArtifacts??[])]));
    const invalidatedChecks=invalidateCheckReceipts(s,refreshed,affected.map(check=>check.id),
      "上游返工后验证输入变化："+summarizePaths(changed),"read-drift");
    Object.assign(task,refreshed);
    request.refreshedAt=Date.now();
    this.store.event("task.dependency-refreshed",{taskId:task.id,dependencies:[...writers.keys()],inputs:latest,changed,invalidatedChecks});
    return true;
  }
  schedule(s, now = Date.now(), { heartbeat = false } = {}) {
    for (const task of s.tasks) if (task.readSuspension)
      resumeSuspendedReads(this, s, task, controller(s, task.projectId), now);
    if (s.tasks.some(t => t.scopeWait)) grants().resumeScopeRequests(this,s);
    for (const task of s.tasks) this.finishTaskStop(s, task, now);
    this.scheduleBatches(s);
    // Reuse proofs only during this synchronous pass and only until the next
    // assignment. Granting a writer changes which versions may be consumed.
    const freshProofs = new Map();
    let activeScopes;
    const blockerFor = task => {
      activeScopes ??= s.tasks.filter(activeScope);
      return this.admissionBlocker(s, task, activeScopes.filter(peer => peer.id !== task.id), now);
    };
    for (const task of s.tasks) {
      if (task.state !== "queued") recordAdmissionWait(task, null, now);
      if (task.state === "queued") {
        const previousFailures = task.dependencyWaitFailures ?? {};
        const failures = {}, fingerprintBlocked = new Set();
        const fresh = task.testMode && !task.admittedAt;
        // A previous pass already reached a member/resource gate. Check the
        // gate first on polling ticks only. No proof survives a gate opening:
        // admission below still replays the live dependency and Git checks.
        const priorWait = task.admissionWait?.current?.kind;
        const recheckGate = heartbeat && task.dependencies.length && !task.dependencyWaitFailures &&
          (priorWait === "member" || priorWait === "resource" || !priorWait && task.preflightFailure);
        const pending = (fresh || recheckGate) && task.dependencies.filter(dep => {
          const peer = find(s.tasks,dep);
          return task.dependencyStages?.[dep] === "accepted" ? peer.state !== "accepted" :
            !terminalDependency.includes(peer.state);
        });
        if (recheckGate && !pending.length) {
          const gate = blockerFor(task);
          if (gate.reason) {
            task.scopeConflict = gate.conflict ?? null;
            task.waitReason = gate.reason;
            recordAdmissionWait(task, gate.kind, now);
            continue;
          }
        }
        // Do not replay every frozen log and Git check on every heartbeat
        // while a different required predecessor is still in progress.
        const dependencies = fresh && pending.length ? pending : task.dependencies;
        const blockers = dependencies.filter((dep) => {
          const predecessor = find(s.tasks, dep);
          if (predecessor.state === "trial" && predecessor.verification && predecessor.baseline?.fingerprintEol !== fingerprintEol) {
            fingerprintBlocked.add(dep);
            return true;
          }
          try {
            const reusable = fresh && predecessor.testMode && task.requirementId === predecessor.requirementId &&
              task.dependencyStages?.[dep] !== "accepted";
            if (reusable && freshProofs.has(dep)) {
              (task.dependencyReceipts ??= {})[dep] = freshProofs.get(dep);
              return false;
            }
            const passed = this.dependencyProof(s, task, predecessor, now, receipt => {
              (task.dependencyReceipts ??= {})[dep] = receipt;
            });
            if (passed && reusable) freshProofs.set(dep,task.dependencyReceipts[dep]);
            return !passed;
          } catch (error) {
            const failure = failures[dep] = {
              since: previousFailures[dep] && previousFailures[dep].code !== "contract-invalid" ? previousFailures[dep].since : now,
              reason: error.message,
              code: error.verificationCode ?? "evidence-missing",
            };
            if (failure.code === "contract-invalid") failure.since = now;
            else if (now - failure.since >= SILENCE_THRESHOLD_MS) {
              const lead = controller(s, task.projectId);
              const reason = "核对前置回执异常：" + (predecessor.ticketKey ?? dep);
              const detach = { command: "reviseSchedule", args: { taskId: task.id, reason,
                after: task.dependencies.filter(id => id !== dep).map(taskId => ({ taskId, stage: task.dependencyStages?.[taskId] ?? "verified" })) } };
              const restore = { command: ["assigned", "rework", "paused"].includes(predecessor.state) ? "resumeTask" : "rework",
                args: { taskId: dep, reason } };
              if (lead) this.notice(s, lead.id, `patrol-alert:dependency:${task.id}:${dep}:${failure.since}`,
                `${task.ticketKey ?? task.id} 等待前置 ${predecessor.ticketKey ?? dep} 超过 10 分钟：${error.message}\n` +
                `确认不再需要该前置后：${detach.command} ${JSON.stringify(detach.args)}\n` +
                `仍需前置、先对账后：${restore.command} ${JSON.stringify(restore.args)}`, task.id);
            }
            return true;
          }
        });
        for (const [dep, previous] of Object.entries(previousFailures)) {
          if (failures[dep]?.since === previous.since) continue;
          const key = `patrol-alert:dependency:${task.id}:${dep}:${previous.since}`;
          for (const notice of s.notices) if (notice.key === key && !notice.readAt) notice.readAt = now;
        }
        if (Object.keys(failures).length) task.dependencyWaitFailures = failures;
        else delete task.dependencyWaitFailures;
        const blocked = blockers[0];
        // A long verification can cross a heartbeat freshness deadline.
        const wait = blocked ? null : blockerFor(task);
        task.scopeConflict = wait?.conflict ?? null;
        const waitKind = blocked ? "dependency" : wait.kind;
        const blockedTicket = blocked && (find(s.tasks, blocked).ticketKey ?? blocked);
        let reason = blocked
          ? fingerprintBlocked.has(blocked) ? `前置 ${blockedTicket} 待口径续接`
          : "等待前置：" + blockedTicket + " · " + (task.dependencyStages?.[blocked] === "accepted" ? "用户验收" : "有效验证") +
            (failures[blocked] ? " · " + failures[blocked].reason : "")
          : wait.reason;
        let admissionInputs;
        if (!reason && (task.verification || task.reads?.length)) {
          try {
            const project = find(s.projects, task.projectId);
            if (task.baseline && task.verification) {
              const refreshed=this.refreshDependencyInputs(s,task,project.root);
              if (refreshed?.wait) {
                task.scopeConflict=refreshed.wait;
                task.waitReason=refreshed.wait.message;
                recordAdmissionWait(task,"dependency",now);
                continue;
              }
              if (!refreshed) this.verifyScope(s, task, undefined, true);
            }
            let admissionGit;
            const getGit = () => admissionGit ??= this.ownershipGit(s, task);
            if (!task.baseline) {
              if (task.admittedAt) verifySharedInputs(project.root, task);
              if (task.verification) task.concurrentPeers = s.tasks.filter((peer) => peer.id !== task.id && peer.projectId === task.projectId && occupied(peer)).map((peer) => peer.id);
              const handoff = sharedReadHandoff(s, task, project.root, getGit);
              if (handoff.conflict) {
                task.scopeConflict = handoff.conflict;
                task.waitReason = handoff.conflict.message;
                recordAdmissionWait(task, "resource", now);
                continue;
              }
              admissionInputs = handoff.inputs;
            }
            if (!task.baseline && task.verification) {
              const git = getGit();
              assertFrozenTicket(project.root, task, git, s.plans.find(plan => plan.id === task.planId));
              const inheritedScope = task.testMode && task.scopePolicy &&
                grants().admissionHandoff(this,s,task,git,project.root);
              const baseline = scopeBaseline(project.root, inheritedScope ? {...task,ownedDirty:inheritedScope.ownedDirty} : task,
                this.foreignWrites(s, task), git);
              for (const input of admissionInputs ?? []) sharedInputBytes(project.root, input);
              if (task.queuedTestPins) {
                for (const pin of task.queuedTestPins) verify(pin.head===git.head && pin.branch===git.branch &&
                  fileSha256(project.root,pin.file)===pin.sha256,"contract-invalid","交接测试字节已变化，须重新核对归属："+pin.file);
                delete task.queuedTestPins;
              }
              if (inheritedScope) grants().bindAdmission(task,baseline,inheritedScope,project.root);
              task.baseline = baseline;
              const inheritedImplementation = task.baseline.admissionOwnedDirty.filter(file =>
                !coversPath(task.verification.testWrites, file));
              if (inheritedImplementation.length) task.redInheritedWrites = inheritedImplementation;
              if (!task.redBaseline && inheritedImplementation.length && (task.developerChecksPending ||
                  task.verification.checks.some(check => check.stage === "red"))) {
                const inherited = this.inheritedRedBaseline(s, task, project.root, git);
                const headFallback = task.upstreamRedTaskId || s.tasks.some(peer => peer.supersededBy === task.id) ||
                  task.verification.checks.some(check => check.derivedFrom);
                const proof = inherited ?? (headFallback && implementationSnapshotAtCommit(project.root, task, git.head));
                if (proof && proof.sources !== task.baseline.sources) {
                  task.redBaseline = { head: git.head, writes: [...task.writes], ...proof, ...(task.testMode && {isolated:true}) };
                  this.store.event("baseline.red-inherited", { taskId: task.id, head: task.redBaseline.head, sources: proof.sources });
                }
              }
            }
          } catch (error) {
            reason = error.message;
            task.preflightFailure = { version: task.scheduleVersion ?? 0, checkedAt: now, reason,
              classification: error.verificationCode ?? "evidence-missing", ...(error.unownedWrites && { unownedWrites: error.unownedWrites }) };
            const lead = controller(s, task.projectId);
            if (lead) {
              const noticeKey = `preflight:${task.id}:${task.scheduleVersion ?? 0}`;
              const notice = s.notices.find((item) => item.roleId === lead.id && item.key === noticeKey);
              const summary = `准入受阻：${task.title} · ${reason}`;
              if (notice) notice.summary = summary;
              else this.notice(s, lead.id, noticeKey, summary, task.id);
            }
          }
        }
        if (blocked) task.waitedForDependency = true;
        recordAdmissionWait(task, waitKind, now);
        const wasWaitingForDependency = task.waitedForDependency || task.waitReason?.startsWith("等待前置：");
        task.waitReason = reason;
        if (!reason) {
          if (admissionInputs?.length) task.sharedInputs = admissionInputs;
          if (task.scopePending && !needsFileRegistration(task)) delete task.scopePending;
          if (task.preflightFailure) {
            const lead = controller(s, task.projectId);
            if (lead) this.notice(s, lead.id, `preflight-ready:${task.id}`,
              "准入阻塞已解除，原票已自动分派：" + task.title, task.id);
          }
          delete task.preflightFailure;
          delete task.waitedForDependency;
          freshProofs.clear();
          activeScopes = undefined;
          task.state = task.resumeState ?? (task.revision > 1 ? "rework" : "assigned");
          const resumed = task.resumePending === true;
          delete task.resumeState; delete task.resumePending; delete task.deliveryIssue;
          task.assignee = task.developerId;
          task.admittedAt ??= Date.now();
          if (task.firstDeliveredAt) retireProgress(task,"dispatch");
          task.retainedWrites = [];
          const step = registrationStep(task);
          const notice = this.notice(
            s,
            task.assignee,
            dispatchNotice(task),
            "开发任务：" + task.title + (step ? "。"+step.message : (usesIsolatedRed(task) ? "。"+deliveryRedInstruction :
              task.redBaseline?.head && task.redBaseline.sources !== task.baseline?.sources
              ? `。已选定取红提交 ${task.redBaseline.head}。需要登记检查或重新取红时，先保存在途实现和测试，再使用该提交的实现快照。` : "") +
              (task.verification ? "。inbox 含本票取证步骤，先核对 AC、准备测试数据并取红。" : "") +
              (task.scopePending ? "先只读定位并 registerScope，获准后 registerChecks，再取红。" :
                task.developerChecksPending ? "先用 registerChecks 冻结检查。" : "")) +
              (task.baseline?.excludedPeerDirty?.length ? "。基线中已排除他人写集：" + summarizePaths(task.baseline.excludedPeerDirty) : ""),
            task.id,
          );
          if (resumed) notice.resumedDispatch = true;
          const lead = wasWaitingForDependency && controller(s, task.projectId);
          if (lead) this.notice(s, lead.id, `dependency-ready:${task.id}`, "前置已满足，原票已自动分派：" + task.title, task.id);
        }
      }
      if (task.state === "waiting_review") {
        const reviewer = selectReviewer(s,task,s.roles.filter(
          (r) =>
            r.projectId === task.projectId &&
            r.kind === "reviewer" &&
            r.id !== task.developerId &&
            r.enabled &&
            !r.archivedAt &&
            dispatchAvailability(r, now, true) === null &&
            !s.tasks.some(
              (t) => t.assignee === r.id && t.state === "reviewing",
            ),
        ));
        task.waitReason = reviewer ? null : "等待已开启且空闲的独立审查者";
        if (!reviewer && !s.roles.some((r) => r.kind === "reviewer" && r.projectId === task.projectId && r.enabled && !r.archivedAt))
          this.notice(s, controller(s, task.projectId).id, `review-blocked:${task.id}:${task.revision}`, "高风险票缺少已开启的独立审查者：" + task.title, task.id);
        if (reviewer) {
          activeScopes = undefined;
          task.state = "reviewing";
          task.assignee = reviewer.id;
          this.notice(
            s,
            reviewer.id,
            reviewNotice(task),
            "独立审查：" + task.title,
            task.id,
          );
          const resume = s.notices.findLast(notice => notice.roleId === reviewer.id && !notice.readAt && notice.key.startsWith('resume:'));
          if (reviewer.resumeWake && resume?.silent) {
            delete resume.silent;
            Object.assign(resume, { actionable: true, summary: resumeText });
          }
        }
      }
    }
    this.scheduleBatches(s);
  }
  catalog(provider = "dsh", cwd) {
    if (provider === "antigravity") need(typeof cwd === "string" && isAbsolute(cwd), "需要 Antigravity 会话的项目目录");
    const s = this.store.read({ lazy: true });
    const actual = cwd && realpathSync(cwd);
    return s.projects.filter(p => !actual || sameProjectDirectory(p.root, actual)).map((p) => ({
      ...p,
      roles: s.roles
        .filter((r) => !r.archivedAt && providerOf(r) === provider && r.projectId === p.id)
        .map(({ id, name, kind, customLabel, sessionId }) => ({
          id,
          name,
          kind,
          label: roleLabel({ kind, customLabel }),
          bound: !!sessionId,
        })),
    }));
  }
  request({ roleId, sessionId, cwd }, provider = "dsh") {
    return this.store.change((s) => {
      const role = activeRole(s, roleId),
        project = find(s.projects, role.projectId);
      need(providerOf(role) === provider, "会话类型不匹配");
      text(sessionId, "会话编号");
      if (provider === "antigravity") {
        need(sessionId !== "ui", "无效会话身份");
        need(typeof cwd === "string" && isAbsolute(cwd), "需要 Antigravity 会话的项目目录");
      }
      need(
        provider === "dsh" && role.kind === "supervisor" || (provider === "dsh"
          ? realpathSync(cwd).toLowerCase() === project.root.toLowerCase()
          : sameProjectDirectory(project.root, realpathSync(cwd))),
        "会话目录与项目不一致",
      );
      need(
        !s.roles.some((r) => providerOf(r) === provider && r.sessionId === sessionId && r.id !== roleId),
        "该会话已绑定其他角色",
      );
      need(
        !role.sessionId || role.sessionId === sessionId,
        "角色已绑定其他会话",
      );
      if (role.sessionId === sessionId && (provider !== "codex" || role.nativeCodex))
        return { bound: true, confirmed: true, roleId, effective: Boolean(role.enabled), reason: role.enabled ? "confirmed-and-enabled" : "disabled", deliveryBlocker: dispatchAvailability(role) };
      const previous = s.requests.find(
        (r) => r.roleId === roleId && r.sessionId === sessionId && !r.confirmed && !r.cancelledAt,
      );
      if (previous) return { ...previous, effective: false, reason: "awaiting-confirmation" };
      const request = { id: id(), roleId, sessionId, cwd, confirmed: false, ...(provider !== "dsh" && { provider }) };
      s.requests.push(request);
      return { ...request, effective: false, reason: "awaiting-confirmation" };
    });
  }
  codexBindings() {
    return this.store.bindings().roles.filter(r => !r.archivedAt && providerOf(r) === "codex" && r.nativeCodex && r.sessionId)
      .map(({ id, sessionId, enabled }) => ({ id, sessionId, enabled }));
  }
  antigravityBindings() {
    return this.store.bindings().roles.filter(r => !r.archivedAt && providerOf(r) === "antigravity" && r.sessionId)
      .map(({ id, sessionId, enabled, root }) => ({ id, sessionId, enabled, root }));
  }
  claimCodexWake(wakeId, sessionId, generation) {
    return this.#claimAppWake("codex", wakeId, sessionId, generation);
  }
  claimAntigravityWake(wakeId, sessionId, generation) {
    return this.#claimAppWake("antigravity", wakeId, sessionId, generation);
  }
  #claimAppWake(provider, wakeId, sessionId, generation = 0) {
    return this.store.change((s) => {
      const wake = s.wakes.find((item) => item.id === wakeId && item.sessionId === sessionId);
      const role = wake && s.roles.find((item) => item.id === wake.roleId);
      if (!role || role.archivedAt || providerOf(role) !== provider || (provider === "codex" && !role.nativeCodex) ||
          this.wakeBlockReason(s, role, Date.now()) || !this.#validWake(s, wakeId, sessionId, generation).valid) return "obsolete";
      const attempt = provider + "Attempt";
      if (wake[attempt] === generation) return "claimed";
      wake[attempt] = generation;
      return "new";
    });
  }
  patrol(s, now, liveIds = new Set(), provider = "dsh") {
    for(const task of s.tasks) {
      if (!needsOwnerUpdate(task)) continue;
      updateOwnerSilence(s,task,now);
      if(task.ownerState==="silent"&&!task.ownerSilentNotified) {
        task.ownerSilentNotified=now;
        task.deliveryIssue={reason:"member-silent",at:now,detail:"成员空闲超过 10 分钟，原责任未收口；主控可 resumeTask 恢复"};
        const lead=controller(s,task.projectId);
        if(lead)this.notice(s,lead.id,`owner-silent:${task.id}:${task.scheduleVersion??0}`,task.deliveryIssue.detail,task.id);
      }
    }
    for (const role of s.roles) {
      if (role.archivedAt) continue;
      const project = find(s.projects, role.projectId);
      inspectRole({
        s, role, project, lead: controller(s, project.id), now,
        live: providerOf(role) === provider && liveIds.has(role.sessionId),
        notify: (...args) => this.notice(s, ...args),
        expire: (notice, reason) => this.expireNotice(notice, reason),
      });
    }
  }
  patrolTick(now = Date.now()) {
    const state = this.store.view();
    if (state.roles.some((role) => role.enabled && now - role.connectedAt >= 15000))
      this.store.change((s) => this.patrol(s, now));
  }
  bridgeBindings() {
    const state = this.store.bindings();
    const roles = state.roles.filter(role => !role.archivedAt && providerOf(role) === "dsh" && role.sessionId);
    const tickets = new Map();
    for (const task of state.activeTasks)
      tickets.set(task.assignee, tickets.has(task.assignee) ? null : task.id);
    return {
      sessions: [...new Set(roles.map(role => role.sessionId))],
      activeSessions: [...new Set(roles.filter(role => role.enabled).map(role => role.sessionId))],
      controllerSessions: [...new Set(roles.filter(role => role.enabled && isDshController(role)).map(role => role.sessionId))],
      memberBindings: roles.filter(role => role.enabled && teamMessageRole(role)).map(role => ({
        sessionId: role.sessionId, taskId: tickets.get(role.id) ?? null,
      })),
    };
  }
  heartbeat(sessions, now = Date.now(), provider = "dsh") {
    need(Array.isArray(sessions) && (provider !== "dsh" || sessions.length <= 100), "sessions 无效");
    if (!sessions.length && idleHeartbeat(this.store.view(), provider))
      return { deliveries: [], toolHealthChecks: [] };
    return this.store.change((s) => {
      bindArtifactPolicy(s, this.execution);
      for (const session of sessions) {
        const role = s.roles.find((r) => !r.archivedAt && r.enabled && providerOf(r) === provider && r.sessionId === session.id) ??
          s.roles.find((r) => !r.archivedAt && providerOf(r) === provider && r.sessionId === session.id);
        if (!role) continue;
        recordBridgeTools(role, session, (id, data, repeatedFailure) =>
          this.store.recordToolRepair(role.id, id, data, repeatedFailure));
        const health = session.toolHealthCheck;
        role.toolHealthSupported = session.toolHealthSupported === true;
        if (!role.toolHealthSupported) delete role.pendingToolHealthCheck;
        if (role.pendingToolHealthCheck && health?.id === role.pendingToolHealthCheck.id && typeof health.ok === "boolean") {
          this.store.event("wake.tools-health-checked", { roleId: role.id, id: health.id, ok: health.ok });
          role.consecutiveWakeLosses = 0;
          delete role.pendingToolHealthCheck;
        }
        const idleSince = role.state === "idle" && now - role.connectedAt < 15000 && role.queueIdle && role.queueIdle.fingerprint === session.pendingInputFingerprint
          ? role.queueIdle.since : now;
        recordOwnerHeartbeat(role,session,now);
        role.bridgePresent = true;
        role.connectedAt = now;
        role.state = session.state;
        role.pending = session.pending;
        role.jobs = session.jobs;
        if (provider === "dsh" && session.pending > 0 && Array.isArray(session.pendingInputKinds) &&
            session.pendingInputKinds.length <= 3 && session.pendingInputKinds.every(kind => ["lingflow", "host", "unknown"].includes(kind))) {
          role.pendingInputKinds = [...new Set(session.pendingInputKinds)];
        } else delete role.pendingInputKinds;
        if (role.pendingInputKinds?.length && !role.pendingInputKinds.includes("unknown") &&
            validQueueFingerprint(session.pendingInputFingerprint)) role.pendingInputFingerprint = session.pendingInputFingerprint;
        else delete role.pendingInputFingerprint;
        if (role.state === "idle" && role.jobs === 0 && role.pendingInputFingerprint)
          role.queueIdle = { since: idleSince, lastAt: now, fingerprint: role.pendingInputFingerprint };
        else delete role.queueIdle;
        const queuedIds = session.pendingInputIds;
        role.canDropPendingInput = provider === "dsh" && session.canDropPendingInput === true && Boolean(role.pendingInputFingerprint) &&
          Array.isArray(queuedIds) && queuedIds.length === role.pending && new Set(queuedIds).size === queuedIds.length &&
          queuedIds.every(item => typeof item === "string" && item.length > 0 && item.length <= 200);
        if (role.canDropPendingInput) role.pendingInputIds = queuedIds;
        else delete role.pendingInputIds;
        if (role.inputDrop && role.inputDrop.sessionId !== role.sessionId) {
          this.store.event("input.drop-obsolete", { roleId: role.id, ...role.inputDrop });
          delete role.inputDrop;
        }
        if (role.queuedInputApproval && (role.queuedInputApproval.sessionId !== role.sessionId ||
            role.queuedInputApproval.fingerprint !== role.pendingInputFingerprint)) delete role.queuedInputApproval;
        if (session.pending === 0) delete role.queueDrainWakeId;
        recordObservation(role, session, now);
        if (role.resumeTaskAfter && now >= role.resumeTaskAfter && session.pending === 0 && session.jobs === 0 &&
            (session.state === "idle" || memberStall(s, role, now, this.execution) &&
              s.tasks.some(t => t.developerId === role.id && t.resumePending))) delete role.resumeTaskAfter;
        const intervention = s.tasks.find(task => task.assignee === role.id && activeTaskIntervention(task))?.intervention;
        const interventionDelivery = intervention && Array.isArray(session.deliveryResults) &&
          session.deliveryResults.find(entry => entry?.wakeId === intervention.id);
        if (interventionDelivery && intervention) {
          const { state, reason, attempt } = interventionDelivery;
          intervention.delivery = { state, reason, attempt };
        }
        const wake = s.wakes.find(
          (w) => w.roleId === role.id && activeWake(w),
        );
        role.deliveryIssue = wake?.state !== "pending" ? null : Array.isArray(session.deliveryIssueWakeIds)
          ? (session.deliveryIssueWakeIds.includes(wake.id) ? "投递结果待对账；可重新开启角色续接，或在原会话读取 inbox。" : null)
          : (session.deliveryIssue ?? null);
        if (wake?.state === "pending" && Array.isArray(session.deliveryResults)) {
          const data = session.deliveryResults.slice(-30).find((item) => item?.wakeId === wake.id);
          this.trackWakeAttempts(s, wake, data);
          const deliveryStates = { uncertain: "uncertain", exhausted: "retry-limit", retry: "host-rejected" };
          const reason = data?.state === "waiting" && Object.hasOwn(deliveryLabels, data.reason) ? data.reason :
            data?.generation === wakeGeneration(wake) && Object.hasOwn(deliveryStates, data.state) ? deliveryStates[data.state] : null;
          if (reason) {
            wake.diagnostic = { reason, at: Number.isSafeInteger(data.at) ? data.at : wake.at,
              attempt: Number.isSafeInteger(data.attempt) && data.attempt >= 0 ? data.attempt : 0 };
            if (!wake.silent && ["uncertain", "retry-limit"].includes(reason)) {
              const task = s.tasks.find((item) => item.assignee === role.id && ["assigned", "rework", "reviewing"].includes(item.state));
              const lead = controller(s, role.projectId);
              if (lead && lead.id !== role.id) this.notice(s, lead.id, `delivery-blocked:${wake.id}:${wakeGeneration(wake)}:${reason}`,
                `${role.name}：${deliveryLabels[reason]}`, task?.id);
            }
          } else if (wake.diagnostic?.reason !== "retry-limit" && wake.diagnostic?.reason !== "uncertain") delete wake.diagnostic;
        }
        if (
          wake?.state === "enqueued" &&
          role.state === "idle" &&
          role.pending === 0 &&
          !roleWakeJobBlockReason(role) && !role.pendingInputFingerprint && !turnInProgress(role.observation) &&
          s.notices.some(n => n.roleId === role.id && !n.readAt && !n.workConfirmedAt && !n.expiredAt &&
            n.actionable !== false && noticeOverdue(wake, n.id, now))
        ) {
          role.deliveryIssue =
            "短卡已送达但收件箱仍未读取。可点击「续接原会话」，或在原会话读取 inbox。";
        }
      }
      const liveIds = new Set(sessions.map((session) => session.id));
      for (const role of s.roles) if (providerOf(role) === provider && role.sessionId && !liveIds.has(role.sessionId)) role.bridgePresent = false;
      if (s.tasks.some(needsScheduling) || s.validationBatches.some(waitingBatch))
        this.schedule(s, now, { heartbeat: true });
      if (provider === "dsh") for (const role of s.roles) {
        if (!role.archivedAt && liveIds.has(role.sessionId)) this.reportMemberStall(s, role, now);
      }
      this.normalizeNotices(s);
      for (const role of s.roles) if (providerOf(role) === provider) consolidateActiveWakes(s, role, now);
      if (provider === "dsh") for (const role of s.roles)
        if (isDshController(role) && !role.archivedAt && liveIds.has(role.sessionId))
          this.finishControllerTurnDelivery(s, role, now);
      recoverLostWakes(s,now,(kind,data)=>this.store.event(kind,data),(role,wake,ageMs)=>{
        const lead=controller(s,role.projectId);
        if (!lead || role.id === lead.id) return;
        const overdue = wake.retryNoticeIds ?? wake.noticeIds;
        const trial = overdue.length && overdue.every(id=>{
          const taskId=s.notices.find(n=>n.id===id)?.taskId;
          return taskId && s.tasks.some(t=>t.id===taskId && t.testMode);
        });
        if (wake.state === "failed") {
          const key = "wake-abandoned:" + wake.id + (trial ? ":"+wake.generation : "");
          const final = this.notice(s, lead.id, key,
            `${role.name} 的唤醒连续 ${wake.deliveryLosses} 次未读取。可执行 rearmWake ${JSON.stringify({roleId:role.id,reason:"恢复原会话未读责任"})}，或从原会话读取 inbox。`);
          if (trial) Object.assign(final,{trialWakeId:wake.id,wakeLossAt:wake.lostAt});
        } else {
          const retryKey = "wake-stuck:"+wake.id;
          const payload = trial && JSON.stringify([...overdue].sort());
          const previous = trial && s.notices.findLast(n=>n.roleId===lead.id && n.key.startsWith(retryKey+":"));
          if (previous && !previous.expiredAt && previous.retryGeneration === wake.generation - 1 && previous.wakePayload === payload) {
            previous.wakeLossAt = wake.lostAt;
            previous.retryGeneration = wake.generation;
            previous.summary = role.name+" 的同一批通知仍未读取，已自动安排第 "+wake.deliveryRetry+" 次恢复。";
            return;
          }
          const notice = this.notice(s, lead.id, retryKey+":"+wake.deliveryRetry,
            `${role.name} 的唤醒超过 ${Math.floor(ageMs / 1000)} 秒未读取，已自动安排恢复`);
          notice.wakeLossAt = wake.lostAt;
          if (trial) Object.assign(notice,{trialWakeId:wake.id,retryGeneration:wake.generation,wakePayload:payload});
        }
      }, (role, unread) => selectWakeNotices(s, role, unread, { ignoreFailed: true }).notices,
      role => providerOf(role) === provider && liveIds.has(role.sessionId) && !roleWakeJobBlockReason(role) &&
        !wakeRecipientBusy(role, now) &&
        !role.pendingToolHealthCheck && dispatchAvailability(role, now, true) === null,
      (role, unread) => selectWakeNotices(s, role, unread, { ignoreFailed: true }).notices);
      this.patrol(s, now, liveIds, provider);
      const deliveries = [];
      const blockedReasons=new Map();
      for (const role of s.roles) {
        if(providerOf(role)!==provider)continue;
        if (role.inputDrop && role.enabled && liveIds.has(role.sessionId)) {
          deliveries.push({ id: role.inputDrop.id, sessionId: role.sessionId, dropPendingInput: true,
            queuedInputFingerprint: role.inputDrop.fingerprint });
          blockedReasons.set(role.id, "queued-input");
          continue;
        }
        const intervened = s.tasks.find(task => task.assignee === role.id && activeTaskIntervention(task));
        if (intervened && !interventionApp(intervened.intervention)) {
          const delivery = liveIds.has(role.sessionId) && this.interventionDelivery(intervened, role, now);
          if (delivery) deliveries.push(delivery);
          if (delivery || intervened.intervention.mode === "stop") {
            blockedReasons.set(role.id, "task-intervention");
            continue;
          }
        }
        const protectedController = isDshController(role);
        const controllerTurn = protectedController ? role.observation?.turn : null;
        const queueFingerprint = queueFingerprintForDelivery(role);
        const turnId = memberStall(s, role, now, this.execution);
        const recoveryTurn = turnId && s.notices.some(n => n.roleId === role.id && !n.readAt && !n.workConfirmedAt && recoveryNotice(n)) ? turnId : null;
        const blocked = this.wakeBlockReason(s, role, now, recoveryTurn);
        if (blocked) {
          blockedReasons.set(role.id, blocked);
          // A prior steer may already be parked in nextStep with its ACK lost.
          // Reconcile that identity without offering another host input.
          const offered = s.wakes.find(w => w.roleId === role.id && w.sessionId === role.sessionId && w.state === "pending" && w.stalledTurnId && w.text);
          if (offered && liveIds.has(role.sessionId)) deliveries.push({ ...offered, ackOnly: true });
          if (role.enabled && liveIds.has(role.sessionId) && wakeRecipientBusy(role, now)) {
            const unread = s.notices.filter(notice => notice.roleId === role.id && !notice.readAt);
            const selection = selectWakeNotices(s, role, unread);
            if (selection.actionable) {
              const queued = selection.notices.filter(notice => !notice.silent);
              const relevant = item => item.roleId === role.id && item.sessionId === role.sessionId && !item.silent && !item.queueDrainOnly;
              const wake = s.wakes.find(item => relevant(item) && activeWake(item)) ??
                s.wakes.findLast(item => relevant(item) && item.state === "consumed");
              if (wake && mergeWakeNotices(wake, queued, now, { defer: true }).length && wake.state === "consumed")
                wake.deferredAt = now;
            }
          }
          continue;
        }
        if (role.resumeWake) {
          // Replace transport only after an idle heartbeat confirms the inbox
          // is empty or the relay can safely wake its pending inputs.
          // The persisted task and unread business events keep their identities.
          for (const old of s.wakes)
            if (old.roleId === role.id && old.state === "enqueued") {
              consumeWake(old,now,'session-resumed');
            }
          delete role.resumeWake;
          delete role.deliveryIssue;
        }
        const unread = s.notices.filter(
          (n) => n.roleId === role.id && !n.readAt,
        );
        const selection = selectWakeNotices(s, role, unread);
        if (!selection.actionable && queueFingerprint) {
          let drain = s.wakes.find(wake => wake.id === role.queueDrainWakeId);
          if (!drain || drain.queuedInputFingerprint !== queueFingerprint) {
            for (const old of s.wakes) if (old.roleId === role.id && activeWake(old))
              consumeWake(old, now, "queue-drain-replaces-inactive-responsibility");
            const text = ["LingFlow · 恢复原会话的排队输入", role.kind === "controller" && CONTROLLER_WAKE_BOUNDARY,
              "先处理已排队的输入。用 lingflow_team 的 inbox 核对当前责任，无事即结束本轮。"].filter(Boolean).join("\n\n");
            const contextIncluded = provider !== "dsh" && !hasCurrentContext(role);
            drain = { id: id(), roleId: role.id, sessionId: role.sessionId, state: "pending", noticeIds: [], at: now,
              queueDrainOnly: true, queuedInputFingerprint: queueFingerprint,
              contextIncluded, contextRevision: contextRevision(role),
              text: contextIncluded ? wakeText(find(s.projects, role.projectId), role, false, text) : text };
            role.queueDrainWakeId = drain.id;
            s.wakes.push(drain);
          }
          if (drain.state === "pending") deliveries.push({ ...drain });
          continue;
        }
        // Idle resumes stay local. Only real work or the queued input above needs a host turn.
        if (!selection.actionable) continue;
        let wake = s.wakes.find((w) => w.roleId === role.id && activeWake(w) && !w.queueDrainOnly);
        let eligible = selection.notices.filter(notice => recoveryTurn ? recoveryNotice(notice) : !notice.silent);
        if (!queueFingerprint && wake) {
          const fresh = noticesToOffer(wake, eligible);
          if (!fresh.length && eligible.length && wake.state === "enqueued") continue;
          eligible = fresh;
        }
        if (!eligible.length) {
          for (const old of s.wakes) if (old.roleId === role.id && old.state === "pending") {
            consumeWake(old,now,'non-actionable-only');
          }
          continue;
        }
        const accumulatedDuringTurn = controllerTurn?.endedAt && eligible.some(notice => notice.at <= controllerTurn.endedAt);
        if (!accumulatedDuringTurn && wakeDelay(eligible, role, now, this.execution) > 0) {
          blockedReasons.set(role.id, 'coalescing-window');
          continue;
        }
        if (!wake) {
          wake = s.wakes.findLast(item => !item.silent && item.roleId === role.id && item.sessionId === role.sessionId &&
            item.state === "consumed" && item.deferredAt && eligible.some(notice => item.noticeIds.includes(notice.id)));
          if (wake) {
            delete wake.deferredAt;
            delete wake.consumedAt;
            delete wake.supersededAt;
            delete wake.closeReason;
            delete wake.lostAt;
            wake.deliveryLosses = 0;
            delete wake.autoRearmedAt;
            requeueWake(wake, now, "deferred-notices");
          }
        }
        for (const drain of s.wakes) if (drain.roleId === role.id && drain.queueDrainOnly && activeWake(drain)) {
          consumeWake(drain, now, "business-wake-replaces-drain");
          if (role.queueDrainWakeId === drain.id) delete role.queueDrainWakeId;
        }
        if (!wake) {
          wake = {
            id: id(),
            roleId: role.id,
            sessionId: role.sessionId,
            state: "pending",
            noticeIds: eligible.map((n) => n.id),
            at: now,
            actionable: true,
          };
          s.wakes.push(wake);
        }
        normalizeWake(wake,now);
        const recoverQueued = queueFingerprint && wake.state === "enqueued" && !wake.queuedInputFingerprint && !wake.queueRecoveryFingerprint;
        mergeWakeNotices(wake,eligible,now);
        if (recoverQueued && wake.state === "enqueued") {
          requeueWake(wake, now, "idle-queued-input");
          wake.queueRecoveryFingerprint = queueFingerprint;
        }
        if (wake.state === "pending") {
          if (recoveryTurn) {
            wake.stalledTurnId = recoveryTurn;
            wake.turnStallMs = turnStallMs(this.execution);
          } else {
            delete wake.stalledTurnId;
            delete wake.turnStallMs;
          }
          if (wake.text && wake.payloadGeneration === wakeGeneration(wake) && (wake.queuedInputFingerprint ?? null) !== queueFingerprint)
            requeueWake(wake, now, "queued-input-changed");
          if (protectedController) {
            const turnId = controllerTurn?.id ?? null;
            if (wake.text && wake.payloadGeneration === wakeGeneration(wake) && wake.controllerTurnId !== turnId)
              requeueWake(wake, now, "turn-boundary-changed");
            wake.controllerTurnId = turnId;
          }
          if (queueFingerprint) wake.queuedInputFingerprint = queueFingerprint;
          else delete wake.queuedInputFingerprint;
          if (wake.text && wake.payloadGeneration === wakeGeneration(wake) && wake.cardVersion === 2) {
            deliveries.push({ ...wake });
            continue;
          }
          wake.cardVersion = 2;
          wake.contextRevision = contextRevision(role);
          wake.contextIncluded = provider !== "dsh" && !hasCurrentContext(role);
          const project = find(s.projects, role.projectId);
          if (provider === "dsh") {
            wake.text = dshWakeText(project, role, dshWakeSummary(eligible, s.tasks, s.checkJobs, s.roles, s.messages));
          } else {
            const taskIds=[...new Set(eligible.map(notice=>notice.taskId).filter(Boolean))].sort();
            const reportIds=taskIds.filter(taskId=>eligible.some(notice=>notice.taskId===taskId&&/^report(?:-blocked)?:/.test(notice.key)));
            const summary = [`actionable: true | notices: ${eligible.length} | actionableCount: ${selection.businessActionableCount}`,
              ...reportIds.map(taskId=>{const task=find(s.tasks,taskId);return `${task.ticketKey??task.id.slice(0,8)} · taskId=${task.id} · candidate=${task.candidate?.slice(0,12)??'待生成'}`;}),
              "动态详情",wakeSummary(eligible,s.tasks,s.checkJobs,s.roles),"任务索引",...taskIds.filter(taskId=>!reportIds.includes(taskId)).map(taskId=>{
                const task=find(s.tasks,taskId);return `${task.ticketKey??task.id} · ${task.title}`;
              })].join("\n");
            wake.text = wakeText(project, role,
              role.kind === "controller" && controller(s, role.projectId)?.id === role.id, summary, s);
          }
          wake.payloadGeneration=wakeGeneration(wake);
          Object.assign(wake,promptMetrics(wake.text,wake.contextIncluded,role.toolsVersion));
          deliveries.push({ ...wake });
        }
      }
      for(const role of s.roles.filter(role=>providerOf(role)===provider&&!role.archivedAt)) {
        this.updateDeliveryBlock(s, role, now, blockedReasons.get(role.id) ?? null, true);
        const selection=selectWakeNotices(s,role,s.notices.filter(notice=>notice.roleId===role.id&&!notice.readAt));
        auditWakeCoverage(s,role,selection,blockedReasons.get(role.id),now,(kind,data)=>this.store.event(kind,data));
      }
      return { deliveries, toolHealthChecks: s.roles.filter(role => role.enabled && providerOf(role) === provider &&
        liveIds.has(role.sessionId) && role.pendingToolHealthCheck).map(role => ({ sessionId: role.sessionId, ...role.pendingToolHealthCheck })) };
    });
  }
  validWake(wakeId, sessionId, generation) {
    return this.#validWake(this.store.read({ lazy: true }), wakeId, sessionId, generation);
  }
  #validWake(s, wakeId, sessionId, generation) {
    const wake = s.wakes.find((w) => w.id === wakeId);
    if (!wake) {
      const task = s.tasks.find(item => item.intervention?.id === wakeId);
      if (task) {
        const member = s.roles.find(item => item.id === task.assignee);
        return { valid: Boolean(member?.sessionId === sessionId && (generation ?? 0) === 0 &&
          this.interventionDelivery(task, member, Date.now())) };
      }
      const role = s.roles.find(item => item.inputDrop?.id === wakeId);
      return { valid: Boolean(role?.enabled && role.sessionId === sessionId && role.inputDrop.sessionId === sessionId &&
          connected(role) && role.state === "idle" && role.jobs === 0) };
    }
    const role = find(s.roles, wake.roleId);
    const unread = s.notices.filter(n => n.roleId === role.id && !n.readAt);
    const payload = wake.payloadNoticeIds ?? wake.noticeIds;
    const selection = selectWakeNotices(s, role, unread.filter(n => payload.includes(n.id)));
    const recovering = wake.stalledTurnId && wake.stalledTurnId === memberStall(s, role, Date.now(), this.execution) &&
      !this.wakeBlockReason(s, role, Date.now(), wake.stalledTurnId) && selection.notices.some(recoveryNotice) &&
      selection.notices.every(recoveryNotice);
    return {
      valid:
        wake.sessionId === sessionId && role.sessionId === sessionId &&
        role.enabled && connected(role) && !role.resumeWake && !role.inputDrop && !bridgeToolsBlocker(role) &&
        (wake.stalledTurnId ? recovering : !turnInProgress(role.observation)) &&
        s.tasks.every(task => {
          if (task.assignee!==role.id) return true;
          const stop=activeTaskIntervention(task);
          if (stop?.mode!=="stop") return true;
          return interventionApp(stop)===providerOf(role) && stop.state==="requested" &&
            stop.sessionId===sessionId && role.state==="idle" && role.pending===0 && role.jobs===0 &&
            !role.pendingToolHealthCheck && !wake.stalledTurnId &&
            selection.notices.some(n=>n.taskId===task.id && n.key==="intervention:"+stop.id);
        }) &&
        (!isDshController(role) || role.state === "idle" && role.pending === 0 && !roleWakeJobBlockReason(role) &&
          !role.pendingToolHealthCheck && !wake.queuedInputFingerprint &&
          wake.controllerTurnId === (role.observation?.turn?.id ?? null)) &&
        (!wake.queuedInputFingerprint || role.state === "idle" && role.jobs === 0 && !role.pendingToolHealthCheck &&
          queueFingerprintForDelivery(role) === wake.queuedInputFingerprint) &&
        !wake.silent && wake.state === "pending" && selection.notices.length === payload.length &&
        (generation ?? 0) === wakeGeneration(wake) &&
        (wake.queueDrainOnly === true && role.queueDrainWakeId === wake.id && !selectWakeNotices(s, role, unread).actionable ||
          selection.actionable),
    };
  }
  acknowledge(wakeId, sessionId, provider = "dsh", delivery) {
    return this.store.change((s) => {
      const task = s.tasks.find(item => item.intervention?.id === wakeId);
      if (task) {
        const request = activeTaskIntervention(task);
        const member = s.roles.find(item => item.id === task.assignee);
        if (request?.state !== "requested" || request.sessionId !== sessionId || member?.sessionId !== sessionId ||
            provider !== "dsh" || (delivery?.generation ?? 0) !== 0) return { state: "obsolete" };
        if (!request.admittedAt) {
          request.admittedAt = Date.now();
          this.store.event("task.intervention-delivered", { taskId: task.id, requestId: request.id, sessionId });
        }
        return { state: "stored" };
      }
      const dropRole = s.roles.find(role => role.inputDrop?.id === wakeId);
      if (dropRole) {
        const drop = dropRole.inputDrop;
        const receipt = delivery?.inputDrop;
        need(provider === "dsh" && drop.sessionId === sessionId && dropRole.sessionId === sessionId &&
          ["dropped", "queue-changed", "partial"].includes(receipt?.state) &&
          Array.isArray(receipt.ids) && receipt.ids.length <= drop.count && new Set(receipt.ids).size === receipt.ids.length &&
          receipt.ids.every(item => drop.requestedIds.includes(item)) &&
          (receipt.state !== "dropped" || receipt.ids.length === drop.count), "取消排队输入的回执不匹配");
        dropRole.lastInputDrop = { ...drop, state: receipt.state, ids: receipt.ids, completedAt: Date.now() };
        delete dropRole.inputDrop;
        this.store.event("input.drop-completed", { roleId: dropRole.id, ...dropRole.lastInputDrop });
        return { state: receipt.state };
      }
      const wake = s.wakes.find((w) => w.id === wakeId);
      if (!wake || wake.silent || !activeWake(wake)) return { state: "obsolete" };
      need(providerOf(find(s.roles, wake.roleId)) === provider, "会话类型不匹配");
      need(wake.sessionId === sessionId, "回执会话不匹配");
      if((delivery?.generation??0)!==wakeGeneration(wake))return {state:'obsolete',reason:'stale-generation'};
      need(!bridgeToolsBlocker(find(s.roles, wake.roleId)), "bridge-tools-missing：成员工具未恢复，不能确认送达");
      const payload = wake.payloadNoticeIds ?? wake.noticeIds;
      if (wake.state === "pending") {
        this.trackWakeAttempts(s, wake, delivery);
        const recipient = find(s.roles, wake.roleId);
        if (wake.contextIncluded && wake.contextRevision === contextRevision(recipient)) markContextSeen(recipient);
        wake.state = "enqueued";
        wake.admittedAt = Date.now();
        wake.handedOffAt=wake.admittedAt;
        recordNoticeHandoffs(wake);
        delete wake.retryNoticeIds;
        countDeliveryAttempts(wake,delivery?.attempt??1);
        delete wake.lostAt;
        recordPromptAdmission(s,wake,wake.admittedAt);
        delete wake.diagnostic;
        this.logWakeDelivery(s, wake, "delivered", Number.isSafeInteger(delivery?.attempt) && delivery.attempt >= 1 ? delivery.attempt : 1, wake.admittedAt);
        if (wake.queueDrainOnly) consumeWake(wake, Date.now(), "queued-input-woken");
      }
      for (const notice of s.notices.filter((n) =>
        payload.includes(n.id),
      ))
        this.recordDelivery(s, notice, wake.roleId, Date.now());
      this.updateDeliveryBlock(s, find(s.roles, wake.roleId));
      return { state: "stored" };
    });
  }
}

export const GUIDE = `LingFlow 仅快速模式。主控沟通、派单、处理例外和汇总。high 自动派独立审查，low/medium 实施票需要主控独立验证。开发、审查分别核对需求、实现和直接系统影响。业务验收来自用户；主控可以记录用户对当前候选的实际试用结论。写命令必须带稳定 operationId。关闭角色只停止新投递。
${CONTROLLER_TURN_RULE}
三条硬规则：red 与 regression 回执不能作为 AC 验收证据。after 只填确需等待的 verified 或 accepted 门槛；只依赖当前已入库代码时记录提交 SHA、声明实际 reads。检查专用的端口、库写入相关 checks[].resources，实施全程独占的资源写入票级 resources。
派单与插票
- spec 记录用户确认的行为、边界与可观察验收。tickets 写 AC、真实读写、风险理由、共享资源和必要前置。planned-attempts 只记本轮需要主控决定的跨票顺序、共享边界或停手条件；无此事项填「本轮无额外跨票协调。」即可。程序按票上的依赖、读写、资源和成员责任实时准入。
- 派发前用 planIntake 登记本批全部票面。planned-batch-candidates 列出同需求同规格里还能一同预检的已登记票及来源。独立票和前置已明确的后续票可同批 dispatchPlan，每张票分别返回准入状态。
- 开发接票后决定票内实现路线，在 testWrites 内设计夹具、断言和边界反例。常规票直接推进；复杂票有技术取舍时用 progress 在原票简记复用点、验证入口和停手条件。边界变化先沿原票交主控裁决。
- 对票面用 schema {command:"dispatchPlan",requirementId,spec,ticketsDir,attempts}。同目录有旧票时改传 tickets:[本轮票面路径]。schema 给可同时开工的票推荐不同空闲开发，保留显式 developerIds。state=valid 时可提交 args。shared-resource-missing、dependency-shared-resource 和 ticket-resource-contention 提示主控核对资源声明的范围及真实前置。
- 须预先锁定的检查可继续用 lingflow-checks。从代码中才能确定开发检查时，在 lingflow-contract 选择 developerChecks:true，派发先冻结全部 AC、testWrites、关键读写和资源；免审票仍由主控在 lingflow-checks 冻结独立探针。开发须在首次取红前用 registerChecks 冻结检查配方。requiresInput 向成员核实事实。
- 未冻结的草稿可直接修改。已经派发后，新需求只写差异 spec 和新票，在 planned-attempts 末尾追加以「## 本轮插入」开头的小节。新票 X 无真实前置时显式 after:[]。要让仍在 queued 的 B 等 X，用 insertSchedule 整体替换 B 的 after，保留仍必要的旧前置。保留冻结规格和票面。与在飞票的实际冲突由 LingFlow 按读写和资源判定。必须调整在途票时，先由责任成员停写并 yieldForSchedule，再沿原票处理；验收行为变化用后继票承接。
参数表（args 是 JSON 对象字符串，也可直接传 JSON 对象；身份来自真实会话，不得自行填写）：
${writeSignatures}
汇总前可用 schema {command:"summarize",taskId} 查看本票真实风险、必填字段和示例。实施票填写 decision.limits（1–16000 字符）。低、中风险实施票由主控填写 decision.dimensions；高风险票由独立审查者核对三维，有冻结风险条目时主控填写 decision.riskNote。
summarize 完整形状示例（用原票实际候选、全部AC与真实核对证据替换示例值）：${JSON.stringify(summarizeExample)}
同一工作树一次只启动一项 full 检查。前次作业为 uncertain 时先对账。diagnoseTask 返回 checks-invalidated 时按 previousJobId 核对旧证据，使用 nextAction 重跑原检查。
非高风险实施票在 summarize 的 decision.dimensions 逐维提交 state、note 和 checkIds，说明与开发报告的比较结果。发现不一致时填写 issues，按回执给出的 rework 退回。新高风险票在 decision.riskNote 记录对独立审查风险结论的核对。
list {}：角色和任务短卡，已批准需求。assigned 表示已分配；deliveryState=delivered 和 deliveredAt 表示宿主已接收或成员已读取原通知。是否已启动看成员实时 state。
list/snapshot 的 wakeHealth 按角色或原票统计。deliveryBlock.waitedMs 是最早待投通知的等待时间，blockedHeartbeats 是该队列等待期间的心跳次数。enqueued 表示宿主接收。新消息按各自的实际送达时间计时，仍未确认的通知分别在 120、240、480 秒后核对。达到上限时记录 wake.abandoned。工具可用且心跳确认空闲时可自动续接一次，主控也可执行 rearmWake {roleId,reason}。未覆盖的通知在 wake.suppressed 中记录原因。成员真正停滞时，主控可沿告警中的 diagnoseTask 核实原票。
inbox {}：返回本角色全部未读通知，不限于某条 wake.noticeIds；返回后写 readAt，并关闭本角色仍开放的唤醒。开发或审查成员读取本人的当前责任票，或成功执行该票的检查、进度、报告等操作时，会单独确认这条责任通知，停止为它重投；答复和消息仍可在 inbox 读取。notice.actionable 始终为布尔值；纯状态通知仍不单独唤醒主控。
redeliver {taskId,reason?}：主控可重投已送达但成员静默的 assigned/rework 原票。DSH 成员回合停滞时沿 resumeTask 向原回合投递，空闲时走原票恢复准入。也可重试宿主明确拒绝且耗尽重试的待投递。
context {}：当前项目目录、角色、职责和已保存的身份提示词。每次开启角色或资料更新后，inbox 也会提供一次。
inspect {taskId,section?,offset?,limit?}：默认只回状态、验收条款、检查摘要和最近报告。完整票面显式 section:"full"；baseline.other、全量 checkJobs、reports、reviews、scheduleHistory、acceptance 显式按 section 分页，offset 非负、limit 为 1–200。默认上限190KB；返回 truncated、scanned、totalBytes 与 omitted 查询入口，完整证据保留本地。
deliveryEvidence {taskId,candidate?,file?}：查候选可复用检查、命令、覆盖、断言标记及日志入口。file 打开交付清单中单个文件的实际差异。存在 deliveryCommit 时，差异和 historicalEvidence 对应已验证的原交付提交。索引不替代独立审查或主控短探针。
diagnoseTask {taskId,supersedeConflict?}：核对当前门槛，返回分类、原因及后续命令。写集冲突可按依赖顺序执行，共享资源冲突等待对端释放。主控确认原票无法完成且有有效承接票时，在承接票诊断中传 supersedeConflict:原票ID，核对承接命令和在途文件数量。inspect / diagnoseTask 提供 elapsedSinceDeliveryMs、elapsedSinceLastCheckMs（无检查时为 null）、blockedOnContractMs（从首次观察到阻塞累计）。检查准入或诊断发现新提交时，按原票及 from/to 记一条主控信息通知，随下次行动唤醒合发，不推断提交者。
describeDrift {taskId}：只读核对 from/to、committedBetween（提交差异路径）和 conflicts。成员不要在冻结票在途时自行 commit；看到 baseline-drift-blocked 时保留当前文件，用 report {taskId,outcome:"blocked",summary,blocker,dimensions} 交主控处理。
同文件部分提交仅支持已验收票与同项目已停写票之间互不重叠的普通文本 hunk。按用户 Git 授权选择已验收票的 hunk 暂存，主控执行 describeDrift {taskId,partitionPeerTaskId} 核对暂存区能否完整重建验收候选。核对通过后正常提交暂存区，再用 confirmCommit {taskId,expectedBase,expectedHead,paths,partition:{peerTaskId,proof},reason} 记账，保留对方的未暂存改动及冻结证据。proof、paths、expectedBase 从预检回执复制，expectedHead 为实际提交。
proposeOwnedDirty {taskId,files:[{file,sha256}],reason?}：责任开发提报写集内现存未跟踪或修改文件的原始字节 SHA-256，不自动取得归属。主控在原票可调整状态下用 reviseSchedule {taskId,reason,confirmOwnedDirty:{"路径":"sha256"}} 精确确认，或 rejectOwnedDirty:true 拒绝。文件变化须重新提报。
governance {projectId?,limit?:50}：只读扫描本项目最近最多50个提交；未 summarize 的原票写集被提交时返回 commit、ticketKey、files、at，以及 released-work-committed / in-flight-work-committed。这是范围和生命周期风险审计，不根据 Git 作者名认定提交者身份。
rework {taskId,reason,evidence?:[checkId]}：将证据待办清单回投原票 developerId。evidence 只允许冻结的非 independent/controller 检查；成员 inbox 逐项列出检查与上次分类、原因。指定检查必须在本次返工取得新有效回执才清空；其它仍有效的检查不强制重跑。diagnoseTask.nextAction 的 ownerRole/ownerId 指定实际责任人。已暂停的开发票先恢复调度，已交付的票按诊断回投补证据，冻结开发检查由责任开发执行。
reconcileCheck {jobId,evidence}：用户工作台或本项目主控可对账 state=uncertain 的作业。evidence 必须写明已确认旧作业退出、资源可安全复用的实际依据；标记 interrupted，保留旧回执，不当作 passed。主控回执带 reconciledBy=controller 和 reconciledById。之后责任开发成员可 yieldForSchedule，再沿正常范围释放或返工路径处理；无需主控接手开发。
resumeTask {taskId,reason}：主控恢复原票，原票检查须先收口。DSH 成员回合停滞且仍持有原票时，续接指令发到同一回合。已暂停的开发票先排队，等新的空闲或可续接心跳后重新准入。保留原基线、报告、候选和检查历史。原 operationId 重试只取同一回执。
scopePreview {taskId?,writes,reads?,readOnly?,contextReads?,resources?}：主控在派发或调整前查看与活动票的冲突。reads 要包含实际检查输入；列出对方原票、冲突方向及路径或资源。
inspectPlan {planId,document?,taskId?}：指定票面相对路径可查看派发正文 text、当前摘要及差异。需要保留 BOM 时用 restoreText。diff 相对派发正文，ticketSource.status 相对当前门禁期望。已派票按冻结 AC 和检查执行。误改时从派发正文恢复，再执行 diagnoseTask；保留当前文档时，按诊断使用 reviseSchedule 的 refreshSourceDigest，以当前摘要做字节对账。需要修改 AC 或检查契约时派发后继票。
spec 与 planned attempts 可在执行期间更新。主控在 spec 顶部维护 Version: vN，在「## 变更记录」填写日期、版本、说明、影响 AC、影响在飞票。report 和 diagnoseTask 回传版本与摘要差异。命中冻结 AC 或票号时，主控选择沿用原契约、追加票或作废重派。禁止直接编辑在飞票面。停写后用 reviseSchedule 修改调度字段，变更 AC 则使用独立的新票面。
schema {command:"previewPlan|dispatchPlan|supersede|releaseSchedule|insertSchedule|registerChecks"}：查看契约。schema {command:"dispatchPlan",requirementId,spec,ticketsDir 或 tickets,attempts,developerIds?} 只读生成经预检的 args、分配和检查摘要；可原样 dispatchPlan。票面 developerChecks:true 的票在返回检查摘要标记 developerChecksPending。
cacheDiagnostics {roleId,last24h?}：只读查看本项目成员最近24小时已确认送达次数、平均 promptBytes、contextFullCount、工具修复次数和 toolsVersion；不是供应商实际缓存命中率。
buildCache {projectId}：只读查看最近 4 条前置构建缓存（cacheKey、builtAt、产物 bytes、lastHitAt）及 hits、misses、savedMs。缓存只跳过前置步骤，检查仍执行，旧证据仍校验产物指纹；checkStatus / checkEvidence 的 receipt.preparation 记录 cached、savedMs、cacheReason、elapsedMs 与 buildMs。命中仍执行检查，输入或产物不符即重建。
开启角色时若无待续责任，仅在工作台记录状态，不启动模型回合。派发、派审、问答、定向消息和原责任续接照常投递。
abandonTask {taskId,reason}：主控可终止已证明停写的未投递 queued 票、无排队输入和后台作业的 paused 票，或无责任成员的 trial 票。waiting_verification 票的当前候选已交付，且新鲜宿主遥测证明交付后回合已结束、成员空闲时，也可直接终止或使用 supersede。票须无未完检查，终止会释放范围并保留全部证据及审计。有承接票时使用 supersede 转移依赖。
收口顺序：成员交付 → 主控独立探针或高风险独立审查 → summarize → 按用户已有 Git 授权提交。只读路径漂移时看 diagnoseTask 或 roundAcceptance.skipped[].nextAction。核对候选入库提交、各只读路径的来源报告、提交及 SHA-256，再核对命令、准备步骤和产物的真实依赖。来源票的冻结技术交付可证明文件版本，整轮用户验收按原门槛执行。漏列真实依赖时沿原票修正。按回执执行 confirmCommit 或 rebindCommittedWork，并按 rerunChecks 补齐证据。preservedChecks 是保留的原作业编号。Git 操作仍由主控按已有授权处理。
同一工作树中，前票 summarize 后按 round.pending 继续。sharedInputs 列出后票从交付清单承接的只读路径，调度器已核对并派发。这个交接无需中间提交。项目另有逐票提交要求时按已有 Git 授权处理，并核对在途票的冻结范围。
主控上下文含「当前状态」块，压缩后以该块为准，不要为确认 HEAD、在途票 taskId、检查通过数而重新逐票 inspect。
previewPlan：同一份参数预检，不派发、不冻结。返回 state、violations（path/expected/remedy）和范围派生；无论预检通过与否都不承诺在线。支持 sources.ticketsDir 或 sources.tickets 文件数组。sources 示例：{"spec":"spec.md","tickets":"tickets.md","attempts":"attempts.md"}；票面文件的 lingflow-contract JSON 围栏可冻结必改文件、必改测试与 AC；预检和派发共同核对，未采用围栏的旧规划兼容。
approve {text,source}：仅本项目主控。登记用户已授权执行的目标和可观察验收条件。source 为用户确认的对话摘录或引用。仅讨论和未确认草稿不登记；沿用已有需求 ID。
saveTicket {requirementId,file,markdown}：仅本项目主控，带稳定 operationId。首批新票和中途加票先用 schema {command:"saveTicket"} 读围栏规则，再把完整 Markdown 草稿交给此命令。票面语义通过后原样保存为新文件。state=invalid 时按 violations 改草稿，改动内容后换 operationId。保存后再 planIntake，派发前仍核对人选、依赖与资源。

planIntake {requirementId,sources:{spec,tickets|ticketsDir,attempts},tickets?:[{key,title?,risk?,dependsOn?}],remove?:[key],operationId}：仅本项目主控。先于 dispatchPlan 登记或移除暂不派发的票面。validationScope=structure 表示核对结构并登记成功。派发同票时才冻结契约和范围。
dispatch {requirementId,developerId,title,description,risk,readOnly:true,writes:[],reads,resources,dependencies:[任务ID]}：派给开发成员的纯只读调查。独立审查由高风险票交付后自动派发，沿用冻结候选及证据。
dispatchPlan {requirementId,sources:{spec,tickets,attempts},tickets:[{key,developerId,title,description,brief?,boundaries?,stopConditions?,risk,riskReason?,readOnly?,writes,reads,resources,ownedDirty?,after:[{ticket或taskId,stage:"verified|accepted"}],verification}],batches?,skipAutoPlanIntake?}：仅本项目主控。来源为项目相对文件。一次登记可前向引用的计划图。实施票的 verification={acceptance:[{id,text}],testWrites:[测试文件],checks:[{id,stage:"red|green|full|regression|independent|controller",argv:[程序,参数...],inputs:[相对路径],covers:[AC编号],expectedExit?,expectedOutput?,timeoutMs?,resources?}]}。红绿同命令及输入，红阶段声明真实失败标记。evidenceKind 按 argv 推断：test 要求真实用例/断言；probe 红证据要求预期非零退出码、expectedOutput 和本进程 Error 错误栈（含 at）或 AssertionError，不强制 AssertionError 文案；compile 的 TS/SyntaxError 属于代码错误。failed-before-tests 的两秒规则仅用于 test；启动、缺依赖、信号和超时均不得作为红证据。full 的 covers 并集覆盖全部 AC。regression 是开发回归门，covers=[]，不能替代 AC 证据；主控探针最多 60000ms。免审实施票至少一项 independent。确有必要时冻结 controller 收口探针。检查输入也参加并发冲突判断。端口、库或环境按实际占用阶段声明在票级或检查级 resources。默认会在派发落库前自动把 sources 中尚未派发且未登记的其余有效票面补登进 plannedTickets（回执返回 autoPlanned 与 planned-tickets-auto-registered 提示）；传 skipAutoPlanIntake:true 可关闭自动补登并改为仅触发 planned-tickets-missing warning。回执里的 stillPlanned 是本次派发后仍在 plannedTickets 中的票 key 列表；若仍有未派发票面不在其中，说明这些票未登记或契约残缺，用户在面板上看不到它们，需补齐后用 planIntake 登记。
允许票根 browserE2E，预检报告归并；Hive 票面可派生具名用例。快速模式默认零条浏览器 E2E。仅浏览器能证明关键 AC 时，在 verification.browserE2E 填 [{file:"e2e/feature.spec.ts",title:"关键行为",reason:"为何无法以 API 或组件测试证明",covers:["AC1"]}]。检查由开发执行，每条至少绑定一个 full 检查，inputs 包含该文件且 covers 包含相应 AC。argv 示例：${JSON.stringify(browserCheckArgv({ file: "e2e/feature.spec.ts", title: "关键行为" }))}。证据型浏览器命令绑定一个文件和字面标题；整文件或整套用 regression。主控和累计检查不能代跑，审查核对断言和实测。
batches:[{key,tickets:[票编号],argv,inputs,resources,covers:[{ticket,acceptance:[AC编号]}],timeoutMs?,expectedOutput?}]：不同票确需同一次累计验证且候选能同时稳定时使用。成员票先过各自门槛，然后程序跑一次累计检查，通过才共同放行。retryBatch {batchId,reason} 对账后重跑。现场冲突可用 reviseBatch {batchId,reason,groups:[同样的批次定义]} 重新分组，保留全部原验收条款及历史。
unblock {taskId,reason}：主控按诊断沿原票预演并执行一项恢复。recovery.executable 表示在同状态副本上实际命令通过；确认提交归属的动作返回 confirmation-required，请核对后执行所列命令。
roundAcceptance {requirementId}：只读。以本轮批准需求关联全部派发批次、追加票和待派票。in_progress 时按 pending 继续推进。blocked 时逐票查看 skipped[].nextAction，checkedSteps 列出已核验步骤。超时时回执含 activeTicket、phaseDetail、已核验项与 unverified；保留这些结果，按阻塞票或未核验票定位下一步。ready 给出完整 steps、各条预期、限制、drifted 和 reviewId；只用 ready 清单向用户发出一次集中验收邀请。用户明确通过后补齐 afterUserAcceptance 中的参数登记结论。
closeRound {requirementId,reviewId,evidence,confirmDrift?,reason?}：用户明确通过这份整轮清单后登记实测结论。候选有漂移时须确认已试用当前版本并记录成因。补票、返工或候选变化后重新取清单。全部通过才统一记录，已验收和历史票保留原记录。旧 planId 可以定位所属需求。
accept {taskId,evidence}：用户明确要求单票提前验收时，该票由主控 summarize 至 trial，用户试用通过后，工作台或本项目主控可直接登记实际试用结论。返工票先按 diagnoseTask 重取证据并重新汇总。
recordSourceAppend {taskId,file,summary}：记录冻结原文后可证明的行边界追加。已派票以冻结文档和 AC 为准，外部文档后续修改单独记审计。
Git 对账：同分支快进若未触及冻结读写与检查输入，或可证明提交字节与已交付候选等价，会记录安全前移。候选内容变化需按新候选重新验证。已入库且干净的票外脏文件从归属基线移除并保留审计。冻结路径被暂存、切换分支或提交影响冻结输入时仍须处理。expectedBase/expectedHead 接受至少 7 位十六进制 SHA 前缀。
rebindCommittedWork {taskId,expectedBase,expectedHead,confirmPaths,expectedDeliveryReportId?,confirmReadDrift?,confirmOwnedDirty?,confirmReadPromotion?,confirmRecordedBaseline?,reason}：仅主控。用 diagnoseTask 核对。带 expectedDeliveryReportId 的未验收独立交付可一步交回候选并重绑。活动票先由责任成员停写。已暂停或待重准入且无候选时，按诊断直接重绑。同分支快进、只读输入干净、无冲突写入且检查已收口时，按回执精确确认本票提交路径 confirmPaths 和别票交付摘要 confirmReadDrift。写集工作树仍有在途改动时用 confirmOwnedDirty 核对路径和 SHA-256。读转写旧扩围用 confirmReadPromotion，已入库规划记录用 confirmRecordedBaseline。必需产物变化时先核对契约。
重绑回执给出 preservedChecks、rerunChecks 和 rerunRed。冻结检查输入变动、被测实现变动或原失败证据无法证明时，按 redInvalidations 核对受影响的红。需要重跑时按原取红快照取得真实失败，再验证当前实现。原交付、作业与提交历史保留供审计。
逐票提交后两票改过同一个文件时，redReplay 记录本票实现提交、别票报告、目标提交和补丁摘要。责任开发执行回执中的 check，程序在临时副本只撤去本票实现，并逐文件验证别票改动。按 redProofDiagnostics 核对执行结果。无法分开的补丁或不匹配的断言留在原票处理。实时加票与 insertSchedule 继续按既有规则执行。
仅取红基线错位时，主控用 reviseSchedule {taskId,realignRedBaseline:true,expectedHead,redBaselineHead,reason} 单独续接。在途检查须先完成或对账。保留候选和检查历史。已暂停的开发票以新调度版本排队，原成员空闲后按 rework 投递。红检查退出码 0 时，先按 diagnoseTask 核对未实现的取红提交及用例选择。
无法自动定位取红快照时，diagnoseTask 的待确认动作列出当前 HEAD 和准入 HEAD 供核对。主控确认所选提交包含必要前置、且缺少本票目标行为后，填写 redBaselineHead 和 reason，再由开发用冻结用例取得目标断言失败。
仅写测试的票自动在冻结 Git 提交的隔离副本上取红，并使用当前冻结测试。其他票按本票取红指引执行，需要显式隔离时可在 red 检查声明 redMode:"auto-revert"。隔离基线通过时，核对该提交是否已有目标行为。checkStatus、inspect 和 diagnoseTask 可查看 redProofDiagnostics。
隔离取红按本次检查 inputs 所在的工作区、包依赖和可识别的静态导入安排构建。动态依赖或路径别名用配对红绿的 preSteps 明确声明。自动构建等待提供依赖的显式步骤，显式步骤保持登记顺序。请勿移动本机 dist 或把忽略的产物列入 reads。直接执行 tsc 等静默成功检查时，省略 expectedOutput 或传空串。红检查仍须填写真实失败标记和非零退出码。
上游交付未提交时，把实际依赖的源码与配置列入完整 reads，核对 sharedInputs。已准入的开发票停写后单独 reviseSchedule {taskId,reads,reason} 会按交付凭证补齐可验证文件，回执列出 addedSharedInputs，开发保持 paused。若 checkRevisionRevoked 为真，旧授权已失效。仍需改配方时再单独 allowCheckRevision，在 reason 写清改动并保留原隔离模式。无需修订时主控 resumeTask。
同项目的票可复用主控已确认或成员已交付的票外文件版本。平台核对原分支、提交祖先关系、唯一归属及文件的原始 SHA-256。diagnoseTask 的 outsideOwnership.files 一次列出最多 20 个待核实文件和候选责任票，hasMore 表示还有后续项。主控核对后可用返回的参数合并确认。
refreshBaseline 按冻结的 fingerprintEol 对照工作区和提交中的实现内容。normalize 接受仅 CRLF/LF 的差异，raw 要求原始字节一致。修复失效基线后按 nextAction 重跑红检查；再次核对相同实现会保留有效的红回执。
归属扫描默认忽略未跟踪的 .scratch/、logs/、**/dist.bak-*/；需要核对此类路径时，在票的 writes 或 sources 中显式声明。项目显式配置 ownershipIgnores 数组时整体替换默认规则，不追加；已跟踪文件不受此过滤影响。
interveneTask {taskId,mode:"guide"|"stop",reason}：主控向当前责任开发发按票纠偏或停写指令。成员运行中在下一执行步骤收到；stop 立即阻拦新检查和旧口径交付。成员核对当前请求后执行 ackTaskIntervention {taskId,requestId,reason}。停写回执登记后，现有检查可独立收口，全部结束后自动暂停原票。
resolveTaskIntervention {taskId,requestId,decision:"retry"|"withdraw"|"confirm-stopped",reason,evidence?}：主控重投或撤回未确认的请求，或凭实际证据确认失联成员的原会话及写入进程已停止。仍有检查时沿 diagnoseTask 对账。停写后可调整、释放原票或登记后继票。
yieldForSchedule {taskId,reason}：责任人停写并结束本票后台检查后交回调度。已暂停时再次确认返回 noop:true。有 stop 请求时可先登记停写，检查随后独立收口。reviseSchedule {taskId,reason,writes?,reads?,resources?,ownedDirty?,after?:[{taskId,stage}],refreshBaseline?}：主控调整未开工或已交回的原票。暂停票重新排队时回执与历史记录均含 resumed:true。发现实际写入和原票不一致时先停写。只有核实 Git 状态和已有改动归属后才 refreshBaseline。同分支安全前移且执行范围不变时，原检查仍按输入指纹和日志复核，不必仅因 HEAD 改变而重跑。
需要主控手动扩写集时用 reviseSchedule 提交 taskId、reason 和包含全部原路径的 writes。冻结范围已有提交漂移时，程序返回 rebind-required 和 nextAction，按回执确认归属并 rebindCommittedWork 后再执行 retry。无关提交可自动前移。新增文件在原红检查时可证与取红版本一致时保留原作业；之后实施票可以编辑这个文件。retainedChecks 列出保留的回执，invalidatedChecks 记录失效原因，rerunRed 列出需重跑的红检查。局部绿、构建和全量检查继续按各自的实际输入核验。
同一工作树上，一票写入、另一票读取同一文件时自动错开准入。前票汇总后按交付报告的精确字节冻结后票的只读输入，隔离取红也使用该版本。共享文件已变或来源有歧义时，按 scopeConflict 核对点名的路径和前票。两票都只读该文件时可同时执行。
confirmForeignDirty {taskId,expectedHead,reason,confirmForeignDirty?,confirmByOwnership?,byTask?}：主控确认票外文件。严格模式按文件填写 {taskId,sha256}，确无活动写入责任时可填 taskId:null。责任方仍在写时用 confirmByOwnership:{路径:{taskId}}，或用 byTask:{责任票ID:true} 批量确认。逐文件返回 confirmed 和 rejected，已通过的项目当次入库。核对原分支、暂存区与冻结路径。
票外指纹清理：已备案的票外路径确已缺失、Git 未跟踪且无冻结范围或在途写入责任时，自动排除旧指纹，持久化清理记为 baseline-other-auto-pruned。主控可用 reviseSchedule {taskId,pruneOutside:true,reason} 核对并清理；满足刷新条件时可与 refreshBaseline 合用。prunedOutside 列出实际移除的路径。需要明确备案时，在 confirmForeignDirty 逐路径值中传 {taskId:null,deleted:true}，由程序复验当前缺失状态。
队列投递恢复：已开启的原绑定 DSH 会话持续空闲且无作业时，可识别的排队输入会随原票唤醒。想立即续接，执行 redeliver 返回的 unblock 参数。确认误投后，可执行 dropAction 指定的 dropPendingInput {roleId,expectedQueueFingerprint,reason}，在 list 查 lastInputDrop。
规划版本：新 dispatchPlan 须有 Version: N 和 ## 变更记录。报告可用 specVersion 引用派发或当前版本，原票验收仍取冻结 AC。
高风险新票在派发参数或票面 lingflow-contract 登记 riskItems:[{id,reason,impact,coveredBy:[AC编号],verifiedBy:[检查编号]}]。每项检查的 covers 至少命中对应的一条 AC。只有旧 riskReason 文本的兼容派发会产生警告，仍须逐条独立审查。已派发的旧票沿原契约推进。
承接红证据：新票用 supersede 或 upstreamRedTaskId 关联前序票，并核对 ownedDirty。准入通知给出可核对的取红提交。派生红只有在检查配方、测试字节、验收及原日志都核实后才标记 redNotApplicable。测试票在 isolatedRed 下直接执行 check，平台在隔离副本读取原实现。保留工作树，禁止手动切换。其他票按本票取红基线和检查回执执行。
试用票口径续接：主控按 diagnoseTask 的 reviseSchedule {taskId,refreshBaseline:true,reason} 沿原票续接。程序核对原口径下的候选、Git、归属和原取红实现快照，保留旧回执并标记 invalidated。开发收到 check 命令后先恢复核实过的取红实现，再重跑红、绿及候选检查并重新交付。重新汇总后由用户试用。
insertSchedule {taskId,after:[{taskId或ticket,stage:"verified|accepted"}],reason}：仅本项目主控整体替换 queued 票前置。[] 表示无技术依赖，运行时仍核对实际冲突；不能跨项目、自指或成环。dispatchPlan 显式 after 优先于票面前置，省略时沿用票面派生。
supersede {taskId,supersededBy,reason,confirmUncoveredWrites?}：仅本项目主控。停写条件见 schema。原票已交付且当前返工版本从未派发时，可核对开发者已收取或交付的同需求后继票。主控在后继票 diagnoseTask 中传 supersedeConflict:原票ID，根据交付记录与写集差异确认是否承接。后继写集未覆盖的路径按诊断逐项传 confirmUncoveredWrites；旧票范围须干净，后继票的在途依赖须已满足交接条件。改为 superseded 后释放全部读写与资源范围，保留冻结契约、历史证据、检查回执及替代审计。等待票的原依赖转向后继票并保留 verified/accepted 门槛。普通停写交接有原写集在途改动时，回执给出 handoff 和带 ownedDirty 的 dispatchPlan nextAction。用 inspect 读取旧票。
releaseSchedule {taskId,reason}：主控释放已停写收尾票的调度范围，保留证据，原票不再准入。assigned 票须已记录静默且成员有新鲜 idle 心跳、无排队输入、后台作业或未完检查。reviseSchedule 调整静默票的 after/reads 时按实时状态核对，回执返回 recoveredBy 和 previousOwnerState。对暂停的实施票 reviseSchedule {taskId,writes:[],reason} 等价。有在途改动返回 handoff/ownedDirty，文件原样保留。
previewPlan 的 violations[].repair 给出可复制的 path/value；如果缺真实用例、AC 或路径而不能安全生成替代值，则标记 requiresInput，不把形状示例当成可执行检查。
宿主要求本人确认时，开发在 blocking:true 的 question 或 outcome:blocked 的 report 附 approvalRequest，详情见 schema。主控从 pendingApprovals 给出操作、影响、拒绝原因和 threadLink。确认后原开发在 progress 附 approvalUpdate。普通消息、偏好或答复均不可代替本人批准。
后台检查以已授权原票冻结的 argv 为准。责任角色按 checkId 提交后由后台运行，已登记的累计检查达到条件时自动排队。检查在项目根目录运行；测试数据用 LINGFLOW_TEST_DATA_ROOT。
技术依赖用 after.stage=verified。只有用户明确要求逐票试用确认后才能继续时才选 accepted；后续票已登记时，主控核对原约定后可用 reviseSchedule 调整原票依赖。
registerChecks {taskId,checks,browserE2E?,resources?,replace?,reason?}：仅已准入的责任开发可为 developerChecksPending 原票登记检查。保持原实现，在批准的读写范围和资源内登记红绿、full 与适用回归。修订时先停写。主控 reviseSchedule {taskId,allowCheckRevision:true,reason} 授权后，LingFlow 自动通知责任开发。开发在 paused 状态提交 replace:true、reason 和完整的开发检查配方。检查或预算修订登记成功后仍保持暂停，回执给出 controllerNoticeId。主控收到通知后核对 nextAction，按提示 resumeTask 或先处理基线漂移。resumeTask 会撤销未消费的授权。变更红配方须回到原取红状态。原验收与主控探针保留。
check {taskId,checkId,async?,sequence?}：责任开发提交红、绿、完整或回归检查；主控提交独立验收或冻结的短探针。async:true 先返回作业号，归属和检查在后台完成。checkStatus {jobId} 查看结果；reused 时沿 reusedJobId 读取有效作业。票内 E2E 由开发承担，累计验证由程序后台跑。checkStatus {taskId} 默认看本票紧凑作业摘要，receipt含exitCode/failureOutputSeen/testCountSeen/environmentFailure/elapsedMs；完整作业传 detail:"full"，可配 limit/offset；checkEvidence {jobId} 读取日志。结果不明用原 operationId 对账。

validationVersion=1 仅随新批准的测试需求冻结。看 boundaryChecklist、validationCost 和经验。schema {command:"registerChecks",taskId,checks} 只读预估拟登记的耗时，未登记不代表有效。按 nextAction 执行 check {taskId,checkId,sequence:true}。责任开发分别启动红组和候选组，后者依次跑 green、full、regression，既有门槛不变。等待回投期间停写，结束当前回合，无需休眠或另跑冻结命令。实现修改后补红直接交平台隔离。checkStatus {taskId,fullOnly:true} 查看 byAcceptance、byRisk、regressionGates 和缺少的开发检查。
开发接票的 inbox 提供 evidencePlan，按 AC 准备测试数据、断言并取红。检查完成通知会提示下一步；inbox 或 checkStatus {jobId} 的 evidenceProgress 提供当前可执行的 nextAction。交付前仅用 checkStatus {taskId,fullOnly:true} 核对所有 full 回执是否有效。
验收短探针应优先核对 AC 写明的可观察结果。只有 AC 明文要求的内部标识才应作为源码断言。确认探针自身有误时，主控从 diagnoseTask 取得 reviseSchedule 的 reviseLeadCheck 参数，补充 reason 与 replacement 后提交。使用原编号重跑该探针，沿用同一候选和已有开发证据。原审查已通过时沿用审查结论。已有契约异议时，由原审查者用 review {recheckCandidate:true,...} 核对同一候选并记录结论。
等待分段：inspect、diagnoseTask 和工作台票详情展示 waitTimings。dependencyMs、resourceMs、memberMs 只累计队列中程序实际观察到的主阻塞，资源段包括文件范围冲突。checkQueueMs 累计每个作业提交至启动或未启动即结束的时间，并行作业的等待可重叠。trackedSince 为 null 表示没有排队采样，不回填旧票历史。
红阶段只比较 writes 排除 testWrites 后的实现文件，按冻结的 fingerprintEol 逐字节一致：LINGFLOW_FINGERPRINT_EOL 默认 normalize（只把 CRLF 转 LF），raw 则比较原始字节。testWrites 可以先改来取红，但红到绿、候选和检查都按测试文件原始字节核对。无 .gitattributes 时工作树行尾受 core.autocrlf 影响，LingFlow 不读取它来决定口径。旧票或切换口径时先停写，由主控核对原实现和归属，再 reviseSchedule {refreshBaseline:true}；不自动重算。
冻结检查可声明 requiredArtifacts:["apps/web/dist"] 和 preSteps:[{argv:["npm","run","build"],outputs:["apps/web/dist"],timeoutMs:120000}]。明确构建配置与源码 inputs，outputs 不得覆盖 writes/inputs；主控探针不做构建。缺产物明确报 evidence-missing，前置失败不算红，构建与检查共享总时限，回执保留步骤日志及产物 hash。
preSteps 总预算预检：有 preSteps 且 timeoutMs<300000 时 warning 提醒“构建前置可能占满预算”。前置步骤超时，或总超时且 preparation.elapsedMs>=timeoutMs*0.8 时，分类为 preparation-timeout。checkStatus 显示实测耗时、冻结预算、差额和建议值。有等价检查历史可复用且原责任可续接时，diagnoseTask 优先给主控 reviseSchedule {allowCheckRevision:true,preparationJobId}，由原开发按回执执行 registerChecks。需要承接票时，提案须核对可用开发、原票交回和真实对账，并经 previewPlan。主控探针仍限60000ms。
report {taskId,summary,dimensions,outcome?,blocker?,request?,artifacts?,openItems?:[{text,blocking,trigger?,impact?,evidence?}]}：交付受阻时用 outcome=blocked，summary 写已完成工作与自测，blocker 写具体原因和被拒回执（如有），request 写需主控做的事。程序保存成员申报与当前诊断，但不受理候选、不放行下游；修复后沿原票另用新操作 ID 正式交付。成功交付可登记非阻塞待取舍项。实施票由程序收集检查回执和当前候选的写入清单。dimensions 的 requirements、implementation、system 各填 {state,evidence,checkIds:[检查编号]}。pass 必须引用同票有效且通过的非 red 检查，并解释它如何支持结论。问题或未验证用 issues/unverified。新只读票提供 dimensions（如某维度无法验证，注明 unverified 和原因）及 checks:[{command,exitCode:0,evidence}]，无需程序 checkIds。无冻结契约的旧票保留原报告，不补造三维或原生证据。
review {taskId,candidate,verdict:"pass|changes",findings,dimensions,testReview?,classification?,request?,artifacts?,openItems?:[{text,blocking,trigger?,impact?,evidence?}]}：仅被派审成员。通过时引用同候选程序证据。交付 manifest.testChanges 非空时，testReview 说明为何既有测试改动没有降低覆盖，或用 changes 报出反例。changes 可标 contract-invalid（契约需对账）、evidence-missing（证据待补）、quality-failed（有可复现的质量反例）；不确定时用 evidence-missing。report/review 均确认 state=stored。
新高风险票 review pass 须提交 riskAssessment:[{id,verdict:"covered",evidence,checkIds?}] 覆盖每条冻结风险。未覆盖或无法验证时提交 changes，对应条目标记 not_covered 或 unverifiable，并说明证据缺口。
message {roleId?,text,replyTo?,taskId?,supersedesMessageId?}：主控直达成员时可用 taskId 把指令限定在该成员当前的票和调度版本。supersedesMessageId 取代本人发给同一收件人的旧消息。replyTo 引用本人收到的原消息或通知。messages {messageId} 可查 queued、blocked、handed-off、read 或 expired；实际收件人读取消息正文或回复后结束该消息的重投。过期消息保留在消息历史。停写用 interveneTask，确认停写收口以原票干预状态 stopped 为准。
list 和 inspect 的 deliveryBlock 显示投递原因、等待时长和未投递通知。execution.staleTurnMs 默认 25000 毫秒，标记超时等待。DSH 工作成员的开放回合连续无活动达到 execution.turnStallMs（默认 120000 毫秒）且无在途工作工具、后台作业和压缩时，主控可收到独立诊断。answer 和原票续接可在输入队列为空时以 steer 送到原回合。queued 表示等待投递，handed-off 表示宿主接收，read 表示成员已读。旧宿主提问框仍开放时，需核对是否中断旧回合。
question {taskId,text,blocking?}：默认普通提问；blocking:true 只拦提问者自己的开发交付或审查通过。answer {taskId,questionId,text,resume?}：主控或提问者答复；主控答复最后一条开发阻塞后，若暂停票通过预演且成员可恢复，默认重投原责任。
progress {taskId,text}：责任成员静默更新。
rework {taskId,reason,adjustScope?,evidence?}：主控安排原票返工。只暂停时保留同内容候选和报告；明确指定失效证据或候选变更时重新取证。符合纯扩写集条件时直接用 reviseSchedule。其他范围调整可传 adjustScope=true 先停在原票，再用 reviseSchedule 修订并重新准入。summarize {taskId,instructions,decision:{candidate,acceptance:[{id,evidence,checkIds}],limits,testReview?}}：实施票由主控逐条引用覆盖对应 AC 的有效检查。免审票改动既有测试时由主控填写 testReview。提供真实启动方式和试用步骤。
operation {id:原operationId}：查询原操作回执。无结果保留原 ID，不生成新派单。
派发、预检和 reviseSchedule 的可选 contextReads:["相对路径"] 只供背景阅读，不锁写者，也不作候选证据；只读票请明确 reads，确实不读工作区才填 []。两者都不声明时视为读集未知，与在飞写集串行；不会自动把证据读取降级。reads、writes 和实际检查 inputs 仍按冻结快照校验。检查或批次可声明 failureOutput（例如 "AssertionError"）；非红阶段仅在完整回执同时证明退出码异常和命中断言标记时归为 quality-failed，未证实归为 evidence-missing。旧实施票可保留报告与审查历史，缺契约时不能走原生汇总或验收；剩余工作用 dispatchPlan 建立后继票。
需求讨论、登记和派单在本项目的主控会话。试用结论可由用户在工作台登记，也可由本项目主控根据明确用户反馈登记。`;
