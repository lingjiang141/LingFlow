import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { assertRoundDeliveryProof, sameCheckRecipe } from "./check-receipts.mjs";
import { coversPath, fingerprint, overlaps, scopePaths } from "./files.mjs";
import { committedReadDelivery, firstDeliveryCommit, implementationSnapshotAtCommit, readGit, replayPatch, snapshotFingerprint } from "./quality.mjs";
import { redFailureSignature, redReceiptValid } from "./red-evidence.mjs";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const changed = (root, from, to, paths) => readGit(root, ["--literal-pathspecs", "diff", "--no-renames", "--name-only", "-z",
  from, to, "--", ...paths]).split("\0").filter(Boolean);

export function redReplayReceipt({ witnesses, ...proof }) {
  const originalReds = Object.entries(witnesses).map(([checkId, { jobId, outputHash, signature }]) => ({ checkId, jobId, outputHash, signature }));
  return { ...proof, originalReds };
}

// A historical candidate identifies the ticket's own delta. The latest HEAD alone
// cannot distinguish that delta from a second ticket's edits to the same file.
export function committedRedReplay(state, task, root, git, scope, invalidations) {
  if (!invalidations.length) return;
  const prior = task.redBaseline?.replay;
  const report = prior ? task.reports?.find(r => r.id === prior.reportId) : task.reports?.at(-1);
  if (!report && !prior) return;
  const snapshot = task.deliveredManifest;
  const peers = state.tasks.filter(t => t.projectId === task.projectId && t.id !== task.id);
  const knownOverlap = prior || scope.paths.some(file => !coversPath(task.verification.testWrites, file) &&
    peers.some(peer => coversPath(peer.writes, file) && peer.reports?.some(r =>
      Array.isArray(r.manifest?.files) && r.manifest.files.some(row => row.file === file))));
  const stop = reason => ({ blocked: reason, targetHead: git.head, reportId: report?.id });
  if (!report?.manifest?.head || !Array.isArray(report.manifest.files) || task.candidateScope !== 2 || !prior &&
      (!snapshot?.files || snapshot.reportId !== report.id || task.deliveryVerification?.reportId !== report.id ||
       snapshot.head !== report.manifest.head || snapshot.revision !== report.revision || snapshotFingerprint(snapshot.files) !== report.candidate))
    return knownOverlap ? stop("缺少能核实本票提交的原交付清单") : undefined;
  const expected = Object.fromEntries(report.manifest.files.map(row => [row.file, row.sha256]));
  const basis = task.redBaseline ?? task.baseline;
  const basisHead = basis.sourcesHead ?? basis.head;
  const owns = file => coversPath(task.writes, file);
  const implementation = file => owns(file) && !coversPath(task.verification.testWrites, file);
  const deliveryCommit = prior?.deliveryCommit ??
    firstDeliveryCommit(root, { ...task, candidate: report.candidate }, report.manifest.head, git.head, expected);
  if (!deliveryCommit) return knownOverlap ? stop("无法从原交付候选定位本票实现提交") : undefined;
  if (prior) {
    try { readGit(root, ["merge-base", "--is-ancestor", deliveryCommit, git.head]); }
    catch (error) { if (error.status !== 1) throw error; return stop("原交付提交已不在当前分支历史中"); }
  }
  const sharedChanges = changed(root, deliveryCommit, git.head, task.writes);
  if (!sharedChanges.length && !prior) return;
  if (!knownOverlap && !sharedChanges.some(file => implementation(file) || peers.some(p => coversPath(p.writes, file)))) return;
  if (Object.keys(scope.dirtyWrites).length) return stop("本票写集还有未入库版本，须先核对归属与交付版本");
  const parents = readGit(root, ["show", "-s", "--format=%P", deliveryCommit]).trim().split(/\s+/);
  if (parents.length !== 1) return stop("本票实现位于合并提交，无法单独反演本票补丁");
  const parent = parents[0];
  const files = changed(root, parent, deliveryCommit, []);
  if (!files.length || !files.every(f => (prior || owns(f)) && Object.hasOwn(expected, f)) ||
      implementationSnapshotAtCommit(root, task, parent)?.sources !== basis.sources)
    return stop("本票提交包含未归属路径，或其父版本与原取红实现不一致");
  const paths = scopePaths(files.filter(implementation));
  const deliveries = [], verifiedReports = new Set();
  for (const file of sharedChanges) {
    const delivery = committedReadDelivery(root, git, deliveryCommit, file, peers);
    if (!delivery) return stop("无法从别票唯一交付和提交证明当前文件版本：" + file);
    const writer = peers.find(t => t.id === delivery.taskId), receipt = writer.reports.find(r => r.id === delivery.reportId);
    if (!verifiedReports.has(receipt.id)) {
      try { assertRoundDeliveryProof(state, { ...writer, candidate: receipt.candidate, revision: receipt.revision }, { readProvenance: true }); }
      catch (error) {
        if (error.verificationCode !== "evidence-missing") throw error;
        return stop("别票交付的技术证据不完整：" + file);
      }
      verifiedReports.add(receipt.id);
    }
    deliveries.push({ file, taskId: writer.id, reportId: receipt.id, commit: delivery.commit, sha256: delivery.sha256 });
  }
  const witnesses = {};
  for (const check of task.verification.checks.filter(c => c.stage === "red")) {
    const ref = report.checks?.find(item => item.checkId === check.id);
    const job = ref && state.checkJobs.find(j => j.id === ref.jobId && j.taskId === task.id);
    const frozen = prior?.witnesses?.[check.id] ?? (task.deliveryVerification?.reportId === report.id &&
      task.deliveryVerification.checks?.find(item => item.checkId === check.id));
    if (!job || job.state !== "passed" || !sameCheckRecipe(job.check, check) || frozen?.jobId !== job.id ||
        !job.receipt?.outputHash || job.receipt.outputHash !== frozen.outputHash) continue;
    // An unrelated test in testWrites can change. Compare the original assertion only when
    // this recipe's declared tests (all tests for an implicit selection) still have their delivery bytes.
    const tests = task.verification.testWrites;
    const selected = check.inputs.filter(file => overlaps([file], tests));
    const testPaths = selected.length && !check.preSteps?.length ? scopePaths(selected.flatMap(file =>
      coversPath(tests, file) ? [file] : tests.filter(test => coversPath([file], test)))) : tests;
    const current = Object.create(null);
    const testProof = fingerprint(root, testPaths, [], undefined, { eol: "raw", fileDigests: current });
    if (!Object.keys(current).length || Object.keys(current).some(file => expected[file] !== current[file]) ||
        Object.keys(expected).some(file => coversPath(testPaths, file) && !Object.hasOwn(current, file))) continue;
    let bytes;
    try { bytes = readFileSync(job.output); } catch { continue; }
    if (digest(bytes) !== frozen.outputHash) continue;
    const output = bytes.toString("utf8");
    const signature = redReceiptValid(check, job.receipt, output) && redFailureSignature(output, check);
    if (signature) witnesses[check.id] = { jobId: job.id, outputHash: job.receipt.outputHash, signature, check, testPaths, testProof };
  }
  return { basisHead, parent, deliveryCommit, targetHead: git.head, branch: git.branch, reportId: report.id, paths, peers: deliveries,
    patchSha256: digest(replayPatch(root, parent, deliveryCommit, paths)), witnesses };
}
