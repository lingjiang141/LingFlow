import { createHash } from "node:crypto";
import { coversPath, fingerprint, overlaps, scopePaths } from "./files.mjs";
import { implementationSnapshotAtCommit } from "./quality.mjs";
import { assertScopeGrant, needsFileRegistration, verifyRegisteredFiles } from "./scope-policy.mjs";
import { registrationChanges, browserDeclarations } from "./trial-checks.mjs";
import { occupiesTaskScope, releasedTaskScope } from "./task-scope.mjs";

// This is a proposal, never evidence of who wrote a file. Keep the ordinary
// manual path for inherited bytes, drift, other owners and incomplete scans.
export function registrationReview(workflow, state, task, root, git, outside, observed) {
  const base = task.baseline;
  if (!task.testMode || !task.scopePolicy || !task.developerChecksPending || !base ||
      !["assigned","rework","paused"].includes(task.state) || task.assignee !== task.developerId ||
      task.pausedFrom || task.candidate || task.scopeConflict || task.scopeWait || needsFileRegistration(task) ||
      task.readSuspension || task.redBaselinePending || task.ownedDirtyProposal?.state === "pending" ||
      task.redBaseline?.replay || task.redBaseline?.deliveries?.length || task.deliveryInputs?.length ||
      outside?.moreOutsideFiles || !git.indexClean || base.head !== git.head || base.branch !== git.branch ||
      git.branch === "HEAD" || state.roles.find(r => r.id === task.developerId)?.jobs !== 0 ||
      state.checkJobs.some(j => (j.taskId===task.id || j.taskIds?.includes(task.id)) &&
        ["queued","launching","uncertain"].includes(j.state))) return;
  // A strict foreign-file confirmation is not an expansion. An older window
  // can explicitly ask to adopt those exact, still-unowned bytes when yielding.
  const request = task.registrationRequest;
  const previouslyConfirmed = request && request.revision===task.revision && request.scheduleVersion===(task.scheduleVersion ?? 0)
    ? request.writes : [];
  const addedWrites = scopePaths([...(outside?.outsideFiles ?? []),...previouslyConfirmed]);
  const changes = observed ?? registrationChanges(root,task);
  // Preserve the existing lighter remedies for a single issue.
  if (!addedWrites.length && !(changes.implementationChanged && changes.changedTests.length)) return;
  const writes = scopePaths([...task.writes,...addedWrites]);
  const previous = new Map(base.other);
  if (addedWrites.some(file => !git.tracked.has(file.toLowerCase()) || previous.has(file) && !previouslyConfirmed.includes(file) ||
      !git.dirty.includes(file) || overlaps([file],git.protectedInputs ?? git.protectedPaths) ||
      overlaps([file],[...task.reads,...(task.contextReads ?? [])]))) return;
  const target = {...task,writes};
  // The outside scan intentionally excludes dirty peer files. Do not offer
  // a partial adoption if such a file falls inside this module.
  const dirtyModule = git.dirty.filter(file=>coversPath(task.scopePolicy.allow,file) &&
    !coversPath(task.writes,file) && !previous.has(file));
  for (const peer of state.tasks) {
    if (peer.id === task.id || peer.projectId !== task.projectId || releasedTaskScope(peer) || peer.state === "accepted") continue;
    if (overlaps(dirtyModule,peer.writes) || overlaps(addedWrites,[...peer.writes,...peer.reads]) ||
        occupiesTaskScope(peer) && workflow.scopeConflict(state,target,peer)) return;
  }
  try {
    assertScopeGrant(root,task,{writes:addedWrites});
    verifyRegisteredFiles(root,task);
  } catch { return; }
  const original = implementationSnapshotAtCommit(root,task,git.head);
  if (!original || original.sources !== (task.redBaseline ?? base).sources ||
      addedWrites.length && !implementationSnapshotAtCommit(root,target,git.head)) return;
  const files = Object.create(null);
  const bytes = fingerprint(root,writes,[],undefined,{eol:"raw",fileDigests:files});
  if (Object.values(files).includes("directory") || addedWrites.some(file => !files[file])) return;
  if (previouslyConfirmed.length) {
    const versions = state.projects.find(p=>p.id===task.projectId)?.foreignFileVersions;
    for (const file of previouslyConfirmed) {
      const record = versions?.[file];
      if (record?.taskId !== null || record.head !== git.head || record.branch !== git.branch ||
          record.sha256 !== files[file] || !previous.has(file) || overlaps(task.writes,[file]) ||
          base.confirmedForeignDirty?.[file] !== fingerprint(root,[file],[],undefined,{eol:"raw"})) return;
    }
  }
  const ownedDirty = scopePaths([...task.ownedDirty,...git.dirty.filter(f => coversPath(writes,f))]);
  const review = {addedWrites,ownedDirty,...changes,redBaselineHead:git.head,files,
    ...(previouslyConfirmed.length && {previouslyConfirmed}),
    browserE2ERequired:browserDeclarations(root,task)};
  const digest = createHash("sha256").update(JSON.stringify([task.id,task.revision,task.scheduleVersion ?? 0,
    base.branch,base.sources,base.tests,writes,review,bytes])).digest("hex");
  const reason = "首次登记前发现" + [addedWrites.length && "待确认新增写入 "+addedWrites.join("、"),
    changes.implementationChanged && "实现已变化", changes.changedTests.length && "既有测试须核对 "+changes.changedTests.join("、")]
    .filter(Boolean).join("，") + "。保留现场，由主控一次核对归属、原断言和取红提交。" +
    (review.browserE2ERequired.length ? "登记检查时补齐 browserE2E 具名用例。" : "");
  const paused = task.state === "paused";
  const nextAction = paused ? {command:"reviseSchedule",ownerRole:"controller",
    args:{taskId:task.id,recoverRegistration:digest},requiredParameters:["reason"]} :
    {command:"yieldForSchedule",ownerRole:"developer",args:{taskId:task.id,reason}};
  return {reason,nextAction,registrationReview:review,developerChecksPending:true};
}

export function recoverySchedule(task, args, diagnosis) {
  const review = diagnosis.registrationReview;
  if (!review || task.state !== "paused" || !args.recoverRegistration ||
      diagnosis.nextAction?.args?.recoverRegistration !== args.recoverRegistration ||
      !Object.keys(args).every(key=>["taskId","recoverRegistration","reason"].includes(key))) {
    throw Object.assign(Error("恢复确认已失效或参数不符，请停写后重新 diagnoseTask 核对文件和基线。"),
      {verificationCode:"contract-invalid",nextAction:{command:"diagnoseTask",args:{taskId:task.id}}});
  }
  return {taskId:task.id,reason:args.reason,writes:scopePaths([...task.writes,...review.addedWrites]),
    ownedDirty:review.ownedDirty,refreshBaseline:true,expectedHead:review.redBaselineHead,redBaselineHead:review.redBaselineHead};
}
