import assert from "node:assert/strict";
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fixture, reviewedRisk } from "./helpers/evidence-fixture.mjs";
import { fileSha256 } from "../src/files.mjs";
import { scopeBaseline } from "../src/quality.mjs";
import { Workflow } from "../src/workflow.mjs";

const taskOf = f => f.store.read().tasks.find(task => task.id === f.taskId);
const argsFor = f => ({ taskId: f.taskId, expectedHead: taskOf(f).baseline.head, reason: "核对票外归属" });
const confirm = (f, args) => f.call("Lead", "confirmForeignDirty", { ...argsFor(f), ...args });
const sha = (f, file) => fileSha256(f.root, file);

test("deleting a recorded untracked scratch file allows the next check and audits the discarded baseline", async t => {
  const file = "tmp-validate.js";
  const f = await fixture(t, "AssertionError", { externalDirty: { [file]: "scratch file" } });
  const original = taskOf(f).baseline;
  const entry = original.other.find(([path]) => path === file);
  assert.ok(entry);
  unlinkSync(join(f.root, file));
  f.put(f.testFile, "require('node:assert/strict').equal(require('../implementation.cjs'), 'new');");
  const red = await f.run("red");
  assert.equal(red.state, "passed", red.error);
  assert.deepEqual(taskOf(f).baseline, { ...original, other: original.other.filter(([path]) => path !== file) });
  const audit = f.store.db.prepare("SELECT data FROM events WHERE kind='baseline-other-auto-pruned'").get();
  assert.deepEqual(JSON.parse(audit.data).removed, [entry]);
  f.put(file, "different content reappears");
  assert.throws(() => f.call("Dev", "check", { taskId: f.taskId, checkId: "red" }), /发现未归属的改动：tmp-validate.js/);
});

test("diagnosis shows a directly executable prune and explicit deletion confirmation uses the same proof", async t => {
  const f = await fixture(t, "AssertionError", { externalDirty: { "prune.js": "scratch", "confirm.js": "scratch", "diagnose.js": "scratch" } });
  unlinkSync(join(f.root, "prune.js"));
  const readonly = new Workflow(f.store, { readOnly: true });
  const diagnosis = readonly.call("Lead", "diagnoseTask", { taskId: f.taskId });
  assert.deepEqual(diagnosis.outsidePrune.missing, ["prune.js"]);
  const { command, args } = diagnosis.outsidePrune.remedy;
  assert.deepEqual(f.call("Lead", command, args).prunedOutside, ["prune.js"]);
  assert.throws(() => confirm(f, { confirmForeignDirty: { "confirm.js": { taskId: null, deleted: true } } }), /unsafe-missing-path/);
  unlinkSync(join(f.root, "confirm.js"));
  const receipt = confirm(f, { confirmForeignDirty: { "confirm.js": { taskId: null, deleted: true } } });
  assert.deepEqual(receipt.confirmed.map(item => [item.file, item.attributed]), [["confirm.js", "deleted"]]);
  unlinkSync(join(f.root, "diagnose.js"));
  assert.deepEqual(f.call("Lead", "diagnoseTask", { taskId: f.taskId }).outsidePrune.missing, ["diagnose.js"]);
  assert.equal(taskOf(f).baseline.other.length, 0);
});

test("a paused ticket can resume after a recorded scratch file disappears", async t => {
  const f = await fixture(t, "AssertionError", { externalDirty: { "resume.js": "scratch" } });
  f.call("Dev", "yieldForSchedule", { taskId: f.taskId, reason: "暂时交回原票" });
  unlinkSync(join(f.root, "resume.js"));
  assert.equal(f.call("Lead", "resumeTask", { taskId: f.taskId, reason: "沿原票恢复" }).state, "stored");
  assert.equal(taskOf(f).baseline.other.length, 0);
});

test("missing protected, tracked and claimed paths retain their old fingerprints", async t => {
  const tracked = "tracked.txt", checked = "checked.txt", claimed = "claimed.txt";
  const f = await fixture(t, "AssertionError", { initialFiles: { [tracked]: "tracked version" },
    externalDirty: { [tracked]: "dirty tracked version", [checked]: "frozen input", [claimed]: "other ticket's input" } });
  f.store.change(s => {
    const ticket = s.tasks[0];
    ticket.verification.checks.find(check => check.stage === "full").requiredArtifacts = [checked];
    s.tasks.push({ ...structuredClone(ticket), id: "next-ticket", state: "queued", writes: [claimed], verification: null, baseline: null });
  });
  for (const file of [tracked, checked, claimed]) unlinkSync(join(f.root, file));
  const baseline = taskOf(f).baseline.other;
  assert.deepEqual(new Set(baseline.map(([file]) => file)), new Set([tracked, checked, claimed]));
  assert.throws(() => f.call("Lead", "reviseSchedule", { taskId: f.taskId, pruneOutside: true, reason: "核对缺失路径" }), /发现未归属的改动/);
  const claims = Object.fromEntries([tracked, checked, claimed].map(file => [file, { taskId: null, deleted: true }]));
  assert.throws(() => confirm(f, { confirmForeignDirty: claims }), error =>
    error.rejected?.length === 3 && error.rejected.every(item => item.reason === "unsafe-missing-path"));
  f.git("add", "--", tracked);
  assert.throws(() => f.call("Lead", "reviseSchedule", { taskId: f.taskId, pruneOutside: true, reason: "核对已暂存的删除" }), /发现未归属的改动/);
  assert.deepEqual(taskOf(f).baseline.other, baseline);
});

test("one confirmed file version serves other tickets, with all unresolved files in a single diagnosis", async t => {
  const f = await fixture(t, "AssertionError", { untrackedFiles: 2 });
  const original = structuredClone(taskOf(f));
  const observer = { ...original, id: "observer", ticketKey: "OBSERVER" };
  f.store.change(s => s.tasks.push(observer));
  for (const file of ["outside-0.txt", "outside-1.txt"]) f.put(file, "changed " + file);
  const diagnose = taskId => f.call("Lead", "diagnoseTask", { taskId });
  const first = diagnose(f.taskId);
  assert.deepEqual(first.outsideOwnership.files.map(x => x.file), ["outside-0.txt", "outside-1.txt"]);
  assert.equal(f.call("Lead", first.nextAction.command, first.nextAction.args).confirmed.length, 2);
  assert.equal(diagnose(observer.id).outsideOwnership, undefined);
  f.store.change(s => { delete s.projects[0].foreignFileVersions; });
  assert.equal(diagnose(observer.id).outsideOwnership, undefined, "existing manual confirmations survive an upgrade");
  const files = ["outside-0.txt", "outside-1.txt"];
  const ownerIds = ["PEER-A", "PEER-B"];
  f.store.change(s => {
    for (const id of ownerIds) s.tasks.push({ ...structuredClone(original), id, ticketKey: id, writes: files, verification: null });
  });
  const ambiguous = diagnose(observer.id).actionRequired;
  assert.deepEqual(ambiguous.requiredOwnerByFile, Object.fromEntries(files.map(file => [file, ownerIds])));
  f.store.change(s => { for (const peer of s.tasks.filter(item => ownerIds.includes(item.id))) peer.state = "accepted"; });
  f.put("outside-0.txt", "another version");
  assert.deepEqual(diagnose(observer.id).outsideOwnership.files.map(x => x.file), ["outside-0.txt"]);
  f.store.change(s => { s.tasks.find(t => t.id === observer.id).reads.push("outside-1.txt"); });
  const protectedFile = diagnose(observer.id).outsideOwnership.files.find(item => item.file === "outside-1.txt");
  assert.equal(protectedFile.reason, "protected-input");
});

test("a verified delivery attributes only its exact bytes to other tickets, including after the writer finishes", async t => {
  const f = await fixture(t);
  const original = taskOf(f);
  const observer = { ...structuredClone(original), id: "observer", ticketKey: "OBSERVER",
    writes: ["observer.cjs", "observer.test.cjs"], verification: { ...original.verification,
      testWrites: ["observer.test.cjs"], checks: original.verification.checks.map(check => ({
        ...check, argv: ["node", "observer.test.cjs"], inputs: ["observer.cjs", "observer.test.cjs"] })) } };
  observer.baseline = scopeBaseline(f.root, observer, []);
  f.store.change(s => s.tasks.push(observer));
  f.put(f.testFile, "require('node:assert/strict').equal(require('../implementation.cjs'), 'new');");
  assert.equal((await f.run("red")).state, "passed");
  f.put("implementation.cjs", "module.exports = 'new';\n");
  for (const stage of ["green", "full"]) assert.equal((await f.run(stage)).state, "passed");
  const dimensions = Object.fromEntries(["requirements", "implementation", "system"].map(axis =>
    [axis, { state: "pass", evidence: "核对本候选和已执行检查", checkIds: ["full"] }]));
  f.call("Dev", "report", { taskId: f.taskId, summary: "已交付", dimensions });
  const diagnose = () => f.call("Lead", "diagnoseTask", { taskId: observer.id });
  assert.equal(diagnose().outsideOwnership, undefined);
  assert.equal(f.store.read().projects[0].foreignFileVersions["implementation.cjs"].sha256, sha(f, "implementation.cjs"));
  f.store.change(s => { s.tasks.find(t => t.id === f.taskId).state = "accepted"; });
  assert.equal(diagnose().outsideOwnership, undefined);
  f.put("implementation.cjs", "module.exports = 'new';\r\n");
  assert.equal(diagnose().outsideOwnership.file, "implementation.cjs");
});

test("strict confirmation persists the successful members of a mixed batch and supports retry", async t => {
  const f = await fixture(t, "AssertionError", { initialFiles: { "vanished.txt": "tracked" } });
  const files = ["one.txt", "two.txt", "three.txt"];
  for (const file of files) f.put(file, file);
  const claims = Object.fromEntries(files.map(file => [file, { taskId: null, sha256: sha(f, file) }]));
  claims["vanished.txt"] = { taskId: null, sha256: sha(f, "vanished.txt") };
  claims["never-dirty.txt"] = claims["one.txt"];
  unlinkSync(join(f.root, "vanished.txt"));
  f.put("three.txt", "changed");
  const result = confirm(f, { confirmForeignDirty: claims });
  assert.equal(result.state, "stored");
  assert.deepEqual(result.confirmed.map(item => item.file), files.slice(0, 2));
  assert.equal(result.rejected[0].reason, "sha-mismatch");
  assert.equal(result.rejected[0].expected, sha(f, "three.txt"));
  assert.deepEqual(result.rejected.map(item => item.reason), ["sha-mismatch", "vanished", "not-dirty"]);
  assert.deepEqual(Object.keys(taskOf(f).baseline.confirmedForeignDirty), files.slice(0, 2));
  assert.equal(confirm(f, { confirmForeignDirty: { "one.txt": claims["one.txt"] } }).confirmed.length, 1);
});

test("ownership confirmation samples live bytes and preserves frozen inputs", async t => {
  const f = await fixture(t);
  const file = "peer.txt";
  function addPeer(id) {
    f.store.change(s => s.tasks.push({ ...structuredClone(taskOf(f)), id, ticketKey: id,
      state: "assigned", writes: [file], admittedAt: undefined, verification: null, assignee: "other" }));
  }
  addPeer("PEER");
  f.put(file, "first");
  const diagnosis = f.call("Lead", "diagnoseTask", { taskId: f.taskId });
  assert.ok(diagnosis.outsideOwnership.snapshotAt > 0);
  assert.deepEqual(diagnosis.nextAction.args.confirmByOwnership, { [file]: { taskId: "PEER" } });
  f.put(file, "edited after diagnosis");
  assert.throws(() => confirm(f, { confirmByOwnership: { [file]: { taskId: "wrong" } } }),
    error => error.rejected?.[0].reason === "unknown-owner" && error.rejected[0].candidates[0].taskId === "PEER");
  const receipt = f.call("Lead", diagnosis.nextAction.command, diagnosis.nextAction.args);
  assert.equal(receipt.confirmed[0].sha256, sha(f, file));
  const event = f.store.db.prepare("SELECT data FROM events WHERE kind='baseline-foreign-ownership-confirmed' ORDER BY seq DESC LIMIT 1").get();
  assert.equal(JSON.parse(event.data).mode, "ownership");
  f.put(file, "edited again");
  assert.notEqual(f.call("Lead", "diagnoseTask", { taskId: f.taskId }).outsideOwnership?.file, file);
  f.store.change(s => { s.tasks.find(task => task.id === "PEER").state = "accepted"; });
  assert.equal(f.call("Lead", "diagnoseTask", { taskId: f.taskId }).outsideOwnership.file, file);
  f.put("implementation.cjs", "module.exports = 'edited';");
  assert.throws(() => confirm(f, { confirmForeignDirty: { "implementation.cjs": { taskId: null, sha256: sha(f, "implementation.cjs") } } }),
    error => error.rejected?.[0].reason === "protected-input");
  const schema = f.call("Lead", "schema", { command: "confirmForeignDirty" });
  assert.ok(schema.fields.confirmByOwnership);
  assert.ok(schema.fields.byTask);
});

test("diagnosis offers each possible owner and byTask covers more than twenty outside files", async t => {
  const f = await fixture(t);
  const files = Array.from({ length: 21 }, (_, index) => `peer-${index}.txt`);
  for (const file of files) f.put(file, file);
  f.store.change(s => {
    for (const [id, writes] of [["A", files], ["B", [files[0]]]]) {
      s.tasks.push({ ...structuredClone(taskOf(f)), id, ticketKey: id,
        state: "assigned", writes, admittedAt: undefined, verification: null, assignee: id });
    }
  });
  const diagnosis = f.call("Lead", "diagnoseTask", { taskId: f.taskId });
  assert.deepEqual(diagnosis.actionRequired.choices.map(choice => choice.taskId), ["A", "B"]);
  assert.ok(diagnosis.actionRequired.snapshotStaleMs >= 0);
  const receipt = confirm(f, { byTask: { A: true } });
  assert.equal(receipt.confirmed.length, files.length);
  assert.ok(receipt.confirmed.every(item => item.taskId === "A" && item.mode === "ownership"));
});

test("trial ticket pauses before renewing a stale confirmation for a peer in trial", async t => {
  const f = await fixture(t);
  const file = "peer.txt";
  const peerId = "PEER";
  f.put(file, "first draft");
  f.store.change(s => {
    s.tasks.push({ ...structuredClone(taskOf(f)), id: peerId, ticketKey: peerId,
      state: "assigned", writes: [file], verification: null, assignee: "other" });
  });
  assert.equal(confirm(f, { confirmForeignDirty: { [file]: { taskId: peerId, sha256: sha(f, file) } } }).state, "stored");
  f.put(f.testFile, "require('node:assert/strict').equal(require('../implementation.cjs'), 'new');");
  assert.equal((await f.run("red")).state, "passed");
  f.put("implementation.cjs", "module.exports = 'new';");
  assert.equal((await f.run("green")).state, "passed");
  assert.equal((await f.run("full")).state, "passed");
  const dimensions = Object.fromEntries(["requirements", "implementation", "system"]
    .map(name => [name, { state: "pass", evidence: "核对候选和真实检查", checkIds: ["full"] }]));
  const report = f.call("Dev", "report", { taskId: f.taskId, summary: "实现已就绪", dimensions });
  f.wf.heartbeat(f.roles.map(role => ({ id: role.name, state: "idle", pending: 0, jobs: 0 })));
  f.call("Review", "inbox");
  f.call("Review", "review", { taskId: f.taskId, candidate: report.candidate, verdict: "pass",
    findings: "核对实际检查", dimensions, riskAssessment: reviewedRisk });
  f.call("Lead", "summarize", { taskId: f.taskId, instructions: "按票面试用",
    decision: { candidate: report.candidate, limits: "无", riskNote: "已核对审查与回执",
      acceptance: [{ id: "AC1", evidence: "核对 full", checkIds: ["full"] }] } });
  f.put(file, "delivered draft");
  f.store.change(s => { s.tasks.find(task => task.id === peerId).state = "trial"; });

  const diagnosis = f.call("Lead", "diagnoseTask", { taskId: f.taskId });
  assert.equal(diagnosis.state, "trial");
  assert.deepEqual(diagnosis.outsideOwnership.candidates, [{ taskId: peerId, ticketKey: peerId, state: "trial" }]);
  assert.equal(diagnosis.outsideOwnership.canConfirmNow, false);
  assert.equal(diagnosis.nextAction?.command, "rework");
  assert.equal(diagnosis.nextAction.args.taskId, f.taskId);
  assert.equal(diagnosis.nextAction.args.adjustScope, true);
  assert.equal(diagnosis.afterStop?.command, "confirmForeignDirty");
  assert.throws(() => f.call("Lead", diagnosis.afterStop.command, diagnosis.afterStop.args),
    error => error.nextAction?.command === "rework" && error.nextAction.args.adjustScope === true);

  assert.equal(f.call("Lead", diagnosis.nextAction.command, diagnosis.nextAction.args).state, "paused");
  const retry = f.call("Lead", "diagnoseTask", { taskId: f.taskId }).nextAction;
  assert.equal(retry?.command, "confirmForeignDirty");
  const receipt = f.call("Lead", retry.command, retry.args);
  assert.deepEqual(receipt.confirmed.map(({ file, taskId }) => ({ file, taskId })), [{ file, taskId: peerId }]);
});
