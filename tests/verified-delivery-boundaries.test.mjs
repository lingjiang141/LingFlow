import assert from "node:assert/strict";
import test from "node:test";
import { fixture, reviewedDimensions } from "./helpers/evidence-fixture.mjs";

const file = "implementation.cjs";

test("a verified trial delivery preserves artifact protection and requires fresh proof before admission", async t => {
  const f = await fixture(t, "AssertionError", { risk: "medium" });
  f.store.change(s => {
    s.requirements[0].testMode = true;
    s.tasks[0].testMode = true;
  });
  f.put(f.testFile, "require('node:assert/strict').equal(require('../implementation.cjs'), 'new');");
  assert.equal((await f.run("red")).state, "passed");
  f.put(file, "module.exports = 'new';");
  for (const stage of ["green", "full"]) assert.equal((await f.run(stage)).state, "passed");
  const dimensions = Object.fromEntries(["requirements", "implementation", "system"].map(key =>
    [key, { state: "pass", evidence: "returns the new value", checkIds: ["full"] }]));
  const report = f.call("Dev", "report", { taskId: f.taskId, summary: "checked", dimensions });
  assert.equal((await f.run("independent", false, "Lead")).state, "passed");
  f.call("Lead", "summarize", { taskId: f.taskId, instructions: "verify new value", decision: {
    candidate: report.candidate, limits: "isolated", dimensions: reviewedDimensions("independent"),
    acceptance: [{ id: "AC1", evidence: "checked", checkIds: ["independent"] }],
  } });
  const state = f.store.read(), first = state.tasks[0];
  const pending = { id: "consumer", projectId: first.projectId, requirementId: first.requirementId,
    state: "queued", testMode: true, dependencies: [first.id], reads: [], writes: [] };

  await t.test("a required artifact is protected even if absent from the explicit inputs", () => {
    const consumer = { ...pending, baseline: first.baseline, verification: {
      testWrites: [], checks: [{ inputs: [], requiredArtifacts: [file] }],
    } };
    const git = f.wf.ownershipGit(state, consumer);
    assert.equal(git.matchesFileVersion(f.testFile), true);
    assert.equal(git.matchesFileVersion(file), false);
  });

  await t.test("an unused receipt from a prior scheduling pass cannot admit a ticket after unverified drift", () => {
    const check = task => f.wf.dependencyProof(state, task, first, Date.now(), receipt => {
      task.dependencyReceipts = { [first.id]: receipt };
    });
    assert.equal(check(pending), true);
    assert.ok(pending.dependencyReceipts[first.id]);
    f.put(file, "module.exports = 'changed without a report';");
    assert.equal(check({ ...pending, admittedAt: Date.now() }), true);
    assert.throws(() => check(pending), /候选|交付|回执/);
  });

  await t.test("polling a blocked ticket defers replay but always verifies live files before assignment", t => {
    f.put(file, "module.exports = 'new';");
    const proofs = t.mock.method(f.wf, "dependencyProof");
    const poll = () => f.wf.heartbeat(f.roles.map(r => ({ id: r.name, state: "idle", pending: 0, jobs: 0 })));
    const consumer = () => f.store.read().tasks.find(task => task.id === pending.id);
    f.store.change(s => {
      s.roles.find(r => r.id === first.developerId).enabled = false;
      s.tasks.push({ ...pending, dependencyReceipts: {}, developerId: first.developerId,
        title: "consumer", readOnly: true, resources: ["shared"], questions: [], reports: [] });
    });
    poll();
    assert.equal(consumer().admissionWait.current.kind, "member");
    assert.equal(proofs.mock.callCount(), 1);
    poll();
    assert.equal(proofs.mock.callCount(), 1);

    // A running check can keep the same ticket blocked after the member returns.
    const snapshot = f.store.read();
    snapshot.roles.find(r => r.id === first.developerId).enabled = true;
    snapshot.checkJobs.push({ state: "launching", check: { resources: ["shared"] } });
    f.wf.schedule(snapshot, Date.now(), { heartbeat: true });
    assert.equal(snapshot.tasks.at(-1).admissionWait.current.kind, "resource");
    assert.equal(proofs.mock.callCount(), 1);

    f.put(file, "module.exports = 'unverified';");
    f.store.change(s => { s.roles.find(r => r.id === first.developerId).enabled = true; });
    poll();
    assert.equal(proofs.mock.callCount(), 2);
    assert.equal(consumer().state, "queued");
    assert.match(consumer().waitReason, /候选|交付|回执/);
    f.put(file, "module.exports = 'new';");
    poll();
    assert.equal(proofs.mock.callCount(), 3);
    assert.equal(consumer().state, "assigned");
  });
});
