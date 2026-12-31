import { assertRoundDeliveryProof, intactOutput } from "./check-receipts.mjs";
import { dependencyReceiptValid } from "./dependency-receipts.mjs";
import { assertContractCurrent } from "./project-knowledge.mjs";
import { coversPath, fingerprintEol, sharedInputBytes } from "./files.mjs";
import { assertFrozenTicket, candidateFiles, snapshotFingerprint, verify } from "./quality.mjs";
import { occupiesTaskScope, releasedTaskScope } from "./task-scope.mjs";

const reviewed = task => ["trial","accepted"].includes(task.state) && !releasedTaskScope(task);
const pendingWriter = (peer,file) => !releasedTaskScope(peer) && (peer.state === "queued"
  ? coversPath(peer.retainedWrites ?? [],file)
  : (occupiesTaskScope(peer) || ["waiting_batch","ready","changes_requested"].includes(peer.state)) &&
    coversPath(peer.writes,file));
const currentReport = task => task.reports?.findLast(r => r.revision === task.revision && r.candidate === task.candidate);
// candidateFiles records raw SHA-256 for frozen testWrites. In older reports
// this is the only byte-exact digest. Never substitute a normalized source hash.
const rawDigest = (task,row) => row?.sha256 ?? (row && coversPath(task.verification.testWrites,row.file)
  ? task.deliveredManifest?.files?.[row.file] : undefined);
const stable = (task,git) => git.indexClean && git.branch !== "HEAD" && task.baseline?.branch === git.branch &&
  task.baseline.head === git.head && task.baseline.fingerprintEol === fingerprintEol;

// Report-time files identify a specific candidate. A path in a previous write set
// or a controller's ownership acknowledgement alone is never evidence of its bytes.
export function deliveryLookup(state, consumer, git, { historical = false } = {}) {
  const project = state.projects.find(p => p.id === consumer.projectId);
  const checked = new Map();
  const peers = state.tasks.filter(t => t.projectId === consumer.projectId && t.id !== consumer.id && !releasedTaskScope(t));
  function proof(task) {
    if (checked.has(task.id)) return checked.get(task.id);
    const report = currentReport(task), manifest = task.deliveredManifest;
    verify(reviewed(task) && stable(task,git) && task.candidateScope === 2 && report?.manifest?.head === git.head &&
      task.controllerEvidence?.candidate === task.candidate && manifest?.reportId === report.id &&
      manifest.revision === task.revision && manifest.head === git.head && manifest.files &&
      snapshotFingerprint(manifest.files) === task.candidate, "contract-invalid", "无法核对同一基线的已汇总交付：" + task.ticketKey);
    assertFrozenTicket(project.root, {...task}, git, state.plans?.find(p => p.id === task.planId));
    assertContractCurrent(state,task);
    assertRoundDeliveryProof(state,task);
    const ids = task.deliveryVerification.checks.map(c => c.jobId);
    if (task.batchId) {
      const batch = task.deliveryVerification.batch;
      const job = state.checkJobs.find(j => j.id === task.batchReceiptId);
      verify(job && job.batchId === task.batchId && job.taskIds?.includes(task.id) && job.state === "passed" &&
        !job.invalidated && !job.receipt?.environmentFailure && batch?.jobId === job.id &&
        batch.outputHash === job.receipt?.outputHash && intactOutput(job), "evidence-missing", "累计交付证据不完整");
      ids.push(job.id);
    }
    const result = {report, ids};
    checked.set(task.id,result);
    return result;
  }
  function lookup(file) {
    if (!consumer.testMode || !git.indexClean || !git.dirty.includes(file)) return;
    const claims = peers.filter(p => coversPath(p.writes,file));
    if (peers.some(t => pendingWriter(t,file))) return;
    const versions = claims.filter(reviewed).map(task => ({task,report:currentReport(task)}))
      .filter(v => v.report?.manifest?.files?.some(row => row.file === file))
      .sort((a,b) => b.report.at - a.report.at);
    const latest = versions[0];
    if (!latest || versions[1]?.report.at === latest.report.at) return;
    const {task,report} = latest;
    const known = project.foreignFileVersions?.[file];
    const sha256 = rawDigest(task,report.manifest.files.find(row => row.file === file));
    // A new scoped round can inherit an exact reviewed version. Acceptance
    // and dependency stage are separate, and never advance on a file handoff.
    const crossTrial = task.state === "trial" && task.testMode === true &&
      (historical || consumer.scopePolicy) && [task, consumer].every(ticket => state.requirements?.some(req =>
        req.id === ticket.requirementId && req.projectId === ticket.projectId && req.testMode === true));
    if (!sha256 || known && (known.taskId !== task.id || known.sha256 !== sha256 ||
        known.head !== git.head || known.branch && known.branch !== git.branch) ||
        task.requirementId !== consumer.requirementId && task.state !== "accepted" && !crossTrial) return;
    proof(task);
    const receipt = {file,taskId:task.id,reportId:report.id,sha256};
    sharedInputBytes(project.root,receipt);
    return receipt;
  }
  return {lookup,proof};
}

function legacyHandoff(state,owner,previous,peer,file,git) {
  if (!coversPath(peer.ownedDirty ?? [],file)) return;
  const changes = peer.scheduleHistory ?? [];
  const inherited = peer.baseline.admissionOwnedDirty?.includes(file);
  const admitted = inherited && peer.admittedAt >= previous.at;
  const digest = owner.deliveredManifest.files[file];
  if (admitted && digest && [peer.baseline,...changes.map(h=>h.previous?.baseline)].some(base =>
    base?.head === git.head && base.sourceFiles?.[file] === digest)) return "admission";
  // For a file added after admission the old outside-scope fingerprint and
  // change of ownership must be part of the very same controller decision.
  const row = previous.manifest.files.find(item => item.file === file);
  for (const [index, entry] of changes.entries()) {
    const old = entry.previous;
    if (!old?.ownedDirty || entry.at < previous.at || entry.at > currentReport(peer).at ||
        !state.roles.some(role=>role.id===entry.by && role.kind==="controller" && role.projectId===peer.projectId) ||
        coversPath(old.ownedDirty,file)) continue;
    const after = changes.slice(index+1).find(change=>change.previous?.ownedDirty)?.previous ?? peer;
    if (!after.ownedDirty.includes(file)) continue;
    if (row?.fingerprint && old.baseline?.head === git.head &&
        old.baseline.other?.some(([path,hash])=>path===file && hash===row.fingerprint)) return "outside-baseline";
    if (admitted && entry.at >= owner.controllerEvidence.at && entry.at <= peer.admittedAt &&
        coversPath(old.writes ?? [],file)) return "controller-replacement";
  }
  if (admitted && dependencyReceiptValid(peer.dependencyReceipts?.[owner.id],owner,state.checkJobs,intactOutput))
    return "reviewed-replacement";
}

// The original delivery is still historical. For each changed file require a
// continuous sequence of authorized owners ending in an exact live SHA-256.
// No report, acceptance, check input or frozen candidate is rewritten here.
export function historicalDelivery(state, task, git) {
  if (!task.testMode || task.state !== "trial" || !task.deliveredManifest?.files || !stable(task,git)) return;
  const root = state.projects.find(p => p.id === task.projectId).root;
  const live = candidateFiles(root,task);
  const frozen = task.deliveredManifest.files;
  const changed = [...new Set([...Object.keys(frozen),...Object.keys(live)])].filter(f => frozen[f] !== live[f]);
  if (!changed.length) return;
  const {lookup,proof} = deliveryLookup(state,task,git,{historical:true});
  const {report,ids} = proof(task);
  const paths = [], pending = new Set();
  for (const file of changed) {
    if (!Object.hasOwn(frozen,file) || !Object.hasOwn(live,file)) return;
    const active = state.tasks.find(peer=>peer.id !== task.id && peer.projectId === task.projectId &&
      peer.testMode && pendingWriter(peer,file) && (peer.requirementId === task.requirementId ||
        peer.deliveryInputs?.some(pin => pin.file === file && pin.taskId === task.id && pin.reportId === report.id)));
    if (active) {
      pending.add(active.id);
      continue;
    }
    const tip = lookup(file);
    if (!tip) return;
    const versions = state.tasks.filter(peer => peer.id !== task.id && peer.projectId === task.projectId &&
      peer.testMode && reviewed(peer) &&
      coversPath(peer.writes,file) && currentReport(peer)?.at > report.at &&
      currentReport(peer).manifest?.files?.some(row => row.file === file))
      .sort((a,b) => currentReport(a).at-currentReport(b).at);
    if (versions.at(-1)?.id !== tip.taskId) return;
    let previous = report, owner = task;
    const chain = [];
    for (const peer of versions) {
      const next = proof(peer).report;
      const handoff = peer.deliveryInputs?.find(input => input.file === file);
      const prior = rawDigest(owner,previous.manifest.files.find(r => r.file === file));
      if (!prior || !rawDigest(peer,next.manifest.files.find(r => r.file === file)) || next.at <= previous.at) return;
      // A legacy realignment may have discarded the admission fingerprint.
      // A verified dependency plus explicit takeover then proves an authorized
      // replacement, never byte equality. Never derive authorization from prose.
      let basis = "receipt";
      if (handoff) {
        if (handoff.taskId !== owner.id || handoff.reportId !== previous.id || handoff.sha256 !== prior) return;
      } else {
        if (peer.requirementId !== owner.requirementId) return;
        basis = legacyHandoff(state,owner,previous,peer,file,git);
        if (!basis) return;
      }
      chain.push({taskId:peer.id,reportId:next.id,basis});
      previous=next;
      owner=peer;
    }
    paths.push({...tip,chain});
  }
  if (pending.size) return {pending:[...pending]};
  return {paths, jobs:ids.map(id => state.checkJobs.find(j => j.id === id))};
}
