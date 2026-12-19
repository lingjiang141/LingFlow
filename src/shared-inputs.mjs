import { createHash } from "node:crypto";
import { assertRoundDeliveryProof } from "./check-receipts.mjs";
import { currentSharedInputs, readsFor } from "./dispatch-plan.mjs";
import { coversPath, overlaps, sharedInputBytes } from "./files.mjs";
import { readGit, summarizePaths, verify } from "./quality.mjs";
import { releasedTaskScope } from "./task-scope.mjs";
import { deliveryLookup } from "./verified-deliveries.mjs";

function conflict(peer, paths, reason, nextAction = { command: "diagnoseTask", args: { taskId: peer.id } }) {
  return { kind: "read/write", sharedInput: true, taskId: peer.id, ticketKey: peer.ticketKey, peerState: peer.state,
    paths, nextAction, message: `${peer.ticketKey ?? peer.id} 的共享输入 ${summarizePaths(paths)}：${reason}` };
}

// Only outstanding deliveries can supply an uncommitted input. Ignore versions already
// superseded in Git, even when an old ticket still lists the path in its write set.
export function sharedReadHandoff(state, task, root, getGit) {
  const reads = readsFor(task).filter(file => !coversPath(task.writes, file));
  if (!reads.length) return {};
  const writers = state.tasks.filter(peer => peer.projectId === task.projectId && peer.id !== task.id &&
    peer.candidate && ["ready", "trial", "accepted"].includes(peer.state) &&
    !releasedTaskScope(peer) && overlaps(peer.writes, reads))
    .map(peer => ({ peer, report: peer.reports?.findLast(row => row.candidate === peer.candidate && row.revision === peer.revision) }))
    .sort((a, b) => (b.report?.at ?? 0) - (a.report?.at ?? 0));
  if (!writers.length) return {};
  const git = getGit();
  const status = new Map(git.shortStatus.map(row => [row.file, row.status]));
  const dirtyReads = git.dirty.filter(file => coversPath(reads, file) && !coversPath(task.writes, file));
  const inputs = new Map();
  const unproven = new Map();
  const committedByBase = new Map([[git.head, new Set()]]);
  for (const { peer, report } of writers) {
    const confirmed = peer.confirmedCommit;
    const settled = confirmed && (confirmed.reportId ? confirmed.reportId === report?.id : confirmed.at >= report?.at)
      ? confirmed.paths ?? [] : [];
    if (peer.requirementId === task.requirementId) {
      for (const file of dirtyReads) if (!unproven.has(file) && coversPath(peer.writes, file)) unproven.set(file, peer);
    }
    const files = report?.manifest?.files?.filter(({ file }) =>
      coversPath(reads, file) && !coversPath(task.writes, file) && coversPath(peer.writes, file) &&
      !coversPath(settled, file) && (status.has(file) || peer.requirementId === task.requirementId)) ?? [];
    if (!files.length) continue;
    const paths = files.map(item => item.file);
    const head = report.manifest.head;
    if (!peer.baseline?.branch || peer.baseline.branch !== git.branch || git.branch === "HEAD" || !/^[a-f0-9]{40,64}$/.test(head)) {
      if (peer.requirementId !== task.requirementId) continue;
      return { conflict: conflict(peer, paths, "无法核实交付分支与基线") };
    }
    if (!committedByBase.has(head)) {
      try { readGit(root, ["merge-base", "--is-ancestor", head, git.head]); }
      catch (error) {
        if (error.status !== 1 && error.status !== 128) throw error;
        if (peer.requirementId !== task.requirementId) continue;
        return { conflict: conflict(peer, paths, "当前 HEAD 未承接交付基线") };
      }
      committedByBase.set(head, new Set(readGit(root, ["diff", "--name-only", "--no-renames", "-z", head, git.head, "--"]).split("\0")));
    }
    let proofChecked = false;
    for (const row of files) {
      const { file } = row;
      if (committedByBase.get(head).has(file)) continue;
      // Older manifests may lack a raw digest. Absence itself has an exact path-bound fingerprint.
      const missing = createHash("sha256").update(file + "\0missing\0").digest("hex");
      const sha256 = row.fingerprint === missing ? null : row.sha256;
      const newer = inputs.get(file);
      if (newer) {
        if (newer.at > report.at && (newer.receipt.sha256 !== sha256 || task.testMode)) continue;
        return { conflict: conflict(peer, [file], "与票 " + newer.receipt.taskId + " 存在多个未入库交付记录，请核对来源票") };
      }
      const receipt = { file, sha256, taskId: peer.id, reportId: report.id };
      if (!status.has(file) && sha256 === undefined) continue;
      try { sharedInputBytes(root, receipt); }
      catch (error) { return { conflict: conflict(peer, [file], sha256 === undefined ? "交付清单缺少原始字节凭证" : error.message) }; }
      if (!status.has(file)) continue;
      if (![" ", "?"].includes(status.get(file)[0])) return { conflict: conflict(peer, [file], "暂存区涉及共享输入，请核对归属") };
      if (peer.state === "ready") return { conflict: conflict(peer, [file], "等待主控核对前票并 summarize，随后自动准入",
        { command: "summarize", args: { taskId: peer.id }, requiredParameters: ["instructions", "decision"] }) };
      if (!proofChecked) {
        if (peer.controllerEvidence?.candidate !== peer.candidate)
          return { conflict: conflict(peer, paths, "缺少主控对当前候选的核对记录") };
        try { assertRoundDeliveryProof(state, peer); }
        catch (error) { return { conflict: conflict(peer, paths, error.message) }; }
        proofChecked = true;
      }
      inputs.set(file, { receipt, at: report.at });
    }
  }
  for (const [file, peer] of unproven) {
    if (!inputs.has(file)) return { conflict: conflict(peer, [file], "当前工作树改动没有对应的未入库交付凭证，请核对归属") };
  }
  return { inputs: [...inputs.values()].map(entry => entry.receipt) };
}

export function verifySharedInputs(root, task) {
  for (const input of currentSharedInputs(task)) sharedInputBytes(root, input);
}

// The same bytes can occur in more than one report. A pinned read can
// become a write only against the exact handoff that supplied that read.
export function verifyPromotedInputs(task, receipts) {
  for (const input of currentSharedInputs(task)) {
    const receipt = receipts.find(pin => pin.file === input.file);
    if (receipt) verify(receipt.taskId === input.taskId && receipt.reportId === input.reportId &&
      receipt.sha256 === input.sha256, "contract-invalid", "新增写入与原共享输入的交付记录不一致：" + input.file);
  }
}

// A read edit can add reviewed deliveries, never refresh a pinned digest from the worktree.
export function supplementalSharedInputs(state, task, target, root, git) {
  const ignored = (git.declaredGitIgnored ?? []).filter(file =>
    coversPath(target.reads, file) && !coversPath(task.reads, file) && !coversPath(target.writes, file));
  verify(!ignored.length, "contract-invalid",
    "protected-input：新增 reads 包含 Git 忽略的未跟踪文件 " + summarizePaths(ignored) +
    "。构建产物请在冻结配方中声明 preSteps.outputs 和 requiredArtifacts，只把真实源码与配置列入 reads 和 inputs。");
  // A previously removed read may be restored against a newer reviewed
  // delivery. A still-active pin always keeps its exact original identity.
  const active = new Set(currentSharedInputs(task).map(input => input.file));
  const restoring = task.testMode ? currentSharedInputs(target).filter(input => !active.has(input.file)) : [];
  if (restoring.length) {
    const history = deliveryLookup(state,task,git);
    for (const input of restoring) {
      const latest = history.lookup(input.file);
      if (!latest || latest.reportId === input.reportId) sharedInputBytes(root,input);
      else {
        const previous = state.tasks.find(t => t.id === input.taskId && t.projectId === task.projectId);
        const next = state.tasks.find(t => t.id === latest.taskId);
        verify(previous && history.proof(previous).report.id === input.reportId &&
          history.proof(next).report.at > history.proof(previous).report.at,
          "contract-invalid", "恢复读取缺少可信的后继交付：" + input.file);
      }
    }
    verifySharedInputs(root,{...target,sharedInputs:target.sharedInputs.filter(pin => active.has(pin.file))});
  } else verifySharedInputs(root, target);
  // Only the controller's explicit reads are being edited. Independent check inputs are already frozen.
  const { conflict, inputs = [] } = sharedReadHandoff(state, { ...target, verification: undefined }, root, () => git);
  verify(!conflict, "contract-invalid", conflict?.message);
  const pinned = new Set((task.sharedInputs ?? []).map(input => input.file));
  return inputs.filter(input => !pinned.has(input.file) ||
    restoring.some(old => old.file === input.file && old.reportId !== input.reportId));
}

// A sibling in the same manifest is a clue, not authorization to read its current bytes.
export function sharedInputReview(state, task, job) {
  if (!task || job?.receipt?.redProofDiagnostics?.verdict !== "preparation-failed") return;
  const included = new Map((job.redSnapshot?.sharedInputs ?? []).map(input => [input.file, input.sha256]));
  const unshared = new Set(), seen = new Set();
  for (const input of task.sharedInputs ?? []) {
    if (seen.has(input.reportId) || !included.has(input.file) || included.get(input.file) !== input.sha256) continue;
    const peer = state.tasks.find(row => row.id === input.taskId && row.projectId === task.projectId);
    const report = peer?.reports?.find(row => row.id === input.reportId);
    if (!report?.manifest?.files) continue;
    seen.add(input.reportId);
    for (const { file } of report.manifest.files) {
      if (!included.has(file) && coversPath(peer.writes, file) && !coversPath(peer.verification?.testWrites ?? [], file) &&
          !coversPath(task.writes, file)) unshared.add(file);
    }
  }
  if (unshared.size) return { unsharedSources: [...unshared].slice(0, 20), total: unshared.size,
    message: "同一上游交付中未单独带入快照的文件。先核对基线和实际依赖，仅在需要时停写并由主控用 reviseSchedule 补齐完整 reads。" };
}

// Verified peer versions also supply the external inputs to a rerun on the old red snapshot.
export function rebindSharedInputs(task, deliveries) {
  for (const { path: file, delivery } of deliveries) {
    if (!delivery) continue;
    const { taskId, reportId, sha256 } = delivery;
    const input = task.sharedInputs?.find(entry => entry.file === file);
    if (input) Object.assign(input, { taskId, reportId, sha256 });
    else if (task.verification.checks.some(check => check.stage === "red" &&
      overlaps([file], [...check.inputs, ...(check.requiredArtifacts ?? [])]))) {
      (task.sharedInputs ??= []).push({ file, taskId, reportId, sha256 });
    }
  }
}
