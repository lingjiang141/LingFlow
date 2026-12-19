import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import path from "node:path";
import { fixture, reviewedDimensions } from "./helpers/evidence-fixture.mjs";
import { gitState } from "../src/quality.mjs";
import { sharedReadHandoff, sharedInputReview } from "../src/shared-inputs.mjs";
import { fileSha256 } from "../src/files.mjs";
import { prepareRedSnapshot } from "../src/red-snapshot.mjs";

const shared = "implementation.cjs";
const delivered = "module.exports = 'new';\r\n";
const dimensions = Object.fromEntries(["requirements", "implementation", "system"].map(axis =>
  [axis, { state: "pass", evidence: "已验证共享实现", checkIds: ["full"] }]));

test("preparation diagnostics identify unshared source siblings from the matching delivery only", () => {
  const receipt = { file: "route.ts", taskId: "upstream", reportId: "reviewed", sha256: "a".repeat(64) };
  const files = ["route.ts", "db.ts", "db.test.ts"].map(file => ({ file }));
  const peer = { id: "upstream", projectId: "p", writes: files.map(item => item.file),
    verification: { testWrites: ["db.test.ts"] }, reports: [{ id: "reviewed", manifest: { files } }] };
  const task = { projectId: "p", writes: ["web.ts"], sharedInputs: [receipt] };
  const job = { redSnapshot: { sharedInputs: [{ file: receipt.file, sha256: receipt.sha256 }] },
    receipt: { redProofDiagnostics: { verdict: "preparation-failed" } } };
  assert.deepEqual(sharedInputReview({ tasks: [peer] }, task, job).unsharedSources, ["db.ts"]);
  assert.equal(task.sharedInputs.length, 1);
  job.redSnapshot.sharedInputs[0].sha256 = "b".repeat(64);
  assert.equal(sharedInputReview({ tasks: [peer] }, task, job), undefined);
});

test("a persisted pendingCommit wait resumes on heartbeat and the whole round reaches user trial on the original Git head", async t => {
  const f = await fixture(t, "AssertionError", { risk: "medium", externalDirty: { "tmp-validate.js": "// unrelated\n" } });
  const task = id => f.store.read().tasks.find(row => row.id === id);
  const writer = task(f.taskId);
  const heartbeat = () => f.wf.heartbeat(f.roles.map(role => ({ id: role.name, state: "idle", pending: 0, jobs: 0 })));
  f.put(f.testFile, "require('node:assert/strict').equal(require('../implementation.cjs'), 'new');");
  assert.equal((await f.run("red")).state, "passed");
  f.put(shared, delivered);
  for (const stage of ["green", "full"]) assert.equal((await f.run(stage)).state, "passed");
  const report = f.call("Dev", "report", { taskId: writer.id, summary: "已交付", dimensions });
  assert.equal((await f.run("independent", false, "Lead")).state, "passed");
  const { taskId } = f.call("Lead", "dispatch", { developerId: writer.developerId, requirementId: writer.requirementId,
    title: "核对交付文件", description: "检查实现与新增测试", risk: "low", readOnly: true, writes: [], reads: [shared, f.testFile] });
  assert.equal(task(taskId).state, "queued");
  f.wf.heartbeat(f.roles.map(role => ({ id: role.name, state: role.name === "Dev" ? "offline" : "idle", pending: 0, jobs: 0 })));
  f.call("Lead", "summarize", { taskId: writer.id, instructions: "试用新行为", decision: {
    candidate: report.candidate, limits: "隔离测试", dimensions: reviewedDimensions("independent"),
    acceptance: [{ id: "AC1", evidence: "核对通过", checkIds: ["independent"] }],
  } });
  assert.equal(task(taskId).state, "queued");
  assert.ok(!f.store.read().notices.some(notice => notice.taskId === taskId && notice.roleId === writer.developerId));
  // An old queue row has no assignment, baseline, or handoff receipt yet.
  f.store.change(s => {
    const queued = s.tasks.find(row => row.id === taskId);
    queued.scopeConflict = { kind: "read/write", pendingCommit: true,
      taskId: writer.id, paths: [shared], nextAction: { command: "inspect", args: { taskId: writer.id } } };
  });
  const legacy = f.call("Lead", "diagnoseTask", { taskId });
  assert.equal(legacy.classification, "waiting-admission");
  assert.notEqual(legacy.nextAction?.command, "inspect");
  const before = gitState(f.root);
  // A temporary edit, including an EOL-only one, cannot become the reader's baseline.
  f.put(shared, delivered.replace("\r\n", "\n"));
  heartbeat();
  assert.equal(task(taskId).state, "queued");
  const blocked = f.call("Lead", "diagnoseTask", { taskId });
  assert.deepEqual(blocked.scopeConflict.paths, [shared]);
  assert.equal(blocked.nextAction.args.taskId, writer.id);
  f.put(shared, delivered);
  heartbeat();
  const reader = task(taskId);
  assert.equal(reader.state, "assigned", reader.waitReason);
  assert.deepEqual(reader.sharedInputs.map(row => row.file).sort(), [f.testFile, shared].sort());
  const inbox = f.call("Dev", "inbox");
  assert.ok(inbox.notices.some(notice => notice.taskId === taskId));
  assert.deepEqual(inbox.tasks.find(row => row.id === taskId).sharedInputs, reader.sharedInputs);

  // Corrupt or ambiguous historical evidence must not release the same dirty files.
  function admission(change) {
    const state = structuredClone(f.store.read());
    change(state, state.tasks.find(row => row.id === writer.id));
    return sharedReadHandoff(state, reader, f.root, () => gitState(f.root, reader));
  }
  assert.match(admission((s, peer) => { delete peer.reports.at(-1).manifest.files.find(row => row.file === shared).sha256; }).conflict.message, /字节凭证/);
  assert.match(admission((s, peer) => { s.tasks.push({ ...peer, id: "ambiguous-writer" }); }).conflict.message, /多个/);
  const historical = admission((s, peer) => {
    const older = structuredClone(peer);
    older.id = "previous-writer";
    const previous = older.reports.at(-1);
    previous.at -= 1000;
    previous.manifest.files = [{ ...previous.manifest.files.find(row => row.file === shared), sha256: "0".repeat(64) }];
    s.tasks.unshift(older);
  });
  assert.deepEqual(historical.inputs, reader.sharedInputs);
  assert.match(admission((s, peer) => { peer.controllerEvidence.candidate = "old"; }).conflict.message, /主控/);
  assert.match(admission((s, peer) => { peer.baseline.branch = "other"; }).conflict.message, /分支/);
  f.put(shared, "module.exports = 'changed';");
  assert.equal(f.call("Lead", "diagnoseTask", { taskId }).classification, "contract-invalid");
  const reportReader = () => f.call("Dev", "report", { taskId, summary: "已核对交付", dimensions, checks: [
    { command: "read shared implementation", exitCode: 0, evidence: "已核对原票版本" }] });
  assert.throws(reportReader, /共享输入/);
  f.put(shared, delivered);
  reportReader();
  f.call("Lead", "summarize", { taskId, instructions: "查看共享行为核对结果" });
  const round = f.call("Lead", "roundAcceptance", { requirementId: writer.requirementId });
  assert.equal(round.state, "ready", JSON.stringify(round.skipped));
  assert.equal(round.steps.length, 2);
  assert.equal(task(taskId).state, "trial");
  const after = gitState(f.root);
  assert.equal(after.head, writer.baseline.head);
  assert.equal(after.index, before.index);
  assert.deepEqual(after.shortStatus, before.shortStatus);
  assert.equal(readFileSync(path.join(f.root, "tmp-validate.js"), "utf8"), "// unrelated\n");
  f.git("add", "--", shared);
  assert.match(admission(() => {}).conflict.message, /暂存区/);
});

test("isolated red reproduces an untracked binary and a delivered deletion without touching the worktree", async t => {
  const f = await fixture(t, "AssertionError", { initialFiles: { "removed.txt": "previous version" } });
  const task = f.store.read().tasks.find(row => row.id === f.taskId);
  const bytes = Buffer.from([0, 13, 10, 255]);
  f.put(f.testFile, "// test");
  f.put("new.bin", bytes);
  unlinkSync(path.join(f.root, "removed.txt"));
  const sharedInputs = [{ file: "new.bin", sha256: fileSha256(f.root, "new.bin") }, { file: "removed.txt", sha256: null }];
  const snapshot = prepareRedSnapshot({ root: f.root, check: task.verification.checks[0], rawPaths: [f.testFile],
    fingerprintEol: task.baseline.fingerprintEol, files: task.writes,
    redSnapshot: { head: task.baseline.head, sources: task.baseline.sources, writes: task.writes, sharedInputs } }, Date.now() + 30000);
  try {
    assert.deepEqual(readFileSync(path.join(snapshot.root, "new.bin")), bytes);
    assert.equal(existsSync(path.join(snapshot.root, "removed.txt")), false);
    assert.equal(snapshot.observed["removed.txt"], null);
    assert.equal(snapshot.observed["new.bin"], sharedInputs[0].sha256);
    assert.equal(snapshot.statusIntact(), true);
    f.put("new.bin", Buffer.from("other"));
    assert.throws(() => snapshot.statusIntact(), /共享输入/);
  } finally { snapshot.cleanup(); }
  assert.equal(existsSync(path.join(f.root, "removed.txt")), false);
});
