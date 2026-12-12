import { assertPaths, coversPath, overlaps } from "./files.mjs";
import { execFileSync } from "node:child_process";
import { gitCommandTimeout } from "./execution-policy.mjs";
import { ownerStatus } from "./owner-status.mjs";
import { turnBlocksDelivery } from "./wake-policy.mjs";

const stoppedStates = new Set(["paused", "blocked"]);
const waitingStates = new Set(["queued", ...stoppedStates]);
const activeJobs = new Set(["queued", "launching", "uncertain"]);
const stoppedTrial = task => task.state === "trial" && task.assignee == null;
const requireValue = (value, message) => {
  if (!value) throw Object.assign(Error(message), { verificationCode: "contract-invalid" });
};
export const releasedTaskScope = task => ['superseded','abandoned'].includes(task.state) || Boolean(task.releasedScope);
export const occupiesTaskScope = task => !releasedTaskScope(task) &&
  ["assigned", "rework", "paused", "blocked", "reviewing", "waiting_review", "waiting_verification"].includes(task.state);
export const activeMemberTicket = task => ["assigned", "rework", "reviewing"].includes(task.state) && !releasedTaskScope(task);
export const originalTaskWrites = task => task.releasedScope?.writes ?? task.writes;
export const dispatchNotice = task => `dispatch:${task.id}:${task.revision}${task.scheduleVersion ? ":" + task.scheduleVersion : ""}`;
export function neverDeliveredTask(state, task) {
  return task.state === 'queued' && !task.deliveredAt && !task.firstDeliveredAt && !task.candidate &&
    !task.reports?.length && !task.reviews?.length && !state.checkJobs.some(job=>job.taskId===task.id||job.taskIds?.includes(task.id)) &&
    !(task.scheduleHistory??[]).some(item=>item.previous?.deliveredAt) &&
    !state.notices.some(note=>note.taskId===task.id&&note.key.startsWith('dispatch:')&&note.readAt) &&
    !state.wakes.some(wake=>wake.state==='enqueued'&&state.notices.some(note=>note.taskId===task.id&&note.key.startsWith('dispatch:')&&wake.noticeIds.includes(note.id)));
}

export function undeliveredQueuedTask(state, task) {
  if(neverDeliveredTask(state,task))return true;
  if(task.state!=='queued'||task.deliveredAt)return false;
  const key=dispatchNotice(task);
  const notices=state.notices.filter(note=>note.taskId===task.id&&note.key===key);
  if(notices.some(note=>note.readAt)||state.wakes.some(wake=>wake.state==='enqueued'&&notices.some(note=>wake.noticeIds.includes(note.id))))return false;
  const member=state.roles.find(role=>role.id===task.developerId);
  return Boolean(member&&member.state==='idle'&&member.pending===0&&member.jobs===0&&member.bridgePresent!==false&&
    member.connectedAt&&Date.now()-member.connectedAt<15000);
}

export function supersessionHint(state, task) {
  return undeliveredQueuedTask(state,task) && state.tasks.some(peer=>peer.id!==task.id&&peer.projectId===task.projectId&&!releasedTaskScope(peer)&&
    task.writes.length&&task.writes.every(file=>peer.writes.includes(file))) ? {staleReason:'predecessor-never-delivered'} : {};
}

export function includeIgnoredScopeWrites(root, task, git) {
  const writes = originalTaskWrites(task);
  if (!writes.length) return git;
  // Ownership noise filters and .gitignore must not hide files in the scope
  // being relinquished. This command only reads the explicit declared paths.
  const ignored = execFileSync("git", ["--no-optional-locks", "--literal-pathspecs", "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", ...writes],
    { cwd: root, encoding: "utf8", windowsHide: true, timeout: gitCommandTimeout(), maxBuffer: 16 * 1024 * 1024 }).split("\0").filter(Boolean);
  return { ...git, dirty: [...new Set([...git.dirty, ...ignored])] };
}

function deliveredStopProof(state, task) {
  if (task.state !== "waiting_verification" || task.assignee != null || !task.candidate) return null;
  const report = task.reports?.findLast(item => item.revision === task.revision &&
    item.candidate === task.candidate && item.developerId === task.developerId);
  if (!Number.isSafeInteger(report?.at)) return null;
  const member = state.roles.find(role => role.id === task.developerId);
  const observation = member?.observation, turn = observation?.turn;
  const status = ownerStatus(state, task);
  if (!status.silent || turnBlocksDelivery(observation) || turn?.outcome !== "ended" || !turn.startedAt ||
      !Number.isSafeInteger(turn.endedAt) || turn.endedAt < report.at || status.lastHeartbeatAt < turn.endedAt) return null;
  return { reportId: report.id, developerId: task.developerId, turnId: turn.id,
    turnEndedAt: turn.endedAt, lastHeartbeatAt: status.lastHeartbeatAt };
}

// Admission always records a dispatch notice. Check the entire new revision,
// including earlier schedule versions, before releasing it under a busy owner.
function undispatchedReworkReport(state, task) {
  if (!(task.state === "paused" || task.state === "queued" && task.resumeState === "rework") || task.deliveredAt || task.candidate ||
      task.retainedWrites?.length || releasedTaskScope(task)) return null;
  const report = task.reports?.at(-1);
  if (!report?.id || !report.candidate || !report.at || report.developerId !== task.developerId ||
      report.revision !== task.revision - 1 || task.deliveredManifest?.reportId !== report.id) return null;
  const key = `dispatch:${task.id}:${task.revision}`;
  if (state.notices.some(note => note.taskId === task.id && (note.key === key || note.key.startsWith(key + ":"))) ||
      state.checkJobs.some(job => (job.taskId === task.id || job.taskIds?.includes(task.id)) &&
        (job.revision === task.revision || activeJobs.has(job.state)))) return null;
  return report;
}

function hasSuccessorDelivery(state, task, successor, report) {
  if (successor.id === task.id || successor.projectId !== task.projectId || successor.requirementId !== task.requirementId ||
      !successor.planId || successor.developerId !== task.developerId || !(successor.acceptedAt >= report.at) ||
      !(successor.deliveredAt >= report.at) || releasedTaskScope(successor) || !overlaps(task.writes, successor.writes)) return false;
  if (["ready", "trial"].includes(successor.state)) {
    const delivery = successor.reports?.at(-1);
    return Boolean(successor.candidate && delivery?.id && delivery.candidate === successor.candidate && delivery.revision === successor.revision &&
      delivery.at >= successor.deliveredAt &&
      delivery.developerId === task.developerId && delivery.id === successor.deliveredManifest?.reportId);
  }
  return ["assigned", "rework"].includes(successor.state) && successor.assignee === task.developerId &&
    state.notices.some(note => note.taskId === successor.id && note.roleId === task.developerId &&
      note.key === dispatchNotice(successor) && note.readAt);
}

const uncoveredWrites = (task, successor) => task.writes.filter(file => !coversPath(successor.writes, file)).sort();

export function reworkHandoffOption(state, task, proposedSuccessor) {
  const report = undispatchedReworkReport(state, task);
  if (!report) return null;
  const successors = (proposedSuccessor ? [proposedSuccessor] : state.tasks).filter(peer => hasSuccessorDelivery(state, task, peer, report));
  if (successors.length !== 1) return null;
  const [successor] = successors;
  const uncovered = uncoveredWrites(task, successor);
  const successorName = successor.ticketKey ?? successor.id;
  const message = `原票第 ${task.revision} 版返工尚未派发。请主控核对 ${successorName} 是否承接剩余责任。` +
    (uncovered.length ? `后继写集未覆盖：${uncovered.join("、")}。` : "");
  return { command: "supersede", args: { taskId: task.id, supersededBy: successor.id,
    reason: `已核对原票与 ${successorName} 的责任范围，由后继票承接未派发的返工。`,
    ...(uncovered.length && { confirmUncoveredWrites: uncovered }) }, message };
}

export function assertStoppedTask(state, task, { allowTrial = false, allowDelivered = false, successor } = {}) {
  requireValue(!releasedTaskScope(task),'该票已释放，请登记承接票；不能再次释放旧范围或接管后继票的改动。');
  const report = successor && undispatchedReworkReport(state, task);
  const stopProof = report && hasSuccessorDelivery(state, task, successor, report)
    ? { kind: "undispatched-rework", reportId: report.id, revision: task.revision, successorId: successor.id,
      successorDeliveredAt: successor.deliveredAt, ...(["ready", "trial"].includes(successor.state) && { successorReportId: successor.deliveredManifest.reportId }) }
    : allowDelivered ? deliveredStopProof(state, task) : null;
  requireValue(stoppedStates.has(task.state) || undeliveredQueuedTask(state, task) || allowTrial && stoppedTrial(task) || stopProof,
    `原票 state=${task.state}，已投递或无法证明当前责任未投递且成员已停写，必须先由责任成员用 yieldForSchedule 交回 paused；主控不能终止 active 工作。`);
  requireValue(!state.checkJobs.some(job => activeJobs.has(job.state) &&
    (job.taskId === task.id || job.taskIds?.includes(task.id))), "原票仍有未完成或待对账的检查，先用 checkStatus/checkEvidence 收口原作业。");
  return stopProof;
}

export function abandonStoppedTask(state, task, git, audit) {
  const stopProof = assertStoppedTask(state, task, { allowTrial: true, allowDelivered: true });
  const member=state.roles.find(role=>role.id===task.developerId);
  requireValue(stopProof || stoppedTrial(task) || undeliveredQueuedTask(state, task) ||
    (task.state === "paused" && member?.state !== "running" && member?.pending === 0 && member?.jobs === 0),
    "仅未投递且已停写的 queued 票、无排队输入和作业的 paused 票、已证明停写的 waiting_verification 票，或无责任成员的 trial 票可 abandonTask。");
  if (stopProof) audit = { ...audit, stopProof };
  const previous=scopeSnapshot(task);
  task.abandonment={...audit};record(task,previous,{...audit,abandoned:true});
  task.state='abandoned';task.assignee=null;task.retainedWrites=[];task.scopeConflict=null;task.waitReason=null;
  return {state:'abandoned',taskId:task.id,reason:audit.reason};
}
export function assertStoppedScope(state, task, git) {
  assertStoppedTask(state, task);
  const dirty = git.dirty.filter(file => overlaps([file], originalTaskWrites(task)));
  requireValue(!dirty.length, `旧票写集必须干净，仍有未提交或未跟踪改动：${dirty.join("、")}；保留文件，先核对归属，本命令不会提交或回滚。`);
}

function scopeSnapshot(task) {
  return structuredClone({ state: task.state, assignee: task.assignee, writes: task.writes, reads: task.reads,
    resources: task.resources, retainedWrites: task.retainedWrites ?? [], dependencies: task.dependencies,
    dependencyStages: task.dependencyStages ?? {}, ownedDirty: task.ownedDirty ?? [] });
}
function record(task, previous, audit) {
  assertPaths(previous.writes, `票 ${task.ticketKey ?? task.id}.scheduleHistory.previous.writes`);
  (task.scheduleHistory ??= []).push({ previous, ...audit });
  task.scheduleVersion = (task.scheduleVersion ?? 0) + 1;
}

export function releaseStoppedScope(state, task, git, audit) {
  assertStoppedTask(state, task);
  if (!task.releasedScope) {
    const previous = scopeSnapshot(task);
    task.releasedScope = { ...previous, ...audit };
    record(task, previous, { ...audit, scopeReleased: true });
  }
  task.writes = [];
  task.retainedWrites = [];
  task.ownedDirty = [];
  task.assignee = null;
  task.scopeConflict = null;
  task.waitReason = "范围已释放，原票保留历史且不再准入；剩余工作请登记后继票。";
  return { state: task.state, taskId: task.id, scopeReleased: true };
}

// Compute dependency changes before applying any of them. Replacement must not
// satisfy an acceptance gate or create a new scheduling cycle.
function replacementDependencies(state, task, successor) {
  const changes = [];
  for (const current of state.tasks) {
    if (current.id === task.id || current.projectId !== task.projectId ||
        (!waitingStates.has(current.state) && current.id !== successor.id)) continue;
    if (current.id !== successor.id && !current.dependencies.includes(task.id)) continue;
    const stages = new Map();
    const add = (id, stage = "verified") => stages.set(id, stages.get(id) === "accepted" || stage === "accepted" ? "accepted" : "verified");
    for (const id of current.dependencies) {
      if (id !== task.id) add(id, current.dependencyStages?.[id]);
      else if (current.id !== successor.id) add(successor.id, current.dependencyStages?.[id]);
    }
    if (current.id === successor.id) for (const id of task.dependencies) {
      if (id !== successor.id) add(id, task.dependencyStages?.[id]);
    }
    const dependencies = [...stages.keys()], dependencyStages = Object.fromEntries(stages);
    if (JSON.stringify([current.dependencies, current.dependencyStages ?? {}]) === JSON.stringify([dependencies, dependencyStages])) continue;
    requireValue(waitingStates.has(current.state), "后继票已执行，不能追加或变更其前置门槛；请先由责任成员停写交回。");
    requireValue(!state.checkJobs.some(job => activeJobs.has(job.state) && (job.taskId === current.id || job.taskIds?.includes(current.id))),
      "依赖待调整票仍有未完成检查，请先收口原作业再替代。");
    changes.push({ taskId: current.id, previous: scopeSnapshot(current), dependencies, dependencyStages });
  }
  const graph = new Map(state.tasks.filter(item => item.projectId === task.projectId && item.id !== task.id && !releasedTaskScope(item))
    .map(item => [item.id, changes.find(change => change.taskId === item.id)?.dependencies ?? item.dependencies]));
  const done = new Set(), visiting = new Set();
  function visit(id) {
    if (done.has(id) || !graph.has(id)) return;
    requireValue(!visiting.has(id), "替代会造成前置依赖循环；请先用 reviseSchedule 核对等待票的 after。");
    visiting.add(id);
    for (const dependency of graph.get(id)) visit(dependency);
    visiting.delete(id); done.add(id);
  }
  for (const id of graph.keys()) visit(id);
  return changes;
}

export function supersedeStoppedTask(state, task, successor, git, audit, confirmUncoveredWrites) {
  const stopProof = assertStoppedTask(state, task, { allowTrial: true, allowDelivered: true, successor });
  requireValue(confirmUncoveredWrites === undefined || stopProof?.kind === "undispatched-rework",
    "返工或承接票的交付状态已变化，请重新用 diagnoseTask 核对。");
  if (stopProof?.kind === "undispatched-rework") {
    const uncovered = uncoveredWrites(task, successor);
    requireValue(Array.isArray(confirmUncoveredWrites ?? []) &&
      JSON.stringify([...(confirmUncoveredWrites ?? [])].sort()) === JSON.stringify(uncovered),
      "须按诊断确认后继写集未覆盖的原票路径 confirmUncoveredWrites：" + uncovered.join("、"));
    const dirty = git.dirty.filter(file => coversPath(task.writes, file));
    requireValue(!dirty.length, "两票写集交接前请核对并收口原票范围的在途文件：" + dirty.join("、"));
    stopProof.uncoveredWrites = uncovered;
  }
  if (stopProof) audit = { ...audit, stopProof };
  requireValue(task.id !== successor.id && task.projectId === successor.projectId, "后继票必须是同项目的另一张票。");
  requireValue(!releasedTaskScope(successor) && successor.state !== "accepted" &&
    (!["ready", "trial"].includes(successor.state) || stopProof?.kind === "undispatched-rework"),
    "后继票已经收尾或被替代，不能承接原票。");
  const changes = replacementDependencies(state, task, successor);
  const previous = scopeSnapshot(task);
  task.supersededBy = successor.id;
  task.supersession = { ...audit, dependencyChanges: structuredClone(changes) };
  record(task, previous, { ...audit, supersededBy: successor.id });
  task.state = "superseded";
  task.assignee = null;
  task.retainedWrites = [];
  task.scopeConflict = null;
  task.waitReason = null;
  for (const change of changes) {
    const current = state.tasks.find(item => item.id === change.taskId);
    record(current, change.previous, { ...audit, dependencyReplacement: { from: task.id, to: successor.id } });
    current.dependencies = change.dependencies;
    current.dependencyStages = change.dependencyStages;
  }
  return { state: "superseded", taskId: task.id, supersededBy: successor.id, dependencyChanges: changes.map(change => change.taskId) };
}

export function scopeConflictRemedy(state, task, peer, kind, validateOrder) {
  const inspect = { command: "inspect", args: { taskId: peer.id } };
  if (kind === "resource") return { ...inspect, message: "等待对端释放共享资源，调度器会重新评估准入。" };
  if (task.state !== "queued" || !state.tasks.some(item => item.id === task.id) ||
      kind === "read-scope-unknown" || task.dependencies.includes(peer.id)) return inspect;
  if (kind === "write/write" && peer.state === "waiting_verification" &&
      state.checkJobs.some(job => job.taskId === peer.id &&
      job.revision === peer.revision && job.state === "failed" && !job.invalidated &&
      ["independent", "controller"].includes(job.check?.stage)) &&
      originalTaskWrites(peer).every(file => coversPath(task.writes, file)) &&
      deliveredStopProof(state, peer)) {
    return { command: "diagnoseTask", args: { taskId: task.id, supersedeConflict: peer.id } };
  }
  const after = [...task.dependencies, peer.id].map(taskId => ({ taskId,
    stage: task.dependencyStages?.[taskId] ?? "verified" }));
  try { validateOrder(after); } catch { return inspect; }
  return { command: "reviseSchedule", args: { taskId: task.id, after, reason: "依次执行冲突票，保留两张票的责任与证据" } };
}

export function scopeReplacementRemedy(state, task, peer, git) {
  assertStoppedTask(state, peer, { allowDelivered: true });
  requireValue(task.state === "queued" && !releasedTaskScope(task) && task.id !== peer.id && peer.projectId === task.projectId &&
    originalTaskWrites(peer).every(file => coversPath(task.writes, file)),
    "承接票须处于 queued 且覆盖对方的写集");
  replacementDependencies(state, peer, task);
  const count = new Set(git.dirty.filter(file => coversPath(originalTaskWrites(peer), file))).size;
  const reason = `主控确认两票无法顺序执行，由后继票承接。原票将放弃对 ${count} 个在途文件的责任，文件和历史证据保留。`;
  return { command: "supersede", args: { taskId: peer.id, supersededBy: task.id, reason }, message: reason };
}

const deliveredStopped = "waiting_verification（当前候选已交付，责任成员回合已结束且实时空闲）";
export const taskScopeSchemas = {
  supersede: { required: ["taskId", "supersededBy", "reason"], role: "controller", allowedStates: [...stoppedStates, "trial", deliveredStopped],
    reworkHandoff: "已交付原票当前返工版本从未派发、无在途文件或检查，同成员已收取同需求的后继实施票时可由主控确认替代。confirmUncoveredWrites 逐项确认后继写集未覆盖的路径。",
    neverDeliveredException: 'queued 且没有投递、报告或检查历史，可由主控直接替代',
    effect: "释放原票全部调度范围，保留历史；有在途改动时返回 ownedDirty 承接提案；等待票的依赖转向后继票且保留原验收门槛", preconditions: ["原责任已停写", "无未完成检查", "同项目有效后继票", "依赖无环"], gitWrites: false },
  abandonTask: {required:['taskId','reason'],role:'controller',allowedStates:['queued (never delivered)','paused (owner stopped)','trial (no assignee)',deliveredStopped],gitWrites:false,
    effect:'终止剩余责任并释放范围，保留全部历史，不代表通过验收'},
  insertSchedule: { required: ["taskId", "after", "reason"], role: "controller", allowedStates: ["queued"],
    after: [{ ticket: "R39-01", stage: "verified" }], effect: "替换原票调度依赖，不改冻结票面、写集或已有基线", gitWrites: false },
  releaseSchedule: { required: ["taskId", "reason"], role: "controller", allowedStates: [...stoppedStates, "assigned（已确认静默）"],
    effect: "收尾票退出调度，保留冻结证据；不标记已完成或已验收", alias: "reviseSchedule {taskId,writes:[],reason}（暂停的实施票）", gitWrites: false },
};
