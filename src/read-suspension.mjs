import { findRecord as find, requireText } from "./command-arguments.mjs";
import { checkPaths, invalidateCheckReceipts } from "./check-receipts.mjs";
import { prepareDependencyEdit, readsFor } from "./dispatch-plan.mjs";
import { coversPath, fingerprint, fingerprintEntries, overlaps, sharedInputBytes } from "./files.mjs";
import { ownerStatus } from "./owner-status.mjs";
import { verify } from "./quality.mjs";
import { assertScopeEntries } from "./scope-policy.mjs";
import { sharedReadHandoff } from "./shared-inputs.mjs";
import { releasedTaskScope } from "./task-scope.mjs";

export const readSuspensionGuide =
  "\n同轮测试票因补票写入原票读集而互相等待时，先请开发停写并 yieldForSchedule。原票 paused、补票 queued 时，主控核对实际依赖，执行 suspendReads {taskId:原票ID,forTaskId:补票ID,reason}。" +
  "仅该补票能写冲突的具体读文件，原票仍保留全部读写集、检查和资源。补票经验证进入 trial 或 accepted 后，按交付回执核对新输入，原票自动重新排队，开发重跑受影响检查。" +
  "用 diagnoseTask 查看等待原因。修正交接问题后以 retry:true 重试。补票尚未开工或已退出时可用 cancel:true 撤销，原票保持暂停。\n";

const need = (ok, message) => verify(ok, "contract-invalid", message);
const done = task => ["trial", "accepted"].includes(task.state);
const mayCancel = task => releasedTaskScope(task) || done(task) || task.state === "queued" && !task.admittedAt;
const eligible = (reader, writer) => reader.testMode === true && writer.testMode === true &&
  reader.projectId === writer.projectId && reader.requirementId === writer.requirementId &&
  reader.state === "paused" && !reader.pausedFrom && reader.baseline && !reader.candidate && reader.verification &&
  !releasedTaskScope(reader) && writer.state === "queued" && !writer.admittedAt && !writer.candidate &&
  writer.verification && !releasedTaskScope(writer) && !reader.readSuspension;

function conflictFiles(reader, writer) {
  if (overlaps(reader.writes, [...writer.writes, ...readsFor(writer)]) ||
    reader.resources.some(item => writer.resources.includes(item))) return [];
  const reads = readsFor(reader);
  return writer.writes.filter(file => coversPath(reads, file));
}

// Model the temporary wait as an edge for cycle and batch validation only.
// Never edit the controller's declared dependencies or their evidence gates.
function assertWaitOrder(state, reader, writer) {
  const tasks = state.tasks.map(task => task.readSuspension ?
    { ...task, dependencies: [...new Set([...task.dependencies, task.readSuspension.forTaskId])] } : task);
  const after = [...new Set([...reader.dependencies, writer.id])].map(taskId => ({ taskId }));
  prepareDependencyEdit({ ...state, tasks }, reader, after);
}

export function readSuspensionRemedy(state, reader, writer) {
  if (!eligible(reader, writer) || !writer.id || !state.tasks.some(task => task.id === writer.id)) return;
  const inspect = { command: "diagnoseTask", args: { taskId: reader.id } };
  if (!conflictFiles(reader, writer).length) return inspect;
  try { assertWaitOrder(state, reader, writer); } catch { return inspect; }
  return { command: "suspendReads", args: { taskId: reader.id, forTaskId: writer.id,
    reason: "已核对补票须先行，仅向该补票临时让出冲突读文件" }, ownerRole: "controller" };
}

export function suspendedRead(reader, writer, file) {
  const wait = reader.readSuspension;
  return wait && reader.state === "paused" && wait.forTaskId === writer.id && reader.testMode === true && writer.testMode === true &&
    reader.requirementId === writer.requirementId && wait.paths.includes(file);
}

function pendingChecks(state, reader, writer, files) {
  return state.checkJobs.some(job => ["queued", "launching", "uncertain"].includes(job.state) &&
    ([reader, writer].some(task => task.id === job.taskId || job.taskIds?.includes(task.id)) ||
      job.projectId === reader.projectId && overlaps(files, job.files ?? [])));
}

export function suspendReads(workflow, state, role, args) {
  const reader = find(state.tasks, args.taskId), writer = find(state.tasks, args.forTaskId);
  const reason = requireText(args.reason, "临时让出读取的依据");
  need(role?.kind === "controller" && role.projectId === reader.projectId &&
    reader.projectId === writer.projectId && reader.requirementId === writer.requirementId &&
    reader.testMode === true && writer.testMode === true && find(state.requirements, reader.requirementId).testMode === true,
    "仅本项目主控能在同一测试模式需求内临时让出读文件");
  need(Object.keys(args).every(key => ["taskId", "forTaskId", "reason", "retry", "cancel"].includes(key)) &&
    [args.retry, args.cancel].every(value => value === undefined || typeof value === "boolean") &&
    !(args.retry && args.cancel), "只可指定原票、补票、依据及可选 retry 或 cancel");
  const wait = reader.readSuspension;
  if (args.retry || args.cancel) {
    need(wait?.forTaskId === writer.id, "该原票没有向指定补票让出读取");
    if (args.cancel) {
      need(mayCancel(writer) && !pendingChecks(state, reader, writer, wait.paths),
        "请先收口补票的在途责任与检查，再撤销临时让出");
      (reader.scheduleHistory ??= []).push({ by: role.id, reason, at: Date.now(), cancelledReadSuspension: wait });
      delete reader.readSuspension;
      return { state: "cancelled", taskId: reader.id, taskState: reader.state };
    }
    need(done(writer) && wait.error, "补票交付后若核对失败才需要重试");
    delete wait.error;
    return { state: "retrying", taskId: reader.id };
  }
  need(eligible(reader, writer), "原票须为未交付候选的 paused 实施票，补票须为未开工的 queued 实施票");
  assertWaitOrder(state, reader, writer);
  const paths = conflictFiles(reader, writer);
  need(paths.length, "只能让出补票需要写入的具体读路径，不能让出写集、目录或共享资源");
  const root = find(state.projects, reader.projectId).root;
  assertScopeEntries(root, { deny: [] }, paths, reader.sources);
  need(!pendingChecks(state, reader, writer, paths), "先收口涉及两票的在途检查");
  for (const ownerId of new Set([reader.developerId, writer.developerId])) {
    const status = ownerStatus(state, reader, Date.now(), ownerId);
    need(status.silent, "须确认成员停写且无宿主作业：" + status.blockers.map(item => item.detail).join("、"));
  }
  workflow.verifyScope(state, reader);
  const before = paths.map(file => fingerprint(root, [file], [], undefined, { eol: "raw" }));
  reader.readSuspension = { forTaskId: writer.id, paths, before, by: role.id, at: Date.now(), reason };
  return { state: "suspended", taskId: reader.id, forTaskId: writer.id, paths };
}

export function suspensionDiagnosis(state, task) {
  const { forTaskId, paths, error } = task.readSuspension;
  const writer = find(state.tasks, forTaskId);
  const change = option => ({ command: "suspendReads", args: { taskId: task.id, forTaskId, [option]: true },
    ownerRole: "controller", requiredParameters: ["reason"] });
  const nextAction = releasedTaskScope(writer) ? change("cancel") : error && done(writer) ? change("retry") :
    { command: "diagnoseTask", args: { taskId: writer.id } };
  return { taskId: task.id, state: task.state, classification: "reads-suspended", forTaskId, paths, nextAction,
    reason: error ?? (releasedTaskScope(writer) ? "补票已释放，请撤销临时让出并核对原票" :
      "等补票 " + (writer.ticketKey ?? writer.id) + " 交付和成员空闲后重新准入"),
    ...(mayCancel(writer) && { cancelAction: change("cancel") }) };
}

// A protected read must match the outside-scope baseline as well as the
// raw pin. Derive its new fingerprint only from receipt-verified bytes.
export function sharedReadBaseline(root, baseline, inputs) {
  const other = new Map(baseline.other);
  for (const input of inputs) other.set(input.file, fingerprintEntries([input.file], [], undefined,
    { eol: baseline.fingerprintEol, rawPaths: [] }, () => sharedInputBytes(root, input)));
  const updated = { ...baseline, other: [...other] };
  // An earlier manual ownership decision uses the raw fingerprint. It must
  // not override a newly verified version of that exact read.
  for (const field of ["confirmedForeignDirty", "confirmedForeignOwners"]) {
    if (!baseline[field] || !inputs.length) continue;
    updated[field] = {...baseline[field]};
    for (const {file} of inputs) delete updated[field][file];
  }
  return updated;
}

export function resumeSuspendedReads(workflow, state, reader, lead, now) {
  const wait = reader.readSuspension, writer = find(state.tasks, wait.forTaskId);
  if (!releasedTaskScope(writer)) assertWaitOrder(state, reader, writer);
  if (wait.error || !lead || !done(writer) || releasedTaskScope(writer) ||
      pendingChecks(state, reader, writer, wait.paths) || !ownerStatus(state, reader, now).silent) return;
  try {
    need(reader.state === "paused" && !reader.candidate && writer.candidate &&
      workflow.dependencyProof(state, reader, writer, now), "补票没有可核实的交付凭证");
    const root = find(state.projects, reader.projectId).root;
    const { paths, before } = wait;
    assertScopeEntries(root, { deny: [] }, paths, reader.sources);
    const changed = paths.filter((file, index) => fingerprint(root, [file], [], undefined, { eol: "raw" }) !== before[index]);
    const { conflict, inputs = [] } = sharedReadHandoff(state, { ...reader, reads: paths, verification: undefined },
      root, () => workflow.ownershipGit(state, reader));
    need(!conflict, conflict?.message);
    const latest = inputs.filter(input => input.taskId === writer.id && paths.includes(input.file));
    need(changed.every(file => latest.some(input => input.file === file)),
      "变化的读文件未获得该补票的有效交付凭证，请核对实际来源");
    const sharedInputs = [...(reader.sharedInputs ?? []).filter(old => !latest.some(input => input.file === old.file)), ...latest];
    const resumed = { ...reader, sharedInputs, retainedWrites: [...reader.writes],
      baseline: sharedReadBaseline(root, reader.baseline, latest) };
    delete resumed.readSuspension;
    const affected = reader.verification.checks.filter(check => overlaps(changed,
      [...(check.stage === "red" ? check.inputs : checkPaths(reader, check)), ...(check.requiredArtifacts ?? [])]));
    workflow.resumeSilentTask(state, resumed, lead, "补票已交付，核对输入后恢复原责任：" + wait.reason);
    const invalidatedChecks = invalidateCheckReceipts(state, resumed, affected.map(check => check.id),
      "补票改变了检查输入：" + changed.join("、"), "read-drift");
    Object.assign(resumed.scheduleHistory.at(-1), { readSuspension: wait, changed, inputs: latest, invalidatedChecks });
    state.tasks[state.tasks.indexOf(reader)] = resumed;
  } catch (error) {
    wait.error = error.message;
    workflow.notice(state, lead.id, "read-suspension:" + reader.id + ":" + wait.at,
      "补票交接受阻，原票保持暂停。用 diagnoseTask 核对：" + wait.error, reader.id);
  }
}
