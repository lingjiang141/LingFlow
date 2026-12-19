import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { implementationFingerprint } from "../src/files.mjs";
import { captureRedDelivery, readRedDelivery } from "../src/red-delivery-snapshot.mjs";
import { redEvidence, redSnapshotSpec, redSnapshotValid } from "../src/red-evidence.mjs";
import { prepareRedSnapshot } from "../src/red-snapshot.mjs";
import { fixture } from "./helpers/evidence-fixture.mjs";

const digest = value => createHash("sha256").update(value).digest("hex");
const receipt = (file, bytes) => ({ file, taskId: "upstream", reportId: "report", sha256: digest(bytes) });
const delivered = "module.exports = 'delivered';\r\n";
const candidate = "module.exports = 'candidate';\r\n";

function sample() {
  mkdirSync(".validation", { recursive: true });
  const directory = realpathSync(mkdtempSync(path.resolve(".validation/delivery-red-")));
  const root = path.join(directory, "project");
  mkdirSync(root);
  const task = { testMode: true, writes: ["a", "test"], verification: { testWrites: ["test"] } };
  const put = (file, bytes) => writeFileSync(path.join(root, file), bytes);
  put("a", delivered);
  return { root, directory, task, put };
}

test("red capture only pins trial implementation, deduplicates bytes and preserves the prior delivery across widening", () => {
  const f = sample();
  const { task, root } = f;
  const source = { ...receipt("a", delivered), unexpected: delivered };
  const rows = [source, receipt("test", "ignored"), receipt("outside", "ignored")];
  assert.deepEqual(captureRedDelivery(f, root, { ...task, testMode: false }, rows), []);
  assert.deepEqual(readdirSync(f.directory), ["project"]);
  const first = captureRedDelivery(f, root, task, rows);
  assert.equal(first.length, 1);
  assert.deepEqual(Object.keys(first[0]).sort(), ["archive", "file", "reportId", "sha256", "taskId"]);
  assert.equal(readRedDelivery(first[0]).toString(), delivered);
  task.redBaseline = { deliveries: first };
  task.writes.push("b");
  f.put("a", candidate);
  f.put("b", delivered);
  const both = captureRedDelivery(f, root, task, [source, receipt("b", delivered)]);
  assert.equal(both.length, 2);
  assert.deepEqual(both[0], first[0]);
  assert.equal(both[1].archive, first[0].archive);
  assert.equal(readRedDelivery(both[0]).toString(), delivered);
  assert.deepEqual(readdirSync(path.dirname(both[0].archive)), [source.sha256]);
  assert.throws(() => captureRedDelivery(f, root, task, [receipt("a", candidate)]), /覆盖冻结/);
});

test("capture rejects changed raw bytes, unsafe storage, forged provenance and damaged archives", () => {
  const f = sample();
  const { task, root } = f;
  const source = receipt("a", delivered);
  const capture = row => captureRedDelivery(f, root, task, [row]);
  assert.throws(() => capture(receipt("a", delivered.replace("\r", ""))), /字节不一致/);
  assert.throws(() => capture({ ...source, reportId: "" }), /交付回执/);
  assert.throws(() => capture({ ...source, sha256: null }), /SHA-256/);
  assert.throws(() => capture({ ...source, file: "a/../test" }), /越界路径/);
  assert.throws(() => captureRedDelivery({ directory: root }, root, task, [source]), /项目以外/);
  const [entry] = capture(source);
  assert.throws(() => readRedDelivery({ ...entry, archive: path.join(root, "a") }), /路径无效/);
  writeFileSync(entry.archive, candidate);
  assert.throws(() => readRedDelivery(entry), /哈希不符/);
  assert.throws(() => capture(source), /哈希不符/);
});

test("isolated red overlays tracked and new delivered files, binding raw observations and leaving the worktree intact", async t => {
  const f = await fixture(t, "AssertionError", { initialFiles: { "other.cjs": "untouched" } });
  const task = f.store.read().tasks.find(row => row.id === f.taskId);
  const tracked = "implementation.cjs", extra = "new/extra.cjs";
  task.testMode = true;
  task.writes.push(extra, "other.cjs");
  f.put(tracked, delivered);
  f.put(extra, delivered);
  task.deliveryInputs = [receipt(tracked, delivered), receipt(extra, delivered)];
  const deliveries = captureRedDelivery(f.store, f.root, task, task.deliveryInputs);
  task.redBaseline = { head: task.baseline.head, deliveries, ...implementationFingerprint(f.root, task) };
  const check = task.verification.checks.find(row => row.stage === "red");
  assert.equal(redSnapshotSpec({ ...task, testMode: false }, check), null);
  assert.equal(redSnapshotSpec({ ...task, redBaseline: undefined }, check), null);
  assert.throws(() => redSnapshotSpec({ ...task, deliveryInputs: [task.deliveryInputs[0]] }, check), /交付/);
  assert.throws(() => redSnapshotSpec({ ...task, deliveryInputs: task.deliveryInputs.map(pin =>
    ({ ...pin, reportId: "other" })) }, check), /交付/);
  const isolated = { ...check, redMode: "auto-revert" };
  assert.equal(redSnapshotSpec({ ...task, testMode: false }, isolated).deliveries, undefined);
  const redSnapshot = redSnapshotSpec(task, check);
  assert.deepEqual(redSnapshotSpec(task, isolated), redSnapshot);
  f.put(tracked, candidate);
  f.put(extra, candidate);
  f.put(f.testFile, "assertion");
  const job = { root: f.root, check, files: task.writes, rawPaths: [f.testFile], redSnapshot,
    ...redEvidence(f.root, task, check, task.redBaseline.sources) };
  const prepare = snapshot => prepareRedSnapshot({ ...job, redSnapshot: snapshot }, Date.now() + 30000);
  const snapshot = prepare(redSnapshot);
  try {
    for (const file of [tracked, extra]) {
      assert.equal(readFileSync(path.join(snapshot.root, file), "utf8"), delivered);
      assert.equal(snapshot.observed[file], digest(delivered));
      assert.equal(readFileSync(path.join(f.root, file), "utf8"), candidate);
    }
    assert.equal(snapshot.inputsIntact(), true);
    assert.equal(snapshot.statusIntact(), true);
    const proof = { redProofDiagnostics: { mode: "auto-revert", baselineHead: redSnapshot.head,
      redObservedImplementation: snapshot.observed, implementationFingerprint: snapshot.actualSources,
      inputsIntact: true, worktreeCleanAfter: true } };
    assert.equal(redSnapshotValid(job, proof), true);
    assert.equal(redSnapshotValid(job, proof, { ...redSnapshot, deliveries: [] }), false);
    const altered = structuredClone(proof);
    altered.redProofDiagnostics.redObservedImplementation[extra] = digest(candidate);
    assert.equal(redSnapshotValid(job, altered, redSnapshot, [tracked]), false);
    writeFileSync(path.join(snapshot.root, f.testFile), "mutated test");
    assert.equal(snapshot.inputsIntact(), false);
    writeFileSync(path.join(snapshot.root, f.testFile), "assertion");
    assert.equal(snapshot.inputsIntact(), true);
    writeFileSync(path.join(snapshot.root, extra), candidate);
    assert.equal(snapshot.inputsIntact(), false);
  } finally { snapshot.cleanup(); }
  assert.equal(existsSync(snapshot.root), false);
  assert.throws(() => prepare({ ...redSnapshot, deliveries: [{ ...deliveries[0], file: f.testFile }] }), /非测试文件/);
  assert.throws(() => prepare({ ...redSnapshot, deliveries: [] }), /实现写集指纹不符/);
  f.put(f.testFile, "different assertion");
  assert.throws(() => prepare(redSnapshot), /测试字节/);
  writeFileSync(deliveries[0].archive, candidate);
  assert.throws(() => prepare(redSnapshot), /哈希不符/);
});

test("a derived red reuses historical worktree evidence, then rechecks changed tests on the delivery without restoring live code", async t => {
  const file = "implementation.cjs", example = "e2e/new-case.cjs";
  const checks = ["green", "full"].map(stage => ({ id:stage, stage, inputs:[example, file],
    argv:["node", example], covers:["AC1"], ...(stage === "green" && { deriveRed:true, redExpectedOutput:"AssertionError" }) }));
  const f = await fixture(t, "AssertionError", { checks });
  f.put(file, delivered);
  f.put(example, "require('node:assert/strict').equal(require('../implementation.cjs'),'candidate');");
  // Simulate the pre-upgrade worker. Its red ran directly on the delivered worktree.
  f.store.change(s => {
    const task = s.tasks[0];
    task.redBaseline = { head:task.baseline.head, writes:task.writes, ...implementationFingerprint(f.root, task) };
  });
  const first = await f.run("green-red");
  assert.equal(first.state, "passed");
  assert.equal(first.redSnapshot, undefined);
  f.store.change(s => {
    s.requirements[0].testMode = true;
    const task = s.tasks[0];
    task.testMode = true;
    task.deliveryInputs = [receipt(file, delivered)];
    task.redBaseline.deliveries = captureRedDelivery(f.store, f.root, task, task.deliveryInputs);
  });
  f.put(file, candidate);
  assert.equal((await f.run("green-red")).id, first.id);
  f.put(example, "require('node:assert/strict').deepEqual([require('../implementation.cjs')],['candidate']);");
  const second = await f.run("green-red", true);
  assert.notEqual(second.id, first.id);
  assert.equal(second.state, "passed", second.error ?? second.receipt?.launchError);
  assert.equal(second.check.redMode, undefined);
  assert.equal(second.receipt.redProofDiagnostics.redObservedImplementation[file], digest(delivered));
  assert.equal(readFileSync(path.join(f.root,file),"utf8"),candidate);
  assert.equal((await f.run("green")).state, "passed");
  const state = f.store.read(), task = state.tasks[0];
  delete state.checkJobs.find(j => j.id === second.id).redSnapshot;
  assert.equal(f.wf.validCheck(state,task,second.check,second.id),undefined);
  writeFileSync(second.redSnapshot.deliveries[0].archive,candidate);
  f.put(example, "require('node:assert/strict').equal(require('../implementation.cjs'),'must fail');");
  const corrupted = await f.run("green-red");
  assert.equal(corrupted.state, "failed");
  assert.match(corrupted.receipt.launchError,/哈希不符/);
  assert.equal(readFileSync(path.join(f.root,file),"utf8"),candidate);
});
