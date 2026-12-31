import test from "node:test";
import assert from "node:assert/strict";
import { fileSha256 } from "../src/files.mjs";
import { attachFileOwnership, attachReworkOwnership } from "../src/file-ownership.mjs";
import { fixture } from "./helpers/evidence-fixture.mjs";

const file = "peer.cjs", reg = "e2e/peer.cjs";
const assertion = "require('node:assert/strict').equal(require('../peer.cjs'),'new');";
const dimensions = Object.fromEntries(["requirements", "implementation", "system"]
  .map(name => [name, { state:"pass", evidence:"tested candidate", checkIds:["full"] }]));

async function parallel(t) {
  const f = await fixture(t, "AssertionError", { testMode:true, initialFiles:{[file]:"module.exports='old';"} });
  const {projectId, requirementId} = f.store.read().tasks.find(item => item.id === f.taskId);
  const member = f.call("ui", "addRole", { projectId, kind:"developer", name:"Peer" });
  const req = f.wf.request({ roleId:member.id, sessionId:"Peer", cwd:f.root });
  if (!req.bound) f.call("ui", "confirmBinding", { requestId:req.id });
  f.call("ui", "enable", { roleId:member.id, enabled:true });
  const heartbeat = () => f.wf.heartbeat(f.store.read().roles.map(role => ({id:role.name, state:"idle", pending:0, jobs:0})));
  heartbeat();
  f.call("Peer", "inbox");
  const checks = ["red","green","full"].map(stage => ({
    id:stage, stage, argv:["node",reg], inputs:[file,reg], covers:["AC1"],
    ...(stage === "red" && {expectedOutput:"AssertionError"}),
  }));
  const {tasks:[{taskId}]} = f.call("Lead", "dispatchPlan", {
    requirementId, sources:{spec:"spec.md", tickets:"tickets.md", attempts:"attempts.md"},
    tickets:[{key:"PEER", developerId:member.id, title:"Peer", description:"Peer edits", risk:"high", riskReason:"critical",
      writes:[file,reg], reads:[], verification:{testWrites:[reg], checks, acceptance:[{id:"AC1", text:"peer behavior"}]}}],
  });
  f.call("Peer", "inbox");
  f.put(reg, assertion);
  assert.equal((await f.run("red", false, "Peer", taskId)).state, "passed");
  f.put(file, "module.exports='new';");
  for (const id of ["green","full"]) assert.equal((await f.run(id, false, "Peer", taskId)).state, "passed");
  const {candidate} = f.call("Peer", "report", {taskId, summary:"tested", dimensions});
  heartbeat();
  f.call("Review", "inbox");
  f.call("Review", "review", {taskId, candidate, verdict:"changes", classification:"quality-failed", findings:"add a regression",
    dimensions:{...dimensions, implementation:{state:"issues", evidence:"missing case"}}});
  const peer = state => state.tasks.find(item => item.id === taskId);
  const observer = state => state.tasks.find(item => item.id === f.taskId);
  return {...f, peer, observer, rework() {
    f.call("Lead","rework",{taskId, evidence:["green","full"], reason:"fix new bug"});
    f.call("Peer","inbox");
    assert.equal(peer(f.store.read()).state, "rework");
    f.put(reg, assertion + " // changed");
    f.put(file, "module.exports='reworking';");
    f.put(f.testFile, assertion.replace("../peer", "../implementation"));
  }};
}

test("a returned peer candidate can change during parallel red, green, full and delivery without a controller round trip", async t => {
  const f = await parallel(t);
  f.rework();
  const state = f.store.read();
  assert.equal(f.observer(state).automationVersion, 1);
  assert.ok(f.peer(state).reworkOwnershipPin);
  const versions = state.projects[0].foreignFileVersions;
  assert.equal((await f.run("red")).state, "passed");
  const audits = () => f.store.db.prepare("select data from events where kind=?")
    .all("ownership.rework-auto-confirmed").map(event => JSON.parse(event.data));
  const [first] = audits();
  assert.equal(first.taskId, f.taskId);
  assert.equal(first.files.length, 2);
  for (const item of first.files) {
    assert.equal(item.taskId, f.peer(state).id);
    assert.equal(item.reportId, f.peer(state).reports.at(-1).id);
    assert.equal(item.previousSha256, versions[item.file].sha256);
    assert.equal(item.sha256, fileSha256(f.root, item.file));
    assert.notEqual(item.sha256, item.previousSha256);
  }
  f.put(file, "module.exports='another rework';");
  f.put("implementation.cjs", "module.exports='new';");
  for (const id of ["green","full"]) assert.equal((await f.run(id)).state, "passed");
  f.call("Dev","report",{taskId:f.taskId, summary:"tested", dimensions});
  const after = f.store.read();
  for (const path of [file,reg]) assert.deepEqual(after.projects[0].foreignFileVersions[path], versions[path]);
  assert.equal(f.peer(after).state, "rework");
  assert.equal(audits().length, 2);
  assert.equal(audits().at(-1).files.find(x => x.file === file).sha256, fileSha256(f.root, file));
  assert.deepEqual(f.observer(after).baseline.confirmedForeignDirty, f.observer(state).baseline.confirmedForeignDirty);
});

test("automatic ownership cannot outlive its exact report, assignee, scope, Git state, or unprotected input boundary", async t => {
  const f = await parallel(t);
  f.rework();
  const state = f.store.read();
  const original = f.wf.ownershipGit(state, f.observer(state));
  function evaluate(edit) {
    const s = structuredClone(state);
    const task = f.observer(s), peer = f.peer(s), project = s.projects[0];
    const git = {...original, protectedPaths:[...original.protectedPaths]};
    const holders = [peer];
    edit({s, task, peer, project, git, holders});
    attachFileOwnership(git, project, task, holders, () => new Map());
    attachReworkOwnership(git, s, project, task, holders);
    return git;
  }
  assert.equal(evaluate(() => {}).matchesFileVersion(file), true);
  const cases = {
    oldObserver: ({task}) => delete task.automationVersion,
    oldOwner: ({peer}) => delete peer.automationVersion,
    futureVersion: ({peer}) => peer.validationVersion++,
    classic: ({task}) => task.testMode = false,
    otherRequirement: ({peer}) => peer.requirementId = "another",
    ambiguous: ({holders,peer}) => holders.push({...peer, id:"also-writes"}),
    missingProof: ({peer}) => delete peer.reworkOwnershipPin,
    staleRevision: ({peer}) => peer.revision++,
    staleAssignment: ({peer}) => peer.scheduleVersion++,
    oldReport: ({peer}) => peer.reports.push({...peer.reports.at(-1), id:"newer"}),
    staleReport: ({peer}) => peer.deliveredManifest.files[file] = "0".repeat(64),
    unrecorded: ({project}) => delete project.foreignFileVersions[file],
    mismatchedVersion: ({project}) => project.foreignFileVersions[file].sha256 = "0".repeat(64),
    differentOwner: ({project}) => project.foreignFileVersions[file].taskId = "other",
    paused: ({peer}) => peer.state = "paused",
    reassigned: ({peer}) => peer.assignee = "another",
    expired: ({peer}) => peer.deliveredAt = Date.now() + 5000,
    staleSession: ({peer,s}) => s.roles.find(role => role.id === peer.developerId).enabled = false,
    disconnected: ({peer,s}) => s.roles.find(role => role.id === peer.developerId).bridgePresent = false,
    unknownDigestMode: ({peer}) => peer.baseline.fingerprintEol = "future",
    released: ({task}) => task.state = "abandoned",
    unsafeIndex: ({git}) => git.indexClean = false,
    otherCommit: ({git}) => git.head = "0".repeat(40),
    detached: ({git}) => git.branch = "HEAD",
    ownerDeny: ({peer}) => peer.scopePolicy = {deny:[file]},
    ordinaryInput: ({git}) => git.protectedPaths.push(file),
    artifact: ({task}) => task.verification.checks[0].requiredArtifacts = [file],
    upstream: ({task}) => task.sharedInputs = [{file}],
    inherited: ({task}) => task.deliveryInputs = [{file}],
  };
  for (const [name, edit] of Object.entries(cases)) {
    const git = evaluate(edit);
    assert.equal(git.matchesFileVersion(file), false, name);
    assert.equal(git.reworkOwnership, undefined, name);
    if (name === "unrecorded") assert.equal(git.hasFileVersion(file), true, "must not use new-file shortcut");
  }
  const copy = structuredClone(state);
  f.observer(copy).verification.checks[0].inputs.push(file);
  const scoped = f.wf.ownershipGit(copy, f.observer(copy));
  assert.equal(scoped.matchesFileVersion(file), false);
  assert.throws(() => f.wf.verifyScope(copy, f.observer(copy), undefined, false, scoped), /未归属|冻结/);
});

test("changes already present when the lead returns a candidate are never pinned as rework", async t => {
  const f = await parallel(t);
  f.put(file, "module.exports='unexpected';");
  f.rework();
  const state = f.store.read();
  assert.equal(f.peer(state).reworkOwnershipPin, undefined);
  assert.throws(() => f.wf.verifyScope(state, f.observer(state)), /未归属/);
});
