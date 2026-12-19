import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkInput } from "../src/check-receipts.mjs";
import { fileSha256 } from "../src/files.mjs";
import { committedRedReplay } from "../src/committed-red-replay.mjs";
import { redFailureSignature, redSnapshotValid } from "../src/red-evidence.mjs";
import { prepareRedSnapshot } from "../src/red-snapshot.mjs";
import { readGit } from "../src/quality.mjs";
import { fixture, reviewedRisk } from "./helpers/evidence-fixture.mjs";

const read = "shared.cjs";
const reference = "reference.txt";
const peerTest = "e2e/shared-case.cjs";
const source = "implementation.cjs";
const localTest = "e2e/new-case.cjs";
const sources = { spec: "spec.md", tickets: "tickets.md", attempts: "attempts.md" };
const dimensions = Object.fromEntries(["requirements", "implementation", "system"].map(key =>
  [key, { state: "pass", evidence: "核对行为断言与完整检查", checkIds: ["full"] }]));

function checks(testFile, implementation) {
  return ["red", "green", "full"].map(stage => ({
    id: stage, stage, argv: ["node", testFile], inputs: [testFile, implementation], covers: ["AC1"],
    ...(stage === "red" && { expectedOutput: "AssertionError" }),
  }));
}

function heartbeat(f) {
  f.wf.heartbeat(f.roles.map(role => ({ id: role.name, state: "idle", pending: 0, jobs: 0 })));
}

function deliver(f, taskId) {
  const report = f.call("Dev", "report", { taskId, summary: "行为已验证", dimensions });
  heartbeat(f);
  f.call("Review", "inbox");
  const review = f.call("Review", "review", { taskId, candidate: report.candidate, verdict: "pass",
    findings: "独立核对用例与结果", dimensions, riskAssessment: reviewedRisk,
    testReview: "核对测试差异和行为断言，在失败和通过的回执中复核对应行为" });
  assert.notEqual(review.state, "invalid", JSON.stringify(review));
  f.call("Lead", "summarize", { taskId, instructions: "试用本票行为", decision: { candidate: report.candidate,
    limits: "在测试项目内核对", riskNote: "独立审查已通过",
    acceptance: [{ id: "AC1", evidence: "通过行为断言", checkIds: ["full"] }],
  } });
}

test("supplementing admitted reads pins just the newly declared, reviewed delivery in isolated red", async t => {
  const f = await fixture(t, "AssertionError", { initialFiles: { [read]: "module.exports = 1;" } });
  const task = id => f.store.read().tasks.find(row => row.id === id);
  const writer = task(f.taskId);
  f.put(localTest, "require('node:assert/strict').equal(require('../implementation.cjs'), 'new');");
  assert.equal((await f.run("red")).state, "passed");
  f.put(source, "module.exports = 'new';");
  for (const stage of ["green", "full"]) assert.equal((await f.run(stage)).state, "passed");
  deliver(f, writer.id);
  const before = task(writer.id).reports.at(-1);
  const recipes = checks(peerTest, read);
  recipes[0].redMode = "auto-revert";
  const { tasks: [{ taskId }] } = f.call("Lead", "dispatchPlan", { requirementId: writer.requirementId, sources, tickets: [{
    key: "READER", developerId: writer.developerId, title: "补齐依赖", description: "核对隔离交接", risk: "high",
    riskReason: "跨票依赖", writes: [read, peerTest], reads: [localTest],
    verification: { acceptance: [{ id: "AC1", text: "前票行为" }], testWrites: [peerTest], checks: recipes },
  }] });
  heartbeat(f);
  const original = task(taskId).sharedInputs;
  assert.deepEqual(original.map(input => input.file), [localTest]);
  const args = { taskId, reason: "补齐上游源码" };
  f.call("Dev", "yieldForSchedule", args);
  const revise = () => f.call("Lead", "reviseSchedule", { ...args, reads: [localTest, source] });
  f.put(source, "module.exports = 'unreviewed';");
  assert.throws(revise, /共享输入/);
  assert.deepEqual(task(taskId).sharedInputs, original);
  f.put(source, "module.exports = 'new';");
  const revised = revise();
  assert.deepEqual(revised.addedSharedInputs, [source]);
  assert.deepEqual(task(taskId).sharedInputs, [...original,
    { file: source, taskId: writer.id, reportId: before.id, sha256: fileSha256(f.root, source) }]);
  assert.equal(task(taskId).state, "paused");
  f.call("Lead", "resumeTask", args);
  heartbeat(f);
  f.put(peerTest, "const assert=require('node:assert/strict'); if(require('../implementation.cjs')!=='new')process.exit(0); assert.equal(require('../shared.cjs'), 2);");
  const red = await f.run("red", false, "Dev", taskId);
  assert.equal(red.state, "passed", red.error);
  assert.equal(red.receipt.redProofDiagnostics.redObservedImplementation[source], fileSha256(f.root, source));
  assert.deepEqual(task(writer.id).reports.at(-1), before);
});

async function verifyPeerReadRecovery(t, redReads) {
  const originalChecks = checks(localTest, source);
  for (const check of originalChecks) if (check.stage === "full" || redReads) check.inputs.push(read);
  originalChecks.find(check => check.stage === "red").redMode = "auto-revert";
  if (!redReads) originalChecks.find(check => check.stage === "full").argv =
    ["node", "-e", "require('./shared.cjs'); require('./e2e/new-case.cjs');"];
  const f = await fixture(t, "AssertionError", { reads: [read, reference], checks: originalChecks,
    initialFiles: { [read]: "module.exports = 1;", [reference]: "original" } });
  const task = (id = f.taskId) => f.store.read().tasks.find(item => item.id === id);
  const run = async (id, taskId = f.taskId) => {
    const job = await f.run(id, false, "Dev", taskId);
    assert.equal(job.state, "passed", job.error);
    return job.id;
  };
  const commit = (message, ...files) => {
    f.git("add", "--", ...files);
    f.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", message);
  };
  const { requirementId, developerId } = task();
  const round = () => f.call("Lead", "roundAcceptance", { requirementId });
  const diagnose = () => f.call("Lead", "diagnoseTask", { taskId: f.taskId });
  f.store.change(state => {
    state.tasks.find(item => item.id === f.taskId).sharedInputs =
      [{ file: reference, sha256: fileSha256(f.root, reference), taskId: "prior-delivery" }];
  });
  f.put(localTest, "require('node:assert/strict').equal(require('../implementation.cjs'), 'new');");
  const red = await run("red");
  const deliveredSource = redReads ? "module.exports = require('./shared.cjs') > 0 ? 'new' : 'old';" : "module.exports = 'new';";
  f.put(source, deliveredSource);
  const oldGreen = await run("green"), oldFull = await run("full");
  deliver(f, f.taskId);
  commit("deliver the original ticket", source, localTest);
  // Exercise rebind when the fast confirmation cannot retain any post-red receipt.
  if (!redReads) writeFileSync(f.store.read().checkJobs.find(job => job.id === oldGreen).output, "incomplete log");

  const { tasks: [{ taskId: peerId }] } = f.call("Lead", "dispatchPlan", { requirementId, sources, tickets: [{
    key: "SHARED", developerId, title: "更新共享实现", description: "提高共享版本", risk: "high",
    riskReason: "影响多票", writes: [read, reference, peerTest], reads: [],
    verification: { acceptance: [{ id: "AC1", text: "共享版本升级" }], testWrites: [peerTest], checks: checks(peerTest, read) },
  }] });
  heartbeat(f);
  f.put(peerTest, "require('node:assert/strict').equal(require('../shared.cjs'), 2);");
  await run("red", peerId);
  f.put(read, "module.exports = 2;");
  f.put(reference, "updated");
  await run("green", peerId);
  await run("full", peerId);
  deliver(f, peerId);
  commit("deliver the peer ticket", read, reference, peerTest);
  const peer = task(peerId);
  assert.equal(peer.state, "trial");
  const { state, skipped } = round();
  assert.equal(state, "blocked");
  assert.deepEqual(skipped.map(({ taskId, cause }) => [taskId, cause]), [[f.taskId, "contract-invalid"]]);

  const trialRecovery = diagnose();
  assert.deepEqual(trialRecovery.redInvalidations ?? [], redReads
    ? [{ checkId: "red", invalidatedBy: "read-drift", paths: [read] }] : []);
  assert.equal(trialRecovery.nextAction?.command, "rebindCommittedWork", trialRecovery.reason);
  assert.equal(trialRecovery.recovery.requiresConfirmation, true);
  assert.deepEqual(skipped[0].nextAction, trialRecovery.nextAction);
  // A ticket already handed back on a previous version can still be rebound.
  const manual = structuredClone(f.store.read());
  const lead = manual.roles.find(role => role.kind === "controller");
  f.wf.runRecovery(manual, lead, { command: "rework", args: { taskId: f.taskId,
    reason: "在原票重取证据", evidence: ["full"] } }, true);
  assert.equal(manual.tasks.find(item => item.id === f.taskId).state, "queued");
  const queued = f.wf.runRecovery(manual, lead, { command: "diagnoseTask", args: { taskId: f.taskId } }, true);
  assert.equal(queued.recovery.executable, true);
  assert.equal(queued.nextAction.command, "rebindCommittedWork");
  const manualRebind = f.wf.runRecovery(manual, lead, queued.nextAction, true);
  assert.deepEqual(manualRebind.rebind.rerunRed, redReads ? ["red"] : []);

  const recovery = trialRecovery;
  assert.equal(recovery.nextAction?.command, "rebindCommittedWork", recovery.reason);
  assert.equal(recovery.recovery.executable, true);
  const args = recovery.nextAction.args;
  assert.deepEqual(args.confirmPaths, [localTest, source]);
  const deliveredDigest = fileSha256(f.root, read);
  assert.deepEqual(args.confirmReadDrift, { [read]: deliveredDigest, [reference]: fileSha256(f.root, reference) });
  const rebind = options => f.call("Lead", "rebindCommittedWork", options);
  const { confirmReadDrift, ...withoutRead } = args;
  assert.throws(() => rebind(withoutRead), /confirmReadDrift/);
  assert.throws(() => rebind({ ...args, confirmReadDrift: { [read]: "0".repeat(64) } }), /confirmReadDrift/);
  assert.throws(() => rebind({ ...args, expectedDeliveryReportId: "stale-report" }), /交付版本/);
  assert.throws(() => rebind({ ...args, confirmPaths: [] }), /重叠文件与确认不一致/);
  assert.equal(task().state, "trial");
  assert.ok(task().candidate);
  // Simulate older records and ambiguous ownership against the same real Git bytes.
  for (const change of [
    (state, original) => { original.verification.checks.find(check => check.stage === "full").requiredArtifacts = [read]; },
    (state, original, owner) => { state.tasks.push({ ...owner, id: "second-delivery" }); },
    (state, original, owner) => { owner.baseline.branch = "different-branch"; },
    (state, original, owner) => { delete owner.reports.at(-1).manifest.files.find(item => item.file === read).sha256; },
  ]) {
    const saved = structuredClone(f.store.read());
    change(saved, saved.tasks.find(item => item.id === f.taskId), saved.tasks.find(item => item.id === peerId));
    assert.throws(() => f.wf.runRecovery(saved, lead, recovery.nextAction, true), /提交触及只读输入/);
  }
  f.put(read, "module.exports = 3;");
  assert.throws(() => rebind(args), /工作树|只读/);
  commit("a third change with no peer delivery", read);
  assert.notEqual(diagnose().nextAction?.command, "rebindCommittedWork");
  // Restore the delivered version in the fixture using another ordinary commit.
  f.put(read, "module.exports = 2;");
  commit("restore the delivered peer version", read);
  assert.throws(() => rebind(args), /expectedHead/);

  if (!redReads) {
    f.put(source, "module.exports = 'a different implementation';");
    commit("change the already delivered implementation", source);
    assert.deepEqual(diagnose().redInvalidations, [{ checkId: "red", invalidatedBy: "scope-overlap", paths: [source] }]);
    f.put(source, deliveredSource);
    commit("restore the exact delivered implementation", source);
  }
  const next = diagnose().nextAction;
  const rebound = f.call("Lead", next.command, next.args, "rebind-delivered-once");
  assert.deepEqual(f.call("Lead", next.command, next.args, "rebind-delivered-once"), rebound);
  assert.equal(rebound.state, "applied");
  assert.equal(rebound.rebind.invalidatedBy, redReads ? "read-drift" : undefined);
  assert.deepEqual(rebound.rebind.confirmedReadDrift, args.confirmReadDrift);
  assert.equal(rebound.rebind.returnedReportId, args.expectedDeliveryReportId);
  assert.deepEqual(rebound.rerunChecks, redReads ? ["red", "green", "full"] : ["green", "full"]);
  if (!redReads) assert.ok(rebound.preservedChecks.includes(red));
  const delivery = rebound.rebind.checkInputDrift.find(item => item.path === read).delivery;
  assert.equal(delivery.taskId, peerId);
  assert.equal(delivery.reportId, peer.reports.at(-1).id);
  assert.equal(delivery.sha256, deliveredDigest);
  heartbeat(f);
  assert.equal(task().state, "rework", task().waitReason);
  assert.deepEqual(task().reads, [reference, read]);
  assert.throws(() => f.call("Dev", "report", { taskId: f.taskId, summary: "尝试复用旧回执", dimensions }),
    /仍有效的程序检查/);
  const newRed = redReads ? await run("red") : red;
  const green = await run("green"), full = await run("full");
  if (redReads) {
    assert.notEqual(newRed, red);
    const diagnostics = f.store.read().checkJobs.find(job => job.id === newRed).receipt.redProofDiagnostics;
    assert.equal(diagnostics.redObservedImplementation[read], deliveredDigest);
    assert.equal(diagnostics.baselineHead, rebound.rebind.redBaselineHead);
  }
  assert.notEqual(green, oldGreen);
  assert.notEqual(full, oldFull);
  deliver(f, f.taskId);
  assert.deepEqual(task().reports.at(-1).checks.map(item => item.jobId), [newRed, green, full]);
  assert.deepEqual(task(peerId).reports, peer.reports);
  const checklist = round();
  assert.equal(checklist.state, "ready");
  assert.deepEqual(checklist.steps.map(item => item.taskId), [f.taskId, peerId]);
  const accepted = f.call("ui", "closeRound", { requirementId, reviewId: checklist.reviewId, evidence: "已试用两票行为" });
  assert.deepEqual(accepted.accepted.map(item => item.taskId), [f.taskId, peerId]);
}

test("round acceptance preserves red when peer drift changes only references or another check's inputs",
  t => verifyPeerReadRecovery(t, false));
test("round acceptance reruns red when peer drift changes its frozen input",
  t => verifyPeerReadRecovery(t, true));

test("committed ticket red replays only its implementation while a later ticket keeps its changes in the same file", async t => {
  const initial = "exports.local = 'old';\n" + "// unchanged\n".repeat(12) + "exports.peer = 'old';\n";
  const recipes = checks(localTest, source);
  const full = recipes.find(check => check.stage === "full");
  full.inputs.push(peerTest);
  full.argv = ["node", "-e", "require('./" + localTest + "'); require('./" + peerTest + "');"];
  const f = await fixture(t, "AssertionError", { implementation: initial, checks: recipes,
    initialFiles: { "widen.txt": "initially outside the ticket", [peerTest]: "module.exports = true;" } });
  const task = id => f.store.read().tasks.find(item => item.id === id);
  const run = async (id, taskId) => {
    const job = await f.run(id, false, "Dev", taskId);
    assert.equal(job.state, "passed", job.error ?? job.receipt?.preparationError);
    return job;
  };
  const commit = (message, ...files) => {
    f.git("add", "--", ...files);
    f.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", message);
  };
  const original = task(f.taskId);
  f.put(localTest, "const v=require('../implementation.cjs'), assert=require('node:assert/strict'); console.log('peer-value='+v.peer);" +
    "if(v.peer==='breaks-local-contract') assert.equal(v.peer,'old'); assert.equal(v.local,'new');");
  const oldRed = await run("red", f.taskId);
  const delivered = initial.replace("local = 'old'", "local = 'new'");
  f.put(source, delivered);
  await run("green", f.taskId);
  await run("full", f.taskId);
  deliver(f, f.taskId);
  commit("original ticket", source, localTest);
  const ownHead = readGit(f.root, ["rev-parse", "HEAD"]).trim();
  // A controller may hand back just full even when only the delivery was committed.
  const copy = f.store.read(), lead = copy.roles.find(r => r.kind === "controller");
  const own = copy.tasks.find(row => row.id === f.taskId);
  Object.assign(own, { state: "paused", candidate: null });
  const rebind = { taskId: own.id, expectedBase: original.baseline.head, expectedHead: ownHead,
    confirmPaths: own.writes, reason: "checked exact delivery" };
  const same = f.wf.runRecovery(copy, lead, { command: "rebindCommittedWork", args: rebind }, true);
  assert.deepEqual(same.rerunRed, []);
  assert.ok(same.preservedChecks.includes(oldRed.id));
  assert.ok(!copy.checkJobs.find(j => j.id === oldRed.id).invalidated);

  const { tasks: [{ taskId: peerId }] } = f.call("Lead", "dispatchPlan", { requirementId: original.requirementId, sources, tickets: [{
    key: "LATE", developerId: original.developerId, title: "Later change", description: "Update the other export",
    risk: "high", riskReason: "shared module", writes: [source, peerTest], reads: [],
    verification: { acceptance: [{ id: "AC1", text: "peer changes" }], testWrites: [peerTest], checks: checks(peerTest, source) },
  }] });
  heartbeat(f);
  f.put(peerTest, "require('node:assert/strict').equal(require('../implementation.cjs').peer,'new');");
  await run("red", peerId);
  const both = delivered.replace("peer = 'old'", "peer = 'new'");
  f.put(source, both);
  await run("green", peerId);
  await run("full", peerId);
  deliver(f, peerId);
  commit("late ticket", source, peerTest);
  const currentHead = readGit(f.root, ["rev-parse", "HEAD"]).trim();
  const diagnostic = f.call("Lead", "diagnoseTask", { taskId: f.taskId });
  const action = diagnostic.nextAction;
  assert.equal(action?.command, "rebindCommittedWork", diagnostic.classification + " " + diagnostic.reason);
  assert.equal(action.args.expectedDeliveryReportId, task(f.taskId).reports[0].id);
  const unproven = f.store.read();
  unproven.tasks.find(t => t.id === peerId).reports = [];
  const git = { head: currentHead, branch: readGit(f.root, ["rev-parse", "--abbrev-ref", "HEAD"]).trim() };
  const missing = committedRedReplay(unproven, task(f.taskId), f.root, git, { dirtyWrites: {}, paths: [source] }, diagnostic.redInvalidations);
  assert.match(missing.blocked, /别票/);
  const result = f.call("Lead", action.command, action.args, "replay-once");
  assert.deepEqual(f.call("Lead", action.command, action.args, "replay-once"), result);
  assert.deepEqual(result.rerunRed, ["red"]);
  assert.equal(result.rebind.redReplay.deliveryCommit, ownHead);
  assert.equal(result.rebind.redReplay.targetHead, currentHead);
  assert.equal(result.rebind.redReplay.peers[0].taskId, peerId);
  heartbeat(f);
  const queuedRed = f.call("Dev", "check", { taskId: f.taskId, checkId: "red", async: true });
  const version = task(f.taskId).scheduleVersion;
  const extraTest = "e2e/incoming.cjs", extraSource = "incoming.cjs";
  const { tasks: [{ taskId: extraId }] } = f.call("Lead", "dispatchPlan", { requirementId: original.requirementId, sources, tickets: [{
    key: "INCOMING", developerId: original.developerId, title: "New request", description: "Additional behavior", risk: "high",
    riskReason: "new behavior", writes: [extraSource, extraTest], reads: [], verification: {
      acceptance: [{ id: "AC1", text: "additional behavior" }], testWrites: [extraTest], checks: checks(extraTest, extraSource) },
  }] });
  const placed = f.call("Lead", "insertSchedule", { taskId: extraId, after: [{ taskId: f.taskId, stage: "verified" }],
    reason: "schedule the incoming request after the current verification" });
  assert.deepEqual(placed.dependencies, [f.taskId]);
  assert.equal(task(f.taskId).scheduleVersion, version);
  const replay = await run("red", f.taskId);
  assert.equal(replay.id, queuedRed.jobId);
  assert.notEqual(replay.id, oldRed.id);
  assert.equal(replay.receipt.redProofDiagnostics.verdict, "valid");
  assert.equal(replay.receipt.redProofDiagnostics.replay.targetHead, currentHead);
  assert.equal(replay.receipt.redProofDiagnostics.originalRedJobId, oldRed.id);
  const altered = structuredClone(replay.receipt);
  altered.redProofDiagnostics.failureSignature = "another-assertion";
  assert.equal(redSnapshotValid(replay, altered), false);
  assert.match(readFileSync(replay.output, "utf8"), /peer-value=new/);
  assert.equal(readFileSync(f.root + "/" + source, "utf8"), both);
  assert.equal((await run("red", f.taskId)).id, replay.id);
  const snapshot = prepareRedSnapshot(replay, Date.now() + 30000);
  try {
    f.put("unrelated.txt", "a later independent commit");
    assert.equal(snapshot.statusIntact(), true);
    commit("independent change during check", "unrelated.txt");
    assert.equal(snapshot.statusIntact(), true);
    f.put(source, both + "// relevant edit");
    assert.equal(snapshot.statusIntact(), false);
    f.put(source, both);
    writeFileSync(snapshot.root + "/" + localTest, "throw Error('changed test')");
    assert.equal(snapshot.inputsIntact(), false);
  } finally { snapshot.cleanup(); }
  const updatedHead = readGit(f.root, ["rev-parse", "HEAD"]).trim();
  const widened = f.call("Lead", "reviseSchedule", { taskId: f.taskId, writes: [...original.writes, "widen.txt"],
    reason: "add the independently tracked input" });
  assert.ok(widened.invalidatedChecks.some(row => row.jobId === replay.id));
  assert.equal(task(f.taskId).redBaseline.replay.deliveryCommit, ownHead);
  const revisedRed = await run("red", f.taskId);
  assert.notEqual(revisedRed.id, replay.id);
  assert.match(readFileSync(revisedRed.output, "utf8"), /peer-value=new/);
  await run("green", f.taskId);
  await run("full", f.taskId);
  deliver(f, f.taskId);
  assert.equal(task(f.taskId).state, "trial");
  assert.equal(task(peerId).state, "trial");
  assert.equal(readGit(f.root, ["rev-parse", "HEAD"]).trim(), updatedHead);
  assert.equal(readGit(f.root, ["status", "--porcelain", "--untracked-files=no"]).trim(), "");

  // Feed two later committed trees to the same frozen worker recipe. Both retain the
  // real remote edits in the fixture; neither may manufacture a successful red receipt.
  const worker = fileURLToPath(new URL("../src/check-worker.mjs", import.meta.url));
  const attempt = (content, label) => {
    f.put(source, content);
    commit(label, source);
    const job = structuredClone(replay);
    const head = readGit(f.root, ["rev-parse", "HEAD"]).trim();
    job.redSnapshot.replay.targetHead = head;
    Object.assign(job.redSnapshot.replay.peers.find(item => item.file === source), { commit: head, sha256: fileSha256(f.root, source) });
    job.input = checkInput(f.root, original, job.check);
    const directory = mkdtempSync(path.join(path.dirname(f.root), "later-red-"));
    writeFileSync(path.join(directory, "request.json"), JSON.stringify(job));
    execFileSync(process.execPath, [worker, directory], { windowsHide: true, timeout: 30000 });
    const receipt = JSON.parse(readFileSync(path.join(directory, "result.json"), "utf8"));
    assert.equal(redSnapshotValid(job, receipt), false);
    assert.equal(readFileSync(path.join(f.root, source), "utf8"), content);
    assert.equal(readGit(f.root, ["rev-parse", "HEAD"]).trim(), head);
    return receipt.redProofDiagnostics.verdict;
  };
  assert.equal(attempt(both.replace("peer = 'new'", "peer = 'breaks-local-contract'"), "different assertion"), "red-assertion-changed");
  assert.equal(attempt(both.replace("local = 'new'", "local = 'peer replacement'"), "same hunk"), "red-patch-conflict");
});

test("red signatures bind each assertion to its original case even if the runner reorders cases", () => {
  const failure = (name, value) => "FAIL  tests/api.ts > workflow > " + name + "\nAssertionError: expected " + value;
  const a = failure("local", "1"), b = failure("peer", "2");
  assert.equal(redFailureSignature([a, b].join("\n")), redFailureSignature([b, a].join("\n")));
  assert.notEqual(redFailureSignature([a, b].join("\n")), redFailureSignature([failure("local", "2"), failure("peer", "1")].join("\n")));
});
