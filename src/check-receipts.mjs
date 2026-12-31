import { isDeepStrictEqual } from "node:util";
import { bindBehaviorCases, checkBehaviorCases } from "./behavior-cases.mjs";
import { enhanced } from "./round-automation.mjs";
import { artifactsMatch } from "./external-artifacts.mjs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { commandProgress } from "./execution-policy.mjs";
import { reworkProof } from "./rework-probe.mjs";
import { headlessProofCurrent } from "./headless-check.mjs";
import { findRecord as find } from "./command-arguments.mjs";
import { coversPath, fingerprint, fingerprintEol, overlaps, scopePaths } from "./files.mjs";
import { checkWithoutBudgets } from "./preparation-budget.mjs";
import { assertFingerprintMode, candidateFingerprint, committedSource, implementationScopeMatches, implementationSnapshotAtCommit, readGit, verify } from "./quality.mjs";
import { redEvidence, redReceiptValid, redSnapshotSpec, redSnapshotValid } from "./red-evidence.mjs";

export function hashCandidate(state, task) {
  if (task.verification) assertFingerprintMode(task);
  return candidateFingerprint(find(state.projects, task.projectId).root, task, fingerprintEol);
}

export function sameCheckRecipe(saved, current) {
  // Legacy check rows may omit empty optional fields. A defined contract must still match exactly.
  const normalize = check => Object.entries(check).filter(([, value]) => value != null && value !== "" &&
    !(Array.isArray(value) && !value.length)).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(normalize(saved)) === JSON.stringify(normalize(current));
}

export const leadCheck = (check) => ["independent", "controller"].includes(check.stage);

export function checkReference(check, job, task) {
  return { checkId: check.id, stage: check.stage, covers: check.covers, jobId: job.id, output: job.output,
    ...(check.externalArtifacts && {externalArtifacts:job.receipt.externalArtifacts}),
    ...(task && job.taskId !== task.id && { redNotApplicable: true, upstreamTaskId: job.taskId }) };
}

export function evidenceBase(task) {
  // An approved clean forward rebind updates the Git gate, not the identity of unchanged evidence.
  return task.baseline.evidenceBase ?? [task.baseline.head, task.baseline.index];
}

export function checkInput(root, task, check, version = 2, fileBytes) {
  assertFingerprintMode(task);
  return JSON.stringify([...evidenceBase(task),
    fingerprint(root, checkPaths(task, check, version), [], undefined, { rawPaths: task.verification.testWrites, fileBytes })]);
}

export function currentReceiptInputs(root, task, check, fileBytes) {
  const inputs = new Map();
  return job => {
    const version = job.inputScopeVersion ?? 1;
    if (!inputs.has(version)) {
      commandProgress({ phaseDetail: "check-input-fingerprint", checkId: check.id });
      inputs.set(version, checkInput(root, task, check, version, fileBytes));
    }
    return inputs.get(version);
  };
}

function hasScopedTest(task, check) {
  const implementation = task.baseline?.admissionWrites ?? task.writes;
  return !check.preSteps?.length && Array.isArray(check.argv) && check.argv.some(arg => {
    const path = arg.replaceAll("\\", "/").replace(/^\.\//, "");
    return coversPath(task.verification.testWrites, path) && coversPath(check.inputs, path);
  }) && check.inputs.some(file => overlaps([file], implementation) && !overlaps([file], task.verification.testWrites));
}

export function checkPaths(task, check, version = 2) {
  // A scoped green must declare both the behavior test and the implementation it exercises.
  // Build steps or an incomplete declaration keep the whole ticket as an input.
  if (version >= 2 && check.stage === "green" && hasScopedTest(task, check)) {
    return [...new Set([...task.reads, ...check.inputs])];
  }
  return [...new Set([...task.writes, ...task.reads, ...check.inputs])];
}

export function checkWorktreeObservation(git, previous) {
  if (!git.indexClean || previous && (previous.head !== git.head || previous.branch !== git.branch)) return;
  const dirty = [...new Set([...(previous?.dirty ?? []), ...git.shortStatus.filter(row => row.status !== "??").map(row => row.file)])];
  // Very large dirty trees keep their ordinary receipt, without duplicating the inventory into every job.
  if (dirty.length <= 512) return { head: git.head, branch: git.branch, dirty };
}

function observedCleanFiles(root, observation, git, files) {
  if (!observation || observation.branch !== git.branch || files.some(file => !git.tracked.has(file.toLowerCase())) ||
      overlaps(files, [...observation.dirty, ...git.dirty])) return false;
  if (observation.head === git.head) return true;
  try {
    readGit(root, ["merge-base", "--is-ancestor", observation.head, git.head]);
    readGit(root, ["--literal-pathspecs", "diff", "--quiet", observation.head, git.head, "--", ...files]);
    return true;
  } catch (error) {
    if (error.verificationCode === "ownership-timeout") throw error;
    return false;
  }
}

function redProof(root, task, check) {
  return fingerprint(root, [...task.verification.testWrites, ...check.inputs.filter((file) => !overlaps([file], task.writes))],
    [], undefined, { rawPaths: task.verification.testWrites });
}

function verifiedOutput(job) {
  try {
    if (!job.output) return;
    const bytes = readFileSync(job.output);
    if (createHash("sha256").update(bytes).digest("hex") === job.receipt?.outputHash) return bytes;
  } catch { /* An unreadable file cannot prove a check. */ }
}

export function intactOutput(job) {
  return Boolean(verifiedOutput(job));
}

// Recompute from the very bytes that passed the digest check. Neither a saved
// success flag nor a new version of the same contract can supply missing cases.
function checkOutputCurrent(state, task, check, job) {
  const bytes = verifiedOutput(job);
  if (!bytes) return false;
  if (check.stage !== "full" || !enhanced(task)) return true;
  try {
    const project = find(state.projects, task.projectId);
    const bound = bindBehaviorCases(project, task, check);
    if (!bound.length) return !job.behaviorCases?.length && !job.receipt.behaviorVerified?.length;
    if (!isDeepStrictEqual(bound,job.behaviorCases) || job.receipt.behaviorFailure) return false;
    const replay = { truncated:job.receipt.truncated };
    return checkBehaviorCases(bound,bytes.toString("utf8"),replay) &&
      isDeepStrictEqual(replay.behaviorVerified,job.receipt.behaviorVerified);
  } catch { return false; }
}

function inputDigest(input) {
  try {
    const parts = JSON.parse(input);
    if (Array.isArray(parts) && parts.length === 3 && parts.every(value => typeof value === "string")) return parts[2];
  } catch { /* A legacy or partial input may have a different shape. */ }
}

export function checkContentMatches(job, input) {
  const saved = job.scopeEquivalence?.input ?? job.input;
  if (saved === input) return true;
  const digest = inputDigest(input);
  return digest !== undefined && (digest === inputDigest(saved) || digest === job.confirmedReadInput?.digest);
}

// Rebind the interpretation of an intact receipt, never its recorded input, log or result.
export function retainWidenedCheck(state, before, after, check, job, git, added) {
  const root = find(state.projects, before.projectId).root;
  const version = job.inputScopeVersion ?? 1;
  const paths = checkPaths(before, check, version);
  const newPaths = added.filter(file => !coversPath(paths, file));
  const cleanAtCheck = () => !newPaths.length || observedCleanFiles(root, job.worktreeObservation, git, newPaths);
  if (check.stage !== "red") {
    if (!validCheck(state, before, check, job.id)) return false;
    const input = checkInput(root, after, check, version);
    if (checkContentMatches(job, input)) return true;
    if (!Array.isArray(job.files) || !cleanAtCheck()) return false;
    const guards = scopePaths([...(job.scopeEquivalence?.guards ?? []), ...newPaths]);
    let guardDigest;
    if (guards.length) {
      const recorded = implementationSnapshotAtCommit(root, { writes: guards, verification: { testWrites: [] } }, job.worktreeObservation?.head ?? "");
      if (!recorded || recorded.sources !== fingerprint(root, guards)) return false;
      guardDigest = recorded.sources;
    }
    job.scopeEquivalence = { input, guards, guardDigest };
    return true;
  }
  const previous = before.redBaseline ?? before.baseline, next = after.redBaseline ?? after.baseline;
  if (next.replay || previous.replay) return false;
  const head = next.sourcesHead ?? next.head;
  if ((previous.sourcesHead ?? previous.head) !== head) return false;
  const introduced = added.filter(file => !coversPath(before.writes, file));
  // An isolated red ran on the complete commit tree. For a worktree red,
  // prove the additions were clean at execution and matched the historical red tree.
  if (introduced.length && job.redSnapshot?.head !== head) {
    if (!observedCleanFiles(root, job.worktreeObservation, git, introduced)) return false;
    const historical = implementationSnapshotAtCommit(root, { writes: introduced, verification: { testWrites: [] } }, head);
    if (!historical || historical.sources !== fingerprint(root, introduced)) return false;
  }
  const prior = job.scopeEquivalence?.red;
  const proof = redEvidence(root, after, check, next.sources, 2);
  if (job.redTestProof && job.redTestProof !== proof.redTestProof || !validCheck(state, before, check, job.id)) return false;
  job.scopeEquivalence = { red: { head, sources: next.sources,
    snapshot: prior ? prior.snapshot : redSnapshotSpec(before, check, job), proof: proof.redProof, testProof: proof.redTestProof } };
  return true;
}

function matchesWidenedInputs(root, task, job, fileBytes) {
  const scope = job.scopeEquivalence;
  if (!scope?.input) return true;
  // Keep testing the original receipt and the additions independently. A writer
  // changing either during the grant cannot bind those bytes to an older pass.
  if (scope.guards.length && fingerprint(root, scope.guards, [], undefined, { fileBytes }) !== scope.guardDigest) return false;
  const digest = fingerprint(root, job.files, [], undefined, { rawPaths: job.rawPaths ?? task.verification.testWrites, fileBytes });
  return inputDigest(job.input) === digest || job.confirmedReadInput?.filesDigest === digest;
}

function matchesRedReceipt(root, task, check, job) {
  // A targeted red can keep proving exactly its original assertions when the
  // only new tests are separate regression inputs. Suite-wide commands, build
  // steps and explicit dependencies must include the expanded test set.
  if (task.testMode && task.regressionWrites?.length && job.excludedTestWrites && !task.redBaseline?.replay &&
      hasScopedTest(task,check)) {
    const added = task.verification.testWrites.filter(file => !job.excludedTestWrites.includes(file));
    if (added.length && added.every(file => task.regressionWrites.includes(file)) &&
        !overlaps(added,[...check.inputs,...(check.requiredArtifacts ?? [])]) &&
        !check.argv.some(arg => added.includes(arg.replaceAll("\\","/").replace(/^\.\//,""))) &&
        job.excludedTestWrites.every(file => task.verification.testWrites.includes(file))) {
      task = {...task,writes:task.writes.filter(file=>!added.includes(file)),
        verification:{...task.verification,testWrites:job.excludedTestWrites}};
    }
  }
  const scope = job.scopeEquivalence?.red;
  const basis = task.redBaseline ?? task.baseline;
  if (scope && (scope.head !== (basis.sourcesHead ?? basis.head) || scope.sources !== basis.sources)) return false;
  if (!scope && job.redImplementationBaseline && job.redImplementationBaseline !== basis.sources) return false;
  const existingDelivery = ["ready", "trial", "accepted", "waiting_review", "reviewing", "waiting_verification", "waiting_batch"].includes(task.state);
  // Validate every original pin against the recorded observation. Only execution inputs have
  // to match the current pins when an independently verified read moves on.
  if (!(existingDelivery && !job.redDeliveryIsolation && !job.redSnapshot && !basis.replay && !basis.isolated && !basis.isolatedChecks?.includes(check.id)) && !redSnapshotValid(job, job.receipt,
    scope && !basis.replay ? scope.snapshot : redSnapshotSpec(task, check, job), scope ? undefined : [...check.inputs, ...(check.requiredArtifacts ?? [])])) return false;
  if (scope?.proof) {
    const current = redEvidence(root, task, check, basis.sources, 2);
    return scope.proof === current.redProof && scope.testProof === current.redTestProof;
  }
  // Previously persisted grants used live file guards. Keep verifying their original proof.
  if (scope && fingerprint(root, scope.guards, [], undefined, { eol: "raw" }) !== scope.guardDigest) return false;
  const original = scope ? { ...task, writes: scope.writes } : task;
  return job.redProofVersion === 2
    ? job.redProof === redEvidence(root, original, check, job.redImplementationBaseline, 2).redProof &&
      job.redTestProof === fingerprint(root, task.verification.testWrites, [], undefined, { eol: "raw" })
    : job.redProof === redProof(root, original, check);
}

export function invalidateCheckReceipts(state, task, checkIds, reason, invalidatedBy) {
  const invalidated = [];
  if (!checkIds.length) return invalidated;
  for (const job of state.checkJobs) {
    if (job.taskId !== task.id || job.state !== "passed" || job.invalidated || !checkIds.includes(job.check.id)) continue;
    job.invalidated = true;
    if (reason) job.invalidationReason = reason;
    if (invalidatedBy) job.invalidatedBy = invalidatedBy;
    invalidated.push({ checkId: job.check.id, jobId: job.id, reason, ...(invalidatedBy && { invalidatedBy }) });
  }
  return invalidated;
}

export function invalidatedReceiptReason(task, check, job, input, root) {
  if (!job) return;
  if (job.invalidated?.reason || job.invalidationReason) return job.invalidated?.reason || job.invalidationReason;
  if (job.fingerprintEol !== fingerprintEol) return "检查回执的指纹口径与当前口径不同";
  if (!sameCheckRecipe(job.check, check) && !(task.budgetReceiptIds?.includes(job.id) &&
      sameCheckRecipe(checkWithoutBudgets(job.check), checkWithoutBudgets(check)))) return "冻结的检查配方已改变";
  if (check.stage !== "red" && (!checkContentMatches(job, input) || root && !matchesWidenedInputs(root, task, job))) return "检查输入指纹已改变";
  if (check.stage === "red" && root && !matchesRedReceipt(root, task, check, job)) return "取红基线、失败用例或冻结的检查输入已改变";
  if (job.invalidated) return "回执已显式作废，旧记录未保存具体原因";
}

function checkArtifactsAvailable(state, root, job) {
  const preparation = job.receipt?.preparation;
  const artifacts = preparation?.artifacts ?? [];
  if (!artifacts.length) return true;
  commandProgress({ phaseDetail: "check-artifacts", checkId: job.check.id, scannedArtifacts: 0, totalArtifacts: artifacts.length });
  try {
    for (const [index, { file, hash }] of artifacts.entries()) {
      // Observe the current output once. Later receipts describe the same live path.
      let artifactFiles = 0;
      commandProgress({ artifact: file, artifactFiles });
      const actual = fingerprint(root, [file], [], undefined, { eol: "raw", onFileBytes: () => {
        if (++artifactFiles % 128 === 0) commandProgress({ artifactFiles });
      } });
      commandProgress({ scannedArtifacts: index + 1, artifactFiles });
      if (actual === hash) continue;
      if (preparation.artifactsVerified !== true || !state.checkJobs.some(later =>
        later.id !== job.id && later.root === job.root && later.finishedAt > job.finishedAt && later.state === "passed" &&
        later.receipt?.preparation?.artifactsVerified === true &&
        later.check.preSteps?.some(step => coversPath(step.outputs, file)) &&
        later.receipt.preparation.artifacts.some(output => output.file === file && output.hash === actual))) return false;
    }
    return true;
  } catch { return false; }
}

export function validCheck(state, task, check, jobId, fileBytes) {
  assertFingerprintMode(task);
  if (task.redBaselinePending || !implementationScopeMatches(task, task.redBaseline ?? task.baseline)) return;
  const root = find(state.projects, task.projectId).root;
  const red = check.stage === "red";
  const inputFor = currentReceiptInputs(root, task, check, fileBytes);
  return state.checkJobs.findLast((job) => job.taskId === task.id && (!jobId || job.id === jobId) &&
    job.check.id === check.id && (sameCheckRecipe(job.check, check) ||
      task.budgetReceiptIds?.includes(job.id) && sameCheckRecipe(checkWithoutBudgets(job.check), checkWithoutBudgets(check))) &&
    job.fingerprintEol === fingerprintEol && !job.invalidated &&
    job.state === "passed" && !job.receipt?.environmentFailure && headlessProofCurrent(task,job) &&
    (red ? matchesRedReceipt(root, task, check, job) : checkContentMatches(job, inputFor(job)) && matchesWidenedInputs(root, task, job, fileBytes)) &&
    checkOutputCurrent(state,task,check,job) && artifactsMatch(state,task,job) && (red ? redReceiptValid(check, job.receipt, readFileSync(job.output, "utf8")) : checkArtifactsAvailable(state, root, job)));
}

export function upstreamRed(state, task, check, jobId) {
  if (check.stage !== "red" || !task.baseline || task.redBaselinePending || task.redBaseline?.replay ||
      !(task.redInheritedWrites ?? task.baseline.admissionOwnedDirty ?? task.ownedDirty ?? []).some(file =>
        coversPath(task.writes, file) && !coversPath(task.verification.testWrites, file))) return;
  const pair = task.verification.checks.find(green => green.stage === "green" && check.id === green.id + "-red" &&
    (check.derivedFrom === green.id || task.redContractVersion !== 2 && check.derivedFrom === undefined) &&
    JSON.stringify(green.argv) === JSON.stringify(check.argv));
  if (!pair) return;
  const upstreamIds = task.upstreamRedTaskId ? [task.upstreamRedTaskId] :
    [...(task.dependencies ?? []), ...state.tasks.filter(item => item.supersededBy === task.id).map(item => item.id)];
  if (!upstreamIds.length) return;
  const recipe = ({ id, derivedFrom, ...fields }) => fields;
  const root = find(state.projects, task.projectId).root;
  const testProof = fingerprint(root, task.verification.testWrites, [], undefined, { eol: "raw" });
  for (const upstreamId of upstreamIds) {
    const upstream = state.tasks.find(item => item.id === upstreamId && item.projectId === task.projectId && item.verification && item.baseline);
    if (!upstream || upstream.baseline.fingerprintEol !== fingerprintEol ||
        JSON.stringify(scopePaths(upstream.verification.testWrites)) !== JSON.stringify(scopePaths(task.verification.testWrites)) ||
        !(upstream.releasedScope?.writes ?? upstream.writes).length ||
        JSON.stringify(scopePaths(upstream.releasedScope?.writes ?? upstream.writes)) !== JSON.stringify(scopePaths(task.writes)) ||
        !check.covers.every(id => upstream.verification.acceptance.find(ac => ac.id === id)?.text ===
          task.verification.acceptance.find(ac => ac.id === id)?.text)) continue;
    const upstreamCheck = upstream.verification.checks.find(entry => entry.stage === "red" && sameCheckRecipe(recipe(entry), recipe(check)));
    if (!upstreamCheck) continue;
    const original = upstream.releasedScope?.writes ? { ...upstream, writes: upstream.releasedScope.writes } : upstream;
    const job = validCheck(state, original, upstreamCheck, jobId);
    if (job?.redTestProof === testProof && job.receipt.failureOutputSeen === true && headlessProofCurrent(task,job)) return job;
  }
}

export function deliveryCheck(state, task, check, jobId) {
  return validCheck(state, task, check, jobId) ?? upstreamRed(state, task, check, jobId);
}

// Bind the new aggregate to the exact old receipt. If another file changes between
// the two reads, a fresh digest of those bytes cannot become an approved equivalent.
function confirmedReadDigest(root, paths, rawPaths, original, current, expected) {
  const before = Object.create(null), after = Object.create(null);
  const oldDigest = fingerprint(root, paths, [], undefined, { rawPaths, fileBytes: original, fileDigests: before });
  if (!expected.includes(oldDigest)) return;
  const digest = fingerprint(root, paths, [], undefined, { rawPaths, fileBytes: current, fileDigests: after });
  if (Object.keys(before).length === Object.keys(after).length && Object.keys(before).every(file =>
    Object.hasOwn(after, file) && (before[file] === after[file] || original.has(file)))) return digest;
}

export function assessDeliveredReads(state, task, root, anchor, readDrift) {
  const paths = Object.keys(readDrift), original = new Map(), current = new Map();
  fingerprint(root, paths, [], undefined, { onFileBytes(file, bytes) {
    if (createHash("sha256").update(bytes).digest("hex") === readDrift[file]) current.set(file, bytes);
  } });
  for (const file of paths) {
    const bytes = committedSource(root, anchor, file, { allowUnsupported: true });
    if (Buffer.isBuffer(bytes)) original.set(file, bytes);
  }
  const retainedChecks = [], rerunChecks = [], equivalents = [];
  for (const check of task.verification.checks) {
    const job = historicalCheck(state, task, check);
    const dependencies = [...check.inputs, ...(check.requiredArtifacts ?? []), ...(job?.scopeEquivalence?.guards ?? [])];
    if (!job || overlaps(paths, dependencies)) {
      rerunChecks.push(check.id);
    } else if (deliveryCheck(state, task, check, job.id)) {
      retainedChecks.push(job.id);
    } else if (check.stage !== "red" && original.size === paths.length && current.size === paths.length &&
        validCheck(state, task, check, job.id, original)) {
      const files = checkPaths(task, check, job.inputScopeVersion ?? 1);
      const digest = confirmedReadDigest(root, files, task.verification.testWrites, original, current,
        [inputDigest(job.scopeEquivalence?.input ?? job.input), job.confirmedReadInput?.digest]);
      const filesDigest = job.scopeEquivalence?.input && job.files
        ? confirmedReadDigest(root, job.files, job.rawPaths ?? task.verification.testWrites, original, current,
          [inputDigest(job.input), job.confirmedReadInput?.filesDigest]) : digest;
      if (digest && filesDigest) {
        equivalents.push({ jobId: job.id, digest, filesDigest });
        retainedChecks.push(job.id);
      } else {
        rerunChecks.push(check.id);
      }
    } else {
      rerunChecks.push(check.id);
    }
  }
  return { retainedChecks, rerunChecks, equivalents };
}

export function historicalCheck(state, task, check, { readProvenance = false } = {}) {
  const proof = task.deliveryVerification?.checks.find(item => item.checkId === check.id);
  if (!proof) return;
  const job = state.checkJobs.find(item => item.id === proof.jobId);
  if (job && (job.taskId === task.id && sameCheckRecipe(job.check, check) ||
      check.stage === "red" && proof.upstreamTaskId === job.taskId && job.receipt?.failureOutputSeen === true) &&
      job.fingerprintEol === fingerprintEol &&
      job.state === "passed" && (readProvenance || !job.invalidated) && !job.receipt?.environmentFailure &&
      job.receipt?.outputHash === proof.outputHash && checkOutputCurrent(state,task,check,job) &&
      artifactsMatch(state,task,job,job.receipt,proof)) return job;
}

export function recordDeliveryVerification(state, task, batchJob) {
  if (!task.deliveredManifest) return;
  try {
    const checks = assertDeliveryProof(state, task, true).map(({ checkId, jobId, upstreamTaskId, externalArtifacts }) => ({
      checkId, jobId, outputHash: find(state.checkJobs, jobId).receipt.outputHash,
      ...(externalArtifacts && { externalArtifacts }),
      ...(upstreamTaskId && { upstreamTaskId }),
    }));
    task.deliveryVerification = { reportId: task.deliveredManifest.reportId, checks,
      ...(batchJob && { batch: { jobId: batchJob.id, outputHash: batchJob.receipt.outputHash } }) };
  } catch (error) {
    if (!["evidence-missing", "contract-invalid"].includes(error.verificationCode)) throw error;
  }
}

export function assertRoundDeliveryProof(state, task, options) {
  const report = task.reports.findLast(item => item.revision === task.revision && item.candidate === task.candidate);
  verify(report && report.id === task.deliveryVerification?.reportId, "evidence-missing", "缺少绑定本次修订和候选的冻结交付报告");
  verify(task.verification?.checks?.length, "evidence-missing", "缺少冻结检查契约");
  verify(Array.isArray(report.checks) && report.checks.every(reference =>
    task.verification.checks.some(check => check.id === reference?.checkId) &&
    task.deliveryVerification.checks?.some(proof => proof.checkId === reference?.checkId && proof.jobId === reference?.jobId)),
  "evidence-missing", "交付报告引用的检查与冻结回执不匹配");
  // Compare with the checks frozen at delivery, since subsequent tickets may have changed the inputs.
  for (const check of task.verification.checks) {
    commandProgress({ phaseDetail: "check-frozen-receipt", checkId: check.id });
    const job = historicalCheck(state, task, check, options);
    verify(job?.projectId === task.projectId && (leadCheck(check) ||
      report.checks?.some(reference => reference.checkId === check.id && reference.jobId === job.id)),
    "evidence-missing", "冻结交付检查缺失、失败或已失效：" + check.id);
  }
  if (task.reworkProbe?.target) reworkProof(state,task,report.checks,report);
}

export function assertDeliveryProof(state, task, final = false, historicalCommit) {
  verify(historicalCommit || hashCandidate(state, task) === task.candidate, "contract-invalid", "候选输入已变化，需重新交付");
  const report = task.reports.findLast((item) => item.revision === task.revision && item.candidate === task.candidate);
  const checks = [];
  for (const check of task.verification.checks) {
    if (leadCheck(check) && !final) continue;
    commandProgress({ phaseDetail: "check-receipt", checkId: check.id });
    const job = historicalCommit ? historicalCheck(state, task, check) : leadCheck(check) ? validCheck(state, task, check) :
      report?.checks?.map(proof => proof?.jobId && deliveryCheck(state, task, check, proof.jobId)).find(Boolean);
    verify(job, "evidence-missing", "交付证据缺失、失效或已变化：" + check.id);
    checks.push(checkReference(check, job, task));
  }
  if (task.reworkProbe?.target) reworkProof(state,task,checks,report);
  return checks;
}
