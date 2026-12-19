import { coversPath, fileSha256, overlaps } from "./files.mjs";
import { readGit } from "./quality.mjs";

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
