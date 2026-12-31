import { existsSync } from "node:fs";
import { join } from "node:path";
import { findRecord, requireText, requireValue as need } from "./command-arguments.mjs";
import { coversPath, fileSha256, fingerprint, implementationFingerprint, overlaps, scopePaths, sharedInputBytes } from "./files.mjs";
import { registrationProblem } from "./trial-checks.mjs";
import { deliveryLookup } from "./verified-deliveries.mjs";
import { assertRedDeliveryScope, captureRedDelivery } from "./red-delivery-snapshot.mjs";
import { assertScopeGrant, needsFileRegistration } from "./scope-policy.mjs";
import { occupiesTaskScope, releasedTaskScope } from "./task-scope.mjs";
import { assertTicketContract } from "./planning-contract.mjs";
import { sharedReadBaseline } from "./read-suspension.mjs";
import { verifyPromotedInputs, verifySharedInputs } from "./shared-inputs.mjs";
import { revokeCheckRevision } from "./recovery.mjs";
import { retainWidenedCheck, validCheck } from "./check-receipts.mjs";
import { readsFor } from "./dispatch-plan.mjs";
import { implementationScopeMatches, projectImplementationBaseline, readGit } from "./quality.mjs";

const live = job => ["queued","launching","uncertain"].includes(job.state);
const working = task => ["assigned","rework"].includes(task.state) && task.assignee === task.developerId;

// Bind the controller's explicit decision to the exact bytes *before*
// dependency verification. A queued ticket has no baseline of its own yet.
export function pinQueuedTests(workflow,state,task) {
  if (task.baseline || task.state!=="queued") return;
  delete task.queuedTestPins;
  const declared=task.ownedDirty.filter(file=>task.verification?.testWrites.includes(file));
  if (!declared.length || !task.dependencies.length) return;
  const root=findRecord(state.projects,task.projectId).root;
  const git=workflow.ownershipGit(state,task);
  if (!git.indexClean || git.branch==="HEAD") return;
  const pins=declared.filter(file=>git.dirty.includes(file) && !git.tracked.has(file.toLowerCase()) &&
    !git.hasFileVersion(file) && !git.fileOwners(file).length)
    .map(file=>({file,sha256:fileSha256(root,file),head:git.head,branch:git.branch}));
  if (pins.length) task.queuedTestPins=pins;
}

// Resolve only files the controller has already authorized. Never teach the
// system that an arbitrary dirty worktree is a trusted starting point.
export function admissionHandoff(workflow,state,task,git,root) {
  if (!task.testMode || !task.scopePolicy || !git.indexClean || task.redBaseline || task.upstreamRedTaskId) return;
  const dirty = git.dirty.filter(file => task.writes.includes(file));
  if (!dirty.length) return;
  const ledger = deliveryLookup(state,task,git);
  const receipts = [];
  for (const file of dirty) {
    try {
      // A controller-confirmed, explicitly frozen file can be pinned even
      // when it lives outside dynamic modules. This never widens authority.
      const fixed = task.ticketContract?.requiredWrites?.includes(file) && task.ownedDirty?.includes(file) &&
        !overlaps([file], task.scopePolicy.deny ?? []);
      if (!fixed) assertScopeGrant(root,{...task,writes:[]},{writes:[file],
        testWrites:coversPath(task.verification.testWrites,file) ? [file] : []});
      const receipt=ledger.lookup(file);
      if (receipt) receipts.push(receipt);
    } catch (error) {
      if (error.verificationCode === "ownership-timeout") throw error;
      // Unproven files still require the existing manual ownership decision.
    }
  }
  if (!receipts.length) return;
  const ownedDirty = scopePaths([...(task.ownedDirty ?? []),...receipts.map(r=>r.file)]);
  const deliveries = captureRedDelivery(workflow.store,root,task,receipts);
  return {receipts,ownedDirty,deliveries};
}

export function bindAdmission(task,baseline,handoff,root) {
  if (!handoff) return;
  for (const receipt of handoff.receipts) sharedInputBytes(root,receipt);
  task.ownedDirty = handoff.ownedDirty;
  task.deliveryInputs = handoff.receipts;
  if (handoff.deliveries.length && baseline.admissionOwnedDirty.every(file =>
      coversPath(task.verification.testWrites,file) || handoff.deliveries.some(d=>d.file===file))) {
    task.redBaseline = {head:baseline.head,writes:[...task.writes],sources:baseline.sources,
      sourceFiles:baseline.sourceFiles,deliveries:handoff.deliveries};
  }
}
function blocker(workflow, state, target) {
  for (const peer of state.tasks) {
    if (peer.id === target.id || peer.projectId !== target.projectId || releasedTaskScope(peer)) continue;
    if (target.batchId && peer.batchId === target.batchId) {
      need(!overlaps(target.writes, [...peer.writes,...readsFor(peer)]) && !overlaps(readsFor(target),peer.writes),
        "同批候选不兼容，请主控调整分组");
    }
    if ((occupiesTaskScope(peer) || peer.state === "waiting_batch" || peer.state === "queued" && peer.retainedWrites?.length)
        && workflow.scopeConflict(state,target,peer)) return peer.id;
  }
  const job = state.checkJobs.find(j => live(j) && j.projectId === target.projectId && j.taskId !== target.id &&
    overlaps(target.writes, j.files ?? []));
  if (job) return need(job.taskId ?? job.taskIds?.[0], "新增路径正被共享检查占用，请等待检查完成再登记");
}

function targetFor(task, request) {
  return { ...task, reads:scopePaths([...task.reads,...request.reads]), writes:scopePaths([...task.writes,...request.writes]) };
}

// A batch retains its scope until its peers finish. A queued member may
// depend on the applicant's own delivery, files or developer slot.
function circularWait(workflow,state,task,peerId) {
  const open = [peerId], seen = new Set();
  while (open.length) {
    const id = open.pop();
    if (id === task.id) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    const peer = state.tasks.find(t => t.id === id);
    if (!peer || releasedTaskScope(peer) || ["accepted","trial","ready"].includes(peer.state)) continue;
    if (peer.scopeWait) open.push(peer.scopeWait.peerId);
    if (peer.batchId) open.push(...(state.validationBatches.find(b => b.id === peer.batchId)?.taskIds ?? []));
    if (peer.state === "queued") {
      if (peer.developerId === task.developerId || workflow.scopeConflict(state, peer, task)) return true;
      open.push(...peer.dependencies);
    }
  }
  return false;
}

// Wake once to recheck the request. No automatic ownership transfer on release.
export function resumeScopeRequests(workflow,state) {
  for (const task of state.tasks) {
    const wait = task.scopeWait;
    if (!wait) continue;
    if (!working(task) || task.scheduleVersion !== wait.version || releasedTaskScope(task)) {
      delete task.scopeWait;
      continue;
    }
    const peer = state.tasks.find(t => t.id === wait.peerId);
    const target = targetFor(task, wait);
    if (peer && !releasedTaskScope(peer) &&
        (occupiesTaskScope(peer) || peer.state === "waiting_batch" || peer.state === "queued" && peer.retainedWrites?.length) &&
        workflow.scopeConflict(state,target,peer)) continue;
    if (state.checkJobs.some(j => (j.taskId === wait.peerId || j.taskIds?.includes(wait.peerId)) &&
        live(j) && overlaps(target.writes, j.files ?? []))) continue;
    delete task.scopeWait;
    workflow.notice(state,task.developerId,"scope-available:"+task.id+":"+wait.at,
      "文件占用已变化。用新 operationId 重新提交 registerScope，获准前不能写入。",task.id);
  }
}

function verifyInitialFiles(root,task) {
  need(!registrationProblem(root,task),
    "登记范围前须保持原取红实现和测试，先保留已有工作并沿原票核对基线");
}

// Only an additive, policy-checked registration can enter this path. Keep the
// original source tree as the red reference, even if green work is in progress.
function extendRegisteredScope(workflow,state,role,task,target,git,root,grant,receipts,initial) {
  const {addedWrites:writes,addedTestWrites:tests,reason,at} = grant;
  const basis = task.redBaseline ?? task.baseline;
  need(!task.redBaselinePending && implementationScopeMatches(task,basis),
    "原取红基线待核对，请主控先处理");
  const testWrites = scopePaths([...task.verification.testWrites,...tests]);
  need(testWrites.length, "请登记本票真实 testWrites");
  target.verification = {...task.verification,testWrites};
  if (task.ticketContract) target.ticketContract = {...task.ticketContract,
    requiredTestWrites:scopePaths([...(task.ticketContract.requiredTestWrites ?? []),...tests])};
  if (!initial && tests.length) {
    target.regressionWrites = scopePaths([...(task.regressionWrites ?? []),...tests]);
    target.verification.checks = task.verification.checks.map(check => check.stage === "full" ?
      {...check,inputs:scopePaths([...check.inputs,...tests])} : check);
  }
  assertTicketContract(target);
  const inherited = receipts.filter(r => writes.includes(r.file));
  const pins = receipts.filter(r => !writes.includes(r.file));
  if (inherited.length) {
    target.deliveryInputs = [...(task.deliveryInputs ?? []),...inherited];
    target.ownedDirty = scopePaths([...(task.ownedDirty ?? []),...inherited.map(r=>r.file)]);
  }
  if (pins.length) target.sharedInputs = [...(task.sharedInputs ?? []).filter(old =>
    !pins.some(pin => pin.file === old.file)),...pins];
  const base = sharedReadBaseline(root,task.baseline,pins);
  base.other = base.other.filter(([file]) => !coversPath(writes,file));
  base.admissionWrites ??= [...task.writes];
  base.widenedWrites = scopePaths([...(base.widenedWrites ?? []),...writes]);
  target.baseline = base;
  workflow.verifyScope(state,target,role,false,git);
  if (initial) {
    verifyInitialFiles(root,task);
    const initialTests = Object.create(null);
    base.tests = fingerprint(root,testWrites,[],undefined,{eol:"raw",fileDigests:initialTests});
    base.initialTests = initialTests;
  }
  const deliveries = captureRedDelivery(workflow.store,root,target,inherited);
  need(!basis.replay || !deliveries.length,"重放取红须先核对交付来源");
  const snapshot = {...basis,...(deliveries.length && {deliveries})};
  if (initial && !task.redBaseline && !deliveries.length) {
    Object.assign(base,implementationFingerprint(root,target));
  } else {
    const projected = implementationScopeMatches(target,basis)
      ? {...(task.redBaseline ?? {head:basis.sourcesHead ?? basis.head,sources:basis.sources,sourceFiles:basis.sourceFiles}),
        writes:[...target.writes],...(deliveries.length && {deliveries})}
      : projectImplementationBaseline(root,{...task,verification:target.verification},target.writes,snapshot,
          inherited.map(r=>r.file));
    if (initial && projected?.isolated && !projected.deliveries?.length) {
      projected.registrationSources=implementationFingerprint(root,target).sources;
    }
    need(projected && (!initial || (projected.registrationSources ?? projected.sources) === implementationFingerprint(root,target).sources),
      "无法按原取红提交核对新增文件，请主控核对基线");
    target.redBaseline = projected;
    if (projected.deliveries?.length) assertRedDeliveryScope(target);
    Object.assign(base,{sources:projected.sources,sourceFiles:projected.sourceFiles,sourcesHead:projected.head});
  }
  for (const receipt of receipts) sharedInputBytes(root,receipt);
  const invalidatedChecks = [], retainedChecks = [];
  if (!initial) {
    const previous = {reads:task.reads,writes:task.writes,ownedDirty:task.ownedDirty,baseline:task.baseline,
      redBaseline:task.redBaseline,verification:task.verification,ticketContract:task.ticketContract,
      regressionWrites:task.regressionWrites,deliveryInputs:task.deliveryInputs,scheduleVersion:task.scheduleVersion};
    for (const job of state.checkJobs) {
      if (job.taskId !== task.id || job.state !== "passed" || job.invalidated) continue;
      const check = target.verification.checks.find(item=>item.id===job.check.id);
      if (!check) continue;
      const entry = {checkId:check.id,jobId:job.id};
      if (validCheck(state,target,check,job.id) || !tests.length && !inherited.length &&
          retainWidenedCheck(state,task,target,check,job,git,writes)) retainedChecks.push(entry);
      else {
        job.invalidated = true;
        job.invalidatedBy = "scope-overlap";
        job.invalidationReason = "新增文件改变检查输入或原回执无法复用";
        invalidatedChecks.push({...entry,reason:job.invalidationReason,invalidatedBy:job.invalidatedBy});
      }
    }
    const red = target.verification.checks.filter(c=>c.stage==="red");
    const rerun = red.filter(c=>!retainedChecks.some(entry=>entry.checkId===c.id));
    if (rerun.length && target.redBaseline.sources !== implementationFingerprint(root,target).sources) {
      if (rerun.length === red.length) target.redBaseline.isolated = true;
      else target.redBaseline.isolatedChecks = [...new Set([...(target.redBaseline.isolatedChecks ?? []),
        ...rerun.map(check=>check.id)])];
    }
    target.scheduleVersion = (task.scheduleVersion ?? 0)+1;
    const revoked = revokeCheckRevision(target,"registerScope",at);
    target.scheduleHistory = [...(task.scheduleHistory ?? []),{previous,reason,at,by:grant.by,automatic:true,
      ...(revoked && {revokedApproval:{...target.checkRevisionApproval}})}];
    target.retainedWrites = git.dirty.filter(file=>coversPath(target.writes,file));
  }
  Object.assign(task,target);
  delete task.scopePending;
  (task.scopeGrants ??= []).push(grant);
  return {result:{state:"applied",taskId:task.id,...grant,
    ...(initial ? {nextAction:{command:"registerChecks",args:{taskId:task.id}}} :
      {scheduleVersion:task.scheduleVersion,invalidatedChecks,retainedChecks,rerunRed:task.verification.checks.filter(c=>c.stage==="red" &&
        !retainedChecks.some(entry=>entry.checkId===c.id)).map(c=>c.id)})}};
}

export function prepareScopeGrant(workflow,state,role,args,{preview=false,approval}={}) {
  const task = findRecord(state.tasks,args.taskId);
  need(role?.kind === "developer" && task.projectId === role.projectId && role.id === task.developerId &&
    working(task) && task.baseline && !task.candidate && !releasedTaskScope(task), "仅已准入的责任开发可登记范围");
  need(Object.keys(args).every(k => ["taskId","writes","reads","testWrites","regressionWrites","reason"].includes(k)), "范围登记只允许新增具体路径和说明");
  const reason = requireText(args.reason,"申请依据");
  const root = findRecord(state.projects,task.projectId).root;
  const initial = task.developerChecksPending;
  const regressions = scopePaths(args.regressionWrites ?? []);
  // Before registration a regression file is a regular test write. It
  // must still exist, be in policy and pass all ownership checks.
  // Repeated declarations from a complete ticket confer no new rights. Do
  // not reclassify an existing implementation as a test, even on retry.
  const testWrites = scopePaths([...scopePaths(args.testWrites ?? []),...regressions])
    .filter(file=>!task.verification?.testWrites?.includes(file));
  const writes = scopePaths([...scopePaths(args.writes ?? []), ...testWrites])
    .filter(file=>!task.writes.includes(file));
  const reads = scopePaths(args.reads ?? []).filter(file=>!task.reads.includes(file) && !task.writes.includes(file));
  need(writes.length + reads.length <= 100, "一次最多登记 100 个具体文件");
  assertScopeGrant(root,task,{reads,writes,testWrites});
  if (!writes.length && !reads.length) {
    need(initial && !approval && !preview && !needsFileRegistration(task) && !task.scopeWait,
      "没有新增路径，缺少测试时请提供实际新增的 testWrites");
    delete task.scopePending;
    return {result:{state:"applied",taskId:task.id,unchanged:true,addedReads:[],addedWrites:[],addedTestWrites:[],
      nextAction:{command:"registerChecks",args:{taskId:task.id}}}};
  }
  need(!overlaps(task.writes,writes) && !overlaps([...task.writes,...writes],reads), "只传新增文件，已占用路径无需重复申请");
  need(initial || (writes.length && !reads.length && !args.testWrites?.length),
    "冻结检查后仅允许新增实现文件或用 regressionWrites 追加已有回归测试，其他调整交主控");
  need(!initial || task.verification.testWrites.length || testWrites.length,"请登记本票真实 testWrites");
  need(!task.redBaselinePending && implementationScopeMatches(task,task.redBaseline ?? task.baseline),
    "原取红基线待核对，请主控先处理");
  for (const file of regressions) need(existsSync(join(root,file)), "冻结后仅可追加已有回归测试：" + file);
  need(!state.checkJobs.some(j => (j.taskId === task.id || j.taskIds?.includes(task.id)) && live(j)) &&
    role.jobs === 0, "请先收口在途检查与宿主作业");
  const target = targetFor(task,{writes,reads});
  const peerId = blocker(workflow,state,target);
  if (peerId) {
    need(!circularWait(workflow,state,task,peerId), "会形成相互等待，请先停写并交主控协调");
    if (preview || approval) return {result:{state:"waiting",peerId,taskId:task.id}};
    task.scopeWait = {peerId, at:Date.now(), version:task.scheduleVersion, reads, writes, testWrites};
    return {result:{state:"waiting",peerId,taskId:task.id,message:"等待文件占用释放，收到通知后用新操作编号重新登记；不能提前写入。"}};
  }
  const git = workflow.ownershipGit(state,target);
  need(git.indexClean && git.branch === task.baseline.branch && git.head === task.baseline.head,
    "分支、提交或暂存状态变化，请先核对基线");
  // Turning a read into a write cannot silently discard a stale active pin.
  verifySharedInputs(root,task);
  const ledger = deliveryLookup(state,task,git);
  const receipts = [];
  for (const file of [...writes,...reads]) if (overlaps([file],git.dirty)) {
    const receipt = ledger.lookup(file);
    if (!receipt) throw Object.assign(Error("新增范围包含已有改动，请主控核对归属：" + file), {scopeOwnership:true});
    receipts.push(receipt);
  }
  verifyPromotedInputs(task,receipts);
  for (const file of [...writes,...reads]) if (!git.tracked.has(file.toLowerCase())) {
    need(!existsSync(join(root,file)) || receipts.some(r=>r.file===file), "未跟踪文件需要确认归属");
    try {
      readGit(root,["check-ignore","-q","--",file]);
    } catch (error) {
      if (error.status === 1) continue;
      throw error;
    }
    throw Error("忽略路径不能自动登记");
  }
  const grant = {at:Date.now(),by:role.id,automatic:true,reason,addedWrites:writes,addedReads:reads,addedTestWrites:testWrites};
  if (approval) Object.assign(grant,{by:approval.by,questionId:approval.questionId,developerId:role.id});
  if (receipts.length) grant.deliveries = receipts;
  if (!initial && regressions.length) grant.regressionWrites = regressions;
  if (!initial) {
    need(writes.every(file => git.tracked.has(file.toLowerCase()) || receipts.some(r=>r.file===file)), "冻结检查后追加新建文件须交主控");
  }
  if (preview) {
    if (initial) verifyInitialFiles(root,task);
    return {result:{state:"eligible",taskId:task.id,addedWrites:writes,addedReads:reads,
      verifiedFiles:receipts.map(r=>r.file)}};
  }
  // A successful alternative supersedes the earlier request. Do not copy
  // its old wait back when the target is assigned to this ticket.
  delete target.scopeWait;
  delete task.scopeWait;
  if (!initial && !approval && !task.redBaseline?.deliveries?.length && !receipts.length && !regressions.length)
    return {grant,args:{taskId:task.id,writes:target.writes,reason}};
  return extendRegisteredScope(workflow,state,role,task,target,git,root,grant,receipts,initial);
}
