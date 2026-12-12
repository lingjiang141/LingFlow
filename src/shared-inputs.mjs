import { createHash } from "node:crypto";
import { assertRoundDeliveryProof } from "./check-receipts.mjs";
import { currentSharedInputs, readsFor } from "./dispatch-plan.mjs";
import { coversPath, overlaps, sharedInputBytes } from "./files.mjs";
import { readGit, summarizePaths } from "./quality.mjs";
import { releasedTaskScope } from "./task-scope.mjs";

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
        if (newer.at > report.at && newer.receipt.sha256 !== sha256) continue;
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
