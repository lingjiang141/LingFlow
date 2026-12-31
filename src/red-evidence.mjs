import { detectEnvironmentFailure } from "./environment-failure.mjs";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { coversPath, fingerprint, overlaps } from "./files.mjs";
import { executionFacts } from './evidence-facts.mjs';
import { currentSharedInputs } from "./dispatch-plan.mjs";
import { assertRedDeliveryScope } from "./red-delivery-snapshot.mjs";

export function usesDeliveryRed(task) {
  return task?.testMode === true && Boolean(task.redBaseline?.deliveries?.length);
}

export function usesIsolatedRed(task) {
  return task?.testMode === true && (usesDeliveryRed(task) || task.redBaseline?.isolated === true ||
    Boolean(task.redBaseline?.replay));
}

export function redSnapshotSpec(task, check, priorJob, isolateChanged = false) {
  if (check.stage !== "red" || !task.baseline) return null;
  const basis = task.redBaseline ?? task.baseline;
  const replay = basis.replay;
  // The execution choice belongs to the job. Do not change the frozen recipe
  // or retroactively require an isolated observation from an old worktree red.
  const legacy = priorJob && !priorJob.redDeliveryIsolation && !priorJob.redSnapshot && !priorJob.receipt?.redProofDiagnostics;
  const automatic = usesDeliveryRed(task) && !legacy;
  const changed = task.testMode === true && task.validationVersion === 1 && (isolateChanged || priorJob?.automaticIsolation);
  if (!automatic && !changed && !replay && !basis.isolated && !basis.isolatedChecks?.includes(check.id) && check.redMode !== "auto-revert" &&
      task.writes.some(file => !coversPath(task.verification.testWrites, file))) return null;
  if (automatic) assertRedDeliveryScope(task);
  const sharedInputs = currentSharedInputs(task).map(({ file, sha256 }) => ({ file, sha256 }));
  const deliveries = task.testMode === true ? basis.deliveries : undefined;
  const witness = replay?.witnesses?.[check.id];
  return { head: basis.sourcesHead ?? basis.head, sources: basis.sources, writes: task.writes,
    ...(deliveries?.length && { deliveries }),
    ...(sharedInputs.length && { sharedInputs }), ...(replay && { replay: { ...replay, witnesses: witness ? { [check.id]: witness } : {} } }) };
}

export function redSnapshotValid(job, receipt, spec = job.redSnapshot, dependencies) {
  if (job.redDeliveryIsolation && !job.redSnapshot?.deliveries?.length) return false;
  const diagnostics = receipt?.redProofDiagnostics;
  const recorded = job.redSnapshot?.sharedInputs ?? [];
  const relevant = ({ file }) => !dependencies || overlaps([file], dependencies);
  const observed = recorded.filter(relevant);
  const inputs = (spec?.sharedInputs ?? []).filter(relevant);
  if (!isDeepStrictEqual(job.redSnapshot?.replay, spec?.replay)) return false;
  // Unlike read-only inputs, every delivery belongs to the frozen implementation,
  // including files outside this particular check's input list.
  const deliveries = job.redSnapshot?.deliveries ?? [];
  if (!isDeepStrictEqual(deliveries, spec?.deliveries ?? []) || !Array.isArray(deliveries) ||
      deliveries.some(({ file, sha256 }) => !/^[a-f0-9]{64}$/.test(sha256) ||
        diagnostics?.redObservedImplementation?.[file] !== sha256)) return false;
  const replay = spec?.replay;
  const proof = diagnostics?.replay;
  const witness = replay?.witnesses?.[job.check.id];
  const comparable = witness && isDeepStrictEqual(witness.check, job.check);
  const witnessValid = !comparable || /^[a-f0-9]{64}$/.test(diagnostics?.witnessTestProof ?? "") &&
    (diagnostics.witnessTestProof !== witness.testProof || diagnostics.originalRedJobId === witness.jobId &&
      diagnostics.failureSignature === witness.signature);
  const implementationValid = replay ? Boolean(proof?.files && diagnostics?.verdict === "valid" && witnessValid &&
    proof.patchSha256 === replay.patchSha256 && proof.targetHead === replay.targetHead &&
    proof.deliveryCommit === replay.deliveryCommit && proof.parent === replay.parent && /^[a-f0-9]{64}$/.test(proof.sources) &&
    diagnostics.implementationFingerprint === proof.sources && diagnostics.historicalSources === spec.sources &&
    replay.paths.every(file => Object.hasOwn(proof.files, file) && diagnostics.redObservedImplementation?.[file] === proof.files[file]))
    : diagnostics?.implementationFingerprint === spec?.sources;
  return !spec || Boolean(job.redSnapshot?.head === spec.head && job.redSnapshot?.sources === spec.sources &&
    observed.length === inputs.length &&
    inputs.every(({ file, sha256 }, index) => observed[index].file === file && observed[index].sha256 === sha256) &&
    recorded.every(({ file, sha256 }) => diagnostics?.redObservedImplementation?.[file] === sha256) &&
    diagnostics?.mode === "auto-revert" && diagnostics.baselineHead === spec.head &&
    implementationValid && diagnostics.inputsIntact && diagnostics.worktreeCleanAfter);
}

export function redFailureSignature(output, check) {
  if (check?.assertionAdapter === "structured-v1") {
    const facts = executionFacts(check, output);
    if (facts.structuredAssertion) return facts.assertionSignature;
  }
  const lines = output.replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/).map(line => line.trim());
  const failures = [];
  let name = "", failure, siteSeen = false;
  for (const line of lines) {
    if (/^FAIL\s+.+ > /.test(line)) {
      name = line.replace(/^FAIL\s+/, "");
      failure = undefined;
    } else if (/^(?:AssertionError\b|Error: expect\()/.test(line)) {
      failure = [name, line];
      siteSeen = false;
      failures.push(failure);
    } else if (failure && /^(?:actual|expected|operator): /.test(line)) failure.push(line);
    else if (failure && !siteSeen && /^(?:at |❯ )/.test(line)) {
      const frame = line.replaceAll("\\", "/");
      const site = /([^/()\s]+\.[cm]?[jt]sx?:\d+:\d+)\)?$/.exec(frame);
      if (site && !frame.includes("/node_modules/") && !frame.includes("node:") && (!name || frame.includes(name.split(" > ")[0]))) {
        failure.push("site " + site[1]);
        siteSeen = true;
      }
    }
  }
  if (!failures.length || failures.some(item => !item[0] && item.length === 2)) return;
  return createHash("sha256").update(JSON.stringify(failures.map(item => JSON.stringify(item)).sort())).digest("hex");
}

// Red proves behavior on the admitted implementation, not on the later green candidate.
// Test identity is checked separately so replacing assertions cannot launder a red result.
export function redEvidence(root, task, check, implementationBaseline = task.baseline.sources, version) {
  const excludedTestWrites = [...task.verification.testWrites];
  const redProofScope = task.writes.filter(file => !coversPath(excludedTestWrites, file));
  const inputs = check.inputs.filter(file => !overlaps([file], task.writes));
  const redTestProof = fingerprint(root, excludedTestWrites, [], undefined, { eol: "raw" });
  // Keep the original digest when tests have not changed since admission.
  // Old persisted jobs without a version continue through the legacy verifier.
  version ??= task.baseline.tests === redTestProof || !excludedTestWrites.length ? 1 : 2;
  return {
    redProofVersion: version,
    ...(usesDeliveryRed(task) && { redDeliveryIsolation: true }),
    redImplementationBaseline: implementationBaseline,
    redProofScope,
    excludedTestWrites,
    redProof: version === 1 ? fingerprint(root, [...excludedTestWrites, ...inputs], [], undefined, { rawPaths: excludedTestWrites }) : createHash("sha256").update(JSON.stringify([
      implementationBaseline, redProofScope, fingerprint(root, inputs),
    ])).digest("hex"),
    redTestProof,
  };
}

export function redFailureObservation(check, output) {
  const plain = output.replace(/\x1b\[[0-9;]*m/g, "");
  const emptyOrBroken = /no tests? (?:found|matched)|no test files found|^\s*(?:tests?:?\s*)?0 tests?\b|cannot find module|module_not_found|syntaxerror:|referenceerror:|(?:test|hook|fixture) timeout|TimeoutError:|browserType\.launch:/im.test(plain);
  const facts = executionFacts(check,plain);
  const marker = facts.evidenceKind === 'probe' ? check.expectedOutput || check.failureOutput : check.failureOutput || check.expectedOutput;
  const failure = facts.assertionSeen || !facts.structuredAssertion && facts.evidenceKind === 'probe' && facts.errorStackSeen;
  const markerSeen = facts.structuredAssertion ? Boolean(facts.assertionMarkerSeen) : Boolean(marker && plain.includes(marker));
  return { marker, markerSeen, assertionVerified: failure && !emptyOrBroken && !(facts.structuredAssertion && facts.emptyTests) };
}

export function redFailure(check, output) {
  const { markerSeen, assertionVerified } = redFailureObservation(check, output);
  return markerSeen && assertionVerified;
}

export function redReceiptValid(check, receipt, output) {
  return !receipt.environmentFailure && !receipt.launchError && !receipt.signal && !receipt.timedOut &&
    (!receipt.redProofDiagnostics?.originalRedJobId || receipt.redProofDiagnostics.failureSignature === redFailureSignature(output, check)) &&
    !detectEnvironmentFailure(receipt, output, receipt.startedAt, check).environmentFailure &&
    receipt.failureOutputSeen === true && !receipt.truncated &&
    Number.isInteger(receipt.exitCode) && receipt.exitCode > 0 && receipt.exitCode === (check.expectedExit ?? receipt.exitCode) && redFailure(check, output);
}
