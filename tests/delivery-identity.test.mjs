import { reviewedDimensions } from "./helpers/evidence-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { fingerprint } from "../src/files.mjs";
import { candidateFingerprint } from "../src/quality.mjs";
import { fixture } from "./helpers/evidence-fixture.mjs";

const input = "external.txt";
const implementation = "implementation.cjs";
const testFile = "e2e/new-case.cjs";
const dimensions = Object.fromEntries(["requirements", "implementation", "system"]
  .map(axis => [axis, { state: "pass", evidence: "verified", checkIds: ["full"] }]));
const report = f => f.call("Dev", "report", { taskId: f.taskId, summary: "verified", dimensions });
const task = f => f.store.read().tasks[0];
const diagnose = f => f.call("Lead", "diagnoseTask", { taskId: f.taskId });
const evidence = (f, args = {}) => f.call("Lead", "deliveryEvidence", { taskId: f.taskId, ...args });
const commit = (f, ...files) => {
  f.git("add", "--", ...files);
  f.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "fixture delivery");
};

async function deliver(t, { external = false, legacy = false, reads = [] } = {}) {
  const checks = ["red", "green", "full", "independent"].map(stage => ({
    id: stage, stage, covers: ["AC1"],
    argv: stage === "independent" ? ["node", "-e", "require('node:assert/strict').equal(require('./implementation.cjs'),'new')"] : ["node", testFile],
    inputs: stage === "independent" ? [implementation] : [implementation, testFile, ...(external && stage === "full" ? [input] : [])],
    ...(stage === "red" && { expectedOutput: "AssertionError" }),
  }));
  const f = await fixture(t, "AssertionError", { risk: "medium", checks, reads, initialFiles: { [input]: "old" } });
  if (legacy) f.store.change(s => { delete s.tasks[0].candidateScope; });
  f.put(testFile, "require('node:assert/strict').equal(require('../implementation.cjs'),'new');");
  assert.equal((await f.run("red")).state, "passed");
  f.put(implementation, "module.exports='new';");
  assert.equal((await f.run("green")).state, "passed");
  assert.equal((await f.run("full")).state, "passed");
  report(f);
  assert.equal((await f.run("independent", false, "Lead")).state, "passed");
  assert.equal(task(f).state, "ready");
  return f;
}

function summarize(f) {
  return f.call("Lead", "summarize", { taskId: f.taskId, instructions: "Try the delivered version", decision: {
    candidate: task(f).candidate, limits: "isolated fixture", dimensions: reviewedDimensions("independent"), acceptance: [{ id: "AC1", evidence: "verified", checkIds: ["independent"] }],
  } });
}

async function commitNextTicket(f, file, contents, assertion, { sameRound = false } = {}) {
  const requirementId = sameRound ? task(f).requirementId :
    f.call("Lead", "approve", { text: "A subsequent change", source: "approved" }).id;
  const nextTest = "e2e/next-case.cjs";
  const checks = ["red", "green", "full", "independent"].map(stage => ({
    id: stage, stage, covers: ["AC1"],
    argv: stage === "independent" ? ["node", "-e", assertion] : ["node", nextTest],
    inputs: stage === "independent" ? [file] : [file, nextTest],
    ...(stage === "red" && { expectedOutput: "AssertionError" }),
  }));
  // The test and controller probe have different entry points and resolve the same project file.
  f.wf.heartbeat(f.roles.map(role => ({ id: role.name, state: "idle", pending: 0, jobs: 0 })));
  const { tasks: [{ taskId }] } = f.call("Lead", "dispatchPlan", {
    requirementId, sources: { spec: "spec.md", tickets: "tickets.md", attempts: "attempts.md" },
    tickets: [{ key: "NEXT", developerId: f.roles.find(role => role.kind === "developer").id,
      title: "Later change", description: "Verify the later change", risk: "medium", writes: [file, nextTest], reads: [],
      verification: { testWrites: [nextTest], checks, acceptance: [{ id: "AC1", text: "Later behavior" }] } }],
  });
  f.put(nextTest, assertion);
  assert.equal((await f.run("red", false, "Dev", taskId)).state, "passed");
  f.put(file, contents);
  for (const check of ["green", "full"]) assert.equal((await f.run(check, false, "Dev", taskId)).state, "passed");
  const { candidate } = f.call("Dev", "report", { taskId, summary: "later delivery", dimensions });
  assert.equal((await f.run("independent", false, "Lead", taskId)).state, "passed");
  if (sameRound) f.call("Lead", "summarize", { taskId, instructions: "Try the peer delivery", decision: {
    candidate, limits: "isolated fixture", dimensions: reviewedDimensions("independent"),
    acceptance: [{ id: "AC1", evidence: "verified", checkIds: ["independent"] }],
  } });
  commit(f, file, nextTest);
  return taskId;
}

test("a committed external check input invalidates its receipt without changing the delivered candidate", async t => {
  const f = await deliver(t, { external: true });
  const delivered = task(f);
  commit(f, implementation, testFile);
  await commitNextTicket(f, input, "new", "require('node:assert/strict').equal(require('node:fs').readFileSync('external.txt','utf8'),'new');");
  assert.equal(candidateFingerprint(f.root, delivered), delivered.candidate);
  const result = diagnose(f);
  assert.equal(result.classification, "evidence-missing");
  assert.equal(result.checkId, "full");
  assert.equal(result.contentDrift, false);
  assert.equal(evidence(f).checks.find(check => check.id === "full").reusable, false);
  assert.throws(() => summarize(f), /证据.*full/);
});

for (const explicitInput of [false, true]) {
  test(`a peer changes a delivered read; only declared check inputs need new evidence (full uses read: ${explicitInput})`, async t => {
    const f = await deliver(t, { reads: [input], external: explicitInput });
    summarize(f);
    const original = task(f);
    const jobs = original.deliveryVerification.checks.map(proof => proof.jobId);
    const round = () => f.call("Lead", "roundAcceptance", { requirementId: original.requirementId });
    commit(f, implementation, testFile);
    const ownCommit = f.call("Lead", "describeDrift", { taskId: f.taskId }).to;
    await commitNextTicket(f, input, "new", "require('node:assert/strict').equal(require('node:fs').readFileSync('external.txt','utf8'),'new');");

    const d = diagnose(f);
    assert.equal(d.nextAction?.command, "confirmCommit", d.reason);
    assert.equal(d.deliveryCommit, ownCommit);
    assert.deepEqual(d.conflicts, [input]);
    assert.deepEqual(d.rerunChecks, explicitInput ? ["full"] : []);
    if (!explicitInput) {
      const { jobId } = original.deliveryVerification.checks.find(check => check.checkId === "green");
      const job = f.store.read().checkJobs.find(job => job.id === jobId);
      const log = readFileSync(job.output);
      try {
        writeFileSync(job.output, "incomplete receipt");
        assert.deepEqual(diagnose(f).rerunChecks, ["green"]);
      } finally {
        writeFileSync(job.output, log);
      }
    }
    const { command, args } = d.nextAction;
    const confirm = overrides => f.call("Lead", command, { ...args, ...overrides });
    assert.deepEqual(round().skipped[0].nextAction.args, args);
    assert.equal(f.call("Lead", "unblock", { taskId: f.taskId, reason: "核对参考资料" }).nextAction.command, command);
    assert.throws(() => confirm({ confirmReadDrift: { [input]: "0".repeat(64) } }), /confirmReadDrift|变化/);
    f.put(input, "uncommitted");
    assert.throws(() => confirm(), /工作树|变化|只读|确认/);
    f.put(input, "new");
    const confirmed = confirm();
    assert.deepEqual(confirmed.rerunChecks, explicitInput ? ["full"] : []);
    assert.equal(task(f).candidate, original.candidate);
    assert.equal(task(f).state, "trial");
    assert.deepEqual(task(f).deliveryVerification.checks.map(proof => proof.jobId), jobs);
    if (explicitInput) {
      assert.equal(round().state, "blocked");
      const next = diagnose(f).nextAction;
      assert.equal(next.command, "rework");
      assert.deepEqual(next.args.evidence, ["full"]);
      f.call("Lead", next.command, next.args);
      f.wf.heartbeat(f.roles.map(role => ({ id: role.name, state: "idle", pending: 0, jobs: 0 })));
      const rerun = await f.run("full");
      assert.equal(rerun.state, "passed", rerun.error);
      report(f);
      summarize(f);
      const newJobs = task(f).deliveryVerification.checks.map(proof => proof.jobId);
      assert.deepEqual(newJobs, jobs.map((id, i) => original.deliveryVerification.checks[i].checkId === "full" ? rerun.id : id));
    }
    const review = round();
    assert.equal(review.state, "ready");
    assert.equal(f.call("ui", "closeRound", { requirementId: original.requirementId, reviewId: review.reviewId, evidence: "已试用" }).state, "accepted");
  });
}

test("same-round acceptance reuses unchanged checks when the peer commit precedes the reader's own commit", async t => {
  const f = await deliver(t, { reads: [input] });
  summarize(f);
  const original = task(f);
  const round = () => f.call("Lead", "roundAcceptance", { requirementId: original.requirementId });
  const peerId = await commitNextTicket(f, input, "new",
    "require('node:assert/strict').equal(require('node:fs').readFileSync('external.txt','utf8'),'new');", { sameRound: true });
  const peerHead = f.call("Lead", "describeDrift", { taskId: f.taskId }).to;
  commit(f, implementation, testFile);
  f.store.change(state => {
    state.tasks.find(item => item.id === f.taskId).resources = ["port:4174"];
    state.tasks.push({ id: "other-round-active", projectId: original.projectId, state: "assigned",
      resources: ["port:4174"], writes: [], reads: [], readScopeKnown: true });
  });
  const diagnosis = diagnose(f);
  assert.equal(diagnosis.nextAction?.command, "confirmCommit", diagnosis.reason);
  assert.notEqual(diagnosis.deliveryCommit, peerHead);
  assert.equal(diagnosis.readDeliveries[0].taskId, peerId);
  assert.equal(diagnosis.readDeliveries[0].commit, peerHead);
  assert.equal(f.store.read().tasks.find(item => item.id === peerId).state, "trial");
  assert.deepEqual(diagnosis.rerunChecks, []);
  assert.deepEqual(round().skipped[0].nextAction.args, diagnosis.nextAction.args);
  const snapshot = structuredClone(f.store.read());
  const lead = snapshot.roles.find(role => role.kind === "controller");
  f.wf.runRecovery(snapshot, lead, { command: "rework", args: {
    taskId: peerId, reason: "补验来源票的完整检查", evidence: ["full"],
  } }, true);
  assert.equal(snapshot.tasks.find(item => item.id === peerId).candidate, null);
  assert.equal(f.wf.runRecovery(snapshot, lead, diagnosis.nextAction, true).state, "applied");
  snapshot.checkJobs.find(job => job.taskId === peerId && job.check.id === "full").receipt.outputHash = "damaged";
  assert.throws(() => f.wf.runRecovery(snapshot, lead, diagnosis.nextAction, true), /工作树、交付证据或只读范围|提交触及只读输入/);
  const confirmed = f.call("Lead", "confirmCommit", diagnosis.nextAction.args);
  assert.deepEqual(confirmed.preservedChecks, original.deliveryVerification.checks.map(item => item.jobId));
  assert.equal(task(f).state, "trial");
  const review = round();
  assert.equal(review.state, "ready");
  assert.deepEqual(review.steps.map(item => item.taskId), [f.taskId, peerId]);
  assert.equal(f.call("ui", "closeRound", { requirementId: original.requirementId,
    reviewId: review.reviewId, evidence: "已集中试用" }).state, "accepted");
});

test("a historical delivery can be accepted after subsequent commits replace its writes", async t => {
  const f = await deliver(t);
  const delivered = task(f);
  commit(f, implementation, testFile);
  await commitNextTicket(f, implementation, "module.exports='later';",
    "require('node:assert/strict').equal(require(require('node:path').resolve('implementation.cjs')),'later');");
  const result = diagnose(f);
  assert.equal(result.classification, "ready");
  assert.equal(result.contentDrift, false);
  const index = evidence(f, { file: implementation });
  assert.equal(index.deliveryCommit, result.historicalCommit);
  assert.equal(index.checks.find(check => check.id === "full").reusable, false);
  assert.ok(index.checks.find(check => check.id === "full").historicalEvidence);
  assert.match(index.change.content, /module.exports='new'/);
  assert.doesNotMatch(index.change.content, /module.exports='later'/);
  const full = f.store.read().checkJobs.find(job => job.check.id === "full");
  const log = readFileSync(full.output);
  writeFileSync(full.output, "changed evidence");
  assert.throws(() => summarize(f), /证据.*full/);
  writeFileSync(full.output, log);
  const summary = summarize(f);
  assert.equal(summary.state, "awaiting_user");
  assert.equal(summary.deliveryCommit, result.historicalCommit);
  assert.equal(diagnose(f).classification, "awaiting-user");
  f.put(implementation, "module.exports='uncommitted';");
  assert.equal(diagnose(f).contentDrift, true);
  assert.throws(() => f.call("ui", "accept", { taskId: f.taskId, evidence: "tested" }), /候选/);
  f.put(implementation, "module.exports='later';");
  f.call("ui", "accept", { taskId: f.taskId, evidence: "tested original delivery" });
  assert.equal(task(f).acceptance.candidate, delivered.candidate);
  assert.equal(task(f).acceptance.deliveryCommit, result.historicalCommit);
});

test("a replaced delivery with no matching commit cannot be accepted from its manifest alone", async t => {
  const f = await deliver(t);
  f.put(implementation, "module.exports='different';");
  commit(f, implementation, testFile);
  assert.equal(diagnose(f).contentDrift, true);
  assert.throws(() => summarize(f), /候选/);
});

test("a legacy delivery keeps the exact wide fingerprint and never backfills a snapshot", async t => {
  const f = await deliver(t, { external: true, legacy: true });
  const delivered = task(f);
  assert.equal(delivered.deliveredManifest, undefined);
  assert.equal(delivered.candidate, fingerprint(f.root, [...delivered.writes, input], [], undefined, { rawPaths: [testFile] }));
  f.put(input, "changed");
  assert.notEqual(candidateFingerprint(f.root, delivered), delivered.candidate);
});
