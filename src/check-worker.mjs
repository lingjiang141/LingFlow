import { sealExternalArtifacts } from "./external-artifacts.mjs";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { redFailure, redFailureSignature } from "./red-evidence.mjs";
import { fingerprint } from "./files.mjs";
import { artifactsIntact, prepareCheck } from "./check-preparation.mjs";
import { detectEnvironmentFailure, environmentRetry } from "./environment-failure.mjs";
import { checkEvidenceFacts } from './check-evidence.mjs';
import { preparationTimeoutHint } from './preparation-budget.mjs';
import { prepareRedSnapshot } from "./red-snapshot.mjs";
import { runReworkProbe } from "./rework-probe.mjs";
import { assertHeadlessCheck, assertHeadlessCommand } from "./headless-check.mjs";
import { preferredCheckNode, resolveCheckCommand } from "./check-command.mjs";

const directory = process.argv[2];
const job = JSON.parse(
  readFileSync(path.join(directory, "request.json"), "utf8"),
);
const startedAt = Date.now();
const deadline = Math.min(startedAt + job.check.timeoutMs, job.reworkDeadline ?? Infinity);
let snapshot;
writeFileSync(
  path.join(directory, "running.json"),
  JSON.stringify({
    pid: process.pid,
    startedAt: Date.now(),
  }),
  { flag: "wx" },
);

function saveResult(result, output = "") {
  if (job.redSnapshot) {
    let inputsIntact = false, worktreeCleanAfter = false;
    if (snapshot) {
      try {
        inputsIntact = snapshot.inputsIntact();
        worktreeCleanAfter = matchesInputs() && snapshot.statusIntact();
      } catch { /* Unreadable evidence cannot be accepted. */ }
      try { snapshot.cleanup(); }
      catch (error) {
        result.launchError = "隔离目录清理失败：" + error.message;
        inputsIntact = false;
      }
    }
    const witness = job.redSnapshot.replay?.witnesses?.[job.check.id];
    const compare = witness && isDeepStrictEqual(witness.check, job.check) && snapshot?.witnessTestProof === witness.testProof;
    const signature = compare && redFailureSignature(output, job.check);
    const changedAssertion = compare && result.failureOutputSeen && signature !== witness.signature;
    if (changedAssertion) result.failureOutputSeen = false;
    const verdict = result.timedOut ? "red-timeout" : result.redReplayError ?? (result.launchError ?
      result.phase === "preparation" ? "preparation-failed" : "launch-failed" : !snapshot ? "snapshot-unavailable" :
      !inputsIntact || !worktreeCleanAfter ? "snapshot-changed" :
      result.exitCode === 0 ? "baseline-passed" :
      changedAssertion ? "red-assertion-changed" :
      !result.truncated && result.failureOutputSeen && result.expectedOutputSeen ? "valid" : "assertion-unverified");
    result.redProofDiagnostics = {
      mode: "auto-revert", baselineHead: job.redSnapshot.head,
      ...(snapshot && { implementationFingerprint: snapshot.actualSources,
        redObservedImplementation: snapshot.observed, restoredFiles: snapshot.restoredFiles }),
      ...(snapshot?.replay && { replay: snapshot.replay, historicalSources: job.redSnapshot.sources,
        ...(witness && { witnessTestProof: snapshot.witnessTestProof }),
        ...(compare && { originalRedJobId: witness.jobId, failureSignature: signature }) }),
      ...(result.phase && { phase: result.phase }),
      inputsIntact, worktreeCleanAfter, verdict,
    };
    if (verdict === "preparation-failed") {
      const argv = result.preparation?.steps?.find(step => step.exitCode !== 0 || step.signal || step.timedOut)?.argv;
      if (argv?.length === 5 && argv.slice(0, 4).join(" ") === "npm run build --workspace")
        result.redProofDiagnostics.failedWorkspace = argv[4];
      result.redProofDiagnostics.sharedInputs = (job.redSnapshot.sharedInputs ?? []).map(input => input.file);
    }
  }
  result = { ...result, startedAt, finishedAt: Date.now() };
  result = { ...result, ...detectEnvironmentFailure(result, output, startedAt, job.check) };
  result = { ...result, ...checkEvidenceFacts(job.check,result,output) };
  if (result.environmentFailure) Object.assign(result, { failureOutputSeen: false, classification: result.environmentFailureReason==='preparation-timeout'?'preparation-timeout':"environment-failed",
    ...(result.environmentFailureReason==='preparation-timeout'?{hint:preparationTimeoutHint,membersCanRetry:false,
      nextAction:{command:'checkStatus',args:{jobId:job.id},message:'读取重建承接票的完整 dispatchPlan 参数'}}:environmentRetry(job, result)) });
  if (job.reworkProbe) {
    result.reworkProbe = runReworkProbe(job, directory, deadline, result);
    result.finishedAt = Date.now();
  }
  writeFileSync(path.join(directory, "output.txt"), output, "utf8");
  const temporary = path.join(directory, "result.tmp");
  const outputHash = createHash("sha256").update(output, "utf8").digest("hex");
  writeFileSync(
    temporary,
    JSON.stringify({
      ...result,
      outputHash,
      id: job.id,
      finishedAt: result.finishedAt,
    }),
    "utf8",
  );
  renameSync(temporary, path.join(directory, "result.json"));
}

function matchesInputs() {
  try {
    return fingerprint(job.root, job.files, [], undefined, { eol: job.fingerprintEol ?? "raw", rawPaths: job.rawPaths }) === JSON.parse(job.input).at(-1);
  } catch {
    return false;
  }
}

if (!matchesInputs()) {
  saveResult({ stale: true });
  process.exit(0);
}

const program = job.check.argv[0];
const preferredNode = preferredCheckNode(job.check.argv);
const preparationEnv = { ...process.env, LINGFLOW_TEST_DATA_ROOT: directory };
const preflight = steps => {
  for (const step of steps) {
    if (step.argv[0] === "npm") resolveCheckCommand(step.argv, preparationEnv, preferredNode);
  }
};
let preparation;
let executionRoot = job.root;
const beforeStep = step => assertHeadlessCommand(executionRoot,step.argv,job.headlessPolicy);
try {
  assertHeadlessCheck(job.root,job.check,job.headlessPolicy);
  if (job.redSnapshot) {
    preflight([job.check, ...(job.check.preSteps ?? [])]);
    snapshot = prepareRedSnapshot(job, deadline, preflight);
    executionRoot = snapshot.root;
  }
  const timeoutMs = job.redSnapshot ? Math.max(1, deadline - Date.now()) : job.check.timeoutMs;
  const preSteps = snapshot?.workspaceBuilds ?? job.check.preSteps;
  assertHeadlessCheck(executionRoot,{...job.check,preSteps},job.headlessPolicy);
  preparation = await prepareCheck(executionRoot, { ...job.check, timeoutMs, preSteps }, snapshot
    ? { env: preparationEnv, preferredNode, domain: "snapshot", beforeStep }
    : { preferredNode, beforeStep, domain: job.buildDomain ?? (job.taskId || job.batchId ? "legacy" : undefined),
      projectId: job.projectId, dataDir: path.dirname(path.dirname(directory)) });
}
catch (error) {
  saveResult({ exitCode: null, failureOutputSeen: false, expectedOutputSeen: false, preparation: error.preparation,
    preparationError: error.message, launchError: error.message, phase: error.phase ?? "preparation",
    ...(error.code === "red-patch-conflict" && { redReplayError: error.code }),
    ...(["npm-runtime-missing","headless-required"].includes(error.code) && { launchErrorCode: error.code }),
    timedOut: Boolean(error.timedOut || error.code === "ETIMEDOUT") }, error.message);
  process.exit(0);
}
if (!matchesInputs() || !artifactsIntact(executionRoot, preparation) || snapshot && !snapshot.inputsIntact()) {
  saveResult({ stale: true, preparation }, "检查启动前冻结输入或构建产物已变化"); process.exit(0);
}
const environment = { ...process.env, LINGFLOW_TEST_DATA_ROOT: directory };
if (program === "node" && job.electron) environment.ELECTRON_RUN_AS_NODE = "1";
else delete environment.ELECTRON_RUN_AS_NODE;
let command;
try {
  beforeStep(job.check);
  command = resolveCheckCommand(job.check.argv, environment, preferredNode);
}
catch (error) {
  saveResult({ launchError: error.message, launchErrorCode: error.code, phase: "launch" }, error.message);
  process.exit(0);
}
const { executable, args, env } = command;
const child = spawn(executable, args, {
  cwd: executionRoot,
  env,
  shell: false,
  windowsHide: true,
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
let truncated = false;
let timedOut = false;
let launchError = null;
const maxOutput = 256 * 1024;
for (const stream of [child.stdout, child.stderr]) {
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    if (output.length + chunk.length > maxOutput) truncated = true;
    output += chunk.slice(0, Math.max(0, maxOutput - output.length));
  });
}
child.on("error", (error) => {
  launchError = error.message;
});
const timer = setTimeout(() => {
  timedOut = true;
  child.kill();
}, Math.max(1, snapshot ? deadline - Date.now() : job.check.timeoutMs - preparation.elapsedMs));
child.on("close", (exitCode, signal) => {
  clearTimeout(timer);
  const artifactsVerified = artifactsIntact(executionRoot, preparation);
  const delivery = {};
  if (job.artifactBaseline && !signal && !timedOut && !launchError && exitCode===job.check.expectedExit) {
    try { delivery.externalArtifacts = sealExternalArtifacts(job); }
    catch (error) { delivery.artifactError = error.message; }
  }
  saveResult(
    {
      exitCode, ...delivery,
      preparation: { ...preparation, ...(artifactsVerified && { artifactsVerified: true }) },
      signal,
      timedOut,
      launchError,
      truncated,
      stale: !matchesInputs() || !artifactsVerified,
      expectedOutputSeen:
        !job.check.expectedOutput || output.includes(job.check.expectedOutput),
      failureOutputSeen: job.check.stage === "red" ? exitCode === job.check.expectedExit && exitCode > 0 && redFailure(job.check, output) :
        Boolean(job.check.failureOutput && output.includes(job.check.failureOutput)),
    },
    output,
  );
});
