import { coversPath, fileSha256, fingerprintEol, overlaps } from "./files.mjs";
import { readGit, snapshotFingerprint } from "./quality.mjs";
import { releasedTaskScope } from "./task-scope.mjs";
import { activeTaskIntervention } from "./task-intervention.mjs";
import { assertScopeEntries, normalizeScopePolicy } from "./scope-policy.mjs";
import { lstatSync } from "node:fs";
import { join } from "node:path";

export function rememberFileVersions(project, entries, branch, head, legacyVersions) {
  if (!entries.some(entry => entry.sha256)) return;
  const versions = project.foreignFileVersions ? new Map(Object.entries(project.foreignFileVersions)) : legacyVersions();
  for (const { file, taskId, sha256 } of entries) {
    if (sha256) versions.set(file, { taskId, sha256, branch, head });
  }
  project.foreignFileVersions = Object.fromEntries(versions);
}

export function attachFileOwnership(git, project, task, peers, legacyVersions) {
  const protectedInputs = [...git.protectedPaths, ...(task.verification?.checks ?? []).flatMap(check => check.requiredArtifacts ?? [])];
  git.protectedInputs = protectedInputs;
  const owners = new Map();
  git.fileOwners = file => {
    if (!owners.has(file)) owners.set(file, peers.filter(peer => coversPath(peer.writes, file) &&
      (peer.state !== "queued" || coversPath(peer.ownedDirty ?? [], file) || coversPath(peer.retainedWrites ?? [], file))));
    return owners.get(file);
  };
  const ancestors = new Map([[git.head, true]]);
  let legacy;
  const versionFor = file => {
    const known = project.foreignFileVersions;
    if (known) return Object.hasOwn(known, file) ? known[file] : undefined;
    return (legacy ??= legacyVersions()).get(file);
  };
  git.hasFileVersion = file => Boolean(versionFor(file));
  git.matchesFileVersion = file => {
    if (!git.indexClean || git.branch === "HEAD" || git.branch !== task.baseline?.branch ||
        overlaps([file], protectedInputs)) return false;
    const record = versionFor(file);
    if (!record || record.taskId === task.id || (record.branch ? record.branch !== git.branch : record.head !== git.head)) return false;
    const claims = git.fileOwners(file);
    if (claims.length > 1 || claims.length && claims[0].id !== record.taskId) return false;
    if (!claims.length && peers.some(peer => peer.state === "queued" && peer.retainedWrites?.length && coversPath(peer.writes, file))) return false;
    if (!ancestors.has(record.head)) {
      if (!/^[a-f0-9]{40,64}$/.test(record.head)) return false;
      try { readGit(project.root, ["merge-base", "--is-ancestor", record.head, git.head]); ancestors.set(record.head, true); }
      catch (error) { if (error.verificationCode === "ownership-timeout") throw error; ancestors.set(record.head, false); }
    }
    if (!ancestors.get(record.head)) return false;
    try { return fileSha256(project.root, file) === record.sha256; }
    catch { return false; }
  };
}

const automated = task => task?.testMode === true && task.validationVersion === 1 && task.automationVersion === 1;
const sha = /^[a-f0-9]{64}$/;

// Only the just-returned candidate can establish a rework claim. Do not
// convert a previously acknowledged path or a directory grant into authority.
function returnedReport(task) {
  const report = task.reports?.at(-1), manifest = task.deliveredManifest;
  if (report?.id && manifest?.reportId === report.id && report.developerId === task.developerId &&
      report.manifest?.head && report.manifest.head === manifest.head && Array.isArray(report.manifest.files) &&
      report.revision === manifest.revision &&
      manifest.files && snapshotFingerprint(manifest.files) === report.candidate) return report;
}

function exactVersion(project, owner, file, expected, report) {
  const known = project.foreignFileVersions?.[file];
  return sha.test(expected) && known?.taskId === owner.id && known.sha256 === expected &&
    known.branch === owner.baseline?.branch && known.head === report.manifest.head && known.head === owner.baseline.head;
}

export function pinReworkOwnership(project, task, unchanged) {
  if (!automated(task)) return;
  delete task.reworkOwnershipPin;
  if (!unchanged || !task.baseline || !task.verification) return;
  const report = returnedReport(task);
  if (!report) return;
  const files = [];
  for (const {file,sha256} of report.manifest.files) {
    if (!task.writes.includes(file) || !exactVersion(project,task,file,sha256,report)) continue;
    try {
      const policy = normalizeScopePolicy({allow:[file],deny:task.scopePolicy?.deny});
      assertScopeEntries(project.root,policy,[file],task.sources ?? {});
      if (fileSha256(project.root,file) === sha256) files.push([file,sha256]);
    } catch { /* Uncertain entries stay on the existing controller path. */ }
  }
  if (files.length) task.reworkOwnershipPin = {
    reportId:report.id, reportRevision:report.revision, revision:task.revision, scheduleVersion:task.scheduleVersion, files,
  };
}

// This observation only resolves a concurrent *outside* file in this one
// scope check. Never insert these in-progress hashes into foreignFileVersions,
// freeze a new baseline, adopt a peer delivery, or change any receipt.
export function attachReworkOwnership(git, state, project, task, holders) {
  const stable = item => automated(item) && item.baseline?.head === git.head &&
    item.baseline.branch === git.branch && item.baseline.index === git.index &&
    item.baseline.fingerprintEol === fingerprintEol && item.projectId === project.id &&
    item.requirementId === task.requirementId && !releasedTaskScope(item);
  if (!automated(task) || !task.requirementId || !task.verification || task.state === "accepted") return;
  const reworking = holders.filter(peer => automated(peer) && peer.state === "rework" && peer.deliveredManifest);
  if (!reworking.length) return;
  // A missing project record for a previously delivered path is a conflict,
  // never a fresh write that can use the unversioned parallel-write shortcut.
  const historical = new Set(reworking.flatMap(peer => Object.keys(peer.deliveredManifest.files ?? {})));
  const known = git.hasFileVersion;
  git.hasFileVersion = file => historical.has(file) || known(file);
  if (!git.indexClean || git.branch === "HEAD" || !stable(task)) return;
  const protectedFiles = [...git.protectedInputs, ...(task.sharedInputs ?? []).map(x => x.file),
    ...(task.deliveryInputs ?? []).map(x => x.file)];
  // Cache the immutable returned report within this Git observation only.
  // The working file, assignment and project version are still checked live.
  const proofs = new Map();
  const ordinary = git.matchesFileVersion;
  git.matchesFileVersion = file => {
    if (ordinary(file)) return true;
    if (!git.dirty.includes(file) || overlaps([file],protectedFiles)) return false;
    const claims = git.fileOwners(file), peer = claims[0], pin = peer?.reworkOwnershipPin;
    if (claims.length !== 1 || !pin || !stable(peer) || peer.state !== "rework" || !peer.deliveredAt ||
        peer.scheduleVersion !== pin.scheduleVersion || peer.revision !== pin.revision ||
        peer.developerId === task.developerId || peer.assignee !== peer.developerId || !peer.writes.includes(file) ||
        peer.readOnly || peer.scopeConflict || peer.scopeWait || peer.scopePending || peer.redBaselinePending ||
        peer.developerChecksPending || peer.readSuspension || activeTaskIntervention(peer)) return false;
    if (!state.roles.some(role => role.id === peer.developerId && role.projectId === project.id &&
        role.kind === "developer" && role.enabled && role.sessionId && !role.archivedAt && role.bridgePresent !== false)) return false;
    if (!proofs.has(peer)) {
      const report = returnedReport(peer);
      const pinned = new Map(pin.files);
      const files = new Map(report?.manifest.files
        .filter(entry => pinned.get(entry.file) === entry.sha256)
        .map(entry => [entry.file, entry.sha256]));
      proofs.set(peer, {report, files});
    }
    const {report, files} = proofs.get(peer);
    const before = files.get(file);
    if (!report || report.id !== pin.reportId || report.revision !== pin.reportRevision ||
        !exactVersion(project,peer,file,before,report)) return false;
    try {
      assertScopeEntries(project.root,{deny:peer.scopePolicy?.deny ?? []},[file],peer.sources ?? {});
      const absolute = join(project.root,file);
      const start = lstatSync(absolute,{bigint:true});
      const sha256 = fileSha256(project.root,file);
      const end = lstatSync(absolute,{bigint:true});
      if (Number(end.mtimeMs) + 1 < peer.deliveredAt || end.nlink !== 1n || !end.isFile() ||
          ["ino","size","mtimeNs","ctimeNs"].some(key=>start[key]!==end[key])) return false;
      const seen = git.reworkOwnership?.find(entry => entry.file === file);
      if (seen) return seen.sha256 === sha256;
      (git.reworkOwnership ??= []).push({file, sha256, previousSha256:before, taskId:peer.id, reportId:report.id,
        revision:peer.revision, scheduleVersion:peer.scheduleVersion, snapshotAt:Date.now()});
      return true;
    } catch { return false; }
  };
}

// Recheck all evidence every time. Deduplicate only the event for an
// unchanged observation, scoped to this observer revision and assignment.
export function shouldAuditReworkOwnership(task, git) {
  if (!git.reworkOwnership?.length) return false;
  const files = Object.fromEntries(git.reworkOwnership.map(({file, snapshotAt, ...version}) => [file, version]));
  const digest = snapshotFingerprint({ head:git.head, revision:task.revision,
    scheduleVersion:task.scheduleVersion ?? 0, files: snapshotFingerprint(files) });
  if (task.lastReworkOwnershipDigest === digest) return false;
  task.lastReworkOwnershipDigest = digest;
  return true;
}
